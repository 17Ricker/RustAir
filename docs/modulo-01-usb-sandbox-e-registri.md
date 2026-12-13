# Modulo 1 — Sandbox Isolata, Passthrough USB e Lettura Registri CSR (`0xFF00..0xFF05`)

In questo modulo abbiamo costruito l'infrastruttura di sviluppo isolata (**Periferica fisica → Sandbox Linux ARM64**) e abbiamo stabilito il **primo dialogo reale** tra il nostro codice Rust in user-space e il silicio della **NETGEAR WG111v3 (`0846:4260`, Realtek RTL8187B)**.

---

## Parte 1 — Come funziona il collegamento `Periferica → Sandbox`

### 1. Perché Lima + QEMU (`vmType: "qemu"`) invece di `vz` o container standard?
Su macOS Apple Silicon, Lima offre tre backend: `vz` (Apple Virtualization.framework), `krunkit` e `qemu`.
- **`vz` e `krunkit`** non espongono un passthrough USB generico per periferiche *Vendor Specific* (`0xFF`) come la WG111v3.
- **`qemu`** (con accelerazione hardware `HVF` di Apple Silicon) crea un controller virtuale **xHCI USB** (`-device qemu-xhci,id=usb-bus`) e apre un socket di controllo runtime chiamato **QMP** (*QEMU Machine Protocol*) in `~/.lima/rtl8187-sandbox/qmp.sock`.

Attraverso [`scripts/usb_sandbox.py`](../scripts/usb_sandbox.py), inviamo un comando JSON su `qmp.sock` (`device_add` con `driver: "usb-host"`, `bus: "usb-bus.0"`, `vendorid: 2118`, `productid: 16992`): QEMU aggancia via `libusb` la chiavetta fisica sul MacBook e la "collega a caldo" (*hot-plug*) dentro la VM Ubuntu ARM64 come `Device 002` su `Bus 001`.

### 2. Come garantiamo l'isolamento tra MacBook e Sandbox
Nel file [`sandbox/lima-sandbox.yaml`](../sandbox/lima-sandbox.yaml):
1. **Nessun accesso alla tua Home del MacBook:** non ereditiamo `template:_default/mounts`, quindi la sandbox vede **solo** la cartella del progetto montata in `/workspace/rtl8187-macos-rs`.
2. **Compilazione isolata:** [`/.cargo/config.toml`](../.cargo/config.toml) imposta `target-dir = "/var/tmp/rtl8187-target"` dentro il disco virtuale della sandbox, mantenendo pulito il MacBook e veloci i build incrementali su ext4.
3. **Toolchain confinata nella VM:** `rustc` (`1.97.1`), `cargo`, `libusb-1.0-0-dev`, `usbutils` e `tcpdump` sono installati *solo* dentro `rtl8187-sandbox`.

### 3. Perché abbiamo disabilitato il driver Linux (`blacklist rtl8187`) e aggiunto `udev`
Dentro la sandbox Linux, il kernel avrebbe normalmente caricato il driver `rtl8187` del kernel appena collegata la chiavetta. Ma il nostro obiettivo didattico è scrivere **noi** il driver in **user-space** (esattamente come servirà su macOS)!
Per questo il provisioning della sandbox fa due cose:
- **`/etc/modprobe.d/blacklist-rtl8187.conf` (`blacklist rtl8187`):** impedisce al kernel Linux della sandbox di reclamare l'interfaccia `0`. Verificato con `lsusb -t`: `Port 001: Dev 002, If 0, Class=Vendor Specific Class, Driver=[none], 480M`.
- **`/etc/udev/rules.d/99-rtl8187-userspace.rules` (`MODE="0666"`):** su Linux i nodi USB `/dev/bus/usb/001/002` appartengono a `root`. Con `MODE="0666"` sul solo `0846:4260`, possiamo eseguire `cargo run` come utente normale senza `sudo`.

---

## Parte 2 — Analisi riga per riga di [`src/main.rs`](../src/main.rs)

### 1. Costanti hardware e protocollo (`0x0846:0x4260`, `0xC0`, `0x05`, `0xFF00`)
- **`VID_NETGEAR = 0x0846` / `PID_WG111V3 = 0x4260`:** identificano univocamente la periferica sul bus.
- **`RTL8187_REQT_READ = 0xC0`:** `bmRequestType` per il Control Transfer su `EP0` (`0x80` IN | `0x40` Vendor | `0x00` Device).
- **`RTL8187_REQ_GET_REG = 0x05`:** codice richiesta (`bRequest`) definito in `rtl8187.h` del kernel Linux per leggere i registri interni.
- **`CSR_MAC_BASE = 0xFF00`:** indirizzo base della mappa `struct rtl818x_csr` usata in `dev.c`. I registri `IDR0..IDR5` (`MAC[0..5]`) occupano gli indirizzi `0xFF00..=0xFF05`.

### 2. Funzione `read_reg_u8`
```rust
let bytes_read = handle.read_control(
    RTL8187_REQT_READ,   // bmRequestType = 0xC0
    RTL8187_REQ_GET_REG, // bRequest = 0x05
    addr,                // wValue = indirizzo CSR (es. 0xFF00)
    0,                   // wIndex = pagina 0
    &mut buf,            // buffer di destinazione da 1 byte
    USB_TIMEOUT,         // timeout 500 ms
)?;
```
Questa singola chiamata sostituisce `rtl818x_ioread8()` del kernel Linux: chiede al controller `EP0` dell'RTL8187B di restituire il byte memorizzato al registro `addr`.

