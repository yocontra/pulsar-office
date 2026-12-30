"""QA gate for every GLB in web/public/models.

    blender -b --factory-startup --python-exit-code 1 -P scripts/blender/qa_assets.py
    blender -b --factory-startup --python-exit-code 1 -P scripts/blender/qa_assets.py -- --only refiner

For every GLB: file size, Draco state, vertex / triangle counts, bounding box in meters
(Three.js axes), required node names and the bounding envelope the engine relies on. `--trace CLIP` adds a per-frame knee /
sole table for that clip.
For the four refiners also: bone influences per vertex, the exact six clip names, loop
closure, frame-to-frame joint rotation (speed and hitch), knee flexion, foot contact height
and planted-foot slip. Exits non-zero when a check fails.
"""
import json
import math
import os
import struct
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import common, specs  # noqa: E402

MM = 1000.0

# --- Budgets -----------------------------------------------------------------------
REFINER_MAX_BYTES = 1.2 * 1024 * 1024
MODELS_MAX_BYTES = 12 * 1024 * 1024
MAX_INFLUENCES = 4

# Props: node names the engine looks up ("=" exact, "^" prefix), the Three.js-space box the
# model must stay inside (min xyz, max xyz) and the height its lowest point must sit at.
PROPS = {
    "dasher-terminal.glb": dict(names=["=CRT_Screen"], box=((-0.262, 0, -0.362), (0.262, 0.402, 0.352)), floor=0.0, tris=16000),
    "diamond-desk.glb": dict(names=["^EdgeWalnut"], box=((-1.372, 0, -1.372), (1.372, 1.335, 1.372)), floor=0.0, tris=16000),
    "office-chair.glb": dict(names=["^Chair_"], box=((-0.30, 0, -0.31), (0.30, 0.97, 0.29)), floor=0.0, tris=16000),
    "reception-desk.glb": dict(names=["=CounterTop", "=ToeKick"], box=((-1.53, 0, -0.43), (1.53, 1.09, 0.49)), floor=0.0, tris=8000),
    "severance-door.glb": dict(
        names=["=DoorLeaf", "^Vision", "^Handle", "=BadgeReaderLED"],
        box=((-0.69, 0, -0.17), (0.82, 2.44, 0.17)), floor=0.0, tris=8000,
    ),
    "boss-desk.glb": dict(names=["^WalnutBody", "^LampGlow", "^LampShade"], box=((-0.57, 0, -1.285), (0.57, 1.17, 1.285)), floor=0.0, tris=16000),
    # Weapons: origin at the grip centre (the box must contain the origin), no floor contact.
    "weapon-bat.glb": dict(names=["^WeaponBat_"], box=((-0.04, -0.15, -0.04), (0.04, 0.64, 0.04)), floor=None, tris=12000),
    "weapon-saw.glb": dict(names=["^WeaponSaw_"], box=((-0.31, -0.075, -0.02), (0.38, 0.075, 0.02)), floor=None, tris=12000),
    "weapon-gun.glb": dict(names=["^WeaponGun_"], box=((-0.018, -0.098, -0.112), (0.018, 0.047, 0.101)), floor=None, tris=16000),
    "fp-arms.glb": dict(names=["=LeftArm", "=LeftHand", "=RightArm", "=RightHand"], box=((-0.40, -0.15, -0.50), (0.40, 0.15, 0.05)), floor=None, tris=12000),
}
REFINERS = [f"refiner-{i}.glb" for i in range(8)]

