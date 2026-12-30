"""Build refiner-{0..3}.glb from the MIT-licensed Microsoft Rocketbox FBX sources.

    blender -b --factory-startup --python-exit-code 1 -P scripts/blender/build_characters.py
    ... -- --only refiner-0            one character
    ... -- --clips SeatedTyping        subset of clips (debug only)

Per character: import the raw FBX, ground the feet, clean the skin weights (pairwise joint
smoothing, 4 influences, normalized), split the materials for PBR response, bake the six
looping clips as NLA tracks, and export a Draco GLB without morph targets.
Sources come from `bun assets-src/scripts/fetch_rocketbox.ts` (assets-src/raw is git-ignored).
"""
import json
import math
import os
import sys
from collections import defaultdict

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import common, specs  # noqa: E402
from lib.clips import B, FOLDER, CharCtx, Clips, folder_axes  # noqa: E402
from lib.rig import Rig, apply_pose  # noqa: E402

AVATARS = [
    ("Business_Male_01", "refiner-0.glb"),
    ("Business_Female_01", "refiner-1.glb"),
    ("Business_Male_02", "refiner-2.glb"),
    ("Business_Female_02", "refiner-3.glb"),
    ("Business_Male_03", "refiner-4.glb"),
    ("Business_Female_03", "refiner-5.glb"),
    ("Business_Male_04", "refiner-6.glb"),
    ("Business_Female_04", "refiner-7.glb"),
]
MAX_TEX_SIZE = 1024
SEAT_COMPRESSION = 0.012  # the cushion gives this much under the sitter

# PBR response per surface (roughness, base-colour gain, specular level; 0.5 = glTF default F0).
SURFACES = {
    "suit": (0.88, 1.0, 0.25),  # matte wool
    "skin": (0.64, 1.0, 0.28),  # warm matte skin, no plastic sheen under ceiling panels
    "scalp": (0.86, 1.0, 0.14),  # hair painted on the head mesh: must not mirror ceiling panels
    "shoes": (0.44, 1.0, 0.40),  # semi-gloss leather
    "eyes": (0.14, 0.86, 0.45),  # natural dark eyes without wet-marble glare
    "hair": (0.68, 1.0, 0.25),  # hair cards and lashes
    "glasses": (0.10, 1.0, 0.5),
}
SCALP_MAX_VALUE = 0.24  # head texels darker than this (sRGB, brightest channel) are painted hair


# --------------------------------------------------------------------------- import
def import_avatar(folder):
    src_dir = os.path.join(common.RAW_ROCKETBOX_DIR, folder)
    fbx = sorted(f for f in os.listdir(src_dir) if f.endswith(".fbx"))
    if not fbx:
        raise RuntimeError(f"No FBX in {src_dir}; run `bun assets-src/scripts/fetch_rocketbox.ts`")
    name = next((f for f in fbx if "_facial" in f), fbx[0])
    bpy.ops.import_scene.fbx(
        filepath=os.path.join(src_dir, name),
        use_manual_orientation=False,
        automatic_bone_orientation=False,
        ignore_leaf_bones=False,
    )
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    mesh = max(meshes, key=lambda m: len(m.data.vertices))
    for m in meshes:
        if m is not mesh:
            bpy.data.objects.remove(m, do_unlink=True)
    # The source take is a one-frame bind pose; only the six authored clips may ship.
    if arm.animation_data:
        arm.animation_data.action = None
    for act in list(bpy.data.actions):
        bpy.data.actions.remove(act)
    # The FBX importer overwrites the scene frame rate with the file's own; the clips are
    # authored in frames at specs.FPS and the exporter converts frames to seconds with it.
    scene = bpy.context.scene
    scene.render.fps = specs.FPS
    scene.render.fps_base = 1.0
    return arm, mesh, os.path.join(src_dir, "Textures")


def ground_feet(arm, mesh):
    bpy.context.view_layer.update()
    min_z = min((mesh.matrix_world @ v.co).z for v in mesh.data.vertices)
    arm.location.z -= min_z
    bpy.context.view_layer.update()


# --------------------------------------------------------------------------- skin
def dominant_groups(mesh):
    names = {g.index: g.name for g in mesh.vertex_groups}
    out = []
    for v in mesh.data.vertices:
        out.append(names[max(v.groups, key=lambda g: g.weight).group] if v.groups else "")
    return out


