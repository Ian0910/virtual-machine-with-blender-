"""
Unit tests for vm/media_inspector.py and vm/docker_worker_server.py path/classification logic.
Uses Python standard library only.
"""

from __future__ import annotations

import os
import struct
import sys
import tempfile
import unittest
import zlib

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "vm")))

import media_inspector


def _make_minimal_png(width: int = 4, height: int = 4) -> bytes:
    """Create a valid minimal RGB PNG using stdlib only."""
    def _chunk(chunk_type: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    raw_scanlines = b"".join(b"\x00" + (b"\xff\x80\x00" * width) for _ in range(height))
    idat = zlib.compress(raw_scanlines)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", idat) + _chunk(b"IEND", b"")


class TestMediaInspector(unittest.TestCase):
    def test_classify_kind_and_mime(self) -> None:
        self.assertEqual(media_inspector.classify_kind("/workspace/uploads/a.png"), "image")
        self.assertEqual(media_inspector.classify_kind("/workspace/uploads/logo.svg"), "image")
        self.assertEqual(media_inspector.classify_kind("/workspace/work/reel.mp4"), "video")
        self.assertEqual(media_inspector.classify_kind("/workspace/work/bgm.mp3"), "audio")
        self.assertEqual(media_inspector.classify_kind("/workspace/exports/v1_model.glb"), "3d")
        self.assertEqual(media_inspector.guess_mime("/workspace/exports/v1_model.glb"), "model/gltf-binary")
        self.assertEqual(media_inspector.guess_mime("/workspace/work/reel.mp4"), "video/mp4")

    def test_inspect_png_produces_preview_base64(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            png_path = os.path.join(tmpdir, "sample.png")
            with open(png_path, "wb") as f:
                f.write(_make_minimal_png(8, 6))

            info = media_inspector.inspect_path(png_path)
            self.assertEqual(info["kind"], "image")
            self.assertEqual(info["mimeType"], "image/png")
            self.assertGreater(info["sizeBytes"], 0)
            self.assertTrue(info.get("previewImageBase64"))

    def test_missing_file_raises(self) -> None:
        with self.assertRaises(FileNotFoundError):
            media_inspector.inspect_path("/tmp/definitely_missing_media_xyz.png")


if __name__ == "__main__":
    unittest.main()
