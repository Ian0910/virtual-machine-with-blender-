---
name: video-editing-ffmpeg
description: Video trimming, montage stitching, xfade transitions, color grading, burned-in subtitles, motion graphics, audio mixing, and browser-ready H.264 encoding via FFmpeg, MoviePy, and OpenCV.
---

# Video Editing, Motion Graphics & Audio Mixing Skill

Use this skill whenever the user wants to **edit uploaded video clips, create a montage/reel, add transitions, color-grade footage, add titles/subtitles, composite overlays, mix audio, or generate animated motion graphics**.

## 1. Always Probe Inputs First
- Call `vm_inspect_media` on every input video/audio file in `/workspace/uploads/` to get exact `width`, `height`, `fps`, `duration_sec`, `video_codec`, and `has_audio`, plus a 2×3 keyframe contact sheet.
- When concatenating or applying `xfade` across multiple clips, normalize all clips to a matching resolution, frame rate, pixel format (`yuv420p`), and audio sample rate (`48000` Hz stereo) first.

## 2. Reliable Browser-Compatible Encoding Rules
Always encode final `.mp4` deliverables so every browser `<video>` player plays them smoothly:
```bash
ffmpeg -y -i input.mp4 \
  -c:v libx264 -preset fast -crf 20 -pix_fmt yuv420p \
  -c:a aac -b:a 192k -movflags +faststart \
  /workspace/work/edited_v1.mp4
```
- **Even Dimensions**: Always ensure output width and height are divisible by 2 (`scale=trunc(iw/2)*2:trunc(ih/2)*2`), otherwise `libx264` fails.
- **Text & Subtitles**: Use `drawtext` with explicit font path `/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf` (or Liberation/Noto CJK for CJK text) or render crisp PNG/SVG title cards with Pillow/Inkscape and overlay with `overlay` + fade alpha (`fade=t=in:st=0:d=0.4:alpha=1`).
- **Complex Motion / Keyframes**: Write a clean Python script in `/workspace/work/edit_video.py` using `moviepy` or `cv2` + `Pillow` (for animated lower-thirds, Ken Burns zoom/pan on still images, progress bars, or picture-in-picture) and pipe/encode via `ffmpeg` so future refinement turns can tweak timing, speed, or styling in seconds.
- **Audio Handling**: When trimming/fading audio, use `afade=t=in:st=0:d=0.5,afade=t=out:st=...:d=0.8` and `amix` with `normalize=0` + explicit `volume=` weights for clean voiceover + background music balance.

## 3. Mandatory Visual Verification & Export
1. Call `vm_inspect_media` on your rendered `/workspace/work/*.mp4` file. Inspect the 2×3 timestamped keyframe contact sheet to confirm cuts, transitions, text readability, framing, and no black/corrupted frames.
2. Optionally call `desktop_open_app("mpv", "/workspace/work/...")` if the user wants to watch playback on the live VM screen.
3. Call `vm_export_artifact` to publish the verified `.mp4` into `/workspace/exports/` (referencing `compare_before_path` if editing an uploaded video) so the Studio Video Player loads it automatically.
