"""
Blender MCP Live Socket Bridge for Online Lightweight Blender Builder.
Adapted from the open-source ahujasid/blender-mcp socket architecture (MIT).

Auto-loaded on Blender startup:
  blender --python /opt/blender-builder/blender_mcp_addon.py

Exposes a localhost-only JSON-over-TCP server on 127.0.0.1:9876 and schedules
all Blender API (`bpy`) operations on Blender's main UI thread via
`bpy.app.timers` so the live GUI viewport updates in real time.
"""

from __future__ import annotations

import base64
import contextlib
import io
import json
import math
import os
import queue
import socket
import sys
import threading
import traceback
from typing import Any, Dict, List, Optional, Tuple

try:
    import bpy
    import bmesh
    import mathutils
except ImportError:
    bpy = None  # Allows syntax check / unit test mocking outside Blender
    bmesh = None
    mathutils = None

HOST = os.environ.get("BLENDER_MCP_HOST", "127.0.0.1")
PORT = int(os.environ.get("BLENDER_MCP_PORT", "9876"))
EXPORT_DIR = os.environ.get("BLENDER_EXPORT_DIR", "/tmp/exports")

TASK_QUEUE: "queue.Queue[Tuple[Dict[str, Any], queue.Queue[Dict[str, Any]]]]" = queue.Queue()
EXEC_NAMESPACE: Dict[str, Any] = {}


def _ensure_export_dir() -> str:
    os.makedirs(EXPORT_DIR, exist_ok=True)
    return EXPORT_DIR


def _vec_to_list(v: Any) -> List[float]:
    return [round(float(v[0]), 4), round(float(v[1]), 4), round(float(v[2]), 4)]


def _compute_world_aabb(obj: Any) -> Optional[Dict[str, List[float]]]:
    if not hasattr(obj, "bound_box") or obj.bound_box is None:
        return None
    corners = [obj.matrix_world @ mathutils.Vector(corner) for corner in obj.bound_box]
    xs = [c.x for c in corners]
    ys = [c.y for c in corners]
    zs = [c.z for c in corners]
    bmin = [round(min(xs), 4), round(min(ys), 4), round(min(zs), 4)]
    bmax = [round(max(xs), 4), round(max(ys), 4), round(max(zs), 4)]
    center = [round((bmin[i] + bmax[i]) * 0.5, 4) for i in range(3)]
    dims = [round(bmax[i] - bmin[i], 4) for i in range(3)]
    return {
        "bbox_min": bmin,
        "bbox_max": bmax,
        "center": center,
        "dimensions": dims,
    }


def _tag_redraw_all() -> None:
    if bpy is None or not getattr(bpy.context, "window_manager", None):
        return
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            area.tag_redraw()


def _set_viewport_shading(shading_type: str = "MATERIAL") -> None:
    if bpy is None or not getattr(bpy.context, "window_manager", None):
        return
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            if area.type == "VIEW_3D":
                for space in area.spaces:
                    if space.type == "VIEW_3D":
                        try:
                            space.shading.type = shading_type
                            if shading_type == "SOLID":
                                space.shading.color_type = "MATERIAL"
                                space.shading.show_cavity = True
                        except Exception:
                            pass


def _cmd_ping(_params: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "ok": True,
        "blender_version": bpy.app.version_string if bpy else "mock",
        "objects_count": len(bpy.data.objects) if bpy else 0,
    }


def _cmd_get_scene_info(_params: Dict[str, Any]) -> Dict[str, Any]:
    bpy.context.view_layer.update()
    scene = bpy.context.scene
    objects_info = []
    geometry_types = {"MESH", "CURVE", "SURFACE", "META", "FONT"}

    scene_min = [float("inf"), float("inf"), float("inf")]
    scene_max = [float("-inf"), float("-inf"), float("-inf")]
    has_geom = False

    for obj in scene.objects:
        aabb = _compute_world_aabb(obj)
        if obj.type in geometry_types and aabb and obj.visible_get():
            has_geom = True
            for i in range(3):
                scene_min[i] = min(scene_min[i], aabb["bbox_min"][i])
                scene_max[i] = max(scene_max[i], aabb["bbox_max"][i])

        item: Dict[str, Any] = {
            "name": obj.name,
            "type": obj.type,
            "visible": obj.visible_get(),
            "location": _vec_to_list(obj.location),
            "rotation_euler": _vec_to_list(obj.rotation_euler),
            "scale": _vec_to_list(obj.scale),
            "parent": obj.parent.name if obj.parent else None,
        }
        if aabb:
            item.update(aabb)
        if obj.type == "MESH" and obj.data:
            item["vertices"] = len(obj.data.vertices)
            item["polygons"] = len(obj.data.polygons)
            item["materials"] = [m.name for m in obj.data.materials if m]
        objects_info.append(item)

    return {
        "scene_name": scene.name,
        "render_engine": scene.render.engine,
        "active_camera": scene.camera.name if scene.camera else None,
        "objects_count": len(objects_info),
        "geometry_bounds": {
            "bbox_min": [round(x, 4) for x in scene_min],
            "bbox_max": [round(x, 4) for x in scene_max],
        }
        if has_geom
        else None,
        "materials": [m.name for m in bpy.data.materials],
        "objects": objects_info,
    }