# Per-clip motion limits at 30 fps. `delta` = largest joint rotation between two frames
# (degrees), `hitch` = largest change of that rotation between two frame steps (degrees per
# frame^2; a snap or pop shows here first; the gait limits sit just above the knee reversal
# at heel strike and toe-off, which is the sharpest natural event of each cycle), `speed` = authored ground speed for the slip test.
CLIP_LIMITS = {
    "SeatedTyping": dict(delta=8.0, hitch=5.0, feet="planted"),
    "SeatedIdle": dict(delta=5.0, hitch=2.5, feet="planted"),
    "SeatedAlertWave": dict(delta=16.0, hitch=8.0, feet="planted"),
    "SeatedTalking": dict(delta=12.0, hitch=7.0, feet="planted"),
    "WalkCarryFolder": dict(delta=16.0, hitch=13.0, feet="gait", speed=specs.WALK_SPEED, flight=False),
    "SprintCarryFolder": dict(delta=42.0, hitch=36.0, feet="gait", speed=specs.SPRINT_SPEED, flight=True),
    "StandAtBossDesk": dict(delta=3.0, hitch=1.5, feet="planted"),
    "StandTalking": dict(delta=12.0, hitch=7.0, feet="planted"),
    "StandCoffeeHold": dict(delta=10.0, hitch=6.0, feet="planted"),
}
# Fingers and toes are short levers that really do flick (key taps, toe-off): own limits.
DIGIT_LIMITS = dict(delta=24.0, hitch=26.0)
LOOP_CLOSURE_DEG = 0.25  # last frame against first frame
MIN_MOTION_DEG = 2.0  # a clip must really move
# Largest pelvis travel between two frames (mm): a dip or pop of the hips shows here.
# Walk: a 2 cm bob at two steps per cycle plus sway already moves the hips ~10 mm per frame.
MAX_PELVIS_STEP = {"WalkCarryFolder": 12.0, "SprintCarryFolder": 14.0}
PELVIS_STEP_DEFAULT = 3.0
MIN_KNEE_FLEX_DEG = 2.0  # never locked or hyper-extended (knee snap)
MAX_KNEE_STEP = {"WalkCarryFolder": 16.0, "SprintCarryFolder": 40.0}
KNEE_STEP_DEFAULT = 4.0
GROUND_PENETRATION_MM = 8.0  # sole below the floor
GROUND_CONTACT_MM = 12.0  # a foot with no sole vertex below this height is in the air
SLIP_CONTACT_MM = 5.0  # sole vertices below this height in two frames in a row touch the floor
GAIT_SLIP_MM = 6.0  # planted-sole drift against the moving ground, per frame
PLANTED_DRIFT_MM = 4.0  # seated / standing: sole drift across the whole clip
SEATED_FOOT_LIFT_MM = 14.0  # seated: soles stay on the carpet

failures = []


def check(ok, label, detail=""):
    if not ok:
        failures.append(f"{label}: {detail}" if detail else label)
    return "PASS" if ok else "FAIL"


def glb_json(path):
    with open(path, "rb") as fh:
        magic, _version, _length = struct.unpack("<4sII", fh.read(12))
        assert magic == b"glTF", path
        chunk_len, chunk_type = struct.unpack("<I4s", fh.read(8))
        assert chunk_type == b"JSON", path
        return json.loads(fh.read(chunk_len))


def import_glb(path):
    common.reset_scene(specs.FPS)
    bpy.ops.import_scene.gltf(filepath=path)
    objs = list(bpy.context.scene.objects)
    # The importer adds an icosphere as the custom bone shape; it is not part of the asset.
    return [o for o in objs if not (o.type == "MESH" and o.name.startswith("Icosphere"))]


def mesh_stats(objs):
    deps = bpy.context.evaluated_depsgraph_get()
    verts = tris = 0
    lo = Vector((1e9, 1e9, 1e9))
    hi = Vector((-1e9, -1e9, -1e9))
    meshes = [o for o in objs if o.type == "MESH"]
    for ob in meshes:
        ev = ob.evaluated_get(deps)
        me = ev.to_mesh()
        verts += len(me.vertices)
        tris += sum(len(p.vertices) - 2 for p in me.polygons)
        for v in me.vertices:
            p = Vector(common.gltf_xyz(ev.matrix_world @ v.co))
            lo = Vector(map(min, lo, p))
            hi = Vector(map(max, hi, p))
        ev.to_mesh_clear()
    return len(meshes), verts, tris, lo, hi


