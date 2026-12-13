<p align="center"><img src="docs/media/icon.svg" width="112" alt="Icona rtl8187-macos-rs"></p>

<h1 align="center">rtl8187-macos-rs</h1>

<p align="center"><b>Comunica direttamente con un adattatore Wi-Fi 2,4 GHz in Rust user-space puro.</b><br>
Un driver hardware in 7 moduli, sniffer passivo IEEE 802.11 e Academy interattiva per Realtek RTL8187B (<code>0846:4260</code>).<br>
Nessun kernel extension su macOS, nessuna iniezione di pacchetti, nessuna telemetria di rete.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--2.0--only-1c1d22?style=flat-square" alt="Licenza GPL-2.0-only"></a>
  <img src="https://img.shields.io/badge/Rust-1.75%2B-1c1d22?style=flat-square" alt="Rust 1.75 o superiore">
  <img src="https://img.shields.io/badge/RTL8187B-0846%3A4260-1b6c80?style=flat-square" alt="Realtek RTL8187B 0846:4260">
  <a href="https://github.com/17Ricker/rtl8187-macos-rs/actions/workflows/ci.yml"><img src="https://github.com/17Ricker/rtl8187-macos-rs/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://17ricker.github.io/rtl8187-macos-rs/?lang=it"><img src="https://img.shields.io/badge/Academy-Live%20Demo-1b6c80?style=flat-square" alt="Academy interattiva"></a>
</p>

<p align="center"><a href="README.md">English</a> · <b>Italiano</b> · <a href="README.es.md">Español</a></p>

<p align="center"><img src="docs/media/it/academy-overview.png" width="820" alt="Panoramica della rtl8187-rs Academy con telemetria hardware, grafico TX Power EEPROM e percorso in 7 moduli"></p>

## Perché

Scrivere o studiare un driver wireless di solito significa compilare moduli del kernel in C, rischiare kernel panic e scontrarsi con la firma dei driver — soprattutto su macOS Apple Silicon, dove chiavette storiche come la NETGEAR WG111v3 (`0846:4260`) hanno perso il supporto ufficiale da anni.

`rtl8187-macos-rs` porta l'intera pipeline del driver in **Rust user-space senza privilegi di kernel** sopra `libusb` (`rusb`), eseguita al sicuro dentro una VM Linux isolata con passthrough USB (`rtl8187-sandbox` su Lima/QEMU). Ogni scrittura su registro, fronte di clock sulla EEPROM Microwire, formula PLL e decodifica 802.11 è documentata e verificabile passo dopo passo nell'Academy interattiva.

## Cosa include

Indici multilingua dei moduli: [`docs/README.it.md`](docs/README.it.md) · [`docs/README.en.md`](docs/README.en.md) · [`docs/README.es.md`](docs/README.es.md)

| Modulo | Argomento | Sorgenti & Guida |
| :--- | :--- | :--- |
| **Modulo 0** | Kernel vs User-Space, USB 2.0 Control/Bulk, Architettura RTL8187B | [`docs/modulo-00-fondamenti-da-zero.md`](docs/modulo-00-fondamenti-da-zero.md) |
| **Modulo 1** | `rusb`/`libusb`, Sandbox QMP isolata, 9 Endpoint, registri CSR `0xFF00..0xFF05` | [`src/usb_io.rs`](src/usb_io.rs), [`docs/modulo-01-usb-sandbox-e-registri.md`](docs/modulo-01-usb-sandbox-e-registri.md) |
| **Modulo 2** | Bit-banging 4-wire EEPROM Microwire `93C46` (`0xFF50`) | [`src/eeprom.rs`](src/eeprom.rs), [`docs/modulo-02-eeprom-93c46-bitbanging.md`](docs/modulo-02-eeprom-93c46-bitbanging.md) |
| **Modulo 3** | Init MAC (`85` scritture paginate), Monitor `RX_CONF (0xFF44)`, PLL `RTL8225z2` & TSF | [`src/rtl8187b.rs`](src/rtl8187b.rs), [`src/rf_rtl8225.rs`](src/rf_rtl8225.rs), [`docs/modulo-03-init-mac-monitor-rtl8225.md`](docs/modulo-03-init-mac-monitor-rtl8225.md) |
| **Modulo 4** | Cattura Bulk IN `0x83`, trailer `rtl8187b_rx_hdr` (`20 B`), parser 802.11 + TLV | [`src/rx_80211.rs`](src/rx_80211.rs), [`docs/modulo-04-bulk-rx-80211-parser.md`](docs/modulo-04-bulk-rx-80211-parser.md) |
| **Modulo 5** | Writer `libpcap` + Radiotap (`DLT 127`) e channel hopping europeo 1–13 | [`src/pcap_radiotap.rs`](src/pcap_radiotap.rs), [`docs/modulo-05-pcap-radiotap-channel-hopping.md`](docs/modulo-05-pcap-radiotap-channel-hopping.md) |
| **Modulo 6** | Server HTTP/SSE a zero dipendenze (`:5188`) e sintonia radio dal browser | [`src/live_server.rs`](src/live_server.rs), [`docs/modulo-06-streaming-live-sse-dashboard.md`](docs/modulo-06-streaming-live-sse-dashboard.md) |