def _cmd_get_object_info(params: Dict[str, Any]) -> Dict[str, Any]:
    name = params.get("name", "")
    obj = bpy.data.objects.get(name)
    if obj is None:
        raise ValueError(f"Object '{name}' not found in scene.")

    bpy.context.view_layer.update()
    aabb = _compute_world_aabb(obj)
    info: Dict[str, Any] = {
        "name": obj.name,
        "type": obj.type,
        "visible": obj.visible_get(),
        "location": _vec_to_list(obj.location),
        "rotation_euler": _vec_to_list(obj.rotation_euler),
        "scale": _vec_to_list(obj.scale),
        "parent": obj.parent.name if obj.parent else None,
        "children": [c.name for c in obj.children],
        "modifiers": [{"name": m.name, "type": m.type} for m in obj.modifiers],
    }
    if aabb:
        info.update(aabb)

    if obj.type == "MESH" and obj.data:
        info["vertices"] = len(obj.data.vertices)
        info["edges"] = len(obj.data.edges)
        info["polygons"] = len(obj.data.polygons)
        mats = []
        for mat in obj.data.materials:
            if not mat:
                continue
            mat_summary: Dict[str, Any] = {"name": mat.name, "use_nodes": mat.use_nodes}
            if mat.use_nodes and mat.node_tree:
                bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                if bsdf:
                    if "Base Color" in bsdf.inputs:
                        c = bsdf.inputs["Base Color"].default_value
                        mat_summary["base_color"] = [round(float(c[i]), 3) for i in range(4)]
                    if "Metallic" in bsdf.inputs:
                        mat_summary["metallic"] = round(float(bsdf.inputs["Metallic"].default_value), 3)
                    if "Roughness" in bsdf.inputs:
                        mat_summary["roughness"] = round(float(bsdf.inputs["Roughness"].default_value), 3)
            mats.append(mat_summary)
        info["materials"] = mats

    return info


def _cmd_execute_code(params: Dict[str, Any]) -> Dict[str, Any]:
    code = params.get("code", "")
    if not code.strip():
        return {"stdout": "", "stderr": "", "objects_count": len(bpy.data.objects)}

    if not EXEC_NAMESPACE:
        EXEC_NAMESPACE.update(
            {
                "__builtins__": __builtins__,
                "bpy": bpy,
                "bmesh": bmesh,
                "mathutils": mathutils,
                "Vector": mathutils.Vector,
                "Euler": mathutils.Euler,
                "Matrix": mathutils.Matrix,
                "math": math,
            }
        )

    stdout_buf = io.StringIO()
    stderr_buf = io.StringIO()

    try:
        with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
            exec(compile(code, "<blender_mcp_exec>", "exec"), EXEC_NAMESPACE)
        bpy.context.view_layer.update()
        _set_viewport_shading("SOLID")
        _tag_redraw_all()
        return {
            "stdout": stdout_buf.getvalue(),
            "stderr": stderr_buf.getvalue(),
            "objects_count": len(bpy.data.objects),
        }
    except Exception as exc:
        tb = traceback.format_exc()
        bpy.context.view_layer.update()
        _tag_redraw_all()
        raise RuntimeError(f"{exc}\n{tb}\nStdout before error:\n{stdout_buf.getvalue()}") from exc


