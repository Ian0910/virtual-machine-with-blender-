---
name: blender-spatial-assembly
description: World-space coordinate math, primitive bounding-box rules, hierarchy conventions, and studio framing rules adapted from open-source Blender MCP assembly skills.
---

# Blender Spatial Assembly & Coordinate Precision Skill

Follow these geometric rules whenever building or modifying 3D models in Blender (`bpy` / `bmesh`):

## 1. Coordinate System & Units
- **Axes**: `+Z` is UP, `-Y` is FRONT (facing the front orthographic camera), `+X` is RIGHT.
- **Ground Plane**: Place the base/feet of standing models at `Z = 0.0` so models sit cleanly on the floor rather than centered underground at `Z = 0` with half their body below `-Z`.
- **Units**: 1 Blender unit = `1.0 meter`. Keep realistic or clean stylized proportions (e.g., chair ~`0.9m` tall, lighthouse ~`8m` tall, desk lamp ~`0.45m` tall).

## 2. Exact Primitive Bounds (Prevent Floating Parts & Gaps)
Never guess primitive sizes! Know exact default extents before scaling:
- `bpy.ops.mesh.primitive_cube_add(size=2.0, location=(0,0,0))` -> spans `[-1, 1]` on X, Y, Z (width/depth/height = `size`).
  - To place a box of dimensions `(W, D, H)` resting at `z_bottom`:
    create `size=1.0`, set `obj.scale = (W, D, H)`, apply scale (`bpy.ops.object.transform_apply(scale=True)`), and set `obj.location.z = z_bottom + H * 0.5`.
- `bpy.ops.mesh.primitive_cylinder_add(radius=R, depth=H, vertices=32)` -> spans `[-R, R]` on X/Y and `[-H/2, H/2]` on Z.
- `bpy.ops.mesh.primitive_cone_add(radius1=R1, radius2=R2, depth=H)` -> base at `Z = -H/2`, top at `Z = +H/2`.
- `bpy.ops.mesh.primitive_uv_sphere_add(radius=R)` / `ico_sphere_add(radius=R)` -> spans `[-R, R]` on all axes.
- `bpy.ops.mesh.primitive_torus_add(major_radius=R_maj, minor_radius=R_min)` -> outer XY radius `R_maj + R_min`, Z height `[-R_min, R_min]`.

## 3. Part Attachment & Overlap Tolerance
- **Physical Contact**: Every sub-part (roof, wheels, handles, legs, windows, antennas) MUST physically touch or embed `0.005m`–`0.02m` into its parent surface. Floating disconnected parts are the #1 3D modeling defect.
- **Verify with `blender_get_scene_info`**: Check `bbox_min` and `bbox_max` in world coordinates whenever stacking or attaching components.
- **Apply Scale Before Modifiers**: Always apply scale (`transform_apply(scale=True)`) before adding `Bevel` or `Solidify` modifiers so bevel widths are uniform across all axes.

## 4. Clean Scene Hygiene & Hierarchy
- On a **new** model request (not an incremental edit to the user's current model), clear default startup objects (`Cube`, `Light`, `Camera`) cleanly at the start of your first `blender_execute_code` call.
- Give every object a descriptive snake_case name (`lighthouse_tower`, `lantern_glass`, `island_rock_base`).
- Set smooth shading (`bpy.ops.object.shade_smooth()` or `shade_auto_smooth()`) on curved surfaces (cylinders, spheres, organic forms) and keep flat/beveled shading on crisp architectural facets.

## 5. Studio Lighting & Camera Setup
- Include a clean 3-point light setup (`SUN` or `AREA` key light, soft fill light, rim light) and an active `Camera` pointed at the model center in `.blend` so anyone opening the `.blend` file gets an immediate studio scene.
