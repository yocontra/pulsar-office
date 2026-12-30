"""dasher-terminal.glb: Data General Dasher D2 style CRT terminal (the MDR terminal).

Three.js frame: origin on the desk under the CRT centre, screen and keyboard face +Z, +Y up.
Authoring is in Blender world (x, -z, y); `T()` converts engine numbers.

Parts (merged per material at the end, `CRT_Screen` kept separate for the engine shader):
  blue wedge chassis with three key wells, 114 sculpted keycaps + contoured spacebar,
  status LED bar, turntable tilt pedestal, cream CRT housing whose skin runs forward into a
  glare hood, slate bezel ring with a flared recess, convex glass, blue rear shell with
  louvre slots, rear connector panel with a D-sub socket and cord gland, aluminium badge,
  power rocker.
"""
import math

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

from lib import mesh, specs
from lib.mesh import T

OUTPUT = "dasher-terminal.glb"

# ------------------------------------------------------------------ dimensions (Three.js m)
SCREEN_W, SCREEN_H, SCREEN_Y = 0.32, 0.24, 0.235
SCREEN_R = 0.018  # glass corner radius
ZR = 0.090  # glass rim plane
BULGE = 0.012  # glass centre proud of its rim
Z_FASCIA = 0.128  # cream front face of the housing
Z_BEZEL = 0.1375  # front plane of the slate bezel ring
EYE = (0.0, SCREEN_Y + 0.30, ZR + BULGE + 0.65)  # seated user's eye (for the occlusion check)

HOUSING_HW = 0.250
HOUSING_Y0, HOUSING_Y1 = 0.086, 0.392
CHASSIS_HW = 0.255
CHASSIS_FRONT, CHASSIS_BACK = 0.330, -0.205
PLINTH_TOP = 0.050
CHASSIS_BOTTOM = 0.006

P = 0.018  # key pitch
KEY_GAP = 0.0022
SLOPE = math.radians(10.0)  # keyboard deck slope
WELL_DEPTH = 0.004  # chassis surface above the key-well floor
HOME_Z = specs.KEY_HOME_ROW_Z  # 0.232
HOME_TOP = specs.KEY_HOME_ROW_TOP_Y  # 0.066 = top rim of the home-row caps
# (height above the well floor, top tilt toward the user in degrees) per row, front to back
ROWS = {"space": (-2, 0.0096, -7.0), "bottom": (-1, 0.0090, -4.0), "home": (0, 0.0085, 0.0),
        "qwerty": (1, 0.0090, 3.0), "num": (2, 0.0100, 6.0), "fn": (3.35, 0.0100, 7.0)}
MAIN_HALF_U = 7.25  # main block is 14.5 key units wide, centred on x = 0
PAD_GAP_U = 0.8
PAD_COLS = 4


# ------------------------------------------------------------------ local helpers
def _smooth(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3.0 - 2.0 * t)


def _outline(hw, hh, radii, inset=0.0, corner_steps=4, side_pts=(3, 2), center=(0.0, 0.0)):
    """CCW rounded rectangle; radii = (+x+y, -x+y, -x-y, +x-y). Same point count for any inset."""
    hw -= inset
    hh -= inset
    arcs = []
    for (sx, sy, a0), r in zip(((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)), radii):
        r = max(r - inset, 0.0008)
        cx, cy = sx * (hw - r), sy * (hh - r)
        arcs.append([(cx + r * math.cos(math.radians(a0 + 90.0 * i / corner_steps)),
                      cy + r * math.sin(math.radians(a0 + 90.0 * i / corner_steps)))
                     for i in range(corner_steps + 1)])
    pts = []
    for k in range(4):
        pts += arcs[k]
        a, b = arcs[k][-1], arcs[(k + 1) % 4][0]
        n = side_pts[0] if k % 2 == 0 else side_pts[1]
        for i in range(1, n + 1):
            t = i / (n + 1)
            pts.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return [(x + center[0], y + center[1]) for x, y in pts]


def _ring(hw, y0, y1, r, z, inset=0.0, **kw):
    """Rounded-rect loop facing the user at depth z (number or function of y), Blender coords."""
    pts = _outline(hw, (y1 - y0) / 2, (r, r, r, r), inset=inset, center=(0.0, (y0 + y1) / 2), **kw)
    return [T(x, y, z(y) if callable(z) else z) for x, y in pts]