def smooth_joint_pairs(mesh, iterations=2, factor=0.35):
    """Soften the weight gradient across each bending joint without touching any other bone.

    Only the split between the two bones of a pair changes and their sum is kept, so weight
    cannot leak to another limb or the torso.
    """
    pairs = []
    for s in ("L", "R"):
        pairs += [
            (B(s, "Thigh"), B(s, "Calf")),
            (B(s, "UpperArm"), B(s, "Forearm")),
            (B(s, "Clavicle"), B(s, "UpperArm")),
            ("Bip01 Pelvis", B(s, "Thigh")),
            ("Bip01 Spine", B(s, "Thigh")),
        ]
    me = mesh.data
    nbrs = defaultdict(set)
    for e in me.edges:
        a, b = e.vertices
        nbrs[a].add(b)
        nbrs[b].add(a)
    changed = 0
    for ga_name, gb_name in pairs:
        ga, gb = mesh.vertex_groups.get(ga_name), mesh.vertex_groups.get(gb_name)
        if not ga or not gb:
            continue
        wa, wb = {}, {}
        for v in me.vertices:
            for g in v.groups:
                if g.group == ga.index:
                    wa[v.index] = g.weight
                elif g.group == gb.index:
                    wb[v.index] = g.weight
        owned = {i for i in set(wa) | set(wb) if wa.get(i, 0.0) + wb.get(i, 0.0) > 0.6}
        blend = {i for i in owned if min(wa.get(i, 0.0), wb.get(i, 0.0)) > 1e-4}
        region = set(blend)
        for i in blend:
            region |= nbrs[i] & owned
        ratio = {i: wa.get(i, 0.0) / (wa.get(i, 0.0) + wb.get(i, 0.0)) for i in owned}
        for _ in range(iterations):
            nxt = dict(ratio)
            for i in region:
                ring = [ratio[n] for n in nbrs[i] if n in owned]
                if ring:
                    nxt[i] = ratio[i] + factor * (sum(ring) / len(ring) - ratio[i])
            ratio = nxt
        for i in region:
            total = wa.get(i, 0.0) + wb.get(i, 0.0)
            ga.add([i], ratio[i] * total, "REPLACE")
            gb.add([i], (1.0 - ratio[i]) * total, "REPLACE")
            changed += 1
    return changed


def clean_weights(mesh):
    changed = smooth_joint_pairs(mesh)
    with bpy.context.temp_override(object=mesh, active_object=mesh, selected_objects=[mesh]):
        bpy.ops.object.vertex_group_limit_total(group_select_mode="ALL", limit=4)
        bpy.ops.object.vertex_group_clean(group_select_mode="ALL", limit=0.002, keep_single=True)
        bpy.ops.object.vertex_group_normalize_all(group_select_mode="ALL", lock_active=False)
    worst = max(len([g for g in v.groups if g.weight > 0.0]) for v in mesh.data.vertices)
    print(f"  weights: joint-smoothed {changed} vertex/pair entries, max influences {worst}")
    if worst > 4:
        raise RuntimeError("vertex with more than 4 influences after cleanup")


# --------------------------------------------------------------------------- materials
def find_texture(tex_dir, keywords, exclude=()):
    for f in sorted(os.listdir(tex_dir)):
        fl = f.lower()
        if all(k in fl for k in keywords) and not any(x in fl for x in exclude) and fl.endswith((".tga", ".png", ".jpg")):
            return os.path.join(tex_dir, f)
    return None


def load_image(path, colorspace, max_size=MAX_TEX_SIZE):
    if not path:
        return None
    img = bpy.data.images.load(path, check_existing=True)
    img.colorspace_settings.name = colorspace
    w, h = img.size
    if max(w, h) > max_size:
        k = max_size / max(w, h)
        img.scale(max(1, int(w * k)), max(1, int(h * k)))
    img.pack()
    return img


