"""Carpentry hand saw: tapered chrome blade with filed teeth, folded brass back, carved walnut D-handle.

Frame (Three.js): blade in the XY plane, thin along Z, toe toward +X, teeth on the -Y edge.
Local helpers in this file (not in lib/mesh.py): closed_spline, carved_slab (a slab with
quarter-round carved edges of per-vertex radius, holes and countersinks), saw_teeth, round_fastener.
"""
import math

import bmesh
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

from lib import mesh

OUTPUT = "weapon-saw.glb"

# ---- blade numbers (meters, Three.js frame)
HEEL_X, TOE_X = -0.172, 0.370
BLADE_T = 0.002
BACK_Y0, BACK_Y1 = 0.045, 0.033          # back edge at x = -0.15 and at the toe
ROOT_Y0, ROOT_Y1 = -0.0475, -0.0095      # tooth root line at x = -0.15 and at the toe
TOOTH_H = 0.0075
TOOTH_SET = 0.00055
ROOT_HALF = 0.00062      # half thickness at the tooth roots, after the grind
GRIND_H = 0.0075         # height of the ground band above the roots
TEETH = 36
TEETH_X0 = -0.106
HANDLE_HALF = 0.0140
RIVET_X = -0.145
RIVET_YS = (-0.032, 0.0, 0.032)


def back_y(x):
    return BACK_Y0 + (x + 0.15) * (BACK_Y1 - BACK_Y0) / (TOE_X + 0.15)


def root_y(x):
    return ROOT_Y0 + (x + 0.15) * (ROOT_Y1 - ROOT_Y0) / (TOE_X + 0.15)


# ----------------------------------------------------------------------------- local helpers
def closed_spline(pts, step=0.0055):
    """Closed Catmull-Rom through 2D control points, sampled about every `step` meters."""
    out = []
    n = len(pts)
    for i in range(n):
        p0, p1, p2, p3 = (Vector(pts[(i + k - 1) % n]) for k in range(4))
        per = max(2, math.ceil((p2 - p1).length / step))
        for k in range(per):
            t = k / per
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                              + (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3))
    return [(p.x, p.y) for p in out]


def circle(cx, cy, r, n, clockwise=False):
    sign = -1.0 if clockwise else 1.0
    return [(cx + r * math.cos(sign * math.tau * i / n), cy + r * math.sin(sign * math.tau * i / n)) for i in range(n)]


def _inward_normals(loop):
    """Unit normals pointing left of the direction of travel (into the material)."""
    n = len(loop)
    out = []
    for i in range(n):
        a, b = Vector(loop[i - 1]), Vector(loop[(i + 1) % n])
        d = (b - a).normalized()
        out.append(Vector((-d.y, d.x)))
    return out


def _clearance(loops, li, i, normal):
    """Distance from a boundary point to the next boundary along its inward normal."""
    p = Vector(loops[li][i])
    best = 1.0
    for lj, loop in enumerate(loops):
        m = len(loop)
        for j in range(m):
            if lj == li and (j == i or (j + 1) % m == i):
                continue
            a, b = Vector(loop[j]), Vector(loop[(j + 1) % m])
            e = b - a
            den = normal.x * e.y - normal.y * e.x
            if abs(den) < 1e-12:
                continue
            w = a - p
            t = (w.x * e.y - w.y * e.x) / den
            s = (w.x * normal.y - w.y * normal.x) / den
            if t > 1e-6 and -1e-6 <= s <= 1 + 1e-6:
                best = min(best, t)
    return best


