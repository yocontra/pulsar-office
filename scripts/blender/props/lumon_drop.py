"""Lobby sculpture: a cut-gem sapphire droplet held in a brass cup on a slim rod, above a
fluted white marble drum with brushed-brass mouldings and a shadow reveal at the floor.

Three.js frame: origin on the floor under the centre; plinth top at y = 0.92, droplet
y 1.05..2.03 with a 0.26 belly radius. `LumonDroplet` stays its own object.
"""
import math

import bmesh

from lib import mesh

OUTPUT = "lumon-drop.glb"

PLINTH_TOP = 0.92
SHAFT_R = 0.50
DROP_BOTTOM, DROP_TIP, DROP_R = 1.05, 2.03, 0.26
DROP_CENTRE = DROP_BOTTOM + DROP_R  # centre of the belly sphere
SEGMENTS = 14  # facets around the droplet


# ----------------------------------------------------------------------------- local helpers
def bounds3(ob):
    """Object bounds in Three.js space: (min xyz), (max xyz)."""
    xs = [v.co.x for v in ob.data.vertices]
    ys = [v.co.z for v in ob.data.vertices]
    zs = [-v.co.y for v in ob.data.vertices]
    return (min(xs), min(ys), min(zs)), (max(xs), max(ys), max(zs))


def half_round(r, y, radius, steps=6):
    """Lathe profile of a torus moulding standing `radius` proud of the cylinder r, centred at y."""
    return [(r + radius * math.sin(math.radians(a)), y - radius * math.cos(math.radians(a)))
            for a in [180.0 * i / steps for i in range(steps + 1)]]


def fluted_drum(name, radius, flutes, depth, fillet, y0, y1, material, segs=6):
    """Column shaft: concave flutes separated by flat fillets, extruded from y0 to y1."""
    pts = []
    pitch = math.tau / flutes
    half_flute = (pitch - fillet / radius) / 2
    for i in range(flutes):
        c = i * pitch
        for k in range(segs + 1):
            a = c - half_flute + 2 * half_flute * k / segs
            r = radius - depth * math.sin(math.pi * k / segs)
            pts.append((r * math.cos(a), r * math.sin(a)))
    drum = mesh.prism(name, pts, y1 - y0, material, plane="XY", loc=(0, 0, (y0 + y1) / 2), bevel=0)
    return mesh.finish(drum, 0, sharp=28.0)  # crisp arrises between flute and fillet


def droplet_profile(count_low=3, count_high=5, power=1.35):
    """(radius, y) rings of the teardrop between its bottom pole and its tip (poles excluded)."""
    rings = []
    for i in range(1, count_low + 1):  # belly: part of a sphere
        t = math.radians(90.0 * (i / count_low) ** 0.82)
        rings.append((DROP_R * math.sin(t), DROP_CENTRE - DROP_R * math.cos(t)))
    height = DROP_TIP - DROP_CENTRE
    for i in range(1, count_high + 1):  # shoulder and neck: tangent at the belly, concave to the point
        s = i / (count_high + 1)
        rings.append((DROP_R * (1 - s) ** power * (1 + power * s), DROP_CENTRE + height * s))
    return rings


def build_droplet(material):
    """Briolette-style cut: every ring is turned half a facet against the one below."""
    bm = bmesh.new()
    bottom = bm.verts.new(mesh.T(0, DROP_BOTTOM, 0))
    tip = bm.verts.new(mesh.T(0, DROP_TIP, 0))
    rings = []
    for idx, (r, y) in enumerate(droplet_profile()):
        off = 0.5 if idx % 2 else 0.0
        rings.append([bm.verts.new(mesh.T(r * math.cos(math.tau * (k + off) / SEGMENTS), y,
                                          r * math.sin(math.tau * (k + off) / SEGMENTS))) for k in range(SEGMENTS)])
    for k in range(SEGMENTS):
        m = (k + 1) % SEGMENTS
        bm.faces.new((bottom, rings[0][k], rings[0][m]))
        bm.faces.new((rings[-1][k], tip, rings[-1][m]))
    for idx, (ra, rb) in enumerate(zip(rings, rings[1:])):
        for k in range(SEGMENTS):
            m = (k + 1) % SEGMENTS
            if idx % 2 == 0:  # rb is turned +half a step: rb[k] sits between ra[k] and ra[m]
                bm.faces.new((ra[k], ra[m], rb[k]))
                bm.faces.new((ra[m], rb[m], rb[k]))
            else:  # ra is the turned ring: ra[k] sits between rb[k] and rb[m]
                bm.faces.new((ra[k], rb[m], rb[k]))
                bm.faces.new((ra[k], ra[m], rb[m]))
    return mesh.obj_from_bmesh("LumonDroplet", bm, material, smooth=False)  # flat facets: never finish()


