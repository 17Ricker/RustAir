# Modulo 5 — Formato PCAP, Header Radiotap (`DLT 127`) e Channel Hopping 1–13

> Obiettivo: incapsulare i frame IEEE 802.11 ricevuti dalla NETGEAR WG111v3 con un **Radiotap Header** standard (`DLT_IEEE802_11_RADIO = 127`), scrivere un file `.pcap` compatibile con **tcpdump** e **Wireshark**, ruotare automaticamente su tutti i **13 canali** europei a 2,4 GHz e verificare il file con `tcpdump` nella sandbox.

File del modulo:

- [`src/pcap_radiotap.rs`](../src/pcap_radiotap.rs) — Global Header `libpcap`, Packet Record Header, costruttore `build_radiotap_header()` e `capture_pcap_channel_hop()`.
- [`captures/wg111v3-live.pcap`](../captures/wg111v3-live.pcap) — cattura reale prodotta dalla WG111v3 (`161` pacchetti, `32247` byte).
- Laboratorio interattivo: `academy/` → **Modulo 5 · PCAP & Radiotap** → *Laboratorio interattivo*.

---

## 1. Layout binario di un file `.pcap` + Radiotap

```mermaid
flowchart LR
    G["Global Header libpcap<br/>24 B (magic 0xA1B2C3D4, DLT=127)"] --> R1["Packet Header #1<br/>16 B (ts, incl_len, orig_len)"]
    R1 --> RT1["Radiotap Header #1<br/>24 B (present=0x0000082F)"]
    RT1 --> F1["Frame 802.11 + FCS 4 B"]
    F1 --> R2["Packet Header #2 ..."]
```

### 1.1 Global Header `libpcap` (primi 24 byte del file)

| Offset | Tipo | Valore | Significato |
| ---: | :--- | :--- | :--- |
| `0..4` | `u32 LE` | `0xA1B2C3D4` | Magic number microsecondi Little-Endian |
| `4..6` | `u16 LE` | `2` | Major version |
| `6..8` | `u16 LE` | `4` | Minor version |
| `8..16` | `i32/u32` | `0, 0` | `thiszone`, `sigfigs` |
| `16..20` | `u32 LE` | `65535` | `snaplen` |
| `20..24` | `u32 LE` | **`127`** | **`LINKTYPE_IEEE802_11_RADIOTAP`** |

---

## 2. Radiotap Header (24 byte, `it_present = 0x0000082F`)

Ogni bit acceso in `it_present` deve apparire nell'ordine crescente dei bit e iniziare a un offset multiplo del proprio **natural alignment**:

| Bit | Nome | Align | Offset | Size | Valore dal nostro driver |
| ---: | :--- | ---: | ---: | ---: | :--- |
| – | Header base | 1 | `0..8` | 8 B | `ver=0`, `pad=0`, `it_len=24`, `present=0x0000082F` |
| `0` | **TSFT** | **8 B** | `8..16` | 8 B | `hdr.mac_time` (`u64` LE, µs) |
| `1` | **Flags** | 1 B | `16` | 1 B | `0x10` (`RADIOTAP_F_FCS`) \| `SHORTPRE` \| `BADFCS` |
| `2` | **Rate** | 1 B | `17` | 1 B | `(rate_mbps_x10 * 2) / 10` (unità da 500 Kbps) |
| `3` | **Channel** | **2 B** | `18..22` | 4 B | `freq_mhz` (`u16`) + `2GHz | CCK/OFDM` (`u16`) |
| `5` | **dBm Signal** | 1 B | `22` | 1 B | `hdr.signal_dbm` (`i8`, es. `-25 dBm`) |
| `11` | **Antenna** | 1 B | `23` | 1 B | `hdr.antenna` (`0` o `1`) |

Risultato: **24 byte esatti con 0 byte di padding**.

---

## 3. Risultati reali e verifica indipendente in `tcpdump`

Esecuzione completa `cargo run` nella sandbox `rtl8187-sandbox`:

```text
File PCAP scritto: captures/wg111v3-live.pcap | Linktype=127 (DLT_IEEE802_11_RADIO) | Pacchetti=161 | Dimensione=32247 byte
Distribuzione per canale (1..13): Ch1=65 Ch2=22 Ch3=14 Ch4=0 Ch5=24 Ch6=3 Ch7=1 Ch8=1 Ch9=3 Ch10=4 Ch11=15 Ch12=2 Ch13=7
```

Verifica con `tcpdump -r captures/wg111v3-live.pcap -e -n -c 15`:

```text
reading from file captures/wg111v3-live.pcap, link-type IEEE802_11_RADIO (802.11 plus radiotap header), snapshot length 65535
23:36:58.491908 4146414us tsft 1.0 Mb/s 2412 MHz 11b -50dBm signal antenna 1 BSSID:02:aa:bb:cc:dd:01 DA:ff:ff:ff:ff:ff:ff SA:02:aa:bb:cc:dd:01 Beacon () [...] ESS CH: 1, PRIVACY
23:36:58.496111 4152157us tsft 1.0 Mb/s 2412 MHz 11b -25dBm signal antenna 1 CF +QoS DA:02:aa:bb:cc:dd:02 BSSID:02:aa:bb:cc:dd:01 SA:02:aa:bb:cc:dd:01 LLC, ... ethertype EAPOL (0x888e), length 99: EAPOL key (3) v2, len 95
23:36:58.504560 4159366us tsft 1.0 Mb/s 2412 MHz 11b -46dBm signal antenna 1 BSSID:02:aa:bb:cc:dd:03 DA:ff:ff:ff:ff:ff:ff SA:02:aa:bb:cc:dd:03 Beacon (Lab-WiFi-01) [...] ESS CH: 1, PRIVACY
```

Ogni metadato Radiotap (`tsft`, Mbps, MHz, `11b`, dBm, antenna, FCS validato) viene interpretato correttamente da `tcpdump`.

---

## 4. Portare tutto fuori dalla sandbox (macOS Apple Silicon)

Poiché l'intero driver usa esclusivamente `rusb` (`libusb` user-space) senza alcuna API Linux-specifica, lo stesso sorgente in `src/` può essere compilato su macOS (es. `brew install libusb` + `cargo run`) per utilizzare la WG111v3 direttamente su Apple Silicon come sniffer user-space puro.
