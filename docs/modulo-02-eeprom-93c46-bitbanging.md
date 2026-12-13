# Modulo 2 — Bit-Banging EEPROM Seriale `93C46` via `EEPROM_CMD`

In questo modulo abbiamo completato la lettura integrale dei **128 byte (64 word a 16 bit)** della memoria non volatile della tua **NETGEAR WG111v3**, portando in Rust il protocollo seriale **Microwire a 4 fili** dal kernel Linux (`drivers/misc/eeprom/eeprom_93cx6.c` e `rtl8187/dev.c`).

---

## 1. Rilevamento `93C46` vs `93C56` via `RCR` (`0xFF44`)

Prima di leggere la EEPROM bisogna sapere se gli indirizzi sono a **6 bit** (`93C46`, 64 word) o **8 bit** (`93C56`, 256 word).
In [`src/eeprom.rs`](../src/eeprom.rs) (`Eeprom93cx6::detect_and_new`) leggiamo `CSR_RCR` (`0xFF44`, `u32` Little-Endian) e controlliamo il bit 6 (`RTL818X_RCR_9356SEL = 1 << 6`):

- Valore letto sulla WG111v3: `RCR = 0x00000001` → bit 6 = `0` → **`93C46` (6-bit address, 64 word)**.

---

## 2. Il protocollo Microwire a 4 fili su `EEPROM_CMD` (`0xFF50`)

I 4 pin fisici della `93C46` sono mappati sui bit `0..3` del registro `EEPROM_CMD` (`0xFF50`):

- **Bit 0 (`0x01`) — `EEDO`:** Data Out (EEPROM → Host)
- **Bit 1 (`0x02`) — `EEDI`:** Data In (Host → EEPROM)
- **Bit 2 (`0x04`) — `EESK`:** Serial Clock
- **Bit 3 (`0x08`) — `EECS`:** Chip Select
- **Bit [7:6] — Modalità:** `0x80` (`PROGRAM`) per pilotare i pin manualmente, `0x00` (`NORMAL`) a fine lettura.

Ogni lettura di word esegue: `startup()` → `write_bits((0b110 << 6) | word, 9)` → `read_bits(16)` → `cleanup()` → ripristino `EEPROM_CMD_NORMAL`.

---

## 3. Dati reali estratti dalla WG111v3 ed esportati in `academy/`

- **ID Code Word (`0x00`):** `0x8129` (valida)
- **VID:PID (`0x01..0x02`):** `4608:6042` (`0x0846:0x4260` in ordine byte USB)
- **RF Chip ID (`0x06`):** `0x06`
- **MAC Address (`0x07..0x09`):** `02:1E:2A:00:00:01` (esempio anonimizzato, identico ai registri `IDR0..IDR5` del Modulo 1!)
- **Stringhe USB (`0x1D..0x30`):** `"Manufacturer_NETGEAR"` e `"NETGEAR WG111v3"`
- **Calibrazione TX Power Canali 1–14 (`0x16..0x18`, `0x1B..0x1C`, `0x3D..0x3E`):** `0x9A` (`CCK=10, OFDM=9`) sui canali 1–7 e 9–14, `0x00` sul byte alto di `0x1B` (canale 8).

Tutti questi dati reali sono salvati in [`academy/src/data/hardware-snapshot.json`](../academy/src/data/hardware-snapshot.json) e resi interattivi nell'app didattica unificata **TypeScript + Vite** dentro [`academy/`](../academy/).
