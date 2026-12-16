#!/usr/bin/env python3
"""
Zero-external-dependency procedural 2D PBR texture & 360-degree Studio Softbox
HDRI generator for Blender inside the VM (uses only stdlib + numpy, both
bundled with Blender 4.x).

Generates real packed PNG maps (Base Color, Roughness, tangent-space Normal)
and Radiance .hdr environment maps so materials look photorealistic in EEVEE,
Cycles, .blend, AND glTF 2.0 (.glb) / Three.js exports.
"""

from __future__ import annotations

import math
import os
import struct
import zlib
from typing import Any, Dict, Optional, Tuple

import numpy as np

TEXTURE_DIR = os.environ.get("BLENDER_TEXTURE_DIR", "/tmp/blender-textures")


def _ensure_tex_dir() -> str:
    os.makedirs(TEXTURE_DIR, exist_ok=True)
    return TEXTURE_DIR


def _write_png(filepath: str, img_u8: np.ndarray) -> str:
    """Write an (H, W, 3) or (H, W) uint8 numpy array to a valid PNG file."""
    if img_u8.ndim == 2:
        h, w = img_u8.shape
        color_type = 0  # grayscale
        raw_rows = b"".join(b"\x00" + img_u8[y].tobytes() for y in range(h))
    elif img_u8.ndim == 3 and img_u8.shape[2] == 3:
        h, w, _ = img_u8.shape
        color_type = 2  # RGB
        raw_rows = b"".join(b"\x00" + img_u8[y].tobytes() for y in range(h))
    else:
        raise ValueError(f"Unsupported PNG array shape: {img_u8.shape}")

    def _chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", w, h, 8, color_type, 0, 0, 0)
    idat = zlib.compress(raw_rows, level=6)
    png_bytes = (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", idat)
        + _chunk(b"IEND", b"")
    )
    with open(filepath, "wb") as fh:
        fh.write(png_bytes)
    return filepath


def _write_radiance_hdr(filepath: str, rgb_float: np.ndarray) -> str:
    """Write an (H, W, 3) float32 linear HDR array to Radiance .hdr (RGBE) format."""
    h, w, _ = rgb_float.shape
    rgb = np.maximum(rgb_float.astype(np.float32), 0.0)
    max_val = np.max(rgb, axis=2)

    rgbe = np.zeros((h, w, 4), dtype=np.uint8)
    mask = max_val > 1e-32
    mantissa, exp = np.frexp(max_val[mask])
    scale = (mantissa * 256.0) / max_val[mask]

    rgbe[mask, 0] = np.clip(rgb[mask, 0] * scale, 0, 255).astype(np.uint8)
    rgbe[mask, 1] = np.clip(rgb[mask, 1] * scale, 0, 255).astype(np.uint8)
    rgbe[mask, 2] = np.clip(rgb[mask, 2] * scale, 0, 255).astype(np.uint8)
    rgbe[mask, 3] = np.clip(exp + 128, 0, 255).astype(np.uint8)

    header = (
        f"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y {h} +X {w}\n".encode("ascii")
    )
    with open(filepath, "wb") as fh:
        fh.write(header)
        fh.write(rgbe.tobytes())
    return filepath


def _tileable_value_noise(
    size: int, freq: int, seed: int
) -> np.ndarray:
    """Fast seamless tileable 2D value noise in [0, 1]."""
    rng = np.random.default_rng(seed)
    grid = rng.random((freq, freq), dtype=np.float32)

    coords = np.linspace(0.0, float(freq), size, endpoint=False, dtype=np.float32)
    gx, gy = np.meshgrid(coords, coords)
    x0 = np.floor(gx).astype(np.int32) % freq
    y0 = np.floor(gy).astype(np.int32) % freq
    x1 = (x0 + 1) % freq
    y1 = (y0 + 1) % freq

    fx = gx - np.floor(gx)
    fy = gy - np.floor(gy)
    # Quintic smoothstep
    sx = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0)
    sy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0)

    n00 = grid[y0, x0]
    n10 = grid[y0, x1]
    n01 = grid[y1, x0]
    n11 = grid[y1, x1]

    nx0 = n00 * (1.0 - sx) + n10 * sx
    nx1 = n01 * (1.0 - sx) + n11 * sx
    return nx0 * (1.0 - sy) + nx1 * sy


def _fbm(
    size: int,
    base_freq: int = 8,
    octaves: int = 4,
    seed: int = 42,
) -> np.ndarray:
    acc = np.zeros((size, size), dtype=np.float32)
    amp = 1.0
    total = 0.0
    freq = base_freq
    for i in range(octaves):
        acc += amp * _tileable_value_noise(size, min(freq, size), seed + i * 31)
        total += amp
        amp *= 0.5
        freq *= 2
    return acc / max(total, 1e-6)


