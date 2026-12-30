"""diamond-desk.glb: four-seat Lumon MDR workstation island.

Three.js frame: origin on the floor under the island centre, +Y up. Seat 0 sits at
(+0.62, +1.62) facing -Z; the other three seats are that arrangement turned in 90 degree
steps about Y (a pinwheel). Authoring is in Blender world (x, -z, y); `T()` converts.

Parts (merged per material at the end; all walnut is one mesh named `EdgeWalnut`):
  laminate slab with four desk-pad pockets and four cable holes, reverse-bevelled walnut
  edge band, inset desk pads, brass cable grommets, two crossing divider fins (sage core in a
  bull-nosed aluminium frame), centre hub with brass collar and hollow receiver cup, four
  splayed tapered legs with brass ferrules and leveling feet, centre column, modesty panels
  hung between four posts, four hanging walnut drawer pedestals with brass pulls.
"""
import math

import bmesh
import bpy
from mathutils import Matrix, Vector

from lib import mesh, specs
from lib.mesh import T

OUTPUT = "diamond-desk.glb"

# ------------------------------------------------------------------ dimensions (Three.js m)
TOP = specs.DESK_TOP_Y  # 0.740
SLAB_T = 0.042
SLAB_BOTTOM = TOP - SLAB_T  # 0.698
SLAB_HALF = 1.340
BAND = 0.026  # walnut band depth -> outer edge at 1.366
SEAT_LATERAL = 0.62  # seat 0 sits at x = +0.62 on the +Z edge
PAD_NEAR, PAD_FAR, PAD_W = 0.98, 1.31, 0.60  # desk pad along the seat axis / across it
PAD_GAP = 0.0025  # shadow gap around the pad
GROMMET_AXIAL = 0.42
FIN_TOP = 1.175
FIN_HALF = 1.32
HUB_R = 0.120
CUP_TOP, CUP_R, CUP_BORE = 1.33, 0.095, 0.074  # the 0.052 m pneumatic tube ends at y = 1.30 inside the cup
LEG_TOP_XZ, LEG_FOOT_XZ = 1.15, 1.235
MODESTY = 0.715  # modesty panels form a square this far from the centre
KEEP_OUT_DEPTH, KEEP_OUT_HALF = 0.60, 0.36


# ------------------------------------------------------------------ local helpers
def _outline(hw, hh, radii, inset=0.0, corner_steps=3, side_pts=(0, 0), center=(0.0, 0.0)):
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


def _skin(name, loops, material, cap_first=False, cap_last=False, front=None):
    """Quad bands between closed loops of equal length, optional n-gon end caps."""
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
    ob = mesh.obj_from_bmesh(name, bm, material)
    if front is not None:
        _face_toward(ob, Vector(front))
    return ob


def _flat(name, outline, z, material):
    """Single upward n-gon at Blender height z."""
    bm = bmesh.new()
    bm.faces.new([bm.verts.new((x, y, z)) for x, y in outline])
    ob = mesh.obj_from_bmesh(name, bm, material, smooth=False)
    return _face_toward(ob, Vector((0, 0, 1)))


def _block(name, size, loc, material):
    """Unbevelled flat-shaded box (mesh.box leaves bevel=0 boxes smooth-shaded)."""
    return mesh.finish(mesh.box(name, size, loc, material, bevel=0), bevel=0)


def _quarter_turns(ob, base):
    """The three other seats: copies of a seat-0 part turned in 90 degree steps about the up axis."""
    return [ob] + [mesh.copy(ob, f"{base}_{k}", rot=(0, 0, math.pi / 2 * k)) for k in (1, 2, 3)]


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


def _along(name, r0, r1, p0, p1, material, verts=16, bevel=0.0015, segments=1):
    """Cone frustum from p0 (radius r0) to p1 (radius r1), any direction."""
    d = Vector(p1) - Vector(p0)
    ob = mesh.cylinder(name, r0, d.length, (0, 0, 0), material, verts=verts, radius2=r1, bevel=bevel, segments=segments)
    ob.data.transform(Matrix.Translation((Vector(p0) + Vector(p1)) / 2) @ d.to_track_quat("Z", "Y").to_matrix().to_4x4())
    return ob


