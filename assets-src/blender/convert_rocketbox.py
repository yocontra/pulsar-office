import json
import os
import sys
import bpy
from mathutils import Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
RAW_DIR = os.path.join(ROOT, "assets-src", "raw", "rocketbox")
OUT_DIR = os.path.join(ROOT, "web", "public", "models")
os.makedirs(OUT_DIR, exist_ok=True)

AVATARS = [
    ("Business_Male_01", "refiner-0.glb"),
    ("Business_Female_01", "refiner-1.glb"),
    ("Business_Male_02", "refiner-2.glb"),
    ("Business_Female_02", "refiner-3.glb"),
]

MAX_TEX_SIZE = 1024


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def find_texture(tex_dir, keywords):
    if not os.path.isdir(tex_dir):
        return None
    files = sorted(os.listdir(tex_dir))
    for f in files:
        fl = f.lower()
        if all(k in fl for k in keywords) and fl.endswith((".tga", ".png", ".jpg", ".jpeg")):
            return os.path.join(tex_dir, f)
    return None


def load_image_resized(path, colorspace="sRGB", max_size=MAX_TEX_SIZE):
    img = bpy.data.images.load(path, check_existing=True)
    img.colorspace_settings.name = colorspace
    w, h = img.size[0], img.size[1]
    if max(w, h) > max_size:
        scale = max_size / max(w, h)
        img.scale(max(1, int(w * scale)), max(1, int(h * scale)))
    # Pack as PNG/JPEG via scene render settings later; ensure pixels exist
    try:
        img.pack()
    except Exception:
        pass
    return img


def setup_materials(meshes, tex_dir):
    body_color = find_texture(tex_dir, ["body", "color"])
    body_normal = find_texture(tex_dir, ["body", "normal"])
    head_color = find_texture(tex_dir, ["head", "color"])
    head_normal = find_texture(tex_dir, ["head", "normal"])
    opacity_tex = find_texture(tex_dir, ["opacity"])

    body_col_img = load_image_resized(body_color, "sRGB") if body_color else None
    body_nor_img = load_image_resized(body_normal, "Non-Color") if body_normal else None
    head_col_img = load_image_resized(head_color, "sRGB") if head_color else None
    head_nor_img = load_image_resized(head_normal, "Non-Color") if head_normal else None
    opac_img = load_image_resized(opacity_tex, "Non-Color", 512) if opacity_tex else None

    seen = set()
    for obj in meshes:
        for slot in obj.material_slots:
            mat = slot.material
            if not mat or mat.name in seen:
                continue
            seen.add(mat.name)
            ml = mat.name.lower()
            mat.use_nodes = True
            nt = mat.node_tree
            nt.nodes.clear()

            out = nt.nodes.new("ShaderNodeOutputMaterial")
            out.location = (500, 0)
            bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
            bsdf.location = (180, 0)
            nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

            is_head = any(k in ml for k in ["head", "face", "skin", "hair", "eye"])
            is_opacity = any(k in ml for k in ["opacity", "lash", "alpha", "hair_card", "transparent"])

            # Check existing image textures hint before overriding
            col_img = head_col_img if (is_head and head_col_img) else (body_col_img or head_col_img)
            nor_img = head_nor_img if (is_head and head_nor_img) else (body_nor_img or head_nor_img)

            if is_opacity and opac_img:
                tex_node = nt.nodes.new("ShaderNodeTexImage")
                tex_node.image = opac_img
                tex_node.location = (-350, 120)
                nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])
                nt.links.new(tex_node.outputs["Alpha"], bsdf.inputs["Alpha"])
                bsdf.inputs["Roughness"].default_value = 0.72
                if hasattr(mat, "blend_method"):
                    mat.blend_method = "CLIP"
                if hasattr(mat, "alpha_threshold"):
                    mat.alpha_threshold = 0.45
                if hasattr(mat, "surface_render_method"):
                    mat.surface_render_method = "DITHERED"
                continue

            if col_img:
                tex_c = nt.nodes.new("ShaderNodeTexImage")
                tex_c.image = col_img
                tex_c.location = (-350, 180)
                nt.links.new(tex_c.outputs["Color"], bsdf.inputs["Base Color"])
            else:
                bsdf.inputs["Base Color"].default_value = (0.35, 0.35, 0.37, 1.0)

            if nor_img:
                tex_n = nt.nodes.new("ShaderNodeTexImage")
                tex_n.image = nor_img
                tex_n.location = (-350, -140)
                nmap = nt.nodes.new("ShaderNodeNormalMap")
                nmap.location = (-80, -140)
                nmap.inputs["Strength"].default_value = 0.75
                nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
                nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

            # Physically realistic matte roughness (never plastic/shiny!)
            if is_head:
                bsdf.inputs["Roughness"].default_value = 0.62
                if "Specular IOR Level" in bsdf.inputs:
                    bsdf.inputs["Specular IOR Level"].default_value = 0.35
            else:
                bsdf.inputs["Roughness"].default_value = 0.80
                if "Specular IOR Level" in bsdf.inputs:
                    bsdf.inputs["Specular IOR Level"].default_value = 0.25