def _height_to_normal(height: np.ndarray, strength: float = 2.0) -> np.ndarray:
    """Convert a seamless (H, W) heightmap in [0, 1] to uint8 tangent-space normal RGB."""
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * 0.5 * strength
    dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * 0.5 * strength
    nz = np.ones_like(height, dtype=np.float32)
    nx = -dx
    ny = -dy
    length = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-6
    nx /= length
    ny /= length
    nz /= length
    normal = np.stack(
        [(nx * 0.5 + 0.5), (ny * 0.5 + 0.5), (nz * 0.5 + 0.5)], axis=2
    )
    return np.clip(normal * 255.0, 0, 255).astype(np.uint8)


def generate_pbr_maps(
    preset: str,
    base_color: Tuple[float, float, float] = (0.5, 0.5, 0.5),
    roughness: float = 0.45,
    size: int = 512,
    seed: int = 101,
    tag: Optional[str] = None,
) -> Dict[str, str]:
    """
    Generate seamless 2D PBR maps (albedo, roughness, normal) as PNG files in
    TEXTURE_DIR. Supported presets:
      - 'leather': pebbled organic leather grain + dark crease micro-AO
      - 'brushed_metal': fine linear brushed steel / titanium grain
      - 'radial_brass': circular / radial machined brass brushing
      - 'slate_stone': textured dark mineral slate with matte variation
      - 'wood': organic wood grain with annual ring bands
      - 'fabric': fine woven cloth micro-pattern
    """
    _ensure_tex_dir()
    base = np.array(base_color[:3], dtype=np.float32).reshape(1, 1, 3)

    if preset == "leather":
        # Pebbled organic cellular grain + macro crease variation
        fine = _fbm(size, base_freq=24, octaves=3, seed=seed)
        mid = _fbm(size, base_freq=12, octaves=3, seed=seed + 7)
        macro = _fbm(size, base_freq=4, octaves=2, seed=seed + 19)
        # Ridged pebble creases
        pebble = 1.0 - np.abs(fine * 2.0 - 1.0)
        pebble = np.power(np.clip(pebble, 0.0, 1.0), 0.65)
        height = np.clip(pebble * 0.65 + mid * 0.25 + macro * 0.10, 0.0, 1.0)
        # Darker tone in pebble valleys, warm sheen on raised grain tops
        shade = (0.68 + 0.42 * height)[:, :, None]
        albedo = np.clip(base * shade, 0.0, 1.0)
        rough_map = np.clip(roughness + (0.5 - height) * 0.26, 0.18, 0.92)
        normal_u8 = _height_to_normal(height, strength=4.2)

    elif preset == "brushed_metal":
        # Fine anisotropic horizontal brushed streaks
        rng = np.random.default_rng(seed)
        row_streaks = rng.normal(0.5, 0.16, size=(size, 1)).astype(np.float32)
        # Mild along-streak variation so streaks feel machined
        along = _fbm(size, base_freq=4, octaves=2, seed=seed + 5)
        micro = _tileable_value_noise(size, min(64, size), seed + 13)
        height = np.clip(row_streaks * 0.72 + along * 0.18 + micro * 0.10, 0.0, 1.0)
        albedo = np.clip(base * (0.90 + 0.16 * height)[:, :, None], 0.0, 1.0)
        rough_map = np.clip(roughness + (height - 0.5) * 0.16, 0.08, 0.65)
        normal_u8 = _height_to_normal(height, strength=1.4)

    elif preset == "radial_brass":
        # Circular lathe / sunburst brushing centered on UV (0.5, 0.5)
        u = np.linspace(-1.0, 1.0, size, dtype=np.float32)
        gx, gy = np.meshgrid(u, u)
        rad = np.sqrt(gx * gx + gy * gy)
        ang = np.arctan2(gy, gx)
        rings = 0.5 + 0.5 * np.sin(rad * 160.0 + _fbm(size, 6, 2, seed) * 2.5)
        sunburst = 0.5 + 0.5 * np.sin(ang * 48.0)
        micro = _fbm(size, base_freq=16, octaves=2, seed=seed + 11)
        height = np.clip(rings * 0.55 + sunburst * 0.25 + micro * 0.20, 0.0, 1.0)
        albedo = np.clip(base * (0.86 + 0.22 * height)[:, :, None], 0.0, 1.0)
        rough_map = np.clip(roughness + (0.5 - height) * 0.18, 0.10, 0.60)
        normal_u8 = _height_to_normal(height, strength=1.8)

    elif preset == "slate_stone":
        macro = _fbm(size, base_freq=4, octaves=4, seed=seed)
        fine = _fbm(size, base_freq=20, octaves=3, seed=seed + 23)
        # Subtle mineral veins
        veins = np.power(1.0 - np.abs(_fbm(size, 6, 3, seed + 41) * 2.0 - 1.0), 6.0)
        height = np.clip(macro * 0.6 + fine * 0.4, 0.0, 1.0)
        albedo = np.clip(
            base * (0.72 + 0.48 * height)[:, :, None] + veins[:, :, None] * 0.10,
            0.0,
            1.0,
        )
        rough_map = np.clip(roughness + (0.5 - height) * 0.22, 0.35, 0.96)
        normal_u8 = _height_to_normal(height, strength=3.0)

    elif preset == "wood":
        u = np.linspace(0.0, 1.0, size, endpoint=False, dtype=np.float32)
        gx, gy = np.meshgrid(u, u)
        warp = _fbm(size, base_freq=4, octaves=3, seed=seed) * 0.35
        rings = 0.5 + 0.5 * np.sin((gx * 14.0 + warp * 8.0) * math.pi * 2.0)
        fibers = _tileable_value_noise(size, min(32, size), seed + 9)
        height = np.clip(rings * 0.7 + fibers * 0.3, 0.0, 1.0)
        albedo = np.clip(base * (0.65 + 0.50 * height)[:, :, None], 0.0, 1.0)
        rough_map = np.clip(roughness + (0.5 - height) * 0.20, 0.20, 0.85)
        normal_u8 = _height_to_normal(height, strength=2.2)

    else:  # 'fabric' or fallback
        u = np.linspace(0.0, 64.0 * math.pi, size, endpoint=False, dtype=np.float32)
        gx, gy = np.meshgrid(u, u)
        weave = 0.5 + 0.25 * np.sin(gx) * np.cos(gy) + 0.25 * np.cos(gx + gy)
        noise = _fbm(size, base_freq=16, octaves=2, seed=seed)
        height = np.clip(weave * 0.75 + noise * 0.25, 0.0, 1.0)
        albedo = np.clip(base * (0.82 + 0.28 * height)[:, :, None], 0.0, 1.0)
        rough_map = np.clip(roughness + (0.5 - height) * 0.18, 0.45, 0.98)
        normal_u8 = _height_to_normal(height, strength=2.5)

    # Encode albedo in sRGB uint8 for standard PNG image texture loading
    albedo_srgb = np.where(
        albedo <= 0.0031308,
        albedo * 12.92,
        1.055 * np.power(np.maximum(albedo, 1e-6), 1.0 / 2.4) - 0.055,
    )
    albedo_u8 = np.clip(albedo_srgb * 255.0, 0, 255).astype(np.uint8)
    rough_u8 = np.clip(rough_map * 255.0, 0, 255).astype(np.uint8)

    safe_tag = (tag or f"{preset}_{seed}").replace(" ", "_").replace("/", "_")
    albedo_path = os.path.join(TEXTURE_DIR, f"{safe_tag}_albedo.png")
    rough_path = os.path.join(TEXTURE_DIR, f"{safe_tag}_roughness.png")
    normal_path = os.path.join(TEXTURE_DIR, f"{safe_tag}_normal.png")

    _write_png(albedo_path, albedo_u8)
    _write_png(rough_path, rough_u8)
    _write_png(normal_path, normal_u8)

    return {
        "albedo": albedo_path,
        "roughness": rough_path,
        "normal": normal_path,
    }


