"""office-chair.glb: mid-century Lumon swivel task chair.

Three.js frame: origin on the floor under the seat centre, the sitter faces +Z, +Y up.
Authoring is in Blender world (x, -z, y); `T()` converts engine numbers.

Parts (real separate pieces, merged per material at the end):
  five-star die-cast base + hub + gas lift (chrome), five twin-wheel casters (rubber wheels,
  moulded hoods), tilt mechanism with tension knob and two levers, moulded seat pan,
  contoured seat cushion with a welt (piping), moulded rear shell, lumbar back cushion with a
  welt, chrome spine bar, chrome loop arms with soft pads.
"""
import math

import bmesh
import bpy
from mathutils import Matrix, Vector

from lib import mesh, specs
from lib.mesh import T

OUTPUT = "office-chair.glb"

# ------------------------------------------------------------------ dimensions (Three.js m)
SEAT_TOP = specs.SEAT_TOP_Y  # 0.460 at the sit point (bottom of the dish)
SEAT_HALF_W = 0.235
SEAT_Z0, SEAT_Z1 = -0.21, 0.235
SEAT_NOMINAL = SEAT_TOP + 0.0065  # cushion crown before the dish
PAN_TOP, PAN_BOTTOM = 0.421, 0.3985
MECH_Y0, MECH_Y1 = 0.352, 0.402

BACK_HALF_W = 0.21
BACK_HALF_H = 0.215
BACK_RECLINE = math.radians(7.0)
BACK_LUMBAR_Y = 0.62
BACK_FRONT_Z = -0.17  # cushion front surface at lumbar height
BACK_LIMIT_Z = -0.15  # nothing of the backrest forward of this

ARM_X = specs.ARMREST_X  # 0.262
ARM_TOP = specs.ARMREST_TOP_Y  # 0.655
ARM_Z0, ARM_Z1 = -0.11, 0.15
ARM_TUBE_R = 0.0105

BASE_R = 0.286
CASTER_R = 0.270
WHEEL_R = 0.025
CASTER_YAW_DEG = (8.0, 200.0, -25.0, 160.0, 30.0)  # swivel angle of each caster off its tangent


# ------------------------------------------------------------------ local helpers
def _smooth(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3.0 - 2.0 * t)


def _outline(hw, hh, radii, inset=0.0, corner_steps=5, side_pts=(4, 4), center=(0.0, 0.0)):
    """CCW rounded rectangle; radii = (+x+y, -x+y, -x-y, +x-y). Same point count for any inset."""
    hw -= inset
    hh -= inset
    arcs = []
    for (sx, sy, a0), r in zip(((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)), radii):
        r = max(r - inset, 0.0015)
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


def _pillow(name, hw, hh, radii, rings, material, caps=(0.7, 0.42, 0.18), cap_center=(0.0, 0.0),
            center=(0.0, 0.0), close_bottom=False, **kw):
    """Soft/moulded slab: rounded-rect rings (inset, height) from the hidden rim to the face,
    then concentric cap rings to a centre vertex. Returns (object, ring vertex indices, centre index)."""
    bm = bmesh.new()
    loops = []
    for inset, w in rings:
        loops.append([bm.verts.new((x, y, w)) for x, y in _outline(hw, hh, radii, inset, center=center, **kw)])
    last_inset, last_w = rings[-1]
    base = _outline(hw, hh, radii, last_inset, center=center, **kw)
    for s in caps:
        loops.append([bm.verts.new((cap_center[0] + (x - cap_center[0]) * s,
                                    cap_center[1] + (y - cap_center[1]) * s, last_w)) for x, y in base])
    n = len(base)
    for a, b in zip(loops, loops[1:]):
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((a[i], a[j], b[j], b[i]))
    c = bm.verts.new((cap_center[0], cap_center[1], last_w))
    for i in range(n):
        bm.faces.new((loops[-1][i], loops[-1][(i + 1) % n], c))
    if close_bottom:
        bm.faces.new(list(reversed(loops[0])))
    bm.verts.index_update()
    ring_idx = [[v.index for v in loop] for loop in loops]
    ci = c.index
    ob = mesh.obj_from_bmesh(name, bm, material)
    return ob, ring_idx, ci


