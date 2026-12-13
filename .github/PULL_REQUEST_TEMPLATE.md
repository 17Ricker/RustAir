## Summary
<!-- Describe what this PR changes and which module(s) it touches. -->

## Checklist
- [ ] `python3 scripts/privacy_audit.py` passes (no `.pcap`, no personal host paths, no real BSSIDs/SSIDs)
- [ ] `cargo test` passes without warnings
- [ ] `cd academy && npx tsc --noEmit && npm run build` succeeds (if `academy/` was touched)
- [ ] Changes respect `GPL-2.0-only` and strictly passive-RX scope
