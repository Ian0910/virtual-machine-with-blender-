#!/usr/bin/env python3
"""
Lightweight zero-dependency HTTP control daemon for self-hosted Docker Creative VMs.
Manages Xvfb, Fluxbox, x11vnc, noVNC (port 6080), persistent /workspace directories,
on-demand GUI apps (Blender + MCP Addon on :9876, GIMP, Inkscape, mpv, feh),
shell execution (/exec), workspace filesystem (/files/*), media inspection (/media/inspect),
and Computer Use (xdotool / scrot) endpoints on port 8080.
"""

from __future__ import annotations

import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import shutil
import subprocess
import threading
import time
from typing import Any, Dict, List
from urllib.parse import parse_qs, urlparse

from mcp_cli import call_mcp
from media_inspector import classify_kind, guess_mime, inspect_path

DISPLAY = os.environ.get("DISPLAY", ":99")
WORKER_PORT = int(os.environ.get("WORKER_PORT", "8080"))
NOVNC_PUBLIC_URL = os.environ.get(
    "NOVNC_PUBLIC_URL",
    "http://localhost:6080/vnc.html?autoconnect=true&resize=scale",
)
WORKER_SECRET = os.environ.get("DOCKER_VM_WORKER_SECRET", "")
EXPORT_DIR = os.environ.get("BLENDER_EXPORT_DIR", "/tmp/exports")
WORKSPACE_DIR = os.environ.get("WORKSPACE_DIR", "/workspace")
PREWARM_BLENDER = os.environ.get("PREWARM_BLENDER", "false").lower() in {"1", "true", "yes"}

PROCS: List[subprocess.Popen] = []
DESKTOP_STARTED = False
STATE_LOCK = threading.Lock()


