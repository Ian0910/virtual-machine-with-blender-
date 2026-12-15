#!/usr/bin/env python3
"""
Lightweight zero-dependency HTTP control daemon for self-hosted Docker Blender VMs.
Manages Xvfb, Fluxbox, x11vnc, noVNC (port 6080), Blender GUI + MCP Addon (port 9876),
and exposes Computer Use (`xdotool` / `scrot`) + MCP proxy endpoints on port 8080.
"""

from __future__ import annotations

import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import subprocess
import time
from typing import Any, Dict, List
from urllib.parse import parse_qs, urlparse

from mcp_cli import call_mcp

DISPLAY = os.environ.get("DISPLAY", ":99")
WORKER_PORT = int(os.environ.get("WORKER_PORT", "8080"))
NOVNC_PUBLIC_URL = os.environ.get("NOVNC_PUBLIC_URL", "http://localhost:6080/vnc.html?autoconnect=true&resize=scale")
WORKER_SECRET = os.environ.get("DOCKER_VM_WORKER_SECRET", "")
EXPORT_DIR = os.environ.get("BLENDER_EXPORT_DIR", "/tmp/exports")

PROCS: List[subprocess.Popen] = []


def _spawn_bg(cmd: List[str]) -> subprocess.Popen:
    env = os.environ.copy()
    env["DISPLAY"] = DISPLAY
    env["LIBGL_ALWAYS_SOFTWARE"] = "1"
    proc = subprocess.Popen(cmd, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    PROCS.append(proc)
    return proc


def ensure_desktop_and_blender() -> None:
    os.makedirs(EXPORT_DIR, exist_ok=True)
    # Check if MCP socket responds
    try:
        res = call_mcp({"command": "ping"}, timeout=2.0)
        if res.get("status") == "ok":
            return
    except Exception:
        pass

    if not PROCS:
        _spawn_bg(["Xvfb", DISPLAY, "-screen", "0", "1280x720x24", "-ac"])
        time.sleep(0.6)
        _spawn_bg(["fluxbox"])
        time.sleep(0.4)
        _spawn_bg(["x11vnc", "-display", DISPLAY, "-forever", "-shared", "-nopw", "-rfbport", "5900"])
        _spawn_bg(["websockify", "--web=/usr/share/novnc/", "6080", "localhost:5900"])

    _spawn_bg(
        [
            "blender",
            "--window-geometry",
            "0",
            "0",
            "1280",
            "720",
            "--no-window-focus",
            "--python",
            "/opt/blender-builder/blender_mcp_addon.py",
        ]
    )

    deadline = time.time() + 25.0
    while time.time() < deadline:
        try:
            res = call_mcp({"command": "ping"}, timeout=2.0)
            if res.get("status") == "ok":
                return
        except Exception:
            time.sleep(0.5)
    raise RuntimeError("Blender MCP failed to start within 25s inside Docker worker.")


def _run_xdotool(args: List[str]) -> str:
    env = os.environ.copy()
    env["DISPLAY"] = DISPLAY
    completed = subprocess.run(["xdotool", *args], env=env, capture_output=True, text=True, timeout=10)
    if completed.returncode != 0:
        raise RuntimeError(completed.stderr.strip() or f"xdotool exited with {completed.returncode}")
    return completed.stdout.strip()


class WorkerHandler(BaseHTTPRequestHandler):
    def _check_auth(self) -> bool:
        if not WORKER_SECRET:
            return True
        auth = self.headers.get("Authorization", "")
        return auth == f"Bearer {WORKER_SECRET}"

    def _send_json(self, status: int, data: Dict[str, Any]) -> None:
        raw = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        if not self._check_auth():
            self._send_json(401, {"error": "Unauthorized"})
            return

        parsed = urlparse(self.path)
        if parsed.path == "/health":
            self._send_json(200, {"ok": True, "streamUrl": NOVNC_PUBLIC_URL})
            return

        if parsed.path == "/screenshot":
            ensure_desktop_and_blender()
            shot_path = "/tmp/desktop_shot.png"
            env = os.environ.copy()
            env["DISPLAY"] = DISPLAY
            subprocess.run(["scrot", "-o", shot_path], env=env, check=True, timeout=10)
            with open(shot_path, "rb") as f:
                b64 = base64.b64encode(f.read()).decode("ascii")
            self._send_json(200, {"image_base64": b64})
            return

        if parsed.path == "/download":
            qs = parse_qs(parsed.query)
            fmt = qs.get("format", ["glb"])[0]
            filename = "model.blend" if fmt == "blend" else "model.glb"
            fpath = os.path.join(EXPORT_DIR, filename)
            if not os.path.exists(fpath):
                self._send_json(404, {"error": f"{filename} not exported yet"})
                return
            with open(fpath, "rb") as f:
                raw = f.read()
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return

        self._send_json(404, {"error": "Not found"})

    def do_POST(self) -> None:
        if not self._check_auth():
            self._send_json(401, {"error": "Unauthorized"})
            return

        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}

        try:
            if self.path == "/session":
                ensure_desktop_and_blender()
                self._send_json(200, {"sandboxId": "docker-local", "streamUrl": NOVNC_PUBLIC_URL})
                return

            if self.path == "/mcp":
                ensure_desktop_and_blender()
                resp = call_mcp({"command": body.get("command"), "params": body.get("params") or {}})
                self._send_json(200, resp)
                return

            if self.path == "/mouse":
                action = body.get("action")
                x = int(body.get("x", 640))
                y = int(body.get("y", 360))
                if action == "move":
                    _run_xdotool(["mousemove", str(x), str(y)])
                elif action == "left_click":
                    _run_xdotool(["mousemove", str(x), str(y), "click", "1"])
                elif action == "right_click":
                    _run_xdotool(["mousemove", str(x), str(y), "click", "3"])
                elif action == "middle_click":
                    _run_xdotool(["mousemove", str(x), str(y), "click", "2"])
                elif action == "double_click":
                    _run_xdotool(["mousemove", str(x), str(y), "click", "--repeat", "2", "1"])
                elif action == "drag":
                    end_x = int(body.get("endX", x))
                    end_y = int(body.get("endY", y))
                    _run_xdotool(["mousemove", str(x), str(y), "mousedown", "1", "mousemove", str(end_x), str(end_y), "mouseup", "1"])
                elif action == "scroll":
                    btn = "4" if int(body.get("deltaY", -1)) < 0 else "5"
                    _run_xdotool(["mousemove", str(x), str(y), "click", btn])
                self._send_json(200, {"ok": True})
                return

            if self.path == "/keyboard":
                mode = body.get("mode", "press")
                value = str(body.get("value", ""))
                if mode == "type":
                    _run_xdotool(["type", "--delay", "12", value])
                else:
                    _run_xdotool(["key", value])
                self._send_json(200, {"ok": True})
                return

            self._send_json(404, {"error": "Unknown endpoint"})
        except Exception as exc:
            self._send_json(500, {"error": str(exc)})


if __name__ == "__main__":
    ensure_desktop_and_blender()
    server = ThreadingHTTPServer(("0.0.0.0", WORKER_PORT), WorkerHandler)
    print(f"[docker-worker] Ready on 0.0.0.0:{WORKER_PORT}, noVNC on :6080", flush=True)
    server.serve_forever()