def fmt_box(lo, hi):
    axes = " ".join(f"{a}[{lo[i]:+.3f}, {hi[i]:+.3f}]" for i, a in enumerate("xyz"))
    return f"{axes}  size {hi[0] - lo[0]:.3f} x {hi[1] - lo[1]:.3f} x {hi[2] - lo[2]:.3f} m"


def draco_state(doc):
    prims = [p for m in doc.get("meshes", []) for p in m["primitives"]]
    packed = sum(1 for p in prims if "KHR_draco_mesh_compression" in p.get("extensions", {}))
    return packed, len(prims)


def common_report(name, path, doc, objs):
    size = os.path.getsize(path)
    packed, prims = draco_state(doc)
    n_mesh, verts, tris, lo, hi = mesh_stats(objs)
    print(f"\n=== {name}  {size / 1024:.1f} KB ({size} bytes)")
    print(f"    draco {packed}/{prims} primitives [{check(packed == prims and prims > 0, name + ' draco', f'{packed}/{prims}')}]")
    print(f"    meshes {n_mesh}  vertices {verts}  triangles {tris}  materials {len(doc.get('materials', []))}")
    print(f"    bbox {fmt_box(lo, hi)}")
    return size, verts, tris, lo, hi


def qa_prop(name, path, rules):
    doc = glb_json(path)
    objs = import_glb(path)
    size, verts, tris, lo, hi = common_report(name, path, doc, objs)
    node_names = [n.get("name", "") for n in doc.get("nodes", [])]
    for rule in rules["names"]:
        kind, want = rule[0], rule[1:]
        hits = [n for n in node_names if (n == want if kind == "=" else n.startswith(want))]
        shown = ", ".join(hits[:6]) + (" ..." if len(hits) > 6 else "")
        print(f"    node {'exact' if kind == '=' else 'prefix'} {want!r}: {shown or 'MISSING'} [{check(bool(hits), f'{name} node {want}', 'missing')}]")
    blo, bhi = rules["box"]
    inside = all(lo[i] >= blo[i] - 1e-3 and hi[i] <= bhi[i] + 1e-3 for i in range(3))
    print(f"    envelope [{check(inside, name + ' envelope', fmt_box(lo, hi))}]")
    if rules["floor"] is not None:
        grounded = abs(lo[1] - rules["floor"]) <= 0.002
        print(f"    rests at y = {lo[1]:+.4f} m [{check(grounded, name + ' floor contact', f'{lo[1]:+.4f}')}]")
    print(f"    triangle budget {tris}/{rules['tris']} [{check(tris <= rules['tris'], name + ' triangles', str(tris))}]")
    return dict(size=size, verts=verts, tris=tris)


# --- Characters --------------------------------------------------------------------
def quat_angle_deg(a, b):
    return math.degrees(2.0 * math.acos(min(1.0, abs(a.dot(b)))))


def rot_vec_deg(a, b):
    """Rotation a -> b as an axis * degrees vector (shortest arc)."""
    d = a.conjugated() @ b
    if d.w < 0:
        d.negate()
    axis, ang = d.to_axis_angle()
    return Vector(axis) * math.degrees(ang)


def knee_flex_deg(arm, side):
    mw = arm.matrix_world
    hip, knee, ankle = (mw @ arm.pose.bones[f"Bip01 {side} {part}"].head for part in ("Thigh", "Calf", "Foot"))
    return 180.0 - math.degrees((hip - knee).angle(ankle - knee))


def foot_vertex_sets(body):
    sets = {}
    for side in ("L", "R"):
        idx = {g.index for g in body.vertex_groups if g.name in (f"Bip01 {side} Foot", f"Bip01 {side} Toe0")}
        sets[side] = [v.index for v in body.data.vertices if sum(g.weight for g in v.groups if g.group in idx) >= 0.6]
    return sets


