# Modulo 3 — Init MAC, Monitor Mode `RX_CONF` e Radio `RTL8225z2`

> Obiettivo: portare la NETGEAR WG111v3 (`0846:4260`, RTL8187B) dallo stato "a riposo" allo stato "radio accesa, in ascolto passivo su un canale scelto", riscrivendo in Rust user-space le funzioni del kernel Linux `rtl8187b_init_hw()`, `rtl8225z2_b_rf_init()`, `rtl8187_config()` e `rtl8187_get_tsf()`.

File del modulo:

- [`src/usb_io.rs`](../src/usb_io.rs) — accessi CSR 8/16/32 bit su pagine `0..3`, scrittura RF via 8051, mappa registri.
- [`src/rtl8187b.rs`](../src/rtl8187b.rs) — revisioni silicio, `ANAPARAM`, reset, tabella paginata, Monitor Mode, TSF.
- [`src/rf_rtl8225.rs`](../src/rf_rtl8225.rs) — PHY baseband, bus a 3 fili, init RTL8225z2, potenza TX, PLL canali.
- [`src/eeprom.rs`](../src/eeprom.rs) — **correzione** della mappa calibrazione canali per RTL8187B.
- Laboratorio interattivo: `academy/` → Modulo 3 → *Laboratorio interattivo*.

---

## 1. Il quadro generale: cosa vuol dire "accendere" una scheda Wi-Fi

Nei Moduli 1 e 2 abbiamo solo **letto** registri. Ma il chip, appena alimentato via USB, ha:

- lo stadio **analogico** (amplificatori, oscillatore, mixer) spento;
- i motori **RX/TX** del MAC disabilitati;
- il transceiver radio **RTL8225z2** non configurato (nessun canale, nessun guadagno).

La sequenza che eseguiamo è la stessa che Linux fa quando digiti `ip link set wlan0 up`:

```mermaid
flowchart TD
    A["detect_revisions: asic_rev 0xFFFE, hw_rev 0xFFE1"] --> B["set_anaparam: alimenta lo stadio analogico"]
    B --> C["Reset PLL 0xFF61/0xFF62"]
    C --> D["cmd_reset: CMD bit 4 + reload EEPROM"]
    D --> E["Rate, CONFIG1, WPA_CONF"]
    E --> F["rtl8187b_reg_table: 85 scritture paginate"]
    F --> G["RF pins + RF_TIMING + RFSW_CTRL"]
    G --> H["rtl8225z2_b_rf_init: RTL8225 + AGC + OFDM"]
    H --> I["CMD = 0x0C: RX e TX accesi"]
    I --> J["Calibrazioni finali, HSSI_PARA, MSR = ENEDCA"]
    J --> K["enable_monitor_mode: RX_CONF 0xFF44"]
    K --> L["set_channel 1, 6, 11 e lettura TSFT"]
```

---

## 2. Registri paginati e il campo `wIndex`

L'RTL8187B espone i suoi registri nella finestra `0xFF00..0xFFFF` (256 byte), ma ne ha di più. Li divide in **4 pagine**. Via USB, la pagina si sceglie nel Control Transfer:

| Campo setup | Valore | Significato |
| :--- | :--- | :--- |
| `bmRequestType` | `0x40` / `0xC0` | Vendor, OUT / IN |
| `bRequest` | `0x05` | GET/SET register |
| `wValue` | es. `0xFF58` | indirizzo registro |
| `wIndex` | `pagina & 0x03` | **pagina 0..3** |
| `wIndex` | `0x8225` | caso speciale: scrittura RF tramite 8051 |

Per questo [`usb_io.rs`](../src/usb_io.rs) ora ha `read_reg_u8_idx`, `write_reg_u16_idx`, `write_reg_u32_idx` ecc. Le versioni senza `_idx` sono semplicemente la pagina 0.

Tutti i valori a 16/32 bit viaggiano **Little-Endian** (`to_le_bytes()` / `from_le_bytes()`), come `cpu_to_le32()` nel kernel.

---

## 3. Sblocca, scrivi, blocca: `ANAPARAM`

I registri analogici `ANAPARAM` (`0xFF54`), `ANAPARAM2` (`0xFF60`) e `ANAPARAM3A` (`0xFFEE`) sono protetti. La procedura in `set_anaparam()`:

