"""Scene, path and export helpers shared by every build script (Blender 5.3)."""
import os
import sys

import bpy

LIB_DIR = os.path.dirname(os.path.abspath(__file__))
BLENDER_DIR = os.path.dirname(LIB_DIR)
ROOT = os.path.abspath(os.path.join(BLENDER_DIR, "..", ".."))
MODELS_DIR = os.path.join(ROOT, "web", "public", "models")
RAW_ROCKETBOX_DIR = os.path.join(ROOT, "assets-src", "raw", "rocketbox")
PREVIEW_DIR = os.path.join(ROOT, "tmp-captures", "blender")


def script_args():
    """Arguments after the `--` separator on the Blender command line."""
    return sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def arg_value(flag, default=None):
    args = script_args()
    return args[args.index(flag) + 1] if flag in args and args.index(flag) + 1 < len(args) else default


def reset_scene(fps=30):
    """Empty metric scene so a run gives the same result twice."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    scene.render.fps = fps
    scene.render.fps_base = 1.0
    return scene


def gltf_xyz(v):
    """Blender (x, y, z) -> glTF / Three.js (x, z, -y)."""
    return (v[0], v[2], -v[1])


def export_prop_glb(filename):
    """Static prop: modifiers applied, Draco meshes, flat hierarchy."""
    path = os.path.join(MODELS_DIR, filename)
    os.makedirs(MODELS_DIR, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_tangents=False,
        export_materials="EXPORT",
        export_image_format="WEBP",
        export_image_quality=88,
        export_animations=False,
        export_morph=False,
        export_skins=False,
        export_extras=False,
        export_cameras=False,
        export_lights=False,
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=7,
        export_draco_position_quantization=14,
        export_draco_normal_quantization=10,
        export_draco_texcoord_quantization=12,
    )
    print(f"[export] {filename}: {os.path.getsize(path) / 1024:.1f} KB")
    return path


def export_character_glb(filename):
    """Skinned character: Draco mesh, WebP textures, one glTF animation per NLA track."""
    path = os.path.join(MODELS_DIR, filename)
    os.makedirs(MODELS_DIR, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_tangents=False,
        export_materials="EXPORT",
        export_image_format="WEBP",
        export_image_quality=85,
        export_skins=True,
        export_all_influences=False,
        export_influence_nb=4,
        export_morph=False,
        export_animations=True,
        # One glTF animation per NLA track (track name = clip name). ACTIONS mode reads the
        # slotted actions themselves, so a keyed channel that holds one value (a held lean,
        # a finger grip) is kept; NLA_TRACKS mode in 5.3 drops it as "not animated".
        export_animation_mode="ACTIONS",
        export_nla_strips=True,
        export_force_sampling=True,
        export_frame_step=1,
        export_optimize_animation_size=True,
        export_optimize_animation_keep_anim_armature=False,
        export_reset_pose_bones=True,
        export_rest_position_armature=True,
        export_anim_slide_to_zero=False,
        export_extras=False,
        export_cameras=False,
        export_lights=False,
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=6,
        export_draco_position_quantization=14,
        export_draco_normal_quantization=10,
        export_draco_texcoord_quantization=12,
    )
    print(f"[export] {filename}: {os.path.getsize(path) / 1024:.1f} KB")
    return path
