"""Boss's executive desk: waterfall walnut slab, reeded modesty panels, brass inlay, flush
leather blotter and a brass / emerald-glass banker's lamp.

Desk-local Three.js frame: origin on the floor under the desk centre, long axis along Z,
visitor side -X, boss side +X (kneehole). All numbers below are Three.js meters; `tbox`
and `mesh.T` convert to Blender.
"""
import math

import bmesh
from mathutils import Vector

from lib import mesh, specs

OUTPUT = "boss-desk.glb"

TOP = specs.BOSS_DESK_TOP_Y  # 0.7725, the flat work surface
SLAB = 0.068  # slab / waterfall thickness
HALF_X = 0.56  # slab half depth
HALF_Z = 1.275  # slab half length
FOOT = 0.08  # walnut starts here; plinth + brass reveal below
UNDER = TOP - SLAB  # underside of the top
INNER_Z = HALF_Z - SLAB  # inner face of the waterfall end panels
KNEE_Z = 0.57  # kneehole half width (pedestal gable faces)
MOD_X = -0.495  # modesty backing, visitor face (rails stand 20 mm proud of it)
RAIL_X = -0.515  # rail / stile faces
LAMP = (0.42, -1.02)  # lamp base centre (x, z)
SHADE_TILT = 9.0  # degrees about the shade axis; the opening tips toward the desk centre (-X)

# Game keep-out areas on the top (x0, x1, z0, z1).
FOLDERS = [(x0, x0 + 0.24, z0, z0 + 0.32) for x0 in (-0.36, 0.02) for z0 in (-1.08, -0.60, -0.12)]
CRT = (-0.34, 0.50, 0.30, 1.08)
BLOTTER = (0.00, 0.50, -0.42, 0.26)