def _skin(name, loops, material, cap_first=False, cap_last=False, fan_last=None, front=None):
    """Quad bands between closed loops of equal length; optional n-gon caps or a centre fan."""
    bm = bmesh.new()
    vl = [[bm.verts.new(p) for p in loop] for loop in loops]
    n = len(vl[0])
    for a, b in zip(vl, vl[1:]):
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((a[i], a[j], b[j], b[i]))
    if cap_first:
        bm.faces.new(list(reversed(vl[0])))
    if cap_last:
        bm.faces.new(vl[-1])
    if fan_last is not None:
        c = bm.verts.new(fan_last)
        for i in range(n):
            bm.faces.new((vl[-1][i], vl[-1][(i + 1) % n], c))
    ob = mesh.obj_from_bmesh(name, bm, material)
    if front is not None:
        _face_toward(ob, Vector(front))
    return ob


def _face_toward(ob, d):
    """Flip the whole (consistently wound) mesh if its extreme face along d looks away from d."""
    me = ob.data
    far = max(me.polygons, key=lambda p: p.center.dot(d))
    if far.normal.dot(d) < 0:
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
        bm.to_mesh(me)
        bm.free()
        me.update()
    return ob


def _round_poly(points, radii, steps=4):
    """Closed 2D polygon with each corner replaced by an arc (radius 0 keeps it sharp)."""
    out = []
    n = len(points)
    for i in range(n):
        a, b, c = Vector(points[i - 1]), Vector(points[i]), Vector(points[(i + 1) % n])
        r = radii[i]
        d1, d2 = (b - a).normalized(), (c - b).normalized()
        theta = d1.angle(d2)
        if r <= 0 or theta < 1e-4:
            out.append((b.x, b.y))
            continue
        t = r * math.tan(theta * 0.5)
        centre = b + (d2 - d1).normalized() * (r / math.cos(theta * 0.5))
        a0 = math.atan2((b - d1 * t - centre).y, (b - d1 * t - centre).x)
        a1 = math.atan2((b + d2 * t - centre).y, (b + d2 * t - centre).x)
        da = (a1 - a0 + math.pi) % math.tau - math.pi
        for k in range(steps + 1):
            ang = a0 + da * k / steps
            out.append((centre.x + r * math.cos(ang), centre.y + r * math.sin(ang)))
    return out


def _flat(name, outline, w, material):
    """Single n-gon at local height w (a well floor plate, seen only from above)."""
    bm = bmesh.new()
    bm.faces.new([bm.verts.new((x, y, w)) for x, y in outline])
    ob = mesh.obj_from_bmesh(name, bm, material, smooth=False)
    return _face_toward(ob, Vector((0, 0, 1)))


def _block(name, size, loc, material):
    """Unbevelled box with flat faces (mesh.box leaves bevel=0 boxes smooth-shaded)."""
    return mesh.finish(mesh.box(name, size, loc, material, bevel=0), bevel=0)


def _remove(ob):
    me = ob.data
    bpy.data.objects.remove(ob, do_unlink=True)
    bpy.data.meshes.remove(me)


def _tris(obs):
    n = 0
    for o in obs:
        o.data.calc_loop_triangles()
        n += len(o.data.loop_triangles)
    return n


# ------------------------------------------------------------------ keyboard
def _keycap(name, wu, h, tilt_deg, material, dish=0.0007):
    """Tapered cap with a soft shoulder and a dished top, open underneath. Local: x, v back, w up."""
    hx, hv = wu * P / 2 - KEY_GAP / 2, P / 2 - KEY_GAP / 2
    tx = hx - 0.0026
    v0, v1 = -hv + 0.0021, hv - 0.0037
    vc, th = (v0 + v1) / 2, (v1 - v0) / 2
    tan = math.tan(math.radians(tilt_deg))
    kw = dict(corner_steps=2, side_pts=(0, 0))
    base = _outline(hx, hv, (0.0017,) * 4, **kw)
    shoulder = _outline(tx + 0.0010, th + 0.0010, (0.0026,) * 4, center=(0, vc), **kw)
    rim = _outline(tx, th, (0.0019,) * 4, center=(0, vc), **kw)
    loops = [[Vector((x, v, 0.0)) for x, v in base],
             [Vector((x, v, h + v * tan - 0.0011)) for x, v in shoulder],
             [Vector((x, v, h + v * tan)) for x, v in rim]]
    ob = _skin(name, loops, material, fan_last=Vector((0, vc, h + vc * tan - dish)), front=(0, 0, 1))
    return mesh.finish(ob, bevel=0, sharp=62.0)