def make_material(name, surface, color_img, normal_img=None, alpha=None):
    rough, gain, specular = SURFACES[surface]
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = 0.0
    bsdf.inputs["Specular IOR Level"].default_value = specular
    if surface == "suit" and "Sheen Weight" in bsdf.inputs:
        bsdf.inputs["Sheen Weight"].default_value = 0.35
        bsdf.inputs["Sheen Roughness"].default_value = 0.65
    if color_img:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = color_img
        if gain != 1.0:
            mix = nt.nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = 1.0
            mix.inputs["B"].default_value = (gain, gain, gain, 1.0)
            nt.links.new(tex.outputs["Color"], mix.inputs["A"])
            nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])
        else:
            nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        if alpha == "CLIP":
            # Force glTF exporter to emit alphaMode: "MASK" (cutoff 0.45) instead of BLEND
            cutoff = nt.nodes.new("ShaderNodeMath")
            cutoff.operation = "GREATER_THAN"
            cutoff.inputs[1].default_value = 0.45
            nt.links.new(tex.outputs["Alpha"], cutoff.inputs[0])
            nt.links.new(cutoff.outputs["Value"], bsdf.inputs["Alpha"])
            mat.surface_render_method = "DITHERED"
        elif alpha:
            nt.links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])
            mat.surface_render_method = "BLENDED"
    if normal_img:
        tex_n = nt.nodes.new("ShaderNodeTexImage")
        tex_n.image = normal_img
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = 0.55
        nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def painted_hair_sampler(image):
    """Return f(uvs) -> True when the head texture is painted hair under the whole face (corners + centre)."""
    if image is None:
        return lambda uvs: False
    w, h = image.size
    px = np.array(image.pixels[:], dtype=np.float32).reshape(h, w, image.channels)[:, :, :3].max(axis=2)

    def value(u, v):
        return float(px[min(h - 1, max(0, int((v % 1.0) * h))), min(w - 1, max(0, int((u % 1.0) * w)))])

    def dark(uvs):
        cu = sum(p[0] for p in uvs) / len(uvs)
        cv = sum(p[1] for p in uvs) / len(uvs)
        pts = [(cu, cv)] + [((p[0] + cu) / 2, (p[1] + cv) / 2) for p in uvs] + [(p[0], p[1]) for p in uvs]
        return all(value(u, v) < SCALP_MAX_VALUE for u, v in pts)

    return dark


def setup_materials(mesh, tex_dir, ankle_h):
    """Rebuild the materials and split the body / head by the bone that owns each face."""
    img = {
        "body": load_image(find_texture(tex_dir, ["body", "color"]), "sRGB"),
        "body_n": load_image(find_texture(tex_dir, ["body", "normal"]), "Non-Color"),
        "head": load_image(find_texture(tex_dir, ["head", "color"]), "sRGB"),
        "head_n": load_image(find_texture(tex_dir, ["head", "normal"]), "Non-Color"),
        "opacity": load_image(find_texture(tex_dir, ["opacity"], exclude=["glasses"]), "sRGB", 768),
        "glasses": load_image(find_texture(tex_dir, ["glasses", "opacity"]), "sRGB", 256),
    }
    me = mesh.data
    old = [s.material.name for s in mesh.material_slots]
    prefix = old[0].split("_")[0]
    for slot in mesh.material_slots:  # free the source names so the rebuilt ones get no ".001" suffix
        slot.material.name = "src_" + slot.material.name
    kind = {}
    for i, n in enumerate(old):
        nl = n.lower()
        kind[i] = "glasses" if "glasses" in nl else "opacity" if "opacity" in nl else "head" if "head" in nl else "body"
    mats = {
        "suit": make_material(f"{prefix}_body", "suit", img["body"], img["body_n"]),
        "shoes": make_material(f"{prefix}_shoes", "shoes", img["body"], img["body_n"]),
        "hands": make_material(f"{prefix}_hands", "skin", img["body"], img["body_n"]),
        "skin": make_material(f"{prefix}_head", "skin", img["head"], img["head_n"]),
        "scalp": make_material(f"{prefix}_scalp", "scalp", img["head"], img["head_n"]),
        "eyes": make_material(f"{prefix}_eyes", "eyes", img["head"]),
        "hair": make_material(f"{prefix}_opacity", "hair", img["opacity"], alpha="CLIP"),
    }
    if "glasses" in kind.values():
        mats["glasses"] = make_material(f"{prefix}_glasses", "glasses", img["glasses"] or img["opacity"], alpha="BLEND")

    dom = dominant_groups(mesh)
    world_z = [(mesh.matrix_world @ v.co).z for v in me.vertices]
    is_shoe = [("Foot" in d or "Toe" in d) and z < ankle_h - 0.004 for d, z in zip(dom, world_z)]
    is_hand = [("Hand" in d or "Finger" in d) for d in dom]
    is_eye = [d in ("Bip01 LEye", "Bip01 REye") for d in dom]
    dark = painted_hair_sampler(img["head"])
    uv = me.uv_layers.active.data
    head_bone = mesh.parent.data.bones.get("Bip01 Head") if mesh.parent and mesh.parent.type == "ARMATURE" else None
    head_origin = (mesh.parent.matrix_world @ head_bone.head_local) if head_bone else Vector((0.0, 0.0, 1.55))
    face_key = []
    for poly in me.polygons:
        k = kind[poly.material_index]
        vs = poly.vertices
        if k == "body":
            key = "shoes" if all(is_shoe[v] for v in vs) else "hands" if all(is_hand[v] for v in vs) else "suit"
        elif k == "head":
            if all(is_eye[v] for v in vs):
                key = "eyes"
            else:
                wc = mesh.matrix_world @ poly.center
                # Classify upper crown and rear-of-head polygons as matte scalp too (fixes blonde/grey hair glare)
                is_crown = (wc.z - head_origin.z) > 0.145
                is_rear_hair = (wc.y - head_origin.y) > 0.065 and (wc.z - head_origin.z) > 0.02
                key = "scalp" if (dark([uv[li].uv for li in poly.loop_indices]) or is_crown or is_rear_hair) else "skin"
        elif k == "glasses":
            key = "glasses"
        else:
            key = "hair"
        face_key.append(key)
    used = [k for k in mats if k in set(face_key)]
    me.materials.clear()
    for k in used:
        me.materials.append(mats[k])
    index = {k: i for i, k in enumerate(used)}
    for poly, k in zip(me.polygons, face_key):
        poly.material_index = index[k]
    counts = {k: face_key.count(k) for k in used}
    print(f"  materials: {counts}")


