# Contributing to `rtl8187-macos-rs`

Contributions, bug fixes, hardware compatibility reports (other RTL8187B/RTL8225z2 dongles), and documentation improvements in **English, Italian, or Spanish** are warmly welcome.

---

## Development Setup (Isolated Sandbox Recommended)
We isolate toolchain dependencies and USB passthrough inside a Lima/QEMU VM (`rtl8187-sandbox`) so your host OS stays clean:

```bash
# Run Rust unit tests (no physical USB device required)
cargo test

# Type-check & build the interactive Academy web app
cd academy && npm ci && npx tsc --noEmit && npm run build

# Run privacy audit before committing
python3 scripts/privacy_audit.py
```

### Installing the Pre-Commit Privacy Hook
```bash
cat >.git/hooks/pre-commit <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
python3 scripts/privacy_audit.py
EOF
chmod +x .git/hooks/pre-commit
```

---

## Guidelines
1. **License:** All Rust driver contributions must be compatible with **`GPL-2.0-only`**, preserving upstream attribution to Linux `drivers/net/wireless/realtek/rtl818x/rtl8187/`.
2. **Scope:** Keep the project **passive RX only** (educational sniffer & Radiotap telemetry). Do not submit packet-injection or deauth features.
3. **Privacy:** Never commit `.pcap` captures, real BSSID/SSID snapshots, or personal host filesystem paths. Run `python3 scripts/sanitize_snapshot.py --in-place` if you updated `hardware-snapshot.json`.
4. **Tests:** Add deterministic `#[cfg(test)]` unit tests for any new parser or register decoder logic.