def _fillet(points, radius, steps=5):
    """Polyline with every interior corner replaced by an arc of `radius`."""
    pts = [Vector(p) for p in points]
    out = [pts[0]]
    for a, b, c in zip(pts, pts[1:], pts[2:]):
        d1, d2 = (b - a).normalized(), (c - b).normalized()
        theta = d1.angle(d2)
        if theta < 1e-4:
            out.append(b)
            continue
        t = radius * math.tan(theta * 0.5)
        centre = b + (d2 - d1).normalized() * (radius / math.cos(theta * 0.5))
        r0, r1 = ((b - d1 * t) - centre).normalized(), ((b + d2 * t) - centre).normalized()
        for i in range(steps + 1):
            out.append(centre + r0.slerp(r1, i / steps) * radius)  # Vector.slerp returns unit length
    out.append(pts[-1])
    return out


def _loft(name, sections, material, bevel=0.002, segments=2):
    """Skin closed cross-sections (equal point counts) into a capped solid."""
    bm = bmesh.new()
    loops = [[bm.verts.new(p) for p in sec] for sec in sections]
    n = len(loops[0])
    for a, b in zip(loops, loops[1:]):
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bm.faces.new(list(reversed(loops[0])))
    bm.faces.new(loops[-1])
    ob = mesh.obj_from_bmesh(name, bm, material)
    return mesh.finish(ob, bevel, segments)


def _ribbon(name, path_yz, width, thickness, material, bevel=0.0015):
    """Flat bar swept along a path in the Blender YZ plane (x = 0), `width` along X."""
    secs = []
    for i, p in enumerate(path_yz):
        a = path_yz[max(i - 1, 0)]
        b = path_yz[min(i + 1, len(path_yz) - 1)]
        tan = (Vector(b) - Vector(a)).normalized()
        nrm = Vector((-tan.y, tan.x)) * (thickness * 0.5)
        hw = width * 0.5
        secs.append([Vector((-hw, p[0] - nrm.x, p[1] - nrm.y)), Vector((hw, p[0] - nrm.x, p[1] - nrm.y)),
                     Vector((hw, p[0] + nrm.x, p[1] + nrm.y)), Vector((-hw, p[0] + nrm.x, p[1] + nrm.y))])
    return _loft(name, secs, material, bevel=bevel)


def _ring_path(ob, idx):
    return [ob.data.vertices[i].co.copy() for i in idx]


def _outward(ob):
    """3 x signed volume for a closed mesh; negative means the faces point inward."""
    me = ob.data
    c = sum((v.co for v in me.vertices), Vector()) / max(1, len(me.vertices))
    return sum(p.area * p.normal.dot(p.center - c) for p in me.polygons)


def _tris(obs):
    n = 0
    for o in obs:
        o.data.calc_loop_triangles()
        n += len(o.data.loop_triangles)
    return n


# ------------------------------------------------------------------ build
def build():
    fabric = mesh.pbr_mat("ChairFabric", "fabric", tint=mesh.srgb(0x223E36), rough=0.88, sheen=0.55, normal_strength=0.42, max_size=256)
    piping = mesh.mat("ChairPiping", mesh.srgb(0x4E6459), rough=0.78, sheen=0.35)
    shell = mesh.mat("ChairShell", mesh.srgb(0x191C1E), rough=0.52)
    chrome = mesh.pbr_mat("ChairChrome", "metal", tint=mesh.srgb(0xDDE2E6), rough=0.16, metal=1.0, normal_strength=0.18, max_size=256)
    rubber = mesh.mat("ChairRubber", mesh.srgb(0x121314), rough=0.76)

    _base(chrome, shell)
    _casters(chrome, shell, rubber)
    _mechanism(chrome, shell)
    seat_fabric = _seat(fabric, piping, shell)
    back_fabric, back_parts, back_m = _back(fabric, piping, shell)
    _spine(chrome, shell, back_m)
    pads = _arms(chrome, rubber)

    _checks(seat_fabric, back_fabric, back_parts, pads)
    mesh.merge_by_material("Chair")


