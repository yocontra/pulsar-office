"""Lobby reception desk: white lacquer monolith under a thick walnut counter, on a recessed
dark-brass toe kick. Fluted fascia panels with shadow-reveal seams face the public (+Z); the
receptionist's side (-Z) is a real workstation with a work surface, kneehole and drawers.

Three.js frame: origin on the floor under the desk centre. The engine looks up `CounterTop`
(it gets the tiling walnut texture) and leaves `ToeKick` as authored.
"""
import math

import bmesh

from lib import mesh

OUTPUT = "reception-desk.glb"

COUNTER = (-1.52, 1.52, -0.42, 0.48)  # x0, x1, z0, z1
COUNTER_TOP, COUNTER_THICK = 1.086, 0.056
COUNTER_BOTTOM = COUNTER_TOP - COUNTER_THICK
BODY_X, BODY_Z, BODY_Y0 = 1.46, 0.40, 0.12
BODY_Y1 = COUNTER_BOTTOM + 0.002  # tucked 2 mm into the counter
CLAD = 0.013  # fascia / end cladding thickness
SHEET = 0.002  # dark backing sheet that shows in the reveals
CORE_X, CORE_Z = BODY_X - CLAD - SHEET, BODY_Z - CLAD - SHEET
FASCIA_TOP = 0.975  # the recessed lip runs from here up to the counter
WORK_Y, WORK_THICK = 0.74, 0.03  # inner work surface
WORK_Z = 0.10  # niche / kneehole back wall (0.50 deep from the back face)
KNEE_X, NICHE_X = 0.60, 1.30
GAP = 0.008  # shadow reveal (wide enough to hold a clean line at lobby distance)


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


def fluted_section(s0, s1, n, depth, fillet, margin, thick, chamfer=0.002, segs=6):
    """(s, d) section of a cladding panel: n concave flutes between flat margins, chamfered edges.

    d = 0 is the panel face, negative goes into the panel; the back is at d = -thick."""
    a, b = s0 + margin, s1 - margin
    pitch = (b - a) / n
    w = pitch / 2 - fillet / 2
    pts = [(s0, -thick), (s0, -chamfer), (s0 + chamfer, 0.0)]
    for i in range(n):
        c = a + (i + 0.5) * pitch
        for k in range(segs + 1):
            t = math.pi * k / segs
            pts.append((c - w * math.cos(t), -depth * math.sin(t)))
    pts += [(s1 - chamfer, 0.0), (s1, -chamfer), (s1, -thick)]
    return pts


def chamfered_slab(name, rect, y0, y1, chamfer, material, bevel):
    """Slab with a 45-degree undercut all round (a counter that looks thinner at its edge)."""
    x0, x1, z0, z1 = rect
    bm = bmesh.new()

    def ring(inset, y):
        return [bm.verts.new(mesh.T(x, y, z)) for x, z in
                ((x0 + inset, z0 + inset), (x1 - inset, z0 + inset), (x1 - inset, z1 - inset), (x0 + inset, z1 - inset))]

    rings = [ring(chamfer, y0), ring(0.0, y0 + chamfer), ring(0.0, y1)]
    bm.faces.new(rings[0])
    bm.faces.new(list(reversed(rings[2])))
    for ra, rb in zip(rings, rings[1:]):
        for k in range(4):
            m = (k + 1) % 4
            bm.faces.new((ra[k], ra[m], rb[m], rb[k]))
    return mesh.finish(mesh.obj_from_bmesh(name, bm, material), bevel, 2)


# ----------------------------------------------------------------------------- parts
def build_counter(walnut):
    top = chamfered_slab("CounterTop", COUNTER, COUNTER_BOTTOM, COUNTER_TOP, 0.014, walnut, bevel=0.004)
    return mesh.uv_box(top, 0.5)  # U along X, the counter's long axis


def build_toe_kick(brass):
    """Recessed plinth, U-shaped in plan so the kneehole reaches the floor."""
    kx, kz = KNEE_X + 0.065, WORK_Z + 0.065
    plan = [(-1.39, -0.34), (-kx, -0.34), (-kx, kz), (kx, kz), (kx, -0.34), (1.39, -0.34), (1.39, 0.34), (-1.39, 0.34)]
    kick = mesh.prism("ToeKick", [(x, -z) for x, z in plan], 0.11, brass, plane="XY", loc=(0, 0, 0.055), bevel=0.002)
    return kick


def build_core(white, shadow):
    """Carcass behind the cladding: end walls, front wall, drawer pedestals and the work surface."""
    for s in (-1, 1):
        tbox("EndWall", (s * NICHE_X, s * CORE_X), (BODY_Y0, BODY_Y1), (-BODY_Z, CORE_Z), white, bevel=0.002)
        tbox("EndSheet", (s * CORE_X, s * (CORE_X + SHEET)), (BODY_Y0 + 0.001, BODY_Y1), (-BODY_Z, CORE_Z + SHEET),
             shadow, bevel=0)
    tbox("FrontWall", (-NICHE_X, NICHE_X), (BODY_Y0, BODY_Y1), (WORK_Z, CORE_Z), white, bevel=0)
    tbox("FrontSheet", (-CORE_X - SHEET, CORE_X + SHEET), (BODY_Y0 + 0.001, BODY_Y1), (CORE_Z, CORE_Z + SHEET), shadow, bevel=0)
    # Work surface: a white slab that bridges the kneehole and caps the pedestals.
    tbox("WorkSurface", (-NICHE_X, NICHE_X), (WORK_Y - WORK_THICK, WORK_Y), (-BODY_Z, WORK_Z), white, bevel=0.003)
    tbox("DeskPad", (-0.36, 0.36), (WORK_Y - 0.001, WORK_Y + 0.0025), (-0.35, -0.07), shadow, bevel=0.001, segments=1)
    # Drawer pedestals either side of the kneehole: handle-less fronts with finger-pull reveals.
    ped_top = WORK_Y - WORK_THICK
    for s in (-1, 1):
        xa, xb = s * KNEE_X, s * NICHE_X
        tbox("Pedestal", (xa, xb), (BODY_Y0, ped_top), (-BODY_Z + 0.017, WORK_Z), white, bevel=0.002)
        tbox("PedestalSheet", (xa + s * 0.003, xb), (BODY_Y0 + 0.002, ped_top), (-BODY_Z + 0.015, -BODY_Z + 0.017), shadow, bevel=0)
        y = BODY_Y0 + GAP
        for h in (0.232, 0.166, 0.150):
            tbox("DrawerFront", (xa + s * GAP, xb - s * GAP), (y, y + h), (-BODY_Z, -BODY_Z + 0.015), white, bevel=0.002)
            y += h + 0.014  # finger-pull reveal above each front


