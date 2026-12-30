"""The six looping clips baked into every refiner GLB.

Each clip is a function of the loop phase `t` in [0, 1) that returns a solved `Pose`.
All contact targets (floor, seat, keyboard, desk, folder) are world positions, and the
limbs reach them by IK per character, so the four body sizes share one description.
Every periodic term uses a whole number of cycles per loop, so frame N equals frame 0.
"""
import math

from mathutils import Matrix, Quaternion, Vector

from . import specs
from .rig import C, FWD, IDENT, LEFT, UP, Pose, frame_quat, pitch, roll, yaw

TAU = math.tau
SIDES = (("L", 1.0), ("R", -1.0))


def B(side, part):
    return f"Bip01 {side} {part}"


def clamp01(x):
    return max(0.0, min(1.0, x))


def sstep(a, b, x):
    t = clamp01((x - a) / (b - a))
    return t * t * (3.0 - 2.0 * t)


def wave(t, cycles=1.0, phase=0.0):
    return math.sin(TAU * (cycles * t + phase))


def bump(t, center, width):
    """Smooth 0..1..0 pulse around `center`, periodic in t."""
    d = abs(((t - center + 0.5) % 1.0) - 0.5) / width
    return 0.5 * (1.0 + math.cos(math.pi * d)) if d < 1.0 else 0.0


def catmull(pts, x):
    """C1 curve through (x, y) keys; clamped ends."""
    if x <= pts[0][0]:
        return pts[0][1]
    if x >= pts[-1][0]:
        return pts[-1][1]
    i = max(k for k in range(len(pts) - 1) if pts[k][0] <= x)
    p0 = pts[max(i - 1, 0)]
    p1, p2 = pts[i], pts[i + 1]
    p3 = pts[min(i + 2, len(pts) - 1)]
    m1 = (p2[1] - p0[1]) / (p2[0] - p0[0])
    m2 = (p3[1] - p1[1]) / (p3[0] - p1[0])
    h = p2[0] - p1[0]
    s = (x - p1[0]) / h
    s2, s3 = s * s, s * s * s
    return (
        (2 * s3 - 3 * s2 + 1) * p1[1]
        + (s3 - 2 * s2 + s) * h * m1
        + (-2 * s3 + 3 * s2) * p2[1]
        + (s3 - s2) * h * m2
    )


def hermite(p0, p1, m0, m1, s):
    s2, s3 = s * s, s * s * s
    return (2 * s3 - 3 * s2 + 1) * p0 + (s3 - 2 * s2 + s) * m0 + (-2 * s3 + 3 * s2) * p1 + (s3 - s2) * m1


def softmin(values, k=0.010):
    m = min(values)
    return m - k * math.log(sum(math.exp(-(v - m) / k) for v in values))


# Folder frames in model space: W = width axis, N = thin axis (out of the cover).
# The engine reads the same frames from characterClips.generated.ts.
def _folder_frame(yaw_deg, tilt_deg):
    """Cover faces forward, turned `yaw_deg` to the left and leaned back by `tilt_deg`."""
    q = yaw(yaw_deg) @ pitch(-tilt_deg)
    return q @ LEFT, q @ FWD


FOLDER = {
    # mode "hands": folder centre = wrist midpoint - frame @ hand_offset
    "WalkCarryFolder": {"mode": "hands", "frame": _folder_frame(0.0, 14.0), "hand_local": (0.128, 0.036, 0.062)},
    # mode "right": folder centre = right wrist - frame @ hand_offset
    "SprintCarryFolder": {"mode": "right", "frame": _folder_frame(-24.0, 10.0), "hand_local": (-0.085, 0.036, 0.078)},
}


def folder_axes(name):
    """(W, N, Z) model-space axes of the folder box: X = width, Y = thickness, Z = W x N (points down)."""
    w, n = FOLDER[name]["frame"]
    return w, n, w.cross(n)


class CharCtx:
    """Measured facts of one character (meters, Blender world)."""

    def __init__(self, rig, mesh_points):
        self.rig = rig
        rh = rig.rest_head
        self.pelvis_h = rh["Bip01 Pelvis"].z
        self.ankle_h = rh[B("L", "Foot")].z
        self.thigh = rig.length(B("L", "Thigh"), B("L", "Calf"))
        self.calf = rig.length(B("L", "Calf"), B("L", "Foot"))
        self.hand_f, self.hand_pn, self.finger_axis = {}, {}, {}
        self.ankle0, self.toe0, self.tip0, self.heel0 = {}, {}, {}, {}
        self.tip_reach, self.tip_rest_h = {}, {}  # shoe tip: distance ahead of / height against the toe joint
        floor = min(p.z for p in mesh_points["foot_L"] + mesh_points["foot_R"])
        self.floor = floor
        for s, sign in SIDES:
            hand = rh[B(s, "Hand")]
            f = (rh[B(s, "Finger2")] - hand).normalized()
            across = (rh[B(s, "Finger1")] - rh[B(s, "Finger4")]).normalized()
            pn = f.cross(across) if s == "L" else across.cross(f)
            self.hand_f[s] = f
            self.hand_pn[s] = pn.normalized()
            self.finger_axis[s] = {}
            for k in range(5):
                base, mid = rh[B(s, f"Finger{k}")], rh[B(s, f"Finger{k}1")]
                self.finger_axis[s][k] = (mid - base).normalized().cross(self.hand_pn[s]).normalized()
            ankle = rh[B(s, "Foot")]
            toe = rh[B(s, "Toe0")]
            heel_back = max(p.y for p in mesh_points[f"foot_{s}"])  # +Y is backward
            # The sole touches the floor up to `touch`; the shoe tip beyond it curls up slightly.
            foot_pts = mesh_points[f"foot_{s}"]
            touch = min(p.y for p in foot_pts if p.z < floor + 0.004)
            far = min(p.y for p in foot_pts)
            toe_front = 0.5 * (touch + far)  # last contact of a step, between the two
            self.tip_reach[s] = toe.y - far
            self.tip_rest_h[s] = min(p.z for p in foot_pts if p.y < far + 0.008) - toe.z
            self.ankle0[s] = ankle.copy()
            self.toe0[s] = toe.copy()  # toe joint: pivot while the heel rises with flat toes
            self.tip0[s] = Vector((toe.x, toe_front, floor))  # pivot of the final push-off
            self.heel0[s] = Vector((ankle.x, heel_back - 0.018, floor))
        self.chest_front = mesh_points["chest_front"]  # forward distance from the Spine2 head
        self.belly_front = mesh_points["belly_front"]  # forward distance from the pelvis
        self.seat_pelvis_h = specs.SEAT_TOP_Y + 0.10  # refined by build_characters.fit_seat()

    def leg_len(self, flex_deg):
        """Hip-to-ankle distance at a knee flexion angle."""
        a, b = self.thigh, self.calf
        return math.sqrt(a * a + b * b + 2 * a * b * math.cos(math.radians(flex_deg)))


