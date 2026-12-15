---
name: blender-procedural-materials
description: glTF 2.0 (.glb) compatible Principled BSDF material guidelines and procedural bmesh/modifier modeling patterns.
---

# Procedural Modeling & glTF-Safe PBR Materials Skill

## 1. Rich Detail Beyond Bare Primitives
Avoid lazy single-primitive placeholders. Build recognizable silhouettes and layered secondary details:
- Use **`bmesh`** extrusions, insets, loop cuts, tapered cross-sections, and vertex sculpting for custom shapes (pitched roofs, curved blades, ergonomic cushions, terrain rocks, hulls).
- Use **non-destructive modifiers**:
  - `BEVEL` (`width=0.02`, `segments=3`, `limit_method='ANGLE'`, `use_clamp_overlap=True`) for catching realistic specular highlights on hard edges.
  - `SUBSURF` (`levels=2`) for smooth organic or automotive curves.
  - `ARRAY` / `MIRROR` for symmetrical legs, pillars, windows, battlements, treads, or fences.
  - `SOLIDIFY` for walls, bowls, helmets, and hollow shells.
  - `BOOLEAN` (`solver='EXACT'`) for clean window cutouts, ports, and recessed panels.

## 2. glTF 2.0 (`.glb`) Material Compatibility Rules
Because users preview and download **`.glb`** as well as **`.blend`**, every material MUST export cleanly through Blender's glTF 2.0 exporter:
- Always create materials with `mat.use_nodes = True` and configure the **`Principled BSDF`** node directly connected to **`Material Output`**.
- **Supported & Exported Principled BSDF Inputs**:
  - `Base Color`: `(R, G, B, 1.0)` in linear RGB (`0.0`–`1.0`). Use cohesive, intentional color palettes!
  - `Metallic`: `0.0` for dielectrics (wood, stone, plastic, cloth, foliage) or `0.85`–`1.0` for metals (steel, brass, gold, chrome).
  - `Roughness`: `0.1`–`0.25` for polished metal/glass/ceramic, `0.4`–`0.65` for painted surfaces/wood, `0.8`–`0.95` for matte stone/soil/fabric.
  - `Emission Color` & `Emission Strength` (Blender 4.x input names; fall back safely if `Emission` exists): ideal for neon signs, lanterns, screens, thrusters, magic crystals, headlights.
  - `Alpha` + `mat.blend_method = 'BLEND'` (if available): for tinted glass (`Alpha = 0.35`, `Roughness = 0.08`).
- **Avoid Blender-Only Procedural Noise Trees Without Base Color**: Pure `ShaderNodeTexNoise -> ColorRamp` chains do NOT automatically bake into `.glb` textures and export white! Always set a rich `Principled BSDF` `Base Color` (and assign multiple distinct material slots to different face regions of a mesh for multi-color detail!).
- **Blender 3.0.1 Image Colorspace Compatibility**: Ubuntu 22.04 stock Blender is `3.0.1`, where `img.colorspace_settings.name` may only allow `('Linear', 'sRGB')` instead of `'Non-Color'`. If setting an image's colorspace (e.g., for normal/roughness maps), check `img.colorspace_settings.bl_rna.properties['name'].enum_items` first and fall back to `'Linear'` if `'Non-Color'` is not present.

## 3. Helper Function Pattern for Safe Blender 3.x / 4.x Materials
```python
def make_pbr_material(name, color=(0.8, 0.8, 0.8, 1.0), metallic=0.0, roughness=0.5, emission=None, emission_strength=0.0, alpha=1.0):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    if bsdf is None:
        bsdf = mat.node_tree.nodes.new('ShaderNodeBsdfPrincipled')
    bsdf.inputs['Base Color'].default_value = color
    bsdf.inputs['Metallic'].default_value = metallic
    bsdf.inputs['Roughness'].default_value = roughness
    if alpha < 1.0 and 'Alpha' in bsdf.inputs:
        bsdf.inputs['Alpha'].default_value = alpha
    if emission is not None:
        if 'Emission Color' in bsdf.inputs:
            bsdf.inputs['Emission Color'].default_value = emission
        elif 'Emission' in bsdf.inputs:
            bsdf.inputs['Emission'].default_value = emission
        if 'Emission Strength' in bsdf.inputs:
            bsdf.inputs['Emission Strength'].default_value = emission_strength
    return mat
```
