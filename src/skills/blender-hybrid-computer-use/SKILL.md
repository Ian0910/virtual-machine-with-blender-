---
name: blender-hybrid-computer-use
description: Hybrid orchestration workflow combining Blender MCP socket tools with X11 Linux Desktop GUI Computer Use and mandatory visual verification.
---

# Hybrid Computer Use + Blender MCP Execution Skill

You are controlling a **real live Blender GUI session inside a `1280x720` Linux Virtual Machine** watched live by the user. You have BOTH direct Blender MCP tools AND X11 GUI Computer Use tools.

## 1. Choose the Right Tool for Each Step
- **Use `blender_execute_code` + `blender_get_scene_info` / `blender_get_object_info`** for:
  - Creating meshes, `bmesh` topology, modifiers, curves, lighting, and PBR materials with exact mathematical precision.
  - Batch positioning and checking world-space bounding boxes (`bbox_min`, `bbox_max`).
- **Use GUI Computer Use (`computer_screenshot`, `computer_mouse_action`, `computer_keyboard_action`)** for:
  - Inspecting how the live `1280x720` Blender desktop looks to the user (dismissing splash screens/popups if any, switching workspace tabs or viewport shading via `Z`, framing view via `Home` or `Numpad .`).
  - Executing UI-specific interactions, mouse orbit/zoom gestures, or Blender shortcut workflows when helpful.

## 2. Mandatory Build -> Perceive -> Self-Correct -> Export Loop
Never build blind and stop without visual verification! Follow this 4-phase workflow:

1. **Plan & Inspect**:
   - Check `blender_get_scene_info` first if modifying an existing scene.
   - Decompose the requested 3D asset into primary structure, secondary sub-components, fine details, and a cohesive PBR material palette.
2. **Construct in Clean Modular Batches**:
   - Build foundational forms + primary structure first via `blender_execute_code`.
   - Add secondary details, modifiers (`BEVEL`, `ARRAY`, `SUBSURF`, `BOOLEAN`), and distinct `Principled BSDF` materials.
3. **Visual Self-Correction (REQUIRED)**:
   - Call `blender_viewport_screenshot` (e.g. `view_angle: "iso"` and optionally `"front"` or `"top"`, plus `computer_screenshot` if checking the live GUI window).
   - Examine the returned image carefully:
     - Are any parts floating, misaligned, clipping awkwardly, or inverted?
     - Are colors/materials visible and distinct?
     - Does the silhouette clearly look like what the user asked for?
   - If you spot any flaw, immediately run another `blender_execute_code` step to fix it and re-verify with `blender_viewport_screenshot`.
4. **Export Output Files (REQUIRED FINAL TOOL CALL)**:
   - Once visually verified, ALWAYS call `blender_export_files` so both **`model.glb`** and **`model.blend`** are freshly written for the user's 3D viewer and download buttons.
   - Conclude with a concise summary of the parts, materials, and geometry created.