def _base(chrome, shell):
    # Die-cast arm: rounded section that tapers and drops from the hub to the caster boss.
    stations = ((0.030, 0.052, 0.036, 0.123), (0.085, 0.047, 0.033, 0.117), (0.160, 0.040, 0.028, 0.104),
                (0.230, 0.034, 0.024, 0.092), (0.272, 0.031, 0.022, 0.086), (BASE_R, 0.020, 0.016, 0.083))
    secs = []
    for r, w, h, top in stations:
        rr = mesh.rounded_rect(w, h, min(w * 0.42, h * 0.48), steps=3)
        secs.append([Vector((r, a, top - h * 0.5 + b)) for a, b in rr])
    arm = _loft("BaseArm_0", secs, chrome, bevel=0.0015, segments=1)
    boss = mesh.lathe("CasterBoss_0", [(0.0, 0.059), (0.0125, 0.059), (0.0155, 0.062), (0.0155, 0.083), (0.0135, 0.0875),
                                    (0.008, 0.0902), (0.0, 0.0908)], chrome, segments=16, loc=(CASTER_R, 0, 0), sharp=40.0)
    for k in range(1, 5):
        rot = (0, 0, math.tau * k / 5)
        mesh.copy(arm, f"BaseArm_{k}", rot=rot)
        mesh.copy(boss, f"CasterBoss_{k}", rot=rot)
    # Hub, outer column and piston as one turned part.
    mesh.lathe("GasLift", [(0.0, 0.070), (0.041, 0.070), (0.047, 0.075), (0.047, 0.119), (0.043, 0.127),
                           (0.031, 0.136), (0.0265, 0.143), (0.0265, 0.262), (0.0165, 0.262),
                           (0.0165, MECH_Y0 + 0.01)], chrome, segments=24, sharp=30.0)
    mesh.lathe("LiftCollar", [(0.0255, 0.250), (0.0305, 0.252), (0.0305, 0.268), (0.028, 0.2715), (0.0185, 0.2715),
                              (0.0185, 0.262)], shell, segments=24, sharp=30.0)


def _casters(chrome, shell, rubber):
    """Twin-wheel casters (Kevi style): two domed wheels on a central moulded body."""
    trail = 0.013
    # Template at the origin: swivel axis = Z, axle along X, the wheels trail along +Y.
    prof = [(0.012, 0.0), (0.0235, 0.0), (WHEEL_R, 0.002), (WHEEL_R, 0.0085), (0.0232, 0.0112), (0.014, 0.0122),
            (0.0, 0.0112)]
    w_r = mesh.lathe("tplWheelR", prof, rubber, segments=20, loc=(0.0072, trail, WHEEL_R), axis="X", sharp=50.0)
    w_l = mesh.mirror_x(w_r, "tplWheelL")
    outline = []
    for i in range(9):
        a = math.radians(18 + 144 * i / 8)
        outline.append((trail + 0.0278 * math.cos(a), WHEEL_R + 0.0278 * math.sin(a)))
    for i in range(6):
        a = math.radians(200 + 140 * i / 5)
        outline.append((trail + 0.015 * math.cos(a), WHEEL_R + 0.015 * math.sin(a)))
    body = mesh.prism("tplBody", outline, 0.0145, shell, plane="YZ", bevel=0.002, segments=1, angle=50.0)
    neck = mesh.cylinder("tplNeck", 0.0105, 0.016, (0, 0, 0.051), shell, verts=12, bevel=0)
    stem = mesh.cylinder("tplStem", 0.006, 0.008, (0, 0, 0.0595), chrome, verts=12, bevel=0, caps=False)
    parts = (w_l, w_r, body, neck, stem)
    for k in range(5):
        a = math.tau * k / 5
        yaw = a + math.radians(CASTER_YAW_DEG[k])
        loc = (CASTER_R * math.cos(a), CASTER_R * math.sin(a), 0.0)
        for p in parts:
            mesh.copy(p, p.name.replace("tpl", "Caster") + f"_{k}", loc=loc, rot=(0, 0, yaw))
    for p in parts:
        me = p.data
        bpy.data.objects.remove(p, do_unlink=True)
        bpy.data.meshes.remove(me)


def _mechanism(chrome, shell):
    mesh.box("TiltMech", (0.16, 0.19, MECH_Y1 - MECH_Y0), T(0, (MECH_Y0 + MECH_Y1) / 2, -0.02), shell, bevel=0.007, segments=2)
    mesh.box("TiltMechPlate", (0.30, 0.15, 0.006), T(0, MECH_Y1 - 0.002, 0.0), shell, bevel=0.002, segments=1)
    mesh.cylinder("TensionKnob", 0.024, 0.030, T(0, MECH_Y0 - 0.013, 0.045), shell, verts=16, bevel=0.004, segments=2)
    for side, z, length in ((1, 0.012, 0.150), (-1, -0.018, 0.118)):
        x0 = 0.07
        mesh.cylinder(f"LeverRod_{side}", 0.0042, length, T(side * (x0 + length / 2), 0.376, z), chrome, axis="X", verts=12, bevel=0)
        mesh.box(f"LeverPaddle_{side}", (0.05, 0.024, 0.009), T(side * (x0 + length + 0.012), 0.376, z), shell, bevel=0.0035, segments=2)