# ----------------------------------------------------------------------------- local helpers
def tbox(name, xs, ys, zs, material, bevel=0.002, segments=2):
    """Box from Three.js extents (x0, x1), (y0, y1), (z0, z1)."""
    (x0, x1), (y0, y1), (z0, z1) = sorted(xs), sorted(ys), sorted(zs)
    ob = mesh.box(name, (x1 - x0, z1 - z0, y1 - y0),
                  mesh.T((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), material, bevel, segments)
    return ob if bevel > 0 else mesh.finish(ob, 0)  # an unbevelled box still needs its sharp edges marked


def bounds3(ob):
    """Object bounds in Three.js space: (min xyz), (max xyz)."""
    xs = [v.co.x for v in ob.data.vertices]
    ys = [v.co.z for v in ob.data.vertices]
    zs = [-v.co.y for v in ob.data.vertices]
    return (min(xs), min(ys), min(zs)), (max(xs), max(ys), max(zs))


def uv_grain(ob, scale=0.5, vertical=False):
    """Box UVs with the wood grain (`u` below, texture V) along the desk's long axis (Three.js Z = Blender Y).

    Faces that look along that axis (waterfall ends, gables) get vertical grain that continues
    the top's U over the edge, as a real waterfall mitre does. `vertical=True` runs the grain
    up the part (reeds and stiles). Local helper: mesh.uv_box cannot keep U on one world axis
    for both the top and the side faces."""
    me = ob.data
    uv = me.uv_layers.get("UVMap") or me.uv_layers.new(name="UVMap")
    for poly in me.polygons:
        n = poly.normal
        ax = max(range(3), key=lambda i: abs(n[i]))
        for li in poly.loop_indices:
            co = me.vertices[me.loops[li].vertex_index].co
            if vertical:
                u, v = co.z, (co.y if ax == 0 else co.x if ax == 1 else co.y)
            elif ax == 1:  # end faces: fold the grain down
                sign = 1.0 if n.y > 0 else -1.0
                u, v = co.y + sign * (TOP - co.z), co.x
            elif ax == 0:
                u, v = co.y, co.z
            else:
                u, v = co.y, co.x
            uv.data[li].uv = (v * scale, u * scale)  # the walnut scan has its grain along V
    return ob


def reed_outline(s0, s1, n, bulge, gap, back, segs=5):
    """(s, d) section of n convex reeds between s0 and s1; d is the distance out of the groove plane."""
    pitch = (s1 - s0) / n
    w = pitch / 2 - gap / 2
    pts = [(s0, 0.0)]
    for i in range(n):
        c = s0 + (i + 0.5) * pitch
        for k in range(segs + 1):
            t = math.pi * k / segs
            pts.append((c - w * math.cos(t), bulge * math.sin(t)))
    pts += [(s1, 0.0), (s1, -back), (s0, -back)]
    return pts


def arc(cx, cy, r, a0, a1, steps):
    return [(cx + r * math.cos(math.radians(a0 + (a1 - a0) * i / steps)),
             cy + r * math.sin(math.radians(a0 + (a1 - a0) * i / steps))) for i in range(steps + 1)]


# ----------------------------------------------------------------------------- desk body
def build_walnut(walnut, plinth, brass):
    parts = []

    # Waterfall slab: one U-shaped section (top + two full-height end panels), outer corners R20.
    r = 0.020
    section = ([(HALF_Z, FOOT)]
               + arc(HALF_Z - r, TOP - r, r, 0, 90, 5)
               + arc(-HALF_Z + r, TOP - r, r, 90, 180, 5)
               + [(-HALF_Z, FOOT), (-INNER_Z, FOOT), (-INNER_Z, UNDER), (INNER_Z, UNDER), (INNER_Z, FOOT)])
    slab = mesh.prism("Slab", section, 2 * HALF_X, walnut, plane="YZ", bevel=0.0035, segments=2)
    # Blotter pocket (cut after the slab bevel so the pocket rim stays a crisp shadow gap).
    bx0, bx1, bz0, bz1 = BLOTTER
    bcx, bcz = (bx0 + bx1) / 2, (bz0 + bz1) / 2
    cutter = mesh.prism("PocketCut", mesh.rounded_rect(bx1 - bx0 + 0.005, bz1 - bz0 + 0.005, 0.0085), 0.02,
                        walnut, plane="XY", loc=mesh.T(bcx, TOP - 0.0045 + 0.01, bcz), bevel=0)
    mesh.boolean_cut(slab, cutter)
    mesh.finish(slab, 0)
    parts.append(uv_grain(slab))

    # Visitor side: modesty backing, rails, stiles and three reeded fields.
    parts.append(uv_grain(tbox("ModestyBack", (MOD_X, MOD_X + 0.025), (FOOT, UNDER), (-INNER_Z, INNER_Z), walnut, bevel=0)))
    rail_top, rail_bot = 0.655, 0.125
    parts.append(uv_grain(tbox("RailTop", (RAIL_X, MOD_X), (rail_top, UNDER), (-INNER_Z, INNER_Z), walnut)))
    parts.append(uv_grain(tbox("RailBottom", (RAIL_X, MOD_X), (FOOT, rail_bot), (-INNER_Z, INNER_Z), walnut)))
    stile_w, mid_w = 0.030, 0.068
    stiles = [(-INNER_Z, -INNER_Z + stile_w), (INNER_Z - stile_w, INNER_Z),
              (-KNEE_Z - mid_w / 2, -KNEE_Z + mid_w / 2), (KNEE_Z - mid_w / 2, KNEE_Z + mid_w / 2)]
    for i, (z0, z1) in enumerate(stiles):
        parts.append(uv_grain(tbox(f"Stile{i}", (RAIL_X, MOD_X), (rail_bot, rail_top), (z0, z1), walnut), vertical=True))
    fields = [(-INNER_Z + stile_w, -KNEE_Z - mid_w / 2, 16), (-KNEE_Z + mid_w / 2, KNEE_Z - mid_w / 2, 30),
              (KNEE_Z + mid_w / 2, INNER_Z - stile_w, 16)]
    groove_x = MOD_X - 0.008
    for i, (z0, z1, n) in enumerate(fields):
        outline = [(groove_x - d, s) for s, d in reed_outline(-z1, -z0, n, 0.0105, 0.003, 0.010, segs=6)]
        reeds = mesh.prism(f"Reeds{i}", outline, rail_top - rail_bot + 0.004, walnut, plane="XY",
                           loc=(0, 0, (rail_top + rail_bot) / 2), bevel=0)
        parts.append(uv_grain(reeds, vertical=True))
    # Brass inlay strips let into the two middle stiles.
    for s in (-1, 1):
        tbox("InlayStile", (RAIL_X - 0.0007, RAIL_X + 0.004), (rail_bot + 0.012, rail_top - 0.012),
             (s * KNEE_Z - 0.004, s * KNEE_Z + 0.004), brass, bevel=0.0004, segments=1)

    # Drawer pedestals at both ends (boss side fronts), with dark shadow gaps and brass edge pulls.
    front_x = 0.504
    for s in (-1, 1):
        z_in, z_out = s * KNEE_Z, s * INNER_Z
        parts.append(uv_grain(tbox("Gable", (MOD_X + 0.025, front_x + 0.002), (FOOT, UNDER), (z_in, z_in + s * 0.020), walnut)))
        parts.append(uv_grain(tbox("Carcass", (MOD_X + 0.025, front_x - 0.020), (FOOT, UNDER), (z_in + s * 0.020, z_out), walnut, bevel=0)))
        tbox("DrawerShadow", (front_x - 0.020, front_x - 0.018), (FOOT, UNDER), (z_in + s * 0.020, z_out), plinth, bevel=0)
        za, zb = z_in + s * 0.023, z_out - s * 0.003
        for y0, y1 in ((0.5505, 0.7005), (0.3975, 0.5475), (0.085, 0.3945)):
            parts.append(uv_grain(tbox("DrawerFront", (front_x - 0.018, front_x), (y0, y1), (za, zb), walnut, bevel=0.0025)))
            zc = (za + zb) / 2
            tbox("DrawerPull", (front_x - 0.002, front_x + 0.013), (y1 - 0.024, y1 - 0.016), (zc - 0.085, zc + 0.085),
                 brass, bevel=0.0015)

    # Pencil drawer under the top (above the kneehole's 0.66 clearance).
    parts.append(uv_grain(tbox("PencilDrawer", (0.02, 0.492), (0.664, UNDER), (-0.50, 0.50), walnut, bevel=0.0025)))
    tbox("PencilPull", (0.490, 0.505), (0.676, 0.684), (-0.085, 0.085), brass, bevel=0.0015)

    body = mesh.join(parts, "WalnutBody")
    return body


def build_plinth(plinth, brass):
    """Recessed dark plinth with a brushed-brass reveal band under every walnut part."""
    for s in (-1, 1):
        tbox("PlinthEnd", (-0.535, 0.535), (0, 0.067), (s * 1.205, s * 1.250), plinth, bevel=0.0015)
        tbox("PlinthPed", (-0.492, 0.478), (0, 0.067), (s * 0.597, s * 1.21), plinth, bevel=0.0015)
        tbox("RevealEnd", (-0.553, 0.553), (0.066, FOOT), (s * 1.205, s * 1.268), brass, bevel=0.001, segments=1)
        tbox("RevealPed", (-0.508, 0.497), (0.066, FOOT), (s * 0.577, s * 1.21), brass, bevel=0.001, segments=1)
    tbox("PlinthMod", (-0.4915, -0.476), (0, 0.067), (-0.60, 0.60), plinth, bevel=0)
    tbox("RevealMod", (-0.508, -0.4775), (0.066, FOOT), (-0.58, 0.58), brass, bevel=0.001, segments=1)


def build_edge_inlay(brass):
    """Brass line let into both long edges of the slab, following the waterfall fold."""
    a, b = 0.031, 0.037
    section = [(HALF_Z - a, FOOT + 0.0005), (HALF_Z - a, TOP - a), (-HALF_Z + a, TOP - a), (-HALF_Z + a, FOOT + 0.0005),
               (-HALF_Z + b, FOOT + 0.0005), (-HALF_Z + b, TOP - b), (HALF_Z - b, TOP - b), (HALF_Z - b, FOOT + 0.0005)]
    for s in (-1, 1):
        mesh.prism("EdgeInlay", section, 0.004, brass, plane="YZ", loc=(s * (HALF_X - 0.0012), 0, 0), bevel=0)


def build_blotter(leather, plinth, brass):
    x0, x1, z0, z1 = BLOTTER
    w, h = x1 - x0, z1 - z0
    cx, cz = (x0 + x1) / 2, (z0 + z1) / 2
    # Dark tray lining the pocket so the shadow gap reads black, then the pad itself.
    mesh.prism("BlotterTray", mesh.rounded_rect(w + 0.0046, h + 0.0046, 0.0083), 0.0012, plinth, plane="XY",
               loc=mesh.T(cx, TOP - 0.0038, cz), bevel=0)
    pad_top = TOP - 0.0006
    mesh.prism("BlotterPad", mesh.rounded_rect(w, h, 0.006), 0.0028, leather, plane="XY",
               loc=mesh.T(cx, pad_top - 0.0014, cz), bevel=0.0006, segments=1)
    # Brass corner accents, flush with the walnut (top at TOP - 0.1 mm).
    leg, r = 0.046, 0.006
    for sx in (-1, 1):
        for sz in (-1, 1):
            corner = [(w / 2, h / 2 - leg)] + arc(w / 2 - r, h / 2 - r, r, 0, 90, 4) + [(w / 2 - leg, h / 2)]
            outline = [(sx * a, sz * b) for a, b in corner]
            mesh.prism("BlotterCorner", outline, 0.0010, brass, plane="XY", loc=mesh.T(cx, TOP - 0.0006, cz), bevel=0)


def build_nameplate(brass, plinth):
    """Brass wedge on the visitor strip with a dark engraved-plate inset on its sloped face."""
    z_len = 0.24
    wedge = [(-0.538, TOP), (-0.470, TOP), (-0.482, TOP + 0.056), (-0.497, TOP + 0.056)]
    mesh.prism("Nameplate", wedge, z_len, brass, plane="XZ", bevel=0.002)
    (ax, ay), (bx, by) = wedge[0], wedge[3]
    dx, dy = bx - ax, by - ay
    ln = math.hypot(dx, dy)
    nx, ny = -dy / ln, dx / ln  # outward normal of the sloped face (toward -X, up)
    p0 = (ax + dx * 0.16, ay + dy * 0.16)
    p1 = (ax + dx * 0.84, ay + dy * 0.84)
    off0, off1 = -0.001, 0.0007
    plate = [(p0[0] + nx * off0, p0[1] + ny * off0), (p1[0] + nx * off0, p1[1] + ny * off0),
             (p1[0] + nx * off1, p1[1] + ny * off1), (p0[0] + nx * off1, p0[1] + ny * off1)]
    mesh.prism("NameplateInset", plate, z_len - 0.03, plinth, plane="XZ", bevel=0)


# ----------------------------------------------------------------------------- banker's lamp
def shade_mesh(name, material, radius=0.055, length=0.26, arc_segs=14, cap_rings=5, thickness=0.003):
    """Classic trough shade: half cylinder with quarter-sphere ends, axis along Blender Y, dome +Z.

    Built as a closed shell (outer skin, inner skin, rim) so the normals come out right."""
    bm = bmesh.new()

    def skin(rad, half_len):
        half_cyl = length / 2 - radius
        stations = [(-half_len, 0.0)]
        for k in range(cap_rings - 1, -1, -1):
            t = math.radians(90.0 * k / cap_rings)
            stations.append((-(half_cyl + (half_len - half_cyl) * math.sin(t)), rad * math.cos(t)))
        stations += [(-a, rr) for a, rr in reversed(stations[:-1])]
        rings = []
        for a, rr in stations:
            if rr < 1e-6:
                rings.append([bm.verts.new((0.0, a, 0.0))] * (arc_segs + 1))
            else:
                rings.append([bm.verts.new((rr * math.cos(math.pi * j / arc_segs), a, rr * math.sin(math.pi * j / arc_segs)))
                              for j in range(arc_segs + 1)])
        for ra, rb in zip(rings, rings[1:]):
            for j in range(arc_segs):
                vs = []
                for v in (ra[j], ra[j + 1], rb[j + 1], rb[j]):
                    if v not in vs:
                        vs.append(v)
                bm.faces.new(vs)
        return rings

    outer = skin(radius, length / 2)
    inner = skin(radius - thickness, length / 2 - thickness)
    for j in (0, arc_segs):
        for k in range(len(outer) - 1):
            bm.faces.new((outer[k][j], outer[k + 1][j], inner[k + 1][j], inner[k][j]))
    ob = mesh.obj_from_bmesh(name, bm, material)
    for p in ob.data.polygons:  # outer skin must face away from the axis
        radial = Vector((p.center.x, 0.0, p.center.z))
        if radial.length > radius - thickness * 0.4:
            assert p.normal.dot(radial) > 0, "shade normals point inward"
    return mesh.finish(ob, 0, sharp=50.0)


def build_lamp(brass, emerald, glow):
    lx, lz = LAMP
    pivot_y = 1.105  # shade axis (bottom rim plane)
    # Turned oval base, cove, knop and stem (lathe scaled to an oval: 0.128 deep x 0.16 long).
    profile = [(0.076, 0.0), (0.080, 0.003), (0.080, 0.008), (0.077, 0.0115), (0.071, 0.013), (0.068, 0.016),
               (0.060, 0.0195), (0.046, 0.023), (0.034, 0.028), (0.024, 0.036), (0.017, 0.048), (0.0135, 0.062),
               (0.012, 0.078), (0.0115, 0.090), (0.0165, 0.094), (0.0195, 0.100), (0.0165, 0.106), (0.011, 0.110),
               (0.0095, 0.130), (0.0085, 0.150), (0.0115, 0.154), (0.0125, 0.159), (0.0115, 0.164), (0.0, 0.166)]
    base = mesh.lathe("LampBase", profile, brass, segments=32)
    mesh.place(base, mesh.T(lx, TOP, lz), scale=(0.8, 1.0, 1.0))
    yoke_y = TOP + 0.172
    mesh.sphere("LampKnuckle", 0.013, mesh.T(lx, yoke_y - 0.002, lz), brass, u=20, v=10)

    # U yoke: one swept tube from pivot to pivot through the knuckle, thicker at the root.
    arm = 0.150
    half = [(pivot_y, arm), (1.045, arm), (0.990, 0.138), (0.958, 0.095), (yoke_y + 0.0015, 0.045)]
    pts = [(y, -o) for y, o in half] + [(yoke_y, 0.0)] + [(y, o) for y, o in reversed(half)]
    path = [mesh.T(lx, y, lz + o) for y, o in pts]
    half_r = [0.0050, 0.0053, 0.0058, 0.0064, 0.0070]
    radii = half_r + [0.0074] + half_r[::-1]
    mesh.tube("LampYoke", path, 0.0074, brass, resolution=6, ring=12, radii=radii)
    for s in (-1, 1):
        mesh.sphere("LampPivotHub", 0.0100, mesh.T(lx, pivot_y, lz + s * arm), brass, u=16, v=8)
        mesh.cylinder("LampPivotPin", 0.0042, 0.030, mesh.T(lx, pivot_y, lz + s * (arm - 0.012)), brass, axis="Y",
                      verts=12, bevel=0)
        mesh.sphere("LampFinial", 0.0070, mesh.T(lx, pivot_y, lz + s * (arm + 0.0135)), brass, u=12, v=6)
        # End ferrule on the shade pole and the lamp-holder that carries the tube bulb.
        mesh.sphere("LampFerrule", 0.017, mesh.T(lx, pivot_y, lz + s * 0.128), brass, u=16, v=8, scale=(1, 0.55, 1))
        mesh.cylinder("LampHolder", 0.0115, 0.050, mesh.T(lx, pivot_y, lz + s * 0.100), brass, axis="Y", verts=16,
                      bevel=0.001, segments=1)

    # Emerald glass shade, opening down and tipped a little toward the desk centre (-X).
    shade = shade_mesh("LampShade", emerald)
    mesh.place(shade, mesh.T(lx, pivot_y, lz), rot=(0, math.radians(SHADE_TILT), 0))

    # Warm tube bulb between the lamp-holders.
    bulb = mesh.sphere("LampGlow", 0.0155, mesh.T(lx, pivot_y - 0.001, lz), glow, u=16, v=10, scale=(1, 5.2, 1))
    # Pull chain with a ball.
    mesh.cylinder("LampChain", 0.0011, 0.060, mesh.T(lx - 0.004, pivot_y - 0.040, lz + 0.092), brass, verts=6, bevel=0)
    mesh.sphere("LampChainBall", 0.0038, mesh.T(lx - 0.004, pivot_y - 0.072, lz + 0.092), brass, u=10, v=6)
    return shade, bulb


# ----------------------------------------------------------------------------- checks
def overlaps_xz(lo, hi, rect, pad=0.0):
    x0, x1, z0, z1 = rect
    return lo[0] < x1 - pad and hi[0] > x0 + pad and lo[2] < z1 - pad and hi[2] > z0 + pad


def check_parts():
    """Every part against the engine's keep-out boxes, before the merge (tight per-part bounds)."""
    import bpy

    eps = 0.00015
    for ob in [o for o in bpy.context.scene.collection.all_objects if o.type == "MESH"]:
        lo, hi = bounds3(ob)
        n = ob.name
        assert lo[1] >= -1e-5, f"{n} below the floor"
        assert lo[0] >= -0.58 and hi[0] <= 0.58 and lo[2] >= -1.32 and hi[2] <= 1.32, f"{n} outside the collider"
        if n.startswith("Lamp"):
            if lo[1] < 0.95:
                assert not any(overlaps_xz(lo, hi, f) for f in FOLDERS), f"{n} overhangs a folder slot"
            assert not overlaps_xz(lo, hi, CRT), f"{n} over the CRT area"
            continue
        if n.startswith("Nameplate"):
            assert not any(overlaps_xz(lo, hi, f) for f in FOLDERS) and not overlaps_xz(lo, hi, CRT), n
            continue
        assert hi[1] <= TOP + eps, f"{n} rises above the work surface ({hi[1]:.5f})"
        # Kneehole: x -0.30..0.56, z +-0.55, floor to 0.66.
        if lo[1] < 0.66 and hi[0] > -0.30 and overlaps_xz(lo, hi, (-0.30, 0.56, -0.55, 0.55)):
            # the slab is U-shaped: its bounds include the kneehole, its geometry does not
            assert n in ("WalnutBody", "EdgeInlay", "EdgeInlay.001"), f"{n} blocks the kneehole"
        if n.startswith("Blotter"):
            assert hi[1] >= TOP - 0.0015 or n == "BlotterTray", f"{n} too deep"


def build():
    walnut = mesh.pbr_mat("BossWalnut", "walnut", tint=mesh.srgb(0x5E3A24), rough=0.38, coat=0.22, normal_strength=0.42, max_size=256)
    brass = mesh.pbr_mat("BossBrass", "metal", tint=mesh.srgb(0xC49F54), rough=0.24, metal=1.0, normal_strength=0.24, max_size=256)
    leather = mesh.pbr_mat("BossLeather", "fabric", tint=mesh.srgb(0x142A23), rough=0.58, normal_strength=0.32, max_size=256)
    plinth = mesh.mat("BossPlinth", mesh.srgb(0x141719), rough=0.55)
    emerald = mesh.mat("EmeraldGlass", mesh.srgb(0x0A5C38), rough=0.06, emission=mesh.srgb(0x0E8A52), strength=0.55,
                       coat=1.0, transmission=0.45, ior=1.52)
    glow = mesh.mat("LampGlow", (1.0, 0.86, 0.62), rough=0.4, emission=(1.0, 0.74, 0.40), strength=3.0)

    build_walnut(walnut, plinth, brass)
    build_plinth(plinth, brass)
    build_edge_inlay(brass)
    build_blotter(leather, plinth, brass)
    build_nameplate(brass, plinth)
    build_lamp(brass, emerald, glow)
    check_parts()
    objs = mesh.merge_by_material("Boss", keep=("WalnutBody", "LampGlow", "LampShade"))

    names = sorted(o.name for o in objs)
    for need in ("WalnutBody", "LampGlow", "LampShade"):
        assert names.count(need) == 1, f"expected exactly one {need}: {names}"
    tris = sum(len(p.vertices) - 2 for o in objs for p in o.data.polygons)
    assert tris <= 16000, f"boss desk over budget: {tris} tris"
    lo, hi = bounds3(next(o for o in objs if o.name == "WalnutBody"))
    assert abs(hi[1] - TOP) < 1e-5 and abs(lo[2] + HALF_Z) < 1e-5 and abs(hi[2] - HALF_Z) < 1e-5, (lo, hi)
    us = [uv.uv.x for uv in next(o for o in objs if o.name == "WalnutBody").data.uv_layers["UVMap"].data]
    assert max(us) - min(us) > 1.2, "walnut U must run along the long axis"
