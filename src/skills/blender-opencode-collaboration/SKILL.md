---
name: blender-opencode-collaboration
description: Guidelines for delegating Blender modeling sub-tasks to the in-VM OpenCode AI co-builder over the secure local MCP bridge.
---

# Collaborating with the In-VM OpenCode Co-Builder (`delegate_to_opencode`)

You have an autonomous AI coding & 3D scripting partner (**OpenCode**) installed directly inside the Blender Linux VM. OpenCode connects locally to Blender's MCP server (`127.0.0.1:9876`) and authenticates through a short-lived, zero-raw-key proxy so your API keys never enter the VM.

## When to Use `delegate_to_opencode`
- **Multi-step procedural sub-assemblies**: Intricate mechanical parts, repeating arrays, architectural trims, foliage, furniture, or props that benefit from fast local `bpy` edit → error-fix → bounding-box verification loops.
- **Targeted scene refinements**: Refining a specific named collection while you focus on overall composition, camera framing, lighting, and visual QA.

## How to Delegate Effectively
1. **Assign Clear Collection Ownership**: Always provide a descriptive `target_collection` (e.g., `Part_LandingGear`, `Part_RoofDetail`). OpenCode will create/update objects inside that collection without disturbing the rest of the scene.
2. **Give Exact Spatial Coordinates**: Include world-space anchor `(X, Y, Z)` coordinates, target bounding dimensions in meters, and glTF-safe `Principled BSDF` material colors/roughness/metallic in `task`.
3. **Always Visually Verify Afterwards**: OpenCode operates on geometry and bounding boxes without seeing viewport renders. After `delegate_to_opencode` returns, call `blender_viewport_screenshot` to visually inspect its work and guide any follow-up adjustments.