def _seat_shape(v):
    """Plan taper toward the rear (Blender y = -z)."""
    z = -v.y
    v.x *= 1.0 - 0.05 * _smooth(0.02, SEAT_Z0, z)
    return v


def _seat(fabric, piping, shell):
    cy = -(SEAT_Z0 + SEAT_Z1) / 2  # outline centre in Blender Y
    hh = (SEAT_Z1 - SEAT_Z0) / 2
    radii = (0.05, 0.05, 0.062, 0.062)  # rear corners, then the two front corners
    top = SEAT_NOMINAL
    rings = [(0.016, 0.4175, 0.0), (0.005, 0.4195, 0.0), (0.0, 0.4245, 0.0), (0.0, top - 0.0215, 0.6),
             (0.0028, top - 0.0125, 0.78), (0.0095, top - 0.0058, 0.92), (0.022, top - 0.0016, 1.0), (0.042, top, 1.0)]
    cushion, idx, ci = _pillow("SeatCushion", SEAT_HALF_W, hh, radii, [(i, w) for i, w, _ in rings], fabric,
                               center=(0, cy), cap_center=(0, 0), side_pts=(4, 4))
    weight = {}
    for (_, _, wgt), loop in zip(rings, idx):
        for i in loop:
            weight[i] = wgt
    for loop in idx[len(rings):]:
        for i in loop:
            weight[i] = 1.0
    weight[ci] = 1.0

    def contour(x, z):
        dish = -0.0065 * math.exp(-((x / 0.15) ** 2 + (z / 0.16) ** 2))
        side = 0.004 * _smooth(0.10, 0.20, abs(x)) * (1.0 - _smooth(0.0, 0.13, z))
        rear = 0.002 * _smooth(-0.10, -0.19, z)
        t = min(1.0, max(0.0, (z - 0.085) / 0.15))
        return dish + side + rear - 0.022 * t * t

    for v in cushion.data.vertices:
        v.co.z += contour(v.co.x, -v.co.y) * weight[v.index]
    mesh.deform(cushion, _seat_shape)
    # Snap the sit point to the spec height.
    dz = SEAT_TOP - cushion.data.vertices[ci].co.z
    mesh.place(cushion, (0, 0, dz))
    welt = mesh.tube("SeatWelt", _ring_path(cushion, idx[3]), 0.0036, piping, resolution=1, ring=8, cyclic=True)

    pan_rings = [(0.010, PAN_TOP - 0.0015), (0.004, PAN_TOP), (0.0, PAN_TOP - 0.003), (0.0, 0.412), (0.006, 0.4035),
                 (0.022, PAN_BOTTOM + 0.001), (0.055, PAN_BOTTOM)]
    pan, _, _ = _pillow("SeatPan", SEAT_HALF_W + 0.004, hh + 0.004, tuple(r + 0.004 for r in radii), pan_rings, shell,
                        caps=(0.55,), center=(0, cy), cap_center=(0, cy), side_pts=(4, 4))
    mesh.deform(pan, _seat_shape)
    mesh.finish(pan, bevel=0, sharp=38.0)
    return [cushion, welt]


