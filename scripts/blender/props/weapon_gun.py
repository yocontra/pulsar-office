"""Lumon sidearm (fictional design): slate slide and frame, fluted chrome barrel, brass muzzle
collar, checkered walnut scales, emerald sight inserts.

Frame (Three.js): muzzle toward -Z, up +Y, symmetric about x = 0. Side profiles below are
written as (u, v) = (-z, y), so u is the distance toward the muzzle and v is height; that is
Blender (Y, Z) directly, with Blender X = x.

Local helpers in this file (not in lib/mesh.py): fillet, closed_spline, carved_slab (profile
slab with quarter-round edges, holes and pockets), checkering, orient_toward, slotted_head.
"""
import math

import bmesh
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

from lib import mesh

OUTPUT = "weapon-gun.glb"

BORE_V = 0.046            # barrel axis height
SLIDE_U0, SLIDE_U1 = -0.085, 0.165
FRAME_HALF = 0.017
GRIP_AXIS = Vector((-0.2377, -0.9713))      # down the grip, raked 13.8 degrees


def front_strap_u(v):
    return -0.015 + (v + 0.015) * 0.25


def back_strap_u(v):
    return -0.069 + (v + 0.030) * 0.2327


# ----------------------------------------------------------------------------- local helpers
def fillet(pts, steps=4):
    """Closed polygon of (u, v, radius) -> outline with each corner rounded to its radius."""
    out = []
    n = len(pts)
    for i in range(n):
        prev, cur, nxt = Vector(pts[i - 1][:2]), Vector(pts[i][:2]), Vector(pts[(i + 1) % n][:2])
        r = pts[i][2]
        d1, d2 = (cur - prev), (nxt - cur)
        l1, l2 = d1.length, d2.length
        d1, d2 = d1 / l1, d2 / l2
        cross = d1.x * d2.y - d1.y * d2.x
        turn = math.atan2(cross, d1.dot(d2))
        if r <= 0 or abs(turn) < 0.02:
            out.append((cur.x, cur.y))
            continue
        t = min(r * math.tan(abs(turn) / 2), 0.46 * l1, 0.46 * l2)
        r_eff = t / math.tan(abs(turn) / 2)
        sign = 1.0 if turn > 0 else -1.0
        start = cur - d1 * t
        centre = start + Vector((-d1.y, d1.x)) * r_eff * sign
        k_max = max(2, round(steps * abs(turn) / (math.pi / 2)))
        for k in range(k_max + 1):
            a = turn * k / k_max
            rel = start - centre
            out.append((centre.x + rel.x * math.cos(a) - rel.y * math.sin(a),
                        centre.y + rel.x * math.sin(a) + rel.y * math.cos(a)))
    return out


def closed_spline(pts, step=0.004):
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


def circle(cu, cv, r, n, clockwise=False):
    sign = -1.0 if clockwise else 1.0
    return [(cu + r * math.cos(sign * math.tau * i / n), cv + r * math.sin(sign * math.tau * i / n)) for i in range(n)]


def _normals(loop):
    """Per vertex: unit normal to the left of travel (into the material) and a miter factor."""
    n = len(loop)
    out = []
    for i in range(n):
        d1 = (Vector(loop[i]) - Vector(loop[i - 1])).normalized()
        d2 = (Vector(loop[(i + 1) % n]) - Vector(loop[i])).normalized()
        b = d1 + d2
        b = b.normalized() if b.length > 1e-9 else d1
        miter = 1.0 / max(0.6, math.sqrt(max(0.0, (1.0 + d1.dot(d2)) / 2.0)))
        out.append((Vector((-b.y, b.x)), miter))
    return out


def _clearance(loops, li, i, normal):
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