# --------------------------------------------------------------------------- measure
def rest_points(rig, mesh):
    dom = dominant_groups(mesh)
    pts = [mesh.matrix_world @ v.co for v in mesh.data.vertices]
    out = {}
    for s in ("L", "R"):
        out[f"foot_{s}"] = [p for p, d in zip(pts, dom) if d in (B(s, "Foot"), B(s, "Toe0"))]
    chest = rig.rest_head["Bip01 Spine2"]
    pelvis = rig.rest_head["Bip01 Pelvis"]
    torso = ("Bip01 Pelvis", "Bip01 Spine", "Bip01 Spine1", "Bip01 Spine2")

    def front(center, lo, hi):
        sel = [p for p, d in zip(pts, dom) if d in torso and abs(p.x) < 0.07 and center.z + lo < p.z < center.z + hi]
        return max(-p.y for p in sel) - (-center.y)

    out["chest_front"] = front(chest, -0.17, -0.03)
    out["belly_front"] = front(pelvis, -0.02, 0.12)
    return out


def deformed_points(mesh):
    deps = bpy.context.evaluated_depsgraph_get()
    ev = mesh.evaluated_get(deps)
    me = ev.to_mesh()
    pts = [ev.matrix_world @ v.co for v in me.vertices]
    ev.to_mesh_clear()
    return pts


def fit_seat(arm, mesh, clips, ctx):
    """Lower the pelvis until the posed buttocks rest on the cushion (measured at the skin)."""
    dom = dominant_groups(mesh)
    seat_bones = ("Bip01 Pelvis", "Bip01 Spine", B("L", "Thigh"), B("R", "Thigh"))
    for _ in range(3):
        pose = clips.seated_typing(0.0)
        apply_pose(arm, pose.basis())
        bpy.context.view_layer.update()
        pz = -pose.pos("Bip01 Pelvis").y
        pts = deformed_points(mesh)
        low = min(p.z for p, d in zip(pts, dom) if d in seat_bones and -0.20 < (-p.y - pz) < 0.12)
        ctx.seat_pelvis_h += (specs.SEAT_TOP_Y - SEAT_COMPRESSION) - low
    for pb in arm.pose.bones:
        pb.rotation_quaternion = (1, 0, 0, 0)
        pb.location = (0, 0, 0)
    print(f"  seat fit: pelvis {ctx.seat_pelvis_h:.4f} m (rest {ctx.pelvis_h:.4f} m)")


# --------------------------------------------------------------------------- bake
def body_bones(arm):
    """Bones the clips drive. Face bones stay free for runtime lip-sync and look-at."""
    face = {b.name for b in arm.data.bones["Bip01 Head"].children_recursive}
    return [b.name for b in arm.data.bones if b.name not in face]


