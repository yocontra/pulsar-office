"""Turned walnut bat: one lathe-turned body, spiral leather wrap, brass pommel cap and collar.

Frame (Three.js): axis +Y, knob down. The origin is the centre of the leather grip
(grip y -0.12..+0.12, pommel end y -0.145, barrel tip y +0.632). All radii are meters.
"""
import math

import bmesh

from lib import mesh

OUTPUT = "weapon-bat.glb"

WOOD_SEG = 40
WRAP_SEG = 24
BRASS_SEG = 32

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
    """(radius, y) from inside the pommel cap, up the handle and taper, over the cupped end."""
    pts = [
        # knob flare (its lower end sits inside the brass cap)
        (0.0240, -0.1380), (0.0250, -0.1320), (0.0252, -0.1285), (0.0244, -0.1268), (0.0228, -0.1250),
        (0.0208, -0.1228), (0.0190, -0.1205), (0.0178, -0.1180), (0.0172, -0.1150),
        # handle under the leather: two rings are enough, nobody sees it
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
    """Local helper: leather strip wound in a helix; each turn laps the last with a raised edge."""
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
    walnut = mesh.pbr_mat("BatWalnut", "walnut", tint=mesh.srgb(0x58331C), rough=0.34, coat=0.28, normal_strength=0.45, max_size=256)
    leather = mesh.pbr_mat("BatLeather", "fabric", tint=mesh.srgb(0x1B1E20), rough=0.68, normal_strength=0.42, max_size=256)
    brass = mesh.pbr_mat("BatBrass", "metal", tint=mesh.srgb(0xC8A452), rough=0.24, metal=1.0, normal_strength=0.24, max_size=256)

    body = mesh.lathe("BatBody", wood_profile(), walnut, segments=WOOD_SEG, sharp=50.0)
    mesh.finish(body, bevel=0, sharp=50.0)

    # ---- leather grip: helical wrap, a rolled lower edge and a finishing band on top
    wrap = spiral_wrap("BatWrap", 0.0180, 0.0015, -0.1150, 0.1100, 11, leather)
    mesh.finish(wrap, bevel=0, sharp=60.0)
    band = mesh.lathe("BatWrapBand", [
        (0.0174, 0.1215), (0.0190, 0.1212), (0.0200, 0.1200), (0.0204, 0.1180),
        (0.0204, 0.1100), (0.0200, 0.1080), (0.0192, 0.1068), (0.0180, 0.1064),
    ], leather, segments=WRAP_SEG, sharp=60.0)
    # stitched seam line on the finishing band: one shallow groove
    seam = mesh.lathe("BatWrapSeam", [
        (0.0203, 0.1150), (0.02075, 0.1146), (0.02075, 0.1134), (0.0203, 0.1130),
    ], leather, segments=WRAP_SEG, sharp=60.0)
    roll = mesh.lathe("BatWrapRoll", [
        (0.0183, -0.1195), (0.0196, -0.1188), (0.0201, -0.1170), (0.0199, -0.1150), (0.0188, -0.1136),
        (0.0180, -0.1130),
    ], leather, segments=WRAP_SEG, sharp=60.0)
    for ob in (band, seam, roll):
        mesh.finish(ob, bevel=0, sharp=60.0)

    # ---- brass pommel cap: turned cup with a stepped base and a centre boss
    mesh.finish(mesh.lathe("BatPommel", [
        (0.0000, -0.1436), (0.0052, -0.1436), (0.0060, -0.1430), (0.0074, -0.1430), (0.0082, -0.1444),
        (0.0180, -0.1450), (0.0218, -0.1447), (0.0248, -0.1435), (0.0266, -0.1414), (0.0272, -0.1388),
        (0.0272, -0.1350), (0.0267, -0.1343), (0.0267, -0.1333), (0.0272, -0.1326), (0.0276, -0.1312),
        (0.0274, -0.1296), (0.0266, -0.1283), (0.0256, -0.1277), (0.0246, -0.1276),
    ], brass, segments=BRASS_SEG, sharp=38.0), bevel=0, sharp=38.0)

    # ---- brass collar band above the grip, engraved with turned grooves
    def cr(y, proud):
        return body_radius(y) + proud

    y0, y1 = 0.2760, 0.3040
    half = [
        (0.0004, 0.0016), (0.0012, 0.0026),                                     # chamfer
        (0.0020, 0.0031), (0.0027, 0.0036), (0.0035, 0.0038), (0.0043, 0.0036), (0.0050, 0.0031),  # half-round bead
        (0.0055, 0.0019), (0.0092, 0.0019),                                     # sunk field
        (0.0093, 0.0010), (0.0100, 0.0010),                                     # engraved groove
        (0.0104, 0.0027),                                                       # raised centre band
    ]
    steps = half + [(y1 - y0 - dy, p) for dy, p in reversed(half)]
    prof = [(cr(y0, -0.0004), y0)]
    prof += [(cr(y0 + dy, p), y0 + dy) for dy, p in steps]
    prof.append((cr(y1, -0.0004), y1))
    mesh.finish(mesh.lathe("BatCollar", prof, brass, segments=BRASS_SEG, sharp=50.0), bevel=0, sharp=50.0)

    mesh.merge_by_material("WeaponBat")