1. `EEPROM_CMD (0xFF50) = 0xC0` → modalità **CONFIG**.
2. `CONFIG3 (0xFF59) |= 0x40` → bit `ANAPARAM_WRITE`.
3. Scrive `0x45090658`, `0x727F3F52`, `0x00` (costanti Realtek da `rtl8225.h`).
4. Riabbassa `ANAPARAM_WRITE` e torna a `EEPROM_CMD = 0x00` (NORMAL).

> I valori "magici" non sono documentati pubblicamente: sono parametri analogici ricavati dai sorgenti Realtek. Il porting fedele li copia identici.

---

## 4. Soft reset e polling

`cmd_reset()`:

- legge `CMD (0xFF37)`, conserva solo il bit 1, imposta `RESET` (bit 4);
- ripete 10 volte: attende 2 ms e controlla se l'hardware ha riportato il bit 4 a 0;
- poi `EEPROM_CMD = LOAD (0x40)` e aspetta (10 × 4 ms) che i bit [7:6] tornino a `00`.

Se il bit non scende in tempo restituiamo `rusb::Error::Timeout`: in Rust l'errore non può essere ignorato per sbaglio.

---

## 5. Due strade verso la radio

```mermaid
flowchart LR
    Host["Host Rust (rusb)"] -->|"Control Transfer EP0"| B8187["RTL8187B"]
    B8187 -->|"PHY 0xFF7C..0xFF7F"| BB["Baseband OFDM e CCK"]
    B8187 -->|"Bus 3 fili via RFPinsOutput 0xFF80"| RF["RTL8225z2 (2,4 GHz)"]
```

### 5.1 Baseband (`write_phy`)

```text
payload = (dato << 8) | indirizzo | 0x80
PHY[3] ← byte 3, PHY[2] ← byte 2, PHY[1] ← byte 1, PHY[0] ← byte 0 (avvia la scrittura)
```

La sezione CCK (802.11b) si distingue aggiungendo `0x10000` al dato.

### 5.2 RTL8225 (`rtl8225_write`)

Parola da 16 bit: `(dato_12bit << 4) | indirizzo_4bit`, inviata MSB-first.

- `asic_rev != 0` → `rtl8225_write_8051`: un Control Transfer con `wIndex = 0x8225`, l'8051 interno genera il clock.
- `asic_rev == 0` → `rtl8225_write_bitbang`: generiamo noi ogni fronte su `RFPinsOutput` (bit 0 = dato, bit 1 = clock, bit 2 = enable). **È il caso della tua chiavetta** (`asic_rev = 0`).

L'init scrive 16 registri + 95 guadagni RX (190 scritture RF) + 128 valori AGC (384 scritture PHY) + 60 registri OFDM: in bit-bang su USB sono migliaia di transfer, da cui i **~3,2 s** misurati.

---

## 6. Monitor Mode: `RX_CONF` (`0xFF44`)

| Bit | Nome | Nel nostro valore |
| ---: | :--- | :---: |
| 0 | `MONITOR` (AAP) — accetta tutto | 1 |
| 1 | `NICMAC` — frame per il nostro MAC | 1 |
| 3 | `BROADCAST` | 1 |
| 10–12 | Max RX DMA (`111b`) | 111 |
| 13–15 | RX FIFO threshold (`111b`) | 111 |
| 18 | `DATA` | 1 |
| 19 | `CTRL` | 1 |
| 20 | `MGMT` | 1 |
| 23 | `BSSID` | 1 |
| 28 | `RX_AUTORESETPHY` | 1 |
| 31 | `ONLYERLPKT` | 1 |

Valore scritto: **`0x909CFC0B`**. Valore riletto dal silicio: **`0x909CF40B`**.

Il bit 11 torna 0: è un bit che l'hardware non conserva. Tutti i bit di filtro che ci servono sono confermati. Morale: **rileggi sempre** ciò che scrivi su hardware reale.

---

## 7. Cambiare canale

Frequenza centrale: `f = 2407 + 5·ch` MHz (canale 14 = 2484 MHz). Ogni canale è largo ~22 MHz, quindi solo 1, 6, 11 non si sovrappongono.

`set_channel()` (porting di `rtl8187_config` + `rtl8225_rf_set_channel`):

1. salva `TX_CONF (0xFF40)` e accende `LOOPBACK_MAC` (bit 17): nessuna trasmissione spuria durante l'aggancio del PLL;
2. calcola e applica i guadagni TX (`rtl8225z2_b_rf_set_tx_power`) dalla calibrazione EEPROM;
3. scrive la parola PLL nel registro RF `0x07` (`rtl8225_chan[ch-1]`);
4. attende, ripristina `TX_CONF` e i timer beacon/ATIM.