# ------------------------------------------------------------------ build
def build():
    mats = {
        "DeskCream": mesh.pbr_mat("DeskCream", "plaster", tint=mesh.srgb(0xE6E3D7), rough=0.44, coat=0.12, normal_strength=0.12, max_size=256),
        "WalnutEdge": mesh.pbr_mat("WalnutEdge", "walnut", tint=mesh.srgb(0x644029), rough=0.40, coat=0.15, normal_strength=0.40, max_size=256),
        "DividerSage": mesh.pbr_mat("DividerSage", "fabric", tint=mesh.srgb(0x637A62), rough=0.92, sheen=0.60, normal_strength=0.42, max_size=256),
        "BrushedSteel": mesh.pbr_mat("BrushedSteel", "metal", tint=mesh.srgb(0xC2C6C9), rough=0.28, metal=1.0, normal_strength=0.26, max_size=256),
        "DarkSteel": mesh.mat("DarkSteel", mesh.srgb(0x32373C), rough=0.42, metal=1.0),
        "BrassTrim": mesh.pbr_mat("BrassTrim", "metal", tint=mesh.srgb(0xC9A558), rough=0.24, metal=1.0, normal_strength=0.22, max_size=256),
        "DeskPad": mesh.pbr_mat("DeskPad", "fabric", tint=mesh.srgb(0x1A2923), rough=0.62, normal_strength=0.30, max_size=256),
        "DeskShadow": mesh.mat("DeskShadow", mesh.srgb(0x0A0C0C), rough=0.95),  # shadow-gap floors and grommet throats
    }
    exempt = _top(mats)
    walnut, under = _under(mats)
    _fins(mats)
    _hub(mats)
    _checks(exempt, walnut, under)
    edge = mesh.join(walnut, "EdgeWalnut")
    mesh.uv_box(edge, 0.8)
    mesh.merge_by_material("Desk", keep=("EdgeWalnut",))


def _top(mats):
    cream, pad_m, brass, dark = mats["DeskCream"], mats["DeskPad"], mats["BrassTrim"], mats["DeskShadow"]
    slab = mesh.prism("Slab", mesh.rounded_rect(SLAB_HALF * 2, SLAB_HALF * 2, 0.004, steps=2), SLAB_T, cream, plane="XY",
                      loc=(0, 0, TOP - SLAB_T / 2), bevel=0)
    # Seat-0 desk pad: flush with the laminate, set in a pocket with a shadow gap and a dark floor.
    pc = T(SEAT_LATERAL, 0, (PAD_NEAR + PAD_FAR) / 2)
    pad_d = PAD_FAR - PAD_NEAR
    pocket_depth, pad_t = 0.0045, 0.0035
    cut = mesh.prism("cutPad", mesh.rounded_rect(PAD_W + 2 * PAD_GAP, pad_d + 2 * PAD_GAP, 0.012 + PAD_GAP, steps=5), 0.02, cream,
                     plane="XY", loc=(pc.x, pc.y, TOP - pocket_depth + 0.01), bevel=0)
    hole = mesh.cylinder("cutHole", 0.027, 0.03, T(SEAT_LATERAL, TOP - 0.004, GROMMET_AXIAL), cream, verts=24, bevel=0)
    for c in _quarter_turns(cut, "cutPad") + _quarter_turns(hole, "cutHole"):
        mesh.boolean_cut(slab, c)
    mesh.finish(slab, bevel=0.001, segments=1)

    pad = mesh.prism("DeskPad_0", mesh.rounded_rect(PAD_W, pad_d, 0.012, steps=5), pad_t, pad_m, plane="XY",
                     loc=(pc.x, pc.y, TOP - pad_t / 2), bevel=0.0008, segments=1)
    floor = _flat("PadFloor_0", [(x + pc.x, y + pc.y) for x, y in mesh.rounded_rect(PAD_W + 2 * PAD_GAP - 0.0004, pad_d + 2 * PAD_GAP - 0.0004,
                                                                                    0.012 + PAD_GAP, steps=5)], TOP - pad_t, dark)
    pads = _quarter_turns(pad, "DeskPad")
    _quarter_turns(floor, "PadFloor")
    # Brass cable grommet with a dark recessed cap behind each terminal.
    g = T(SEAT_LATERAL, 0, GROMMET_AXIAL)
    ring = mesh.lathe("Grommet_0", [(0.0262, TOP - 0.004), (0.0262, TOP + 0.0010), (0.0274, TOP + 0.0023), (0.0305, TOP + 0.0028),
                                    (0.0360, TOP + 0.0026), (0.0395, TOP + 0.0016), (0.0405, TOP - 0.0005)], brass, segments=24,
                      loc=(g.x, g.y, 0), sharp=80.0)
    cap = _flat("GrommetCap_0", [(g.x + 0.0268 * math.cos(math.tau * i / 24), g.y + 0.0268 * math.sin(math.tau * i / 24)) for i in range(24)],
                TOP - 0.003, dark)
    _quarter_turns(ring, "Grommet")
    _quarter_turns(cap, "GrommetCap")

    for k, p in enumerate(pads):
        c = sum((v.co for v in p.data.vertices), Vector()) / len(p.data.vertices)
        print(f"[desk] pad {k} centre (x, z) = ({c.x:.3f}, {-c.y:.3f}), top y = {max(v.co.z for v in p.data.vertices):.4f}")
    return [slab]


