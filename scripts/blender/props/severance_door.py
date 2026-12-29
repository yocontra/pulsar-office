"""Clinical aluminium door: mitred extruded frame with gasket stop, heavy white leaf with a
narrow vision lite, stainless lever sets and an angled wall badge reader.

Three.js frame: origin on the floor in the middle of the doorway, door in the XY plane,
corridor side +Z. The engine hinges every object whose name starts with DoorLeaf / Vision /
Handle about x = -0.58 and swings the free edge toward +Z, so the stop sits behind the leaf (-Z)
and nothing static stands in front of it.
"""
import math

import bmesh

from lib import mesh

OUTPUT = "severance-door.glb"

JAMB_IN, JAMB_W = 0.60, 0.08  # jamb inner face and width (covers |x| 0.60..0.68)
HEAD_IN, HEAD_W = 2.34, 0.09  # header underside and height (covers y 2.34..2.43)
LEAF_X, LEAF_Y0, LEAF_Y1, LEAF_Z = 0.59, 0.004, 2.32, 0.026
CUT = (0.256, 0.424, 1.216, 1.904)  # vision opening cut through the leaf (x0, x1, y0, y1)
HANDLE_X, HANDLE_Y = 0.50, 1.04  # spindle axis
MOVING = ("DoorLeaf", "Vision", "Handle")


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


def portal_sweep(name, section, material, bevel=0.0012):
    """Sweep a jamb section (x on the right jamb, z) up, across the head and down, with mitred corners.

    The head is 9 cm against the jambs' 8 cm, so the mitre maps x to y in that ratio."""
    bm = bmesh.new()
    cols = []
    for x, z in section:
        yh = HEAD_IN + HEAD_W * (x - JAMB_IN) / JAMB_W
        cols.append([bm.verts.new(mesh.T(px, py, z)) for px, py in ((x, 0.0), (x, yh), (-x, yh), (-x, 0.0))])
    n = len(section)
    for i in range(n):
        j = (i + 1) % n
        for k in range(3):
            bm.faces.new((cols[i][k], cols[j][k], cols[j][k + 1], cols[i][k + 1]))
    bm.faces.new([c[0] for c in cols])
    bm.faces.new([c[3] for c in reversed(cols)])
    bm.normal_update()
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4], ngon_method="EAR_CLIP")
    return mesh.finish(mesh.obj_from_bmesh(name, bm, material), bevel, 1)


def frame_loop(name, rect, section, material, bevel=0.0008):
    """Sweep a bead section (offset out of the rect edge, z) around a rectangle in the door plane."""
    x0, x1, y0, y1 = rect
    bm = bmesh.new()
    cols = [[bm.verts.new(mesh.T(px, py, z)) for px, py in
             ((x1 + off, y0 - off), (x1 + off, y1 + off), (x0 - off, y1 + off), (x0 - off, y0 - off))]
            for off, z in section]
    n = len(section)
    for i in range(n):
        j = (i + 1) % n
        for k in range(4):
            m = (k + 1) % 4
            bm.faces.new((cols[i][k], cols[j][k], cols[j][m], cols[i][m]))
    return mesh.finish(mesh.obj_from_bmesh(name, bm, material), bevel, 1)


def slab_with_hole(name, xs, ys, half_z, material):
    """Door slab as a 3 x 3 quad grid with the middle cell open (clean topology for the bevel;
    a boolean cut left a vertex that the bevel pushed 0.2 mm past the leaf edge)."""
    bm = bmesh.new()
    grid = {(i, j, k): bm.verts.new(mesh.T(xs[i], ys[j], (half_z, -half_z)[k]))
            for i in range(4) for j in range(4) for k in range(2)}
    for i in range(3):
        for j in range(3):
            if (i, j) == (1, 1):
                continue
            for k in range(2):
                bm.faces.new([grid[(i, j, k)], grid[(i + 1, j, k)], grid[(i + 1, j + 1, k)], grid[(i, j + 1, k)]])
    for i in range(3):  # outer bottom / top edges, hole bottom / top edges
        for j in (0, 3):
            bm.faces.new([grid[(i, j, 0)], grid[(i + 1, j, 0)], grid[(i + 1, j, 1)], grid[(i, j, 1)]])
    for j in range(3):  # outer left / right edges
        for i in (0, 3):
            bm.faces.new([grid[(i, j, 0)], grid[(i, j + 1, 0)], grid[(i, j + 1, 1)], grid[(i, j, 1)]])
    for j in (1, 2):
        bm.faces.new([grid[(1, j, 0)], grid[(2, j, 0)], grid[(2, j, 1)], grid[(1, j, 1)]])
    for i in (1, 2):
        bm.faces.new([grid[(i, 1, 0)], grid[(i, 2, 0)], grid[(i, 2, 1)], grid[(i, 1, 1)]])
    return mesh.obj_from_bmesh(name, bm, material)