def _ensure_preview_camera_and_lights(view_angle: str = "iso", auto_frame: bool = True) -> Any:
    scene = bpy.context.scene
    bpy.context.view_layer.update()

    geom_objs = [
        o for o in scene.objects
        if o.type in {"MESH", "CURVE", "SURFACE", "META", "FONT"} and o.visible_get()
    ]

    bmin = [float("inf"), float("inf"), float("inf")]
    bmax = [float("-inf"), float("-inf"), float("-inf")]
    for obj in geom_objs:
        aabb = _compute_world_aabb(obj)
        if aabb:
            for i in range(3):
                bmin[i] = min(bmin[i], aabb["bbox_min"][i])
                bmax[i] = max(bmax[i], aabb["bbox_max"][i])

    if not geom_objs or math.isinf(bmin[0]):
        center = mathutils.Vector((0.0, 0.0, 0.0))
        radius = 3.0
    else:
        center = mathutils.Vector(((bmin[0] + bmax[0]) * 0.5, (bmin[1] + bmax[1]) * 0.5, (bmin[2] + bmax[2]) * 0.5))
        dx = bmax[0] - bmin[0]
        dy = bmax[1] - bmin[1]
        dz = bmax[2] - bmin[2]
        radius = max(math.sqrt(dx * dx + dy * dy + dz * dz) * 0.5, 0.75)

    # Ensure there is at least one light if rendering with EEVEE/Cycles
    lights = [o for o in scene.objects if o.type == "LIGHT"]
    if not lights:
        key_data = bpy.data.lights.new(name="_PreviewSun", type="SUN")
        key_data.energy = 3.5
        key_obj = bpy.data.objects.new(name="_PreviewSun", object_data=key_data)
        scene.collection.objects.link(key_obj)
        key_obj.rotation_euler = mathutils.Euler((math.radians(48), math.radians(15), math.radians(35)), "XYZ")

    cam_obj = scene.camera
    created_temp_cam = False
    if cam_obj is None or auto_frame:
        if cam_obj is None:
            cam_data = bpy.data.cameras.new(name="BuilderCamera")
            cam_data.lens = 45.0
            cam_obj = bpy.data.objects.new(name="BuilderCamera", object_data=cam_data)
            scene.collection.objects.link(cam_obj)
            scene.camera = cam_obj
            created_temp_cam = True

        dist = radius * 2.65
        angle_dirs = {
            "iso": mathutils.Vector((1.0, -1.15, 0.78)),
            "front": mathutils.Vector((0.0, -1.0, 0.22)),
            "back": mathutils.Vector((0.0, 1.0, 0.22)),
            "right": mathutils.Vector((1.0, 0.0, 0.22)),
            "left": mathutils.Vector((-1.0, 0.0, 0.22)),
            "top": mathutils.Vector((0.0, -0.05, 1.0)),
        }
        direction = angle_dirs.get(view_angle, angle_dirs["iso"]).normalized()
        cam_obj.location = center + direction * dist
        look_vec = center - cam_obj.location
        cam_obj.rotation_euler = look_vec.to_track_quat("-Z", "Y").to_euler()
        if hasattr(cam_obj.data, "clip_end"):
            cam_obj.data.clip_end = max(1000.0, dist * 10.0)

    bpy.context.view_layer.update()
    return cam_obj, created_temp_cam


