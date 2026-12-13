[English](README.en.md) · [Italiano](README.it.md) · [Español](README.es.md)

# Índice Técnico de Documentación (Español)

Esta carpeta reúne los 7 capítulos completos del curso práctico con tablas de registros, diagramas y capturas verificadas sobre silicio. Todos los módulos están también integrados en la aplicación web interactiva [`academy/`](../academy/) con selector de idioma **EN / IT / ES**.

| Módulo | Título | Registros y Artefactos Clave | Capítulo |
| :--- | :--- | :--- | :--- |
| **0** | Kernel vs User-Space, USB 2.0 y Rust de bajo nivel | Setup Packet EP0, `LE/BE`, Bitmasking | [`modulo-00-fondamenti-da-zero.md`](modulo-00-fondamenti-da-zero.md) |
| **1** | Enumeración USB, Sandbox y CSR `IDR0..IDR5` | `EP 0x83`, `0xFF00..0xFF05` | [`modulo-01-usb-sandbox-e-registri.md`](modulo-01-usb-sandbox-e-registri.md) |
| **2** | Bit-Banging EEPROM Microwire `93C46` | `EEPROM_CMD (0xFF50)`, `RCR_9356SEL`, `0x8129` | [`modulo-02-eeprom-93c46-bitbanging.md`](modulo-02-eeprom-93c46-bitbanging.md) |
| **3** | Init MAC, Monitor Mode `RX_CONF` y Radio `RTL8225z2` | `ANAPARAM*`, `PGSELECT (0..3)`, `0xFF44`, `RF 0x07` | [`modulo-03-init-mac-monitor-rtl8225.md`](modulo-03-init-mac-monitor-rtl8225.md) |
| **4** | Streaming Bulk `0x83`, `rtl8187b_rx_hdr` y Parser 802.11 | Trailer 20 B, `14 - agc/2`, TLV SSID/RSN | [`modulo-04-bulk-rx-80211-parser.md`](modulo-04-bulk-rx-80211-parser.md) |
| **5** | Formato `libpcap` + Radiotap (`DLT 127`) y Hopping 1–13 | `0xA1B2C3D4`, `present = 0x0000082F`, `tcpdump` | [`modulo-05-pcap-radiotap-channel-hopping.md`](modulo-05-pcap-radiotap-channel-hopping.md) |
| **6** | Streaming en Vivo HTTP/SSE (`:5188`) y Control Radio | `/events`, `/api/status`, `/api/channel`, `AtomicU8` | [`modulo-06-streaming-live-sse-dashboard.md`](modulo-06-streaming-live-sse-dashboard.md) |
