<p align="center"><img src="docs/media/icon.svg" width="112" alt="rtl8187-macos-rs icon"></p>

<h1 align="center">rtl8187-macos-rs</h1>

<p align="center"><b>Talk directly to a 2.4 GHz Wi-Fi adapter in pure user-space Rust.</b><br>
A 7-module hardware driver, passive IEEE 802.11 sniffer, and interactive Academy for Realtek RTL8187B (<code>0846:4260</code>).<br>
No kernel extensions, no packet injection, no network telemetry.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--2.0--only-1c1d22?style=flat-square" alt="GPL-2.0-only license"></a>
  <img src="https://img.shields.io/badge/Rust-1.75%2B-1c1d22?style=flat-square" alt="Rust 1.75 or later">
  <img src="https://img.shields.io/badge/RTL8187B-0846%3A4260-1b6c80?style=flat-square" alt="Realtek RTL8187B 0846:4260">
  <a href="https://github.com/17Ricker/rtl8187-macos-rs/actions/workflows/ci.yml"><img src="https://github.com/17Ricker/rtl8187-macos-rs/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://17ricker.github.io/rtl8187-macos-rs/"><img src="https://img.shields.io/badge/Academy-Live%20Demo-1b6c80?style=flat-square" alt="Interactive Academy"></a>
</p>

<p align="center"><b>English</b> · <a href="README.it.md">Italiano</a> · <a href="README.es.md">Español</a></p>

<p align="center"><img src="docs/media/en/academy-overview.png" width="820" alt="rtl8187-rs Interactive Academy overview showing telemetry, EEPROM calibration chart, and 7 hardware modules"></p>

## Why

Writing or understanding a wireless driver usually means building C kernel modules, risking kernel panics, and fighting OS driver signing — especially on macOS Apple Silicon, where legacy USB dongles like the NETGEAR WG111v3 (`0846:4260`) lost official support years ago.

`rtl8187-macos-rs` moves the entire driver pipeline into **unprivileged user-space Rust** over `libusb` (`rusb`), running safely inside an isolated Linux VM with USB passthrough (`rtl8187-sandbox` on Lima/QEMU). Every register write, Microwire EEPROM clock edge, PLL frequency calculation, and 802.11 trailer decode is documented and verifiable step by step in an interactive browser Academy.

## What's inside

Multilingual curriculum guides: [`docs/README.en.md`](docs/README.en.md) · [`docs/README.it.md`](docs/README.it.md) · [`docs/README.es.md`](docs/README.es.md)

| Module | Topic | Implementation & Guide |
| :--- | :--- | :--- |
| **Module 0** | Kernel vs. user-space, USB 2.0 Control/Bulk, RTL8187B map | [`docs/modulo-00-fondamenti-da-zero.md`](docs/modulo-00-fondamenti-da-zero.md) |
| **Module 1** | `rusb`/`libusb`, QMP sandbox isolation, 9 endpoints, CSR `0xFF00..0xFF05` | [`src/usb_io.rs`](src/usb_io.rs), [`docs/modulo-01-usb-sandbox-e-registri.md`](docs/modulo-01-usb-sandbox-e-registri.md) |
| **Module 2** | 4-wire Microwire `93C46` EEPROM bit-banging (`0xFF50`) | [`src/eeprom.rs`](src/eeprom.rs), [`docs/modulo-02-eeprom-93c46-bitbanging.md`](docs/modulo-02-eeprom-93c46-bitbanging.md) |
| **Module 3** | MAC init (`85` paged writes), Monitor `RX_CONF (0xFF44)`, `RTL8225z2` PLL & TSF | [`src/rtl8187b.rs`](src/rtl8187b.rs), [`src/rf_rtl8225.rs`](src/rf_rtl8225.rs), [`docs/modulo-03-init-mac-monitor-rtl8225.md`](docs/modulo-03-init-mac-monitor-rtl8225.md) |
| **Module 4** | Bulk IN `0x83` capture, `rtl8187b_rx_hdr` (`20 B`), 802.11 + TLV parser | [`src/rx_80211.rs`](src/rx_80211.rs), [`docs/modulo-04-bulk-rx-80211-parser.md`](docs/modulo-04-bulk-rx-80211-parser.md) |
| **Module 5** | `libpcap` + Radiotap (`DLT 127`) writer & European 1–13 channel hopping | [`src/pcap_radiotap.rs`](src/pcap_radiotap.rs), [`docs/modulo-05-pcap-radiotap-channel-hopping.md`](docs/modulo-05-pcap-radiotap-channel-hopping.md) |
| **Module 6** | Zero-dependency HTTP/SSE stream (`:5188`) & browser radio tuning | [`src/live_server.rs`](src/live_server.rs), [`docs/modulo-06-streaming-live-sse-dashboard.md`](docs/modulo-06-streaming-live-sse-dashboard.md) |

