import * as THREE from "three";

/**
 * Eyes, lids, brows and mouth of one Rocketbox head. The baked clips do not touch these bones, so every
 * value is written from the bind pose each frame. No allocation and no matrix update after construction.
 *
 * Angles use the face frame: +X = the character's left, +Y = up, +Z = forward. Positive pitch looks down.
 */
type BoneMap = Map<string, { bone: THREE.Bone; restQuat: THREE.Quaternion; restPos: THREE.Vector3 }>;

interface FaceBone {
	bone: THREE.Bone;
	restQuat: THREE.Quaternion;
	restPos: THREE.Vector3;
}

export interface GazeInput {
	dt: number;
	/** World orientation of the head bone. */
	headQuat: THREE.Quaternion;
	/** World position between the eyes. */
	eyePos: THREE.Vector3;
	/** World point that the person wants to look at. */
	target: THREE.Vector3;
	/** True on the frame when the target became a different thing. */
	shifted: boolean;
	/** Speech amplitude 0..1. */
	talk: number;
	/** 0 = relaxed, 1 = brows up and eyes a little wider. */
	alert: number;
	/** Reading a screen: the eyes hop along a line and jump back. */
	reading: boolean;
}

const q = new THREE.Quaternion();
const q2 = new THREE.Quaternion();
const v = new THREE.Vector3();
const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);

/** Lid travel in radians around the eye centre, measured on the rig: rest gap is about 28 degrees above and 22 below. */
const LID_TOP_CLOSE = 0.74;
const LID_BOTTOM_CLOSE = -0.11;

/** Largest turn of the eye in the head. Past this a person turns the head, and only white would show between the lids. */
export const GAZE_YAW = 0.32;
export const GAZE_PITCH = 0.3;
/** Angle by which the thick lid margin hides the ball below the lid bone. */
const LID_THICK = 0.14;

/** Keeps the gaze inside an ellipse: a corner of the eye is never looked into with both angles at their limit. */
export function limitGaze(yaw: number, pitch: number): [number, number] {
	const over = Math.hypot(yaw / GAZE_YAW, pitch / GAZE_PITCH);
	return over > 1 ? [yaw / over, pitch / over] : [yaw, pitch];
}

/** How far an open upper lid is lowered. It goes down with the eye, but always stops above the pupil. `rest` = elevation of its edge in the bind pose. */
export function openLid(pitch: number, rest: number, wide = 0): number {
	const raise = clamp((0.6 - rest) * 0.6, 0, 0.17);
	const follow = pitch * (pitch > 0 ? 0.6 : 0.5) + 0.045 - wide - raise;
	return Math.min(follow, rest - LID_THICK + pitch - 0.2);
}

/** Elevation of the visible lid edge above the centre of the iris. Below 0 the pupil is covered. */
export function lidAboveIris(pitch: number, rest: number, shut: number): number {
	return rest - LID_THICK - shut + pitch;
}

export class FaceRig {
	/** Rotates head-local vectors into the face frame. */
	readonly headToFace = new THREE.Quaternion();
	/** Midpoint between the eyes in head-bone space. */
	readonly eyeLocal = new THREE.Vector3();
	/** 0 = open, 1 = shut. */
	blink = 0;
	yaw = 0;
	pitch = 0;
	/** Height of the upper lid edge on the ball (1 = ball radius), read by the eye shader for the shadow of the lid. */
	private lid: { value: number } | null = null;
	/** Elevation of the upper lid edge in the bind pose. Some heads were scanned with sleepy lids; `openLid` raises them. */
	private lidRest = 0.6;
	/** Ball radius in the unit of the eye shader (0.19 eye distances). It differs by a third between heads. */
	private ball = 1;

	private readonly axisX = new THREE.Vector3();
	private readonly axisY = new THREE.Vector3();
	private readonly axisZ = new THREE.Vector3();
	private readonly eyes: Array<{ eye: FaceBone; top: FaceBone | null; bottom: FaceBone | null; side: number }> = [];
	private readonly brows: Array<{ b: FaceBone; inner: boolean }> = [];
	private readonly corners: Array<{ b: FaceBone; side: number }> = [];
	private readonly jaw: FaceBone | null;
	private readonly upperLip: FaceBone | null;
	private readonly unit: number;
	private blinkClock = -1;
	private nextBlink: number;
	private again = false;
	private hop = 0;
	private hopYaw = 0;
	private hopPitch = 0;
	private line = 0;
	private jawOpen = 0;
	private brow = 0;
	private browHold = 0;
	private browTarget = 0;
	private readonly rate: number;
	private clock: number;