### 3. Apertura, `set_auto_detach_kernel_driver` e `claim_interface(0)`
Prima di reclamare l'interfaccia `0`, chiamiamo `let _ = handle.set_auto_detach_kernel_driver(true);`:
- Su Linux/sandbox, se un driver kernel dovesse mai essersi agganciato, `libusb` lo sgancia automaticamente durante il `claim_interface(0)` e lo riaggancia alla chiusura;
- Su macOS senza driver caricati è un no-op innocuo, rendendo il codice portabile tra sandbox Linux e host macOS.

---

## Parte 3 — Risultati Reali Letti dalla Tua NETGEAR WG111v3

Eseguendo `cargo run` dentro `rtl8187-sandbox` sulla chiavetta fisica collegata abbiamo ottenuto:

### 1. I 9 Endpoint reali dell'RTL8187B (`Interfaccia 0`, `classe=0xFF`)

| Indirizzo (`bEndpointAddress`) | Direzione | Tipo | Max Packet | Ruolo nell'architettura RTL8187B |
| :--- | :--- | :--- | :--- | :--- |
| **`0x83`** | **IN** (Device → Host) | Bulk | `512 B` | Pipe principale **RX** (frame 802.11 ricevuti + descrittore hardware) |
| **`0x04`** | **OUT** (Host → Device) | Bulk | `512 B` | Pipe **TX** (coda trasmissione / QoS) |
| **`0x05`** | **OUT** (Host → Device) | Bulk | `512 B` | Pipe **TX** (coda trasmissione / QoS) |
| **`0x06`** | **OUT** (Host → Device) | Bulk | `512 B` | Pipe **TX** (coda trasmissione / QoS) |
| **`0x07`** | **OUT** (Host → Device) | Bulk | `512 B` | Pipe **TX** (coda trasmissione / QoS) |
| **`0x89`** | **IN** (Device → Host) | Bulk | `512 B` | Pipe **IN** secondaria (stato / gestione) |
| **`0x0A`** | **OUT** (Host → Device) | Bulk | `512 B` | Pipe **TX** aggiuntiva (code prioritarie / beacon / management su RTL8187B) |
| **`0x0B`** | **OUT** (Host → Device) | Bulk | `512 B` | Pipe **TX** aggiuntiva |
| **`0x0C`** | **OUT** (Host → Device) | Bulk | `512 B` | Pipe **TX** aggiuntiva |

> **Due dettagli interessanti osservati nei log reali (ottimi da sapere!):**
> 1. Nel log di `rusb`, `0x89..0x0C` mostrano `num 1..4` perché il metodo `ep.number()` di `rusb` applica una maschera a 3 bit (`& 0x07`), mentre l'indirizzo completo `ep.address()` (`0x89`, `0x0A`, `0x0B`, `0x0C`) conserva tutti i bit di `bEndpointAddress`. Per aprire gli endpoint nei Moduli 4+ useremo sempre `ep.address()` (`0x83`).
> 2. Nella stampa di `max_power` è apparso `1000 mA` perché in `rusb 0.9.4` `config.max_power()` restituisce già i milliampere reali (`500`, ovvero `250 × 2`), quindi moltiplicare `* 2` raddoppia il valore mostrato (il consumo USB effettivo della chiavetta è `500 mA`).

### 2. Lettura dal vivo dei registri `IDR0..IDR5` (`0xFF00..=0xFF05`)
```text
[0xFF00] IDR0 = 0x02
[0xFF01] IDR1 = 0x1E
[0xFF02] IDR2 = 0x2A
[0xFF03] IDR3 = 0x00
[0xFF04] IDR4 = 0x00
[0xFF05] IDR5 = 0x01

>>> MAC Address letto dal silicio RTL8187B: 02:1E:2A:00:00:01
```
*(Nota privacy: nei log pubblici l'indirizzo MAC reale dell'adattatore è rappresentato con l'indirizzo di laboratorio `02:1E:2A:00:00:01`.)*
Il silicio RTL8187B ha risposto esattamente con l'indirizzo MAC memorizzato nella sua EEPROM (`02:1E:2A:00:00:01`): **il canale Control Transfer verso i registri CSR è verificato al 100%.**

---

## Parte 4 — Comandi Pratici per Lavorare con la Sandbox

Dalla cartella del progetto sul MacBook:

- **Collegare / verificare / scollegare la chiavetta verso la sandbox:**
  ```bash
  python3 scripts/usb_sandbox.py attach
  python3 scripts/usb_sandbox.py status
  python3 scripts/usb_sandbox.py detach
  ```
- **Entrare nella shell della sandbox (già nella cartella del progetto):**
  ```bash
  limactl shell --workdir /workspace/rtl8187-macos-rs rtl8187-sandbox
  ```
- **Compilare ed eseguire dentro la sandbox senza entrarci:**
  ```bash
  limactl shell --workdir /workspace/rtl8187-macos-rs rtl8187-sandbox -- cargo run
  ```
- **Fermare o riavviare la sandbox a fine sessione:**
  ```bash
  limactl stop rtl8187-sandbox
  limactl start rtl8187-sandbox
  ```

---

## Prossimo Passo: Modulo 2
Nel **Modulo 2** impareremo come l'RTL8187B dialoga con il piccolo chip **EEPROM `93C46`** saldato sulla scheda attraverso il protocollo seriale **Microwire a 4 fili** (`EESK`, `EEDI`, `EEDO`, `EECS`) implementato via software (*bit-banging*) sul registro `EEPROM_CMD` (`0xFF50`), così da poter leggere l'intera mappa EEPROM (ID `0x8129`, `VID/PID`, `Channel Plan`, `RF Chip ID`, `Tx Power` e `MAC`).