def keep_highest_lod(meshes):
    """Rocketbox FBX files may include LOD meshes. Keep only highest poly mesh(es)."""
    if len(meshes) <= 1:
        return meshes
    # Print mesh names & vertex counts
    info = [(m.name, len(m.data.vertices)) for m in meshes]
    print("  Meshes found:", info)
    lod_meshes = [m for m in meshes if "lod" in m.name.lower()]
    if lod_meshes:
        # Keep only LOD0 / highest poly per base group
        keep = set()
        non_lod = [m for m in meshes if "lod" not in m.name.lower()]
        if non_lod:
            max_v = max(len(m.data.vertices) for m in non_lod)
            for m in non_lod:
                if len(m.data.vertices) >= max_v * 0.08:
                    keep.add(m)
        else:
            best = max(meshes, key=lambda m: len(m.data.vertices))
            keep.add(best)
        for m in meshes:
            if m not in keep:
                bpy.data.objects.remove(m, do_unlink=True)
        return list(keep)
    # Remove obvious proxy/helper/shadow meshes if tiny or named accordingly
    keep = []
    for m in meshes:
        nl = m.name.lower()
        if any(bad in nl for bad in ["bbox", "proxy", "collider", "shadow", "dummy"]):
            bpy.data.objects.remove(m, do_unlink=True)
        else:
            keep.append(m)
    return keep


def normalize_transform(armature, meshes):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    min_z = 1e9
    max_z = -1e9
    for obj in meshes:
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            min_z = min(min_z, wc.z)
            max_z = max(max_z, wc.z)
    height = max_z - min_z
    print(f"  Raw height: {height:.4f} m (min_z={min_z:.4f}, max_z={max_z:.4f})")
    if height <= 0.001:
        return
    target_h = 1.74
    if abs(height - target_h) > 0.15:
        scale = target_h / height
        print(f"  Scaling armature by {scale:.4f} -> {target_h:.2f} m")
        if armature:
            armature.scale = tuple(s * scale for s in armature.scale)
        else:
            for obj in meshes:
                obj.scale = tuple(s * scale for s in obj.scale)
        bpy.context.view_layer.update()
        min_z = 1e9
        for obj in meshes:
            for corner in obj.bound_box:
                wc = obj.matrix_world @ Vector(corner)
                min_z = min(min_z, wc.z)
    # Drop feet to z = 0
    if abs(min_z) > 0.001:
        if armature:
            armature.location.z -= min_z
        else:
            for obj in meshes:
                obj.location.z -= min_z
        bpy.context.view_layer.update()


def to_gltf_yup(v):
    # Blender Z-up (x, y, z) -> glTF Y-up (x, z, -y)
    return [round(float(v.x), 4), round(float(v.z), 4), round(float(-v.y), 4)]


def collect_rig_report(armature, meshes):
    if not armature:
        return {"bones": [], "mesh_names": [m.name for m in meshes]}
    mw = armature.matrix_world
    bones = []
    for b in armature.data.bones:
        head_w = mw @ b.head_local
        tail_w = mw @ b.tail_local
        mat_local = b.matrix_local
        bones.append({
            "name": b.name,
            "parent": b.parent.name if b.parent else None,
            "head": to_gltf_yup(head_w),
            "tail": to_gltf_yup(tail_w),
        })
    # Check forward direction from Left/Right thighs and feet
    return {
        "armature_name": armature.name,
        "mesh_names": [m.name for m in meshes],
        "bone_count": len(bones),
        "bones": bones,
    }


def convert_one(folder_name, out_name):
    print(f"\n=== Converting {folder_name} -> {out_name} ===")
    clear_scene()
    src_dir = os.path.join(RAW_DIR, folder_name)
    fbx_files = sorted(f for f in os.listdir(src_dir) if f.endswith(".fbx"))
    if not fbx_files:
        raise RuntimeError(f"No FBX in {src_dir}")
    # Prefer _facial.fbx
    fbx_name = next((f for f in fbx_files if "_facial" in f), fbx_files[0])
    fbx_path = os.path.join(src_dir, fbx_name)
    print(f"  Importing {fbx_name}")

    bpy.ops.import_scene.fbx(
        filepath=fbx_path,
        use_manual_orientation=False,
        automatic_bone_orientation=False,
        ignore_leaf_bones=False,
    )

    armature = next((o for o in bpy.data.objects if o.type == "ARMATURE"), None)
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    meshes = keep_highest_lod(meshes)
    normalize_transform(armature, meshes)
    setup_materials(meshes, os.path.join(src_dir, "Textures"))

    # Select only armature + kept meshes for clean export
    bpy.ops.object.select_all(action="DESELECT")
    if armature:
        armature.select_set(True)
    for m in meshes:
        m.select_set(True)

    # Check forward direction: inspect Toe/Foot vs Pelvis
    report = collect_rig_report(armature, meshes)

    out_path = os.path.join(OUT_DIR, out_name)
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="WEBP",
        export_image_quality=82,
        export_skins=True,
        export_morph=False,
        export_all_influences=False,
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=6,
        export_draco_position_quantization=14,
        export_draco_normal_quantization=10,
        export_draco_texcoord_quantization=12,
    )
    size_mb = os.path.getsize(out_path) / (1024 * 1024)
    print(f"  Exported {out_path} ({size_mb:.2f} MB), bones={report['bone_count']}")
    return report


def main():
    reports = {}
    for folder, out in AVATARS:
        if not os.path.isdir(os.path.join(RAW_DIR, folder)):
            print(f"Skipping missing {folder}")
            continue
        reports[out] = convert_one(folder, out)
    report_path = os.path.join(RAW_DIR, "rig-report.json")
    with open(report_path, "w") as f:
        json.dump(reports, f, indent=2)
    print(f"\nWrote rig report to {report_path}")


if __name__ == "__main__":
    main()