def _cmd_get_viewport_screenshot(params: Dict[str, Any]) -> Dict[str, Any]:
    export_dir = _ensure_export_dir()
    width = int(params.get("width", 800))
    height = int(params.get("height", 600))
    view_angle = str(params.get("view_angle", "iso"))
    auto_frame = bool(params.get("auto_frame", True))
    render_mode = str(params.get("render_mode", "workbench")).lower()
    filepath = os.path.join(export_dir, "viewport.png")

    if bpy.context.active_object and bpy.context.active_object.mode != "OBJECT":
        try:
            bpy.ops.object.mode_set(mode="OBJECT")
        except Exception:
            pass

    _ensure_preview_camera_and_lights(view_angle=view_angle, auto_frame=auto_frame)

    scene = bpy.context.scene
    prev_engine = scene.render.engine
    prev_x = scene.render.resolution_x
    prev_y = scene.render.resolution_y
    prev_pct = scene.render.resolution_percentage
    prev_path = scene.render.filepath
    prev_fmt = scene.render.image_settings.file_format
    used_engine = prev_engine

    try:
        render_w = min(width, 640) if render_mode in {"eevee", "cycles"} else width
        render_h = min(height, 480) if render_mode in {"eevee", "cycles"} else height
        scene.render.resolution_x = render_w
        scene.render.resolution_y = render_h
        scene.render.resolution_percentage = 100
        scene.render.filepath = filepath
        scene.render.image_settings.file_format = "PNG"

        available_engines = {
            item.identifier
            for item in scene.render.bl_rna.properties["engine"].enum_items
        }

        if scene.world is None:
            scene.world = bpy.data.worlds.new("StudioWorld")
            scene.world.color = (0.08, 0.10, 0.14)

        def _render_with_cycles(samples: int = 8) -> None:
            nonlocal used_engine
            scene.render.engine = "CYCLES"
            used_engine = "CYCLES"
            if hasattr(scene, "cycles"):
                scene.cycles.device = "CPU"
                scene.cycles.samples = samples
                if hasattr(scene.cycles, "max_bounces"):
                    scene.cycles.max_bounces = 4
                if hasattr(scene.cycles, "diffuse_bounces"):
                    scene.cycles.diffuse_bounces = 2
                if hasattr(scene.cycles, "glossy_bounces"):
                    scene.cycles.glossy_bounces = 2
                if hasattr(scene.cycles, "use_adaptive_sampling"):
                    scene.cycles.use_adaptive_sampling = True
                if hasattr(scene.cycles, "use_denoising"):
                    scene.cycles.use_denoising = False
            bpy.ops.render.render(write_still=True)

        if render_mode == "cycles" and "CYCLES" in available_engines:
            _render_with_cycles(samples=10)
        elif render_mode == "eevee":
            eevee_id = (
                "BLENDER_EEVEE_NEXT"
                if "BLENDER_EEVEE_NEXT" in available_engines
                else "BLENDER_EEVEE"
                if "BLENDER_EEVEE" in available_engines
                else None
            )
            if eevee_id:
                scene.render.engine = eevee_id
                used_engine = eevee_id
                if hasattr(scene, "eevee"):
                    if hasattr(scene.eevee, "taa_render_samples"):
                        scene.eevee.taa_render_samples = 8
                    if hasattr(scene.eevee, "use_bloom"):
                        scene.eevee.use_bloom = True
                    if hasattr(scene.eevee, "use_gtao"):
                        scene.eevee.use_gtao = True
                try:
                    bpy.ops.render.render(write_still=True)
                except Exception:
                    # Software OpenGL fallback to fast CPU Cycles so lit shadows always render
                    if "CYCLES" in available_engines:
                        _render_with_cycles(samples=8)
                    else:
                        raise
            elif "CYCLES" in available_engines:
                _render_with_cycles(samples=8)
            else:
                bpy.ops.render.render(write_still=True)
        else:
            # Fast geometry & silhouette check using Workbench studio shading
            if "BLENDER_WORKBENCH" in available_engines:
                scene.render.engine = "BLENDER_WORKBENCH"
                used_engine = "BLENDER_WORKBENCH"
                if hasattr(scene, "display") and hasattr(scene.display, "shading"):
                    try:
                        scene.display.shading.light = "STUDIO"
                        scene.display.shading.color_type = "MATERIAL"
                        scene.display.shading.show_cavity = True
                        scene.display.shading.show_object_outline = True
                    except Exception:
                        pass
            elif "BLENDER_EEVEE" in available_engines:
                scene.render.engine = "BLENDER_EEVEE"
                used_engine = "BLENDER_EEVEE"
            bpy.ops.render.render(write_still=True)

        _tag_redraw_all()
    finally:
        scene.render.engine = prev_engine
        scene.render.resolution_x = prev_x
        scene.render.resolution_y = prev_y
        scene.render.resolution_percentage = prev_pct
        scene.render.filepath = prev_path
        scene.render.image_settings.file_format = prev_fmt

    if not os.path.exists(filepath):
        raise RuntimeError("Blender render finished but viewport.png was not written.")

    with open(filepath, "rb") as f:
        b64 = base64.b64encode(f.read()).decode("ascii")

    return {
        "filepath": filepath,
        "width": width,
        "height": height,
        "view_angle": view_angle,
        "render_mode": render_mode,
        "engine": used_engine,
        "image_base64": b64,
    }