def lever_grip(name, face, f, material, x_root=0.5135, x_tip=0.370, ring=12, body=9):
    """Lofted lever grip along -X: superellipse rings, rounded ends, taper and a return at the tip."""
    end = 0.0055  # length of each rounded end
    xs = [x_root - end * (1 - math.cos(math.radians(a))) for a in (0, 30, 60, 90)]
    xs += [x_root - end - (x_root - x_tip - 2 * end) * i / body for i in range(1, body + 1)]
    xs += [x_tip + end * (1 - math.cos(math.radians(a))) for a in (60, 30, 0)]
    bm = bmesh.new()
    rings = []
    for x in xs:
        t = (x_root - x) / (x_root - x_tip)  # 0 at the root, 1 at the tip
        d = min(x_root - x, x - x_tip)
        cap = math.sqrt(max(0.0, 1 - (1 - min(d, end) / end) ** 2))
        hh = (0.0116 - 0.0024 * t) * cap  # half height (door plane, vertical)
        ht = (0.0074 - 0.0016 * t) * cap  # half thickness (door normal)
        u = max(0.0, (t - 0.72) / 0.28)
        zc = face + f * (0.0505 - 0.011 * u * u * (3 - 2 * u))  # tip returns toward the door
        if cap < 1e-4:
            rings.append([bm.verts.new(mesh.T(x, HANDLE_Y, zc))])
            continue
        row = []
        for k in range(ring):
            a = math.tau * k / ring
            c, sn = math.cos(a), math.sin(a)
            sq = lambda v: math.copysign(abs(v) ** 0.72, v)  # superellipse: soft-square section
            row.append(bm.verts.new(mesh.T(x, HANDLE_Y + hh * sq(sn), zc + ht * sq(c))))
        rings.append(row)
    for ra, rb in zip(rings, rings[1:]):
        for k in range(ring):
            m = (k + 1) % ring
            if len(ra) == 1:
                bm.faces.new((ra[0], rb[k], rb[m]))
            elif len(rb) == 1:
                bm.faces.new((ra[k], ra[m], rb[0]))
            else:
                bm.faces.new((ra[k], ra[m], rb[m], rb[k]))
    return mesh.finish(mesh.obj_from_bmesh(name, bm, material), 0, sharp=55.0)


# ----------------------------------------------------------------------------- static frame
def build_frame(alu, gasket):
    # Extruded section of the right jamb, (x, z): casing lips with a reveal groove on both wall
    # faces, a rebated lining and the door stop behind the leaf.
    lip, groove = 0.13, 0.1265
    section = [
        (0.680, -lip), (0.680, lip),
        (0.656, lip), (0.656, groove), (0.652, groove), (0.652, lip),
        (0.612, lip), (0.612, 0.118), (0.600, 0.118),
        (0.600, -0.032), (0.576, -0.032), (0.576, -0.066), (0.600, -0.066),
        (0.600, -0.118), (0.612, -0.118), (0.612, -lip),
        (0.652, -lip), (0.652, -groove), (0.656, -groove), (0.656, -lip),
    ]
    portal_sweep("Frame", section, alu)
    # Rubber bulb gasket on the stop; the closed leaf (back face z = -0.026) rests on it.
    seal = [(0.5975, -0.033), (0.5975, -0.0285), (0.595, -0.0263), (0.582, -0.0263), (0.5795, -0.0285), (0.5795, -0.033)]
    portal_sweep("Gasket", seal, gasket, bevel=0)

    # Threshold (z, y): 3 mm saddle under the leaf's swing, raised stop bar behind it, ramped lips.
    sill = [(0.130, 0.0), (0.120, 0.003), (0.090, 0.003), (0.089, 0.0018), (0.086, 0.0018), (0.085, 0.003),
            (0.066, 0.003), (0.065, 0.0018), (0.062, 0.0018), (0.061, 0.003),
            (-0.031, 0.003), (-0.033, 0.010), (-0.065, 0.010), (-0.068, 0.004), (-0.120, 0.004), (-0.130, 0.0)]
    mesh.prism("Threshold", [(-z, y) for z, y in sill], 2 * JAMB_IN, alu, plane="YZ", bevel=0.0005, segments=1)


