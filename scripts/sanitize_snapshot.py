#!/usr/bin/env python3
"""
Anonimizzazione completa di `academy/src/data/hardware-snapshot.json` per repository pubblico:
- Sostituisce MAC/Seriale del device con `02:1E:2A:00:00:01` (`021E2A000001`), aggiornando anche
  `csrMacBytes`, `decoded.macBytes` e `eepromWords[7..10]` in modo coerente (`CSR == EEPROM`).
- Sostituisce tutti gli SSID reali delle reti vicine con `Lab-WiFi-01..N` (preservando `<Hidden>`).
- Sostituisce tutti i BSSID/MAC dei frame catturati con indirizzi localmente amministrati `02:AA:BB:CC:DD:XX`.
- Maschera i payload `frameHex` dei pacchetti catturati con frame IEEE 802.11 sintetici ma sintatticamente validi.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

DEFAULT_SNAPSHOT = (
    Path(__file__).resolve().parent.parent / "academy" / "src" / "data" / "hardware-snapshot.json"
)

LAB_DEV_MAC = "02:1E:2A:00:00:01"
LAB_DEV_MAC_BYTES = [0x02, 0x1E, 0x2A, 0x00, 0x00, 0x01]
LAB_DEV_SERIAL = "021E2A000001"
# Word 0x07 = 0x1E02 (7682), Word 0x08 = 0x002A (42), Word 0x09 = 0x0100 (256)
LAB_EEPROM_MAC_WORDS = [0x1E02, 0x002A, 0x0100]


def make_lab_mac(idx: int) -> str:
    return f"02:AA:BB:CC:DD:{idx:02X}"


def synthetic_frame_hex(type_name: str, subtype_name: str, seq_num: int | None) -> str:
    seq_val = ((seq_num or 1) & 0x0FFF) << 4
    seq_lo = seq_val & 0xFF
    seq_hi = (seq_val >> 8) & 0xFF
    if type_name == "Control":
        return "D4 00 00 00 02 AA BB CC DD 01 DE AD BE EF"
    if type_name == "Data":
        return f"88 02 3C 00 02 AA BB CC DD 02 02 AA BB CC DD 01 02 AA BB CC DD 01 {seq_lo:02X} {seq_hi:02X} 00 00 AA AA 03 00 00 00 DE AD BE EF"
    if subtype_name == "Probe Request":
        return f"40 00 00 00 FF FF FF FF FF FF 02 AA BB CC DD 09 FF FF FF FF FF FF {seq_lo:02X} {seq_hi:02X} 00 0B 4C 61 62 2D 57 69 46 69 2D 30 31 DE AD BE EF"
    # Beacon sintetico valido con Tag 0 SSID = "Lab-WiFi-01"
    return (
        f"80 00 00 00 FF FF FF FF FF FF 02 AA BB CC DD 01 02 AA BB CC DD 01 {seq_lo:02X} {seq_hi:02X} "
        "00 00 00 00 00 00 00 00 64 00 11 04 00 0B 4C 61 62 2D 57 69 46 69 2D 30 31 03 01 01 DE AD BE EF"
    )


def sanitize_snapshot(data: dict) -> dict:
    orig_dev_mac = str(data.get("csrMac", "")).upper()
    bssid_map: dict[str, str] = {}
    ssid_map: dict[str, str] = {}

    if "serial" in data:
        data["serial"] = LAB_DEV_SERIAL
    if "csrMac" in data:
        data["csrMac"] = LAB_DEV_MAC
    if "csrMacBytes" in data:
        data["csrMacBytes"] = LAB_DEV_MAC_BYTES
    if isinstance(data.get("eepromWords"), list) and len(data["eepromWords"]) >= 10:
        data["eepromWords"][7:10] = LAB_EEPROM_MAC_WORDS
    if isinstance(data.get("decoded"), dict):
        data["decoded"]["mac"] = LAB_DEV_MAC
        data["decoded"]["macBytes"] = LAB_DEV_MAC_BYTES

    def map_mac(mac: str | None) -> str | None:
        if not mac:
            return mac
        upper = mac.upper()
        if upper in ("FF:FF:FF:FF:FF:FF", "00:00:00:00:00:00"):
            return upper
        if upper == orig_dev_mac or upper == LAB_DEV_MAC:
            return LAB_DEV_MAC
        if upper not in bssid_map:
            bssid_map[upper] = make_lab_mac(len(bssid_map) + 1)
        return bssid_map[upper]

    def map_ssid(ssid: str | None) -> str | None:
        if ssid is None:
            return None
        if ssid == "" or ssid == "<Hidden>":
            return ssid
        if ssid not in ssid_map:
            ssid_map[ssid] = f"Lab-WiFi-{len(ssid_map) + 1:02d}"
        return ssid_map[ssid]

    if "mod4" in data and isinstance(data["mod4"], dict):
        mod4 = data["mod4"]
        for ap in mod4.get("accessPoints", []):
            ap["bssid"] = map_mac(ap.get("bssid"))
            ap["ssid"] = map_ssid(ap.get("ssid"))
        for s in mod4.get("samples", []):
            s["addr1"] = map_mac(s.get("addr1"))
            s["addr2"] = map_mac(s.get("addr2"))
            s["addr3"] = map_mac(s.get("addr3"))
            s["ssid"] = map_ssid(s.get("ssid"))
            s["frameHex"] = synthetic_frame_hex(
                s.get("typeName", "Management"),
                s.get("subtypeName", "Beacon"),
                s.get("seqNum"),
            )

    if "mod5" in data and isinstance(data["mod5"], dict):
        mod5 = data["mod5"]
        for idx, s in enumerate(mod5.get("samples", []), start=1):
            subtype = s.get("subtypeName", "Beacon")
            if "TA=" in str(s.get("summary", "")):
                s["summary"] = f"{subtype} TA={make_lab_mac(1)}"
            else:
                s["summary"] = f"{subtype} (Lab-WiFi-{((idx - 1) % 3) + 1:02d})"

    return data


def main() -> int:
    parser = argparse.ArgumentParser(description="Anonimizza completamente hardware-snapshot.json")
    parser.add_argument("--input", type=Path, default=DEFAULT_SNAPSHOT)
    parser.add_argument("--out", type=Path, default=None)
    parser.add_argument("--in-place", action="store_true")
    args = parser.parse_args()

    if not args.in_place and args.out is None:
        parser.error("Specifica --out <file> oppure --in-place")

    raw = json.loads(args.input.read_text(encoding="utf-8"))
    sanitized = sanitize_snapshot(raw)
    dest = args.input if args.in_place else args.out
    dest.write_text(json.dumps(sanitized, indent=2) + "\n", encoding="utf-8")
    print(f"Snapshot completamente anonimizzato scritto in: {dest}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
