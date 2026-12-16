#!/usr/bin/env python3
"""
Assembles a cinematic 1280x720 30fps H.264 MP4 Hong Kong Promotional Video (香港宣傳片)
inside the VM using Pillow (CJK bilingual lower-thirds & title cards), NumPy (warm
pentatonic orchestral-ambient stereo soundtrack), and FFmpeg (Ken Burns motion + xfade).
"""

from __future__ import annotations

import glob
import math
import os
import struct
import subprocess
import tempfile
import wave
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ARTIFACT_DIR = Path(
    "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/63258fa8-4209-4569-9516-2cd1afe29076"
)
REPO_DIR = Path("/home/antigravity/Ian0910/virtual-machine-with-blender-")
PUBLIC_OUT = REPO_DIR / "public" / "demos" / "hong_kong_promo.mp4"
ARTIFACT_OUT = ARTIFACT_DIR / "hong_kong_promo.mp4"

FONT_SERIF_BOLD = "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc"
FONT_SANS_REG = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"

W, H = 1280, 720
FPS = 30

SCENES = [
    {
        "glob": "hk_scene1_harbour_*.jpg",
        "zh": "維多利亞港 · 璀璨天際",
        "en": "VICTORIA HARBOUR  •  ICONIC SKYLINE",
        "tag": "ONLY IN HONG KONG",
        "duration": 5.0,
        "motion": "zoom_in",
    },
    {
        "glob": "hk_scene2_peak_*.jpg",
        "zh": "太平山頂 · 東方之珠",
        "en": "THE PEAK  •  PEARL OF THE ORIENT",
        "tag": "PANORAMIC NIGHTS",
        "duration": 5.0,
        "motion": "pan_right",
    },
    {
        "glob": "hk_scene3_tram_neon_*.jpg",
        "zh": "百年叮叮 · 霓虹脈動",
        "en": "HERITAGE TRAMS  •  NEON PULSE",
        "tag": "EAST MEETS WEST",
        "duration": 5.0,
        "motion": "zoom_out",
    },
    {
        "glob": "hk_scene4_dimsum_*.jpg",
        "zh": "港式點心 · 味覺盛宴",
        "en": "CULINARY CAPITAL  •  DIM SUM HERITAGE",
        "tag": "TASTE HONG KONG",
        "duration": 5.0,
        "motion": "zoom_in_center",
    },
    {
        "glob": "hk_scene5_westkowloon_*.jpg",
        "zh": "西九文化 · 綻放未來",
        "en": "WEST KOWLOON  •  CULTURE & HORIZON",
        "tag": "ASIA'S WORLD CITY",
        "duration": 5.0,
        "motion": "pan_left",
    },
]


def load_font(path: str, size: int) -> ImageFont.FreeTypeFont:
    # index=1 selects TC (Traditional Chinese) in Noto CJK TTC collections
    try:
        return ImageFont.truetype(path, size=size, index=1)
    except Exception:
        return ImageFont.truetype(path, size=size)


def create_scene_overlay(zh_title: str, en_sub: str, tag: str, out_path: Path) -> None:
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    # Subtle cinematic bottom gradient scrim & top vignette bar
    for y in range(H - 270, H):
        t = (y - (H - 270)) / 270.0
        alpha = int(230 * (t ** 1.35))
        draw.line([(0, y), (W, y)], fill=(8, 11, 18, alpha))

    for y in range(0, 90):
        t = 1.0 - (y / 90.0)
        alpha = int(115 * (t ** 1.6))
        draw.line([(0, y), (W, y)], fill=(8, 11, 18, alpha))

    # Thin letterbox bars (cinema 2.2:1 feel)
    bar_h = 34
    draw.rectangle([0, 0, W, bar_h], fill=(5, 7, 12, 235))
    draw.rectangle([0, H - bar_h, W, H], fill=(5, 7, 12, 235))

    # Top-right subtle brand seal
    f_tag = load_font(FONT_SANS_REG, 16)
    f_zh = load_font(FONT_SERIF_BOLD, 50)
    f_en = load_font(FONT_SANS_REG, 20)

    # Gold/crimson accent bar on bottom-left
    x0 = 72
    y_zh = H - 156
    draw.rectangle([x0, y_zh + 8, x0 + 5, y_zh + 96], fill=(245, 158, 11, 255))

    # Tag pill above title
    draw.text((x0 + 22, y_zh - 26), tag, font=f_tag, fill=(251, 191, 36, 230))

    # Drop shadow + crisp Traditional Chinese headline
    draw.text((x0 + 24, y_zh + 2), zh_title, font=f_zh, fill=(0, 0, 0, 175))
    draw.text((x0 + 22, y_zh), zh_title, font=f_zh, fill=(255, 255, 255, 250))

    # English subtitle
    draw.text((x0 + 24, y_zh + 68), en_sub, font=f_en, fill=(0, 0, 0, 160))
    draw.text((x0 + 22, y_zh + 66), en_sub, font=f_en, fill=(226, 232, 240, 235))

    overlay.save(out_path, format="PNG")


