"""Bake Rocketbox motion capture clips (MIT) into one small file that every character shares.

blender -b --factory-startup -P scripts/blender/bake_motion.py -- <folder with the .fbx files> web/public/models/motion.bin

The library's clips and the characters use the same Bip01 skeleton and are imported with the same settings, so the
local bone rotations fit without a retarget. Only the pelvis needs the turn from Z-up to Y-up.
Source: https://github.com/microsoft/Microsoft-Rocketbox, Assets/Animations.
"""
import json
import math
import os
import struct
import sys

import bpy
from mathutils import Matrix, Quaternion, Vector

SRC, OUT = sys.argv[sys.argv.index("--") + 1:][:2]
YUP = Matrix.Rotation(-math.pi / 2, 3, "X")
# name, file, keys per second, wanted loop length in seconds (0 = the full clip, which already loops)
CLIPS = [
    ("walk", "walk_neutral", 30, 0),
    ("run", "run_neutral", 30, 0),
    ("stand", "idle_neutral_01", 8, 14),
    ("talk", "gestic_talk_neutral_01", 10, 12),
    ("cup", "drink_idle", 8, 12),
    ("sit", "sit_table_idle_neutral_01", 8, 16),
]
SKIP = ("Nub", "Eye", "Jaw", "Mouth", "Lip", "Cheek", "Tongue", "Nose", "Brow", "Footsteps", "Ponytail", "Forehead", "Bone", "Prop")


def bake(sex, name, stem, rate, want):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=os.path.join(SRC, f"{sex}_{stem}.fbx"), use_manual_orientation=False,
                             automatic_bone_orientation=False, ignore_leaf_bones=False)
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    first, last = max((a.frame_range for a in bpy.data.actions), key=lambda r: r[1] - r[0])
    fps = bpy.context.scene.render.fps
    bones = [b for b in arm.pose.bones if b.name.startswith("Bip01") and not any(s in b.name for s in SKIP)]
    total = (last - first) / fps
    n = round(total * rate)

    def sample(i):
        t = first + (last - first) * i / n
        bpy.context.scene.frame_set(int(t), subframe=t - int(t))
        out = {}
        for b in bones:
            if b.parent:
                q = (b.parent.matrix.inverted() @ b.matrix).to_quaternion()
            else:
                q = (YUP @ (arm.matrix_world @ b.matrix).to_3x3().normalized()).to_quaternion()
            out[b.name] = q
        at = lambda k: YUP @ (arm.matrix_world @ arm.pose.bones[k].head)
        return out, at("Bip01 Pelvis"), at("Bip01 L Foot"), at("Bip01 R Foot")

    keys = [sample(i) for i in range(n + 1)]
    rots = {b.name: [k[0][b.name] for k in keys] for b in bones}
    hips = [k[1].copy() for k in keys]
    travel = hips[-1].z - hips[0].z
    if abs(travel) > 0.3:
        for i, p in enumerate(hips):
            p.z -= hips[0].z * 0 + travel * i / n
        # The loop starts when the left heel lands: the ankle is then farthest in front of the hips.
        lead = [keys[i][2].z - keys[i][1].z for i in range(n)]
        s = lead.index(max(lead))
        rots = {k: [v[(i + s) % n] for i in range(n)] for k, v in rots.items()}
        hips = [hips[(i + s) % n] for i in range(n)]
    else:
        travel = 0.0
        m = round(want * rate) if want and want < total * 0.9 else n
        s, fade = 0, 0
        if m < n:
            # Cut where the pose comes back to itself, and blend the rest of the difference away.
            fade = round(rate * 1.2)
            major = [b for b in rots if any(w in b for w in ("Spine", "Arm", "Forearm", "Neck", "Head", "Thigh"))]
            cost = lambda a: sum(rots[b][a].rotation_difference(rots[b][a + m]).angle for b in major)
            s = min(range(fade, n - m), key=cost)
        def cut(v, mix):
            out = []
            for i in range(m):
                x = v[s + i]
                if i >= m - fade and fade:
                    u = (i - (m - fade)) / fade
                    x = mix(x, v[s + i - m], u * u * (3 - 2 * u))
                out.append(x)
            return out
        rots = {k: cut(v, lambda a, b, u: a.slerp(b if a.dot(b) > 0 else -b, u)) for k, v in rots.items()}
        hips = cut(hips, lambda a, b, u: a.lerp(b, u))
        n = m
    base = Vector((sum(p.x for p in hips) / n, 0, sum(p.z for p in hips) / n))
    leg = sum((arm.matrix_world.to_scale().x * arm.data.bones[f"Bip01 L {k}"].length) for k in ("Thigh", "Calf"))
    tracks = []
    for b, qs in rots.items():
        for i in range(1, n):
            if qs[i].dot(qs[i - 1]) < 0:
                qs[i] = -qs[i]
        # Finger noise of a few degrees costs a third of the file and nobody sees it, except in talking hands.
        limit = 0.012 if name == "talk" or "Finger" not in b else 0.2
        still = max(qs[0].rotation_difference(q).angle for q in qs) < limit
        tracks.append((b, qs[:1] if still else qs))
    print(f"@@ {sex}_{name}: {n} keys at {rate}/s, speed {travel * rate / n:.3f} m/s, moving {sum(len(q) > 1 for _, q in tracks)}/{len(tracks)}, hips {hips[0].y:.3f}, leg {leg:.3f}")
    return {"name": f"{sex}_{name}", "rate": rate, "keys": n, "speed": round(travel * rate / n, 4), "leg": round(leg, 4),
            "bones": [[b, len(q) > 1] for b, q in tracks]}, [q for _, q in tracks], [p - base for p in hips]


head, body = [], bytearray()
for sex in ("m", "f"):
    for spec in CLIPS:
        info, qs, hips = bake(sex, *spec)
        info["at"] = len(body)
        for track in qs:
            for q in track:
                q = q.normalized()
                body += struct.pack("<4h", *(round(v * 32767) for v in (q.x, q.y, q.z, q.w)))
        for p in hips:
            body += struct.pack("<3h", *(round(v * 10000) for v in p))
        head.append(info)
text = json.dumps({"clips": head}, separators=(",", ":")).encode()
text += b" " * (-len(text) % 4)
with open(OUT, "wb") as f:
    f.write(b"MOT1" + struct.pack("<I", len(text)) + text + body)
print("@@ bytes", os.path.getsize(OUT))