def generate_studio_hdri(
    filepath: Optional[str] = None,
    width: int = 512,
    height: int = 256,
) -> str:
    """
    Generate a 360-degree equirectangular Studio Softbox HDRI (.hdr) with bright
    key/fill/overhead softboxes and dark negative-fill contrast flags so metals
    (steel, brass, chrome) and glass render with crisp photorealistic reflections.
    """
    _ensure_tex_dir()
    out_path = filepath or os.path.join(TEXTURE_DIR, "studio_softbox.hdr")

    # Spherical coordinates: theta in [-pi, pi] (azimuth), phi in [0, pi] (polar, 0=top)
    u = np.linspace(-math.pi, math.pi, width, endpoint=False, dtype=np.float32)
    v = np.linspace(0.0, math.pi, height, dtype=np.float32)
    theta, phi = np.meshgrid(u, v)

    # Subtle studio ambient gradient (darker floor, soft cool-neutral cyclorama)
    horizon = np.exp(-np.square((phi - math.pi * 0.5) / 0.45))
    sky = np.clip(np.cos(phi), 0.0, 1.0)
    env = np.zeros((height, width, 3), dtype=np.float32)
    env[:, :, 0] = 0.06 + 0.10 * horizon + 0.08 * sky
    env[:, :, 1] = 0.07 + 0.11 * horizon + 0.09 * sky
    env[:, :, 2] = 0.09 + 0.13 * horizon + 0.11 * sky

    def _add_softbox(
        center_theta: float,
        center_phi: float,
        half_w: float,
        half_h: float,
        color: Tuple[float, float, float],
        intensity: float,
    ) -> None:
        d_theta = np.abs(np.arctan2(np.sin(theta - center_theta), np.cos(theta - center_theta)))
        d_phi = np.abs(phi - center_phi)
        # Smooth feathered rectangular studio softbox
        wx = np.clip(1.0 - np.maximum(d_theta - half_w, 0.0) / 0.12, 0.0, 1.0)
        wy = np.clip(1.0 - np.maximum(d_phi - half_h, 0.0) / 0.10, 0.0, 1.0)
        mask = (wx * wx * (3.0 - 2.0 * wx)) * (wy * wy * (3.0 - 2.0 * wy))
        env[:, :, 0] += mask * color[0] * intensity
        env[:, :, 1] += mask * color[1] * intensity
        env[:, :, 2] += mask * color[2] * intensity

    # 1. Warm primary key softbox (front-left elevated)
    _add_softbox(-0.85, 0.85, 0.38, 0.22, (1.0, 0.96, 0.90), 8.5)
    # 2. Overhead strip softbox (crisp specular ribbon across bezels & chamfers)
    _add_softbox(0.0, 0.30, 0.95, 0.14, (0.98, 0.99, 1.0), 6.0)
    # 3. Cool rim/fill softbox (right-rear)
    _add_softbox(1.75, 1.05, 0.42, 0.24, (0.85, 0.92, 1.0), 4.5)
    # 4. Accent specular kicker (low side glint for brushed metal depth)
    _add_softbox(-2.35, 1.25, 0.22, 0.14, (1.0, 0.94, 0.86), 3.5)

    return _write_radiance_hdr(out_path, env)