def create_title_card(
    bg_image: Path,
    kicker: str,
    main_zh: str,
    sub_en: str,
    footer: str,
    out_path: Path,
) -> None:
    base = Image.open(bg_image).convert("RGB").resize((W, H), Image.Resampling.LANCZOS)
    base = base.filter(ImageFilter.GaussianBlur(radius=14))
    dark = Image.new("RGBA", (W, H), (7, 10, 18, 178))
    comp = Image.alpha_composite(base.convert("RGBA"), dark)
    draw = ImageDraw.Draw(comp)

    # Cinema bars
    draw.rectangle([0, 0, W, 34], fill=(5, 7, 12, 245))
    draw.rectangle([0, H - 34, W, H], fill=(5, 7, 12, 245))

    # Subtle golden-crimson decorative frame lines
    cx = W // 2
    draw.line([(cx - 160, 245), (cx + 160, 245)], fill=(245, 158, 11, 200), width=2)
    draw.line([(cx - 160, 475), (cx + 160, 475)], fill=(245, 158, 11, 200), width=2)

    f_kicker = load_font(FONT_SANS_REG, 22)
    f_main = load_font(FONT_SERIF_BOLD, 76)
    f_sub = load_font(FONT_SANS_REG, 26)
    f_foot = load_font(FONT_SANS_REG, 18)

    def draw_centered(y: int, text: str, font: ImageFont.FreeTypeFont, color: tuple[int, int, int, int]) -> None:
        bbox = draw.textbbox((0, 0), text, font=font)
        tw = bbox[2] - bbox[0]
        draw.text((cx - tw // 2 + 2, y + 2), text, font=font, fill=(0, 0, 0, 170))
        draw.text((cx - tw // 2, y), text, font=font, fill=color)

    draw_centered(205, kicker, f_kicker, (251, 191, 36, 240))
    draw_centered(278, main_zh, f_main, (255, 255, 255, 255))
    draw_centered(396, sub_en, f_sub, (226, 232, 240, 240))
    if footer:
        draw_centered(510, footer, f_foot, (148, 163, 184, 230))

    comp.convert("RGB").save(out_path, format="PNG")


def synthesize_cinematic_bgm(duration_sec: float, out_wav: Path) -> None:
    """Synthesize a warm, uplifting pentatonic orchestral-ambient stereo soundtrack."""
    sr = 44100
    n = int(sr * duration_sec)
    t = np.linspace(0.0, duration_sec, n, endpoint=False)

    # D major pentatonic cinematic chord progression (D, Bm7, Gmaj7, A6)
    chords = [
        [146.83, 220.00, 293.66, 369.99, 440.00],  # D major
        [123.47, 220.00, 293.66, 369.99, 493.88],  # Bm7
        [196.00, 246.94, 293.66, 369.99, 493.88],  # Gmaj7
        [110.00, 220.00, 277.18, 329.63, 440.00],  # A major
    ]

    left = np.zeros(n, dtype=np.float64)
    right = np.zeros(n, dtype=np.float64)

    chord_len = 5.0
    for idx, freqs in enumerate(chords * 3):
        start_t = idx * chord_len
        if start_t >= duration_sec:
            break
        end_t = min(start_t + chord_len + 0.8, duration_sec)
        s0 = int(start_t * sr)
        s1 = int(end_t * sr)
        seg_t = t[s0:s1] - start_t
        seg_len = end_t - start_t
        # Smooth attack/release envelope
        env = np.minimum(seg_t / 0.9, 1.0) * np.minimum((seg_len - seg_t) / 1.0, 1.0)
        env = np.clip(env, 0.0, 1.0)

        pad_l = np.zeros_like(seg_t)
        pad_r = np.zeros_like(seg_t)
        for fi, f in enumerate(freqs):
            detune = 1.0 + (0.0025 if fi % 2 == 0 else -0.0025)
            wave_l = np.sin(2.0 * math.pi * f * seg_t) + 0.25 * np.sin(4.0 * math.pi * f * seg_t)
            wave_r = np.sin(2.0 * math.pi * f * detune * seg_t) + 0.25 * np.sin(4.0 * math.pi * f * detune * seg_t)
            weight = 0.24 if fi == 0 else 0.14
            pad_l += weight * wave_l
            pad_r += weight * wave_r

        left[s0:s1] += pad_l * env
        right[s0:s1] += pad_r * env

    # Gentle sparkling pentatonic melody chimes (guzheng/bell-inspired)
    melody_notes = [
        (0.8, 587.33), (2.2, 659.25), (3.6, 739.99), (5.2, 880.00),
        (6.8, 739.99), (8.4, 659.25), (10.0, 587.33), (11.5, 880.00),
        (13.2, 987.77), (15.0, 880.00), (16.8, 739.99), (18.4, 659.25),
        (20.0, 587.33), (21.6, 739.99), (23.2, 880.00), (24.8, 1174.66),
    ]
    for onset, freq in melody_notes:
        if onset >= duration_sec - 0.5:
            continue
        dur = min(2.4, duration_sec - onset)
        s0 = int(onset * sr)
        s1 = int((onset + dur) * sr)
        nt = t[s0:s1] - onset
        env = (1.0 - np.exp(-nt * 35.0)) * np.exp(-nt * 2.1)
        chime = 0.16 * env * (
            np.sin(2.0 * math.pi * freq * nt)
            + 0.35 * np.sin(4.0 * math.pi * freq * nt) * np.exp(-nt * 2.5)
        )
        pan = 0.5 + 0.28 * math.sin(onset)
        left[s0:s1] += chime * (1.0 - pan * 0.4)
        right[s0:s1] += chime * (0.6 + pan * 0.4)

    # Subtle warm heartbeat pulse
    pulse = 0.08 * np.exp(-((t % 1.0) * 6.5)) * np.sin(2.0 * math.pi * 73.42 * t)
    left += pulse
    right += pulse

    # Master fade-in (1.2s) and fade-out (2.5s)
    master_env = np.minimum(t / 1.2, 1.0) * np.minimum((duration_sec - t) / 2.5, 1.0)
    master_env = np.clip(master_env, 0.0, 1.0)
    left *= master_env
    right *= master_env

    # Normalize softly to -2 dB peak
    peak = max(float(np.max(np.abs(left))), float(np.max(np.abs(right))), 1e-6)
    gain = 0.78 / peak
    pcm = np.stack([left * gain, right * gain], axis=1)
    pcm_int16 = np.clip(pcm * 32767.0, -32768, 32767).astype("<i2")

    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm_int16.tobytes())


def render_scene_clip(
    img_path: Path,
    overlay_path: Path | None,
    motion: str,
    duration: float,
    out_mp4: Path,
) -> None:
    frames = int(round(duration * FPS))
    # High-res supersample scale before zoompan for butter-smooth motion
    if motion == "zoom_in":
        zp = f"zoompan=z='min(zoom+0.0008,1.14)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={W}x{H}:fps={FPS}"
    elif motion == "zoom_out":
        zp = f"zoompan=z='if(lte(on,1),1.14,max(1.0,zoom-0.0008))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={W}x{H}:fps={FPS}"
    elif motion == "pan_right":
        zp = f"zoompan=z='1.12':x='(iw-iw/zoom)*(on/{frames})':y='ih/2-(ih/zoom/2)':d={frames}:s={W}x{H}:fps={FPS}"
    elif motion == "pan_left":
        zp = f"zoompan=z='1.12':x='(iw-iw/zoom)*(1-on/{frames})':y='ih/2-(ih/zoom/2)':d={frames}:s={W}x{H}:fps={FPS}"
    else:
        zp = f"zoompan=z='min(zoom+0.0007,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={W}x{H}:fps={FPS}"

    if overlay_path is not None:
        cmd = [
            "ffmpeg", "-y",
            "-loop", "1", "-i", str(img_path),
            "-loop", "1", "-i", str(overlay_path),
            "-filter_complex",
            (
                f"[0:v]scale=2560:1440:force_original_aspect_ratio=increase,crop=2560:1440,{zp},format=rgba[bg];"
                f"[1:v]format=rgba,fade=t=in:st=0.4:d=0.6:alpha=1,fade=t=out:st={duration - 0.7:.2f}:d=0.6:alpha=1[ov];"
                f"[bg][ov]overlay=0:0:shortest=1,format=yuv420p[v]"
            ),
            "-map", "[v]",
            "-t", f"{duration:.2f}",
            "-r", str(FPS),
            "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p",
            str(out_mp4),
        ]
    else:
        cmd = [
            "ffmpeg", "-y",
            "-loop", "1", "-i", str(img_path),
            "-vf", f"scale={W}:{H},format=yuv420p",
            "-t", f"{duration:.2f}",
            "-r", str(FPS),
            "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p",
            str(out_mp4),
        ]

    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def main() -> None:
    PUBLIC_OUT.parent.mkdir(parents=True, exist_ok=True)
    resolved_scenes = []
    for s in SCENES:
        matches = sorted(glob.glob(str(ARTIFACT_DIR / s["glob"])))
        if not matches:
            raise FileNotFoundError(f"Missing generated scene image matching {s['glob']}")
        resolved_scenes.append({**s, "img": Path(matches[-1])})

    with tempfile.TemporaryDirectory(prefix="hk_promo_") as tmp:
        tmp_dir = Path(tmp)
        clips: list[tuple[Path, float]] = []

        # 1. Opening Title Card (2.8s)
        intro_png = tmp_dir / "intro.png"
        create_title_card(
            bg_image=resolved_scenes[0]["img"],
            kicker="ONLY IN HONG KONG  •  2026",
            main_zh="香港 · 感受每一刻",
            sub_en="A CITY MADE TO BE FELT",
            footer="維多利亞港  |  太平山頂  |  百年叮叮  |  地道美食  |  西九文化",
            out_path=intro_png,
        )
        intro_mp4 = tmp_dir / "clip_00_intro.mp4"
        render_scene_clip(intro_png, None, "static", 2.8, intro_mp4)
        clips.append((intro_mp4, 2.8))

        # 2. Five Cinematic Hong Kong Scenes (5.0s each)
        for idx, sc in enumerate(resolved_scenes, start=1):
            ov_png = tmp_dir / f"overlay_{idx:02d}.png"
            create_scene_overlay(sc["zh"], sc["en"], sc["tag"], ov_png)
            clip_mp4 = tmp_dir / f"clip_{idx:02d}.mp4"
            render_scene_clip(sc["img"], ov_png, sc["motion"], sc["duration"], clip_mp4)
            clips.append((clip_mp4, sc["duration"]))

        # 3. Closing End Card (3.6s)
        outro_png = tmp_dir / "outro.png"
        create_title_card(
            bg_image=resolved_scenes[1]["img"],
            kicker="ASIA'S WORLD CITY",
            main_zh="香港 · 亞洲國際都會",
            sub_en="HONG KONG — WHERE EAST MEETS BEST",
            footer="DiscoverHongKong.com",
            out_path=outro_png,
        )
        outro_mp4 = tmp_dir / "clip_99_outro.mp4"
        render_scene_clip(outro_png, None, "static", 3.6, outro_mp4)
        clips.append((outro_mp4, 3.6))

        # 4. Chain all clips with smooth 0.7s xfade transitions
        fade_d = 0.7
        inputs: list[str] = []
        for clip_path, _ in clips:
            inputs.extend(["-i", str(clip_path)])

        filter_parts: list[str] = []
        current_label = "[0:v]"
        offset = clips[0][1] - fade_d
        total_duration = clips[0][1]

        for i in range(1, len(clips)):
            next_label = f"[v{i}]"
            filter_parts.append(
                f"{current_label}[{i}:v]xfade=transition=fade:duration={fade_d:.2f}:offset={offset:.2f}{next_label}"
            )
            current_label = next_label
            total_duration = offset + clips[i][1]
            offset = total_duration - fade_d

        # Add final fade-in from black and fade-out to black
        filter_parts.append(
            f"{current_label}fade=t=in:st=0:d=0.6,fade=t=out:st={total_duration - 0.9:.2f}:d=0.9,format=yuv420p[vout]"
        )

        # 5. Synthesize matching stereo cinematic soundtrack
        bgm_wav = tmp_dir / "bgm.wav"
        synthesize_cinematic_bgm(total_duration, bgm_wav)

        cmd = [
            "ffmpeg", "-y",
            *inputs,
            "-i", str(bgm_wav),
            "-filter_complex", ";".join(filter_parts),
            "-map", "[vout]",
            "-map", f"{len(clips)}:a",
            "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k",
            "-movflags", "+faststart",
            "-shortest",
            str(PUBLIC_OUT),
        ]
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    # Mirror to artifact directory as well
    subprocess.run(["cp", str(PUBLIC_OUT), str(ARTIFACT_OUT)], check=True)
    print(f"SUCCESS: Built {PUBLIC_OUT} ({PUBLIC_OUT.stat().st_size} bytes, ~{total_duration:.1f}s)")


if __name__ == "__main__":
    main()
