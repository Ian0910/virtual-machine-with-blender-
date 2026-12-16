#!/usr/bin/env python3
"""
Multimodal Media Inspector for Creative VM Studio.
Inspects any image, SVG, video, audio, or 3D file inside /workspace and prints
a single JSON line with structured metadata + an optional normalized PNG preview
(or 2x3 video keyframe contact sheet / audio waveform) encoded in base64 for
visual verification by multimodal AI agents.

Usage:
  python3 media_inspector.py /workspace/work/output.mp4
"""

from __future__ import annotations

import base64
import json
import mimetypes
import os
import shutil
import subprocess
import sys
import tempfile
from typing import Any, Dict, Optional

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff", ".svg"}
VIDEO_EXTS = {".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"}
AUDIO_EXTS = {".mp3", ".wav", ".aac", ".ogg", ".flac", ".m4a"}
MODEL_3D_EXTS = {".glb", ".gltf", ".obj", ".stl", ".ply", ".fbx", ".blend"}
CODE_EXTS = {".py", ".sh", ".json", ".txt", ".md", ".csv", ".yaml", ".yml", ".xml", ".html", ".css"}


def classify_kind(filepath: str) -> str:
    ext = os.path.splitext(filepath)[1].lower()
    if ext in IMAGE_EXTS:
        return "image"
    if ext in VIDEO_EXTS:
        return "video"
    if ext in AUDIO_EXTS:
        return "audio"
    if ext in MODEL_3D_EXTS:
        return "3d"
    if ext in CODE_EXTS:
        return "code"
    return "other"


def guess_mime(filepath: str) -> str:
    ext = os.path.splitext(filepath)[1].lower()
    overrides = {
        ".glb": "model/gltf-binary",
        ".gltf": "model/gltf+json",
        ".blend": "application/x-blender",
        ".webp": "image/webp",
        ".svg": "image/svg+xml",
        ".mp4": "video/mp4",
        ".webm": "video/webm",
        ".mov": "video/quicktime",
        ".mkv": "video/x-matroska",
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
        ".ogg": "audio/ogg",
    }
    if ext in overrides:
        return overrides[ext]
    guessed, _ = mimetypes.guess_type(filepath)
    return guessed or "application/octet-stream"


def _encode_file_b64(path: str) -> str:
    with open(path, "rb") as f:
        return base64.b64encode(f.read()).decode("ascii")


def _ffprobe_json(filepath: str) -> Dict[str, Any]:
    if not shutil.which("ffprobe"):
        return {}
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_format",
        "-show_streams",
        "-of",
        "json",
        filepath,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=20)
    if proc.returncode != 0 or not proc.stdout.strip():
        return {}
    try:
        return json.loads(proc.stdout)
    except Exception:
        return {}


def _inspect_image(filepath: str, tmpdir: str) -> Dict[str, Any]:
    ext = os.path.splitext(filepath)[1].lower()
    metadata: Dict[str, Any] = {}
    preview_path = os.path.join(tmpdir, "preview.png")
    source_for_preview = filepath

    if ext == ".svg":
        raster_path = os.path.join(tmpdir, "svg_raster.png")
        if shutil.which("rsvg-convert"):
            subprocess.run(
                ["rsvg-convert", "-w", "1024", filepath, "-o", raster_path],
                check=False,
                capture_output=True,
                timeout=20,
            )
        elif shutil.which("inkscape"):
            subprocess.run(
                ["inkscape", filepath, "--export-type=png", f"--export-filename={raster_path}", "-w", "1024"],
                check=False,
                capture_output=True,
                timeout=30,
            )
        elif shutil.which("convert"):
            subprocess.run(
                ["convert", filepath, raster_path],
                check=False,
                capture_output=True,
                timeout=20,
            )
        if os.path.exists(raster_path):
            source_for_preview = raster_path
            metadata["rasterized_from_svg"] = True

    try:
        from PIL import Image  # type: ignore

        with Image.open(source_for_preview) as im:
            metadata["width"] = im.width
            metadata["height"] = im.height
            metadata["mode"] = im.mode
            metadata["format"] = im.format or ext.lstrip(".").upper()
            metadata["has_alpha"] = "A" in im.getbands()
            # Normalize to max 1280px PNG for multimodal LLM inspection
            copy_im = im.copy()
            copy_im.thumbnail((1280, 1280))
            copy_im.save(preview_path, format="PNG")
    except Exception:
        # Fallback if Pillow isn't available yet: try ImageMagick convert or raw PNG/JPEG
        if shutil.which("convert"):
            subprocess.run(
                ["convert", f"{source_for_preview}[0]", "-resize", "1280x1280>", preview_path],
                check=False,
                capture_output=True,
                timeout=20,
            )
        elif ext in {".png", ".jpg", ".jpeg"} and os.path.exists(source_for_preview):
            preview_path = source_for_preview

    preview_b64: Optional[str] = None
    if os.path.exists(preview_path):
        preview_b64 = _encode_file_b64(preview_path)

    dims = f"{metadata.get('width', '?')}x{metadata.get('height', '?')}"
    return {
        "metadata": metadata,
        "previewImageBase64": preview_b64,
        "previewLabel": f"Image Preview ({os.path.basename(filepath)} · {dims})",
    }


