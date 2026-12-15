#!/usr/bin/env python3
"""
Zero-dependency CLI client executed inside the VM to talk to blender_mcp_addon.py
over 127.0.0.1:9876. Accepts base64-encoded JSON request in argv[1] so shell
quoting never mangles arbitrary multiline Python code.
"""

from __future__ import annotations

import base64
import json
import os
import socket
import sys


def call_mcp(payload: dict, host: str = "127.0.0.1", port: int = 9876, timeout: float = 245.0) -> dict:
    raw = (json.dumps(payload) + "\n").encode("utf-8")
    with socket.create_connection((host, port), timeout=timeout) as sock:
        sock.settimeout(timeout)
        sock.sendall(raw)
        chunks = []
        while True:
            data = sock.recv(65536)
            if not data:
                break
            chunks.append(data)
            if b"\n" in data:
                break
    text = b"".join(chunks).split(b"\n", 1)[0].decode("utf-8")
    return json.loads(text)


def main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({"status": "error", "error": "Usage: mcp_cli.py <base64_json>"}))
        return 1

    host = os.environ.get("BLENDER_MCP_HOST", "127.0.0.1")
    port = int(os.environ.get("BLENDER_MCP_PORT", "9876"))

    try:
        decoded = base64.b64decode(sys.argv[1]).decode("utf-8")
        req = json.loads(decoded)
        resp = call_mcp(req, host=host, port=port)
        print(json.dumps(resp))
        return 0 if resp.get("status") == "ok" else 2
    except Exception as exc:
        print(json.dumps({"status": "error", "error": str(exc)}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
