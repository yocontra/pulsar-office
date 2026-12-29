"""Pose solver for the Rocketbox `Bip01` skeleton.

Every bone pose is a world-space DELTA rotation from the rest pose (`D`), so a clip never
depends on the FBX bone-axis conventions:

    world_rot(bone) = D(bone) @ rest_world_rot(bone)
    world_head(bone) = world_head(parent) + D(parent) @ (rest_head(bone) - rest_head(parent))

`Pose.rot()` adds a rotation in the parent's delta frame (model axes), `Pose.set_abs()` pins
a world delta, and `Pose.ik()` solves a two-bone limb onto a world target. `Pose.basis()`
then converts the result to `matrix_basis` values for keyframes.

Model axes (Blender world): LEFT = +X, FWD = -Y, UP = +Z. Clips write points with
`C(x, y, z)`, which takes Three.js coordinates (x left, y up, z forward).
"""
import math

from mathutils import Matrix, Quaternion, Vector

LEFT = Vector((1.0, 0.0, 0.0))
FWD = Vector((0.0, -1.0, 0.0))
UP = Vector((0.0, 0.0, 1.0))
IDENT = Quaternion()


def C(x, y, z):
    """Three.js / glTF point (x left, y up, z forward) -> Blender world vector."""
    return Vector((x, -z, y))


def pitch(deg):
    """Positive leans forward / nods down / points toes down."""
    return Quaternion(LEFT, math.radians(deg))


def yaw(deg):
    """Positive turns to the character's left."""
    return Quaternion(UP, math.radians(deg))


def roll(deg):
    """Positive leans to the character's right."""
    return Quaternion(FWD, math.radians(deg))


def frame_quat(f_from, u_from, f_to, u_to):
    """Rotation that maps the frame (forward, up-hint) `from` onto the frame `to`."""

    def basis(f, u):
        x = f.normalized()
        z = x.cross(u).normalized()
        y = z.cross(x)
        return Matrix((x, y, z)).transposed()

    return (basis(f_to, u_to) @ basis(f_from, u_from).transposed()).to_quaternion()


def twist_angle(q, axis):
    """Signed twist of `q` about the unit `axis` (swing-twist decomposition)."""
    proj = Vector((q.x, q.y, q.z)).dot(axis)
    return 2.0 * math.atan2(proj, q.w) if abs(q.w) + abs(proj) > 1e-9 else 0.0


def wrap_pi(a):
    while a > math.pi:
        a -= 2.0 * math.pi
    while a < -math.pi:
        a += 2.0 * math.pi
    return a


class Rig:
    """Rest-pose facts of one armature, in world space and meters."""

    def __init__(self, arm):
        self.arm = arm
        self.Mw = arm.matrix_world.copy()
        self.Mw_inv = self.Mw.inverted()
        self.R_arm = self.Mw.to_quaternion()
        self.R_arm_inv = self.R_arm.inverted()
        bones = sorted(arm.data.bones, key=lambda b: len(b.parent_recursive))
        self.order = [b.name for b in bones]
        self.parent = {b.name: (b.parent.name if b.parent else None) for b in bones}
        self.rest_local = {b.name: b.matrix_local.copy() for b in bones}
        self.rest_local_inv = {n: m.inverted() for n, m in self.rest_local.items()}
        self.rel = {
            n: (self.rest_local_inv[p] @ self.rest_local[n]) if p else None
            for n, p in self.parent.items()
        }
        self.rest_head = {n: self.Mw @ m.translation for n, m in self.rest_local.items()}
        self.rest_rot = {n: self.R_arm @ m.to_quaternion() for n, m in self.rest_local.items()}
        self.rest_off = {
            n: (self.rest_head[n] - self.rest_head[p]) if p else Vector((0, 0, 0))
            for n, p in self.parent.items()
        }
        self.root = next(n for n, p in self.parent.items() if p is None)
        self._chain_cache = {}
        self.diag = {}

    def length(self, a, b):
        return (self.rest_head[b] - self.rest_head[a]).length

    def chain(self, upper, lower, end):
        """Rest directions and bend normal of a two-bone limb."""
        key = (upper, lower, end)
        if key not in self._chain_cache:
            a, j, e = self.rest_head[upper], self.rest_head[lower], self.rest_head[end]
            dn = (e - a).normalized()
            pp = (j - a) - dn * (j - a).dot(dn)
            if pp.length < 1e-5:
                raise RuntimeError(f"limb {key} is straight in the rest pose; no bend plane")
            pp.normalize()
            self._chain_cache[key] = {
                "l1": (j - a).length,
                "l2": (e - j).length,
                "x1": (j - a).normalized(),
                "x2": (e - j).normalized(),
                "n": dn.cross(pp).normalized(),
            }
        return self._chain_cache[key]

    def note(self, key, value):
        self.diag[key] = max(self.diag.get(key, -1e9), value)


