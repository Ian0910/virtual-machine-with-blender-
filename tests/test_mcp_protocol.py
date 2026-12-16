"""
End-to-end TCP socket framing & command dispatch tests for vm/blender_mcp_addon.py
and vm/mcp_cli.py using Python's standard library (no local Blender install required).
"""

from __future__ import annotations

import os
import sys
import threading
import time
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "vm")))

import blender_mcp_addon as addon
import blender_mcp_stdio as mcp_stdio
import mcp_cli


class TestBlenderMcpSocketProtocol(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.server_sock = addon.start_socket_server("127.0.0.1", 0)
        cls.port = cls.server_sock.getsockname()[1]
        cls._running = True

        def pump_main_thread() -> None:
            while cls._running:
                addon._process_queue()
                time.sleep(0.01)

        cls.pump_thread = threading.Thread(target=pump_main_thread, daemon=True)
        cls.pump_thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls._running = False
        cls.server_sock.close()

    def test_ping_over_tcp_socket(self) -> None:
        resp = mcp_cli.call_mcp({"command": "ping"}, host="127.0.0.1", port=self.port)
        self.assertEqual(resp["status"], "ok")
        self.assertTrue(resp["result"]["ok"])
        self.assertEqual(resp["result"]["blender_version"], "mock")

    def test_unknown_command_returns_structured_error(self) -> None:
        resp = mcp_cli.call_mcp(
            {"command": "non_existent_tool"}, host="127.0.0.1", port=self.port
        )
        self.assertEqual(resp["status"], "error")
        self.assertIn("Unknown MCP command", resp["error"])

    def test_stdio_mcp_bridge_initialize_and_tools_list(self) -> None:
        init_reply = mcp_stdio.handle_jsonrpc_message(
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}
        )
        assert init_reply is not None
        self.assertEqual(init_reply["id"], 1)
        self.assertEqual(init_reply["result"]["serverInfo"]["name"], "blender-vm-mcp")

        list_reply = mcp_stdio.handle_jsonrpc_message(
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}
        )
        assert list_reply is not None
        tool_names = [t["name"] for t in list_reply["result"]["tools"]]
        self.assertIn("blender_execute_code", tool_names)
        self.assertIn("blender_get_scene_info", tool_names)

    def test_stdio_mcp_bridge_forwards_tool_call(self) -> None:
        os.environ["BLENDER_MCP_HOST"] = "127.0.0.1"
        os.environ["BLENDER_MCP_PORT"] = str(self.port)
        call_reply = mcp_stdio.handle_jsonrpc_message(
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {"name": "blender_get_scene_info", "arguments": {}},
            }
        )
        assert call_reply is not None
        self.assertIn("result", call_reply)
        self.assertIn("content", call_reply["result"])


try:
    import numpy as _np  # noqa: F401
    HAS_NUMPY = True
except ImportError:
    HAS_NUMPY = False


@unittest.skipUnless(HAS_NUMPY, "numpy not installed in host python (present in Blender/VM)")
class TestPbrTexturesAndHdri(unittest.TestCase):
    def test_generate_pbr_maps_and_studio_hdri(self) -> None:
        import tempfile
        import pbr_textures

        with tempfile.TemporaryDirectory() as tmpdir:
            prev_dir = pbr_textures.TEXTURE_DIR
            pbr_textures.TEXTURE_DIR = tmpdir
            try:
                for preset in ("leather", "brushed_metal", "radial_brass", "slate_stone"):
                    maps = pbr_textures.generate_pbr_maps(
                        preset=preset,
                        base_color=(0.4, 0.2, 0.1),
                        roughness=0.4,
                        size=64,
                        seed=7,
                        tag=f"test_{preset}",
                    )
                    for key in ("albedo", "roughness", "normal"):
                        path = maps[key]
                        self.assertTrue(os.path.exists(path), f"missing {key} for {preset}")
                        with open(path, "rb") as fh:
                            sig = fh.read(8)
                        self.assertEqual(sig, b"\x89PNG\r\n\x1a\n")

                hdr_path = pbr_textures.generate_studio_hdri(width=64, height=32)
                self.assertTrue(os.path.exists(hdr_path))
                with open(hdr_path, "rb") as fh:
                    header = fh.read(32)
                self.assertTrue(header.startswith(b"#?RADIANCE\n"))
            finally:
                pbr_textures.TEXTURE_DIR = prev_dir


if __name__ == "__main__":
    unittest.main()