<p align="center"><img src="docs/media/en/academy-live-lab.png" width="820" alt="Dashboard Live SSE Modulo 6 con selettore canali 1-13 e controllo spettro in tempo reale"></p>

## Come funziona

```text
WG111v3 fisica (0846:4260)
  ├── USB Control EP0 (bRequest = 0x05, wIndex = pagina 0..3)
  │     ├── CSR IDR0..5 (0xFF00..0xFF05) & RCR / RX_CONF (0xFF44)
  │     ├── Bit-banging Microwire 93C46 su EEPROM_CMD (0xFF50)
  │     ├── rtl8187b_init_hw (85 scritture paginate) & PLL RTL8225z2 3-wire (0xFF80)
  │     └── Spegnimento pulito: rtl8187b_stop (RF stop + ANAPARAM_OFF + VCOOFF)
  └── USB Bulk IN EP 0x83 (trasferimenti da 2500 B)
        ├── Trailer hardware RTL8187B da 20 B (flag, TSF mac_time, AGC -> dBm)
        ├── Parser zero-copy IEEE 802.11 MAC + TLV (Beacon, Probe, Ctrl, Data)
        ├── Writer standard libpcap + Radiotap 24 B (DLT_IEEE802_11_RADIO = 127)
        └── Stream live loopback HTTP/SSE (127.0.0.1:5188 -> Academy :5187)
```

1. **Rilevamento e verifica:** acquisisce l'interfaccia USB `0`, legge la firma EEPROM `0x8129` (`93C46`) e verifica che i registri `IDR0..5` coincidano con le word EEPROM `0x07..0x09`.
2. **Accensione radio e Monitor Mode:** esegue le 85 scritture di `rtl8187b_init_hw`, inizializza la radio `RTL8225z2`, imposta `RX_CONF (0xFF44)` in modalità monitor e sintonizza i canali 2,4 GHz `1..13`.
3. **Cattura o streaming live:** riceve frame grezzi da Bulk IN `0x83`, decodifica il trailer da 20 byte, esporta file `.pcap` compatibili con Wireshark oppure trasmette gli eventi SSE verso l'[Academy interattiva](https://17ricker.github.io/rtl8187-macos-rs/?lang=it).

## Requisiti

- **Toolchain Rust:** `>= 1.75` (`rustc`, `cargo`) + `libusb-1.0` (`libusb-1.0-0-dev` e `pkg-config` su Debian/Ubuntu)
- **Node.js e npm:** `>= 20` (per [`academy/`](academy/))
- **Python:** `>= 3.10` (per gli script in `scripts/`)
- **Isolamento opzionale su macOS:** `Lima` + `QEMU` ([`sandbox/lima-sandbox.yaml`](sandbox/lima-sandbox.yaml)) per il passthrough USB senza installare driver sull'host

## Avvio rapido

### Esplorare senza hardware

Puoi eseguire tutti i test unitari (parser, EEPROM, PLL, validazione CORS) e avviare l'Academy su qualsiasi computer, senza chiavetta USB:

```bash
git clone https://github.com/17Ricker/rtl8187-macos-rs.git
cd rtl8187-macos-rs

cargo test --verbose
cd academy && npm ci && npx tsc --noEmit && npm run dev
```

