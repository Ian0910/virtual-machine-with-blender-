#!/usr/bin/env python3
"""
Image Layer & Palette Extractor for Creative VM Studio.
Given any image in /workspace, extracts:
  1. foreground.png  - RGBA cutout of the main subject (via rembg, with fallback edge mask)
  2. background.png  - Inpainted clean background (via OpenCV Telea inpainting) for 2.5D parallax
  3. palette         - Top 5 dominant hex colors for cohesive motion graphics & 3D lighting
  4. subject_bbox    - Normalized [x, y, w, h] bounding box of the extracted foreground

Usage:
  python3 image_extractor.py <input_image> <output_dir>
"""

from __future__ import annotations

import json
import os
import sys
from typing import Any, Dict, List


def _extract_palette(img_rgb: Any, k: int = 5) -> List[str]:
    small = img_rgb.resize((96, 96))
    quantized = small.quantize(colors=k, method=2)
    palette = quantized.getpalette() or []
    counts = sorted(quantized.getcolors() or [], reverse=True)
    hex_colors: List[str] = []
    for _count, idx in counts[:k]:
        r, g, b = palette[idx * 3 : idx * 3 + 3]
        hex_colors.append(f"#{r:02x}{g:02x}{b:02x}")
    return hex_colors


def extract_layers(input_path: str, output_dir: str) -> Dict[str, Any]:
    if not os.path.exists(input_path):
        raise FileNotFoundError(f"Input image not found: {input_path}")

    os.makedirs(output_dir, exist_ok=True)
    fg_path = os.path.join(output_dir, "foreground.png")
    bg_path = os.path.join(output_dir, "background.png")

    from PIL import Image, ImageFilter  # type: ignore
    import numpy as np  # type: ignore

    orig = Image.open(input_path).convert("RGBA")
    w, h = orig.size
    palette = _extract_palette(orig.convert("RGB"), k=5)

    # 1. Foreground matte extraction using rembg (falls back gracefully if rembg not installed)
    fg_rgba = None
    method = "rembg"
    try:
        from rembg import remove  # type: ignore

        fg_rgba = remove(orig).convert("RGBA")
    except Exception:
        method = "center-salience-fallback"
        # Soft elliptical center mask fallback so 2.5D separation still works without rembg
        yy, xx = np.ogrid[:h, :w]
        dist = ((xx - w * 0.5) / (w * 0.38)) ** 2 + ((yy - h * 0.52) / (h * 0.42)) ** 2
        alpha = np.clip((1.15 - dist) * 255.0, 0, 255).astype(np.uint8)
        fg_rgba = orig.copy()
        fg_rgba.putalpha(Image.fromarray(alpha).filter(ImageFilter.GaussianBlur(radius=6)))

    fg_rgba.save(fg_path, format="PNG")

    # Compute normalized bounding box of non-transparent foreground pixels
    alpha_arr = np.array(fg_rgba.split()[-1])
    ys, xs = np.where(alpha_arr > 32)
    if len(xs) > 0 and len(ys) > 0:
        x0, x1 = int(xs.min()), int(xs.max())
        y0, y1 = int(ys.min()), int(ys.max())
        subject_bbox = [
            round(x0 / w, 4),
            round(y0 / h, 4),
            round((x1 - x0) / w, 4),
            round((y1 - y0) / h, 4),
        ]
    else:
        subject_bbox = [0.0, 0.0, 1.0, 1.0]

    # 2. Clean background inpainting so foreground can move in 2.5D parallax without ghosting
    inpainted = False
    try:
        import cv2  # type: ignore

        bgr = cv2.cvtColor(np.array(orig.convert("RGB")), cv2.COLOR_RGB2BGR)
        mask = (alpha_arr > 24).astype(np.uint8) * 255
        kernel = np.ones((15, 15), np.uint8)
        dilated = cv2.dilate(mask, kernel, iterations=1)
        bg_bgr = cv2.inpaint(bgr, dilated, inpaintRadius=7, flags=cv2.INPAINT_TELEA)
        bg_rgb = cv2.cvtColor(bg_bgr, cv2.COLOR_BGR2RGB)
        Image.fromarray(bg_rgb).save(bg_path, format="PNG")
        inpainted = True
    except Exception:
        # Soft blurred background fallback if OpenCV is unavailable
        orig.convert("RGB").filter(ImageFilter.GaussianBlur(radius=8)).save(bg_path, format="PNG")

    return {
        "input_path": input_path,
        "foreground_path": fg_path,
        "background_path": bg_path,
        "width": w,
        "height": h,
        "palette": palette,
        "subject_bbox": subject_bbox,
        "method": method,
        "background_inpainted": inpainted,
    }


def main() -> int:
    if len(sys.argv) < 3:
        print(json.dumps({"status": "error", "error": "Usage: image_extractor.py <input> <output_dir>"}))
        return 1
    try:
        res = extract_layers(sys.argv[1], sys.argv[2])
        print(json.dumps({"status": "ok", "result": res}))
        return 0
    except Exception as exc:
        print(json.dumps({"status": "error", "error": str(exc)}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
