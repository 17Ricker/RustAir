[English](README.en.md) · [Italiano](README.it.md) · [Español](README.es.md)

# Indice Tecnico della Documentazione (Italiano)

Questa cartella contiene tutti i 7 capitoli del percorso didattico passo-passo, dai fondamenti USB/hardware fino allo streaming live HTTP/SSE nella web app [`academy/`](../academy/) dotata di selettore lingua **EN / IT / ES**.

| Modulo | Titolo | Registri e Componenti Chiave | Capitolo |
| :--- | :--- | :--- | :--- |
| **0** | Fondamenti da zero: Kernel vs User-Space, USB 2.0, Rust | Setup Packet EP0, `LE/BE`, Bitmasking | [`modulo-00-fondamenti-da-zero.md`](modulo-00-fondamenti-da-zero.md) |
| **1** | Primo Contatto Hardware: `rusb`, Endpoint e CSR | `EP 0x83`, `0xFF00..0xFF05` | [`modulo-01-usb-sandbox-e-registri.md`](modulo-01-usb-sandbox-e-registri.md) |
| **2** | Bit-Banging EEPROM Seriale Microwire `93C46` | `EEPROM_CMD (0xFF50)`, `RCR_9356SEL`, `0x8129` | [`modulo-02-eeprom-93c46-bitbanging.md`](modulo-02-eeprom-93c46-bitbanging.md) |
| **3** | Init MAC, Monitor Mode `RX_CONF` e Radio `RTL8225z2` | `ANAPARAM*`, `PGSELECT (0..3)`, `0xFF44`, `RF 0x07` | [`modulo-03-init-mac-monitor-rtl8225.md`](modulo-03-init-mac-monitor-rtl8225.md) |
| **4** | Streaming Bulk `0x83`, `rtl8187b_rx_hdr` e Parser 802.11 | Trailer 20 B, `14 - agc/2`, TLV SSID/RSN | [`modulo-04-bulk-rx-80211-parser.md`](modulo-04-bulk-rx-80211-parser.md) |
| **5** | Formato `libpcap`, Radiotap (`DLT 127`) & Hopping 1–13 | `0xA1B2C3D4`, `present = 0x0000082F`, `tcpdump` | [`modulo-05-pcap-radiotap-channel-hopping.md`](modulo-05-pcap-radiotap-channel-hopping.md) |
| **6** | Streaming Live HTTP/SSE (`:5188`) e Controllo Radio | `/events`, `/api/status`, `/api/channel`, `AtomicU8` | [`modulo-06-streaming-live-sse-dashboard.md`](modulo-06-streaming-live-sse-dashboard.md) |