def bake_clip(arm, rig, name, fn, frames, keyed):
    rig.diag.clear()
    samples = [fn((f % frames) / frames).basis() for f in range(frames + 1)]
    action = bpy.data.actions.new(name)
    slot = action.slots.new(id_type="OBJECT", name=arm.name)
    strip = action.layers.new("Base").strips.new(type="KEYFRAME")
    bag = strip.channelbag(slot, ensure=True)
    times = [float(f) for f in range(frames + 1)]

    def add_curve(path, index, group, values):
        fc = bag.fcurves.new(path, index=index, group_name=group)
        fc.keyframe_points.add(len(values))
        flat = [x for pair in zip(times, values) for x in pair]
        fc.keyframe_points.foreach_set("co", flat)
        for kp in fc.keyframe_points:
            kp.interpolation = "LINEAR"
        fc.update()

    for bone in keyed:
        quats = []
        prev = None
        for smp in samples:
            q = smp[bone][0].normalized()
            if prev is not None and q.dot(prev) < 0.0:
                q.negate()
            quats.append(q)
            prev = q
        path = f'pose.bones["{bone}"].rotation_quaternion'
        for i in range(4):
            add_curve(path, i, bone, [q[i] for q in quats])
        if rig.parent[bone] is None:
            path = f'pose.bones["{bone}"].location'
            for i in range(3):
                add_curve(path, i, bone, [smp[bone][1][i] for smp in samples])
    action.use_fake_user = True
    track = arm.animation_data.nla_tracks.new()
    track.name = name
    nla = track.strips.new(name, 0, action)
    nla.action_slot = slot
    track.mute = True
    diag = ", ".join(f"{k}={v:.3f}" for k, v in sorted(rig.diag.items()))
    print(f"  clip {name}: {frames} frames ({frames / specs.FPS:.2f} s)  {diag}")
    return action


def world_deltas(arm, names):
    """Bone head position and world rotation away from rest (independent of bone roll)."""
    mw = arm.matrix_world
    out = {}
    for n in names:
        pb = arm.pose.bones[n]
        delta = (mw @ pb.matrix) @ (mw @ pb.bone.matrix_local).inverted()
        out[n] = ((mw @ pb.head).copy(), delta.to_quaternion())
    return out


