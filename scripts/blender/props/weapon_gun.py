"""Full-size service pistol (no maker, no marks): about 210 x 140 x 32 mm. Blued slide, parkerised
frame, bare steel barrel that lies flush in its bushing, checkered walnut scales.

Everything that moves with the slide has a material whose name starts with "GunSlide"; the game
builds the moving part from those meshes.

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

BORE_V = 0.0275           # barrel axis height
SLIDE_U0, SLIDE_U1 = -0.0840, 0.1100
SLIDE_HALF = 0.0130
FRAME_HALF = 0.0113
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
    slide_mat = mesh.pbr_mat("GunSlide", "metal", tint=mesh.srgb(0x3A3B3E), rough=0.36, metal=1.0, normal_strength=0.12, max_size=256)
    frame_mat = mesh.pbr_mat("GunFrame", "metal", tint=mesh.srgb(0x343536), rough=0.55, metal=1.0, normal_strength=0.2, max_size=256)
    bare = mesh.pbr_mat("GunBarrel", "metal", tint=mesh.srgb(0xA8AAAB), rough=0.3, metal=1.0, normal_strength=0.12, max_size=256)
    small = mesh.pbr_mat("GunSteel", "metal", tint=mesh.srgb(0x4A4B4D), rough=0.34, metal=1.0, normal_strength=0.12, max_size=256)
    wood = mesh.pbr_mat("GunWalnut", "walnut", tint=mesh.srgb(0x4F2D18), rough=0.5, coat=0.1, normal_strength=0.4, max_size=256)
    dot = mesh.mat("GunSlideDot", mesh.srgb(0xD8D6C4), rough=0.5)

    # ------------------------------------------------------------------ slide: rounded top, flat sides
    top = 0.0398
    sec = [(SLIDE_HALF, 0.0122), (SLIDE_HALF, 0.0318), (0.0121, 0.0352), (0.0098, 0.0380), (0.0062, 0.0395), (0.0030, top)]
    sec = sec + [(-x, y) for x, y in reversed(sec)]
    mid = (SLIDE_U0 + SLIDE_U1) / 2
    slide = mesh.prism("GunSlideBody", sec, SLIDE_U1 - SLIDE_U0, slide_mat, plane="XZ", loc=(0, mid, 0), bevel=0)
    cutters = [
        mesh.box("CutPort", (0.0200, 0.0290, 0.0200), (0.0070, 0.0165, 0.0360), slide_mat, bevel=0),
        mesh.box("CutHammer", (0.0092, 0.0120, 0.0190), (0, SLIDE_U0, 0.0215), slide_mat, bevel=0),
        mesh.cylinder("CutBush", 0.0089, 0.0024, (0, SLIDE_U1, BORE_V), slide_mat, axis="Y", verts=32, bevel=0),
        mesh.cylinder("CutPlug", 0.0046, 0.0030, (0, SLIDE_U1, 0.0166), slide_mat, axis="Y", verts=20, bevel=0),
    ]
    for sx in (-1, 1):   # the nose is relieved, so the front half is slimmer than the breech
        cutters.append(mesh.box(f"CutNose{sx}", (0.0016, 0.0700, 0.0100), (sx * SLIDE_HALF, 0.0790, 0.0150), slide_mat, bevel=0))
    for c in cutters:
        mesh.boolean_cut(slide, c)
    mesh.finish(slide, bevel=0.0005, segments=2)
    cutters = []
    for sx in (-1, 1):   # cocking serrations
        for k in range(11):
            cutters.append(mesh.box(f"CutSerr{sx}{k}", (0.0016, 0.0013, 0.0200), (sx * SLIDE_HALF, -0.0765 + k * 0.0029, 0.0235),
                                    slide_mat, bevel=0, rot=(math.radians(-10), 0, 0)))
    mesh.boolean_cut(slide, mesh.join(cutters, "CutB"))
    mesh.finish(slide, bevel=0)
    # bushing ring and recoil-spring plug, set in their seats
    mesh.finish(mesh.lathe("GunSlideBushing", [
        (0.0069, 0.1070), (0.0069, 0.1098), (0.0073, 0.1102), (0.0083, 0.1102), (0.0087, 0.1098), (0.0087, 0.1070)],
        slide_mat, segments=32, axis="Y", loc=(0, 0, BORE_V)), bevel=0, sharp=30.0)
    mesh.finish(mesh.lathe("GunSlidePlug", [
        (0.0, 0.1088), (0.0016, 0.1088), (0.0022, 0.1096), (0.0038, 0.1096), (0.0043, 0.1091), (0.0043, 0.1070)],
        slide_mat, segments=20, axis="Y", loc=(0, 0, 0.0166)), bevel=0, sharp=30.0)
    mesh.box("GunSlideExtractor", (0.0012, 0.0300, 0.0042), (SLIDE_HALF - 0.0002, -0.0145, 0.0292), slide_mat, bevel=0.0004, segments=1)
    mesh.cylinder("GunSlidePin", 0.0019, 0.0010, (0, SLIDE_U0 - 0.0001, 0.0335), slide_mat, axis="Y", verts=14, bevel=0.0003, segments=1)

    # ------------------------------------------------------------------ sights
    mesh.prism("GunSlideFrontSight", [(0.0890, 0.0388), (0.1030, 0.0388), (0.0985, 0.0450), (0.0905, 0.0450)], 0.0034,
               slide_mat, plane="YZ", bevel=0.0003, segments=1)
    mesh.cylinder("GunSlideFrontDot", 0.0009, 0.0006, (0, 0.0900, 0.0434), dot, axis="Y", verts=12, bevel=0)
    rear = [(-0.0098, 0.0384), (0.0098, 0.0384), (0.0092, 0.0438), (0.0082, 0.0450), (0.0019, 0.0450), (0.0019, 0.0418),
            (-0.0019, 0.0418), (-0.0019, 0.0450), (-0.0082, 0.0450), (-0.0092, 0.0438)]
    mesh.prism("GunSlideRearSight", rear, 0.0110, slide_mat, plane="XZ", loc=(0, -0.0725, 0), bevel=0.0003, segments=1)
    for sx in (-1, 1):
        mesh.cylinder(f"GunSlideRearDot{sx}", 0.0009, 0.0006, (sx * 0.0050, -0.0780, 0.0434), dot, axis="Y", verts=12, bevel=0)

    # ------------------------------------------------------------------ barrel: stays with the frame, 0.6 mm proud of the bushing
    mesh.finish(mesh.lathe("GunBarrelTube", [
        (0.0068, 0.0200), (0.0068, 0.1098), (0.0062, 0.1106), (0.0053, 0.1106), (0.0047, 0.1098), (0.0045, 0.1090)],
        bare, segments=32, axis="Y", loc=(0, 0, BORE_V)), bevel=0, sharp=30.0)
    bore = mesh.lathe("GunBore", [(0.0045, 0.1092), (0.0045, 0.0900), (0.0, 0.0900)], frame_mat, segments=20, axis="Y")
    bm = bmesh.new()   # seen from inside: the wall faces the axis, the end faces the muzzle
    bm.from_mesh(bore.data)
    wrong = [f for f in bm.faces if (f.normal.y < -0.5 if abs(f.normal.y) > 0.5 else
                                     f.normal.x * f.calc_center_median().x + f.normal.z * f.calc_center_median().z > 0)]
    if wrong:
        bmesh.ops.reverse_faces(bm, faces=wrong)
    bm.to_mesh(bore.data)
    bm.free()
    mesh.place(bore, loc=(0, 0, BORE_V))
    # chamber hood, which closes the ejection port at rest
    mesh.box("GunBarrelHood", (0.0190, 0.0272, 0.0165), (0.0022, 0.0165, 0.0302), bare, bevel=0.0012, segments=2)

    # ------------------------------------------------------------------ frame
    def frame_radius(u, v):
        if v < -0.088:
            return 0.0012
        if v < -0.012:
            return 0.0045
        if u < -0.070 and v < 0.008:
            return 0.0032
        return 0.0009

    frame = fillet([
        (0.1030, 0.0124, 0.0006), (-0.0850, 0.0124, 0.0030), (-0.0990, 0.0098, 0.0018), (-0.0985, 0.0058, 0.0018),
        (-0.0800, -0.0020, 0.0110), (-0.0705, -0.0140, 0.0140), (-0.0690, -0.0300, 0.0200),
        (-0.0775, -0.0600, 0.0500), (back_strap_u(-0.0920), -0.0920, 0.0020), (front_strap_u(-0.0920), -0.0920, 0.0020),
        (-0.0150, -0.0150, 0.0050), (-0.0120, -0.0060, 0.0020), (0.0960, -0.0046, 0.0040), (0.1030, 0.0020, 0.0024),
    ])
    carved_slab("GunFrameBody", [frame], FRAME_HALF, frame_radius, frame_mat, steps=3)
    # front strap grooves that the fingers hold
    for k in range(7):
        x = -0.0066 + k * 0.0022
        a, b = -0.0260, -0.0860
        mesh.box(f"GunStrap{k}", (0.0011, 0.0008, (a - b) * 1.03), (x, front_strap_u((a + b) / 2) + 0.0001, (a + b) / 2), frame_mat,
                 bevel=0, rot=(-math.atan(0.25), 0, 0))
    mesh.prism("GunMagFloor", [(back_strap_u(-0.0920) + 0.0035, -0.0965), (front_strap_u(-0.0920) + 0.0015, -0.0965),
                               (front_strap_u(-0.0920) + 0.0010, -0.0916), (back_strap_u(-0.0920) + 0.0045, -0.0916)],
               0.0216, small, plane="YZ", bevel=0.0009, segments=2)

    # ------------------------------------------------------------------ trigger guard, trigger, hammer
    outer = fillet([(0.0540, 0.0000, 0.0), (-0.0200, 0.0000, 0.0), (-0.0235, -0.0325, 0.002),
                    (0.0440, -0.0325, 0.0120), (0.0530, -0.0200, 0.0120)], steps=5)
    hole = fillet([(-0.0140, -0.0048, 0.002), (0.0480, -0.0048, 0.003), (0.0482, -0.0180, 0.0090),
                   (0.0405, -0.0287, 0.0090), (-0.0190, -0.0287, 0.002)], steps=5)
    carved_slab("GunFrameGuard", [outer, hole], 0.0052, 0.0016, frame_mat, steps=3)
    trigger = closed_spline([
        (0.0265, 0.0000), (0.0160, 0.0010), (0.0148, -0.0090), (0.0152, -0.0170), (0.0182, -0.0240), (0.0215, -0.0262),
        (0.0234, -0.0246), (0.0212, -0.0185), (0.0208, -0.0110), (0.0240, -0.0055)], step=0.003)
    carved_slab("GunTrigger", [trigger], 0.0038, 0.0014, small, steps=3)
    hammer = closed_spline([
        (-0.0838, 0.0240), (-0.0858, 0.0292), (-0.0905, 0.0318), (-0.0958, 0.0298), (-0.0982, 0.0245),
        (-0.0962, 0.0196), (-0.0930, 0.0150), (-0.0920, 0.0040), (-0.0838, 0.0040), (-0.0834, 0.0130), (-0.0834, 0.0190)], step=0.003)
    carved_slab("GunHammer", [hammer, circle(-0.0912, 0.0248, 0.0032, 16, clockwise=True)], 0.0036, 0.0009, small, steps=2)

    # ------------------------------------------------------------------ walnut scales, checkered, two screws each
    top_v, low_v = -0.0080, -0.0890
    scale = fillet([
        (front_strap_u(top_v) - 0.0050, top_v, 0.0050), (back_strap_u(top_v) + 0.0060, top_v, 0.0060),
        (back_strap_u(low_v) + 0.0032, low_v, 0.0030), (front_strap_u(low_v) - 0.0032, low_v, 0.0030)])
    c_top, c_low, inset, cham = -0.0255, -0.0775, 0.0072, 0.0050
    region = [
        (front_strap_u(c_top) - inset - cham, c_top), (back_strap_u(c_top) + inset + cham, c_top),
        (back_strap_u(c_top - cham) + inset, c_top - cham), (back_strap_u(c_low + cham) + inset, c_low + cham),
        (back_strap_u(c_low) + inset + cham, c_low), (front_strap_u(c_low) - inset - cham, c_low),
        (front_strap_u(c_low + cham) - inset, c_low + cham), (front_strap_u(c_top - cham) - inset, c_top - cham)]
    x_mid, half = 0.0130, 0.0032
    parts = [
        carved_slab("GunScaleR", [scale], half, 0.0026, wood, x_mid=x_mid, steps=4, pockets=[(region, 0.0006, False)], one_sided=True),
        checkering("GunCheckerR", region, x_mid + half - 0.00005, 0.00055, wood, a=0.0024, b=0.0015)]
    for i, v in enumerate((-0.0170, -0.0832)):
        u = (front_strap_u(v) + back_strap_u(v)) / 2
        parts.append(slotted_head(f"GunGripScrew{i}R", small, 0.0028, (35, -20)[i], (x_mid + half + 0.0001, u, v), dome=0.0004))
    for p in parts:
        mesh.mirror_x(p, p.name[:-1] + "L")

    # ------------------------------------------------------------------ controls and pins (left side = -x)
    xl = -FRAME_HALF
    mesh.prism("GunSlideStop", [(0.0030, 0.0040), (0.0300, 0.0050), (0.0350, 0.0072), (0.0300, 0.0096), (0.0030, 0.0104)],
               0.0024, small, plane="YZ", loc=(xl - 0.0010, 0, 0), bevel=0.0005, segments=1)
    mesh.box("GunSlideStopPad", (0.0022, 0.0080, 0.0044), (xl - 0.0030, 0.0070, 0.0078), small, bevel=0.0005, segments=1)
    mesh.prism("GunSafety", [(-0.0750, 0.0010), (-0.0550, 0.0030), (-0.0510, 0.0062), (-0.0550, 0.0092), (-0.0750, 0.0092)],
               0.0024, small, plane="YZ", loc=(xl - 0.0010, 0, 0), bevel=0.0005, segments=1)
    mesh.box("GunSafetyShelf", (0.0028, 0.0120, 0.0024), (xl - 0.0030, -0.0590, 0.0076), small, bevel=0.0005, segments=1)
    mesh.cylinder("GunMagButton", 0.0036, 0.0036, (xl - 0.0010, -0.0205, -0.0040), small, axis="X", verts=18, bevel=0.0004, segments=1)
    for sx in (-1, 1):
        for u, v, r in ((-0.0800, 0.0060, 0.0019), (-0.0350, 0.0030, 0.0017), (0.0205, 0.0010, 0.0017), (0.0480, 0.0068, 0.0022)):
            mesh.cylinder(f"GunPin{sx}{u}", r, 0.0012, (sx * FRAME_HALF, u, v), small, axis="X", verts=14, bevel=0.0002, segments=1)

    mesh.merge_by_material("WeaponGun")