def _cmd_export_files(params: Dict[str, Any]) -> Dict[str, Any]:
    export_dir = _ensure_export_dir()
    output_dir = str(params.get("output_dir") or "").strip()
    basename = str(params.get("basename") or "model").strip() or "model"
    # Sanitize basename
    basename = "".join(ch if (ch.isalnum() or ch in {"_", "-"}) else "_" for ch in basename)

    glb_path = os.path.join(export_dir, "model.glb")
    blend_path = os.path.join(export_dir, "model.blend")
    include_lights_cameras = bool(params.get("include_lights_cameras", False))

    if bpy.context.active_object and bpy.context.active_object.mode != "OBJECT":
        try:
            bpy.ops.object.mode_set(mode="OBJECT")
        except Exception:
            pass

    bpy.context.view_layer.update()

    # 1. Save full editable native .blend scene (including cameras, lights, modifiers)
    try:
        bpy.ops.file.pack_all()
    except Exception:
        pass
    bpy.ops.wm.save_as_mainfile(filepath=blend_path, copy=True)

    # 2. Select model geometry for clean, tightly-framed glTF 2.0 (.glb) export
    exportable_types = {"MESH", "CURVE", "SURFACE", "META", "FONT", "ARMATURE", "EMPTY"}
    if include_lights_cameras:
        exportable_types = exportable_types | {"LIGHT", "CAMERA"}

    bpy.ops.object.select_all(action="DESELECT")
    selected_names: List[str] = []
    for obj in bpy.context.scene.objects:
        if obj.name.startswith("_Preview"):
            continue
        if obj.type in exportable_types and obj.visible_get():
            obj.select_set(True)
            selected_names.append(obj.name)

    gltf_props = {p.identifier for p in bpy.ops.export_scene.gltf.get_rna_type().properties}
    gltf_kwargs: Dict[str, Any] = {
        "filepath": glb_path,
        "export_format": "GLB",
    }
    if "use_selection" in gltf_props and selected_names:
        gltf_kwargs["use_selection"] = True
    if "export_apply" in gltf_props:
        gltf_kwargs["export_apply"] = True
    if "export_yup" in gltf_props:
        gltf_kwargs["export_yup"] = True
    if "export_materials" in gltf_props:
        gltf_kwargs["export_materials"] = "EXPORT"

    bpy.ops.export_scene.gltf(**gltf_kwargs)
    _tag_redraw_all()

    workspace_glb_path = None
    workspace_blend_path = None
    if output_dir:
        import shutil as _shutil

        os.makedirs(output_dir, exist_ok=True)
        workspace_glb_path = os.path.join(output_dir, f"{basename}.glb")
        workspace_blend_path = os.path.join(output_dir, f"{basename}.blend")
        if os.path.exists(glb_path):
            _shutil.copy2(glb_path, workspace_glb_path)
        if os.path.exists(blend_path):
            _shutil.copy2(blend_path, workspace_blend_path)

    glb_size = os.path.getsize(glb_path) if os.path.exists(glb_path) else 0
    blend_size = os.path.getsize(blend_path) if os.path.exists(blend_path) else 0

    return {
        "glb_path": workspace_glb_path or glb_path,
        "glb_size_bytes": glb_size,
        "blend_path": workspace_blend_path or blend_path,
        "blend_size_bytes": blend_size,
        "exported_objects": selected_names,
    }