def _spacebar(name, wu, h, tilt_deg, material):
    """Contoured bar: crowned top that rolls off toward the user, eased ends."""
    hx, hv = wu * P / 2 - KEY_GAP / 2, P / 2 - KEY_GAP / 2
    tan = math.tan(math.radians(tilt_deg))
    sec = [(-hv, 0.0), (-hv + 0.0010, h - 0.0042), (-hv + 0.0030, h - 0.0016), (-hv * 0.45, h + 0.0002),
           (hv * 0.30, h + 0.0006), (hv - 0.0044, h - 0.0004), (hv - 0.0024, h - 0.0026), (hv, 0.0)]
    loops = []
    for x, k in ((-hx, 0.80), (-hx + 0.0012, 0.93), (-hx + 0.0036, 1.0), (hx - 0.0036, 1.0), (hx - 0.0012, 0.93), (hx, 0.80)):
        loops.append([Vector((x, v * (0.9 + 0.1 * k), (w + v * tan) * k if w > 0 else 0.0)) for v, w in sec])
    ob = _skin(name, loops, material, cap_first=True, cap_last=True, front=(0, 0, 1))
    return mesh.finish(ob, bevel=0, sharp=62.0)


def _key_layout():
    """(row, x centre in units from the block centre, width in units, 'i'|'b'|'space') for every key."""
    keys = []

    def row(name, spec, start=-MAIN_HALF_U):
        x = start
        for wu, kind in spec:
            if kind:
                keys.append((name, x + wu / 2, wu, kind))
            x += wu

    row("fn", [(1, "b")] * 4 + [(0.75, None)] + [(1, "b")] * 5 + [(0.75, None)] + [(1, "b")] * 4)
    row("num", [(1, "b")] + [(1, "i")] * 12 + [(1.5, "b")])
    row("qwerty", [(1.5, "b")] + [(1, "i")] * 12 + [(1, "b")])
    row("home", [(1.5, "b")] + [(1, "i")] * 11 + [(2, "b")])  # 2u return key
    row("bottom", [(2.25, "b")] + [(1, "i")] * 10 + [(2.25, "b")])
    row("space", [(1.5, "b"), (1.5, "b"), (8, "space"), (1.5, "b"), (2, "b")])
    pad0 = MAIN_HALF_U + PAD_GAP_U
    for name in ("num", "qwerty", "home", "bottom", "space"):
        row(name, [(1, "b")] + [(1, "i")] * 3, start=-pad0 - PAD_COLS)  # left function pad
        if name == "space":
            row(name, [(2, "i"), (1, "i"), (1, "b")], start=pad0)  # numeric pad: wide zero
        else:
            row(name, [(1, "i")] * 3 + [(1, "b")], start=pad0)
    row("fn", [(1, "b")] * 4, start=pad0)
    return keys


def _keyboard(mats, deck):
    ivory, blue, slate, led = mats["KeyIvory"], mats["KeyBlue"], mats["SlateBezel"], mats["LED"]
    cache = {}
    home = []
    for i, (rname, xu, wu, kind) in enumerate(_key_layout()):
        vu, h, tilt = ROWS[rname]
        ck = (rname, wu, kind)
        if ck not in cache:
            if kind == "space":
                cache[ck] = _spacebar("tplSpace", wu, h, tilt, ivory)
            else:
                cache[ck] = _keycap(f"tplKey{len(cache)}", wu, h, tilt, blue if kind == "b" else ivory,
                                    dish=0.0007 if wu < 1.9 else 0.0004)
        key = mesh.copy(cache[ck], f"Key_{i}")
        key.data.transform(deck @ Matrix.Translation((xu * P, vu * P, 0.0)))
        if rname == "home":
            home.append(key)
    for tpl in cache.values():
        _remove(tpl)
    # Status LEDs on a raised bar in the top row of the left well.
    pad0 = (MAIN_HALF_U + PAD_GAP_U) * P
    cx, cv = -pad0 - PAD_COLS * P / 2, ROWS["fn"][0] * P
    bar = mesh.box("LedBar", (PAD_COLS * P - 0.006, 0.0125, 0.0055), (cx, cv, 0.00275), slate, bevel=0.0012, segments=1)
    bar.data.transform(deck)
    for k in range(3):
        lamp = mesh.lathe(f"StatusLED_{k}", [(0.0027, 0.0), (0.0027, 0.0010), (0.0019, 0.0019), (0.0, 0.0023)], led,
                          segments=12, loc=(cx - 0.018 + 0.018 * k, cv, 0.0055))
        lamp.data.transform(deck)
    return home