def build_badge_reader(alu, reader, led):
    x0, x1, y0, y1, wall = 0.715, 0.805, 1.11, 1.25, 0.11
    tbox("ReaderBackplate", (x0, x1), (y0, y1), (wall, wall + 0.006), alu, bevel=0.0015)
    # Wedge body: deep at the bottom, shallow at the top, so the face tips up toward the user.
    yb, yt, zb, zt = y0 + 0.004, y1 - 0.004, 0.160, 0.128
    body = [(wall + 0.004, yb), (zb, yb), (zt, yt), (wall + 0.004, yt)]
    mesh.prism("ReaderBody", [(-z, y) for z, y in body], (x1 - x0) - 0.008, reader, plane="YZ",
          loc=((x0 + x1) / 2, 0, 0), bevel=0.003, segments=2)
    slope = (zt - zb) / (yt - yb)
    tilt = math.atan(-slope)

    def face_z(y):
        return zb + (y - yb) * slope

    # Status light bar, let into the top of the face.
    la, lb = 1.214, 1.227
    bar = [(face_z(la) - 0.002, la), (face_z(la) + 0.0012, la + 0.0003), (face_z(lb) + 0.0012, lb + 0.0003),
           (face_z(lb) - 0.002, lb)]
    mesh.prism("BadgeReaderLED", [(-z, y) for z, y in bar], 0.055, led, plane="YZ", loc=((x0 + x1) / 2, 0, 0),
          bevel=0.0004, segments=1)
    # Tap-zone ring on the face.
    yc = 1.163
    ring = mesh.lathe("ReaderRing", [(0.0165, -0.001), (0.0165, 0.0007), (0.0200, 0.0007), (0.0200, -0.001)], alu,
                      segments=28)
    mesh.place(ring, mesh.T((x0 + x1) / 2, yc, face_z(yc)), rot=(math.pi / 2 - tilt, 0, 0))


# ----------------------------------------------------------------------------- moving leaf
def build_leaf(white, alu, glass):
    cx0, cx1, cy0, cy1 = CUT
    leaf = slab_with_hole("LeafSlab", (-LEAF_X, cx0, cx1, LEAF_X), (LEAF_Y0, cy0, cy1, LEAF_Y1), LEAF_Z, white)
    mesh.finish(leaf, 0.004, 2)
    leaf.name = leaf.data.name = "DoorLeaf"

    # Brushed kick plates on both faces.
    kicks = [tbox("Kick", (-LEAF_X + 0.018, LEAF_X - 0.018), (0.030, 0.250), (f * LEAF_Z, f * (LEAF_Z + 0.0016)), alu,
                  bevel=0.0006, segments=1) for f in (-1, 1)]
    mesh.join(kicks, "DoorLeafKick")

    # Vision lite: glass pane in the cut, glazing bead with a bevelled face on both sides.
    pane = tbox("Pane", (cx0 + 0.002, cx1 - 0.002), (cy0 + 0.002, cy1 - 0.002), (-0.004, 0.004), glass, bevel=0)
    pane.name = pane.data.name = "VisionGlass"
    beads = []
    for f in (-1, 1):
        bead = [(0.016, 0.022), (0.016, 0.0275), (0.0125, 0.031), (-0.001, 0.031), (-0.008, 0.0245), (-0.008, 0.0035),
                (0.0, 0.0035), (0.0, 0.022)]
        beads.append(frame_loop("Bead", CUT, [(off, f * z) for off, z in bead], alu))
    mesh.join(beads, "VisionFrame")


def build_handles(steel):
    levers, roses = [], []
    for f in (-1, 1):
        face = f * LEAF_Z
        roses.append(mesh.cylinder("Rose", 0.027, 0.009, mesh.T(HANDLE_X, HANDLE_Y, face + f * 0.0045), steel, axis="Y",
                                   verts=28, bevel=0.002, segments=2))
        roses.append(mesh.cylinder("Collar", 0.0135, 0.008, mesh.T(HANDLE_X, HANDLE_Y, face + f * 0.012), steel, axis="Y",
                                   verts=20, bevel=0.0012, segments=1))
        # Lock escutcheon and cylinder plug below the lever.
        roses.append(mesh.cylinder("Escutcheon", 0.017, 0.006, mesh.T(HANDLE_X, HANDLE_Y - 0.085, face + f * 0.003), steel,
                                   axis="Y", verts=24, bevel=0.0015, segments=1))
        roses.append(mesh.cylinder("Plug", 0.0085, 0.004, mesh.T(HANDLE_X, HANDLE_Y - 0.085, face + f * 0.0075), steel,
                                   axis="Y", verts=16, bevel=0.0008, segments=1))
        # Lever: round neck out of the rose, then a lofted grip (soft-square section that tapers,
        # thins and returns toward the door at the tip).
        levers.append(mesh.cylinder("Neck", 0.0095, 0.040, mesh.T(HANDLE_X, HANDLE_Y, face + f * 0.032), steel, axis="Y",
                                    verts=16, bevel=0))
        levers.append(lever_grip("Grip", face, f, steel))
    mesh.join(levers, "HandleLever")
    mesh.join(roses, "HandleRose")