def _back(fabric, piping, shell):
    """Backrest built flat (x, v up, w toward the sitter), then reclined and placed."""
    s, c = math.sin(BACK_RECLINE), math.cos(BACK_RECLINE)
    v_lumbar = -BACK_HALF_H + (BACK_LUMBAR_Y - 0.525) / c
    radii = (0.085, 0.085, 0.05, 0.05)
    face = 0.050
    rings = [(0.014, 0.0, 0.0), (0.004, 0.003, 0.0), (0.0, 0.008, 0.0), (0.0, face - 0.021, 0.55), (0.0028, face - 0.012, 0.75),
             (0.0095, face - 0.005, 0.9), (0.022, face - 0.0014, 1.0), (0.044, face, 1.0)]
    cushion, idx, ci = _pillow("BackCushion", BACK_HALF_W, BACK_HALF_H, radii, [(i, w) for i, w, _ in rings], fabric,
                               cap_center=(0, v_lumbar * 0.45), side_pts=(4, 5))
    weight = {}
    for (_, _, wgt), loop in zip(rings, idx):
        for i in loop:
            weight[i] = wgt
    for loop in idx[len(rings):]:
        for i in loop:
            weight[i] = 1.0
    weight[ci] = 1.0

    def wrap(x):
        return 0.013 * (x / BACK_HALF_W) ** 2  # the whole backrest curves around the sitter

    def lumbar(x, v):
        bulge = 0.018 * math.exp(-((v - v_lumbar) / 0.10) ** 2) * (1.0 - 0.3 * (x / BACK_HALF_W) ** 2)
        thin_top = -0.010 * _smooth(0.0, BACK_HALF_H, v)
        return bulge + thin_top

    for v in cushion.data.vertices:
        v.co.z += lumbar(v.co.x, v.co.y) * weight[v.index] + wrap(v.co.x)

    shell_rings = [(0.0075, 0.0125), (0.0035, 0.0145), (0.0, 0.0115), (0.0, -0.003), (0.0045, -0.014), (0.016, -0.023),
                   (0.036, -0.0255), (0.07, -0.0265)]
    grow = 0.0075
    rear, _, _ = _pillow("BackShell", BACK_HALF_W + grow, BACK_HALF_H + grow, tuple(r + grow for r in radii), shell_rings,
                         shell, caps=(0.6, 0.25), side_pts=(4, 5))
    for v in rear.data.vertices:
        v.co.z += wrap(v.co.x)
    boss = mesh.box("BackBoss", (0.12, 0.19, 0.012), (0, -0.07, -0.030), shell, bevel=0.0035, segments=2)

    # Local (x, v, w) -> Blender world: v leans back by the recline, w points to the sitter (-Y).
    m = Matrix(((1, 0, 0, 0), (0, s, -c, 0), (0, c, s, 0), (0, 0, 0, 1)))
    for ob in (cushion, rear, boss):
        ob.data.transform(m)
    # Snap: front surface at lumbar height to BACK_FRONT_Z, cushion vertical centre to its design height.
    front = min(v.co.y for v in cushion.data.vertices if abs(v.co.x) < 0.04 and abs(v.co.z - (v_lumbar * c)) < 0.03)
    zc = 0.525 + BACK_HALF_H * c
    off = Vector((0, -BACK_FRONT_Z - front, zc))
    for ob in (cushion, rear, boss):
        mesh.place(ob, off)
    mesh.finish(rear, bevel=0, sharp=38.0)
    welt = mesh.tube("BackWelt", _ring_path(cushion, idx[3]), 0.0036, piping, resolution=1, ring=8, cyclic=True)
    world = Matrix.Translation(off) @ m
    return [cushion, welt], [cushion, welt, rear, boss], world


def _spine(chrome, shell, back_m):
    """Chrome flat bar from the tilt mechanism up the back of the shell."""
    w_bar = -0.036 - 0.0035  # behind the boss
    top = back_m @ Vector((0, 0.01, w_bar))
    low = back_m @ Vector((0, -0.40, w_bar))
    y_h = MECH_Y0 + 0.02  # height of the horizontal run under the seat
    t = (y_h - low.z) / (top.z - low.z)
    corner = low + (top - low) * t
    path = _fillet([(0.02, y_h, 0), (corner.y, y_h, 0), (top.y, top.z, 0)], 0.055, steps=7)
    _ribbon("BackSpine", [(p.x, p.y) for p in path], 0.052, 0.007, chrome)
    for v in (-0.02, -0.12):
        p = back_m @ Vector((0, v, w_bar - 0.0035))
        bolt = mesh.cylinder(f"SpineBolt_{v}", 0.0075, 0.005, (0, 0, 0), shell, verts=12, bevel=0.0012, segments=1)
        bolt.data.transform(Matrix.Translation(p) @ back_m.to_3x3().to_4x4() @ Matrix.Translation((0, 0, -0.0015)))