class Pose:
    def __init__(self, rig):
        self.rig = rig
        self.local = {}
        self.abs = {rig.root: Quaternion()}
        self.root_pos = rig.rest_head[rig.root].copy()
        self._d = {}
        self._p = {}

    def _dirty(self):
        self._d.clear()
        self._p.clear()

    def set_root(self, pos, q=IDENT):
        self.root_pos = pos.copy()
        self.abs[self.rig.root] = q.copy()
        self._dirty()

    def rot(self, name, q):
        """Extra rotation of `name`, expressed in model axes and applied in the parent's delta frame."""
        self.local[name] = q.copy()
        self._dirty()

    def set_abs(self, name, q):
        """Pin the world delta of `name`; it no longer inherits its parent's rotation."""
        self.abs[name] = q.copy()
        self._dirty()

    def D(self, name):
        if name in self._d:
            return self._d[name]
        if name in self.abs:
            q = self.abs[name]
        else:
            q = self.D(self.rig.parent[name]) @ self.local.get(name, IDENT)
        self._d[name] = q
        return q

    def pos(self, name):
        if name in self._p:
            return self._p[name]
        par = self.rig.parent[name]
        if par is None:
            p = self.root_pos
        else:
            p = self.pos(par) + self.D(par) @ self.rig.rest_off[name]
        self._p[name] = p
        return p

    def ik(self, upper, lower, end, target, pole, max_ext=0.97, soft_band=0.03, tag=None):
        """Two-bone IK. Returns the reached end position (equals `target` unless out of reach)."""
        r = self.rig
        c = r.chain(upper, lower, end)
        l1, l2 = c["l1"], c["l2"]
        a = self.pos(upper)
        d = target - a
        dist = d.length
        total = l1 + l2
        if tag:
            r.note(f"reach:{tag}", dist / total)
        lim = total * max_ext
        soft = total * (max_ext - soft_band)
        if dist > soft:
            # Soft limit: approach full extension asymptotically so the joint never snaps straight.
            dist = soft + (lim - soft) * (1.0 - math.exp(-(dist - soft) / (lim - soft)))
        dist = max(dist, abs(l1 - l2) + 1e-4)
        dn = d.normalized()
        pp = pole - dn * pole.dot(dn)
        if pp.length < 1e-6:
            pp = dn.orthogonal()
        pp.normalize()
        cos_a = max(-1.0, min(1.0, (l1 * l1 + dist * dist - l2 * l2) / (2.0 * l1 * dist)))
        sin_a = math.sqrt(max(0.0, 1.0 - cos_a * cos_a))
        j = a + dn * (l1 * cos_a) + pp * (l1 * sin_a)
        e = a + dn * dist
        n = dn.cross(pp).normalized()
        self.abs[upper] = frame_quat(c["x1"], c["n"], j - a, n)
        self.abs[lower] = frame_quat(c["x2"], c["n"], e - j, n)
        self._dirty()
        return e

    def spread_twist(self, lower, end, frac=0.5):
        """Move part of the end bone's twist (hand pronation) onto the lower limb bone."""
        axis = (self.pos(end) - self.pos(lower)).normalized()
        rel = self.D(end) @ self.D(lower).inverted()
        ang = wrap_pi(twist_angle(rel, axis))
        self.rig.note(f"twist:{lower}", abs(math.degrees(ang)))
        self.abs[lower] = Quaternion(axis, ang * frac) @ self.D(lower)
        self._dirty()

    def basis(self):
        """Per-bone (rotation_quaternion, location) in matrix_basis space, parents first."""
        r = self.rig
        mats = {}
        out = {}
        for name in r.order:
            rot_arm = r.R_arm_inv @ (self.D(name) @ r.rest_rot[name])
            pm = Matrix.Translation(r.Mw_inv @ self.pos(name)) @ rot_arm.to_matrix().to_4x4()
            mats[name] = pm
            par = r.parent[name]
            b = (r.rest_local_inv[name] @ pm) if par is None else ((mats[par] @ r.rel[name]).inverted() @ pm)
            out[name] = (b.to_quaternion(), b.translation.copy())
        return out


def apply_pose(arm, basis):
    """Write a solved pose onto the armature (for measuring the deformed mesh)."""
    for pb in arm.pose.bones:
        q, loc = basis[pb.name]
        pb.rotation_mode = "QUATERNION"
        pb.rotation_quaternion = q
        pb.location = loc if pb.parent is None else (0.0, 0.0, 0.0)