def _wells():
    """Key-well outlines in deck-local (x, v): main block and the two pads."""
    m = KEY_GAP
    v0 = -2.5 * P - m
    v1 = (ROWS["fn"][0] + 0.5) * P + m
    pad0 = (MAIN_HALF_U + PAD_GAP_U) * P
    rects = [(-MAIN_HALF_U * P - m, MAIN_HALF_U * P + m), (-pad0 - PAD_COLS * P - m, -pad0 + m),
             (pad0 - m, pad0 + PAD_COLS * P + m)]
    return [(x0, x1, v0, v1) for x0, x1 in rects]


def _deck_matrix(yh):
    """Deck-local (x, v toward the screen, w up from the well floor) -> Blender world."""
    h_home = ROWS["home"][1]
    origin = T(0.0, yh, HOME_Z - h_home * math.sin(SLOPE))
    return Matrix.Translation(origin) @ Matrix.Rotation(SLOPE, 4, "X")


def _chassis(mats, deck, yh):
    blue, slate = mats["DasherBlue"], mats["SlateBezel"]
    tan = math.tan(SLOPE)

    def top(z):
        return yh + (HOME_Z - z) * tan + WELL_DEPTH / math.cos(SLOPE)

    zb = 0.127  # deck meets the riser under the housing chin
    pts = [(CHASSIS_FRONT, CHASSIS_BOTTOM + 0.004), (CHASSIS_FRONT, top(CHASSIS_FRONT)), (zb, top(zb)), (zb - 0.009, PLINTH_TOP),
           (CHASSIS_BACK, PLINTH_TOP), (CHASSIS_BACK, CHASSIS_BOTTOM), (CHASSIS_FRONT - 0.006, CHASSIS_BOTTOM)]
    radii = [0.003, 0.011, 0.004, 0.004, 0.008, 0.003, 0.0]
    outline = _round_poly([(-z, y) for z, y in pts], radii, steps=4)
    body = mesh.prism("Chassis", outline, CHASSIS_HW * 2, blue, plane="YZ", bevel=0.005, segments=3)
    for i, (x0, x1, v0, v1) in enumerate(_wells()):
        rr = mesh.rounded_rect(x1 - x0, v1 - v0, 0.003, steps=3)
        ctr = ((x0 + x1) / 2, (v0 + v1) / 2)
        cutter = mesh.prism(f"cut{i}", [(x + ctr[0], y + ctr[1]) for x, y in rr], 0.02, blue, plane="XY",
                            loc=(0, 0, 0.01 - 0.0015), bevel=0)
        cutter.data.transform(deck)
        mesh.boolean_cut(body, cutter)
        floor = mesh.rounded_rect(x1 - x0 - 0.0006, v1 - v0 - 0.0006, 0.0027, steps=3)
        plate = _flat(f"WellFloor_{i}", [(x + ctr[0], y + ctr[1]) for x, y in floor], 0.0, slate)
        plate.data.transform(deck)
    mesh.finish(body, bevel=0.0009, segments=1)
    for sx in (-1, 1):
        for z in (CHASSIS_FRONT - 0.035, CHASSIS_BACK + 0.035):
            mesh.cylinder(f"Foot_{sx}_{z:.2f}", 0.015, 0.008, T(sx * 0.205, 0.004, z), slate, verts=16, bevel=0.0015, segments=1)
    return body


# ------------------------------------------------------------------ CRT
def _hood_z(y):
    """Front edge of the housing skin: a shallow lip at the chin growing into the glare hood."""
    return 0.134 + 0.026 * _smooth(0.10, 0.345, y)