	/** `modelRoot` must be in its bind pose with current world matrices. */
	static create(modelRoot: THREE.Object3D, bones: BoneMap, seed: number): FaceRig | null {
		const get = (n: string): FaceBone | null => bones.get(`bip01_${n}`) ?? null;
		const head = get("head");
		const l = get("leye");
		const r = get("reye");
		return head && l && r && l.bone.parent === head.bone && r.bone.parent === head.bone ? new FaceRig(modelRoot, get, head, l, r, seed) : null;
	}

	private constructor(modelRoot: THREE.Object3D, get: (n: string) => FaceBone | null, head: FaceBone, l: FaceBone, r: FaceBone, seed: number) {
		const modelQ = modelRoot.getWorldQuaternion(new THREE.Quaternion());
		this.headToFace.copy(modelQ).invert().multiply(head.bone.getWorldQuaternion(new THREE.Quaternion()));
		const inv = this.headToFace.clone().invert();
		this.axisX.set(1, 0, 0).applyQuaternion(inv);
		this.axisY.set(0, 1, 0).applyQuaternion(inv);
		this.axisZ.set(0, 0, 1).applyQuaternion(inv);
		this.eyeLocal.copy(l.restPos).add(r.restPos).multiplyScalar(0.5);
		this.unit = l.restPos.distanceTo(r.restPos);
		modelRoot.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; if (m?.userData?.uLid) this.lid = m.userData.uLid; });
		this.eyes.push(
			{ eye: l, top: get("leyeblinktop"), bottom: get("leyeblinkbottom"), side: 1 },
			{ eye: r, top: get("reyeblinktop"), bottom: get("reyeblinkbottom"), side: -1 },
		);
		const top = this.eyes[0]!.top;
		if (top) {
			const o = v.copy(top.restPos).sub(l.restPos);
			this.lidRest = Math.atan2(o.dot(this.axisY), o.dot(this.axisZ));
			this.ball = Math.hypot(o.dot(this.axisY), o.dot(this.axisZ)) / this.unit / 0.19;
		}
		for (const n of ["linnereyebrow", "rinnereyebrow", "mmiddleeyebrow", "loutereyebrow", "routereyebrow"]) {
			const b = get(n);
			if (b) this.brows.push({ b, inner: !n.includes("outer") });
		}
		for (const [n, side] of [["lmouthcorner", 1], ["rmouthcorner", -1]] as const) {
			const b = get(n);
			if (b) this.corners.push({ b, side });
		}
		this.jaw = get("mjaw");
		this.upperLip = get("mupperlip");
		this.rate = 2.6 + ((seed >>> 4) % 17) * 0.17;
		this.nextBlink = 0.4 + ((seed >>> 9) % 40) * 0.09;
		this.clock = (seed % 1000) * 0.37;
	}

	private turn(b: FaceBone, axis: THREE.Vector3, angle: number) {
		b.bone.quaternion.setFromAxisAngle(axis, angle).multiply(b.restQuat);
	}

	/** Swing a lid edge around the eye centre, not around its own pivot, so it follows the ball. */
	private swing(b: FaceBone, centre: THREE.Vector3, angle: number) {
		q.setFromAxisAngle(this.axisX, angle);
		b.bone.position.copy(v.copy(b.restPos).sub(centre).applyQuaternion(q)).add(centre);
		b.bone.quaternion.copy(q).multiply(b.restQuat);
	}

	private shiftBone(b: FaceBone, x: number, y: number, z: number) {
		const u = this.unit;
		b.bone.position.copy(b.restPos).addScaledVector(this.axisX, x * u).addScaledVector(this.axisY, y * u).addScaledVector(this.axisZ, z * u);
	}

	private stepBlink(dt: number, shifted: boolean) {
		// People blink with large gaze shifts; the rest arrives at irregular intervals.
		this.nextBlink -= dt;
		if (this.blinkClock < 0 && (this.nextBlink <= 0 || (shifted && this.nextBlink < this.rate - 0.6 && Math.random() < 0.45))) {
			this.blinkClock = 0;
			this.again = !this.again && Math.random() < 0.13;
			this.nextBlink = this.again ? 0.3 : 0.7 - Math.log(1 - Math.random() * 0.97) * this.rate;
		}
		if (this.blinkClock >= 0) {
			this.blinkClock += dt;
			const t = this.blinkClock;
			// 75 ms down, 35 ms shut, 170 ms up with a slow finish.
			if (t < 0.075) this.blink = (t / 0.075) ** 1.4;
			else if (t < 0.11) this.blink = 1;
			else if (t < 0.28) this.blink = (1 - (t - 0.11) / 0.17) ** 1.7;
			else { this.blink = 0; this.blinkClock = -1; }
		}
	}

	private stepFixation(dt: number, reading: boolean) {
		this.hop -= dt;
		if (this.hop > 0) return;
		if (reading) {
			this.line += 0.045 + Math.random() * 0.05;
			if (this.line > 0.17) {
				this.line = -0.17;
				this.hopPitch = clamp(this.hopPitch + 0.025 + Math.random() * 0.02, -0.09, 0.13);
				if (Math.random() < 0.22) this.hopPitch = -0.08 + Math.random() * 0.1;
			}
			this.hopYaw = -this.line;
			this.hop = 0.19 + Math.random() * 0.2;
		} else {
			// A face is scanned from eye to eye to mouth, never stared at from one fixed point.
			this.hopYaw = (Math.random() - 0.5) * 0.07;
			this.hopPitch = Math.random() * 0.06 - 0.015;
			this.hop = 0.35 + Math.random() * 0.9;
		}
	}

	update(input: GazeInput): void {
		const { dt } = input;
		this.clock += dt;
		this.stepBlink(dt, input.shifted);
		this.stepFixation(dt, input.reading);

		// Target direction in the face frame. The head moves under a fixed target, so the eyes counter-rotate for free.
		q2.copy(input.headQuat).invert();
		v.copy(input.target).sub(input.eyePos).applyQuaternion(q2).applyQuaternion(this.headToFace);
		const flat = Math.max(0.15, Math.hypot(v.x, v.z));
		const [wantYaw, wantPitch] = limitGaze(Math.atan2(v.x, Math.max(0.02, v.z)) + this.hopYaw, -Math.atan2(v.y, flat) + this.hopPitch);
		const vergence = clamp(0.032 / flat, 0, 0.12);
		// A saccade lasts 30 to 60 ms: fast enough to be a jump, slow enough not to flicker.
		const jump = 1 - Math.exp(-dt / 0.016);
		this.yaw += (wantYaw - this.yaw) * jump;
		this.pitch += (wantPitch - this.pitch) * jump;
		const drift = Math.sin(this.clock * 5.1) * 0.0025;

		const wide = input.alert * 0.05;
		for (const { eye, top, bottom, side } of this.eyes) {
			q.setFromAxisAngle(this.axisY, this.yaw - side * vergence + drift);
			eye.bone.quaternion.copy(q).multiply(q2.setFromAxisAngle(this.axisX, this.pitch)).multiply(eye.restQuat);
			// The upper lid rides on the cornea: it follows the gaze down almost fully.
			const open = openLid(this.pitch, this.lidRest, wide);
			const shut = open + (LID_TOP_CLOSE - open) * this.blink;
			if (top) this.swing(top, eye.restPos, shut);
			if (this.lid) this.lid.value = this.ball * Math.sin(Math.max(-1, Math.min(1.4, this.lidRest - shut + this.pitch))) - 0.2; // the lid is about 2 mm thick
			if (bottom) this.swing(bottom, eye.restPos, this.pitch * 0.22 + LID_BOTTOM_CLOSE * this.blink);
		}

		this.browHold -= dt;
		if (this.browHold <= 0) {
			this.browHold = 0.7 + Math.random() * (input.talk > 0.05 ? 1.1 : 4.5);
			this.browTarget = Math.random() < (input.talk > 0.05 ? 0.5 : 0.22) ? 0.35 + Math.random() * 0.65 : (Math.random() - 0.6) * 0.3;
		}
		this.brow += (Math.max(this.browTarget, input.alert * 0.7) - this.brow) * (1 - Math.exp(-dt * 9));
		for (const { b, inner } of this.brows) this.shiftBone(b, 0, this.brow * (inner ? 0.055 : 0.04) - this.blink * 0.02, 0);

		// Jaw: opening leads, closing is quicker. The lips and corners share the work, so speech is not a hinge.
		const syllable = 0.62 + 0.38 * Math.sin(this.clock * 27 + Math.sin(this.clock * 7.3) * 2);
		const mouth = Math.min(1, input.talk) * syllable;
		this.jawOpen += (mouth - this.jawOpen) * (1 - Math.exp(-dt * (mouth > this.jawOpen ? 26 : 34)));
		if (this.jaw) this.turn(this.jaw, this.axisX, this.jawOpen * 0.2);
		if (this.upperLip) this.shiftBone(this.upperLip, 0, this.jawOpen * 0.03, 0);
		const round = this.jawOpen * Math.sin(this.clock * 9.7) * 0.05;
		const settle = Math.sin(this.clock * 0.43) * 0.012;
		for (const { b, side } of this.corners) this.shiftBone(b, -side * round, -this.jawOpen * 0.05 + settle, 0);
	}
}