class Clips:
    def __init__(self, ctx):
        self.ctx = ctx
        self.rig = ctx.rig
        self._height_cache = {}
        t_walk = specs.WALK_FRAMES / specs.FPS
        t_sprint = specs.SPRINT_FRAMES / specs.FPS
        solvers = {
            "SeatedTyping": self.seated_typing,
            "SeatedIdle": self.seated_idle,
            "SeatedAlertWave": self.seated_alert_wave,
            "SeatedTalking": self.seated_talking,
            "WalkCarryFolder": self.walk_carry_folder,
            "SprintCarryFolder": self.sprint_carry_folder,
            "StandAtBossDesk": self.stand_at_boss_desk,
            "StandTalking": self.stand_talking,
            "StandCoffeeHold": self.stand_coffee_hold,
        }
        self.table = {name: (solvers[name], frames) for name, frames in specs.CLIP_FRAMES.items()}
        self.walk_stride = specs.WALK_SPEED * t_walk
        self.sprint_stride = specs.SPRINT_SPEED * t_sprint

    # ------------------------------------------------------------------ shared parts
    def _torso(self, p, spine1=IDENT, spine2=IDENT, neck=IDENT, head=IDENT):
        # `Bip01 Spine` carries the thighs in this rig, so it stays locked to the pelvis.
        p.rot("Bip01 Spine1", spine1)
        p.rot("Bip01 Spine2", spine2)
        p.rot("Bip01 Neck", neck)
        p.rot("Bip01 Head", head)

    def _hand(self, p, s, fingers, palm, twist=0.5):
        c = self.ctx
        p.set_abs(B(s, "Hand"), frame_quat(c.hand_f[s], c.hand_pn[s], fingers, palm))
        p.spread_twist(B(s, "Forearm"), B(s, "Hand"), twist)

    def _fingers(self, p, s, curls, thumb=0.0):
        """curls: per finger 1..4, degrees at the knuckle; the two outer joints follow."""
        ax = self.ctx.finger_axis[s]
        for k, deg in enumerate(curls, start=1):
            p.rot(B(s, f"Finger{k}"), Quaternion(ax[k], math.radians(deg)))
            p.rot(B(s, f"Finger{k}1"), Quaternion(ax[k], math.radians(deg * 1.05)))
            p.rot(B(s, f"Finger{k}2"), Quaternion(ax[k], math.radians(deg * 0.7)))
        if thumb:
            p.rot(B(s, "Finger01"), Quaternion(ax[0], math.radians(thumb)))
            p.rot(B(s, "Finger02"), Quaternion(ax[0], math.radians(thumb * 0.8)))

    def _arm(self, p, s, wrist, pole, tag):
        return p.ik(B(s, "UpperArm"), B(s, "Forearm"), B(s, "Hand"), wrist, pole, max_ext=0.985, tag=tag)

    def _leg(self, p, s, ankle, pole, tag):
        return p.ik(B(s, "Thigh"), B(s, "Calf"), B(s, "Foot"), ankle, pole, max_ext=0.9990, soft_band=0.0015, tag=tag)

    def _seated_legs(self, p, pz, fwd=(0.0, 0.0), out=(0.0, 0.0), toe_out=(0.0, 0.0)):
        c = self.ctx
        for (s, sign), f, o, to in zip(SIDES, fwd, out, toe_out):
            ankle = C(sign * (0.105 + o), 0.0, pz + c.thigh + 0.03 + f)
            ankle.z = c.ankle0[s].z  # shoe sole stays on the carpet exactly as in the rest pose
            self._leg(p, s, ankle, C(sign * 0.03, 1.0, 0.45), "seated-leg")
            p.set_abs(B(s, "Foot"), yaw(sign * to))

    # ------------------------------------------------------------------ seated clips
    def seated_typing(self, t):
        c, p = self.ctx, Pose(self.rig)
        breath = wave(t, 1)
        read_pause = bump(t, 0.54, 0.085)  # brief screen-read pause between bursts
        enter_reach = bump(t, 0.43, 0.045)  # right pinky/hand crisp reach to Enter key
        space_tap = bump(t, 0.24, 0.032) + bump(t, 0.76, 0.032)
        active = 1.0 - 0.88 * read_pause
        pz = 0.025 - 0.005 * read_pause
        scan = wave(t, 1, 0.08) + 0.45 * bump(t, 0.56, 0.09)
        p.set_root(C(0.003 * wave(t, 1, 0.2), c.seat_pelvis_h + 0.0018 * breath, pz), pitch(5.5 - 1.6 * read_pause))
        self._torso(
            p,
            spine1=pitch(4.2 - 1.4 * read_pause + 0.8 * breath) @ yaw(1.1 * scan),
            spine2=pitch(3.2 - 0.9 * read_pause + 1.0 * breath) @ roll(0.7 * wave(t, 1, 0.35)),
            neck=pitch(2.2 - 1.2 * read_pause) @ yaw(2.6 * scan),
            head=pitch(5.2 - 2.6 * read_pause + 1.2 * wave(t, 2, 0.3))
            @ yaw(4.8 * wave(t, 1, 0.02) + 3.2 * bump(t, 0.55, 0.08))
            @ roll(1.4 * wave(t, 1, 0.4) - 1.2 * read_pause),
        )
        for s, sign in SIDES:
            shrug = 1.5 + 0.9 * breath + (1.6 * enter_reach if s == "R" else 0.0) - 0.8 * read_pause
            p.rot(B(s, "Clavicle"), roll(-sign * shrug) @ yaw(sign * (5.2 - 1.5 * read_pause)))
        self._seated_legs(p, pz, fwd=(0.035, -0.018), out=(0.014, 0.004), toe_out=(6.5, 2.5))

        key_y = specs.DESK_TOP_Y + specs.KEY_HOME_ROW_TOP_Y
        key_z = specs.SEAT_TO_TERMINAL - specs.KEY_HOME_ROW_Z
        # Asymmetric keyboard zone travel (whole cycles per 5s loop): real lateral sweeps + depth shifts
        travel = {
            "L": (0.026 * wave(t, 2, 0.10) + 0.010 * wave(t, 5, 0.25), 0.015 * wave(t, 3, 0.35)),
            "R": (0.028 * wave(t, 3, 0.55) + 0.012 * wave(t, 4, 0.12), 0.016 * wave(t, 2, 0.80)),
        }
        taps = {"L": (13, 0.0), "R": (16, 0.33)}
        for s, sign in SIDES:
            tx, tz = travel[s]
            cyc, ph = taps[s]
            tap = (max(0.0, wave(t, cyc, ph)) ** 2) * active
            reach_x = -0.044 * enter_reach if s == "R" else 0.0
            reach_z = -0.016 * enter_reach if s == "R" else 0.0
            wrist = C(
                sign * 0.118 + tx * active + reach_x,
                key_y + 0.050 + 0.007 * tap + 0.003 * wave(t, cyc, ph + 0.2) * active - 0.010 * read_pause,
                key_z - 0.135 + tz * active + reach_z - 0.014 * read_pause,
            )
            self._arm(p, s, wrist, C(sign * 0.78, -1.0, -0.52), "typing-arm")
            pron = -0.14 * sign + 0.09 * wave(t, 3 if s == "L" else 2, 0.18) * active
            self._hand(p, s, C(pron, -0.28 - 0.07 * tap + 0.05 * read_pause, 1.0), C(0.04 * sign, -1.0, -0.22))
            curls = []
            for k in range(1, 5):
                w_val = wave(t, cyc, ph + 0.23 * k + (0.14 if s == "R" else 0.0))
                strike = (max(0.0, w_val) ** 3) * active
                lift = (max(0.0, -w_val) ** 2) * active
                extra = 12.0 * enter_reach if (s == "R" and k == 4) else 0.0
                curls.append(22.0 + 3.0 * k + 18.0 * strike - 6.0 * lift - 4.0 * read_pause + extra)
            thumb = 10.0 + (12.0 * space_tap if s == "R" else 5.0 * space_tap)
            self._fingers(p, s, curls, thumb=thumb)
        return p

    def seated_talking(self, t):
        """Expressive seated conversational clip: engaged lean, open-palm beat gestures, natural nods."""
        c, p = self.ctx, Pose(self.rig)
        breath = wave(t, 1)
        beat_r = 0.5 + 0.5 * wave(t, 2, 0.05)
        beat_l = 0.5 + 0.5 * wave(t, 2, 0.55)
        emph = bump(t, 0.34, 0.14) + 0.8 * bump(t, 0.78, 0.13)
        pz = 0.028
        p.set_root(C(0.005 * wave(t, 1, 0.15), c.seat_pelvis_h + 0.002 * breath, pz), pitch(6.0 + 1.4 * emph))
        self._torso(
            p,
            spine1=pitch(3.2 + 1.4 * emph + 0.8 * breath) @ yaw(2.6 * wave(t, 1, 0.2)) @ roll(1.2 * wave(t, 1, 0.6)),
            spine2=pitch(1.8 + 0.9 * breath) @ yaw(2.0 * wave(t, 2, 0.1)),
            neck=pitch(-1.8) @ yaw(-1.6 * wave(t, 1, 0.15)),
            head=pitch(-2.8 + 3.8 * wave(t, 3, 0.12) * (0.45 + 0.55 * emph))
            @ yaw(4.5 * wave(t, 1, 0.32))
            @ roll(2.8 * wave(t, 2, 0.42)),
        )
        for s, sign in SIDES:
            b = beat_r if s == "R" else beat_l
            p.rot(B(s, "Clavicle"), roll(-sign * (2.0 + 1.8 * b)) @ yaw(sign * 4.5))
        self._seated_legs(p, pz, fwd=(0.04, -0.02), out=(0.015, 0.018), toe_out=(7.0, 4.0))

        desk_edge = specs.SEAT_TO_TERMINAL - (specs.DESK_HALF - specs.TERMINAL_FROM_CENTER)
        wr = C(
            -0.19 - 0.035 * beat_r - 0.025 * emph,
            specs.DESK_TOP_Y + 0.145 + 0.068 * beat_r + 0.042 * emph,
            desk_edge + 0.04 + 0.065 * beat_r,
        )
        self._arm(p, "R", wr, C(-0.85, -0.85, -0.45), "talk-arm-R")
        self._hand(
            p,
            "R",
            C(0.18 + 0.18 * beat_r, 0.24 + 0.26 * emph, 0.88),
            C(0.62, 0.55 + 0.2 * beat_r, 0.25),
            twist=0.58,
        )
        self._fingers(p, "R", (6.0 + 8.0 * (1.0 - beat_r), 4.0 + 6.0 * (1.0 - beat_r), 8.0 + 7.0 * (1.0 - beat_r), 12.0 + 8.0 * (1.0 - beat_r)), thumb=-4.0)

        wl = C(
            0.20 + 0.028 * beat_l,
            specs.DESK_TOP_Y + 0.095 + 0.052 * beat_l + 0.022 * emph,
            desk_edge + 0.05 + 0.045 * beat_l,
        )
        self._arm(p, "L", wl, C(0.86, -0.88, -0.46), "talk-arm-L")
        self._hand(
            p,
            "L",
            C(-0.34 - 0.14 * beat_l, 0.14 + 0.20 * beat_l, 0.85),
            C(-0.48, 0.45, 0.28),
            twist=0.52,
        )
        self._fingers(p, "L", (10.0 + 7.0 * (1.0 - beat_l), 8.0 + 6.0 * (1.0 - beat_l), 12.0 + 6.0 * (1.0 - beat_l), 16.0 + 6.0 * (1.0 - beat_l)), thumb=-2.0)
        return p

    def seated_idle(self, t):
        c, p = self.ctx, Pose(self.rig)
        breath = wave(t, 2)
        settle = bump(t, 0.42, 0.11)  # one slow shoulder / head settle per loop
        glance = bump(t, 0.78, 0.14)
        pz = 0.01
        p.set_root(C(0.004 * settle, c.seat_pelvis_h + 0.002 * breath, pz), pitch(-3.0) @ roll(-0.8 * settle))
        self._torso(
            p,
            spine1=pitch(2.5 + 0.9 * breath) @ roll(1.2 * settle),
            spine2=pitch(3.5 + 1.2 * breath) @ yaw(-1.5 * settle),
            neck=pitch(1.0) @ yaw(-4.0 * glance + 2.0 * settle),
            head=pitch(1.5 + 2.0 * settle) @ yaw(-9.0 * glance) @ roll(-2.5 * settle),
        )
        for s, sign in SIDES:
            lift = 1.2 * breath + (3.5 * bump(t, 0.40, 0.08) if s == "R" else 2.0 * bump(t, 0.44, 0.08))
            p.rot(B(s, "Clavicle"), roll(-sign * lift))
        self._seated_legs(p, pz, fwd=(0.075, -0.03), out=(0.02, 0.035), toe_out=(9.0, 4.0))

        desk_edge = specs.SEAT_TO_TERMINAL - (specs.DESK_HALF - specs.TERMINAL_FROM_CENTER)
        # Left forearm rests on the desk in front of the keyboard.
        wl = C(0.185 + 0.002 * settle, specs.DESK_TOP_Y + 0.030 + 0.0015 * breath, desk_edge + 0.045)
        self._arm(p, "L", wl, C(0.8, -1.0, -0.5), "idle-arm-L")
        self._hand(p, "L", C(-0.92, -0.06, 0.36), C(0.0, -1.0, -0.05))
        self._fingers(p, "L", (14.0, 17.0, 20.0, 24.0), thumb=6.0)
        # Right hand rests on the right thigh.
        hip = p.pos(B("R", "Thigh"))
        knee = p.pos(B("R", "Calf"))
        thigh_top = hip.lerp(knee, 0.40) + UP * 0.105
        wr = thigh_top + C(0.012, 0.0015 * breath, 0.0)
        self._arm(p, "R", wr, C(-0.9, -0.6, -0.7), "idle-arm-R")
        self._hand(p, "R", C(0.34, -0.20, 1.0), C(0.05, -1.0, -0.12))
        self._fingers(p, "R", (20.0, 24.0, 27.0, 30.0), thumb=8.0)
        return p

    def seated_alert_wave(self, t):
        c, p = self.ctx, Pose(self.rig)
        w = wave(t, 3)  # three waves per two-second loop
        w_lag = wave(t, 3, -0.11)  # the hand follows the forearm
        bounce = wave(t, 3, 0.2)
        pz = 0.035
        p.set_root(C(-0.004 * w, c.seat_pelvis_h + 0.002 * bounce, pz), pitch(8.0) @ roll(1.0 * w))
        self._torso(
            p,
            spine1=pitch(4.0) @ roll(-2.0 - 1.4 * w) @ yaw(-1.5),
            spine2=pitch(1.0) @ roll(-2.5 - 1.0 * w) @ yaw(-2.0),
            neck=pitch(-5.0) @ roll(1.5),
            head=pitch(-9.0 + 1.0 * bounce) @ roll(2.0 + 1.2 * w_lag),
        )
        p.rot(B("R", "Clavicle"), roll(16.0 + 2.0 * w))  # shoulder lifts with the raised arm
        p.rot(B("L", "Clavicle"), roll(-1.5) @ yaw(4.0))
        self._seated_legs(p, pz, fwd=(-0.02, 0.02), out=(0.01, 0.02), toe_out=(4.0, 6.0))

        sh = p.pos(B("R", "UpperArm"))
        elbow_swing = math.radians(24.0 * w)
        fore = self.rig.length(B("R", "Forearm"), B("R", "Hand"))
        upper = self.rig.length(B("R", "UpperArm"), B("R", "Forearm"))
        elbow = sh + C(-0.74, 0.16, 0.26).normalized() * upper
        fore_dir = C(-math.sin(elbow_swing) - 0.10, math.cos(elbow_swing), 0.16).normalized()
        wrist = elbow + fore_dir * fore
        self._arm(p, "R", wrist, elbow - sh, "wave-arm")
        hand_dir = C(-math.sin(elbow_swing + math.radians(16.0 * w_lag)) - 0.10, math.cos(elbow_swing), 0.10)
        self._hand(p, "R", hand_dir, C(0.0, 0.12, 1.0), twist=0.55)
        self._fingers(p, "R", (-11.0 + 3.0 * w_lag, -13.0, -11.0, -7.0 - 3.0 * w_lag), thumb=-10.0)

        desk_edge = specs.SEAT_TO_TERMINAL - (specs.DESK_HALF - specs.TERMINAL_FROM_CENTER)
        wl = C(0.20, specs.DESK_TOP_Y + 0.032 - 0.002 * bounce, desk_edge + 0.05)
        self._arm(p, "L", wl, C(0.9, -0.8, -0.5), "brace-arm")
        self._hand(p, "L", C(-0.80, -0.08, 0.60), C(0.0, -1.0, -0.05))
        self._fingers(p, "L", (10.0, 12.0, 14.0, 18.0), thumb=5.0)
        return p

    # ------------------------------------------------------------------ locomotion
    def _foot_ankle(self, s, flat_fwd, flat_left, pitch_deg, toe_deg, lift, heel_w):
        """Ankle position for a foot whose flat (planted) pose has its ankle at flat_fwd.

        The foot rolls over ground-fixed pivots so a planted pivot never slips: the heel while
        the toes are up (`heel_w` = 1); otherwise the toe joint while the heel rises with the
        toes flat, then the toe tip once the toe segment itself pitches by `toe_deg`.
        """
        c = self.ctx
        a0 = c.ankle0[s]

        def lever(v):
            return Vector((0.0, v.y, v.z))

        ball = lever(a0 - c.toe0[s])
        tip = lever(c.toe0[s] - c.tip0[s])
        heel = lever(a0 - c.heel0[s])
        toe_chain = (pitch(toe_deg) @ tip - tip) + (pitch(pitch_deg) @ ball - ball)
        heel_chain = pitch(pitch_deg) @ heel - heel
        return Vector((flat_left, -flat_fwd, a0.z)) + toe_chain.lerp(heel_chain, heel_w) + UP * lift

    def _gait_feet(self, t, cfg):
        """Ankle target, foot pitch and toe pitch of both feet. Left heel strike is at t = 0."""
        c = self.ctx
        stride, stance = cfg["stride"], cfg["stance"]
        x_hs = cfg["x_hs"]
        feet = {}
        for s, sign in SIDES:
            u = t if s == "L" else (t + 0.5) % 1.0
            toe_keys = cfg.get("stance_toe", [(0.0, 0.0), (1.0, 0.0)])
            if u < stance:
                x = x_hs - stride * u
                pitch_deg = catmull(cfg["stance_pitch"], u / stance)
                lift = 0.0
                heel_w = 1.0 if pitch_deg < 0.0 else 0.0
                toe_roll = 0.0 if pitch_deg < 0.0 else catmull(toe_keys, u / stance)
                # Toes follow the foot at heel strike, then lie flat, then bend for the push-off
                toe_pitch = pitch_deg if pitch_deg < 0.0 else toe_roll
                sw = -1.0
            else:
                sw = (u - stance) / (1.0 - stance)
                m = -stride * (1.0 - stance)
                x = hermite(x_hs - stride * stance, x_hs, m, m, sw)
                pitch_deg = catmull(cfg["swing_pitch"], sw)
                lift = catmull(cfg["swing_lift"], sw)
                heel_w = sstep(14.0, -8.0, pitch_deg)
                toe_off = catmull(toe_keys, 1.0)
                toe_roll = toe_off * (1.0 - sstep(0.0, 0.30, sw))
                toe_pitch = toe_off + (pitch_deg - toe_off) * sstep(0.0, 0.38, sw)
            ankle = self._foot_ankle(s, x, sign * cfg["step_width"], pitch_deg, toe_roll, lift, heel_w)
            if sw >= 0.0 and toe_pitch > 0.0:
                # Toe tip must clear the carpet: limit how far the toes may point down
                joint = ankle + pitch(pitch_deg) @ (c.toe0[s] - c.ankle0[s])
                want = c.floor + 0.002 + 0.018 * sstep(0.0, 0.25, sw)  # shoe tip height over the carpet
                clear = (joint.z + c.tip_rest_h[s] - want) / max(1e-4, c.tip_reach[s])
                toe_pitch = min(toe_pitch, math.degrees(math.asin(max(-1.0, min(1.0, clear)))))
            feet[s] = (ankle, pitch_deg, toe_pitch, u, sw)
        return feet

    def _gait_root(self, t, cfg):
        ph = TAU * t
        d_pelvis = (
            yaw(-cfg["pelvis_yaw"] * math.cos(ph))
            @ roll(cfg["pelvis_roll"] * math.sin(ph - 0.25))
            @ pitch(cfg["pelvis_pitch"])
        )
        return cfg["sway"] * math.sin(ph - 0.15), d_pelvis

    def _gait_height_limit(self, t, cfg):
        """Highest pelvis at phase t that keeps every knee at or above its least flexion."""
        c, p = self.ctx, Pose(self.rig)
        feet = self._gait_feet(t, cfg)
        lateral, d_pelvis = self._gait_root(t, cfg)
        p.set_root(C(lateral, 0.0, cfg["pelvis_fwd"]), d_pelvis)
        bounds = [cfg["h_free"](t)]
        for s, _ in SIDES:
            ankle, _, _, u, _ = feet[s]
            hip = p.pos(B(s, "Thigh"))
            horiz = math.hypot(ankle.x - hip.x, ankle.y - hip.y)
            limit = c.leg_len(catmull(cfg["flex"], u))
            bounds.append(ankle.z - hip.z + math.sqrt(max(1e-6, limit * limit - horiz * horiz)))
        return softmin(bounds, cfg["softmin_k"])

    def _gait_height(self, t, cfg):
        """Pelvis height: a smooth curve that never rises above the per-phase limit.

        The limit can drop sharply for one frame (a trailing leg at full reach just before
        toe-off). A minimum filter followed by box blurs of the same total width stays below
        the limit everywhere and turns such a notch into the soft dip of double support, for
        every leg length and shoe shape.
        """
        cache = self._height_cache.get(cfg["tag"])
        if cache is None:
            n = 168
            raw = [self._gait_height_limit(i / n, cfg) for i in range(n)]
            k = max(2, round(cfg.get("settle", 0.07) * n))
            low = [min(raw[(i + j) % n] for j in range(-k, k + 1)) for i in range(n)]
            for half in (k // 2, k - k // 2):
                low = [sum(low[(i + j) % n] for j in range(-half, half + 1)) / (2 * half + 1) for i in range(n)]
            cache = self._height_cache[cfg["tag"]] = low
        n = len(cache)
        x = (t % 1.0) * n
        i = int(x) % n
        return cache[i] + (cache[(i + 1) % n] - cache[i]) * (x - int(x))

    def _gait(self, t, cfg):
        """Solve pelvis and both legs for an in-place gait. Left heel strike is at t = 0."""
        p = Pose(self.rig)
        feet = self._gait_feet(t, cfg)
        ph = TAU * t
        lateral, d_pelvis = self._gait_root(t, cfg)
        p.set_root(C(lateral, self._gait_height(t, cfg), cfg["pelvis_fwd"]), d_pelvis)
        for s, sign in SIDES:
            ankle, pitch_deg, toe_pitch, u, sw = feet[s]
            self._leg(p, s, ankle, C(sign * 0.06, 0.0, 1.0) + UP * 0.12, cfg["tag"])
            p.set_abs(B(s, "Foot"), pitch(pitch_deg))
            p.set_abs(B(s, "Toe0"), pitch(toe_pitch))
        return p, ph

    def walk_carry_folder(self, t):
        cfg = {
            "tag": "walk-leg",
            "stride": self.walk_stride,
            "stance": 0.62,
            "x_hs": 0.262 * self.walk_stride / 1.3067,
            "step_width": 0.078,
            "stance_pitch": [(0.0, -11.5), (0.15, 0.0), (0.46, 0.0), (0.68, 16.0), (0.84, 36.0), (0.94, 52.0), (1.0, 58.0)],
            "stance_toe": [(0.0, 0.0), (0.74, 0.0), (0.88, 10.0), (1.0, 29.0)],
            "swing_pitch": [(0.0, 58.0), (0.10, 61.0), (0.22, 54.0), (0.52, 14.0), (0.80, -9.5), (1.0, -11.5)],
            # The foot is almost down one frame before the heel strike, so the knee has
            # finished extending when the load arrives (no reversal snap at contact).
            "swing_lift": [(0.0, 0.0), (0.10, 0.024), (0.28, 0.044), (0.55, 0.032), (0.78, 0.018), (0.90, 0.010), (1.0, 0.0)],
            # Least knee flexion per phase. Pre-swing flexion comes from the heel rise itself.
            "flex": [(0.0, 10.5), (0.10, 17.5), (0.30, 10.5), (0.46, 11.5), (0.56, 12.5), (0.62, 13.5),
                     (0.72, 3.5), (0.88, 5.5), (0.95, 8.5), (1.0, 10.5)],
            "settle": 0.072,
            "h_free": lambda _t: self.ctx.pelvis_h + 0.004,
            "softmin_k": 0.008,
            "pelvis_yaw": 5.5,
            "pelvis_roll": 2.6,
            "pelvis_pitch": 2.5,
            "pelvis_fwd": 0.0,
            "sway": 0.017,
        }
        p, ph = self._gait(t, cfg)
        # Counter-rotation keeps the chest and the folder steady; the head lags slightly.
        self._torso(
            p,
            spine1=yaw(3.6 * math.cos(ph - 0.1)) @ roll(-1.7 * math.sin(ph - 0.25)) @ pitch(1.5),
            spine2=yaw(3.2 * math.cos(ph - 0.2)) @ roll(-0.9 * math.sin(ph - 0.25)) @ pitch(1.0 + 0.5 * math.cos(2 * ph)),
            neck=yaw(-0.9 * math.cos(ph - 0.5)) @ pitch(-1.0),
            head=yaw(-0.6 * math.cos(ph - 0.7)) @ pitch(-2.0 + 0.6 * math.cos(2 * ph - 0.6)) @ roll(0.5 * math.sin(ph - 0.6)),
        )
        self._carry_two_hands(p, "WalkCarryFolder", bob=0.004 * math.cos(2 * ph - 0.9))
        return p

    def sprint_carry_folder(self, t):
        c = self.ctx
        stance = 0.28
        mid = stance * 0.45  # left mid-stance; the right one is half a cycle later

        def h_free(tt):
            # Lowest at mid-stance, highest at mid-flight (ballistic arc between contacts).
            return c.pelvis_h - 0.062 + 0.020 * (-math.cos(2 * TAU * (tt - mid)))

        cfg = {
            "tag": "sprint-leg",
            "stride": self.sprint_stride,
            "stance": stance,
            "x_hs": 0.215,
            "step_width": 0.052,
            "stance_pitch": [(0.0, -3.0), (0.14, 0.0), (0.36, 0.0), (0.66, 20.0), (1.0, 56.0)],
            "stance_toe": [(0.0, 0.0), (0.62, 0.0), (0.82, 8.0), (1.0, 26.0)],
            "swing_pitch": [(0.0, 56.0), (0.16, 74.0), (0.42, 46.0), (0.66, 12.0), (0.86, -2.0), (1.0, -3.0)],
            "swing_lift": [(0.0, 0.0), (0.16, 0.17), (0.40, 0.29), (0.62, 0.20), (0.84, 0.06), (1.0, 0.0)],
            # Least knee flexion per phase; the push-off leg extends freely into toe-off.
            "flex": [(0.0, 24.0), (0.12, 40.0), (0.20, 30.0), (0.28, 10.0), (0.38, 2.0), (0.88, 2.0), (1.0, 24.0)],
            "h_free": h_free,
            "softmin_k": 0.010,
            "pelvis_yaw": 9.0,
            "pelvis_roll": 3.2,
            "pelvis_pitch": 11.0,
            "pelvis_fwd": 0.03,
            "sway": 0.010,
        }
        p, ph = self._gait(t, cfg)
        drive = math.cos(2 * ph - 0.8)
        self._torso(
            p,
            spine1=yaw(7.0 * math.cos(ph - 0.15)) @ roll(-2.2 * math.sin(ph - 0.25)) @ pitch(6.0 + 1.0 * drive),
            spine2=yaw(8.0 * math.cos(ph - 0.3)) @ roll(-1.2 * math.sin(ph - 0.25)) @ pitch(4.0 + 0.8 * drive),
            neck=yaw(-4.5 * math.cos(ph - 0.5)) @ pitch(-9.0),
            head=yaw(-3.5 * math.cos(ph - 0.7)) @ pitch(-9.0 + 1.2 * math.cos(2 * ph - 1.2)),
        )
        # Right arm clamps the folder to the ribs; the shoulder still works with the stride.
        p.rot(B("R", "Clavicle"), roll(3.0 + 2.0 * math.cos(ph - 0.4)) @ yaw(-6.0))
        chest = p.pos("Bip01 Spine2")
        dc = p.D("Bip01 Spine2")
        w_ax, n_ax, z_ax = (dc @ a for a in folder_axes("SprintCarryFolder"))
        centre = chest + dc @ C(-0.095, -0.150, c.chest_front + 0.020) + UP * (0.004 * drive)
        hx, hn, hz = FOLDER["SprintCarryFolder"]["hand_local"]
        wrist_r = centre + w_ax * hx + n_ax * hn + z_ax * hz
        self._arm(p, "R", wrist_r, dc @ C(-0.9, -0.7, -0.55), "sprint-arm-R")
        self._hand(p, "R", dc @ C(0.80, 0.50, 0.10), -n_ax, twist=0.5)
        self._fingers(p, "R", (26.0, 30.0, 32.0, 34.0), thumb=-6.0)
        # Left arm pumps opposite the left leg: back at left heel strike, forward half a cycle later.
        swing = -math.cos(ph + 0.25)
        alpha = math.radians(8.0 + 52.0 * swing)
        beta = math.radians(92.0 + 14.0 * swing + 8.0 * math.cos(2 * ph))
        p.rot(B("L", "Clavicle"), roll(-3.0 - 3.0 * max(0.0, swing)) @ yaw(7.0 * swing))
        sh = p.pos(B("L", "UpperArm"))
        up_len = self.rig.length(B("L", "UpperArm"), B("L", "Forearm"))
        fo_len = self.rig.length(B("L", "Forearm"), B("L", "Hand"))
        d1 = dc @ C(0.16 - 0.05 * swing, -math.cos(alpha), math.sin(alpha)).normalized()
        d2 = dc @ C(-0.20 - 0.10 * swing, -math.cos(alpha + beta), math.sin(alpha + beta)).normalized()
        elbow = sh + d1 * up_len
        self._arm(p, "L", elbow + d2 * fo_len, d1, "sprint-arm-L")
        self._hand(p, "L", d2 + dc @ C(-0.05, 0.0, 0.0), dc @ C(-1.0, 0.0, -0.15), twist=0.45)
        self._fingers(p, "L", (48.0, 54.0, 56.0, 58.0), thumb=18.0)
        return p

    def _carry_two_hands(self, p, name, bob=0.0):
        c = self.ctx
        chest = p.pos("Bip01 Spine2")
        dc = p.D("Bip01 Spine2")
        w_ax, n_ax, z_ax = (dc @ a for a in folder_axes(name))
        centre = chest + dc @ C(0.0, -0.105, c.chest_front + 0.022) + UP * bob
        hx, hn, hz = FOLDER[name]["hand_local"]
        for s, sign in SIDES:
            p.rot(B(s, "Clavicle"), yaw(sign * 7.0) @ roll(-sign * 1.5))
            wrist = centre + w_ax * (sign * hx) + n_ax * hn + z_ax * hz
            self._arm(p, s, wrist, dc @ C(sign * 0.55, -1.0, -0.45), "carry-arm")
            # Fingers wrap up and inward over the cover; palms press toward the chest.
            self._hand(p, s, dc @ C(-sign * 0.78, 0.60, 0.06), -n_ax)
            self._fingers(p, s, (16.0, 20.0, 22.0, 26.0), thumb=-8.0)

    # ------------------------------------------------------------------ standing
    def stand_at_boss_desk(self, t):
        c, p = self.ctx, Pose(self.rig)
        breath = wave(t, 2)
        shift = wave(t, 1)  # slow weight drift around a left-leg bias
        settle = bump(t, 0.6, 0.12)
        d_pelvis = roll(-1.6 - 0.5 * shift) @ yaw(3.0) @ pitch(1.0)
        lateral = 0.022 + 0.006 * shift
        p.set_root(C(lateral, 0.0, 0.004 * wave(t, 1, 0.25)), d_pelvis)
        bounds = []
        ankles = {}
        for s, sign in SIDES:
            a0 = c.ankle0[s]
            ankles[s] = Vector((a0.x * 0.86 + (0.0 if s == "L" else -0.012), a0.y + (0.0 if s == "L" else -0.035), a0.z))
            hip = p.pos(B(s, "Thigh"))
            horiz = math.hypot(ankles[s].x - hip.x, ankles[s].y - hip.y)
            limit = c.leg_len(9.0 if s == "L" else 13.0)  # relaxed, never locked
            bounds.append(ankles[s].z - hip.z + math.sqrt(limit * limit - horiz * horiz))
        p.set_root(C(lateral, softmin(bounds, 0.004) + 0.0012 * breath, 0.004 * wave(t, 1, 0.25)), d_pelvis)
        for s, sign in SIDES:
            self._leg(p, s, ankles[s], C(sign * 0.10, 0.0, 1.0), "stand-leg")
            p.set_abs(B(s, "Foot"), yaw(sign * (2.0 if s == "L" else 7.0)))
        self._torso(
            p,
            spine1=roll(1.6 + 0.4 * shift) @ pitch(0.5 + 0.7 * breath) @ yaw(1.5),
            spine2=roll(0.8) @ pitch(-1.0 + 1.0 * breath) @ yaw(1.5),
            neck=pitch(1.0) @ yaw(-2.0 - 2.0 * settle),
            head=pitch(3.0 - 1.5 * settle) @ yaw(-3.0 - 3.0 * settle) @ roll(-1.0 * settle),
        )
        pelvis = p.pos("Bip01 Pelvis")
        dp = p.D("Bip01 Spine1")
        hold = pelvis + dp @ C(-0.006, 0.150 + 0.002 * breath, c.belly_front + 0.050)
        for s, sign in SIDES:
            p.rot(B(s, "Clavicle"), roll(-sign * (1.0 + 0.9 * breath)) @ yaw(sign * 3.0))
            over = 0.012 if s == "L" else 0.0  # left hand lies over the right
            wrist = hold + dp @ C(sign * 0.052, 0.012 * sign, over)
            self._arm(p, s, wrist, dp @ C(sign * 1.0, -0.25, -0.55), "clasp-arm")
            self._hand(p, s, dp @ C(-sign * 0.88, -0.44, 0.02 + over), dp @ C(0.0, 0.10, -1.0))
            self._fingers(p, s, (22.0, 26.0, 28.0, 30.0), thumb=4.0)
        return p

    def _stand_grounded_base(self, p, lateral, d_pelvis, breath, shift):
        """Planted-sole stance helper shared by standing idle, talking, and coffee hold clips."""
        c = self.ctx
        p.set_root(C(lateral, 0.0, 0.004 * shift), d_pelvis)
        bounds = []
        ankles = {}
        for s, sign in SIDES:
            a0 = c.ankle0[s]
            ankles[s] = Vector((a0.x * 0.86 + (0.0 if s == "L" else -0.012), a0.y + (0.0 if s == "L" else -0.032), a0.z))
            hip = p.pos(B(s, "Thigh"))
            horiz = math.hypot(ankles[s].x - hip.x, ankles[s].y - hip.y)
            limit = c.leg_len(9.0 if s == "L" else 13.0)
            bounds.append(ankles[s].z - hip.z + math.sqrt(limit * limit - horiz * horiz))
        p.set_root(C(lateral, softmin(bounds, 0.004) + 0.0014 * breath, 0.004 * shift), d_pelvis)
        for s, sign in SIDES:
            self._leg(p, s, ankles[s], C(sign * 0.10, 0.0, 1.0), "stand-leg")
            p.set_abs(B(s, "Foot"), yaw(sign * (2.5 if s == "L" else 7.5)))

    def stand_talking(self, t):
        """Standing talk: left hand gestures expressively; right hand holds steady at mid-torso (mug-safe!)."""
        c, p = self.ctx, Pose(self.rig)
        breath = wave(t, 1)
        shift = wave(t, 1, 0.25)
        beat = 0.5 + 0.5 * wave(t, 2, 0.10)
        emph = bump(t, 0.36, 0.13) + 0.7 * bump(t, 0.76, 0.12)
        d_pelvis = roll(-1.4 - 0.8 * shift) @ yaw(2.5 + 2.0 * shift) @ pitch(1.0)
        self._stand_grounded_base(p, 0.020 + 0.010 * shift, d_pelvis, breath, shift)
        self._torso(
            p,
            spine1=roll(1.2 + 0.6 * shift) @ pitch(0.8 + 0.9 * breath + 1.0 * emph) @ yaw(2.5 * wave(t, 1, 0.15)),
            spine2=roll(0.6) @ pitch(-0.6 + 1.0 * breath) @ yaw(2.2 * wave(t, 2, 0.05)),
            neck=pitch(-0.5) @ yaw(-1.8 * wave(t, 1, 0.2)),
            head=pitch(-1.0 + 4.2 * wave(t, 3, 0.1) * (0.4 + 0.6 * emph))
            @ yaw(4.2 * wave(t, 1, 0.35))
            @ roll(2.6 * wave(t, 2, 0.45)),
        )
        chest = p.pos("Bip01 Spine2")
        dc = p.D("Bip01 Spine2")
        p.rot(B("R", "Clavicle"), roll(1.2 + 0.9 * breath) @ yaw(-4.0))
        mug_rest = chest + dc @ C(-0.145, -0.145 + 0.018 * beat, c.chest_front + 0.185)
        self._arm(p, "R", mug_rest, dc @ C(-0.88, -0.68, -0.35), "stand-hold-R")
        self._hand(p, "R", dc @ C(0.18, 0.04, 0.96), dc @ C(0.95, 0.05, 0.0), twist=0.5)
        self._fingers(p, "R", (54.0, 62.0, 66.0, 68.0), thumb=30.0)

        p.rot(B("L", "Clavicle"), roll(-1.8 - 1.8 * beat) @ yaw(4.5))
        wl = chest + dc @ C(
            0.22 + 0.055 * beat + 0.025 * emph,
            -0.065 + 0.095 * beat + 0.045 * emph,
            c.chest_front + 0.20 + 0.055 * beat,
        )
        self._arm(p, "L", wl, dc @ C(0.86, -0.78, -0.45), "stand-talk-L")
        self._hand(
            p,
            "L",
            dc @ C(-0.22 - 0.14 * beat, 0.18 + 0.24 * emph, 0.88),
            dc @ C(-0.55, 0.50 + 0.2 * beat, 0.25),
            twist=0.55,
        )
        self._fingers(p, "L", (8.0 + 9.0 * (1.0 - beat), 5.0 + 8.0 * (1.0 - beat), 9.0 + 8.0 * (1.0 - beat), 14.0 + 8.0 * (1.0 - beat)), thumb=-4.0)
        return p

    def stand_coffee_hold(self, t):
        """Relaxed Coffee Room hold: fingers curled around mug handle + smooth raise-to-mouth sip arc."""
        c, p = self.ctx, Pose(self.rig)
        breath = wave(t, 2)
        shift = wave(t, 1)
        sip_raise = bump(t, 0.66, 0.14)
        sip_tilt = bump(t, 0.66, 0.075)
        d_pelvis = roll(-1.5 - 0.7 * shift) @ yaw(2.8 + 1.5 * shift) @ pitch(1.0)
        self._stand_grounded_base(p, 0.022 + 0.008 * shift, d_pelvis, breath, shift)
        self._torso(
            p,
            spine1=roll(1.4 + 0.5 * shift) @ pitch(0.5 + 0.8 * breath - 0.8 * sip_raise) @ yaw(1.8),
            spine2=roll(0.6) @ pitch(-0.8 + 0.9 * breath - 0.6 * sip_raise) @ yaw(1.4),
            neck=pitch(1.0 + 3.0 * sip_tilt) @ yaw(-2.2),
            head=pitch(2.0 + 8.5 * sip_tilt - 2.0 * sip_raise) @ yaw(-3.0 + 2.0 * wave(t, 1, 0.4)) @ roll(-1.2 * shift),
        )
        chest = p.pos("Bip01 Spine2")
        dc = p.D("Bip01 Spine2")
        head = p.pos("Bip01 Head")

        p.rot(B("R", "Clavicle"), roll(1.4 + 1.0 * breath + 2.8 * sip_raise) @ yaw(-4.5))
        rest_pos = chest + dc @ C(-0.145, -0.140 + 0.004 * breath, c.chest_front + 0.180)
        sip_pos = head + dc @ C(-0.040, -0.015, c.chest_front + 0.115)
        wrist_r = rest_pos.lerp(sip_pos, sip_raise)
        self._arm(p, "R", wrist_r, dc @ C(-0.88, -0.62 + 0.25 * sip_raise, -0.35), "coffee-arm-R")
        self._hand(
            p,
            "R",
            dc @ C(0.18 - 0.08 * sip_tilt, 0.04 + 0.42 * sip_tilt, 0.96 - 0.18 * sip_tilt),
            dc @ C(0.95, 0.06 + 0.18 * sip_tilt, -0.10 * sip_tilt),
            twist=0.52,
        )
        self._fingers(p, "R", (56.0, 64.0, 68.0, 70.0), thumb=32.0)

        p.rot(B("L", "Clavicle"), roll(-1.0 - 0.8 * breath) @ yaw(2.5))
        pelvis = p.pos("Bip01 Pelvis")
        dp = p.D("Bip01 Spine1")
        wl = pelvis + dp @ C(0.215 + 0.008 * shift, 0.04 + 0.004 * breath, 0.045)
        self._arm(p, "L", wl, dp @ C(0.95, -0.35, -0.50), "coffee-arm-L")
        self._hand(p, "L", dp @ C(0.12, -0.94, 0.25), dp @ C(-0.95, -0.12, 0.0), twist=0.5)
        self._fingers(p, "L", (16.0, 20.0, 24.0, 28.0), thumb=8.0)
        return p