def sample_clip(arm, body, action, frames, feet):
    scene = bpy.context.scene
    for tr in arm.animation_data.nla_tracks:
        tr.mute = True
    arm.animation_data.action = action
    if action.slots:
        arm.animation_data.action_slot = action.slots[0]
    bones = list(arm.pose.bones)
    out = dict(rot=[], pelvis=[], knee=[], feet=[])
    for f in range(frames + 1):
        scene.frame_set(f)
        deps = bpy.context.evaluated_depsgraph_get()
        out["rot"].append([pb.matrix_basis.to_quaternion() for pb in bones])
        out["pelvis"].append((arm.matrix_world @ arm.pose.bones["Bip01 Pelvis"].head).copy())
        out["knee"].append({s: knee_flex_deg(arm, s) for s in ("L", "R")})
        ev = body.evaluated_get(deps)
        me = ev.to_mesh()
        mw = ev.matrix_world
        out["feet"].append({s: [(mw @ me.vertices[i].co).copy() for i in feet[s]] for s in ("L", "R")})
        ev.to_mesh_clear()
    out["bones"] = [pb.name for pb in bones]
    return out


def is_digit(bone):
    return "Finger" in bone or "Toe" in bone


def trace_clip(name, data, n):
    """Per-frame table for gait debugging (--trace CLIP)."""
    feet = data["feet"]
    print(f"      trace {name}: frame | pelvis left/fwd/up mm | knee L/R deg | lowest sole L/R mm | vertices below 12 mm L/R")
    for f in range(n + 1):
        low = {s: min(p.z for p in feet[f][s]) * MM for s in ("L", "R")}
        cnt = {s: sum(1 for p in feet[f][s] if p.z * MM < GROUND_CONTACT_MM) for s in ("L", "R")}
        k = data["knee"][f]
        pv = data["pelvis"][f]
        print(f"        f{f:03d} | {pv.x * MM:+6.1f} {-pv.y * MM:+6.1f} {pv.z * MM:7.1f} | {k['L']:6.1f} {k['R']:6.1f} | {low['L']:+7.1f} {low['R']:+7.1f} | {cnt['L']:4d} {cnt['R']:4d}")