def _spawn_bg(cmd: List[str]) -> subprocess.Popen:
    env = os.environ.copy()
    env["DISPLAY"] = DISPLAY
    env["LIBGL_ALWAYS_SOFTWARE"] = "1"
    proc = subprocess.Popen(cmd, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    PROCS.append(proc)
    return proc


def ensure_workspace_dirs() -> None:
    os.makedirs(EXPORT_DIR, exist_ok=True)
    for sub in ("uploads", "work", "exports"):
        os.makedirs(os.path.join(WORKSPACE_DIR, sub), exist_ok=True)


def ensure_desktop() -> None:
    global DESKTOP_STARTED
    ensure_workspace_dirs()
    with STATE_LOCK:
        if DESKTOP_STARTED:
            return
        _spawn_bg(["Xvfb", DISPLAY, "-screen", "0", "1280x720x24", "-ac"])
        time.sleep(0.5)
        _spawn_bg(["fluxbox"])
        time.sleep(0.3)
        _spawn_bg(["x11vnc", "-display", DISPLAY, "-forever", "-shared", "-nopw", "-rfbport", "5900"])
        _spawn_bg(["websockify", "--web=/usr/share/novnc/", "6080", "localhost:5900"])
        DESKTOP_STARTED = True


def is_blender_running() -> bool:
    try:
        res = call_mcp({"command": "ping"}, timeout=1.5)
        return res.get("status") == "ok"
    except Exception:
        return False


def ensure_blender() -> None:
    ensure_desktop()
    if is_blender_running():
        return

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

    deadline = time.time() + 30.0
    while time.time() < deadline:
        if is_blender_running():
            return
        time.sleep(0.5)
    raise RuntimeError("Blender MCP failed to start within 30s inside Docker worker.")


def _resolve_safe_path(raw_path: str) -> str:
    if not raw_path:
        raise ValueError("Path is required.")
    candidate = raw_path if os.path.isabs(raw_path) else os.path.join(WORKSPACE_DIR, raw_path)
    normalized = os.path.realpath(candidate)
    allowed_roots = [os.path.realpath(WORKSPACE_DIR), os.path.realpath("/tmp")]
    if not any(normalized == root or normalized.startswith(root + os.sep) for root in allowed_roots):
        raise ValueError(f"Path '{raw_path}' is outside allowed /workspace or /tmp directories.")
    return normalized


def _classify_folder(filepath: str) -> str:
    rel = os.path.relpath(filepath, os.path.realpath(WORKSPACE_DIR))
    first = rel.split(os.sep, 1)[0]
    if first in {"uploads", "work", "exports"}:
        return first
    return "other"


def _file_entry(filepath: str) -> Dict[str, Any]:
    st = os.stat(filepath)
    return {
        "path": filepath,
        "name": os.path.basename(filepath),
        "folder": _classify_folder(filepath),
        "sizeBytes": st.st_size,
        "mimeType": guess_mime(filepath),
        "kind": classify_kind(filepath),
        "updatedAt": int(st.st_mtime * 1000),
    }


def list_workspace_files() -> List[Dict[str, Any]]:
    ensure_workspace_dirs()
    entries: List[Dict[str, Any]] = []
    root = os.path.realpath(WORKSPACE_DIR)
    for dirpath, _dirnames, filenames in os.walk(root):
        for fname in filenames:
            if fname.startswith("."):
                continue
            full = os.path.join(dirpath, fname)
            if os.path.isfile(full):
                try:
                    entries.append(_file_entry(full))
                except OSError:
                    continue
    entries.sort(key=lambda e: e["updatedAt"], reverse=True)
    return entries


def _run_xdotool(args: List[str]) -> str:
    env = os.environ.copy()
    env["DISPLAY"] = DISPLAY
    completed = subprocess.run(["xdotool", *args], env=env, capture_output=True, text=True, timeout=10)
    if completed.returncode != 0:
        raise RuntimeError(completed.stderr.strip() or f"xdotool exited with {completed.returncode}")
    return completed.stdout.strip()


def _open_desktop_app(app: str, target_file: str = "") -> str:
    ensure_desktop()
    app_lower = app.strip().lower()
    if app_lower == "blender":
        ensure_blender()
        return "Blender 4.2 GUI & MCP bridge is running on virtual desktop."

    safe_target = _resolve_safe_path(target_file) if target_file else None
    app_cmds: Dict[str, List[str]] = {
        "gimp": ["gimp", "--no-splash"] + ([safe_target] if safe_target else []),
        "inkscape": ["inkscape"] + ([safe_target] if safe_target else []),
        "mpv": ["mpv", "--loop=inf", "--geometry=960x540+160+90"] + ([safe_target] if safe_target else []),
        "feh": ["feh", "--scale-down", "--geometry", "960x540+160+90"] + ([safe_target] if safe_target else []),
    }
    if app_lower not in app_cmds:
        raise ValueError(f"Unsupported desktop app: {app}")
    if not shutil.which(app_cmds[app_lower][0]):
        raise RuntimeError(f"Application '{app_lower}' is not installed in this VM.")
    _spawn_bg(app_cmds[app_lower])
    return f"Launched {app_lower}" + (f" with {safe_target}" if safe_target else "")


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
        qs = parse_qs(parsed.query)

        try:
            if parsed.path == "/health":
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "streamUrl": NOVNC_PUBLIC_URL,
                        "blenderRunning": is_blender_running(),
                    },
                )
                return

            if parsed.path == "/blender/status":
                self._send_json(200, {"running": is_blender_running()})
                return

            if parsed.path == "/screenshot":
                ensure_desktop()
                shot_path = "/tmp/desktop_shot.png"
                env = os.environ.copy()
                env["DISPLAY"] = DISPLAY
                subprocess.run(["scrot", "-o", shot_path], env=env, check=True, timeout=10)
                with open(shot_path, "rb") as f:
                    b64 = base64.b64encode(f.read()).decode("ascii")
                self._send_json(200, {"image_base64": b64})
                return

            if parsed.path == "/files/list":
                self._send_json(200, {"files": list_workspace_files()})
                return

            if parsed.path == "/files/read":
                raw_path = qs.get("path", [""])[0]
                fpath = _resolve_safe_path(raw_path)
                if not os.path.isfile(fpath):
                    self._send_json(404, {"error": f"File not found: {raw_path}"})
                    return
                with open(fpath, "rb") as f:
                    raw = f.read()
                self.send_response(200)
                self.send_header("Content-Type", guess_mime(fpath))
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return

            if parsed.path == "/download":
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
        except Exception as exc:
            self._send_json(500, {"error": str(exc)})

    def do_POST(self) -> None:
        if not self._check_auth():
            self._send_json(401, {"error": "Unauthorized"})
            return

        parsed = urlparse(self.path)
        qs = parse_qs(parsed.query)
        length = int(self.headers.get("Content-Length", "0"))
        raw_body = self.rfile.read(length) if length > 0 else b""

        try:
            if parsed.path == "/files/write":
                ensure_workspace_dirs()
                content_type = (self.headers.get("Content-Type") or "").lower()
                if "application/json" in content_type:
                    body = json.loads(raw_body.decode("utf-8")) if raw_body else {}
                    target = _resolve_safe_path(str(body.get("path", "")))
                    os.makedirs(os.path.dirname(target), exist_ok=True)
                    if body.get("encoding") == "base64":
                        data_bytes = base64.b64decode(str(body.get("content", "")))
                    else:
                        data_bytes = str(body.get("content", "")).encode("utf-8")
                    with open(target, "wb") as f:
                        f.write(data_bytes)
                else:
                    target = _resolve_safe_path(qs.get("path", [""])[0])
                    os.makedirs(os.path.dirname(target), exist_ok=True)
                    with open(target, "wb") as f:
                        f.write(raw_body)
                self._send_json(200, {"ok": True, "file": _file_entry(target)})
                return

            body = json.loads(raw_body.decode("utf-8")) if raw_body else {}

            if parsed.path == "/session":
                ensure_desktop()
                if PREWARM_BLENDER and not is_blender_running():
                    threading.Thread(target=ensure_blender, daemon=True).start()
                self._send_json(200, {"sandboxId": "docker-local", "streamUrl": NOVNC_PUBLIC_URL})
                return

            if parsed.path == "/exec":
                ensure_desktop()
                command = str(body.get("command", ""))
                cwd = _resolve_safe_path(str(body.get("cwd") or WORKSPACE_DIR))
                timeout_ms = int(body.get("timeoutMs") or 120000)
                timeout_s = max(5, min(timeout_ms // 1000, 300))
                env = os.environ.copy()
                env["DISPLAY"] = DISPLAY
                env["LIBGL_ALWAYS_SOFTWARE"] = "1"
                completed = subprocess.run(
                    ["bash", "-lc", command],
                    cwd=cwd,
                    env=env,
                    capture_output=True,
                    text=True,
                    timeout=timeout_s,
                )
                self._send_json(
                    200,
                    {
                        "exitCode": completed.returncode,
                        "stdout": completed.stdout[-32000:],
                        "stderr": completed.stderr[-16000:],
                    },
                )
                return

            if parsed.path == "/media/inspect":
                ensure_workspace_dirs()
                target = _resolve_safe_path(str(body.get("path", "")))
                info = inspect_path(target)
                self._send_json(200, {"status": "ok", "result": info})
                return

            if parsed.path == "/app/open":
                msg = _open_desktop_app(str(body.get("app", "")), str(body.get("targetFile", "")))
                self._send_json(200, {"ok": True, "message": msg})
                return

            if parsed.path == "/mcp":
                ensure_blender()
                resp = call_mcp({"command": body.get("command"), "params": body.get("params") or {}})
                self._send_json(200, resp)
                return

            if parsed.path == "/mouse":
                ensure_desktop()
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
                    _run_xdotool(
                        [
                            "mousemove",
                            str(x),
                            str(y),
                            "mousedown",
                            "1",
                            "mousemove",
                            str(end_x),
                            str(end_y),
                            "mouseup",
                            "1",
                        ]
                    )
                elif action == "scroll":
                    btn = "4" if int(body.get("deltaY", -1)) < 0 else "5"
                    _run_xdotool(["mousemove", str(x), str(y), "click", btn])
                self._send_json(200, {"ok": True})
                return

            if parsed.path == "/keyboard":
                ensure_desktop()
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
    ensure_desktop()
    if PREWARM_BLENDER:
        threading.Thread(target=ensure_blender, daemon=True).start()
    server = ThreadingHTTPServer(("0.0.0.0", WORKER_PORT), WorkerHandler)
    print(f"[docker-worker] Ready on 0.0.0.0:{WORKER_PORT}, noVNC on :6080", flush=True)
    server.serve_forever()
