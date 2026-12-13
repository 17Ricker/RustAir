# Modulo 0 — Fondamenti da Zero: User-Space, USB 2.0, Architettura RTL8187B e Rust per l'Hardware

Prima di scrivere la prima riga di driver, dobbiamo costruire il modello mentale completo di tutto ciò che accade tra il nostro codice Rust e le onde radio a 2,4 GHz che colpiscono l'antenna della **NETGEAR WG111v3**.

In questo modulo impariamo da zero:
1. Cosa significa scrivere un **driver in user-space** su macOS Apple Silicon (e perché funziona senza kext).
2. Come funziona davvero il protocollo **USB 2.0** (descrittori, endpoint, *Control Transfer* e *Bulk Transfer*).
3. Com'è fatta internamente la **WG111v3 (`RTL8187B`)** e come il driver Linux legge i suoi registri tramite USB.
4. Le basi essenziali di **Rust** per parlare con l'hardware (tipi a larghezza fissa, *endianness*, bitmask, `Result` e RAII/`Drop`).
5. La preparazione dell'ambiente (`rustup` / `cargo`).

---

## 1. Kernel Space vs User-Space su macOS Apple Silicon

### Cos'è un driver, in parole semplici?
Un programma normale (es. un browser o un editor di testo) non può toccare direttamente l'hardware: se potesse scrivere direttamente sui controller della scheda madre, un bug potrebbe corrompere il disco o bloccare l'intera macchina.

Per questo i sistemi operativi dividono la memoria e i privilegi della CPU in due mondi:

| Caratteristica | Kernel Space (Spazio Kernel) | User-Space (Spazio Utente) |
| :--- | :--- | :--- |
| **Privilegi CPU** | Massimi (su ARM64 / Apple Silicon: `EL1`) | Limitati (`EL0`) |
| **Accesso all'hardware** | Diretto (registri fisici, DMA, interrupt) | Indiretto tramite *system call* / API del kernel |
| **Effetto di un bug** | **Kernel Panic** (il Mac si riavvia all'istante) | Il processo termina con un errore, il resto del Mac continua a girare |
| **Su macOS moderno** | Kext di terze parti deprecate e bloccate di default | DriverKit (`dext`) oppure accesso diretto via `IOUSBHost` / `libusb` |

### Perché il nostro progetto funziona *senza* Kernel Extension e *senza* toccare SIP?
Quando inserisci una periferica USB su macOS, il kernel XNU legge i descrittori del dispositivo e cerca un driver compatibile:
- Se colleghi una chiavetta memoria (classe USB `0x08` Mass Storage) o un mouse (classe `0x03` HID), il kernel **reclama** (*claim*) quell'interfaccia con un driver di sistema. A quel punto un programma user-space non può rubarne il controllo esclusivo.
- La tua **NETGEAR WG111v3** invece dichiara sull'interfaccia `0` la classe **`0xFF` (Vendor Specific)**, cioè *"protocollo proprietario del produttore"*.
- Siccome su macOS moderno non esiste alcun driver di sistema né kext per l'RTL8187B, il kernel lascia l'interfaccia **`IOUSBHostInterface` libera** (senza driver di rete associato).

Questo è esattamente ciò che abbiamo verificato con `ioreg` sul tuo Mac:
- `AppleT8132USBXHCI` (il controller USB Apple Silicon) → `USB 2.0 Hub` → `NETGEAR WG111v3@00140000` → `NETGEAR WG111v3@0` (`bInterfaceClass = 255`, `bNumEndpoints = 9`).
- Nessun driver di rete attaccato → **`libusb`** (la libreria C standard per USB user-space, già installata in `/opt/homebrew/opt/libusb`) può chiedere a macOS tramite `IOUSBHost` di **aprire il dispositivo e reclamare l'interfaccia `0`** (`claim_interface(0)`) da un normalissimo processo Rust!

> **Nota pratica su Chrome/Brave:** dall'ispezione del tuo Mac è emerso che `Google Chrome` e `Brave Browser` avevano aperto un riferimento `AppleUSBHostDeviceUserClient` (dovuto all'enumerazione WebUSB). Di solito non impedisce il `claim_interface` finché una pagina web non reclama attivamente l'interfaccia `0`; se in fase di test dovessi ricevere un errore `Access` o `Busy`, basterà chiudere eventuali schede WebUSB o riavviare il browser.

---

## 2. Come funziona davvero il protocollo USB 2.0

L'USB (**Universal Serial Bus**) non funziona come una porta seriale in cui chiunque parla quando vuole. È un bus strettamente **Host-Centric** (*comandato dall'host*):

