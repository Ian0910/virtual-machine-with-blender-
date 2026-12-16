---
name: blender-procedural-materials
description: Photorealistic glTF 2.0 (.glb) compatible image-backed PBR materials, studio HDRI reflections, and micro-detail bmesh/modifier modeling patterns.
---

# Procedural Modeling, Micro-Detail & glTF-Safe PBR Materials Skill

## 1. Rich Micro-Detail Beyond Bare Primitives
Avoid blocky, toy-like single-primitive placeholders. Every hero asset must include a dedicated **Micro-Detail & Surface Finish Pass**:
- **Chamfers & Bevels**: Apply `BEVEL` (`width=0.001`–`0.02` scaled to object size, `segments=3`, `limit_method='ANGLE'`, `use_clamp_overlap=True`) on all hard-surface parts (cases, lugs, bezels, frames, brackets, furniture edges) so edges catch crisp specular highlights instead of looking razor-sharp or blocky.
- **Tactile Surface Features (never fake with flat stripes!)**:
  - **Stitching**: Model individual angled thread dashes along a recessed stitch groove (using `bmesh` or arrayed capsules) — **never** paint a flat beige stripe on top of leather or fabric.
  - **Fasteners & Knurling**: Add real slotted micro-screws, rivets, punched strap/buckle holes, and radially fluted/knurled grooves on crowns, dials, and knobs.
  - **Mechanical Precision**: Cut real involute/trapezoidal gear teeth, hollowed spoked wheels with chamfered spokes, layered skeletonized bridges, and recessed jewel bearings.
- **Non-destructive Modifiers**: Use `SUBSURF` (`levels=2`) for organic/curved surfaces, `ARRAY` / `MIRROR` for symmetrical details, `SOLIDIFY` for shells, and `BOOLEAN` (`solver='EXACT'`) for clean cutouts and holes.

## 2. Photorealistic Image-Backed PBR Materials (100% glTF `.glb` Compatible)
Do **not** settle for flat, solid-color `Principled BSDF` materials on hero surfaces (leather, brushed steel, brass, wood, stone, fabric). Flat colors look like plastic.

Instead, use the **pre-imported zero-dependency PBR helpers** available directly in `blender_execute_code` (`make_textured_pbr`, `make_clear_glass`, `apply_studio_hdri`, `ensure_uvs`):
- **`make_textured_pbr(name, preset, color, metallic, roughness, normal_strength, uv_scale)`** generates seamless 2D **Albedo + Roughness + Tangent-Space Normal** PNG maps, packs them into Blender (`img.pack()`), and connects them via `ShaderNodeTexImage` → `Principled BSDF` so they export cleanly into **`.glb`**, **`.blend`**, and **Three.js**:
  - `preset='leather'`: pebbled organic leather grain with dark crease micro-AO (great for watch straps, seats, bags).
  - `preset='brushed_metal'`: fine directional brushed steel/titanium streaks (`metallic=0.95`, `roughness=0.28`).
  - `preset='radial_brass'`: circular lathe/sunburst satin brass brushing (`metallic=0.96`, `roughness=0.25`) for gears and plates.
  - `preset='slate_stone'`: dark mineral slate with subtle veins (`metallic=0.0`, `roughness=0.72`) for studio backdrops and stone bases.
  - `preset='wood'`: organic wood grain with annual ring variation.
  - `preset='fabric'`: fine woven cloth micro-bump.
- **Always call `ensure_uvs(obj, scale=...)`** on custom `bmesh` objects before exporting so the packed 2D PBR textures map cleanly in glTF `.glb`!
- **Clear Glass / Sapphire Crystal**: Use `make_clear_glass(name="Sapphire_Crystal", roughness=0.02, ior=1.52, alpha=0.12)` for crisp Fresnel rim glints without milky EEVEE haze.
- **Studio HDRI Reflections & Backdrop**: Call `apply_studio_hdri(bpy.context.scene, strength=1.15)` so metallic surfaces reflect realistic studio softboxes under `AgX` tone mapping, and optionally place a textured dark slate studio ground plane beneath the model for grounded contact shadows.
- **Avoid Blender-Only Procedural Noise Trees Without Base Color**: Pure `ShaderNodeTexNoise -> ColorRamp` chains do NOT automatically bake into `.glb` textures and export white! Use `make_textured_pbr(...)` (which generates real packed PNGs) or set a rich `Principled BSDF` `Base Color`.
- **Blender 3.0.1 Image Colorspace Compatibility**: Ubuntu 22.04 stock Blender is `3.0.1`, where `img.colorspace_settings.name` may only allow `('Linear', 'sRGB')` instead of `'Non-Color'`. `make_textured_pbr` handles this automatically; if writing custom image loaders, check `img.colorspace_settings.bl_rna.properties['name'].enum_items` first and fall back to `'Linear'`.

## 3. Recommended Material & Lighting Snippet
```python
# 1. Studio HDRI reflections + AgX tone mapping
apply_studio_hdri(bpy.context.scene, strength=1.15)

# 2. Real image-backed PBR materials (automatically packed & glTF-compatible)
mat_steel = make_textured_pbr("Brushed_Steel", preset="brushed_metal", color=(0.74, 0.75, 0.77), metallic=0.96, roughness=0.28, normal_strength=0.45, uv_scale=4.0)
mat_brass = make_textured_pbr("Machined_Brass", preset="radial_brass", color=(0.82, 0.64, 0.28), metallic=0.96, roughness=0.24, normal_strength=0.5, uv_scale=2.0)
mat_leather = make_textured_pbr("Cognac_Leather", preset="leather", color=(0.34, 0.14, 0.06), metallic=0.0, roughness=0.48, normal_strength=0.85, uv_scale=6.0)
mat_crystal = make_clear_glass("Sapphire_Crystal", roughness=0.02, ior=1.52, alpha=0.12)

# 3. Assign & ensure clean box UVs on every custom bmesh object
obj.data.materials.append(mat_leather)
ensure_uvs(obj, scale=25.0)
```