def carved_slab(name, loops, half, radius, material, steps=4, sinks=(), grooves=(), to_world=None, sharp=35.0):
    """Slab of thickness 2*half cut to `loops` (outer counter-clockwise, holes clockwise) whose
    edges are carved to a quarter round. `radius(x, y)` is the wanted edge radius there; it is
    reduced where the stock is too narrow to hold it. `sinks` are countersinks on both faces:
    (cx, cy, r_top, r_floor, chamfer, depth). `grooves` are incised V lines on both faces:
    (path points, half width, depth)."""
    to_world = to_world or (lambda x, y, z: mesh.T(x, y, z))
    bm = bmesh.new()
    cap_top, cap_bot = [], []
    for li, loop in enumerate(loops):
        normals = _inward_normals(loop)
        n = len(loop)
        radii = [min(radius(*loop[i]), half - 1e-5, 0.46 * _clearance(loops, li, i, normals[i])) for i in range(n)]
        for i in range(n):  # a convex edge cannot hold a radius larger than its own curvature
            a, b, c = Vector(loop[i - 2]), Vector(loop[i]), Vector(loop[(i + 2) % n])
            cross = (b - a).x * (c - b).y - (b - a).y * (c - b).x
            if cross > 1e-12:
                circ = (b - a).length * (c - b).length * (c - a).length / (2.0 * cross)
                radii[i] = min(radii[i], 0.8 * circ)
        for _ in range(8):  # ease the radius changes along the edge
            radii = [min(radii[i], (radii[i - 1] + radii[i] + radii[(i + 1) % n]) / 3.0) for i in range(n)]
        rings = []
        order = [(-1, a) for a in range(steps, -1, -1)] + [(1, a) for a in range(steps + 1)]
        for sgn, a in order:
            phi = (math.pi / 2) * a / steps
            ring = []
            for i in range(n):
                p = Vector(loop[i]) + normals[i] * radii[i] * (1.0 - math.cos(phi))
                ring.append(bm.verts.new(to_world(p.x, p.y, sgn * (half - radii[i] * (1.0 - math.sin(phi))))))
            rings.append(ring)
        for ra, rb in zip(rings, rings[1:]):
            for i in range(n):
                j = (i + 1) % n
                bm.faces.new((ra[i], ra[j], rb[j], rb[i]))
        cap_bot.append(rings[0])
        cap_top.append(rings[-1])
    for sgn, cap in ((1, cap_top), (-1, cap_bot)):
        cap = list(cap)
        for cx, cy, r_top, r_floor, chamfer, depth in sinks:
            seg = 16
            lip = [bm.verts.new(to_world(x, y, sgn * half)) for x, y in circle(cx, cy, r_top, seg)]
            mid = [bm.verts.new(to_world(x, y, sgn * (half - chamfer))) for x, y in circle(cx, cy, r_top - chamfer, seg)]
            low = [bm.verts.new(to_world(x, y, sgn * (half - depth))) for x, y in circle(cx, cy, r_floor, seg)]
            for ra, rb in ((lip, mid), (mid, low)):
                for i in range(seg):
                    j = (i + 1) % seg
                    bm.faces.new((ra[i], ra[j], rb[j], rb[i]))
            cap.append(lip)
        for path, gw, gd in grooves:
            m = len(path)
            floor = [bm.verts.new(to_world(x, y, sgn * (half - gd))) for x, y in path]
            left, right = [], []
            for i in range(1, m - 1):
                d = (Vector(path[i + 1]) - Vector(path[i - 1])).normalized()
                w = gw * math.sin(math.pi * i / (m - 1)) ** 0.35      # the cut tapers out at both ends
                nrm = Vector((-d.y, d.x)) * w
                left.append(bm.verts.new(to_world(path[i][0] + nrm.x, path[i][1] + nrm.y, sgn * half)))
                right.append(bm.verts.new(to_world(path[i][0] - nrm.x, path[i][1] - nrm.y, sgn * half)))
            ends = [bm.verts.new(to_world(path[0][0], path[0][1], sgn * half)),
                    bm.verts.new(to_world(path[-1][0], path[-1][1], sgn * half))]
            for side in (left, right):
                rim = [ends[0]] + side + [ends[1]]
                for i in range(m - 1):
                    quad = [rim[i], rim[i + 1], floor[i + 1], floor[i]]
                    if i == 0:
                        quad = [rim[0], rim[1], floor[1]]          # ends[0] and floor[0] share a point in plan
                    elif i == m - 2:
                        quad = [rim[i], rim[i + 1], floor[i]]
                    bm.faces.new(quad)
            cap.append([ends[0]] + left + [ends[1]] + right[::-1])
        flat = [v for ring in cap for v in ring]
        polys = [[Vector((v.co.x, v.co.z, 0.0)) for v in ring] for ring in cap]
        for tri in tessellate_polygon(polys):
            try:
                bm.faces.new([flat[k] for k in tri])
            except ValueError:
                pass
    ob = mesh.obj_from_bmesh(name, bm, material)
    return mesh.finish(ob, bevel=0, sharp=sharp)