def _housing(mats):
    cream = mats["CreamABS"]
    hw, y0, y1, r = HOUSING_HW, HOUSING_Y0, HOUSING_Y1, 0.024

    def lip(i, dz):
        return _ring(hw - i, y0 + i, y1 - i, r - i, lambda y: _hood_z(y) + dz)

    def body(z, i=0.0):
        """Outer skin section: the top and sides taper toward the back."""
        t = _smooth(-0.19, 0.085, z)
        return _ring(0.238 + 0.012 * t - i, y0 + 0.004 * (1 - t) + i, 0.366 + 0.0225 * t - i, r - i, z)

    loops = [
        _ring(0.185, 0.118, 0.338, 0.030, -0.2035),  # hidden under the rear shell
        _ring(0.226, 0.098, 0.356, 0.022, -0.2035),
        _ring(0.2335, 0.093, 0.3615, 0.024, -0.1995),
        body(-0.190), body(0.085),
        body(0.0862, 0.0016), body(0.0888, 0.0016), body(0.090),  # parting seam between shell and front frame
        lip(0.0, -0.004), lip(0.0012, -0.0012), lip(0.004, 0.0), lip(0.0068, -0.0012), lip(0.008, -0.004),
        _ring(hw - 0.008, y0 + 0.008, y1 - 0.008, r - 0.008, Z_FASCIA),
        _ring(0.192, 0.099, 0.379, 0.028, Z_FASCIA),  # fascia opening, covered by the bezel ring
    ]
    ob = _skin("Housing", loops, cream, front=(0, 0, 1))
    mesh.finish(ob, bevel=0, sharp=40.0)
    # Louvred vent inserts high on both flanks (slate insert, cream slats).
    slate = mats["SlateBezel"]
    zc, yc, length, height = -0.085, 0.292, 0.13, 0.058
    xs = 0.238 + 0.012 * _smooth(-0.19, 0.085, zc)
    yaw = math.atan2(0.012, 0.275)
    for sx in (-1, 1):
        m = Matrix.Translation(T(sx * xs, yc, zc)) @ Matrix.Rotation(sx * yaw, 4, "Z")
        plate = mesh.box(f"VentInsert_{sx}", (0.004, length, height), (0, 0, 0), slate, bevel=0.0012, segments=1)
        plate.data.transform(m)
        for k in range(6):
            slat = _block(f"VentSlat_{sx}_{k}", (0.0042, length - 0.008, 0.0052), (0, 0, 0), cream)
            slat.data.transform(m @ Matrix.Translation((sx * 0.0022, 0, (k - 2.5) * 0.0088)) @ Matrix.Rotation(sx * math.radians(28), 4, "Y"))
    return ob


def _bezel(mats):
    slate = mats["SlateBezel"]
    ro = (0.1945, 0.0965, 0.3815)  # outer ring
    op = (0.174, 0.103, 0.374)  # recess opening at the front plane (top flared most)
    ap = (SCREEN_W / 2 + 0.002, SCREEN_Y - SCREEN_H / 2 - 0.002, SCREEN_Y + SCREEN_H / 2 + 0.002)  # inner lip
    r_ap = SCREEN_R + 0.002

    def grow(t, g):
        return (t[0] + g, t[1] - g, t[2] + g)

    loops = [
        _ring(*ro, 0.030, Z_FASCIA - 0.002),
        _ring(*ro, 0.030, Z_BEZEL - 0.0035),
        _ring(*grow(ro, -0.001), 0.029, Z_BEZEL - 0.0012),
        _ring(*grow(ro, -0.0035), 0.0265, Z_BEZEL),
        _ring(*grow(op, 0.0035), 0.0355, Z_BEZEL),
        _ring(*grow(op, 0.001), 0.033, Z_BEZEL - 0.0012),
        _ring(*op, 0.032, Z_BEZEL - 0.0035),
        _ring(*ap, r_ap, ZR + 0.003),  # inner lip, 3 mm in front of the glass rim
        _ring(*ap, r_ap, ZR - 0.001),
        _ring(*grow(ap, -0.008), r_ap - 0.008, ZR - 0.001),  # dark back plate behind the rim
    ]
    ob = _skin("Bezel", loops, slate, front=(0, -1, 0))
    return mesh.finish(ob, bevel=0, sharp=38.0)


