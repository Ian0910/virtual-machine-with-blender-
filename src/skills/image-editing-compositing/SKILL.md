---
name: image-editing-compositing
description: Photo retouching, background removal, graphic design, SVG vector creation, GIMP/Inkscape/ImageMagick/Pillow/OpenCV pipelines, and AI-hybrid image compositing inside /workspace.
---

# Image Editing, Retouching & Compositing Skill

Use this skill whenever the user wants to **edit an uploaded photo, remove/replace backgrounds, color-grade, composite multiple layers, design posters/logos/SVGs, or combine AI-generated imagery with deterministic pixel/vector precision**.

## 1. Choose the Right Tool inside `/workspace`
- **Python (`Pillow`, `opencv-python-headless`, `numpy`, `rembg`)**:
  - Best for deterministic compositing, alpha matting, background removal (`rembg`), color grading, shadows/glows, precise typography layouts, sharpening, and batch filters.
  - Always save intermediate scripts to `/workspace/work/` so follow-up user advice can tweak parameters cleanly without starting over!
- **ImageMagick (`convert` / `magick`)**:
  - Fast one-liners for resizing, cropping, drop shadows, borders, vignettes, LUT-style contrast/saturation curves, and format conversion (`.png`, `.jpg`, `.webp`).
- **Inkscape / `rsvg-convert`**:
  - Best for crisp vector logos, icons, UI badges, geometric posters, and scalable typography. Write clean `.svg` files with `vm_write_file`, then rasterize via `rsvg-convert -w 1920 input.svg -o output.png` or `inkscape`.
- **GIMP (`gimp -i -b` or GUI via `desktop_open_app("gimp", file)`)**:
  - Use when interactive brush/layer inspection on the virtual desktop or Script-Fu batch filters are requested.
- **AI Image Generation / Restyling (`ai_generate_image`)**:
  - Use to generate photographic backgrounds, textures, stylized artwork, or semantic image edits (`input_paths`), saving the output into `/workspace/work/` and then refining/compositing deterministically with Pillow/OpenCV/ImageMagick.

## 2. Mandatory Inspect -> Edit -> Verify -> Publish Loop
1. **Inspect First**: Run `vm_inspect_media` on every uploaded image in `/workspace/uploads/` to check exact resolution, aspect ratio, and alpha channel before editing.
2. **Non-Destructive Work**: Never overwrite `/workspace/uploads/*`. Write scripts and intermediate layers to `/workspace/work/`.
3. **Visual Self-Verification (REQUIRED)**: After rendering your edited image to `/workspace/work/...png`, call `vm_inspect_media` on the result and inspect the returned preview carefully:
   - Check text legibility, margins, alignment, and font fallback (use DejaVu Sans / Liberation Sans / Noto CJK installed in `/usr/share/fonts/`).
   - Check cutout edges (feather 1–2px alpha edges after `rembg` to avoid harsh halos).
   - Check exposure, color harmony, and aspect ratio.
4. **Publish Artifact (REQUIRED)**: Call `vm_export_artifact` with `source_path`, descriptive `filename`, and `compare_before_path` pointing to the original uploaded photo (or previous version) so the user gets an interactive **Before / After comparison slider** in the Studio UI.