def saw_teeth(name, material):
    """One filed tooth per pitch: raked triangle set to one side, with the opposite face filed to
    a fleam bevel that runs to the point. Neighbours lean and bevel the other way."""
    bm = bmesh.new()
    pitch = (TOE_X - 0.002 - TEETH_X0) / TEETH
    for k in range(TEETH):
        x0 = TEETH_X0 + k * pitch
        x1 = x0 + pitch
        xt = x0 + pitch * 0.64                       # the point leans toward the toe (push stroke)
        s = 1.0 if k % 2 == 0 else -1.0              # side this tooth is set toward
        yt = root_y(xt) - TOOTH_H
        base = [(x0, root_y(x0) + 0.0004), (x1, root_y(x1) + 0.0004)]
        f = 0.42
        mid = [(x0 + (xt - x0) * f, root_y(x0) + (yt - root_y(x0)) * f),
               (x1 + (xt - x1) * f, root_y(x1) + (yt - root_y(x1)) * f)]

        def v(p, z):
            return bm.verts.new(mesh.T(p[0], p[1], z))

        ro0, ro1 = v(base[0], s * ROOT_HALF), v(base[1], s * ROOT_HALF)          # set (outer) side
        ri0, ri1 = v(base[0], -s * ROOT_HALF), v(base[1], -s * ROOT_HALF)        # bevelled (inner) side
        mo0, mo1 = v(mid[0], s * (ROOT_HALF + TOOTH_SET * f)), v(mid[1], s * (ROOT_HALF + TOOTH_SET * f))
        mi0, mi1 = v(mid[0], -s * (ROOT_HALF - 0.0001)), v(mid[1], -s * (ROOT_HALF - 0.0001))
        to, ti = v((xt, yt), s * (ROOT_HALF + TOOTH_SET)), v((xt, yt), s * (ROOT_HALF + TOOTH_SET - 0.00022))
        for face in ((ro0, ro1, mo1, mo0), (mo0, mo1, to), (ri1, ri0, mi0, mi1), (mi1, mi0, ti),
                     (ro1, ri1, mi1, mo1), (mo1, mi1, ti, to), (ri0, ro0, mo0, mi0), (mi0, mo0, to, ti),
                     (ro0, ri0, ri1, ro1)):
            bm.faces.new(face)
    ob = mesh.obj_from_bmesh(name, bm, material)
    return mesh.finish(ob, bevel=0, sharp=8.0)


def grind_strip(name, material):
    """The ground band between the plate and the tooth roots (thins toward the cutting edge)."""
    bm = bmesh.new()
    xs = (HEEL_X, TOE_X)
    top = {(x, sg): bm.verts.new(mesh.T(x, root_y(x) + GRIND_H, sg * BLADE_T / 2)) for x in xs for sg in (1, -1)}
    low = {(x, sg): bm.verts.new(mesh.T(x, root_y(x), sg * ROOT_HALF)) for x in xs for sg in (1, -1)}
    a, b = xs
    for face in ((top[a, 1], top[b, 1], low[b, 1], low[a, 1]), (top[b, -1], top[a, -1], low[a, -1], low[b, -1]),
                 (top[b, 1], top[b, -1], low[b, -1], low[b, 1]), (top[a, -1], top[a, 1], low[a, 1], low[a, -1]),
                 (low[a, 1], low[b, 1], low[b, -1], low[a, -1])):
        bm.faces.new(face)
    ob = mesh.obj_from_bmesh(name, bm, material)
    return mesh.finish(ob, bevel=0, sharp=1.0)


def open_spline(pts, step=0.006):
    """Catmull-Rom through 2D points with clamped ends."""
    ext = [pts[0]] + list(pts) + [pts[-1]]
    out = []
    for i in range(1, len(ext) - 2):
        p0, p1, p2, p3 = (Vector(ext[i + k - 1]) for k in range(4))
        per = max(1, math.ceil((p2 - p1).length / step))
        for k in range(per):
            t = k / per
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                              + (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3))
    out.append(Vector(pts[-1]))
    return [(p.x, p.y) for p in out]