def _under(mats):
    """Everything below the slab. Returns (walnut objects, objects that must respect the knee boxes)."""
    walnut_m, sage, steel, dark, brass = (mats[k] for k in ("WalnutEdge", "DividerSage", "BrushedSteel", "DarkSteel", "BrassTrim"))
    under = []
    # Walnut edge band: 3 mm top chamfer, 15 mm face, then a reverse bevel back to the slab underside.
    out = SLAB_HALF + BAND
    prof = [(SLAB_HALF, 0.004, TOP), (out - 0.003, BAND + 0.001, TOP), (out, BAND + 0.004, TOP - 0.003), (out, BAND + 0.004, TOP - 0.018),
            (SLAB_HALF + 0.010, 0.014, SLAB_BOTTOM), (SLAB_HALF, 0.004, SLAB_BOTTOM)]
    loops = [[Vector((x, y, h)) for x, y in _outline(half, half, (r,) * 4)] for half, r, h in prof]
    band = _skin("EdgeBand", loops, walnut_m, front=(1, 0, 0))
    mesh.finish(band, bevel=0.0012, segments=1, angle=25.0)
    walnut = [band]

    # Splayed tapered leg at the (+x, +z) corner; brass ferrule, leveling foot, mount plate and socket.
    top = T(LEG_TOP_XZ, SLAB_BOTTOM - 0.006, LEG_TOP_XZ)
    foot = T(LEG_FOOT_XZ, 0.050, LEG_FOOT_XZ)
    axis = (top - foot).normalized()
    r_foot, r_top = 0.019, 0.032
    corner = [
        _along("Leg_0", r_foot, r_top, foot, top, steel, verts=20, bevel=0),
        _along("LegFerrule_0", r_foot + 0.0012, r_foot + 0.0026, foot - axis * 0.003, foot + axis * 0.075, brass, verts=20, bevel=0.0012),
        _along("LegSocket_0", 0.035, 0.047, top - axis * 0.055, top + axis * 0.002, dark, verts=20, bevel=0.002),
        mesh.box("LegPlate_0", (0.15, 0.15, 0.008), T(LEG_TOP_XZ - 0.004, SLAB_BOTTOM - 0.004, LEG_TOP_XZ - 0.004), dark, bevel=0.002, segments=1),
        mesh.cylinder("FootStem_0", 0.0065, 0.044, T(LEG_FOOT_XZ + 0.0005, 0.032, LEG_FOOT_XZ + 0.0005), dark, verts=12, bevel=0),
        mesh.lathe("FootPad_0", [(0.029, 0.0), (0.033, 0.003), (0.033, 0.008), (0.027, 0.0115), (0.012, 0.014), (0.012, 0.019),
                                 (0.0, 0.019)], dark, segments=16, loc=T(LEG_FOOT_XZ + 0.0005, 0, LEG_FOOT_XZ + 0.0005), sharp=30.0),
    ]
    for part in corner:
        under += _quarter_turns(part, part.name[:-2])

    # Centre column with a floor flange (carries the slab centre and the cable riser).
    under.append(mesh.lathe("CentreColumn", [(0.20, 0.0), (0.21, 0.004), (0.21, 0.010), (0.19, 0.014), (0.105, 0.020), (0.085, 0.040),
                                             (0.085, SLAB_BOTTOM)], dark, segments=24, sharp=30.0))

    # Modesty panels: sage panels hung between four dark posts, steel bottom rail. One side + one post per seat.
    y0, y1 = 0.30, SLAB_BOTTOM
    span = MODESTY * 2 - 0.035
    side = [
        mesh.box("ModestyPanel_0", (span, 0.016, y1 - y0 - 0.02), T(0, (y0 + y1) / 2 + 0.002, MODESTY), sage, bevel=0.002, segments=1),
        mesh.box("ModestyRail_0", (span, 0.022, 0.014), T(0, y0 + 0.004, MODESTY), steel, bevel=0.002, segments=1),
        mesh.box("ModestyPost_0", (0.035, 0.035, y1 - y0 + 0.02), T(MODESTY, (y0 + y1) / 2 - 0.01, MODESTY), dark, bevel=0.003, segments=1),
    ]
    for part in side:
        under += _quarter_turns(part, part.name[:-2])

    # Hanging walnut drawer pedestal to the left of seat 0 (outside every knee box), brass strip pulls.
    x0, x1, z0, z1 = -0.21, 0.21, 0.80, 1.296
    py0 = 0.400
    carcass = mesh.box("Pedestal_0", (x1 - x0, z1 - z0, SLAB_BOTTOM - py0), T((x0 + x1) / 2, (py0 + SLAB_BOTTOM) / 2, (z0 + z1) / 2), walnut_m,
                       bevel=0.003, segments=1)
    ped, pulls = [carcass], []
    y = py0 + 0.002
    for i, h in enumerate((0.112, 0.090, 0.088)):
        ped.append(mesh.box(f"PedFront_0_{i}", (x1 - x0 - 0.006, 0.018, h), T(0, y + h / 2, z1 + 0.009), walnut_m, bevel=0.0025, segments=1))
        pulls.append(mesh.box(f"PedPull_0_{i}", (0.13, 0.012, 0.007), T(0, y + h - 0.016, z1 + 0.018 + 0.006), brass, bevel=0.002, segments=1))
        y += h + 0.003
    for part in ped:
        turned = _quarter_turns(part, part.name.replace("_0", ""))
        walnut += turned
        under += turned
    for part in pulls:
        under += _quarter_turns(part, part.name.replace("_0", ""))
    return walnut, under