def _parse_fps(rate_str: Optional[str]) -> Optional[float]:
    if not rate_str or rate_str == "0/0":
        return None
    if "/" in rate_str:
        num, den = rate_str.split("/", 1)
        try:
            d = float(den)
            return round(float(num) / d, 3) if d != 0 else None
        except Exception:
            return None
    try:
        return round(float(rate_str), 3)
    except Exception:
        return None


def _inspect_video(filepath: str, tmpdir: str) -> Dict[str, Any]:
    probe = _ffprobe_json(filepath)
    fmt = probe.get("format", {})
    streams = probe.get("streams", [])
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), {})
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)

    duration = float(fmt.get("duration") or v_stream.get("duration") or 0.0)
    width = int(v_stream.get("width") or 0)
    height = int(v_stream.get("height") or 0)
    fps = _parse_fps(v_stream.get("avg_frame_rate") or v_stream.get("r_frame_rate"))

    metadata: Dict[str, Any] = {
        "duration_sec": round(duration, 3),
        "width": width,
        "height": height,
        "fps": fps,
        "video_codec": v_stream.get("codec_name"),
        "pix_fmt": v_stream.get("pix_fmt"),
        "has_audio": a_stream is not None,
        "audio_codec": a_stream.get("codec_name") if a_stream else None,
        "bit_rate": int(fmt["bit_rate"]) if fmt.get("bit_rate") else None,
    }

    sheet_path = os.path.join(tmpdir, "contact_sheet.png")
    preview_b64: Optional[str] = None

    if shutil.which("ffmpeg"):
        # Build a 2x3 (6-frame) keyframe contact sheet spread across the video duration
        num_frames = 6
        sample_fps = max(num_frames / max(duration, 0.5), 0.1) if duration > 0.2 else 2.0
        vf = (
            f"fps={sample_fps:.4f},"
            "scale=426:-2:force_original_aspect_ratio=decrease,"
            "pad=426:240:(ow-iw)/2:(oh-ih)/2:color=black,"
            "tile=3x2:padding=4:margin=4:color=0x111827"
        )
        proc = subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                filepath,
                "-frames:v",
                "1",
                "-vf",
                vf,
                sheet_path,
            ],
            capture_output=True,
            text=True,
            timeout=45,
        )
        # Fallback: single first frame if very short clip fails tile filter
        if proc.returncode != 0 or not os.path.exists(sheet_path):
            subprocess.run(
                ["ffmpeg", "-y", "-i", filepath, "-frames:v", "1", "-vf", "scale=960:-2", sheet_path],
                capture_output=True,
                text=True,
                timeout=30,
            )
        if os.path.exists(sheet_path):
            preview_b64 = _encode_file_b64(sheet_path)

    dur_label = f"{duration:.1f}s" if duration > 0 else "video"
    dims_label = f"{width}x{height}" if width and height else ""
    return {
        "metadata": metadata,
        "previewImageBase64": preview_b64,
        "previewLabel": f"Video Keyframes ({os.path.basename(filepath)} · {dims_label} {dur_label})".strip(),
    }