> **Regola d'oro dell'USB:** una periferica USB **non può mai** inviare dati di propria iniziativa. È sempre il controller host del Mac (`AppleT8132USBXHCI`) a decidere chi parla, quando e in che direzione, interrogando il bus a intervalli regolari (su USB 2.0 High-Speed a **480 Mbps**, ogni *microframe* dura **125 microsecondi**).

### La gerarchia logica di una periferica USB
Quando la WG111v3 entra nella porta USB, si presenta al Mac con una struttura ad albero di **descrittori**:

1. **Device Descriptor** (uno solo per periferica):
   - `idVendor = 0x0846` (NETGEAR)
   - `idProduct = 0x4260` (WG111v3)
   - `bcdUSB = 0x0200` (USB 2.0)
   - `bMaxPacketSize0 = 64` (dimensione massima dei pacchetti sul canale di controllo `EP0`)
   - `bNumConfigurations = 1`
2. **Configuration Descriptor** (`bConfigurationValue = 1`):
   - Descrive quanta corrente chiede la periferica (sulla tua unità: `500 mA` allocati) e quante interfacce contiene.
3. **Interface Descriptor** (`bInterfaceNumber = 0`):
   - Raggruppa gli endpoint di una funzione logica. Qui abbiamo:
     - `bInterfaceClass = 0xFF` (*Vendor Specific*)
     - `bInterfaceSubClass = 0xFF`
     - `bInterfaceProtocol = 0xFF`
     - `bNumEndpoints = 9`