def _set_non_color(img: Any) -> None:
    try:
        items = [e.identifier for e in img.colorspace_settings.bl_rna.properties["name"].enum_items]
        if "Non-Color" in items:
            img.colorspace_settings.name = "Non-Color"
        elif "Linear" in items:
            img.colorspace_settings.name = "Linear"
    except Exception:
        pass


def make_textured_pbr(
    name: str,
    preset: str = "brushed_metal",
    color: Tuple[float, float, float] = (0.65, 0.65, 0.67),
    metallic: float = 0.0,
    roughness: float = 0.45,
    normal_strength: float = 0.6,
    uv_scale: float = 2.0,
    size: int = 512,
    seed: int = 101,
) -> Any:
    """
    Create a glTF-compatible Blender Principled BSDF material backed by packed
    procedural 2D PNG maps (Base Color, Roughness, Normal).
    """
    import bpy

    maps = generate_pbr_maps(
        preset=preset,
        base_color=color,
        roughness=roughness,
        size=size,
        seed=seed,
        tag=f"{name}_{preset}",
    )

    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (500, 0)

    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (180, 0)
    bsdf.inputs["Metallic"].default_value = float(metallic)
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    tex_coord.location = (-800, 0)
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.location = (-600, 0)
    mapping.inputs["Scale"].default_value = (uv_scale, uv_scale, uv_scale)
    # Use UV if present, otherwise Generated works cleanly in Blender & bakes well
    nt.links.new(tex_coord.outputs["UV"], mapping.inputs["Vector"])

    # Albedo
    img_albedo = bpy.data.images.load(maps["albedo"], check_existing=True)
    img_albedo.pack()
    tex_albedo = nt.nodes.new("ShaderNodeTexImage")
    tex_albedo.image = img_albedo
    tex_albedo.location = (-300, 260)
    nt.links.new(mapping.outputs["Vector"], tex_albedo.inputs["Vector"])
    nt.links.new(tex_albedo.outputs["Color"], bsdf.inputs["Base Color"])

    # Roughness
    img_rough = bpy.data.images.load(maps["roughness"], check_existing=True)
    _set_non_color(img_rough)
    img_rough.pack()
    tex_rough = nt.nodes.new("ShaderNodeTexImage")
    tex_rough.image = img_rough
    tex_rough.location = (-300, 0)
    nt.links.new(mapping.outputs["Vector"], tex_rough.inputs["Vector"])
    nt.links.new(tex_rough.outputs["Color"], bsdf.inputs["Roughness"])

    # Normal Map
    img_norm = bpy.data.images.load(maps["normal"], check_existing=True)
    _set_non_color(img_norm)
    img_norm.pack()
    tex_norm = nt.nodes.new("ShaderNodeTexImage")
    tex_norm.image = img_norm
    tex_norm.location = (-300, -260)
    norm_node = nt.nodes.new("ShaderNodeNormalMap")
    norm_node.location = (-40, -260)
    norm_node.inputs["Strength"].default_value = float(normal_strength)
    nt.links.new(mapping.outputs["Vector"], tex_norm.inputs["Vector"])
    nt.links.new(tex_norm.outputs["Color"], norm_node.inputs["Color"])
    nt.links.new(norm_node.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def make_clear_glass(
    name: str = "Sapphire_Crystal",
    tint: Tuple[float, float, float] = (0.96, 0.98, 1.0),
    roughness: float = 0.02,
    ior: float = 1.52,
    alpha: float = 0.12,
) -> Any:
    """
    Create crisp, non-milky architectural/watch sapphire glass that shows subtle
    Fresnel rim glints without washing out internal details in EEVEE or glTF.
    """
    import bpy

    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (tint[0], tint[1], tint[2], 1.0)
    bsdf.inputs["Roughness"].default_value = float(roughness)
    bsdf.inputs["IOR"].default_value = float(ior)
    if "Transmission Weight" in bsdf.inputs:
        bsdf.inputs["Transmission Weight"].default_value = 0.92
    elif "Transmission" in bsdf.inputs:
        bsdf.inputs["Transmission"].default_value = 0.92
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.65
    if "Alpha" in bsdf.inputs:
        bsdf.inputs["Alpha"].default_value = float(alpha)

    if hasattr(mat, "blend_method"):
        try:
            mat.blend_method = "BLEND"
        except Exception:
            pass
    if hasattr(mat, "use_backface_culling"):
        mat.use_backface_culling = False

    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def apply_studio_hdri(
    scene: Any,
    strength: float = 1.15,
    rotation_z: float = 0.0,
) -> str:
    """
    Attach a generated 360-degree Studio Softbox HDRI to `scene.world` and
    configure AgX (or Filmic) color management for photorealistic reflections.
    """
    import bpy

    hdr_path = generate_studio_hdri()
    if scene.world is None:
        scene.world = bpy.data.worlds.new("StudioHDRIWorld")

    world = scene.world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = float(strength)

    env_tex = nt.nodes.new("ShaderNodeTexEnvironment")
    img = bpy.data.images.load(hdr_path, check_existing=True)
    img.pack()
    env_tex.image = img

    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Rotation"].default_value = (0.0, 0.0, float(rotation_z))

    nt.links.new(tex_coord.outputs["Generated"], mapping.inputs["Vector"])
    nt.links.new(mapping.outputs["Vector"], env_tex.inputs["Vector"])
    nt.links.new(env_tex.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    # Enable AgX (Blender 4.x) or Filmic tone mapping
    try:
        vs = scene.view_settings
        transforms = [e.identifier for e in vs.bl_rna.properties["view_transform"].enum_items]
        if "AgX" in transforms:
            vs.view_transform = "AgX"
            looks = [e.identifier for e in vs.bl_rna.properties["look"].enum_items]
            if "AgX - Medium High Contrast" in looks:
                vs.look = "AgX - Medium High Contrast"
        elif "Filmic" in transforms:
            vs.view_transform = "Filmic"
        vs.exposure = 0.0
    except Exception:
        pass

    return hdr_path


def ensure_uvs(obj: Any, scale: float = 1.0) -> None:
    """
    Pure-bmesh box/tri-planar UV projection that works in headless or GUI mode
    without Edit Mode context switches, ensuring packed 2D PBR maps export
    cleanly to glTF 2.0 (.glb) and Three.js.
    """
    import bmesh

    if obj is None or obj.type != "MESH" or obj.data is None:
        return
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    uv_layer = bm.loops.layers.uv.verify()

    inv_scale = float(scale) if scale > 0 else 1.0
    for face in bm.faces:
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in face.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                u, v = co.x * inv_scale, co.y * inv_scale
            elif ax >= ay:
                u, v = co.y * inv_scale, co.z * inv_scale
            else:
                u, v = co.x * inv_scale, co.z * inv_scale
            loop[uv_layer].uv = (u, v)

    bm.to_mesh(mesh)
    bm.free()
    mesh.update()