def _screen(mats):
    hw, hh = SCREEN_W / 2, SCREEN_H / 2
    base = _outline(hw, hh, (SCREEN_R,) * 4, corner_steps=3, side_pts=(5, 3))

    def pt(x, y):
        return T(x, SCREEN_Y + y, ZR + BULGE * (1 - (x / hw) ** 2) * (1 - (y / hh) ** 2))

    loops = [[pt(x * s, y * s) for x, y in base] for s in (1.0, 0.72, 0.44, 0.18)]
    ob = _skin("CRT_Screen", loops, mats["CRT_Screen_Mat"], fan_last=pt(0, 0), front=(0, -1, 0))
    mesh.uv_planar_01(ob, (0, False), (2, False))
    return ob


def _rear(mats):
    blue, slate, alu = mats["DasherBlue"], mats["SlateBezel"], mats["BrushedAluminium"]
    stations = [(-0.188, 0.196, 0.110, 0.348, 0.036), (-0.215, 0.192, 0.112, 0.346, 0.036), (-0.300, 0.160, 0.128, 0.322, 0.034),
                (-0.338, 0.146, 0.136, 0.3095, 0.032), (-0.346, 0.142, 0.140, 0.3055, 0.029), (-0.349, 0.136, 0.146, 0.2995, 0.024)]
    loops = [_ring(hw, y0, y1, r, z, corner_steps=4, side_pts=(0, 0)) for z, hw, y0, y1, r in stations]
    shell = _skin("RearShell", loops, blue, cap_first=True, cap_last=True, front=(0, 1, 0))

    def top(z):
        (z0, _, _, t0, _), (z1, _, _, t1, _) = stations[1], stations[3]
        return t0 + (t1 - t0) * (z - z0) / (z1 - z0)

    slot_w, slot_len, depth = 0.0075, 0.18, 0.011
    for k in range(6):
        z = -0.232 - 0.018 * k
        half = slot_len / 2 - 0.006 * k
        floor = top(z + slot_w / 2) - depth
        cutter = mesh.box(f"slot{k}", (half * 2, slot_w, 0.06), T(0, floor + 0.03, z), blue, bevel=0)
        mesh.boolean_cut(shell, cutter)
        dark = _flat(f"SlotFloor_{k}", [(-half + 0.0004, -slot_w / 2 + 0.0004), (half - 0.0004, -slot_w / 2 + 0.0004),
                                        (half - 0.0004, slot_w / 2 - 0.0004), (-half + 0.0004, slot_w / 2 - 0.0004)], 0.0, slate)
        mesh.place(dark, T(0, floor + 0.0012, z))
    mesh.finish(shell, bevel=0, sharp=38.0)  # the sections carry the radii; slot rims stay crisp

    # Connector panel on the back face: D-sub socket with jack screws, cord gland.
    zp = -0.349
    mesh.box("RearPanel", (0.17, 0.004, 0.075), T(0, 0.222, zp - 0.001), slate, bevel=0.0012, segments=1)
    dsub = [(-0.023, 0.0065), (0.023, 0.0065), (0.0195, -0.0065), (-0.0195, -0.0065)]
    shell_o = _round_poly(dsub, [0.003] * 4, steps=2)
    mesh.prism("DsubShell", shell_o, 0.006, alu, plane="XZ", loc=T(-0.035, 0.228, zp - 0.005), bevel=0.0006, segments=1)
    insert = _round_poly([(x * 0.84, y * 0.66) for x, y in dsub], [0.002] * 4, steps=2)
    mesh.prism("DsubInsert", insert, 0.002, slate, plane="XZ", loc=T(-0.035, 0.228, zp - 0.008), bevel=0)
    for sx in (-1, 1):
        mesh.cylinder(f"DsubScrew_{sx}", 0.0032, 0.007, T(-0.035 + sx * 0.031, 0.228, zp - 0.0055), alu, axis="Y", verts=12, bevel=0)
    mesh.lathe("CordGland", [(0.013, 0.0), (0.013, 0.003), (0.0095, 0.005), (0.0095, 0.008), (0.0, 0.008)], slate, segments=16,
               loc=T(0.045, 0.214, zp - 0.002), axis="Y", sharp=30.0)
    return shell


