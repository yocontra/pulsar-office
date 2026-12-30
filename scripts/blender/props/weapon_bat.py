"""Turned ash bat: one lathe-turned body with a rounded knob and a spiral wrap of worn grip tape.

Frame (Three.js): axis +Y, knob down. The origin is the centre of the tape grip
(grip y -0.12..+0.12, pommel end y -0.145, barrel tip y +0.632). All radii are meters.
"""
import math

import bmesh

from lib import mesh

OUTPUT = "weapon-bat.glb"

WOOD_SEG = 40
WRAP_SEG = 24

# (y, radius) keys of the turned body above the grip; a monotone spline runs through them.
TAPER = [
    (0.100, 0.0170), (0.150, 0.0172), (0.210, 0.0181), (0.270, 0.0198), (0.330, 0.0229),
    (0.390, 0.0275), (0.450, 0.0322), (0.505, 0.0351), (0.550, 0.0360), (0.594, 0.0357),
]
TIP_Y = 0.632
END_R = 0.0135          # radius of the rounded barrel end
CUP_R = 0.0200          # radius of the cupped recess
CUP_DEPTH = 0.0055


def pchip(keys, x):
    """Monotone cubic through (x, y) keys (no overshoot, so the taper never bulges)."""
    n = len(keys)
    xs = [k[0] for k in keys]
    ys = [k[1] for k in keys]
    d = [(ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) for i in range(n - 1)]
    m = [d[0]] + [0.0 if d[i - 1] * d[i] <= 0 else 2.0 / (1.0 / d[i - 1] + 1.0 / d[i]) for i in range(1, n - 1)] + [d[-1]]
    x = min(max(x, xs[0]), xs[-1])
    i = max(j for j in range(n - 1) if xs[j] <= x)
    h = xs[i + 1] - xs[i]
    t = (x - xs[i]) / h
    return ((2 * t ** 3 - 3 * t ** 2 + 1) * ys[i] + (t ** 3 - 2 * t ** 2 + t) * h * m[i]
            + (-2 * t ** 3 + 3 * t ** 2) * ys[i + 1] + (t ** 3 - t ** 2) * h * m[i + 1])


def body_radius(y):
    return pchip(TAPER, y)


def wood_profile():
    """(radius, y) from the middle of the knob, up the handle and taper, over the cupped end."""
    pts = [
        # knob: a flat end with a soft edge
        (0.0, -0.1450), (0.0120, -0.1450), (0.0190, -0.1444), (0.0232, -0.1424), (0.0252, -0.1390), (0.0256, -0.1345),
        (0.0248, -0.1300), (0.0232, -0.1262),
        (0.0208, -0.1228), (0.0190, -0.1205), (0.0178, -0.1180), (0.0172, -0.1150),
        # handle under the tape: two rings are enough, nobody sees it
        (0.0170, -0.1000), (0.0170, 0.1000),
    ]
    y = 0.125
    while y < 0.5941:
        pts.append((body_radius(y), y))
        y += 0.0391
    pts.append((body_radius(0.594), 0.594))
    # rounded end
    r_end = body_radius(0.594)
    cy = TIP_Y - END_R
    cx = r_end - END_R
    for k in range(1, 7):
        a = math.radians(90.0 * k / 6)
        pts.append((cx + END_R * math.cos(a), cy + END_R * math.sin(a)))
    # rim roll-over into the cupped recess
    pts.append((CUP_R + 0.0008, TIP_Y - 0.0002))
    for r in (CUP_R - 0.0006, 0.0178, 0.0135, 0.0075):
        t = r / CUP_R
        pts.append((r, TIP_Y - CUP_DEPTH * (1.0 - t * t) ** 0.8))
    pts.append((0.0, TIP_Y - CUP_DEPTH))
    return pts


def spiral_wrap(name, r_base, rib_h, y0, y1, turns, material, seg=WRAP_SEG):
    """Local helper: tape strip wound in a helix; each turn laps the last with a raised edge."""
    ts = (0.0, 0.09, 0.24, 0.70)     # position inside one turn
    fs = (0.0, 0.88, 1.0, 0.36)      # rib height there (lap step, crown, slope down)
    per = len(ts)
    pitch = (y1 - y0) / turns
    bm = bmesh.new()
    rows = {}
    for m in range(-per, (turns + 1) * per + 1):
        n, k = divmod(m, per)
        row = []
        for i in range(seg):
            th = math.tau * i / seg
            y = min(max(y0 + (n + ts[k]) * pitch + pitch * i / seg, y0), y1)
            r = r_base + rib_h * fs[k]
            row.append(bm.verts.new((r * math.cos(th), r * math.sin(th), y)))
        rows[m] = row
    for m in range(-per, (turns + 1) * per):
        for i in range(seg):
            if i < seg - 1:
                quad = (rows[m][i], rows[m][i + 1], rows[m + 1][i + 1], rows[m + 1][i])
            elif m + per + 1 in rows:
                quad = (rows[m][i], rows[m + per][0], rows[m + per + 1][0], rows[m + 1][i])
            else:
                continue
            zs = [v.co.z for v in quad]
            if max(zs) - min(zs) < 1e-6:
                continue  # fully clamped past an end: zero area
            bm.faces.new(quad)
    # An open sleeve has no inside for recalc_face_normals to find: turn every face outward here.
    ob = mesh.obj_from_bmesh(name, bm, material)
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    inward = [f for f in bm.faces if f.normal.x * f.calc_center_median().x + f.normal.y * f.calc_center_median().y < 0]
    if inward:
        bmesh.ops.reverse_faces(bm, faces=inward)
    bm.to_mesh(ob.data)
    bm.free()
    return ob


def build():
    ash = mesh.pbr_mat("BatAsh", "walnut", tint=mesh.srgb(0xB48A58), rough=0.42, coat=0.2, normal_strength=0.45, max_size=256)
    tape = mesh.pbr_mat("BatTape", "fabric", tint=mesh.srgb(0x1B1E20), rough=0.68, normal_strength=0.42, max_size=256)

    body = mesh.lathe("BatBody", wood_profile(), ash, segments=WOOD_SEG, sharp=50.0)
    mesh.finish(body, bevel=0, sharp=50.0)

    # ---- tape grip: helical wrap, a rolled lower edge and a finishing band on top
    wrap = spiral_wrap("BatWrap", 0.0180, 0.0015, -0.1150, 0.1100, 11, tape)
    mesh.finish(wrap, bevel=0, sharp=60.0)
    band = mesh.lathe("BatWrapBand", [
        (0.0174, 0.1215), (0.0190, 0.1212), (0.0200, 0.1200), (0.0204, 0.1180),
        (0.0204, 0.1100), (0.0200, 0.1080), (0.0192, 0.1068), (0.0180, 0.1064),
    ], tape, segments=WRAP_SEG, sharp=60.0)
    # stitched seam line on the finishing band: one shallow groove
    seam = mesh.lathe("BatWrapSeam", [
        (0.0203, 0.1150), (0.02075, 0.1146), (0.02075, 0.1134), (0.0203, 0.1130),
    ], tape, segments=WRAP_SEG, sharp=60.0)
    roll = mesh.lathe("BatWrapRoll", [
        (0.0183, -0.1195), (0.0196, -0.1188), (0.0201, -0.1170), (0.0199, -0.1150), (0.0188, -0.1136),
        (0.0180, -0.1130),
    ], tape, segments=WRAP_SEG, sharp=60.0)
    for ob in (band, seam, roll):
        mesh.finish(ob, bevel=0, sharp=60.0)

    mesh.merge_by_material("WeaponBat")
