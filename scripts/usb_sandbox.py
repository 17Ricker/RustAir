#!/usr/bin/env python3
"""Helper CLI per collegare/scollegare la NETGEAR WG111v3 (0846:4260) alla sandbox Lima/QEMU via QMP."""

import argparse
import json
import os
import socket
import sys

INSTANCE_NAME = "rtl8187-sandbox"
QMP_SOCK = os.path.expanduser(f"~/.lima/{INSTANCE_NAME}/qmp.sock")
VID = 0x0846  # 2118
PID = 0x4260  # 16992
DEVICE_ID = "wg111v3"


class QmpClient:
    """Piccolo client sincrono per QEMU Machine Protocol (QMP) su socket UNIX."""

    def __init__(self, sock_path: str) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(10.0)
        self.sock.connect(sock_path)
        self.file = self.sock.makefile("r", encoding="utf-8")

        greeting = self._read_json()
        if "QMP" not in greeting:
            raise RuntimeError(f"Risposta QMP iniziale inattesa: {greeting}")
        # Abilita i comandi QMP dopo l'handshake iniziale
        self.execute("qmp_capabilities")

    def _read_json(self) -> dict:
        line = self.file.readline()
        if not line:
            raise RuntimeError("Connessione QMP chiusa inaspettatamente")
        return json.loads(line)

    def execute(self, command: str, arguments: dict | None = None) -> dict:
        payload: dict = {"execute": command}
        if arguments is not None:
            payload["arguments"] = arguments
        raw = (json.dumps(payload) + "\n").encode("utf-8")
        self.sock.sendall(raw)

        # Salta eventuali eventi asincroni {"event": ...} finché non arriva return o error
        while True:
            msg = self._read_json()
            if "return" in msg or "error" in msg:
                return msg

    def close(self) -> None:
        try:
            self.file.close()
        finally:
            self.sock.close()


def hmp(client: QmpClient, command_line: str) -> str:
    resp = client.execute("human-monitor-command", {"command-line": command_line})
    if "error" in resp:
        raise RuntimeError(f"Errore HMP '{command_line}': {resp['error']}")
    return resp.get("return", "")


def cmd_attach(client: QmpClient) -> int:
    args = {
        "driver": "usb-host",
        "bus": "usb-bus.0",
        "vendorid": VID,
        "productid": PID,
        "id": DEVICE_ID,
    }
    resp = client.execute("device_add", args)
    if "error" in resp:
        desc = resp["error"].get("desc", "")
        if "already exists" in desc.lower() or "duplicate id" in desc.lower():
            print(f"Periferica '{DEVICE_ID}' già collegata alla sandbox.")
        elif "bus" in desc.lower():
            # Fallback se il bus xHCI non si chiama usb-bus.0
            args_no_bus = {k: v for k, v in args.items() if k != "bus"}
            resp2 = client.execute("device_add", args_no_bus)
            if "error" in resp2:
                print(f"Errore QMP device_add (fallback senza bus): {resp2['error']}", file=sys.stderr)
                return 1
            print("Periferica NETGEAR WG111v3 (0846:4260) collegata alla sandbox (senza bus esplicito).")
        else:
            print(f"Errore QMP device_add: {resp['error']}", file=sys.stderr)
            return 1
    else:
        print("Periferica NETGEAR WG111v3 (0846:4260) collegata alla sandbox via usb-bus.0.")

    print("\n--- info usb (guest QEMU) ---")
    print(hmp(client, "info usb").strip() or "(nessun dispositivo)")
    return 0


def cmd_detach(client: QmpClient) -> int:
    resp = client.execute("device_del", {"id": DEVICE_ID})
    if "error" in resp:
        desc = resp["error"].get("desc", "")
        if "not found" in desc.lower():
            print(f"Periferica '{DEVICE_ID}' non era collegata alla sandbox.")
            return 0
        print(f"Errore QMP device_del: {resp['error']}", file=sys.stderr)
        return 1
    print("Periferica scollegata dalla sandbox e restituita all'host macOS.")
    return 0


def cmd_status(client: QmpClient) -> int:
    print("--- info usb (guest QEMU) ---")
    print(hmp(client, "info usb").strip() or "(nessun dispositivo)")
    print("\n--- info usbhost (host macOS visibile da QEMU) ---")
    print(hmp(client, "info usbhost").strip() or "(nessun dispositivo)")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Gestisce il passthrough USB della NETGEAR WG111v3 nella sandbox Lima/QEMU."
    )
    parser.add_argument("action", choices=["attach", "detach", "status"])
    parser.add_argument("--socket", default=QMP_SOCK, help="Percorso di qmp.sock")
    args = parser.parse_args()

    if not os.path.exists(args.socket):
        print(
            f"Socket QMP non trovato: {args.socket}\n"
            f"Assicurati che la sandbox '{INSTANCE_NAME}' sia avviata (`limactl start ...`).",
            file=sys.stderr,
        )
        return 1

    client = QmpClient(args.socket)
    try:
        if args.action == "attach":
            return cmd_attach(client)
        if args.action == "detach":
            return cmd_detach(client)
        return cmd_status(client)
    finally:
        client.close()


if __name__ == "__main__":
    raise SystemExit(main())