def build_plinth(marble, brass, shadow):
    # Shadow reveal at the floor, then the marble base step.
    mesh.lathe("PlinthReveal", [(0.560, 0.0), (0.560, 0.024), (0.0, 0.024)], shadow, segments=48)
    mesh.lathe("PlinthBase", [(0.540, 0.022), (0.597, 0.022), (0.600, 0.025), (0.600, 0.080), (0.592, 0.088),
                              (0.480, 0.088)], marble, segments=64, axis="Z")
    # Fluted shaft between two brushed-brass torus mouldings.
    shaft_y0, shaft_y1 = 0.088, 0.812
    fluted_drum("PlinthShaft", SHAFT_R, 30, 0.020, 0.016, shaft_y0, shaft_y1, marble)
    mesh.lathe("BaseRing", [(SHAFT_R - 0.03, 0.089)] + half_round(SHAFT_R + 0.004, 0.104, 0.015)
               + [(SHAFT_R - 0.03, 0.119)], brass, segments=64)
    mesh.lathe("NeckRing", [(SHAFT_R - 0.03, 0.790)] + half_round(SHAFT_R + 0.002, 0.801, 0.011)
               + [(SHAFT_R - 0.03, 0.812)], brass, segments=64)
    # Capital: cavetto flare to a plain abacus, top face at 0.92.
    capital = [(SHAFT_R - 0.03, 0.810), (SHAFT_R + 0.002, 0.812), (0.510, 0.819), (0.527, 0.835), (0.553, 0.857),
               (0.574, 0.870), (0.585, 0.873), (0.585, PLINTH_TOP - 0.008), (0.577, PLINTH_TOP), (0.0, PLINTH_TOP)]
    mesh.lathe("PlinthCapital", capital, marble, segments=64)


def build_mount(brass):
    """Dished brass cap on the plinth, slim rod with a collar, and the cup that cradles the droplet."""
    cap = [(0.335, PLINTH_TOP - 0.001), (0.335, 0.927), (0.329, 0.933), (0.250, 0.9365), (0.160, 0.9405), (0.100, 0.946),
           (0.068, 0.955), (0.050, 0.966), (0.040, 0.970), (0.0, 0.970)]
    mesh.lathe("DropCap", cap, brass, segments=56)
    # The droplet's lowest facets form a cone from its bottom pole; the cup follows that cone.
    low_r, low_y = droplet_profile()[0]
    slope = (low_y - DROP_BOTTOM) / low_r

    def glass(r):
        return DROP_BOTTOM + slope * r

    rod = [(0.044, 0.968), (0.030, 0.974), (0.0225, 0.986), (0.0205, 1.006), (0.0205, 1.013), (0.030, 1.017),
           (0.033, 1.023), (0.030, 1.029), (0.0215, 1.033), (0.0225, 1.039),
           (0.034, glass(0.034) - 0.010), (0.066, glass(0.066) - 0.0075), (0.094, glass(0.094) - 0.0045),
           (0.101, glass(0.101) - 0.0020), (0.1015, glass(0.1015) + 0.0015), (0.097, glass(0.097) + 0.0010),
           (0.060, glass(0.060) - 0.0008), (0.0, DROP_BOTTOM - 0.0008)]
    mesh.lathe("DropRod", rod, brass, segments=40)


def build():
    marble = mesh.mat("PlinthMarble", mesh.srgb(0xEEEEEA), rough=0.3)
    brass = mesh.mat("DropBrass", mesh.srgb(0xC8A45C), rough=0.22, metal=1.0)
    # Lit sapphire glass: clear-coated, transmissive, with a faint inner glow so it never reads as paint.
    sapphire = mesh.mat("LumonSapphire", (0.04, 0.30, 0.78), rough=0.05, transmission=0.88, ior=1.5, coat=1.0,
                        emission=(0.018, 0.1125, 0.2925), strength=1.0)
    shadow = mesh.mat("PlinthShadow", mesh.srgb(0x17191B), rough=0.6)

    build_plinth(marble, brass, shadow)
    build_mount(brass)
    drop = build_droplet(sapphire)
    assert all(not p.use_smooth for p in drop.data.polygons)
    for p in drop.data.polygons:  # closed gem: every facet faces away from the axis / centre
        c = p.center
        assert p.normal.dot((c.x, c.y, c.z - (DROP_CENTRE + 0.2))) > 0, "droplet facet faces inward"

    objs = mesh.merge_by_material("Drop", keep=("LumonDroplet",))
    names = sorted(o.name for o in objs)
    assert names == ["Drop_DropBrass", "Drop_PlinthMarble", "Drop_PlinthShadow", "LumonDroplet"], names
    lo, hi = bounds3(next(o for o in objs if o.name == "LumonDroplet"))
    assert abs(lo[1] - DROP_BOTTOM) < 1e-4 and abs(hi[1] - DROP_TIP) < 1e-4 and 0.25 < hi[0] <= DROP_R + 1e-4, (lo, hi)
    for o in objs:
        lo, hi = bounds3(o)
        assert lo[1] >= -1e-5 and max(abs(lo[0]), abs(hi[0]), abs(lo[2]), abs(hi[2])) <= 0.62 + 1e-4, (o.name, lo, hi)
    tris = sum(len(p.vertices) - 2 for o in objs for p in o.data.polygons)
    assert tris <= 8000, f"droplet over budget: {tris} tris"