def orient_toward(ob, direction, per_face=False):
    """Make an open sheet face `direction` (obj_from_bmesh cannot know the outside of a sheet)."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    d = Vector(direction)
    if per_face:
        flip = [f for f in bm.faces if f.normal.dot(d) < 0]
    else:
        flip = list(bm.faces) if sum(f.normal.dot(d) * f.calc_area() for f in bm.faces) < 0 else []
    if flip:
        bmesh.ops.reverse_faces(bm, faces=flip)
    bm.to_mesh(ob.data)
    bm.free()
    return ob


def carved_slab(name, loops, half, radius, material, x_mid=0.0, steps=2, pockets=(), one_sided=False, sharp=35.0):
    """Slab in the side-profile plane, 2*half thick about x = x_mid, cut to `loops` (outer
    counter-clockwise, holes clockwise). Its edges are rounded to `radius` (a number or a
    function of (u, v)), reduced where the stock is too narrow. `pockets` are (loop, depth,
    floor) recesses in the faces (floor=False when something else fills the recess). `one_sided` builds only the +x face (the back is hidden)."""
    rad = radius if callable(radius) else (lambda u, v: radius)
    bm = bmesh.new()

    def vert(u, v, w):
        return bm.verts.new((x_mid + w, u, v))

    caps = {1: [], -1: []}
    for li, loop in enumerate(loops):
        nm = _normals(loop)
        n = len(loop)
        radii = [min(rad(*loop[i]), half - 1e-5, 0.46 * _clearance(loops, li, i, nm[i][0])) for i in range(n)]
        for _ in range(4):
            radii = [min(radii[i], (radii[i - 1] + radii[i] + radii[(i + 1) % n]) / 3.0) for i in range(n)]
        order = [(1, a) for a in range(steps + 1)]
        if one_sided:
            order = [(0, 0)] + order
        else:
            order = [(-1, a) for a in range(steps, -1, -1)] + order
        rings = []
        for sgn, a in order:
            phi = (math.pi / 2) * a / steps
            ring = []
            for i in range(n):
                inset = radii[i] * (1.0 - math.cos(phi)) * nm[i][1] if sgn else 0.0
                p = Vector(loop[i]) + nm[i][0] * inset
                w = sgn * (half - radii[i] * (1.0 - math.sin(phi))) if sgn else -half
                ring.append((vert(p.x, p.y, w), (p.x, p.y)))
            rings.append(ring)
        for ra, rb in zip(rings, rings[1:]):
            for i in range(n):
                j = (i + 1) % n
                bm.faces.new((ra[i][0], ra[j][0], rb[j][0], rb[i][0]))
        caps[1].append(rings[-1])
        if not one_sided:
            caps[-1].append(rings[0])
    for sgn in ((1,) if one_sided else (1, -1)):
        cap = list(caps[sgn])
        for loop, depth, floor in pockets:
            lip = [(vert(u, v, sgn * half), (u, v)) for u, v in loop]
            low = [vert(u, v, sgn * (half - depth)) for u, v in loop]
            m = len(loop)
            for i in range(m):
                j = (i + 1) % m
                bm.faces.new((lip[i][0], lip[j][0], low[j], low[i]))
            if floor:
                for tri in tessellate_polygon([[Vector((u, v, 0.0)) for u, v in loop]]):
                    bm.faces.new([low[k] for k in tri])
            cap.append(lip)
        flat = [item[0] for ring in cap for item in ring]
        polys = [[Vector((item[1][0], item[1][1], 0.0)) for item in ring] for ring in cap]
        for tri in tessellate_polygon(polys):
            try:
                bm.faces.new([flat[k] for k in tri])
            except ValueError:
                pass
    ob = mesh.obj_from_bmesh(name, bm, material)
    if one_sided:
        orient_toward(ob, (1, 0, 0))
    return mesh.finish(ob, bevel=0, sharp=sharp)


def checkering(name, region, x_top, depth, material, a=0.0038, b=0.0023):
    """Cut checkering: a lattice of 4-sided diamond points (long axis down the grip) clipped
    to the convex counter-clockwise `region`. Points reach x_top, the cuts go `depth` deep."""
    g = GRIP_AXIS.normalized()
    t_axis = Vector((-g.y, g.x))
    origin = sum((Vector(p) for p in region), Vector((0.0, 0.0))) / len(region)
    reach = max((Vector(p) - origin).length for p in region)
    bm = bmesh.new()
    cache = {}

    def vert(p):
        key = (round(p[0] * 1e6), round(p[1] * 1e6), round(p[2] * 1e6))
        if key not in cache:
            cache[key] = bm.verts.new((p[2], p[0], p[1]))
        return cache[key]

    def clip(poly):
        m = len(region)
        for i in range(m):
            p0, p1 = Vector(region[i]), Vector(region[(i + 1) % m])
            e = p1 - p0

            def side(q):
                return e.x * (q[1] - p0.y) - e.y * (q[0] - p0.x)

            out = []
            for k in range(len(poly)):
                cur, nxt = poly[k], poly[(k + 1) % len(poly)]
                sc, sn = side(cur), side(nxt)
                if sc >= 0:
                    out.append(cur)
                if (sc >= 0) != (sn >= 0):
                    f = sc / (sc - sn)
                    out.append(tuple(cur[c] + (nxt[c] - cur[c]) * f for c in range(3)))
            poly = out
            if len(poly) < 3:
                return []
        return poly

    def world(s, t, x):
        p = origin + g * s + t_axis * t
        return (p.x, p.y, x)

    m_max = int(reach / a) + 2
    n_max = int(reach / b) + 2
    for m in range(-m_max, m_max + 1):
        for n in range(-n_max, n_max + 1):
            if (m + n) % 2:
                continue
            s, t = m * a, n * b
            apex = world(s, t, x_top)
            corners = [world(s + a, t, x_top - depth), world(s, t + b, x_top - depth),
                       world(s - a, t, x_top - depth), world(s, t - b, x_top - depth)]
            for k in range(4):
                poly = clip([apex, corners[k], corners[(k + 1) % 4]])
                if len(poly) < 3:
                    continue
                vs = []
                for p in poly:
                    v = vert(p)
                    if v not in vs:
                        vs.append(v)
                if len(vs) >= 3:
                    try:
                        bm.faces.new(vs)
                    except ValueError:
                        pass
    ob = mesh.obj_from_bmesh(name, bm, material)
    orient_toward(ob, (1, 0, 0), per_face=True)
    return mesh.finish(ob, bevel=0, sharp=6.0)


def slotted_head(name, material, radius, slot_deg, loc, dome=0.0006, height=0.0016, toward_x=1.0):
    """Slotted screw head built facing +Z at the origin, then set into a side of the gun."""
    prof = [(0.0, dome), (radius * 0.55, dome * 0.8), (radius * 0.9, dome * 0.15), (radius, -0.0003),
            (radius, -height)]
    ob = mesh.lathe(name, prof, material, segments=12)
    # V-cut slot: slanted walls shade apart from the head in any light
    cut = mesh.prism(name + "_cut", [(-0.0011, dome + 0.0006), (0.0, dome - 0.0005), (0.0011, dome + 0.0006)], radius * 3,
                     material, plane="YZ", bevel=0)
    mesh.boolean_cut(ob, cut)
    mesh.finish(ob, bevel=0, sharp=35.0)
    mesh.place(ob, rot=(0, 0, math.radians(slot_deg)))
    return mesh.place(ob, loc=loc, rot=(0, toward_x * math.pi / 2, 0))


# ----------------------------------------------------------------------------- build
def build():
    # Matte slate (Cerakote-like): mostly dielectric so the form reads against the dark rack board.
    slate = mesh.pbr_mat("GunSlate", "metal", tint=mesh.srgb(0x2D353B), rough=0.44, metal=0.68, normal_strength=0.28, max_size=256)
    chrome = mesh.pbr_mat("GunChrome", "metal", tint=mesh.srgb(0xBFC7CA), rough=0.20, metal=1.0, normal_strength=0.20, max_size=256)
    brass = mesh.pbr_mat("GunBrass", "metal", tint=mesh.srgb(0xC9A65A), rough=0.26, metal=1.0, normal_strength=0.22, max_size=256)
    walnut = mesh.pbr_mat("GunWalnut", "walnut", tint=mesh.srgb(0x4F2D18), rough=0.46, coat=0.12, normal_strength=0.42, max_size=256)
    emerald = mesh.srgb(0x5EF2C2)
    sight = mesh.mat("GunSight", emerald, rough=0.2, emission=emerald, strength=2.2)

    # ------------------------------------------------------------------ slide
    sec = [(0.0220, 0.0240), (0.0220, 0.0580), (0.0145, 0.0660), (-0.0145, 0.0660), (-0.0220, 0.0580),
           (-0.0220, 0.0240), (-0.0205, 0.0225), (0.0205, 0.0225)]
    slide = mesh.prism("GunSlide", sec, SLIDE_U1 - SLIDE_U0, slate, plane="XZ",
                       loc=(0, (SLIDE_U0 + SLIDE_U1) / 2, 0), bevel=0)
    cutters = [mesh.box("CutPort", (0.020, 0.046, 0.030), (0.016, 0.035, 0.062), slate, bevel=0)]
    cutters.append(mesh.box("CutRib", (0.0130, 0.198, 0.0018), (0, 0.035, 0.066), slate, bevel=0))   # sighting channel
    cutters.append(mesh.box("CutHammer", (0.0125, 0.0080, 0.0300), (0, -0.0850, 0.0365), slate, bevel=0))   # hammer slot
    for sx in (-1, 1):   # long machined flats along the front of the slide
        cutters.append(mesh.box(f"CutFlat{sx}", (0.0018, 0.054, 0.021), (sx * 0.022, 0.125, 0.040), slate, bevel=0))
    for cutter in cutters:   # one at a time: the port and the channel overlap, which a joined cutter cannot do
        mesh.boolean_cut(slide, cutter)
    mesh.finish(slide, bevel=0.0007, segments=2)
    cutters = []
    for sx in (-1, 1):   # rear cocking serrations, raked like the grip
        for k in range(9):
            cutters.append(mesh.box(f"CutSerr{sx}{k}", (0.0026, 0.0019, 0.030), (sx * 0.022, -0.0745 + k * 0.0052, 0.0405),
                                    slate, bevel=0, rot=(math.radians(-14), 0, 0)))
    mesh.boolean_cut(slide, mesh.join(cutters, "CutB"))
    mesh.finish(slide, bevel=0)

    # ------------------------------------------------------------------ barrel, bushing, muzzle collar
    flutes, per = 6, 6
    barrel = mesh.lathe("GunBarrel", [
        (0.0125, 0.0040), (0.0125, 0.0620), (0.0105, 0.0640), (0.0105, 0.1720), (0.0105, 0.1760), (0.0105, 0.1800),
        (0.0105, 0.2200), (0.0105, 0.2240), (0.0105, 0.2280), (0.0105, 0.2475), (0.0056, 0.2475), (0.0046, 0.2462),
    ], chrome, segments=flutes * per, axis="Y")
    weights = (0.0, 0.78, 1.0, 0.78, 0.0, 0.0)

    def flute(co):
        r = math.hypot(co.x, co.z)
        if r < 0.009 or not (0.1730 < co.y < 0.2270):
            return co
        ramp = 0.5 if (co.y < 0.178 or co.y > 0.222) else 1.0
        idx = round(math.atan2(co.z, co.x) / (math.tau / (flutes * per))) % per
        k = (r - 0.0017 * weights[idx] * ramp) / r
        return Vector((co.x * k, co.y, co.z * k))

    mesh.deform(barrel, flute)
    mesh.place(barrel, loc=(0, 0, BORE_V))
    mesh.finish(barrel, bevel=0, sharp=28.0)
    bore = mesh.lathe("GunBore", [(0.0046, 0.2464), (0.0046, 0.2300), (0.0, 0.2300)], slate, segments=14, axis="Y")
    bm = bmesh.new()   # the bore is seen from inside: its wall faces the axis, its end faces the muzzle
    bm.from_mesh(bore.data)
    wrong = [f for f in bm.faces if (f.normal.y < -0.5 if abs(f.normal.y) > 0.5 else
                                     f.normal.x * f.calc_center_median().x + f.normal.z * f.calc_center_median().z > 0)]
    if wrong:
        bmesh.ops.reverse_faces(bm, faces=wrong)
    bm.to_mesh(bore.data)
    bm.free()
    mesh.place(bore, loc=(0, 0, BORE_V))
    mesh.finish(mesh.lathe("GunBushing", [
        (0.0108, 0.1640), (0.0152, 0.1640), (0.0152, 0.1668), (0.0146, 0.1676), (0.0124, 0.1676), (0.0116, 0.1690),
        (0.0107, 0.1690),
    ], chrome, segments=20, axis="Y", loc=(0, 0, BORE_V)), bevel=0, sharp=30.0)
    mesh.finish(mesh.lathe("GunCollar", [
        (0.0104, 0.2285), (0.0128, 0.2285), (0.0136, 0.2294), (0.0136, 0.2322), (0.0129, 0.2328), (0.0129, 0.2344),
        (0.0136, 0.2350), (0.0136, 0.2378), (0.0129, 0.2384), (0.0129, 0.2400), (0.0140, 0.2408),
        (0.0140, 0.2482), (0.0131, 0.2500), (0.0082, 0.2500), (0.0070, 0.2488), (0.0070, 0.2470),
    ], brass, segments=24, axis="Y", loc=(0, 0, BORE_V)), bevel=0, sharp=30.0)

    # ------------------------------------------------------------------ frame: profile slab + beveled rail
    def frame_radius(u, v):
        if v < -0.122:
            return 0.0020
        if v < -0.014:
            return 0.0055
        if u < -0.072 and v < 0.013:
            return 0.0040
        return 0.0012

    frame = fillet([
        (0.1500, 0.0205, 0.0006), (-0.0860, 0.0205, 0.0050), (-0.1015, 0.0160, 0.0022), (-0.1010, 0.0105, 0.0022),
        (-0.0800, 0.0010, 0.0120), (-0.0700, -0.0160, 0.0150), (-0.0690, -0.0300, 0.0200),
        (-0.0815, -0.0780, 0.0600), (-0.0925, -0.1310, 0.0030), (-0.0440, -0.1310, 0.0030), (-0.0150, -0.0150, 0.0060),
        (-0.0120, -0.0060, 0.0020), (0.1400, -0.0060, 0.0060), (0.1500, 0.0040, 0.0020),
    ])
    fuller = fillet([(0.0660, -0.0012, 0.0035), (0.1340, -0.0012, 0.0035), (0.1340, 0.0080, 0.0035), (0.0660, 0.0080, 0.0035)],
                    steps=3)
    carved_slab("GunFrame", [frame], FRAME_HALF, frame_radius, slate, steps=3, pockets=[(fuller, 0.0010, True)])
    rail = [(0.0200, 0.0215), (-0.0200, 0.0215), (-0.0200, 0.0178), (-0.0170, 0.0148), (0.0170, 0.0148), (0.0200, 0.0178)]
    mesh.prism("GunRail", rail[::-1], 0.150 + 0.086, slate, plane="XZ", loc=(0, (0.150 - 0.086) / 2, 0),
               bevel=0.0005, segments=1)
    mesh.prism("GunButtPlate", [(-0.0962, -0.1350), (-0.0405, -0.1350), (-0.0418, -0.1304), (-0.0950, -0.1304)],
               0.0372, brass, plane="YZ", bevel=0.0012, segments=2)

    # ------------------------------------------------------------------ trigger guard and trigger
    guard_outer = fillet([(0.0580, 0.0020, 0.0), (-0.0220, 0.0020, 0.0), (-0.0260, -0.0360, 0.002),
                          (0.0500, -0.0360, 0.0090), (0.0580, -0.0240, 0.0100)], steps=4)
    guard_hole = fillet([(-0.0140, -0.0030, 0.002), (0.0505, -0.0030, 0.003), (0.0505, -0.0210, 0.0070),
                         (0.0440, -0.0290, 0.0070), (-0.0205, -0.0290, 0.002)], steps=4)
    carved_slab("GunGuard", [guard_outer, guard_hole], 0.0080, 0.0028, slate, steps=3)
    trigger = closed_spline([
        (0.0270, 0.0000), (0.0150, 0.0010), (0.0140, -0.0090), (0.0150, -0.0180), (0.0185, -0.0260), (0.0225, -0.0285),
        (0.0252, -0.0265), (0.0228, -0.0200), (0.0222, -0.0120), (0.0250, -0.0055),
    ], step=0.005)
    carved_slab("GunTrigger", [trigger], 0.0035, 0.0013, brass, steps=2)

    # ------------------------------------------------------------------ hammer (ring spur)
    hammer = closed_spline([
        (-0.0823, 0.0420), (-0.0850, 0.0485), (-0.0915, 0.0512), (-0.0980, 0.0485), (-0.1007, 0.0420),
        (-0.0985, 0.0358), (-0.0945, 0.0300), (-0.0935, 0.0170), (-0.0835, 0.0170), (-0.0832, 0.0290), (-0.0826, 0.0360),
    ], step=0.005)
    carved_slab("GunHammer", [hammer, circle(-0.0915, 0.0420, 0.0047, 12, clockwise=True)], 0.0042, 0.0011, chrome,
                steps=2)
    mesh.cylinder("GunFiringPin", 0.0022, 0.0020, (0, -0.0806, 0.0465), chrome, axis="Y", verts=8, bevel=0)

    # ------------------------------------------------------------------ walnut scales with cut checkering
    top_v, low_v = -0.0100, -0.1270
    scale = fillet([
        (front_strap_u(top_v) - 0.0040, top_v, 0.0050), (back_strap_u(top_v) + 0.0040, top_v, 0.0050),
        (back_strap_u(low_v) + 0.0040, low_v, 0.0035), (front_strap_u(low_v) - 0.0040, low_v, 0.0035),
    ])
    c_top, c_low, inset, cham = -0.0195, -0.1180, 0.0098, 0.0045
    region = [
        (front_strap_u(c_top) - inset - cham, c_top), (back_strap_u(c_top) + inset + cham, c_top),
        (back_strap_u(c_top - cham) + inset, c_top - cham), (back_strap_u(c_low + cham) + inset, c_low + cham),
        (back_strap_u(c_low) + inset + cham, c_low), (front_strap_u(c_low) - inset - cham, c_low),
        (front_strap_u(c_low + cham) - inset, c_low + cham), (front_strap_u(c_top - cham) - inset, c_top - cham),
    ]
    x_mid, half = 0.0195, 0.0040
    parts = [
        carved_slab("GunScaleR", [scale], half, 0.0030, walnut, x_mid=x_mid, steps=3, pockets=[(region, 0.0008, False)],
                    one_sided=True),
        checkering("GunCheckerR", region, x_mid + half - 0.00008, 0.00075, walnut),
    ]
    screw_v = -0.0690
    screw_u = (front_strap_u(screw_v) + back_strap_u(screw_v)) / 2
    parts.append(mesh.finish(mesh.lathe("GunEscutcheonR", [
        (0.0054, 0.0228), (0.0054, 0.0240), (0.0048, 0.0246), (0.0034, 0.0246), (0.0030, 0.0241), (0.0, 0.0241),
    ], brass, segments=14, axis="X", loc=(0, screw_u, screw_v)), bevel=0, sharp=30.0))
    parts.append(slotted_head("GunGripScrewR", chrome, 0.0029, 35, (0.0243, screw_u, screw_v), dome=0.0004))
    for p in parts:
        mesh.mirror_x(p, p.name[:-1] + "L")

    # ------------------------------------------------------------------ sights
    mesh.prism("GunFrontSight", [(0.1470, 0.0655), (0.1650, 0.0655), (0.1562, 0.0740), (0.1470, 0.0740)], 0.0046,
               slate, plane="YZ", bevel=0.0005, segments=1)
    mesh.cylinder("GunFrontDot", 0.0015, 0.0012, (0, 0.1468, 0.0709), sight, axis="Y", verts=8, bevel=0)
    mesh.cylinder("GunFrontVial", 0.0012, 0.0052, (0, 0.1522, 0.0709), sight, axis="X", verts=8, bevel=0)
    rear = [(-0.0140, 0.0655), (0.0140, 0.0655), (0.0140, 0.0722), (0.0122, 0.0740), (0.0032, 0.0740), (0.0032, 0.0702),
            (-0.0032, 0.0702), (-0.0032, 0.0740), (-0.0122, 0.0740), (-0.0140, 0.0722)]
    mesh.prism("GunRearSight", rear, 0.0150, slate, plane="XZ", loc=(0, -0.0755, 0), bevel=0.0005, segments=1)
    for sx in (-1, 1):
        mesh.cylinder(f"GunRearDot{sx}", 0.0016, 0.0012, (sx * 0.0086, -0.0832, 0.0709), sight, axis="Y", verts=8, bevel=0)

    # ------------------------------------------------------------------ controls and pins (left side = -x)
    xl = -FRAME_HALF
    mesh.prism("GunSlideStop", [(0.0040, 0.0070), (0.0330, 0.0082), (0.0390, 0.0108), (0.0330, 0.0136), (0.0040, 0.0146)],
               0.0036, chrome, plane="YZ", loc=(xl - 0.0012, 0, 0), bevel=0.0006, segments=1)
    mesh.box("GunSlideStopPad", (0.0030, 0.0090, 0.0056), (xl - 0.0036, 0.0090, 0.0108), chrome, bevel=0.0006, segments=1)
    mesh.prism("GunSafety", [(-0.0760, 0.0020), (-0.0520, 0.0048), (-0.0480, 0.0090), (-0.0520, 0.0128), (-0.0760, 0.0128)],
               0.0036, chrome, plane="YZ", loc=(xl - 0.0012, 0, 0), bevel=0.0006, segments=1)
    mesh.box("GunSafetyShelf", (0.0036, 0.0120, 0.0030), (xl - 0.0040, -0.0560, 0.0112), chrome, bevel=0.0006, segments=1)
    mesh.cylinder("GunMagButton", 0.0036, 0.0050, (xl - 0.0012, -0.0235, -0.0015), chrome, axis="X", verts=10,
                  bevel=0.0005, segments=1)
    for sx in (-1, 1):
        for u, v, r in ((-0.0660, 0.0075, 0.0024), (0.0200, 0.0030, 0.0020)) if sx > 0 else ((0.0200, 0.0030, 0.0020),):
            mesh.cylinder(f"GunPin{sx}{u}", r, 0.0020, (sx * FRAME_HALF, u, v), chrome, axis="X", verts=8, bevel=0)

    mesh.merge_by_material("WeaponGun")
