[English](README.en.md) · [Italiano](README.it.md) · [Español](README.es.md)

# Technical Handbook Index (English)

This directory contains the 7 full-length technical chapters (detailed walkthroughs, register tables, diagrams, and silicon logs). All 7 modules are also interactive inside [`academy/`](../academy/) with an **EN / IT / ES** UI switcher.

| Module | Title | Key Registers & Artifacts | Chapter Link |
| :--- | :--- | :--- | :--- |
| **0** | Kernel vs User-Space, USB 2.0 & Hardware Rust | Setup Packet EP0, `LE/BE`, Bitmasking | [`modulo-00-fondamenti-da-zero.md`](modulo-00-fondamenti-da-zero.md) |
| **1** | USB Enumeration, Sandbox & CSR `IDR0..IDR5` | `EP 0x83`, `0xFF00..0xFF05` | [`modulo-01-usb-sandbox-e-registri.md`](modulo-01-usb-sandbox-e-registri.md) |
| **2** | 4-Wire Microwire `93C46` EEPROM Bit-Banging | `EEPROM_CMD (0xFF50)`, `RCR_9356SEL`, `0x8129` | [`modulo-02-eeprom-93c46-bitbanging.md`](modulo-02-eeprom-93c46-bitbanging.md) |
| **3** | MAC Init, Monitor Mode `RX_CONF` & `RTL8225z2` | `ANAPARAM*`, `PGSELECT (0..3)`, `0xFF44`, `RF 0x07` | [`modulo-03-init-mac-monitor-rtl8225.md`](modulo-03-init-mac-monitor-rtl8225.md) |
| **4** | Bulk IN `0x83`, `rtl8187b_rx_hdr` & 802.11 Parser | 20 B trailer, `signal = 14 - agc/2`, TLV SSID/RSN | [`modulo-04-bulk-rx-80211-parser.md`](modulo-04-bulk-rx-80211-parser.md) |
| **5** | `libpcap` + Radiotap (`DLT 127`) & Hopping 1–13 | `0xA1B2C3D4`, `present = 0x0000082F`, `tcpdump` | [`modulo-05-pcap-radiotap-channel-hopping.md`](modulo-05-pcap-radiotap-channel-hopping.md) |
| **6** | Zero-Dependency HTTP/SSE Live Stream (`:5188`) | `/events`, `/api/status`, `/api/channel`, `AtomicU8` | [`modulo-06-streaming-live-sse-dashboard.md`](modulo-06-streaming-live-sse-dashboard.md) |