### 7.1 Correzione della mappa EEPROM (bug del Modulo 2)

Nel Modulo 2 usavamo la mappa dell'RTL8187 "liscio". `rtl8187_probe()` in `dev.c` (righe 1522–1614) per **RTL8187B** usa invece:

| Canali | Word EEPROM |
| :--- | :--- |
| 1–6 | `0x16..0x18` (lo, hi) |
| 7–10 | `0x3D..0x3E` (lo, hi) |
| 11 | `0x1B` byte basso |
| 12 | `0x0A` byte basso |
| 13–14 | `0x1C` (lo, hi) |

Con la mappa corretta **tutti i 14 canali** della tua WG111v3 valgono `0x9A` (CCK 10, OFDM 9) — il "canale 8 a 0x00" del Modulo 2 era un artefatto.

### 7.2 Calcolo dei guadagni (revisione BvE)

```text
cck  = 10 + 7 (non BvB) + base_cck(0)        = 17 → TX_GAIN_CCK  = 17 << 1 = 0x22
ofdm =  9 + 10 (non BvB) + base_ofdm(0)      = 19 → TX_GAIN_OFDM = 19 << 1 = 0x26
```

Confermati dalla rilettura di `0xFF9D` / `0xFF9E`.

---

## 8. L'orologio TSF

`TSFT` (`0xFF18..0xFF1F`) è un contatore a 64 bit in microsecondi usato dalle reti 802.11 per sincronizzarsi. Lo leggiamo come due `u32` Little-Endian (`lo | hi << 32`), aspettiamo 50 ms, rileggiamo.

---

## 9. Risultati reali sulla WG111v3 (sandbox `rtl8187-sandbox`)

```text
=== [Modulo 3] Init MAC/Baseband/RF RTL8225z2 & Monitor Mode ===
Revisione silicio: RTL8187BvE | ASIC rev (0xFFFE pag.1) = 0 (backend RF: 3-wire bitbang)
Init completato in 3251 ms | CMD (0xFF37)=0x0C | MSR (0xFF58)=0x10 | RX_CONF (0xFF44)=0x909CF40B

Sweep sintonizzazione canali 802.11b/g (1 -> 6 -> 11):
  Ch  1 (2412 MHz) | PLL RF 0x07 = 0x085C | TX_GAIN_CCK=0x22 | TX_GAIN_OFDM=0x26
  Ch  6 (2437 MHz) | PLL RF 0x07 = 0x0ADC | TX_GAIN_CCK=0x22 | TX_GAIN_OFDM=0x26
  Ch 11 (2462 MHz) | PLL RF 0x07 = 0x0D5C | TX_GAIN_CCK=0x22 | TX_GAIN_OFDM=0x26

Verifica clock MAC TSFT (0xFF18..0xFF1F): start=207408 µs -> +50 ms -> end=263073 µs (delta=+55665 µs)
```

Nota: il delta TSF supera 50.000 µs di qualche millisecondo perché include la latenza dei Control Transfer USB attraverso QEMU.

> Nota per chi rilegge il Modulo 2: dopo il Modulo 3 il chip resta configurato, quindi un nuovo `cargo run` legge `RCR = 0x909CF40B` invece di `0x00000001`. Il bit 6 (`9356SEL`) resta 0 e il rilevamento 93C46 è invariato. Scollegare e ricollegare la chiavetta (`scripts/usb_sandbox.py detach` / `attach`) riporta il valore di reset.

---

## 10. Esercizi

1. Modifica `main.rs` per fare lo sweep di tutti i 14 canali e confronta le parole PLL con la tabella.
2. Rimuovi `RTL818X_RX_CONF_MONITOR` da `enable_monitor_mode()` e verifica la rilettura di `RX_CONF`.
3. Misura il TSF su 500 ms invece di 50: l'errore relativo dovuto all'USB diminuisce?
4. Nel laboratorio web, spegni `MGMT` e osserva quali scenari smettono di essere ricevuti.

**Prossimo passo — Modulo 4:** leggere i frame accettati da questo filtro dall'endpoint Bulk `0x83`, decodificare `rtl8187b_rx_hdr` e il Frame Control 802.11.
