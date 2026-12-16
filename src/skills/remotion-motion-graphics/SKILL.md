---
name: remotion-motion-graphics
description: Programmatic broadcast-quality video generation in code using Remotion (React + TypeScript) with spring physics, kinetic typography, animated light leaks, TransitionSeries wipe/slide transitions, SVG vector motion, particle bokeh, and frame-accurate audio sync.
---

# Programmatic Motion Graphics Video Skill (Remotion / React-to-MP4)

Use this skill whenever the user wants an **attractive, broadcast-grade promotional video, motion-graphics commercial, product launch teaser, kinetic typography reel, or animated explainer** — NEVER settle for flat static slideshows!

## 0. CRITICAL CREATIVE RULE — Never Just Display Raw Static Images
Do **NOT** just take a user's photo or web image and show the untouched picture on screen with a plain caption! Always **transform, extract, synthesize, or rebuild** visual assets so the video feels genuinely produced:
1. **2.5D Depth Parallax Extraction (`vm_extract_image_layers`)**:
   - Call `vm_extract_image_layers(input_path, output_dir)` to split any photo into a transparent RGBA `foreground.png` subject cutout + an OpenCV-inpainted clean `background.png` + dominant hex `palette`.
   - Animate `background.png` (slow zoom/drift + subtle depth-of-field blur) and `foreground.png` (faster opposite parallax translation + slight scale/float) on separate `<AbsoluteFill>` layers—and place kinetic typography **BETWEEN** the background and foreground for dramatic magazine-style depth!
2. **Build Real 3D Objects / Scenes in Blender Inspired by the Image**:
   - Treat reference images as visual inspiration: model a stylized 3D hero object, architectural landmark, or product in Blender (`blender_execute_code` + `blender_render_animation(transparent_bg=True)`), then composite the animated 3D video layer inside Remotion (`<OffthreadVideo>`).
3. **Vector & Palette Synthesis**:
   - Use the extracted hex `palette` to drive cohesive neon glows, animated SVG emblems (`strokeDashoffset`), geometric masks, and stylized motion graphics—or restyle/re-compose elements with `ai_generate_image(input_paths=[...])` + Pillow/OpenCV.

## 1. Core Remotion Rules (CRITICAL)
1. **Drive 100% of Motion from `useCurrentFrame()`**:
   - NEVER rely on CSS `transition` or `@keyframes` (they follow wall-clock time and break during headless frame-by-frame rendering).
   - Every opacity, position, scale, rotation, blur, clip-path, and SVG `strokeDashoffset` MUST be computed deterministically from `const frame = useCurrentFrame()` and `const { fps, width, height, durationInFrames } = useVideoConfig()`.
2. **Use `spring()` Physics & Eased `interpolate()`**:
   - Use `spring({ frame, fps, config: { damping: 14, stiffness: 120, mass: 0.8 } })` for snappy, natural reveals of headlines, badges, cards, and accent bars.
   - Always clamp `interpolate(frame, [start, end], [from, to], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })`.
3. **Never Leave a Frame Static — Layer 4+ Simultaneous Visual Elements**:
   - **Layer 1 — Dynamic Backdrop**: High-res photo/video with continuous smooth 2.5D Ken Burns zoom/pan + subtle chromatic/exposure pulse OR animated mesh gradient.
   - **Layer 2 — Atmospheric Motion**: Procedural floating light-bokeh particles, subtle animated lens flare / light leaks, film-grain vignette, and cinema letterbox bars (`2.2:1` feel).
   - **Layer 3 — Masked Kinetic Typography & Graphic Design**:
     - Staggered word/character mask reveals (`overflow: 'hidden'` + `translateY(100% -> 0%)` driven by `spring`).
     - Animated SVG accent lines (`strokeDashoffset`), glowing neon border frames, animated location coordinates / stat counters (`1,180 KM COASTLINE`, `120+ YEARS TRAM HERITAGE`), and vertical editorial typography.
   - **Layer 4 — Dynamic Transitions (`@remotion/transitions`)**:
     - Use `<TransitionSeries>` with `slide()`, `wipe()`, `clockWipe()`, or smooth `fade()` paired with spring/linear timing (`linearTiming({ durationInFrames: 18 })`) so scene changes feel energetic and intentional.
   - **Layer 5 — Audio & Beat Sync**:
     - Include a stereo soundtrack via `<Audio src={staticFile('bgm.wav')} />` (synthesized or uploaded) and drive subtle visual accents (waveform bars, neon glow pulse, light-leak intensity) on beat intervals (`Math.sin(frame / fps * Math.PI * 2)`).

## 2. Project Scaffolding & Rendering Inside `/workspace/work/remotion-app`
1. Create or reuse a lightweight Remotion workspace in `/workspace/work/remotion-app` with `remotion`, `@remotion/cli`, `@remotion/transitions`, `react`, `react-dom`.
2. Put images, videos, and audio in `public/` and reference them with `staticFile('...')` (and `<Img>` / `<OffthreadVideo>` / `<Audio>`).
3. Render headless to browser-ready H.264 MP4:
   ```bash
   npx remotion render src/index.ts MainPromo /workspace/work/promo_v2.mp4 \
     --codec=h264 --pixel-format=yuv420p --crf=18 --concurrency=2
   ```
4. **Mandatory Visual Verification**:
   - Call `vm_inspect_media("/workspace/work/promo_v2.mp4")` to inspect the 2×3 keyframe contact sheet.
   - Check that every kinetic headline, CJK character, animated accent, and transition frame is crisp, unclipped, and visually dynamic.
   - Publish the finished video with `vm_export_artifact` so the user gets instant playback + `v1/v2/v3` history.
