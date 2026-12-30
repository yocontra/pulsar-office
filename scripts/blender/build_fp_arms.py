"""Build smooth sculpted first-person executive arms (`fp-arms.glb`) in Blender 5.3.

    blender -b --factory-startup --python-exit-code 1 -P scripts/blender/build_fp_arms.py

Exports camera-ready poseable sub-nodes (`LeftArm`, `LeftHand`, `RightArm`, `RightHand`)
with tailored wool suit sleeves, crisp white French cuffs, brushed brass cufflinks,
a classic wristwatch on the left wrist, and smooth Subdivision-Surface organic hands
with arched palms, integrated thenar thumb pads, and continuously curved fingers
rooted cleanly inside the palm with zero floating gaps.
"""
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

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


def apply_subsurf(ob, levels=1):
    mod = ob.modifiers.new(name="Subsurf", type="SUBSURF")
    mod.levels = levels
    mod.render_levels = levels
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.modifier_apply(modifier=mod.name)
    for p in ob.data.polygons:
        p.use_smooth = True
    mesh.uv_box(ob, 2.4)
    return ob


def make_tapered_limb(name, r0, r1, length, material, segs=22, rings=6, oval_x=1.0, oval_z=1.0):
    """Smooth tube along local +Y (0 .. +length) -> Three.js -Z after root alignment."""
    bm = bmesh.new()
    loops = []
    for k in range(rings + 1):
        t = k / rings
        y = t * length
        bulge = 1.0 + 0.09 * math.sin(t * math.pi)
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


def make_curved_tube(name, points, radii, material, segs=12, oval_x=1.0, oval_z=1.0, close_end=True):
    """Build a single continuous smooth organic tube along a 3D spine curve (zero segment seams!)."""
    bm = bmesh.new()
    loops = []
    n = len(points)
    for k, (pt, rad) in enumerate(zip(points, radii)):
        if k == 0:
            tan = (points[1] - points[0]).normalized()
        elif k == n - 1:
            tan = (points[-1] - points[-2]).normalized()
        else:
            tan = (points[k + 1] - points[k - 1]).normalized()
        up_ref = Vector((0.0, 0.0, 1.0)) if abs(tan.z) < 0.92 else Vector((1.0, 0.0, 0.0))
        right = tan.cross(up_ref).normalized()
        up = right.cross(tan).normalized()
        ring = []
        for i in range(segs):
            a = math.tau * i / segs
            offset = right * (math.cos(a) * rad * oval_x) + up * (math.sin(a) * rad * oval_z)
            ring.append(bm.verts.new(pt + offset))
        loops.append(ring)
    for a, b in zip(loops, loops[1:]):
        for i in range(segs):
            j = (i + 1) % segs
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bm.faces.new(list(reversed(loops[0])))
    if close_end:
        tip = points[-1] + (points[-1] - points[-2]).normalized() * (radii[-1] * 0.65)
        tip_v = bm.verts.new(tip)
        for i in range(segs):
            j = (i + 1) % segs
            bm.faces.new((loops[-1][i], loops[-1][j], tip_v))
    ob = mesh.obj_from_bmesh(name, bm, material, smooth=True)
    for p in ob.data.polygons:
        p.use_smooth = True
    mesh.uv_box(ob, 3.0)
    return ob


def make_sculpted_palm(name, side_sign, material):
    """Organic lofted wrist -> arched palm -> softly rounded knuckle ridge."""
    # Cross-section stations along Y (wrist 0.0 -> knuckles 0.105 m)
    stations = [
        # (y, half_width_x, half_thick_z, center_x, center_z)
        (-0.008, 0.032, 0.022, 0.0, 0.0),
        (0.014, 0.036, 0.022, -side_sign * 0.001, 0.002),
        (0.042, 0.043, 0.020, -side_sign * 0.003, 0.004),
        (0.072, 0.044, 0.018, -side_sign * 0.002, 0.003),
        (0.095, 0.042, 0.016, 0.0, -0.002),
        (0.108, 0.038, 0.013, 0.0, -0.006),
    ]
    segs = 18
    bm = bmesh.new()
    loops = []
    for y, hw, hz, cx, cz in stations:
        ring = []
        for i in range(segs):
            a = math.tau * i / segs
            ca, sa = math.cos(a), math.sin(a)
            # Subtle palmar hollow on underside, fuller rounded dorsal back
            arch = 0.003 * (1.0 - ca * ca) * (1.0 if sa > 0 else -0.4)
            # Soft super-ellipse shaping avoids boxy rectangular corners
            sx = math.copysign(abs(ca) ** 0.78, ca) * hw
            sz = math.copysign(abs(sa) ** 0.82, sa) * hz + arch
            ring.append(bm.verts.new((cx + sx, y, cz + sz)))
        loops.append(ring)
    for a, b in zip(loops, loops[1:]):
        for i in range(segs):
            j = (i + 1) % segs
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bm.faces.new(list(reversed(loops[0])))
    bm.faces.new(loops[-1])
    ob = mesh.obj_from_bmesh(name, bm, material, smooth=True)
    return apply_subsurf(ob, levels=1)