def _pedestal(mats):
    """Turntable tilt pedestal between the plinth and the CRT housing."""
    prof = [(0.122, PLINTH_TOP - 0.001), (0.122, 0.0565), (0.118, 0.0605), (0.092, 0.0635), (0.084, 0.068),
            (0.084, 0.0775), (0.090, 0.0815), (0.104, 0.0835), (0.104, HOUSING_Y0 + 0.001)]
    mesh.lathe("TiltPedestal", prof, mats["SlateBezel"], segments=32, loc=T(0, 0, -0.035), sharp=30.0)


def _fascia_details(mats):
    alu, slate, blue, ivory, led = (mats[k] for k in ("BrushedAluminium", "SlateBezel", "DasherBlue", "KeyIvory", "LED"))
    cx = (0.1945 + HOUSING_HW - 0.008) / 2  # centre of the cream cheek beside the bezel
    # Brushed-aluminium badge plate with a blue enamel stripe (left cheek).
    mesh.box("BadgePlate", (0.042, 0.0024, 0.016), T(-cx, 0.126, Z_FASCIA + 0.0008), alu, bevel=0.0007, segments=1)
    _block("BadgeStripe", (0.012, 0.001, 0.010), T(-cx - 0.0115, 0.126, Z_FASCIA + 0.0022), blue)
    # Power rocker in a slate escutcheon with a pilot LED (right cheek).
    mesh.box("RockerPlate", (0.024, 0.003, 0.034), T(cx, 0.130, Z_FASCIA + 0.001), slate, bevel=0.0012, segments=1)
    rocker = mesh.box("PowerRocker", (0.0135, 0.007, 0.022), (0, 0, 0), ivory, bevel=0.0012, segments=1)
    rocker.data.transform(Matrix.Translation(T(cx, 0.130, Z_FASCIA + 0.0035)) @ Matrix.Rotation(math.radians(9), 4, "X"))
    mesh.lathe("PowerLED", [(0.0030, 0.0), (0.0030, 0.0012), (0.0021, 0.0022), (0.0, 0.0027)], led, segments=12,
               loc=T(cx, 0.158, Z_FASCIA), axis="Y").data.transform(
        Matrix.Translation(T(cx, 0.158, Z_FASCIA)) @ Matrix.Rotation(math.pi, 4, "Z") @ Matrix.Translation(-T(cx, 0.158, Z_FASCIA)))


# ------------------------------------------------------------------ build
def build():
    mats = {
        "CreamABS": mesh.pbr_mat("CreamABS", "plaster", tint=mesh.srgb(0xDDD7C6), rough=0.44, normal_strength=0.14, max_size=256),
        "DasherBlue": mesh.pbr_mat("DasherBlue", "metal", tint=mesh.srgb(0x3B6E94), rough=0.48, metal=0.18, normal_strength=0.24, max_size=256),
        "SlateBezel": mesh.mat("SlateBezel", mesh.srgb(0x23272B), rough=0.48),
        "KeyIvory": mesh.mat("KeyIvory", mesh.srgb(0xE6E0D0), rough=0.48),
        "KeyBlue": mesh.mat("KeyBlue", mesh.srgb(0x28527A), rough=0.44),
        "BrushedAluminium": mesh.pbr_mat("BrushedAluminium", "metal", tint=mesh.srgb(0xC8CCD0), rough=0.28, metal=1.0, normal_strength=0.26, max_size=256),
        "LED": mesh.mat("LED", mesh.srgb(0x2BE08A), rough=0.35, emission=mesh.srgb(0x3CFFA0), strength=3.0),
        # Idle phosphor glow: terminals that get no live screen texture from the engine
        # must still read as powered on.
        "CRT_Screen_Mat": mesh.mat("CRT_Screen_Mat", mesh.srgb(0x0A241C), rough=0.08, coat=0.90,
                                   emission=(0.08, 0.42, 0.32), strength=0.95),
    }
    # Solve the deck height so the home-row cap rims land exactly on the spec height.
    probe = _keycap("probe", 1, ROWS["home"][1], ROWS["home"][2], mats["KeyIvory"])
    probe.data.transform(_deck_matrix(0.0))
    yh = HOME_TOP - max(v.co.z for v in probe.data.vertices)
    _remove(probe)
    deck = _deck_matrix(yh)

    _chassis(mats, deck, yh)
    home = _keyboard(mats, deck)
    _pedestal(mats)
    _housing(mats)
    bezel = _bezel(mats)
    screen = _screen(mats)
    _rear(mats)
    _fascia_details(mats)

    _checks(home, bezel, screen)
    mesh.merge_by_material("Dasher", keep=("CRT_Screen",))


