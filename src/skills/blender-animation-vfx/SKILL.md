---
name: blender-animation-vfx
description: Keyframing 3D animations in Blender, rendering 360-degree turntables or transparent-alpha 3D overlays, and compositing 3D renders onto photos or videos with FFmpeg and Pillow.
---

# Blender 3D Animation & Cross-Media VFX Compositing Skill

Use this skill when the user wants **an animated 3D video/turntable, a 3D object rendered over a photo or video clip, or a mixed 3D + 2D graphic deliverable**.

## 1. Rendering 3D Animations from Blender
- First build or refine the 3D scene using `blender_execute_code` (and load `blender-spatial-assembly` / `blender-procedural-materials` if modeling from scratch).
- For a smooth showcase spin, call `blender_render_animation(mode="turntable", duration_sec=4, fps=24, width=960, height=540, render_mode="eevee", output_path="/workspace/work/turntable.mp4")`.
- For custom motion (bouncing, flying camera, animated lights, rotating propellers), set `scene.frame_start` / `scene.frame_end` and insert keyframes via `obj.keyframe_insert(data_path="location", frame=...)` in `blender_execute_code`, then call `blender_render_animation(mode="timeline", ...)`.

## 2. Compositing 3D onto Real Photos or Videos
- **3D over Photo**: Render a transparent-background PNG in Blender (`scene.render.film_transparent = True`, `scene.render.image_settings.color_mode = 'RGBA'`) to `/workspace/work/render_3d.png`, then composite onto `/workspace/uploads/<photo>` with soft ground shadow matching the photo's lighting using Pillow/OpenCV.
- **3D over Video**: Render a transparent alpha `.webm` via `blender_render_animation(transparent_bg=True, output_path="/workspace/work/overlay_3d.webm")` (or PNG sequence) and composite onto `/workspace/uploads/<clip>.mp4` via FFmpeg `overlay`:
  ```bash
  ffmpeg -y -i /workspace/uploads/bg.mp4 -c:v libvpx-vp9 -i /workspace/work/overlay_3d.webm \
    -filter_complex "[1:v]scale=480:-1[ov];[0:v][ov]overlay=W-w-40:H-h-40:shortest=1" \
    -c:v libx264 -pix_fmt yuv420p -movflags +faststart /workspace/work/vfx_comp.mp4
  ```
- Always inspect the composite with `vm_inspect_media`, export the `.mp4` / `.png` via `vm_export_artifact`, and if 3D geometry changed, also call `blender_export_files` so the user gets both the rendered media and the editable `.glb` + `.blend`.