def round_fastener(name, material, split, slot_deg):
    """Brass saw fastener built at the origin facing +Z: a slotted screw head, or (split=True)
    the split nut on the other cheek with the screw end showing in the middle of the slot."""
    if split:
        prof = [(0.0, 0.0), (0.0056, 0.0), (0.0063, -0.0005), (0.0063, -0.0024), (0.0, -0.0024)]
    else:
        prof = [(0.0, 0.0006), (0.0026, 0.00052), (0.0046, 0.0002), (0.0058, -0.0003), (0.0063, -0.0009),
                (0.0063, -0.0024), (0.0, -0.0024)]
    ob = mesh.lathe(name, prof, material, segments=16)
    # V-cut slot (2 mm wide at the face, 1 mm deep): its slanted walls shade apart from the head in any light
    cut = mesh.prism(name + "_cut", [(-0.0021, 0.0011), (0.0, -0.0010), (0.0021, 0.0011)], 0.02, material, plane="YZ", bevel=0)
    mesh.boolean_cut(ob, cut)
    mesh.finish(ob, bevel=0, sharp=35.0)
    parts = [ob]
    if split:
        parts.append(mesh.lathe(name + "_pin", [(0.0, 0.00025), (0.0012, 0.00025), (0.0016, -0.0001), (0.0016, -0.002)],
                                material, segments=10))
    for p in parts:
        mesh.place(p, rot=(0, 0, math.radians(slot_deg)))
    return parts


# ----------------------------------------------------------------------------- build
HANDLE_OUTER = [   # counter-clockwise from the top front corner of the cheek
    (-0.1240, 0.0560), (-0.1340, 0.0625), (-0.1600, 0.0650), (-0.1950, 0.0655), (-0.2250, 0.0640),
    (-0.2520, 0.0625), (-0.2740, 0.0650), (-0.2900, 0.0695), (-0.2985, 0.0670), (-0.2950, 0.0600),   # top horn
    (-0.2830, 0.0500), (-0.2740, 0.0360), (-0.2730, 0.0150), (-0.2770, -0.0080), (-0.2810, -0.0300),  # back of grip
    (-0.2870, -0.0460), (-0.2960, -0.0570), (-0.3000, -0.0640), (-0.2940, -0.0695), (-0.2780, -0.0680),  # lower horn
    (-0.2580, -0.0640), (-0.2350, -0.0625), (-0.2120, -0.0640), (-0.1960, -0.0680), (-0.1850, -0.0690),
    (-0.1790, -0.0640), (-0.1760, -0.0570), (-0.1690, -0.0575), (-0.1610, -0.0640),                   # lamb's tongue notch
    (-0.1450, -0.0670), (-0.1250, -0.0650), (-0.1130, -0.0580), (-0.1100, -0.0450), (-0.1125, -0.0200),
    (-0.1190, 0.0100), (-0.1230, 0.0350),
]
HANDLE_HOLE = [    # clockwise, a slanted oval for the hand
    (-0.2080, 0.0400), (-0.2030, 0.0180), (-0.2050, -0.0120), (-0.2120, -0.0340), (-0.2260, -0.0430),
    (-0.2430, -0.0400), (-0.2535, -0.0260), (-0.2535, -0.0020), (-0.2490, 0.0220), (-0.2420, 0.0390),
    (-0.2300, 0.0450), (-0.2170, 0.0445),
]


CHEEK_GROOVE = [(-0.1180, -0.0500), (-0.1178, -0.0380), (-0.1200, -0.0200), (-0.1262, 0.0080), (-0.1302, 0.0330), (-0.1318, 0.0490)]
HORN_TIPS = ((-0.2985, 0.0670), (-0.3000, -0.0640))


def handle_thin(x, y):
    """Thickness factor: the horns are carved thinner toward their tips."""
    d = min(math.hypot(x - hx, y - hy) for hx, hy in HORN_TIPS)
    t = min(max(d / 0.036, 0.0), 1.0)
    return 0.5 + 0.5 * t * t * (3 - 2 * t)


def handle_radius(x, y):
    t = min(max((x + 0.250) / 0.065, 0.0), 1.0)
    t = t * t * (3 - 2 * t)
    return 0.0105 + (0.0045 - 0.0105) * t


