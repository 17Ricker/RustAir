# Modulo 4 — Streaming Bulk `0x83 IN`, Descrittore `rtl8187b_rx_hdr` e Parser 802.11

> Obiettivo: leggere dal vivo i frame Wi-Fi ricevuti dall'antenna della NETGEAR WG111v3 (`0846:4260`) tramite trasferimenti **Bulk IN** sull'endpoint `0x83`, decodificare i 20 byte del trailer hardware `rtl8187b_rx_hdr` e parsare header MAC IEEE 802.11 ed Information Elements (SSID, Canale, WPA2/RSN) senza allocazioni inutili.

File del modulo:

- [`src/rx_80211.rs`](../src/rx_80211.rs) — loop di lettura Bulk IN su `EP_BULK_RX = 0x83`, decoder `Rtl8187bRxHdr`, parser zero-copy `ParsedFrame80211` e aggregatore Access Point.
- [`src/main.rs`](../src/main.rs) — esecuzione live sui canali 1, 6, 11 ed export del blocco `mod4` in `academy/src/data/hardware-snapshot.json`.
- Laboratorio interattivo: `academy/` → **Modulo 4 · Bulk RX & 802.11** → *Laboratorio interattivo*.

---

## 1. Dalle impostazioni su EP0 allo streaming su Endpoint `0x83 IN`

Fino al Modulo 3 abbiamo parlato solo con l'Endpoint 0 (`Control Transfer`, richieste sincrone da 1–4 byte). Ora che MAC e radio RTL8225z2 sono accesi e `RX_CONF (0xFF44)` è in Monitor Mode, ogni pacchetto catturato dall'antenna viene trasferito dal silicio verso il nostro host sull'endpoint **Bulk IN `0x83`** (`max_packet_size = 512` byte):

- `RTL8187_MAX_RX = 0x9C4` (**2500 byte**): ogni chiamata a `handle.read_bulk(0x83, &mut buf, timeout)` restituisce esattamente **un pacchetto** completo già assemblato dal chip.
- Quando non ci sono nuovi pacchetti entro il timeout (`120 ms`), `rusb` ritorna `rusb::Error::Timeout`: è normale e ci permette di verificare lo scadere del *dwell time* (`1200 ms` per canale) prima di cambiare canale con `set_channel()`.

---

## 2. Anatomia del buffer USB e di `struct rtl8187b_rx_hdr` (20 byte in coda)

A differenza di altri adattatori che premettono l'header hardware all'inizio, l'RTL8187B **accoda** la struct `rtl8187b_rx_hdr` negli **ultimi 20 byte** del trasferimento USB:

```mermaid
flowchart LR
    A["Byte 0 .. frame_len-5<br/>MAC Header + Body 802.11"] --> B["frame_len-4 .. frame_len<br/>FCS / CRC-32 (4 byte)"]
    B --> C["Padding eventuale"]
    C --> D["Ultimi 20 byte<br/>struct rtl8187b_rx_hdr"]
```

Tabella esatta dei 20 byte (`rtl8187.h` L53–63):

| Offset | Tipo C | Campo | Significato |
| ---: | :--- | :--- | :--- |
| `0..4` | `__le32` | `flags` | Bit `[11:0]` = `frame_len` (inclusi 4 B FCS); bit `[23:20]` = `rate_idx` (`0..11`); bit `13` = `CRC32_ERR`; bit `12` = `ICV_ERR`; bit `25` = `SPLCP` (Short Preamble) |
| `4..12` | `__le64` | `mac_time` | Timestamp TSF hardware a 64 bit in microsecondi |
| `12` | `u8` | `sq` | Signal Quality |
| `13` | `u8` | `rssi` | Bit `7` = antenna (`0` o `1`) |
| `14` | `u8` | `agc` | Guadagno AGC: potenza stimata `signal_dbm = 14 - agc / 2` |
| `15` | `u8` | `flags2` | Flag hardware aggiuntivi 8187B |
| `16..18` | `__le16` | `snr_long2end` | Rapporto segnale/rumore OFDM |
| `18` | `s8` | `pwdb_g12` | Potenza ricevuta OFDM con segno |
| `19` | `u8` | `fot` | Frequency Offset Tracking |

> Nota sulla formula RSSI: come spiegato nei sorgenti Linux (`dev.c` L366–380), su RTL8187B il registro `rssi` non scala linearmente col segnale reale; il driver usa quindi `14 - hdr->agc / 2` ottenendo valori realistici in dBm (es. `-23 dBm` molto vicino al router, `-74 dBm` per reti lontane).