def make_smooth_finger(name, base_loc, side_sign, splay, lscale, curls, material):
    """Single seamless curved finger rooted inside the palm knuckle line."""
    # Root 12 mm back inside the palm so zero gap can ever appear from any camera angle
    pts = [Vector((base_loc[0], base_loc[1] - 0.014, base_loc[2]))]
    radii = [0.0102]
    seg_lens = [0.015, 0.032 * lscale, 0.023 * lscale, 0.018 * lscale]
    rad_vals = [0.0098, 0.0088, 0.0076, 0.0060]
    p = pts[0].copy()
    pitch = -0.06
    for idx, (sl, r, dc) in enumerate(zip(seg_lens, rad_vals, curls)):
        pitch += dc
        step = Vector((
            math.sin(splay) * sl * (1.0 if idx > 0 else 0.25),
            math.cos(pitch) * sl,
            math.sin(pitch) * sl,
        ))
        p = p + step
        pts.append(p.copy())
        radii.append(r)
    return make_curved_tube(name, pts, radii, material, segs=12, oval_x=1.02, oval_z=0.95)


def make_smooth_thumb(name, side_sign, material):
    """Seamless opposable thumb starting deep inside the palmar thenar pad."""
    pts = [
        Vector((-side_sign * 0.022, 0.020, -0.004)),
        Vector((-side_sign * 0.039, 0.036, -0.009)),
        Vector((-side_sign * 0.049, 0.056, -0.017)),
        Vector((-side_sign * 0.047, 0.077, -0.028)),
        Vector((-side_sign * 0.041, 0.094, -0.036)),
    ]
    radii = [0.0195, 0.0145, 0.0112, 0.0095, 0.0075]
    return make_curved_tube(name, pts, radii, material, segs=12, oval_x=1.05, oval_z=0.92)


def build_arm_side(side: str, side_sign: float, mats):
    """Build one complete executive arm extending along Blender +Y (Three.js -Z)."""
    arm_root = make_parent_empty(f"{side}Arm", (side_sign * 0.22, 0.0, 0.0))

    sleeve = make_tapered_limb(
        f"{side}Sleeve", 0.068, 0.046, 0.270, mats["suit"], segs=22, rings=6, oval_x=1.06, oval_z=0.96
    )
    attach(sleeve, arm_root)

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

    cuff = make_tapered_limb(
        f"{side}Cuff", 0.041, 0.039, 0.034, mats["cuff"], segs=22, rings=2, oval_x=1.10, oval_z=0.88
    )
    cuff.data.transform(Matrix.Translation((0.0, 0.266, 0.0)))
    attach(cuff, arm_root)

    cl = mesh.cylinder(
        f"{side}Cufflink", 0.0082, 0.006, (side_sign * 0.044, 0.285, -0.002), mats["brass"], axis="X", verts=14, bevel=0.0012
    )
    attach(cl, arm_root)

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

    hand_root = make_parent_empty(f"{side}Hand", (0.0, 0.305, 0.0))
    attach(hand_root, arm_root)

    palm = make_sculpted_palm(f"{side}Palm", side_sign, mats["skin"])
    attach(palm, hand_root)

    # Four continuous curved fingers rooted cleanly inside the palm with natural relaxed curl & splay
    finger_specs = [
        ("Index", (-side_sign * 0.028, 0.097, -0.003), -side_sign * 0.05, 0.96, [0.0, -0.22, -0.44, -0.28]),
        ("Middle", (-side_sign * 0.009, 0.100, -0.001), -side_sign * 0.01, 1.05, [0.0, -0.26, -0.48, -0.32]),
        ("Ring", (side_sign * 0.010, 0.098, -0.003), side_sign * 0.03, 0.96, [0.0, -0.30, -0.52, -0.34]),
        ("Pinky", (side_sign * 0.028, 0.093, -0.006), side_sign * 0.07, 0.78, [0.0, -0.34, -0.56, -0.36]),
    ]
    for fname, base_loc, splay, lscale, curls in finger_specs:
        f_ob = make_smooth_finger(f"{side}{fname}", base_loc, side_sign, splay, lscale, curls, mats["skin"])
        attach(f_ob, hand_root)

    thumb = make_smooth_thumb(f"{side}Thumb", side_sign, mats["skin"])
    attach(thumb, hand_root)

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