def _cmd_render_animation(params: Dict[str, Any]) -> Dict[str, Any]:
    """
    Render either a 360-degree turntable or the active scene timeline to an
    H.264 MP4 (or PNG frame sequence if transparent_bg=True) for video compositing.
    """
    import shutil as _shutil
    import subprocess as _subprocess
    import tempfile as _tempfile

    mode = str(params.get("mode", "turntable")).lower()
    output_path = str(params.get("output_path", "/workspace/work/blender_render.mp4"))
    width = int(params.get("width", 960))
    height = int(params.get("height", 540))
    fps = max(8, min(int(params.get("fps", 24)), 60))
    duration_sec = max(1.0, min(float(params.get("duration_sec", 4.0)), 15.0))
    render_mode = str(params.get("render_mode", "eevee")).lower()
    transparent_bg = bool(params.get("transparent_bg", False))

    os.makedirs(os.path.dirname(output_path) or "/workspace/work", exist_ok=True)

    scene = bpy.context.scene
    prev_engine = scene.render.engine
    prev_x = scene.render.resolution_x
    prev_y = scene.render.resolution_y
    prev_pct = scene.render.resolution_percentage
    prev_fps = scene.render.fps
    prev_path = scene.render.filepath
    prev_fmt = scene.render.image_settings.file_format
    prev_color = scene.render.image_settings.color_mode
    prev_transparent = scene.render.film_transparent
    prev_frame = scene.frame_current
    prev_start = scene.frame_start
    prev_end = scene.frame_end

    cam_obj, _ = _ensure_preview_camera_and_lights(view_angle="iso", auto_frame=(mode == "turntable"))
    prev_cam_loc = cam_obj.location.copy()
    prev_cam_rot = cam_obj.rotation_euler.copy()

    available_engines = {
        item.identifier for item in scene.render.bl_rna.properties["engine"].enum_items
    }

    frame_count = max(8, int(round(fps * duration_sec)))
    if mode == "timeline":
        f_start = int(params.get("frame_start", scene.frame_start))
        f_end = int(params.get("frame_end", scene.frame_end))
        if f_end < f_start:
            f_end = f_start + frame_count - 1
    else:
        f_start = 1
        f_end = frame_count

    # Compute scene geometry center & radius for turntable orbit
    geom_objs = [
        o for o in scene.objects
        if o.type in {"MESH", "CURVE", "SURFACE", "META", "FONT"} and o.visible_get()
    ]
    bmin = [float("inf")] * 3
    bmax = [float("-inf")] * 3
    for obj in geom_objs:
        aabb = _compute_world_aabb(obj)
        if aabb:
            for i in range(3):
                bmin[i] = min(bmin[i], aabb["bbox_min"][i])
                bmax[i] = max(bmax[i], aabb["bbox_max"][i])
    if geom_objs and not math.isinf(bmin[0]):
        center = mathutils.Vector(((bmin[0] + bmax[0]) * 0.5, (bmin[1] + bmax[1]) * 0.5, (bmin[2] + bmax[2]) * 0.5))
        dx, dy, dz = bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]
        radius = max(math.sqrt(dx * dx + dy * dy + dz * dz) * 0.5, 0.75)
    else:
        center = mathutils.Vector((0.0, 0.0, 0.0))
        radius = 3.0

    with _tempfile.TemporaryDirectory(prefix="blender_anim_") as frames_dir:
        try:
            scene.render.resolution_x = width
            scene.render.resolution_y = height
            scene.render.resolution_percentage = 100
            scene.render.fps = fps
            scene.render.image_settings.file_format = "PNG"
            scene.render.image_settings.color_mode = "RGBA" if transparent_bg else "RGB"
            scene.render.film_transparent = transparent_bg

            if render_mode == "workbench" and "BLENDER_WORKBENCH" in available_engines:
                scene.render.engine = "BLENDER_WORKBENCH"
            elif render_mode == "cycles" and "CYCLES" in available_engines:
                scene.render.engine = "CYCLES"
                if hasattr(scene, "cycles"):
                    scene.cycles.device = "CPU"
                    scene.cycles.samples = 6
            else:
                eevee_id = (
                    "BLENDER_EEVEE_NEXT"
                    if "BLENDER_EEVEE_NEXT" in available_engines
                    else "BLENDER_EEVEE"
                    if "BLENDER_EEVEE" in available_engines
                    else "BLENDER_WORKBENCH"
                )
                scene.render.engine = eevee_id
                if hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
                    scene.eevee.taa_render_samples = 6

            total_frames = f_end - f_start + 1
            dist = radius * 2.65
            elev = radius * 0.95

            for idx, frame_num in enumerate(range(f_start, f_end + 1)):
                scene.frame_set(frame_num)
                if mode == "turntable":
                    angle = (2.0 * math.pi * idx) / max(total_frames, 1)
                    cam_obj.location = mathutils.Vector(
                        (
                            center.x + math.cos(angle) * dist,
                            center.y + math.sin(angle) * dist,
                            center.z + elev,
                        )
                    )
                    look_vec = center - cam_obj.location
                    cam_obj.rotation_euler = look_vec.to_track_quat("-Z", "Y").to_euler()
                scene.render.filepath = os.path.join(frames_dir, f"frame_{idx + 1:04d}.png")
                bpy.ops.render.render(write_still=True)

            if not _shutil.which("ffmpeg"):
                raise RuntimeError("ffmpeg is required to encode animation frames into video.")

            frame_pattern = os.path.join(frames_dir, "frame_%04d.png")
            if transparent_bg and output_path.lower().endswith(".webm"):
                ff_cmd = [
                    "ffmpeg", "-y", "-framerate", str(fps), "-i", frame_pattern,
                    "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "2M",
                    output_path,
                ]
            else:
                ff_cmd = [
                    "ffmpeg", "-y", "-framerate", str(fps), "-i", frame_pattern,
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
                    output_path,
                ]
            proc = _subprocess.run(ff_cmd, capture_output=True, text=True, timeout=120)
            if proc.returncode != 0:
                raise RuntimeError(f"ffmpeg animation encoding failed: {proc.stderr[-500:]}")
        finally:
            scene.render.engine = prev_engine
            scene.render.resolution_x = prev_x
            scene.render.resolution_y = prev_y
            scene.render.resolution_percentage = prev_pct
            scene.render.fps = prev_fps
            scene.render.filepath = prev_path
            scene.render.image_settings.file_format = prev_fmt
            scene.render.image_settings.color_mode = prev_color
            scene.render.film_transparent = prev_transparent
            scene.frame_start = prev_start
            scene.frame_end = prev_end
            scene.frame_set(prev_frame)
            cam_obj.location = prev_cam_loc
            cam_obj.rotation_euler = prev_cam_rot
            _tag_redraw_all()

    size_bytes = os.path.getsize(output_path) if os.path.exists(output_path) else 0
    return {
        "output_path": output_path,
        "size_bytes": size_bytes,
        "width": width,
        "height": height,
        "fps": fps,
        "frames": f_end - f_start + 1,
        "mode": mode,
        "transparent_bg": transparent_bg,
    }


