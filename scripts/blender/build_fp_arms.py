"""Build articulated first-person executive arms (`fp-arms.glb`) in Blender 5.3.

    blender -b --factory-startup --python-exit-code 1 -P scripts/blender/build_fp_arms.py

Exports camera-ready poseable sub-nodes (`LeftArm`, `LeftHand`, `RightArm`, `RightHand`)
with tailored dark charcoal wool suit sleeves, crisp white French cuffs, brushed brass
cufflinks, a classic wristwatch on the left wrist, and warm matte PBR skin hands with
articulated palms, thumbs, and four curled grip-ready fingers per hand.
"""
import math
import os
import sys

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import common, mesh  # noqa: E402

OUTPUT = "fp-arms.glb"


def make_parent_empty(name, loc=(0, 0, 0)):
    em = bpy.data.objects.new(name, None)
    em.location = Vector(loc)
    bpy.context.scene.collection.objects.link(em)
    return em


def attach(ob, parent):
    ob.parent = parent
    ob.matrix_parent_inverse = Matrix.Identity(4)
    return ob


def make_tapered_limb(name, r0, r1, length, material, segs=20, rings=5, oval_x=1.0, oval_z=1.0):
    """Tube along local +Y (0 .. +length) -> Three.js -Z after root alignment."""
    bm = bmesh.new()
    loops = []
    for k in range(rings + 1):
        t = k / rings
        y = t * length
        # Slight natural forearm taper + muscle swell at 35%
        bulge = 1.0 + 0.10 * math.sin(t * math.pi)
        r = (r0 + (r1 - r0) * t) * bulge
        ring = []
        for i in range(segs):
            a = math.tau * i / segs
            ring.append(bm.verts.new((math.cos(a) * r * oval_x, y, math.sin(a) * r * oval_z)))
        loops.append(ring)
    for a, b in zip(loops, loops[1:]):
        for i in range(segs):
            j = (i + 1) % segs
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bm.faces.new(list(reversed(loops[0])))
    bm.faces.new(loops[-1])
    ob = mesh.obj_from_bmesh(name, bm, material, smooth=True)
    mesh.uv_box(ob, 2.2)
    return ob


def make_rounded_box(name, size, loc, material, bevel=0.008, segs=2, rot=(0, 0, 0)):
    ob = mesh.box(name, size, loc, material, bevel=bevel, segments=segs, rot=rot)
    mesh.uv_box(ob, 3.0)
    return ob


def make_finger(name, base_loc, side_sign, length_scale, material):
    """Three-phalanx relaxed/grip-ready finger extending forward (+Y) and slightly curled (-Z)."""
    parent = make_parent_empty(name, base_loc)
    seg_lens = [0.036 * length_scale, 0.025 * length_scale, 0.019 * length_scale]
    radii = [0.0095, 0.0085, 0.0074, 0.0058]
    curls = [-0.28, -0.52, -0.35]
    y_acc = 0.0
    z_acc = 0.0
    pitch_acc = 0.0
    for i, (sl, curl) in enumerate(zip(seg_lens, curls)):
        pitch_acc += curl
        seg = make_tapered_limb(f"{name}_P{i}", radii[i], radii[i + 1], sl, material, segs=12, rings=2)
        rot_m = Euler((pitch_acc, 0.0, side_sign * 0.04 * (i == 0))).to_matrix().to_4x4()
        seg.data.transform(Matrix.Translation((0.0, y_acc, z_acc)) @ rot_m)
        attach(seg, parent)
        y_acc += math.cos(pitch_acc) * (sl - 0.003)
        z_acc += math.sin(pitch_acc) * (sl - 0.003)
    return parent


