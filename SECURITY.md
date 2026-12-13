# Security & Privacy Policy

## Supported Scope
`rtl8187-macos-rs` is an **educational, receive-only (passive RX) user-space USB driver** and interactive learning academy for Realtek RTL8187B (`0846:4260`) devices.

- **No packet injection or active wireless attack frames** (no deauthentication, disassociation, beacon flooding, or arbitrary TX injection) are implemented or accepted in this repository.
- Hardware setup requires root/udev permissions only for the targeted USB VID:PID inside an isolated sandbox VM (`rtl8187-sandbox`) rather than installing kernel extensions or system-wide privileges on the host macOS machine.

---

## Local HTTP / SSE Streaming Exposure (Module 6)
Running `cargo run -- --live --port 5188` starts a local HTTP/1.1 + Server-Sent Events server (`src/live_server.rs`):

- **Bind address:** strictly `127.0.0.1` (loopback only — never exposed on `0.0.0.0` / LAN interfaces by default).
- **CORS enforcement:** only loopback `Origin` headers (`http://127.0.0.1:*` / `http://localhost:*`) are echoed in `Access-Control-Allow-Origin` (defaulting to `http://127.0.0.1:5187`). Arbitrary external websites cannot read captured frames or invoke `/api/channel` via cross-origin requests.
- **Channel tuning validation:** `/api/channel` strictly validates integer channels `1..=13` or `mode=hop`.

Do not reverse-proxy or port-forward `:5188` to untrusted networks without adding authentication and TLS.

---

## Wireless Privacy & Geolocation Warning (BSSIDs / PCAPs)
802.11 Management frames captured over the air contain **globally unique Access Point BSSIDs** and **SSIDs**, which can be used with public Wi-Fi positioning databases (e.g., WiGLE) to geolocate the physical capture site, as well as personal device Probe Requests.

Before pushing commits or sharing snapshots:
1. Never commit `.pcap` capture files (`.gitignore` excludes `*.pcap`).
2. Always sanitize `academy/src/data/hardware-snapshot.json` before committing:
   ```bash
   python3 scripts/sanitize_snapshot.py --in-place
   ```
3. Run the automated leak checker (also enforced by CI and the recommended Git `pre-commit` hook):
   ```bash
   python3 scripts/privacy_audit.py
   ```

---

## Legal Disclaimer
Passive Wi-Fi monitoring laws vary by jurisdiction. Only run wireless captures in environments you own or have explicit authorization to test, for educational, diagnostic, or research purposes.

---

## Reporting a Vulnerability
If you discover a memory-safety bug, parser crash, or security issue in the HTTP/SSE bridge or 802.11 parser, please open a **GitHub Security Advisory** (Private Vulnerability Reporting) on the repository instead of filing a public issue with an exploit payload.