COMMANDS = {
    "ping": _cmd_ping,
    "get_scene_info": _cmd_get_scene_info,
    "get_object_info": _cmd_get_object_info,
    "execute_code": _cmd_execute_code,
    "get_viewport_screenshot": _cmd_get_viewport_screenshot,
    "export_files": _cmd_export_files,
    "render_animation": _cmd_render_animation,
}


def dispatch_request(req: Dict[str, Any]) -> Dict[str, Any]:
    cmd_name = req.get("command", "")
    params = req.get("params") or {}
    handler = COMMANDS.get(cmd_name)
    if handler is None:
        return {"status": "error", "error": f"Unknown MCP command: {cmd_name}"}
    try:
        result = handler(params)
        return {"status": "ok", "result": result}
    except Exception as exc:
        return {"status": "error", "error": str(exc)}


def _process_queue() -> float:
    while not TASK_QUEUE.empty():
        try:
            req, resp_q = TASK_QUEUE.get_nowait()
        except queue.Empty:
            break
        resp = dispatch_request(req)
        resp_q.put(resp)
    return 0.05


def _handle_client(conn: socket.socket) -> None:
    with conn:
        buf = b""
        while True:
            chunk = conn.recv(65536)
            if not chunk:
                break
            buf += chunk
            if b"\n" in buf:
                break
        if not buf.strip():
            return
        line = buf.split(b"\n", 1)[0]
        try:
            req = json.loads(line.decode("utf-8"))
        except Exception as exc:
            err = json.dumps({"status": "error", "error": f"Invalid JSON: {exc}"}) + "\n"
            conn.sendall(err.encode("utf-8"))
            return

        resp_q: "queue.Queue[Dict[str, Any]]" = queue.Queue(maxsize=1)
        TASK_QUEUE.put((req, resp_q))
        try:
            resp = resp_q.get(timeout=240.0)
        except queue.Empty:
            resp = {"status": "error", "error": "Timed out waiting for Blender main thread."}

        payload = json.dumps(resp) + "\n"
        conn.sendall(payload.encode("utf-8"))


def start_socket_server(host: str = HOST, port: int = PORT) -> socket.socket:
    _ensure_export_dir()
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind((host, port))
    srv.listen(16)

    def _accept_loop() -> None:
        while True:
            try:
                conn, _ = srv.accept()
                threading.Thread(target=_handle_client, args=(conn,), daemon=True).start()
            except OSError:
                break

    threading.Thread(target=_accept_loop, daemon=True).start()
    print(f"[blender-mcp] Listening on {host}:{port}", flush=True)
    return srv


def _init_inside_blender() -> None:
    if bpy is None:
        return
    # Dismiss splash screen preferences and switch initial viewport shading to Material/Solid color
    try:
        bpy.context.preferences.view.show_splash = False
    except Exception:
        pass
    start_socket_server(HOST, PORT)
    bpy.app.timers.register(_process_queue, first_interval=0.05, persistent=True)


if __name__ == "__main__" and bpy is not None:
    _init_inside_blender()
