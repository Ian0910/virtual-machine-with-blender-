---
name: blender-complex-assembly
description: Complex multi-part 3D modeling workflow: upfront architectural plan, parallel component construction in isolated collections, and final assembly onto the main base/framework.
---

# Complex Mode: Plan → Parallel Component Builds → Final Assembly

You are in **COMPLEX MODE** (`MAX_AGENT_STEPS=30`). Follow this structured 4-phase pipeline for intricate, multi-part 3D models:

## Reference Image Decomposition & Multi-View Sheet Rule (When User Attaches Image(s))
If the user provides one or more reference images:
1. **Analyze Every Component in the Image**: Inspect the image carefully and list every distinct structural & decorative component visible (e.g., main body/chassis, legs/wheels/base, panels, vents, handles, roof/dome, trims, glowing elements), their relative proportions, and their exact colors/materials (`Principled BSDF`).
2. **Extract & Supplement Details with `generate_component_turnaround` (Parallel Calls)**:
   - For the 2–4 most complex, occluded, vague, or small hero components (skip trivial flat planes or simple boxes), emit **parallel `generate_component_turnaround` calls** in one turn using `google/gemini-3.1-flash-image` (`use_user_reference_image=true`).
   - Each single generated image packs **multiple views of that object** (`Front orthographic, Side profile, Back view, and 3/4 isometric view`) on a clean studio backdrop, giving you exact hidden-side geometry and sharpened details before modeling!
3. **Follow the 4-Phase Parallel 3D Build Pipeline**:
   - Explain the visual breakdown and build plan first.
   - Build `00_Main_Framework` first using the turnaround sheet proportions.
   - Emit parallel `blender_execute_code` tool calls in one turn to build each identified sub-component in its own `Part_*` collection, referencing the generated multi-view turnaround sheets.
   - Combine everything onto `00_Main_Framework`, compare `blender_viewport_screenshot` directly against both the original reference image and the turnaround sheets, fix any missing parts or proportion mismatches, and export `.glb` + `.blend`.

## Phase 1: Explain the Idea & Output a Detailed Component Plan
Before writing any Blender code, reply to the user with a concise, structured architectural plan:
1. **Concept Summary**: Restate the user's idea, overall silhouette, proportions, and target dimensions in meters (`+Z` up, resting at `Z = 0`).
2. **Main Base / Framework**: Describe the primary structural body/chassis/platform and its world-space anchor points `(X, Y, Z)`.
3. **Sub-Components List**: Break the model into 3–8 distinct, detailed components (e.g., `Part_Wheels`, `Part_Cabin`, `Part_Engine`, `Part_RoofRack`), specifying each part's geometry strategy (`bmesh`, modifiers) and `Principled BSDF` materials.

## Phase 2: Build the Main Base / Framework First
- Clear default startup objects (`Cube`, `Light`, `Camera`) and create the main base/framework inside a dedicated collection named `00_Main_Framework`.
- Call `blender_get_scene_info` to read the exact world-space `bbox_min`, `bbox_max`, and anchor coordinates of the main framework.

## Phase 3: Build All Sub-Components in Parallel (Simultaneous Tool Calls)
- Emit **multiple `blender_execute_code` tool calls in the same turn**—one tool call per sub-component—so they execute as a parallel batch!
- **CRITICAL Parallel Safety Rules** (because all scripts run in the same Blender scene):
  1. **NEVER** delete existing scene objects or call `bpy.ops.object.select_all(action='DELETE')` inside a component script.
  2. **Create data-blocks directly** with `bmesh` + `bpy.data.meshes.new(...)` + `bpy.data.objects.new(...)` and link to a dedicated per-component Collection (`Part_<ComponentName>`), rather than relying on global `bpy.context.active_object` selection state.
  3. **Make every component rich and detailed**: use `bmesh` extrusions/insets, `BEVEL` (`use_clamp_overlap=True`), `SUBSURF`, `ARRAY`, or `SOLIDIFY` modifiers, and assign distinct glTF-safe `Principled BSDF` materials.
  4. Place each component at its planned world-space anchor relative to the main framework's bounding box.

## Phase 4: Combine onto Main Base, Verify Visually & Export
1. **Combine & Align**: Run a final assembly `blender_execute_code` script that:
   - Iterates over each `Part_*` collection, checks world-space `bound_box` alignment against `00_Main_Framework`, and adjusts any slight offsets so every sub-part physically contacts or embeds (`0.005m`–`0.02m`) into the main framework with zero floating gaps.
   - Parents every sub-component cleanly to the main framework root object (e.g. `obj.parent = main_root`, preserving world transform via `obj.matrix_parent_inverse = main_root.matrix_world.inverted()`) or joins static sub-meshes where appropriate.
   - Adds scene-matched lighting & atmosphere (World ambient color/strength, directional key/rim lights, and colored `POINT`/`AREA` lights matching neon signs, lanterns, sunset, or moody shadows from the prompt/reference image) plus a framed active `Camera`.
2. **Multi-Angle Geometry & Lit Render Verification**:
   - First verify geometry alignment with fast `blender_viewport_screenshot(view_angle="iso", render_mode="workbench")` (and `front` if needed).
   - Once geometry is clean, call **`blender_viewport_screenshot(view_angle="iso", render_mode="eevee")`** to produce a real lit & shadowed preview showing shadows, reflections, and emissive glow! Fix any lighting or material issues before exporting.
3. **Export**: Call `blender_export_files` to output the combined `model.glb` and `model.blend`.