---

## 3. Header MAC IEEE 802.11 e Frame Control

Estratti i primi `frame_len` byte (previa verifica sicura `frame_len >= 10 && frame_len + 20 <= n`), i primi 2 byte Little-Endian sono il **Frame Control**:

- **Bit `[3:2]` Type**: `0` = Management (`Beacon`, `Probe Request`, `Probe Response`, `Auth`), `1` = Control (`ACK`, `RTS`, `CTS`, `Block Ack`), `2` = Data (`Data`, `QoS Data`, `Null`).
- **Bit `[7:4]` Subtype**: identifica lo specifico sottotipo all'interno della famiglia.
- **Bit `8` ToDS / Bit `9` FromDS**: definiscono il ruolo di `Addr1` (RA/Dest), `Addr2` (TA/Src) e `Addr3` (spesso BSSID).
- **Bit `14` Protected**: vale `1` nei frame Data cifrati con WPA2/AES o WPA.

---

## 4. Information Elements (TLV) ed esclusione dei 4 byte FCS

Nei frame **Beacon** (`subtype 8`) e **Probe Response** (`subtype 5`):

1. Offset `0..24`: MAC Header (Frame Control, Duration, Addr1..3, Sequence Control).
2. Offset `24..36`: 12 byte di campi fissi (`Timestamp` 8 B, `Beacon Interval` 2 B, `Capability Info` 2 B — bit `4` = Privacy).
3. Offset `36..(frame_len - 4)`: sequenza **TLV** (`Tag` 1 B, `Len` 1 B, `Valore` `Len` B):
   - **Tag `0` (SSID)**: nome testuale della rete Wi-Fi (oppure lunghezza `0` o byte `0x00` per reti `<Hidden>`).
   - **Tag `3` (DS Parameter Set)**: canale `1..14` su cui trasmette l'Access Point.
   - **Tag `48` (RSN)**: presenza di sicurezza **WPA2/AES**.
   - **Tag `221` (Vendor Specific)** con OUI `00:50:F2:01`: sicurezza **WPA**.

> Regola fondamentale di sicurezza (Rust vs C): bisogna sottrarre i **4 byte finali di FCS** (`frame.len().saturating_sub(4)`) prima di iterare i TLV e controllare sempre `pos + 2 <= body_end && pos + len <= body_end`. In questo modo byte di checksum o frame troncati non causano mai letture fuori banda.

---

## 5. Risultato reale catturato sulla NETGEAR WG111v3 (`rtl8187-sandbox`)

Esecuzione di `cargo run` con dwell time `1200 ms` su canali `1, 6, 11`:

```text
Cattura completata (1200 ms/canale su Ch 1, 6, 11): 152 transfer USB -> 152 frame validi (Mgmt=119, Ctrl=8, Data=25, CRC_err=0)
  Ch  1 (2412 MHz): 89 frame (Mgmt=65, Ctrl=3, Data=21, CRC_err=0)
  Ch  6 (2437 MHz): 20 frame (Mgmt=17, Ctrl=2, Data=1, CRC_err=0)
  Ch 11 (2462 MHz): 43 frame (Mgmt=37, Ctrl=3, Data=3, CRC_err=0)
```

Sono stati individuati e decodificati **14 Access Point reali** circostanti (`-23 dBm` fino a `-74 dBm`), completi di BSSID, SSID, canale, beacon count e cifratura (`WPA2/RSN`, `WPA/WPA2`, `Open`).

---

## 6. Esercizi

1. Aumenta `dwell_ms` da `1200` a `2500` ms su tutti i canali `1..=13` e osserva se compaiono nuovi Probe Request dei dispositivi mobili intorno a te.
2. Accendi il bit `RTL818X_RX_CONF_FCS` (`1 << 5`) in [`src/rtl8187b.rs`](../src/rtl8187b.rs) e verifica quanti pacchetti arrivano con `crc32_err = true` su canali congestionati.
3. Confronta `mac_time` del trailer con il registro `TSFT` letto nel Modulo 3: verifica la corrispondenza temporale.

**Prossimo passo — Modulo 5:** impacchettare questi frame grezzi con header **Radiotap (`DLT_IEEE802_11_RADIO = 127`)** e generare un vero file `.pcap` apribile con `tcpdump` e Wireshark!