def analyse_clip(tag, name, data, frames):
    lim = CLIP_LIMITS[name]
    rot, bones = data["rot"], data["bones"]
    n = frames  # frame n repeats frame 0, so the cycle has n steps
    worst_delta = (0.0, "", 0)
    worst_hitch = (0.0, "", 0)
    digit_delta = (0.0, "", 0)
    digit_hitch = (0.0, "", 0)
    travel = 0.0
    closure = max(quat_angle_deg(rot[0][b], rot[n][b]) for b in range(len(bones)))
    for b, bone in enumerate(bones):
        steps = [rot_vec_deg(rot[f][b], rot[f + 1][b]) for f in range(n)]
        total = sum(s.length for s in steps)
        travel = max(travel, total)
        digit = is_digit(bone)
        for f in range(n):
            hitch = (steps[(f + 1) % n] - steps[f]).length
            if digit:
                if steps[f].length > digit_delta[0]:
                    digit_delta = (steps[f].length, bone, f)
                if hitch > digit_hitch[0]:
                    digit_hitch = (hitch, bone, f + 1)
                continue
            if steps[f].length > worst_delta[0]:
                worst_delta = (steps[f].length, bone, f)
            if hitch > worst_hitch[0]:
                worst_hitch = (hitch, bone, f + 1)
    pel = data["pelvis"]
    pel_step = max((pel[f + 1] - pel[f]).length for f in range(n)) * MM
    pel_close = (pel[n] - pel[0]).length * MM

    knees = [k[s] for k in data["knee"] for s in ("L", "R")]
    knee_min = min(knees)
    knee_step, knee_at = max((abs(data["knee"][f + 1][s] - data["knee"][f][s]), f"{s} @ f{f}") for f in range(n) for s in ("L", "R"))
    knee_step_max = MAX_KNEE_STEP.get(name, KNEE_STEP_DEFAULT)

    print(f"    clip {name}: {frames} frames ({frames / specs.FPS:.2f} s)")
    print(f"      joint delta max {worst_delta[0]:6.2f} deg/frame ({worst_delta[1]} @ f{worst_delta[2]}), limit {lim['delta']:.1f} "
          f"[{check(worst_delta[0] <= lim['delta'], f'{tag} {name} joint delta', f'{worst_delta[0]:.2f}')}]")
    print(f"      joint hitch max {worst_hitch[0]:6.2f} deg/frame^2 ({worst_hitch[1]} @ f{worst_hitch[2]}), limit {lim['hitch']:.1f} "
          f"[{check(worst_hitch[0] <= lim['hitch'], f'{tag} {name} joint hitch', f'{worst_hitch[0]:.2f}')}]")
    digits_ok = digit_delta[0] <= DIGIT_LIMITS["delta"] and digit_hitch[0] <= DIGIT_LIMITS["hitch"]
    print(f"      fingers/toes delta max {digit_delta[0]:6.2f} deg/frame ({digit_delta[1]} @ f{digit_delta[2]}), hitch {digit_hitch[0]:.2f} ({digit_hitch[1]} @ f{digit_hitch[2]}), "
          f"limits {DIGIT_LIMITS['delta']:.0f} / {DIGIT_LIMITS['hitch']:.0f} [{check(digits_ok, f'{tag} {name} finger/toe delta', f'{digit_delta[0]:.2f} / {digit_hitch[0]:.2f}')}]")
    if name in (common.arg_value("--trace") or "").split(","):
        trace_clip(name, data, n)
    print(f"      loop closure {closure:.3f} deg, pelvis {pel_close:.2f} mm [{check(closure <= LOOP_CLOSURE_DEG and pel_close <= 0.5, f'{tag} {name} loop closure', f'{closure:.3f} deg')}]"
          f"   motion {travel:.0f} deg total on the busiest joint [{check(travel >= MIN_MOTION_DEG, f'{tag} {name} has motion', f'{travel:.2f}')}]")
    pel_max = MAX_PELVIS_STEP.get(name, PELVIS_STEP_DEFAULT)
    print(f"      pelvis step max {pel_step:.1f} mm/frame, limit {pel_max:.0f} [{check(pel_step <= pel_max, f'{tag} {name} pelvis step', f'{pel_step:.2f} mm')}]   knee flexion min {knee_min:.1f} deg "
          f"[{check(knee_min >= MIN_KNEE_FLEX_DEG, f'{tag} {name} knee lock', f'{knee_min:.2f}')}], "
          f"max change {knee_step:.1f} deg/frame ({knee_at}), limit {knee_step_max:.0f} [{check(knee_step <= knee_step_max, f'{tag} {name} knee snap', f'{knee_step:.2f}')}]")

    feet = data["feet"]
    lowest = {s: [min(p.z for p in feet[f][s]) * MM for f in range(n + 1)] for s in ("L", "R")}
    floor_min = min(min(lowest["L"]), min(lowest["R"]))
    result = dict(delta=worst_delta[0], hitch=worst_hitch[0], knee_min=knee_min, floor_min=floor_min)
    pen_ok = floor_min >= -GROUND_PENETRATION_MM
    if lim["feet"] == "gait":
        step = lim["speed"] / specs.FPS  # the ground passes under an in-place cycle at this rate
        slips = []
        stance = {"L": 0, "R": 0}
        for s in ("L", "R"):
            for f in range(n):
                a, b = feet[f][s], feet[f + 1][s]
                planted = [i for i in range(len(a)) if a[i].z * MM < SLIP_CONTACT_MM and b[i].z * MM < SLIP_CONTACT_MM]
                if len(planted) < 3:
                    continue
                stance[s] += 1
                # Character faces -Y in Blender, so a planted sole travels +Y by `step` each frame.
                dx = sum(b[i].x - a[i].x for i in planted) / len(planted)
                dy = sum(b[i].y - a[i].y for i in planted) / len(planted)
                slips.append((math.hypot(dx, dy - step) * MM, s, f))
        slip_max = max(slips) if slips else (float("nan"), "-", 0)
        slip_mean = sum(s[0] for s in slips) / len(slips) if slips else float("nan")
        airborne = sum(1 for f in range(n) if min(lowest["L"][f], lowest["R"][f]) > GROUND_CONTACT_MM)
        contact_ok = all(min(lowest[s]) <= GROUND_CONTACT_MM for s in ("L", "R")) and (lim["flight"] or airborne == 0)
        print(f"      foot contact Z: lowest sole L {min(lowest['L']):+.1f} mm, R {min(lowest['R']):+.1f} mm, floor penetration limit -{GROUND_PENETRATION_MM:.0f} mm "
              f"[{check(pen_ok, f'{tag} {name} floor penetration', f'{floor_min:.1f} mm')}]; stance frames L {stance['L']} R {stance['R']}, airborne frames {airborne} "
              f"[{check(contact_ok, f'{tag} {name} foot contact', f'airborne {airborne}')}]")
        slip_ok = bool(slips) and slip_max[0] <= GAIT_SLIP_MM
        print(f"      foot slip at {lim['speed']} m/s ({step * MM:.1f} mm/frame ground travel): max {slip_max[0]:.2f} mm/frame ({slip_max[1]} @ f{slip_max[2]}), "
              f"mean {slip_mean:.2f} mm/frame, limit {GAIT_SLIP_MM:.0f} [{check(slip_ok, f'{tag} {name} foot slip', f'{slip_max[0]:.2f} mm/frame')}]")
        result.update(slip_max=slip_max[0], slip_mean=slip_mean)
    else:
        drift = 0.0
        for s in ("L", "R"):
            ref = feet[0][s]
            sole = [i for i in range(len(ref)) if ref[i].z * MM < GROUND_CONTACT_MM]
            for f in range(n + 1):
                drift = max([drift] + [(feet[f][s][i] - ref[i]).length * MM for i in sole])
        lift = max(max(lowest["L"]), max(lowest["R"]))
        print(f"      feet: lowest sole {floor_min:+.1f} .. {lift:+.1f} mm [{check(pen_ok and lift <= SEATED_FOOT_LIFT_MM, f'{tag} {name} feet on floor', f'{floor_min:.1f}..{lift:.1f} mm')}], "
              f"planted-sole drift {drift:.2f} mm over the clip, limit {PLANTED_DRIFT_MM:.0f} [{check(drift <= PLANTED_DRIFT_MM, f'{tag} {name} foot slip', f'{drift:.2f} mm')}]")
        result.update(slip_max=drift)
    return result