def _fins(mats):
    sage, steel = mats["DividerSage"], mats["BrushedSteel"]
    # Frame: bull-nosed aluminium extrusion swept up one end, across the top and down the other end.
    hw, skirt, nose = 0.023, 0.012, 0.010
    section = [(-hw, -skirt)] + [(hw * math.cos(math.radians(a)), 0.0015 + (nose - 0.0015) * math.sin(math.radians(a))) for a in range(180, -1, -30)] + [(hw, -skirt)]
    s_end, y_top, rad = FIN_HALF - nose, FIN_TOP - nose, 0.045
    path = [(-s_end, TOP)]
    for sx in (-1, 1):
        cx, cy = sx * (s_end - rad), y_top - rad
        a0, a1 = (180, 90) if sx < 0 else (90, 0)
        path += [(cx + rad * math.cos(math.radians(a0 + (a1 - a0) * i / 6)), cy + rad * math.sin(math.radians(a0 + (a1 - a0) * i / 6))) for i in range(7)]
    path.append((s_end, TOP))
    loops = []
    for i, (s, y) in enumerate(path):
        a, b = Vector(path[max(i - 1, 0)]), Vector(path[min(i + 1, len(path) - 1)])
        t = (b - a).normalized()
        n = Vector((-t.y, t.x))  # outward (left of travel)
        loops.append([Vector((s + n.x * o, -lat, y + n.y * o)) for lat, o in section])
    frame = _skin("FinFrame_X", loops, steel, cap_first=True, cap_last=True, front=(0, 0, 1))
    mesh.finish(frame, bevel=0, sharp=40.0)
    core_top = y_top - skirt + 0.004
    parts = [
        frame,
        mesh.box("FinCore_X", ((s_end - 0.004) * 2, 0.034, core_top - TOP - 0.010), T(0, (TOP + 0.010 + core_top) / 2, 0), sage, bevel=0.0015, segments=1),
        mesh.box("FinRail_X", ((s_end - 0.004) * 2, 0.042, 0.013), T(0, TOP + 0.0065, 0), steel, bevel=0.0015, segments=1),
    ]
    for sx in (-0.66, 0.66):
        parts.append(_block(f"FinSpline_X_{sx}", (0.008, 0.037, core_top - TOP - 0.013), T(sx, (TOP + 0.013 + core_top) / 2, 0), steel))
    for p in parts:
        mesh.copy(p, p.name.replace("_X", "_Z"), rot=(0, 0, math.pi / 2))