def _checks(home, bezel, screen):
    obs = [o for o in bpy.context.scene.collection.all_objects if o.type == "MESH"]
    pts = [v.co for o in obs for v in o.data.vertices]
    lo = (min(p.x for p in pts), min(p.z for p in pts), min(-p.y for p in pts))
    hi = (max(p.x for p in pts), max(p.z for p in pts), max(-p.y for p in pts))
    print(f"[dasher] bounds min=({lo[0]:.4f}, {lo[1]:.5f}, {lo[2]:.4f}) max=({hi[0]:.4f}, {hi[1]:.4f}, {hi[2]:.4f}) "
          f"(limits x +-0.26, y 0..0.40, z -0.36..0.35)")
    hv = [v.co for k in home for v in k.data.vertices]
    top = max(p.z for p in hv)
    rim = [p for p in hv if p.z > top - 0.0035]
    print(f"[dasher] home row: {len(home)} keys, rim top y = {top:.5f}, lowest top vertex y = {min(p.z for p in rim):.5f}, "
          f"top centre z = {sum(-p.y for p in rim) / len(rim):.4f}")
    sv = [v.co for v in screen.data.vertices]
    print(f"[dasher] CRT_Screen x {min(p.x for p in sv):.4f}..{max(p.x for p in sv):.4f} y {min(p.z for p in sv):.4f}.."
          f"{max(p.z for p in sv):.4f} z {min(-p.y for p in sv):.4f}..{max(-p.y for p in sv):.4f} tris {_tris([screen])}")
    uv = screen.data.uv_layers[0].data
    us, vs = [d.uv[0] for d in uv], [d.uv[1] for d in uv]
    nrm = sum((p.normal * p.area for p in screen.data.polygons), Vector())
    print(f"[dasher] CRT_Screen uv u {min(us):.3f}..{max(us):.3f} v {min(vs):.3f}..{max(vs):.3f}; mean normal (three) = "
          f"({nrm.x / nrm.length:.2f}, {nrm.z / nrm.length:.2f}, {-nrm.y / nrm.length:.2f})")
    # Occlusion from the seated eye: every glass sample must be the first hit; the 2 mm ring between
    # glass and lip must land on the slate bezel (no view of the body).
    deps = bpy.context.evaluated_depsgraph_get()
    deps.update()
    trees = [(o.name, BVHTree.FromObject(o, deps)) for o in obs]
    eye = T(*EYE)

    def first_hit(target):
        d = (target - eye).normalized()
        best = (1e9, None)
        for name, tree in trees:
            hit = tree.ray_cast(eye, d)
            if hit[0] is not None and hit[3] < best[0]:
                best = (hit[3], name)
        return best[1]

    centre = sum(sv, Vector()) / len(sv)
    blocked = {}
    for p in sv:
        name = first_hit(centre + (p - centre) * 0.997)
        if name != "CRT_Screen":
            blocked[name] = blocked.get(name, 0) + 1
    gap = {}
    hw, hh = SCREEN_W / 2 + 0.001, SCREEN_H / 2 + 0.001
    for x, y in _outline(hw, hh, (SCREEN_R + 0.001,) * 4, corner_steps=4, side_pts=(8, 6)):
        name = first_hit(T(x, SCREEN_Y + y, ZR))
        gap[name] = gap.get(name, 0) + 1
    print(f"[dasher] eye {EYE}: glass samples blocked = {blocked or 'none'} of {len(sv)}; gap ring first hits = {gap}")
    by_mat = {}
    for o in obs:
        by_mat.setdefault(o.data.materials[0].name, []).append(o)
    print(f"[dasher] parts = {len(obs)}; tris = {_tris(obs)}; " + ", ".join(f"{k}={_tris(v)}" for k, v in sorted(by_mat.items())))
    assert abs(lo[1]) < 2e-5 and hi[1] <= 0.40 and abs(lo[0]) <= 0.26 and hi[0] <= 0.26 and lo[2] >= -0.36 and hi[2] <= 0.35
    assert abs(top - HOME_TOP) < 1e-4 and not blocked and set(gap) <= {"Bezel"}