Oppure apri subito la demo online su **[17ricker.github.io/rtl8187-macos-rs](https://17ricker.github.io/rtl8187-macos-rs/?lang=it)**.

### Eseguire su hardware reale (VM Lima/QEMU su macOS)

```bash
# 1. Avvia la sandbox Linux isolata e collega la NETGEAR WG111v3 (0846:4260) via QMP
limactl start sandbox/lima-sandbox.yaml --name rtl8187-sandbox
python3 scripts/usb_sandbox.py attach

# 2. Esegue il percorso completo Moduli 1..5 con spegnimento pulito della radio
limactl shell --workdir /workspace/rtl8187-macos-rs rtl8187-sandbox -- cargo run

# 3. Cattura CLI standalone di 10s con channel hopping -> file .pcap Radiotap
limactl shell --workdir /workspace/rtl8187-macos-rs rtl8187-sandbox -- \
  cargo run -- --sniff --duration 10 --out captures/sniff.pcap

# 4. Avvia lo stream HTTP/SSE (:5188) per la Dashboard Live del Modulo 6
limactl shell --workdir /workspace/rtl8187-macos-rs rtl8187-sandbox -- \
  cargo run -- --live --port 5188
```

## Privacy e sicurezza

- **Solo ricezione passiva (RX-only):** non esiste alcuna funzione di packet injection, deauth o trasmissione radio attiva.
- **Bridge HTTP/SSE solo loopback:** il Modulo 6 ascolta esclusivamente su `127.0.0.1` e accetta CORS solo da origini esatte `http://127.0.0.1[:porta]` / `http://localhost[:porta]`.
- **Zero BSSID reali o path locali:** le catture (`captures/`, `*.pcap`) sono escluse dal `.gitignore`; lo snapshot in [`hardware-snapshot.json`](academy/src/data/hardware-snapshot.json) usa indirizzi MAC di laboratorio (`02:1E:2A:00:00:01` / `02:AA:BB:CC:DD:XX`) e SSID sintetici (`Lab-WiFi-01..N`).
- **Audit automatico:** sia l'hook [`pre-commit`](scripts/privacy_audit.py) sia la [CI su GitHub Actions](.github/workflows/ci.yml) eseguono `python3 scripts/privacy_audit.py` ad ogni modifica.

## FAQ

**Serve la chiavetta fisica WG111v3 per studiare il progetto?**
No. I test unitari e l'intera Academy interattiva in 7 moduli (lezioni, confronti C ↔ Rust, laboratori e quiz) funzionano subito con lo snapshot anonimizzato incluso.

**Installa estensioni kernel o driver sul Mac?**
No. L'accesso USB rimane confinato nella VM Linux `Lima`/`QEMU` (`rtl8187-sandbox`) tramite passthrough `usb-host`, lasciando intatto macOS.

**Può inviare pacchetti o disconnettere client Wi-Fi?**
No. Il driver configura `RX_CONF` solo per ricezione passiva ed esegue in uscita il solo spegnimento ordinato della radio.

**Cosa devo fare se catturo pacchetti reali prima di un commit?**
`.gitignore` blocca già `captures/` e tutti i file `*.pcap*`. Se rigeneri `academy/src/data/hardware-snapshot.json`, lancia prima `python3 scripts/sanitize_snapshot.py --in-place` e poi `python3 scripts/privacy_audit.py`.

## Architettura

```text
src/
├── main.rs            CLI (--help, --sniff, --live), runner Moduli 1..5 ed export snapshot
├── usb_io.rs          Control EP0 read/write, ispezione 9 endpoint, lettura CSR IDR0..5
├── eeprom.rs          Bit-banging 93C46/93C56 Microwire a 4 fili e decodifica TX power/MAC
├── rtl8187b.rs        85 scritture paginate di init, Monitor RX_CONF (0xFF44), TSF e stop
├── rf_rtl8225.rs      Sintetizzatore PLL RTL8225z2 a 3 fili (ch 1..14) e cambio canale
├── rx_80211.rs        Streaming Bulk IN 0x83, decodifica trailer 20 B, parser 802.11 + TLV
├── pcap_radiotap.rs   Writer libpcap + header Radiotap 24 B e channel hopping 1..13
└── live_server.rs     Server HTTP/1.1 + hub SSE loopback con validazione CORS rigorosa
academy/               Web app didattica TypeScript + Vite senza framework (EN / IT / ES)
docs/                  Guide approfondite dei moduli e media della documentazione
scripts/               privacy_audit.py, sanitize_snapshot.py, usb_sandbox.py
sandbox/               Configurazione VM isolata Lima/QEMU Ubuntu ARM64 USB-passthrough
```

## Sicurezza

Consulta [SECURITY.md](SECURITY.md) per i dettagli su isolamento loopback HTTP/SSE, avvertenze sulla geolocalizzazione BSSID e segnalazione privata delle vulnerabilità tramite GitHub Security Advisories.

## Licenza

[GPL-2.0-only](LICENSE) © 2026 17Ricker — Definizioni dei registri e sequenze di inizializzazione portate dal driver upstream del kernel Linux `drivers/net/wireless/realtek/rtl818x/rtl8187/` (Michael Wu, Andrea Merello e collaboratori Realtek).