<p align="center"><img src="docs/media/en/academy-live-lab.png" width="820" alt="Module 6 Live SSE Dashboard showing channel selector 1-13 and real-time spectrum controls"></p>

## How it works

```text
Physical WG111v3 (0846:4260)
  ├── USB Control EP0 (bRequest = 0x05, wIndex = page 0..3)
  │     ├── CSR IDR0..5 (0xFF00..0xFF05) & RCR / RX_CONF (0xFF44)
  │     ├── 93C46 Microwire bit-bang over EEPROM_CMD (0xFF50)
  │     ├── rtl8187b_init_hw (85 paged writes) & RTL8225z2 3-wire PLL (0xFF80)
  │     └── Clean shutdown: rtl8187b_stop (RF stop + ANAPARAM_OFF + VCOOFF)
  └── USB Bulk IN EP 0x83 (2500 B transfers)
        ├── 20-byte RTL8187B hardware trailer (flags, TSF mac_time, AGC -> dBm)
        ├── Zero-copy IEEE 802.11 MAC + TLV parser (Beacon, Probe, Ctrl, Data)
        ├── Standard libpcap + 24 B Radiotap writer (DLT_IEEE802_11_RADIO = 127)
        └── Loopback HTTP/SSE live stream (127.0.0.1:5188 -> Academy :5187)
```