def build():
    # The plate is oiled dark steel. The ground band and the filed teeth are bare, so the edge reads against it.
    edge = mesh.pbr_mat("SawEdge", "metal", tint=mesh.srgb(0xB4B7B8), rough=0.3, metal=1.0, normal_strength=0.12, max_size=256)
    steel = mesh.pbr_mat("SawSteel", "metal", tint=mesh.srgb(0x55585A), rough=0.3, metal=1.0, normal_strength=0.28, max_size=256)
    walnut = mesh.pbr_mat("SawWalnut", "walnut", tint=mesh.srgb(0x52301A), rough=0.42, coat=0.16, normal_strength=0.42, max_size=256)
    brass = mesh.pbr_mat("SawBrass", "metal", tint=mesh.srgb(0xC9A65A), rough=0.25, metal=1.0, normal_strength=0.24, max_size=256)

    # ---- blade plate: straight sloped back, rounded toe corner, hang hole
    toe_r = 0.010
    outline = [(HEEL_X, root_y(HEEL_X) + GRIND_H), (TOE_X, root_y(TOE_X) + GRIND_H)]
    cx, cy = TOE_X - toe_r, back_y(TOE_X) - toe_r
    outline += [(cx + toe_r * math.cos(a), cy + toe_r * math.sin(a))
                for a in (math.radians(90.0 * i / 6) for i in range(7))]
    outline.append((HEEL_X, back_y(HEEL_X)))
    hang = circle(0.340, 0.0145, 0.0045, 16, clockwise=True)
    carved_slab("SawBlade", [outline, hang], BLADE_T / 2,
                lambda x, y: 0.00003 if y < root_y(x) + GRIND_H + 0.0004 else 0.00035, steel, steps=1, sharp=25.0)
    grind_strip("SawGrind", edge)
    saw_teeth("SawTeeth", edge)

    # ---- steel back: strip folded over the back edge, from the handle to ~70 % of the blade
    x_a, x_b = -0.166, 0.214
    length = x_b - x_a
    hw, top, bottom, r_top, r_low = 0.0040, 0.0040, -0.0125, 0.0033, 0.0009
    sec = []
    for ccx, ccy, a0, r in ((hw - r_top, top - r_top, 0, r_top), (-hw + r_top, top - r_top, 90, r_top),
                            (-hw + r_low, bottom + r_low, 180, r_low), (hw - r_low, bottom + r_low, 270, r_low)):
        for i in range(5):
            a = math.radians(a0 + 90 * i / 4)
            sec.append((ccx + r * math.cos(a), ccy + r * math.sin(a)))
    back = mesh.prism("SawBack", sec, length, steel, plane="YZ", bevel=0.0011, segments=2)
    xm = (x_a + x_b) / 2
    mesh.place(back, loc=mesh.T(xm, back_y(xm), 0), rot=(0, math.atan2(BACK_Y0 - BACK_Y1, TOE_X + 0.15), 0))

    # ---- walnut D-handle with countersinks for the fasteners
    sinks = [(RIVET_X, y, 0.0078, 0.0066, 0.0007, 0.0022) for y in RIVET_YS]
    carved_slab("SawHandle", [closed_spline(HANDLE_OUTER), closed_spline(HANDLE_HOLE)], HANDLE_HALF,
                handle_radius, walnut, steps=4, sinks=sinks, grooves=[(open_spline(CHEEK_GROOVE), 0.0014, 0.0013)],
                to_world=lambda x, y, z: mesh.T(x, y, z * handle_thin(x, y)))

    # ---- fasteners: screw heads on the +Z cheek, split nuts on the -Z cheek
    seat = HANDLE_HALF - 0.0007
    for i, y in enumerate(RIVET_YS):
        for split, rot_x, z, deg in ((False, math.pi / 2, seat, (25, -50, 70)[i]), (True, -math.pi / 2, -seat, (-15, 60, 20)[i])):
            for part in round_fastener(f"SawFastener{i}{'N' if split else 'S'}", brass, split, deg):
                mesh.place(part, loc=mesh.T(RIVET_X, y, z), rot=(rot_x, 0, 0))

    mesh.merge_by_material("WeaponSaw")