def build_cladding(white, glow):
    # Public fascia: five fluted panels separated by shadow reveals.
    x0, x1, count = -(CORE_X + SHEET), CORE_X + SHEET, 5
    width = (x1 - x0 - GAP * (count - 1)) / count
    for i in range(count):
        a = x0 + i * (width + GAP)
        # Eight broad flutes per panel: narrower flutes alias into moire bands from across the lobby.
        section = fluted_section(a, a + width, 8, 0.017, 0.010, 0.030, CLAD)
        panel = mesh.prism(f"Fascia{i}", [(s, -(BODY_Z + d)) for s, d in section], FASCIA_TOP - BODY_Y0, white,
                           plane="XY", loc=(0, 0, (FASCIA_TOP + BODY_Y0) / 2), bevel=0)
        mesh.finish(panel, 0, sharp=28.0)  # crisp flute arrises (the first flute facet turns 34 degrees)
    # Plain end cladding, two panels per end, stopping short of the fascia (negative corner).
    for s in (-1, 1):
        for za, zb in ((-BODY_Z, -GAP / 2), (GAP / 2, CORE_Z + SHEET)):
            tbox("EndPanel", (s * (CORE_X + SHEET), s * BODY_X), (BODY_Y0, FASCIA_TOP), (za, zb), white, bevel=0.002)
    # Light line tucked into the recessed lip under the counter, and a task light over the work surface.
    tbox("LipGlow", (-(CORE_X - 0.02), CORE_X - 0.02), (COUNTER_BOTTOM - 0.026, COUNTER_BOTTOM - 0.004),
         (CORE_Z + SHEET, CORE_Z + SHEET + 0.006), glow, bevel=0)
    tbox("TaskGlow", (-1.15, 1.15), (COUNTER_BOTTOM - 0.008, COUNTER_BOTTOM - 0.0005), (-0.06, -0.03), glow, bevel=0)


def build():
    white = mesh.pbr_mat("RecWhite", "plaster", tint=mesh.srgb(0xDCDED8), rough=0.42, coat=0.14, normal_strength=0.22, max_size=256)
    walnut = mesh.pbr_mat("RecWalnut", "walnut", tint=mesh.srgb(0x6E4932), rough=0.38, coat=0.18, normal_strength=0.40, max_size=256)
    brass = mesh.pbr_mat("RecBrass", "metal", tint=mesh.srgb(0xC29B52), rough=0.24, metal=1.0, normal_strength=0.25, max_size=256)
    shadow = mesh.mat("RecShadow", mesh.srgb(0x16191B), rough=0.68)
    glow = mesh.mat("RecGlow", (0.24, 0.92, 0.76), rough=0.45, emission=(0.24, 0.92, 0.76), strength=2.4)

    build_counter(walnut)
    build_toe_kick(brass)
    build_core(white, shadow)
    build_cladding(white, glow)

    import bpy

    for o in [o for o in bpy.context.scene.collection.all_objects if o.type == "MESH"]:
        lo, hi = bounds3(o)
        if o.name in ("CounterTop", "ToeKick"):
            continue
        assert lo[0] >= -BODY_X - 1e-4 and hi[0] <= BODY_X + 1e-4, (o.name, lo, hi)
        assert lo[2] >= -BODY_Z - 1e-4 and hi[2] <= BODY_Z + 1e-4, (o.name, lo, hi)
        assert lo[1] >= BODY_Y0 - 1e-4 and hi[1] <= 1.04 + 1e-4, (o.name, lo, hi)
        # kneehole stays clear down to the floor
        assert not (lo[0] < KNEE_X - 0.01 and hi[0] > -KNEE_X + 0.01 and lo[2] < WORK_Z - 0.01 and lo[1] < WORK_Y - WORK_THICK - 0.01), o.name

    objs = mesh.merge_by_material("Rec", keep=("CounterTop", "ToeKick"))
    by = {o.name: o for o in objs}
    assert sorted(by) == ["CounterTop", "Rec_RecGlow", "Rec_RecShadow", "Rec_RecWhite", "ToeKick"], sorted(by)
    lo, hi = bounds3(by["CounterTop"])
    assert all(abs(a - b) < 1e-4 for a, b in zip(lo + hi, (-1.52, COUNTER_BOTTOM, -0.42, 1.52, COUNTER_TOP, 0.48))), (lo, hi)
    lo, hi = bounds3(by["ToeKick"])
    assert all(abs(a - b) < 1e-4 for a, b in zip(lo + hi, (-1.39, 0.0, -0.34, 1.39, 0.11, 0.34))), (lo, hi)
    tris = sum(len(p.vertices) - 2 for o in objs for p in o.data.polygons)
    assert tris <= 12000, f"reception desk over budget: {tris} tris"