def verify_roundtrip(path, arm, clips, names, keyed):
    """Re-import the exported GLB and compare its clips with the solver.

    Catches what a silent exporter option can break: dropped constant channels, a wrong
    frame rate, a missing clip. Raises when a bone is off by more than 2 mm or 0.75 degrees.
    """
    scene = bpy.context.scene
    for tr in arm.animation_data.nla_tracks:
        tr.mute = True
    arm.animation_data.action = None
    expect = {}
    for name in names:
        fn, frames = clips.table[name]
        for f in sorted({0, frames // 4, frames // 2, (3 * frames) // 4}):
            apply_pose(arm, fn(f / frames).basis())
            bpy.context.view_layer.update()
            expect[(name, f)] = world_deltas(arm, keyed)
    old_objects = {o.name for o in bpy.data.objects}
    old_actions = {a.name for a in bpy.data.actions}
    bpy.ops.import_scene.gltf(filepath=path)
    copy = next(o for o in bpy.data.objects if o.name not in old_objects and o.type == "ARMATURE")
    new_actions = {a.name.split(".")[0]: a for a in bpy.data.actions if a.name not in old_actions}
    for tr in copy.animation_data.nla_tracks:
        tr.mute = True
    worst_pos = (0.0, "")
    worst_rot = (0.0, "")
    for (name, f), want in expect.items():
        act = new_actions.get(name)
        if act is None:
            raise RuntimeError(f"round trip: clip {name} is missing from {os.path.basename(path)}")
        copy.animation_data.action = act
        if act.slots:
            copy.animation_data.action_slot = act.slots[0]
        scene.frame_set(f)
        bpy.context.view_layer.update()
        got = world_deltas(copy, keyed)
        for bone in keyed:
            pos = (got[bone][0] - want[bone][0]).length
            rot = math.degrees(2.0 * math.acos(min(1.0, abs(got[bone][1].dot(want[bone][1])))))
            worst_pos = max(worst_pos, (pos, f"{name} f{f} {bone}"))
            worst_rot = max(worst_rot, (rot, f"{name} f{f} {bone}"))
    print(f"  round trip: max bone error {worst_pos[0] * 1000:.2f} mm ({worst_pos[1]}), {worst_rot[0]:.3f} deg ({worst_rot[1]})")
    if worst_pos[0] > 0.002 or worst_rot[0] > 0.75:
        raise RuntimeError(f"round trip: exported clips differ from the solver in {os.path.basename(path)}")


def write_generated_ts():
    """Clip timing and folder attachment for the engine, from the same numbers as the clips."""

    def three(v):
        return [round(c, 5) for c in common.gltf_xyz(v)]

    table = Clips.__new__(Clips)
    frames = {
        "SeatedTyping": 120, "SeatedIdle": 240, "SeatedAlertWave": 60,
        "WalkCarryFolder": specs.WALK_FRAMES, "SprintCarryFolder": specs.SPRINT_FRAMES, "StandAtBossDesk": 240,
    }
    del table
    folder = {}
    for name, f in FOLDER.items():
        w, n, z = folder_axes(name)
        m = Matrix((three(w), three(n), three(z))).transposed()  # columns = folder X, Y, Z in Three.js space
        q = m.to_quaternion()
        folder[name] = {
            "mode": f["mode"],
            "quaternion": [round(q.x, 6), round(q.y, 6), round(q.z, 6), round(q.w, 6)],
            "handLocal": list(f["hand_local"]),
        }
    data = {
        "fps": specs.FPS,
        "clips": {n: {"duration": round(frames[n] / specs.FPS, 5)} for n in specs.CLIP_NAMES},
        "walkSpeed": specs.WALK_SPEED,
        "sprintSpeed": specs.SPRINT_SPEED,
        "folderSize": list(specs.FOLDER_SIZE),
        "folder": folder,
        "seatTopY": specs.SEAT_TOP_Y,
        "seatToTerminal": specs.SEAT_TO_TERMINAL,
        "bossDeskTopY": specs.BOSS_DESK_TOP_Y,
    }
    path = os.path.join(common.ROOT, "web", "src", "engine", "characterClips.generated.ts")
    body = json.dumps(data, indent="\t")
    with open(path, "w") as fh:
        fh.write(
            "// GENERATED by scripts/blender/build_characters.py from scripts/blender/lib/specs.py and clips.py.\n"
            "// Do not edit by hand; change the Python source and rebuild.\n"
            f"export const CHARACTER_CLIPS = {body} as const;\n\n"
            "export type CharacterClipName = keyof typeof CHARACTER_CLIPS.clips;\n"
        )
    print(f"[generated] {os.path.relpath(path, common.ROOT)}")


# --------------------------------------------------------------------------- main
def build_one(folder, out_name, only_clips):
    print(f"\n=== {folder} -> {out_name}")
    common.reset_scene(specs.FPS)
    arm, mesh, tex_dir = import_avatar(folder)
    ground_feet(arm, mesh)
    clean_weights(mesh)
    rig = Rig(arm)
    setup_materials(mesh, tex_dir, rig.rest_head[B("L", "Foot")].z)
    ctx = CharCtx(rig, rest_points(rig, mesh))
    clips = Clips(ctx)
    fit_seat(arm, mesh, clips, ctx)

    if not arm.animation_data:
        arm.animation_data_create()
    keyed = body_bones(arm)
    longest = 0
    for name in specs.CLIP_NAMES:
        if only_clips and name not in only_clips:
            continue
        fn, frames = clips.table[name]
        bake_clip(arm, rig, name, fn, frames, keyed)
        longest = max(longest, frames)
    scene = bpy.context.scene
    if scene.render.fps != specs.FPS or scene.render.fps_base != 1.0:
        raise RuntimeError(f"Scene frame rate {scene.render.fps}/{scene.render.fps_base} is not {specs.FPS}")
    scene.frame_start = 0
    scene.frame_end = longest
    scene.frame_set(0)

    bpy.ops.object.select_all(action="DESELECT")
    arm.select_set(True)
    mesh.select_set(True)
    bpy.context.view_layer.objects.active = arm
    path = common.export_character_glb(out_name)
    verify_roundtrip(path, arm, clips, [n for n in specs.CLIP_NAMES if not only_clips or n in only_clips], keyed)


def main():
    only = common.arg_value("--only")
    clip_arg = common.arg_value("--clips")
    only_clips = set(clip_arg.split(",")) if clip_arg else None
    for folder, out_name in AVATARS:
        if only and only not in out_name:
            continue
        build_one(folder, out_name, only_clips)
    write_generated_ts()


if __name__ == "__main__":
    main()