def qa_refiner(name, path):
    doc = glb_json(path)
    objs = import_glb(path)
    rig = next(o for o in objs if o.type == "ARMATURE")
    rig.data.pose_position = "REST"  # counts and bounds describe the bind pose, not a clip frame
    size, verts, tris, lo, hi = common_report(name, path, doc, objs)
    rig.data.pose_position = "POSE"
    print(f"    size budget {size / 1024:.1f} / {REFINER_MAX_BYTES / 1024:.0f} KB [{check(size < REFINER_MAX_BYTES, name + ' size', str(size))}]")
    print(f"    stands at y = {lo[1]:+.4f} m, height {hi[1] - lo[1]:.3f} m [{check(abs(lo[1]) <= 0.004, name + ' feet on floor at rest', f'{lo[1]:+.4f}')}]")

    prims = [p for m in doc["meshes"] for p in m["primitives"]]
    extra_sets = sorted({a for p in prims for a in p["attributes"] if a.startswith(("JOINTS_", "WEIGHTS_")) and not a.endswith("_0")})
    morphs = sum(1 for p in prims if p.get("targets"))
    body = max((o for o in objs if o.type == "MESH"), key=lambda o: len(o.data.vertices))
    arm = next(o for o in objs if o.type == "ARMATURE")
    counts = [sum(1 for g in v.groups if g.weight > 1e-5) for v in body.data.vertices]
    sums = [sum(g.weight for g in v.groups) for v in body.data.vertices]
    max_inf = max(counts)
    norm_err = max(abs(s - 1.0) for s in sums)
    hist = {k: counts.count(k) for k in sorted(set(counts))}
    ok = max_inf <= MAX_INFLUENCES and not extra_sets
    print(f"    skin: {len(arm.data.bones)} bones, max influences per vertex {max_inf} (histogram {hist}), extra joint sets {extra_sets or 'none'}, "
          f"weight sum error {norm_err:.4f} [{check(ok and norm_err < 0.02, name + ' influences', f'max {max_inf}, sets {extra_sets}, err {norm_err:.4f}')}]")
    print(f"    morph targets {morphs} [{check(morphs == 0, name + ' morph targets', str(morphs))}]")
    print(f"    jaw bone 'Bip01 MJaw' [{check('Bip01 MJaw' in arm.data.bones, name + ' jaw bone')}]")
    for m in doc.get("materials", []):
        pbr = m.get("pbrMetallicRoughness", {})
        print(f"      material {m.get('name', '?'):34s} roughness {pbr.get('roughnessFactor', 1.0):.2f} metallic {pbr.get('metallicFactor', 1.0):.2f} alpha {m.get('alphaMode', 'OPAQUE')}")

    clip_names = [a.get("name", "") for a in doc.get("animations", [])]
    exact = sorted(clip_names) == sorted(specs.CLIP_NAMES)
    print(f"    clips {clip_names} [{check(exact, name + ' clip names', str(clip_names))}]")
    feet = foot_vertex_sets(body)
    metrics = {}
    for clip in specs.CLIP_NAMES:
        action = next((a for a in bpy.data.actions if a.name == clip or a.name.split(".")[0] == clip or a.name.startswith(clip + "_")), None)
        if action is None:
            check(False, f"{name} {clip}", "action missing after import")
            continue
        frames = specs.CLIP_FRAMES[clip]
        span = action.frame_range[1] - action.frame_range[0]
        check(abs(span - frames) < 0.01, f"{name} {clip} length", f"{span} frames, expected {frames}")
        metrics[clip] = analyse_clip(name, clip, sample_clip(arm, body, action, frames, feet), frames)
    return dict(size=size, verts=verts, tris=tris, max_inf=max_inf, clips=metrics)


