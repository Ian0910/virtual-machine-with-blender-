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


if __name__ == "__main__":
    unittest.main()