def build_arm_side(side: str, side_sign: float, mats):
    """Build one complete executive arm extending along Blender +Y (Three.js -Z)."""
    arm_root = make_parent_empty(f"{side}Arm", (side_sign * 0.22, 0.0, 0.0))

    # Tailored wool suit forearm sleeve (0 -> 0.265 m forward)
    sleeve = make_tapered_limb(
        f"{side}Sleeve", 0.068, 0.046, 0.270, mats["suit"], segs=22, rings=6, oval_x=1.06, oval_z=0.96
    )
    attach(sleeve, arm_root)

    # Subtle sleeve seam cuff hem ring + 2 dark horn jacket buttons on outer edge
    hem = make_tapered_limb(
        f"{side}SleeveHem", 0.0475, 0.0465, 0.016, mats["suit_dark"], segs=22, rings=1, oval_x=1.06, oval_z=0.96
    )
    hem.data.transform(Matrix.Translation((0.0, 0.256, 0.0)))
    attach(hem, arm_root)
    for bi, by in enumerate((0.232, 0.249)):
        btn = mesh.cylinder(
            f"{side}Button{bi}", 0.0068, 0.004, (side_sign * 0.049, by, -0.005), mats["horn"], axis="X", verts=12, bevel=0.001
        )
        attach(btn, arm_root)

    # Crisp white French shirt cuff peeking past sleeve (0.268 -> 0.300 m)
    cuff = make_tapered_limb(
        f"{side}Cuff", 0.041, 0.039, 0.034, mats["cuff"], segs=22, rings=2, oval_x=1.10, oval_z=0.88
    )
    cuff.data.transform(Matrix.Translation((0.0, 0.266, 0.0)))
    attach(cuff, arm_root)

    # Brushed brass cufflink on outer cuff edge
    cl = mesh.cylinder(
        f"{side}Cufflink", 0.0082, 0.006, (side_sign * 0.044, 0.285, -0.002), mats["brass"], axis="X", verts=14, bevel=0.0012
    )
    attach(cl, arm_root)

    # Classic silver-bezel executive wristwatch with dark leather strap on Left wrist
    if side == "Left":
        strap = make_tapered_limb(
            "LeftWatchStrap", 0.0385, 0.0385, 0.018, mats["leather"], segs=20, rings=1, oval_x=1.12, oval_z=0.84
        )
        strap.data.transform(Matrix.Translation((0.0, 0.293, 0.0)))
        attach(strap, arm_root)
        case = mesh.cylinder(
            "LeftWatchCase", 0.0195, 0.0085, (0.0, 0.302, 0.034), mats["steel"], axis="Z", verts=22, bevel=0.0015
        )
        dial = mesh.cylinder(
            "LeftWatchDial", 0.0155, 0.0025, (0.0, 0.302, 0.0385), mats["dial"], axis="Z", verts=22, bevel=0.0004
        )
        crown = mesh.cylinder(
            "LeftWatchCrown", 0.0032, 0.0055, (0.021, 0.302, 0.034), mats["brass"], axis="X", verts=10, bevel=0.0006
        )
        for o in (case, dial, crown):
            attach(o, arm_root)

    # Hand pivot at wrist (0.305 m)
    hand_root = make_parent_empty(f"{side}Hand", (0.0, 0.305, 0.0))
    attach(hand_root, arm_root)

    # Wrist bridge
    wrist = make_tapered_limb(
        f"{side}Wrist", 0.033, 0.035, 0.026, mats["skin"], segs=16, rings=2, oval_x=1.14, oval_z=0.72
    )
    attach(wrist, hand_root)

    # Sculpted palm block
    palm = make_rounded_box(
        f"{side}Palm", (0.078, 0.088, 0.032), (0.0, 0.056, 0.0), mats["skin"], bevel=0.011, segs=2
    )
    attach(palm, hand_root)

    # Knuckle ridge softening
    knuckles = make_rounded_box(
        f"{side}Knuckles", (0.080, 0.024, 0.028), (0.0, 0.092, -0.002), mats["skin"], bevel=0.009, segs=2
    )
    attach(knuckles, hand_root)

    # Four articulated fingers (index -> pinky)
    finger_specs = [
        ("Index", -side_sign * 0.029, 0.96),
        ("Middle", -side_sign * 0.010, 1.04),
        ("Ring", side_sign * 0.010, 0.95),
        ("Pinky", side_sign * 0.028, 0.78),
    ]
    for fname, fx, lscale in finger_specs:
        f_root = make_finger(f"{side}{fname}", (fx, 0.096, 0.0), side_sign, lscale, mats["skin"])
        attach(f_root, hand_root)

    # Opposable thumb angled inward across grip line
    thumb_root = make_parent_empty(f"{side}Thumb", (-side_sign * 0.036, 0.038, -0.004))
    attach(thumb_root, hand_root)
    t_seg1 = make_tapered_limb(f"{side}ThumbP0", 0.0125, 0.0105, 0.038, mats["skin"], segs=12, rings=2)
    t_m1 = Euler((-0.36, 0.0, -side_sign * 0.56)).to_matrix().to_4x4()
    t_seg1.data.transform(t_m1)
    attach(t_seg1, thumb_root)
    t_seg2 = make_tapered_limb(f"{side}ThumbP1", 0.0102, 0.0080, 0.030, mats["skin"], segs=12, rings=2)
    t_m2 = Matrix.Translation((-side_sign * 0.018, 0.030, -0.012)) @ Euler((-0.52, 0.0, -side_sign * 0.25)).to_matrix().to_4x4()
    t_seg2.data.transform(t_m2)
    attach(t_seg2, thumb_root)

    return arm_root


def build():
    common.reset_scene()
    mats = {
        "suit": mesh.pbr_mat("FPArmSuit", "fabric", tint=mesh.srgb(0x1E282A), rough=0.88, sheen=0.45, normal_strength=0.38, max_size=256),
        "suit_dark": mesh.mat("FPArmSuitDark", mesh.srgb(0x141B1D), rough=0.90, sheen=0.35),
        "horn": mesh.mat("FPArmHorn", mesh.srgb(0x191614), rough=0.38),
        "cuff": mesh.pbr_mat("FPArmCuff", "fabric", tint=mesh.srgb(0xEBECE8), rough=0.72, sheen=0.25, normal_strength=0.14, max_size=256),
        "brass": mesh.pbr_mat("FPArmBrass", "metal", tint=mesh.srgb(0xC8A452), rough=0.22, metal=1.0, normal_strength=0.20, max_size=256),
        "steel": mesh.pbr_mat("FPArmSteel", "metal", tint=mesh.srgb(0xCFD4D8), rough=0.18, metal=1.0, normal_strength=0.16, max_size=256),
        "dial": mesh.mat("FPArmWatchDial", mesh.srgb(0x0F2622), rough=0.14, coat=0.9),
        "leather": mesh.pbr_mat("FPArmLeather", "fabric", tint=mesh.srgb(0x231A15), rough=0.62, normal_strength=0.32, max_size=256),
        "skin": mesh.mat("FPArmSkin", mesh.srgb(0xC89678), rough=0.62),
    }

    build_arm_side("Left", -1.0, mats)
    build_arm_side("Right", 1.0, mats)

    out_path = os.path.join(common.MODELS_DIR, OUTPUT)
    os.makedirs(common.MODELS_DIR, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_apply=False,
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
    size_kb = os.path.getsize(out_path) / 1024
    tris = sum(len(p.vertices) - 2 for o in bpy.context.scene.objects if o.type == "MESH" for p in o.data.polygons)
    print(f"[export] {OUTPUT}: {size_kb:.1f} KB, {tris} tris")
    assert size_kb <= 280.0, f"fp-arms.glb exceeded 280 KB budget: {size_kb:.1f} KB"


if __name__ == "__main__":
    build()