def build():
    # Satin anodised aluminium: part-metallic so the flat extrusion faces stay bright when they
    # mirror a dark part of the corridor (a full metal read as charcoal at grazing angles).
    alu = mesh.mat("DoorFrameAlu", mesh.srgb(0xEDEFF0), rough=0.3, metal=0.8)
    white = mesh.mat("DoorSlabWhite", mesh.srgb(0xF2F3EF), rough=0.4)
    gasket = mesh.mat("DoorGasket", mesh.srgb(0x1B1D1E), rough=0.8)
    glass = mesh.mat("FrostedGlass", mesh.srgb(0xC4D8CF), rough=0.35, alpha=0.55)
    steel = mesh.mat("HandleSteel", mesh.srgb(0xDADDDF), rough=0.18, metal=1.0)
    reader = mesh.mat("BadgeReader", mesh.srgb(0x15181A), rough=0.35)
    led = mesh.mat("ReaderLED", (0.12, 0.95, 0.65), rough=0.4, emission=(0.12, 0.95, 0.65), strength=2.0)

    build_frame(alu, gasket)
    build_badge_reader(alu, reader, led)
    build_leaf(white, alu, glass)
    build_handles(steel)
    import bpy

    for o in [o for o in bpy.context.scene.collection.all_objects if o.type == "MESH"]:
        lo, hi = bounds3(o)
        assert lo[1] >= -1e-5 and hi[1] <= 2.43 + 1e-4, (o.name, lo, hi)
        if o.name in ("Frame", "Gasket", "Threshold"):
            assert lo[0] >= -0.6801 and hi[0] <= 0.6801 and lo[2] >= -0.1301 and hi[2] <= 0.1301, (o.name, lo, hi)
        if "Reader" in o.name:
            assert lo[0] >= 0.7149 and hi[0] <= 0.8051 and lo[1] >= 1.1099 and hi[1] <= 1.2501, (o.name, lo, hi)
            assert lo[2] >= 0.1099 and hi[2] <= 0.163, (o.name, lo, hi)
    objs = mesh.merge_by_material("Door", keep=MOVING + ("BadgeReaderLED",))

    names = sorted(o.name for o in objs)
    expect_moving = ["DoorLeaf", "DoorLeafKick", "HandleLever", "HandleRose", "VisionFrame", "VisionGlass"]
    assert [n for n in names if n.startswith(MOVING)] == expect_moving, names
    assert names.count("BadgeReaderLED") == 1, names
    tris = sum(len(p.vertices) - 2 for o in objs for p in o.data.polygons)
    assert tris <= 6000, f"door over budget: {tris} tris"
    by = {o.name: bounds3(o) for o in objs}
    lo, hi = by["DoorLeaf"]
    assert abs(lo[0] + LEAF_X) < 1e-4 and abs(hi[0] - LEAF_X) < 1e-4 and abs(lo[1] - LEAF_Y0) < 1e-4, (lo, hi)
    assert abs(hi[1] - LEAF_Y1) < 1e-4 and abs(lo[2] + LEAF_Z) < 1e-4 and abs(hi[2] - LEAF_Z) < 1e-4, (lo, hi)
    # Nothing static in the leaf's +Z swing path: static geometry in front of the leaf plane
    # (z > -0.026) must stay out of the swept x range, except the 3 mm saddle under the leaf.
    for o in [o for o in bpy.context.scene.collection.all_objects if o.type == "MESH" and not o.name.startswith(MOVING)]:
        for v in o.data.vertices:
            x, y, z = v.co.x, v.co.z, -v.co.y
            if z > -LEAF_Z + 1e-4 and abs(x) < LEAF_X + 0.004 and LEAF_Y0 < y < LEAF_Y1:
                raise AssertionError(f"{o.name} stands in the swing path at ({x:.3f}, {y:.3f}, {z:.3f})")