def _inspect_audio(filepath: str, tmpdir: str) -> Dict[str, Any]:
    probe = _ffprobe_json(filepath)
    fmt = probe.get("format", {})
    streams = probe.get("streams", [])
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), {})
    duration = float(fmt.get("duration") or a_stream.get("duration") or 0.0)

    metadata: Dict[str, Any] = {
        "duration_sec": round(duration, 3),
        "audio_codec": a_stream.get("codec_name"),
        "sample_rate": int(a_stream["sample_rate"]) if a_stream.get("sample_rate") else None,
        "channels": a_stream.get("channels"),
        "bit_rate": int(fmt["bit_rate"]) if fmt.get("bit_rate") else None,
    }

    wave_path = os.path.join(tmpdir, "waveform.png")
    preview_b64: Optional[str] = None
    if shutil.which("ffmpeg"):
        proc = subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                filepath,
                "-filter_complex",
                "aformat=channel_layouts=mono,showwavespic=s=960x240:colors=#fb923c",
                "-frames:v",
                "1",
                wave_path,
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if proc.returncode == 0 and os.path.exists(wave_path):
            preview_b64 = _encode_file_b64(wave_path)

    return {
        "metadata": metadata,
        "previewImageBase64": preview_b64,
        "previewLabel": f"Audio Waveform ({os.path.basename(filepath)} · {duration:.1f}s)",
    }


def _inspect_3d(filepath: str) -> Dict[str, Any]:
    metadata: Dict[str, Any] = {"extension": os.path.splitext(filepath)[1].lower()}
    try:
        import trimesh  # type: ignore

        loaded = trimesh.load(filepath)
        if hasattr(loaded, "geometry"):
            meshes = list(loaded.geometry.values())
            metadata["mesh_count"] = len(meshes)
            metadata["vertices"] = int(sum(len(m.vertices) for m in meshes if hasattr(m, "vertices")))
            metadata["faces"] = int(sum(len(m.faces) for m in meshes if hasattr(m, "faces")))
            if loaded.bounds is not None:
                metadata["bbox_min"] = [round(float(x), 4) for x in loaded.bounds[0]]
                metadata["bbox_max"] = [round(float(x), 4) for x in loaded.bounds[1]]
        elif hasattr(loaded, "vertices"):
            metadata["mesh_count"] = 1
            metadata["vertices"] = int(len(loaded.vertices))
            metadata["faces"] = int(len(loaded.faces))
            if loaded.bounds is not None:
                metadata["bbox_min"] = [round(float(x), 4) for x in loaded.bounds[0]]
                metadata["bbox_max"] = [round(float(x), 4) for x in loaded.bounds[1]]
    except Exception as exc:
        metadata["note"] = f"trimesh summary unavailable: {exc}"
    return {"metadata": metadata}


def inspect_path(filepath: str) -> Dict[str, Any]:
    if not os.path.exists(filepath):
        raise FileNotFoundError(f"File not found: {filepath}")

    kind = classify_kind(filepath)
    mime = guess_mime(filepath)
    size_bytes = os.path.getsize(filepath)

    result: Dict[str, Any] = {
        "path": filepath,
        "kind": kind,
        "mimeType": mime,
        "sizeBytes": size_bytes,
        "metadata": {},
    }

    with tempfile.TemporaryDirectory(prefix="media_inspect_") as tmpdir:
        if kind == "image":
            result.update(_inspect_image(filepath, tmpdir))
        elif kind == "video":
            result.update(_inspect_video(filepath, tmpdir))
        elif kind == "audio":
            result.update(_inspect_audio(filepath, tmpdir))
        elif kind == "3d":
            result.update(_inspect_3d(filepath))
        else:
            result["metadata"] = {"extension": os.path.splitext(filepath)[1].lower()}

    return result


def main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({"status": "error", "error": "Usage: media_inspector.py <filepath>"}))
        return 1
    target = sys.argv[1]
    try:
        info = inspect_path(target)
        print(json.dumps({"status": "ok", "result": info}))
        return 0
    except Exception as exc:
        print(json.dumps({"status": "error", "error": str(exc)}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