1. **Detect & unlock:** Claims interface `0` with `kernel_driver` detached, verifies EEPROM `0x8129` (`93C46`), and confirms MAC registers `IDR0..5` match EEPROM words `0x07..0x09`.
2. **Power up radio & monitor:** Executes the 85-write `rtl8187b_init_hw` sequence, boots the `RTL8225z2` analog front-end, sets Monitor Mode in `RX_CONF (0xFF44)`, and tunes 2.4 GHz channels `1..13` (`0xFF80`).
3. **Stream or save:** Reads raw Bulk `0x83` frames, strips the 20-byte hardware trailer, writes standard Wireshark-compatible `.pcap` files, or pushes SSE frames straight to the [live Academy](https://17ricker.github.io/rtl8187-macos-rs/).

## Requirements

- **Rust toolchain:** `>= 1.75` (`rustc`, `cargo`) + `libusb-1.0` (`libusb-1.0-0-dev` and `pkg-config` on Debian/Ubuntu)
- **Node.js & npm:** `>= 20` (for [`academy/`](academy/))
- **Python:** `>= 3.10` (for helper scripts in `scripts/`)
- **Optional macOS isolation:** `Lima` + `QEMU` ([`sandbox/lima-sandbox.yaml`](sandbox/lima-sandbox.yaml)) for USB passthrough without installing drivers on macOS

## Quick start

### Explore without hardware

You can run all deterministic parser/EEPROM/PLL/CORS tests and launch the interactive Academy on any machine — no USB dongle needed:

```bash
git clone https://github.com/17Ricker/rtl8187-macos-rs.git
cd rtl8187-macos-rs

cargo test --verbose
cd academy && npm ci && npx tsc --noEmit && npm run dev
```

Or open the hosted demo directly at **[17ricker.github.io/rtl8187-macos-rs](https://17ricker.github.io/rtl8187-macos-rs/)**.

### Run on physical hardware (Lima/QEMU VM on macOS)

```bash
# 1. Start the isolated Linux sandbox and attach NETGEAR WG111v3 (0846:4260) via QMP
limactl start sandbox/lima-sandbox.yaml --name rtl8187-sandbox
python3 scripts/usb_sandbox.py attach

# 2. Run the full Modules 1..5 pipeline + safe radio shutdown
limactl shell --workdir /workspace/rtl8187-macos-rs rtl8187-sandbox -- cargo run

# 3. Standalone 10s channel-hopping capture -> Wireshark Radiotap .pcap
limactl shell --workdir /workspace/rtl8187-macos-rs rtl8187-sandbox -- \
  cargo run -- --sniff --duration 10 --out captures/sniff.pcap

# 4. Live HTTP/SSE stream (:5188) for Module 6 Live Dashboard
limactl shell --workdir /workspace/rtl8187-macos-rs rtl8187-sandbox -- \
  cargo run -- --live --port 5188
```

## Privacy & safety

- **Strictly passive RX:** No packet injection, deauthentication, or transmit routines exist in this codebase.
- **Loopback-only HTTP/SSE:** Module 6 binds strictly to `127.0.0.1` and validates `Origin` against exact `http://127.0.0.1[:port]` / `http://localhost[:port]` values.
- **No leaked BSSIDs or paths:** Captures (`captures/`, `*.pcap`) are gitignored; public Academy fixtures in [`hardware-snapshot.json`](academy/src/data/hardware-snapshot.json) use locally administered lab MACs (`02:1E:2A:00:00:01` / `02:AA:BB:CC:DD:XX`) and synthetic SSIDs (`Lab-WiFi-01..N`).
- **Automated leak checks:** Both [`.git/hooks/pre-commit`](scripts/privacy_audit.py) and [GitHub Actions CI](.github/workflows/ci.yml) run `python3 scripts/privacy_audit.py` on every change.

## FAQ

**Do I need a physical WG111v3 dongle to learn from the project?**
No. All unit tests, the 7-module Academy (`Overview`, lessons, C ↔ Rust comparisons, interactive registers/EEPROM/Radiotap labs, and quizzes) work out of the box with the included anonymized snapshot.

**Does it install any kext or driver on my Mac?**
No. On macOS, USB access stays inside the `Lima`/`QEMU` Linux VM (`rtl8187-sandbox`) via QEMU's `usb-host` QMP passthrough, leaving the host OS untouched.

**Can it inject packets or deauthenticate clients?**
No. It configures Receive Configuration (`RX_CONF`) for passive capture and implements only TX power lookup / clean radio power-down.

**What happens if I run real captures before committing?**
`.gitignore` excludes `captures/` and `*.pcap*`. If you regenerate `academy/src/data/hardware-snapshot.json`, run `python3 scripts/sanitize_snapshot.py --in-place` followed by `python3 scripts/privacy_audit.py`.

## Architecture

```text
src/
├── main.rs            CLI (--help, --sniff, --live), Modules 1..5 runner, JSON snapshot export
├── usb_io.rs          Control EP0 read/write helpers, 9-endpoint inspector, CSR IDR0..5
├── eeprom.rs          4-wire 93C46/93C56 Microwire bit-banging and TX-power/MAC decoder
├── rtl8187b.rs        85 paged init writes, Monitor RX_CONF (0xFF44), TSF & clean shutdown
├── rf_rtl8225.rs      RTL8225z2 3-wire PLL synth (ch 1..14) and dynamic channel tuning
├── rx_80211.rs        Bulk IN 0x83 capture, 20 B trailer decode, zero-copy 802.11 + TLV parser
├── pcap_radiotap.rs   Standard libpcap + 24 B Radiotap writer and 1..13 channel hopper
└── live_server.rs     Loopback HTTP/1.1 + SSE broadcast hub & strict CORS validator
academy/               Zero-framework TypeScript + Vite web app (EN / IT / ES)
docs/                  Deep-dive module write-ups and README screenshots
scripts/               privacy_audit.py, sanitize_snapshot.py, usb_sandbox.py
sandbox/               Isolated Lima/QEMU Ubuntu ARM64 USB-passthrough config
```

## Security

Read [SECURITY.md](SECURITY.md) for the HTTP/SSE exposure boundary, wireless geolocation notes, and private vulnerability reporting via GitHub Security Advisories.

## License

[GPL-2.0-only](LICENSE) © 2026 17Ricker — Register definitions and initialization sequences ported from the upstream Linux kernel `drivers/net/wireless/realtek/rtl818x/rtl8187/` driver (Michael Wu, Andrea Merello, and Realtek contributors).