def main():
    only = common.arg_value("--only")
    report = {}
    for name in list(PROPS) + REFINERS:
        if only and only not in name:
            continue
        path = os.path.join(common.MODELS_DIR, name)
        if not os.path.exists(path):
            print(f"\n=== {name}  MISSING")
            check(False, name, "file missing")
            continue
        report[name] = qa_refiner(name, path) if name in REFINERS else qa_prop(name, path, PROPS[name])

    known = set(PROPS) | set(REFINERS)
    on_disk = sorted(f for f in os.listdir(common.MODELS_DIR) if f.endswith(".glb"))
    total = sum(os.path.getsize(os.path.join(common.MODELS_DIR, f)) for f in on_disk)
    print("\n=== Summary")
    print(f"    {'file':24s} {'KB':>8s} {'vertices':>9s} {'triangles':>10s}")
    for name, r in report.items():
        print(f"    {name:24s} {r['size'] / 1024:8.1f} {r['verts']:9d} {r['tris']:10d}")
    for name in REFINERS:
        r = report.get(name)
        if not r:
            continue
        for clip, m in r["clips"].items():
            print(f"    {name} {clip:18s} joint delta {m['delta']:6.2f} deg  hitch {m['hitch']:6.2f}  knee min {m['knee_min']:5.1f} deg  "
                  f"foot slip {m['slip_max']:.2f} mm  lowest sole {m['floor_min']:+.1f} mm")
    if not only:
        stray = [f for f in on_disk if f not in known]
        print(f"    unknown GLBs: {stray or 'none'} [{check(not stray, 'unknown GLBs', str(stray))}]")
        print(f"    web/public/models total {total / 1024 / 1024:.2f} MB of {MODELS_MAX_BYTES / 1024 / 1024:.0f} MB "
              f"[{check(total < MODELS_MAX_BYTES, 'models total size', str(total))}]")
    if failures:
        print(f"\nQA FAILED ({len(failures)}):")
        for f in failures:
            print("  - " + f)
        raise SystemExit(1)
    print("\nQA PASSED")


main()