4. **Endpoint Descriptors** (canali unidirezionali):
   Un **Endpoint** è un buffer hardware dentro il chip RTL8187B identificato da un indirizzo a 8 bit:
   - I bit `[3:0]` indicano il **numero** dell'endpoint (`0..15`).
   - Il bit `[7]` (`0x80`) indica la **direzione** (sempre vista dal punto di vista dell'**Host**, cioè del Mac):
     - `0x80` (**IN**): dati dal **Dispositivo → Mac** (es. `0x81`, `0x83`, ...).
     - `0x00` (**OUT**): dati dal **Mac → Dispositivo** (es. `0x02`, `0x04`, ...).
   - **L'Endpoint `0` (`EP0`)** è speciale: è bidirezionale ed esiste sempre su ogni dispositivo USB fin dal primo millisecondo. Serve per i **Control Transfer**.

### I due tipi di trasferimento USB che useremo

L'USB definisce 4 tipi di trasferimento (`Control`, `Bulk`, `Interrupt`, `Isochronous`). Nel nostro sniffer useremo principalmente i primi due:

#### A. Control Transfer (su `EP0`) — "Leggi o scrivi un registro"
Serve per inviare comandi di configurazione e leggere/scrivere i registri interni dell'RTL8187B.
Ogni Control Transfer inizia con uno **Setup Packet di 8 byte** standardizzati dalla specifica USB:

| Campo | Dimensione | Significato | Nel driver `rtl8187` |
| :--- | :--- | :--- | :--- |
| **`bmRequestType`** | `1 byte` (`u8`) | Bitmask: Direzione + Tipo + Destinatario | `0xC0` (lettura) / `0x40` (scrittura) |
| **`bRequest`** | `1 byte` (`u8`) | Codice comando | `0x05` (`RTL8187_REQ_GET_REG` / `SET_REG`) |
| **`wValue`** | `2 byte` (`u16`) | Parametro principale | Indirizzo registro CSR (es. `0xFF00`) |
| **`wIndex`** | `2 byte` (`u16`) | Indice secondario | Pagina/indice (`idx & 0x03`, `0` per CSR standard) |
| **`wLength`** | `2 byte` (`u16`) | Quanti byte trasferire nella fase dati | `1`, `2` o `4` byte (o buffer più ampio) |

Scomponiamo **`bmRequestType`** bit per bit (è un ottimo esercizio di bitwise!):
- Bit `7` = Direzione: `1` = Device-to-Host (**IN**), `0` = Host-to-Device (**OUT**)
- Bit `6..5` = Tipo: `10` binario (= `2`, cioè `0x40`) = **Vendor** (comando proprietario del produttore)
- Bit `4..0` = Destinatario: `00000` = **Device**

Quindi:
- **`0xC0`** in binario è **`1_10_00000`** = **IN** (`0x80`) | **Vendor** (`0x40`) | **Device** (`0x00`) → *"Mac chiede al dispositivo un dato proprietario"*.
- **`0x40`** in binario è **`0_10_00000`** = **OUT** (`0x00`) | **Vendor** (`0x40`) | **Device** (`0x00`) → *"Mac invia al dispositivo un comando proprietario"*.

#### B. Bulk Transfer (su Endpoint `IN` / `OUT`) — "Streaming dei pacchetti Wi-Fi"
I **Bulk Transfer** spostano grandi quantità di dati usando tutta la banda USB rimasta libera, con **controllo CRC hardware e ritrasmissione automatica** in caso di errore sul cavo.
- Quando metteremo l'RTL8187B in *Monitor Mode* (Moduli 3 e 4), la chiavetta catturerà i frame Wi-Fi nell'etere, aggiungerà un proprio **header/descrittore RX hardware** con RSSI/lunghezza/rate e li metterà in coda sull'endpoint **Bulk IN**.
- Il nostro programma Rust leggerà continuamente quell'endpoint Bulk IN in modo asincrono per ricevere i pacchetti Wi-Fi in tempo reale.

---

## 3. Anatomia interna della WG111v3 (`RTL8187B`)

Dentro il guscio della NETGEAR WG111v3 non c'è un semplice "adattatore di rete", ma una piccola catena di blocchi specializzati:

```mermaid
flowchart LR
    ANT["Antenna PCB 2.4 GHz"] <--> RF["Transceiver RF RTL8225"]
    RF <--> MAC["Baseband + MAC 802.11b/g"]
    MAC <--> CSR["Registri CSR (0xFF00+) e MCU 8051 (Mask ROM)"]
    EEPROM["EEPROM 93C46 (VID/PID, MAC, TX Power)"] --> CSR
    CSR <--> USB["USB 2.0 SIE / PHY (9 Endpoint)"]
    USB <--> HOST["macOS Apple Silicon (libusb / rusb)"]
```

### Come il driver Linux comunica con i registri: il trucco `0xFF00`
Nei chip PCI (come l'RTL8180), i **Control and Status Registers (CSR)** sono mappati direttamente nella memoria fisica della CPU (*MMIO*). Nell'**RTL8187B**, invece, siamo dietro a un cavo USB: la CPU del Mac non può leggere direttamente gli indirizzi interni del chip!

Guardiamo come risolve il problema il driver ufficiale del kernel Linux in [`drivers/net/wireless/realtek/rtl818x/rtl8187/dev.c`](https://github.com/torvalds/linux/blob/master/drivers/net/wireless/realtek/rtl818x/rtl8187/dev.c) e `rtl8187.h`:

1. In `dev.c`, il driver imposta un puntatore fittizio alla base `0xFF00`:
   ```c
   priv->map = (struct rtl818x_csr *)0xFF00;
   ```
   Non dereferenzia mai quel puntatore come memoria RAM! Lo usa solo per far calcolare al compilatore C l'indirizzo numerico esatto di ogni registro (es. `&priv->map->MAC[0]` vale `0xFF00`, `&priv->map->MAC[1]` vale `0xFF01`, ..., `&priv->map->EEPROM_CMD` vale l'offset del registro EEPROM sommato a `0xFF00`).
2. Poi, in `rtl8187.h`, la funzione `rtl818x_ioread8` converte quell'indirizzo in un **USB Control Transfer**:
   ```c
   #define RTL8187_REQ_GET_REG 0x05
   #define RTL8187_REQT_READ   0xC0

   static inline u8 rtl818x_ioread8_idx(struct rtl8187_priv *priv, u8 *addr, u8 idx)
   {
       u8 val;
       usb_control_msg(priv->udev,
               usb_rcvctrlpipe(priv->udev, 0),
               RTL8187_REQ_GET_REG,      // bRequest = 0x05
               RTL8187_REQT_READ,        // bmRequestType = 0xC0
               (unsigned long)addr,      // wValue = indirizzo registro (es. 0xFF00)
               idx & 0x03,               // wIndex = pagina registro (0..3)
               &priv->io_dmabuf->bits8,  // buffer di destinazione
               sizeof(val),              // wLength = 1 byte
               HZ / 2);                  // timeout 500 ms
       return val;
   }
   ```
3. All'accensione, il controller legge dalla **EEPROM seriale `93C46`** i 6 byte del MAC address (offset EEPROM `0x0E..0x13`) e li carica automaticamente nei registri CSR **`IDR0..IDR5`** (`MAC[0..5]` agli indirizzi **`0xFF00..0xFF05`**).

Questo significa che nel **Modulo 1** la nostra prima verifica sull'hardware reale sarà semplicissima e potentissima: inviare 6 *Control Transfer* a `0xFF00..0xFF05` e vedere il chip risponderci **`02:1E:2A:00:00:01`** (indirizzo di esempio anonimizzato nella documentazione pubblica)!

---

## 4. Rust per il Systems & Hardware Programming (le basi da zero)

In questo progetto usiamo **Rust** perché unisce controllo totale sui byte e sulle prestazioni (come il C) alla sicurezza della memoria (niente *buffer overflow* mentre analizziamo pacchetti binari presi dall'aria). Ecco i 4 concetti chiave che useremo subito:

### 1. Interi a larghezza esatta
Quando parli con un registro hardware o un pacchetto di rete, devi sapere *esattamente* quanti bit occupi. In Rust non esiste l'ambiguità di `int` o `long` del C:
- **`u8`**: intero senza segno a 8 bit (`0..255`, 1 byte).
- **`u16`**: intero senza segno a 16 bit (`0..65535`, 2 byte).
- **`u32`**: intero senza segno a 32 bit (4 byte).
- **`usize`**: dimensione di un puntatore/indice in memoria (64 bit su Apple Silicon).

### 2. *Endianness* (Ordine dei byte in memoria)
Un numero a 16 bit come `0x0846` è composto da due byte: `0x08` (byte più significativo, *MSB*) e `0x46` (byte meno significativo, *LSB*).
- **Little-Endian (LE):** il byte meno significativo viene prima in memoria → `[0x46, 0x08]`. Sia la CPU **Apple Silicon (ARM64)**, sia il bus **USB**, sia i registri **RTL8187B** e i frame **802.11 / Radiotap** usano Little-Endian! (Nota: i pacchetti TCP/IP usano Big-Endian, ma il livello 802.11 usa Little-Endian).
- In Rust la conversione è esplicita e sicura:
  ```rust
  let valore: u16 = u16::from_le_bytes([0x46, 0x08]); // -> 0x0846
  let bytes: [u8; 2] = 0xFF00u16.to_le_bytes();      // -> [0x00, 0xFF]
  ```

### 3. Operatori *Bitwise* (manipolazione di singoli bit)
I registri hardware impacchettano più interruttori in un singolo byte (`u8`) o `u32`. I 4 operatori essenziali:
- **`&` (AND)** — *Leggere o isolare bit* (mascheramento):
  `let is_in = (endpoint_addr & 0x80) != 0;` (controlla se il bit 7 vale 1).
- **`|` (OR)** — *Accendere bit senza toccare gli altri*:
  `let req_type = 0x80 | 0x40;` (`0xC0`: IN + Vendor).
- **`<<` / `>>` (Shift a sinistra/destra)** — *Spostare bit nella posizione giusta*:
  `let bit_3 = 1u8 << 3;` (vale `0b0000_1000`, cioè `0x08`).
- **`!` (NOT bitwise in Rust, equivale a `~` in C)** — *Invertire tutti i bit*:
  `reg & !0x04` (spegne il bit 2 lasciando invariati tutti gli altri).

### 4. `Result<T, E>`, `?` e RAII (`Drop`)
In C dimenticare di controllare un codice di errore o di chiudere un handle USB è facile. In Rust:
- Ogni operazione hardware che può fallire (es. cavo scollegato, timeout USB) restituisce `Result<Valore, Errore>`.
- L'operatore **`?`** alla fine di una chiamata dice: *"se è andato tutto bene estrai il valore, altrimenti esci subito dalla funzione restituendo l'errore al chiamante"*.
- Il pattern **RAII** (*Resource Acquisition Is Initialization*): quando la variabile `handle` (di tipo `rusb::DeviceHandle`) esce dallo scope alla fine del programma (anche in caso di errore!), Rust chiama automaticamente il distruttore **`Drop`**, che rilascia l'interfaccia USB e chiude il dispositivo in modo pulito.

---

## 5. Esercizio di Fine Modulo 0 — Preparazione dell'Ambiente

Sul tuo Mac hai già **Homebrew**, **`libusb`** (`/opt/homebrew/opt/libusb`), **`pkg-config`**, **`clang`** e **`tcpdump`** (`4.99.1` con `libpcap`). Manca soltanto la toolchain **Rust** (`rustc` e `cargo`).

Per installare Rust ufficialmente su macOS Apple Silicon (con `rustup`), il comando standard è:

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```
*(Dopo l'installazione, carica l'ambiente nel terminale corrente con `source "$HOME/.cargo/env"` e verifica con `rustc --version && cargo --version`.)*

Nel progetto è già pronto lo scaffold del **Modulo 1** ([`Cargo.toml`](../Cargo.toml) e [`src/main.rs`](../src/main.rs)): appena avrai installato Rust, potremo compilarlo, eseguirlo sulla tua `NETGEAR WG111v3` collegata e vedere il primo scambio USB reale con il silicio!