def _arms(chrome, rubber):
    y_run = PAN_BOTTOM - ARM_TUBE_R + 0.0005  # tube tucked under the seat pan
    y_top = ARM_TOP - 0.028 + 0.004
    pts = [T(0.06, y_run, 0.070), T(ARM_X, y_run, 0.070), T(ARM_X, y_top, 0.118), T(ARM_X, y_top, -0.082),
           T(ARM_X, y_run, -0.048), T(0.06, y_run, -0.048)]
    path = _fillet(pts, 0.032, steps=5)
    tube = mesh.tube("ArmTube_R", path, ARM_TUBE_R, chrome, resolution=1, ring=16, cyclic=False, caps=True)
    mesh.mirror_x(tube, "ArmTube_L")

    hl = (ARM_Z1 - ARM_Z0) / 2
    cz = (ARM_Z0 + ARM_Z1) / 2
    rings = [(0.007, -0.027), (0.002, -0.0252), (0.0, -0.021), (0.0, -0.0085), (0.0015, -0.004), (0.0048, -0.0012),
             (0.010, 0.0)]
    pad, _, _ = _pillow("ArmPad_R", 0.0285, hl, (0.022, 0.022, 0.024, 0.024), rings, rubber, caps=(0.5,),
                        close_bottom=True, corner_steps=4, side_pts=(0, 6))

    def shape(v):
        z = -v.y  # pad-local, front positive
        v.z -= 0.007 * _smooth(0.055, hl, z) ** 1.5 + 0.003 * _smooth(-0.07, -hl, z)
        return v

    mesh.deform(pad, shape)
    top = max(v.co.z for v in pad.data.vertices)
    mesh.place(pad, (ARM_X, -cz, ARM_TOP - top))
    left = mesh.mirror_x(pad, "ArmPad_L")
    return [pad, left]


def _checks(seat_fabric, back_fabric, back_parts, pads):
    obs = [o for o in bpy.context.scene.collection.all_objects if o.type == "MESH"]
    lo_y = min(v.co.z for o in obs for v in o.data.vertices)
    print(f"[chair] floor contact min y = {lo_y:.5f}")
    cushion = seat_fabric[0]
    sit = min(cushion.data.vertices, key=lambda v: v.co.x ** 2 + v.co.y ** 2 - v.co.z * 1e-3 if v.co.z > 0.44 else 9)
    print(f"[chair] sit point y = {sit.co.z:.4f} at ({sit.co.x:.3f}, {-sit.co.y:.3f}); cushion max y = "
          f"{max(v.co.z for v in cushion.data.vertices):.4f}")
    front = max(v.co.z for o in seat_fabric for v in o.data.vertices if -v.co.y >= 0.20)
    print(f"[chair] seat max y for z>=0.20 = {front:.4f} (limit 0.462)")
    sx = [v.co.x for o in seat_fabric for v in o.data.vertices]
    sz = [-v.co.y for o in seat_fabric for v in o.data.vertices]
    print(f"[chair] seat x {min(sx):.3f}..{max(sx):.3f} z {min(sz):.3f}..{max(sz):.3f}")
    bz = max(-v.co.y for o in back_parts for v in o.data.vertices)
    by = max(v.co.z for o in back_parts for v in o.data.vertices)
    bx = max(abs(v.co.x) for o in back_fabric for v in o.data.vertices)
    lum = max(-v.co.y for v in back_fabric[0].data.vertices if abs(v.co.x) < 0.04 and abs(v.co.z - BACK_LUMBAR_Y) < 0.03)
    print(f"[chair] backrest max z = {bz:.4f} (limit {BACK_LIMIT_Z}), lumbar front z = {lum:.4f}, top y = {by:.4f}, "
          f"cushion half width = {bx:.3f}")
    for p in pads:
        xs = [v.co.x for v in p.data.vertices]
        zs = [-v.co.y for v in p.data.vertices]
        print(f"[chair] {p.name} top y = {max(v.co.z for v in p.data.vertices):.4f} x {min(xs):.3f}..{max(xs):.3f} "
              f"z {min(zs):.3f}..{max(zs):.3f}")
    high = max((-v.co.y for o in obs for v in o.data.vertices if v.co.z > 0.60), default=0)
    print(f"[chair] max z above y=0.60 = {high:.4f} (limit 0.25)")
    bad = [o.name for o in obs if _outward(o) <= 0]
    print(f"[chair] inward-facing parts: {bad or 'none'}; parts = {len(obs)}; tris = {_tris(obs)}")
    by_mat = {}
    for o in obs:
        by_mat.setdefault(o.data.materials[0].name, []).append(o)
    print("[chair] tris by material: " + ", ".join(f"{k}={_tris(v)}" for k, v in sorted(by_mat.items())))
    for o in obs:
        if min(v.co.z for v in o.data.vertices) < -1e-4 or max(-v.co.y for v in o.data.vertices) > 0.31:
            print(f"[chair] OUT OF RANGE {o.name}")
    assert abs(lo_y) < 2e-5, lo_y
    assert front <= 0.462 and bz <= BACK_LIMIT_Z and high <= 0.25