def _hub(mats):
    steel, brass, dark = mats["BrushedSteel"], mats["BrassTrim"], mats["DarkSteel"]
    r = HUB_R
    mesh.lathe("CentreHub", [(r + 0.032, TOP), (r + 0.032, TOP + 0.010), (r + 0.026, TOP + 0.014), (r + 0.004, TOP + 0.016), (r, TOP + 0.020),
                             (r, 0.900), (r - 0.003, 0.902), (r - 0.003, 0.908), (r, 0.910), (r, 1.190), (r - 0.003, 1.192), (r - 0.003, 1.200),
                             (r + 0.004, 1.202)], steel, segments=32, sharp=30.0)
    mesh.lathe("HubCollar", [(r - 0.002, 1.200), (r + 0.020, 1.200), (r + 0.023, 1.203), (r + 0.023, 1.226), (r + 0.017, 1.233), (r + 0.006, 1.240),
                             (0.082, 1.240)], brass, segments=32, sharp=30.0)
    mesh.lathe("TubeReceiver", [(0.084, 1.238), (0.084, 1.262), (CUP_R, 1.273), (CUP_R, CUP_TOP - 0.008), (CUP_R - 0.0025, CUP_TOP - 0.002),
                                (CUP_R - 0.007, CUP_TOP), (CUP_BORE + 0.006, CUP_TOP - 0.0015), (CUP_BORE + 0.002, CUP_TOP - 0.006),
                                (CUP_BORE, 1.268), (0.0, 1.266)], dark, segments=32, sharp=30.0)


def _checks(exempt, walnut, under):
    obs = [o for o in bpy.context.scene.collection.all_objects if o.type == "MESH"]
    pts = [v.co for o in obs for v in o.data.vertices]
    lo = (min(p.x for p in pts), min(p.z for p in pts), min(-p.y for p in pts))
    hi = (max(p.x for p in pts), max(p.z for p in pts), max(-p.y for p in pts))
    print(f"[desk] bounds min=({lo[0]:.4f}, {lo[1]:.5f}, {lo[2]:.4f}) max=({hi[0]:.4f}, {hi[1]:.4f}, {hi[2]:.4f})")
    slab = exempt[0]
    print(f"[desk] slab top y = {max(v.co.z for v in slab.data.vertices):.4f}, bottom y = {min(v.co.z for v in slab.data.vertices):.4f}, "
          f"half = {max(v.co.x for v in slab.data.vertices):.4f}; band outer = {max(v.co.x for v in walnut[0].data.vertices):.4f}, "
          f"band y {min(v.co.z for v in walnut[0].data.vertices):.4f}..{max(v.co.z for v in walnut[0].data.vertices):.4f}")
    # Knee / foot boxes (x0, x1, z0, z1): nothing below y = 0.70 except the slab and its edge band.
    a0, a1 = SLAB_HALF - KEEP_OUT_DEPTH, SLAB_HALF
    l0, l1 = SEAT_LATERAL - KEEP_OUT_HALF, SEAT_LATERAL + KEEP_OUT_HALF
    boxes = [(l0, l1, a0, a1), (-l1, -l0, -a1, -a0), (a0, a1, -l1, -l0), (-a1, -a0, l0, l1)]
    bad = []
    for o in under:
        xs = [v.co.x for v in o.data.vertices]
        zs = [-v.co.y for v in o.data.vertices]
        if min(v.co.z for v in o.data.vertices) >= 0.70:
            continue
        for i, (x0, x1, z0, z1) in enumerate(boxes):
            if max(xs) > x0 and min(xs) < x1 and max(zs) > z0 and min(zs) < z1:
                bad.append((o.name, i))
    untested = [o.name for o in obs if o not in under and o not in exempt and o not in walnut and min(v.co.z for v in o.data.vertices) < 0.70]
    print(f"[desk] knee boxes {[tuple(round(v, 2) for v in b) for b in boxes]}: violations = {bad or 'none'}; "
          f"other parts below 0.70 = {untested or 'none'} (slab and edge band exempt)")
    print(f"[desk] floor contact min y = {lo[1]:.5f}; highest point y = {hi[1]:.4f}")
    by_mat = {}
    for o in obs:
        by_mat.setdefault(o.data.materials[0].name, []).append(o)
    print(f"[desk] parts = {len(obs)}; tris = {_tris(obs)}; " + ", ".join(f"{k}={_tris(v)}" for k, v in sorted(by_mat.items())))
    names = [o.name for o in obs if "EdgeWalnut" in o.name or "DrawerUnit" in o.name]
    assert not names, names
    assert not bad and not untested and abs(lo[1]) < 2e-5 and abs(hi[1] - CUP_TOP) < 1e-4
    assert abs(max(v.co.z for v in slab.data.vertices) - TOP) < 1e-5
