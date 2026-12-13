#!/usr/bin/env python3
"""
Privacy & Exposure Gate for `rtl8187-macos-rs`.
Scans trackable repository files and fails if any of the following are detected:
- Personal host filesystem paths
- Tracked `.pcap` / `.pcapng` / `.cap` captures
- Globally unique real MAC addresses (first-octet locally-administered bit == 0)
  instead of lab addresses (`02:...`), excluding broadcast/zero/WMM OUI 00:50:F2
- Common residential ISP SSID patterns
- API keys, tokens, or PEM private keys
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

SKIP_DIRS = {".git", "node_modules", "dist", "target", ".taste-skill", ".lima"}
ALLOWED_MACS = {
    "FF:FF:FF:FF:FF:FF",
    "00:00:00:00:00:00",
    "00:50:F2:01",
}

MAC_RE = re.compile(r"\b([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})\b")
HOST_PATH_RE = re.compile(r"(?:/Users/[A-Za-z0-9._-]+|/home/[A-Za-z0-9._-]+)")
ISP_SSID_RE = re.compile(
    r"(?:Vodafone-[A-Z0-9]+|FASTWEB-[A-Z0-9]+|TIM-[0-9]{4,}|"
    r"SKYWIFI_[A-Za-z0-9]+|WINDTRE-[A-Z0-9]+|FRITZ!Box\s+[0-9]{4})",
    re.IGNORECASE,
)
SECRET_RE = re.compile(
    r"(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|"
    r"AIza[0-9A-Za-z_-]{35}|sk-[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|"
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----)"
)


def is_locally_administered_or_safe_mac(mac: str) -> bool:
    upper = mac.upper()
    if upper in ALLOWED_MACS:
        return True
    first_octet = int(upper.split(":")[0], 16)
    # Bit 1 (0x02) == 1 -> Locally Administered Address (IEEE 802)
    return (first_octet & 0x02) != 0


def iter_candidate_files() -> list[Path]:
    if (ROOT / ".git").exists():
        res = subprocess.run(
            ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=True,
        )
        return [ROOT / line for line in res.stdout.splitlines() if line.strip()]

    files: list[Path] = []
    for p in ROOT.rglob("*"):
        if any(part in SKIP_DIRS for part in p.parts):
            continue
        if p.is_file():
            files.append(p)
    return files


def main() -> int:
    findings: list[str] = []

    for path in iter_candidate_files():
        rel = path.relative_to(ROOT).as_posix()
        if rel in {"scripts/privacy_audit.py", "scripts/sanitize_snapshot.py"}:
            continue
        if path.suffix.lower() in {".pcap", ".pcapng", ".cap"}:
            findings.append(f"{rel}: tracked capture file forbidden in public repository")
            continue
        if path.suffix.lower() in {".png", ".jpg", ".jpeg", ".ico", ".woff2", ".svg"}:
            continue

        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue

        for lineno, line in enumerate(text.splitlines(), start=1):
            if HOST_PATH_RE.search(line):
                findings.append(f"{rel}:{lineno}: host filesystem path leak -> {line.strip()[:100]}")
            if ISP_SSID_RE.search(line):
                findings.append(f"{rel}:{lineno}: residential ISP SSID pattern -> {line.strip()[:100]}")
            if SECRET_RE.search(line):
                findings.append(f"{rel}:{lineno}: secret/token pattern -> {line.strip()[:100]}")
            for m in MAC_RE.finditer(line):
                mac = m.group(1)
                if not is_locally_administered_or_safe_mac(mac):
                    findings.append(
                        f"{rel}:{lineno}: real globally-unique MAC {mac} (use locally-administered 02:xx:...)"
                    )

    if findings:
        print("PRIVACY AUDIT FAILED:", file=sys.stderr)
        for f in findings:
            print(f"  - {f}", file=sys.stderr)
        return 1

    print("PRIVACY AUDIT PASSED: 0 leaks detected.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
