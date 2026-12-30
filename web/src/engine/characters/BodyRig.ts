import * as THREE from "three";

/**
 * Corrections on top of the baked clips: planted feet, hands that stay on the keys, free arms when nothing is
 * carried, breathing shoulders, weight shifts and single finger strokes. The mixer only writes a bone when its
 * track value changes, so each layered bone keeps a clean copy that is put back before the mixer runs.
 */
type BoneMap = Map<string, { bone: THREE.Bone; restQuat: THREE.Quaternion; restPos: THREE.Vector3 }>;

interface Limb { a: THREE.Bone; b: THREE.Bone; c: THREE.Bone }
interface Foot {
	limb: Limb;
	toe: THREE.Bone;
	restAnkle: number;
	restToe: number;
	/** World offset that cancels the slide of the contact point. */
	off: THREE.Vector3;
	prevAnkle: THREE.Vector3;
	prevToe: THREE.Vector3;
	/** Remaining part of a corrective step, 1..0. */
	step: number;
	/** Offset in metres when the current corrective step began. */
	from: number;
	planted: boolean;
	/** Points of the sole on the floor in the bind pose: heel in the frame of the foot, ball and tip in the frame of the toes. */
	heel: THREE.Vector3;
	ball: THREE.Vector3;
	tip: THREE.Vector3;
}
interface Arm {
	limb: Limb;
	clav: THREE.Bone;
	hang: [THREE.Quaternion, THREE.Quaternion, THREE.Quaternion];
	want: THREE.Vector3;
	/** Last joint of the middle finger. */
	tip: THREE.Bone;
	fingers: Array<{ base: THREE.Bone; mid: THREE.Bone; axisA: THREE.Vector3; axisB: THREE.Vector3; press: number; hit: number }>;
	loose: Array<{ bone: THREE.Bone; rest: THREE.Quaternion }>;
	side: number;
	/** Place for the hand in the frame of the person, and how much it counts. */
	hold: THREE.Vector3;
	holdTurn: THREE.Quaternion;
	turned: boolean;
	holding: boolean;
	holdK: number;
}

const A = new THREE.Vector3();
const B = new THREE.Vector3();
const C = new THREE.Vector3();
const T = new THREE.Vector3();
const ab = new THREE.Vector3();
const ac = new THREE.Vector3();
const at = new THREE.Vector3();
const axis0 = new THREE.Vector3();
const axis1 = new THREE.Vector3();
const scratch = new THREE.Vector3();
const scratch2 = new THREE.Vector3();
const scale = new THREE.Vector3();
const qa = new THREE.Quaternion();
const qb = new THREE.Quaternion();
const qc = new THREE.Quaternion();
const qp = new THREE.Quaternion();
const r0 = new THREE.Quaternion();
const r1 = new THREE.Quaternion();
const r2 = new THREE.Quaternion();
const r2q = new THREE.Quaternion();
const X = new THREE.Vector3(1, 0, 0);
/** Fingertip joint over the home row, in the frame of a seated person (scripts/blender/lib/specs.py). */
const KEY_TIP_Y = 0.822;
const KEY_ROW_Z = 0.484;
const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);
const worldQuat = (o: THREE.Object3D, out: THREE.Quaternion) => { o.matrixWorld.decompose(scratch2, out, scale); return out.normalize(); };

/** Two bone IK that keeps the current bend plane and the world rotation of the end bone. */
function reach(limb: Limb, target: THREE.Vector3, soft = false): void {
	A.setFromMatrixPosition(limb.a.matrixWorld);
	B.setFromMatrixPosition(limb.b.matrixWorld);
	C.setFromMatrixPosition(limb.c.matrixWorld);
	const lab = A.distanceTo(B);
	const lcb = B.distanceTo(C);
	let want = A.distanceTo(target);
	if (soft) {
		// A nearly straight knee turns very fast for a small change in length: ease into the last 1.5 %.
		const from = (lab + lcb) * 0.985;
		const room = (lab + lcb) * 0.0135;
		if (want > from) want = from + room * (1 - Math.exp((from - want) / room));
	}
	const lat = clamp(want, Math.abs(lab - lcb) + 0.01, (lab + lcb) * 0.9985);
	ab.subVectors(B, A).normalize();
	ac.subVectors(C, A).normalize();
	at.subVectors(target, A).normalize();
	axis0.crossVectors(ac, ab);
	if (axis0.lengthSq() < 1e-7) return;
	axis0.normalize();
	const abc = Math.acos(clamp(scratch.subVectors(A, B).normalize().dot(scratch2.subVectors(C, B).normalize()), -1, 1));
	const cab = Math.acos(clamp(ac.dot(ab), -1, 1));
	const cab1 = Math.acos(clamp((lab * lab + lat * lat - lcb * lcb) / (2 * lab * lat), -1, 1));
	const abc1 = Math.acos(clamp((lab * lab + lcb * lcb - lat * lat) / (2 * lab * lcb), -1, 1));
	r0.setFromAxisAngle(axis0, cab1 - cab);
	r1.setFromAxisAngle(axis0, abc1 - abc);
	axis1.crossVectors(ac, at);
	if (axis1.lengthSq() > 1e-10) r2.setFromAxisAngle(axis1.normalize(), Math.acos(clamp(ac.dot(at), -1, 1)));
	else r2.identity();
	worldQuat(limb.a, qa);
	worldQuat(limb.b, qb);
	worldQuat(limb.c, qc);
	worldQuat(limb.a.parent!, qp);
	r2.multiply(r0);
	qa.premultiply(r2);
	qb.premultiply(r1).premultiply(r2);
	limb.a.quaternion.copy(qp.invert()).multiply(qa);
	limb.b.quaternion.copy(qa.invert()).multiply(qb);
	limb.c.quaternion.copy(qb.invert()).multiply(qc);
	limb.a.updateWorldMatrix(false, true);
}

const steady = new WeakMap<THREE.AnimationClip, THREE.AnimationClip>();
/** The typing clip with still fingers: strokes come from real key events instead of the loop. */
export function withSteadyFingers(clip: THREE.AnimationClip): THREE.AnimationClip {
	let out = steady.get(clip);
	if (!out) {
		out = clip.clone();
		out.tracks = out.tracks.map((t) => {
			if (!/finger/i.test(t.name) || !t.name.endsWith("quaternion")) return t;
			const m = [0, 0, 0, 0];
			for (let i = 0; i < t.values.length; i += 4) for (let k = 0; k < 4; k++) m[k]! += t.values[i + k]! * (t.values[i]! * t.values[0]! + t.values[i + 1]! * t.values[1]! + t.values[i + 2]! * t.values[2]! + t.values[i + 3]! * t.values[3]! < 0 ? -1 : 1);
			const n = Math.hypot(m[0]!, m[1]!, m[2]!, m[3]!) || 1;
			return new THREE.QuaternionKeyframeTrack(t.name, [0], m.map((x) => x / n));
		});
		steady.set(clip, out);
	}
	return out;
}

export interface BodyInput {
	dt: number;
	seated: boolean;
	moving: boolean;
	sprinting: boolean;
	carrying: boolean;
	/** -1..1 breathing curve. */
	breath: number;
	/** The hands keep the place that the clip gives them, whatever the spine does. */
	holdHands: boolean;
	/** Hands work the desk keyboard. */
	typing: boolean;
	/** Fingertip height on the keys, when it is not the desk keyboard. */
	keyTop?: number;
	/** Close enough for planted feet to matter. */
	near: boolean;
	/** The clip has no free arm motion: swing the arms here. */
	swing: boolean;
	/** A cup in the right hand, and 0..1 on its way to the mouth. */
	cup: boolean;
	sip: number;
}

export class BodyRig {
	readonly feet: Foot[] = [];
	readonly arms: Arm[] = [];
	/** Slow posture offsets for the lower spine: pitch, yaw, roll. */
	readonly posture = new THREE.Vector3();
	private readonly postureTarget = new THREE.Vector3();
	private postureTimer: number;
	private shift = 0;
	private shiftVel = 0;
	private shiftTarget = 0;
	private shiftTimer: number;
	private free = 0;
	private calm = 0;
	/** How much lower the hips must be for a planted foot that is behind or ahead of the recorded one. */
	private sink = 0;
	private held = 0;
	private keys = 0;
	private readonly layers: Array<{ bone: THREE.Bone; clean: THREE.Quaternion }> = [];
	private readonly pelvis: THREE.Bone;
	private readonly head: THREE.Bone | null;
	private readonly pelvisClean = new THREE.Vector3();
	private cupHeld = 0;
	private readonly cupMean = new THREE.Vector3();
	private readonly cupSway = new THREE.Vector3();
	private readonly cupVel = new THREE.Vector3();
	/** Cup in the frame of the right hand: centre in metres, and the turn from the hand frame to the cup frame (Y = up, Z = fingers). */
	private readonly cupAt = new THREE.Vector3();
	private readonly cupTurn = new THREE.Quaternion();
	/** Stride of the legs, -1..1, as the carry arm feels it: late and soft. */
	private stride = 0;
	private strideVel = 0;
	private readonly lastRoot = new THREE.Vector3(1e9, 0, 0);

	static create(modelRoot: THREE.Object3D, bones: BoneMap, typing: THREE.AnimationClip | null, seed: number): BodyRig | null {
		const g = (n: string) => bones.get(`bip01_${n}`)?.bone;
		for (const n of ["pelvis", "spine1", "l_thigh", "r_thigh", "l_calf", "r_calf", "l_foot", "r_foot", "l_toe0", "r_toe0", "l_upperarm", "r_upperarm", "l_forearm", "r_forearm", "l_hand", "r_hand", "l_clavicle", "r_clavicle"]) if (!g(n)) return null;
		return new BodyRig(modelRoot, bones, typing, seed);
	}

	private constructor(modelRoot: THREE.Object3D, bones: BoneMap, typing: THREE.AnimationClip | null, seed: number) {
		const g = (n: string) => bones.get(`bip01_${n}`)!.bone;
		this.pelvis = g("pelvis");
		this.head = bones.get("bip01_head")?.bone ?? null;
		this.pelvisClean.copy(this.pelvis.position);
		this.postureTimer = 3 + (seed % 11);
		this.shiftTimer = 1 + (seed % 7) * 0.8;
		const inv = modelRoot.getWorldQuaternion(new THREE.Quaternion()).invert();
		const modelQ = (b: THREE.Bone) => inv.clone().multiply(b.getWorldQuaternion(new THREE.Quaternion()));
		const modelP = (b: THREE.Bone) => modelRoot.worldToLocal(b.getWorldPosition(new THREE.Vector3()));
		// The sole from the shoe itself: every body has its own shoes, some with high heels.
		const shoePoints: THREE.Vector3[] = [];
		modelRoot.traverse((o) => {
			const m = o as THREE.SkinnedMesh;
			if (!m.isSkinnedMesh || ![m.material].flat().some((x) => /shoe/i.test(x.name))) return;
			for (let i = 0; i < m.geometry.attributes.position!.count; i++) shoePoints.push(modelRoot.worldToLocal(m.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(m.matrixWorld)));
		});
		const sole = (foot: THREE.Bone, toe: THREE.Bone) => {
			const f = modelP(foot), t = modelP(toe), ahead = new THREE.Vector3(t.x - f.x, 0, t.z - f.z).normalize();
			const mine = shoePoints.filter((p) => p.x * f.x > 0).map((p) => ({ p, d: (p.x - f.x) * ahead.x + (p.z - f.z) * ahead.z }));
			const ballAt = (t.x - f.x) * ahead.x + (t.z - f.z) * ahead.z;
			const lowest = (bone: THREE.Bone, from: number, to: number, guess: number) => {
				const p = mine.filter((v) => v.d >= from && v.d < to).sort((u, v) => u.p.y - v.p.y)[0]?.p ?? new THREE.Vector3(f.x + ahead.x * guess, 0, f.z + ahead.z * guess);
				return bone.worldToLocal(modelRoot.localToWorld(p.clone()));
			};
			return { heel: lowest(foot, -0.3, 0.03, -0.045), ball: lowest(toe, ballAt - 0.03, ballAt + 0.03, ballAt), tip: lowest(toe, ballAt + 0.05, 0.4, ballAt + 0.065) };
		};
		for (const [s, side] of [["l", 1], ["r", -1]] as const) {
			this.feet.push({
				limb: { a: g(`${s}_thigh`), b: g(`${s}_calf`), c: g(`${s}_foot`) }, toe: g(`${s}_toe0`),
				restAnkle: modelP(g(`${s}_foot`)).y, restToe: modelP(g(`${s}_toe0`)).y,
				off: new THREE.Vector3(), prevAnkle: new THREE.Vector3(), prevToe: new THREE.Vector3(), step: 0, from: 0, planted: false,
				...sole(g(`${s}_foot`), g(`${s}_toe0`)),
			});
			const up = g(`${s}_upperarm`);
			const fore = g(`${s}_forearm`);
			const hand = g(`${s}_hand`);
			// Rotation that drops the bind-pose arm to the side of the body, in model space.
			const drop = new THREE.Quaternion().setFromUnitVectors(modelP(fore).sub(modelP(up)).normalize(), new THREE.Vector3(side * 0.13, -1, -0.02).normalize());
			const dropF = new THREE.Quaternion().setFromUnitVectors(modelP(hand).sub(modelP(fore)).normalize(), new THREE.Vector3(side * 0.02, -1, 0.03).normalize());
			const arm: Arm = {
				limb: { a: up, b: fore, c: hand }, clav: g(`${s}_clavicle`), side, want: new THREE.Vector3(), hold: new THREE.Vector3(), holdTurn: new THREE.Quaternion(), turned: false, holding: false, holdK: 0, tip: bones.get(`bip01_${s}_finger22`)?.bone ?? hand, fingers: [], loose: [],
				hang: [drop.clone().multiply(modelQ(up)), dropF.clone().multiply(modelQ(fore)), dropF.clone().multiply(modelQ(hand))],
			};
			for (let k = 0; k <= 4; k++) {
				const parts = [`${s}_finger${k}`, `${s}_finger${k}1`, `${s}_finger${k}2`].map((n) => bones.get(`bip01_${n}`));
				for (const p of parts) if (p) arm.loose.push({ bone: p.bone, rest: p.restQuat });
				if (k === 0 || !parts[0] || !parts[1]) continue;
				// The curl axis is whatever the typing pose already bends around.
				const curl = (p: { bone: THREE.Bone; restQuat: THREE.Quaternion }) => {
					const tr = typing?.tracks.find((t) => t.name === `${p.bone.name}.quaternion`);
					const d = tr ? p.restQuat.clone().invert().multiply(new THREE.Quaternion().fromArray(tr.values as unknown as number[])) : new THREE.Quaternion();
					if (d.w < 0) d.set(-d.x, -d.y, -d.z, -d.w);
					const ax = new THREE.Vector3(d.x, d.y, d.z);
					return ax.lengthSq() > 1e-5 ? ax.normalize() : new THREE.Vector3(0, 0, 1);
				};
				arm.fingers.push({ base: parts[0].bone, mid: parts[1].bone, axisA: curl(parts[0]), axisB: curl(parts[1]), press: 0, hit: 0 });
			}
			this.arms.push(arm);
			for (const b of [g(`${s}_thigh`), g(`${s}_calf`), g(`${s}_foot`), arm.clav, up, fore, hand, ...arm.loose.map((l) => l.bone)]) this.layers.push({ bone: b, clean: b.quaternion.clone() });
		}
		for (const n of ["pelvis", "spine1", "spine2", "neck", "head"]) if (bones.has(`bip01_${n}`)) this.layers.push({ bone: g(n), clean: g(n).quaternion.clone() });
	}

	/** Put a cup of this radius against the palm, upright between thumb and fingers, and make it a child of the hand. */
	gripCup(cup: THREE.Object3D, radius: number): boolean {
		const arm = this.arms[1]!;
		const hand = arm.limb.c;
		const [index, , , little] = arm.fingers;
		const thumb = arm.loose[0]?.bone;
		if (!index || !little || !thumb) return false;
		const local = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3()).sub(hand.getWorldPosition(scratch)).applyQuaternion(qa);
		hand.getWorldQuaternion(qa).invert();
		const i = local(index.base);
		const l = local(little.base);
		const knuckles = i.clone().add(l).multiplyScalar(0.5);
		const out = knuckles.clone().normalize();
		const up = i.clone().sub(l).addScaledVector(out, -i.clone().sub(l).dot(out)).normalize();
		const palm = up.clone().cross(out).normalize();
		// The thumb root is on the palm side.
		if (palm.dot(local(thumb.children[0] ?? thumb).sub(knuckles.clone().multiplyScalar(0.3))) < 0) palm.negate();
		this.cupAt.copy(knuckles).multiplyScalar(0.94).addScaledVector(palm, radius + 0.014).addScaledVector(up, -0.004);
		// Cup frame in hand space: Y up, Z along the hand, X = Y x Z.
		const m = new THREE.Matrix4().makeBasis(up.clone().cross(out), up, out);
		this.cupTurn.setFromRotationMatrix(m);
		cup.quaternion.copy(this.cupTurn);
		const s = hand.getWorldScale(new THREE.Vector3());
		cup.scale.set(1 / s.x, 1 / s.y, 1 / s.z);
		cup.position.copy(this.cupAt).divide(s);
		// The handle points away from the palm, over the back of the fingers' tips.
		cup.rotateY(palm.dot(up.clone().cross(out)) > 0 ? 0.5 : Math.PI - 0.5);
		hand.add(cup);
		return true;
	}

	/** Send a hand to a place (0 = left, 1 = right), or let it go with null. `now` skips the travel: the hand already is there. */
	hold(side: 0 | 1, at: THREE.Vector3 | null, turn?: THREE.Quaternion, now = false): void {
		const arm = this.arms[side]!;
		arm.holding = Boolean(at);
		if (!at) return;
		arm.hold.copy(at);
		arm.turned = Boolean(turn);
		if (turn) arm.holdTurn.copy(turn);
		if (now) arm.holdK = 1;
	}

	/** Position and rotation of a hand in the frame of the person. */
	handPose(side: 0 | 1, root: THREE.Object3D, at: THREE.Vector3, turn: THREE.Quaternion): void {
		const hand = this.arms[side]!.limb.c;
		root.worldToLocal(at.setFromMatrixPosition(hand.matrixWorld));
		turn.copy(worldQuat(root, qa).invert()).multiply(worldQuat(hand, qb));
	}

	private holdHands(dt: number, root: THREE.Object3D): void {
		for (const arm of this.arms) {
			arm.holdK = arm.holding ? Math.min(1, arm.holdK + dt / 0.3) : Math.max(0, arm.holdK - dt / 0.7);
			if (arm.holdK <= 0) continue;
			const k = arm.holdK * arm.holdK * (3 - 2 * arm.holdK);
			const hand = arm.limb.c;
			root.localToWorld(scratch.copy(arm.hold));
			T.setFromMatrixPosition(hand.matrixWorld).lerp(scratch, k);
			reach(arm.limb, T);
			if (arm.turned) {
				worldQuat(root, r2q).multiply(arm.holdTurn);
				hand.quaternion.slerp(worldQuat(arm.limb.b, qa).invert().multiply(r2q), k);
				hand.updateWorldMatrix(false, true);
			}
		}
	}

	/** For a body on the floor: wrists and fingers stay on top of the carpet. */
	keepHandsUp(root: THREE.Object3D): void {
		root.updateMatrixWorld(true);
		for (const arm of this.arms) {
			const hand = arm.limb.c;
			A.setFromMatrixPosition(arm.limb.b.matrixWorld);
			if (A.y < 0.055) {
				// Lift the elbow by a turn of the upper arm.
				B.setFromMatrixPosition(arm.limb.a.matrixWorld);
				this.level(arm.limb.a, B, A, 0.055);
			}
			A.setFromMatrixPosition(arm.limb.b.matrixWorld);
			B.setFromMatrixPosition(hand.matrixWorld);
			if (B.y < 0.045) this.level(arm.limb.b, A, B, 0.045);
			A.setFromMatrixPosition(hand.matrixWorld);
			B.setFromMatrixPosition(arm.tip.matrixWorld);
			if (B.y < 0.022) this.level(hand, A, B, 0.022);
		}
	}

	/** Turn `bone` so that the point `end` comes up to the height `y`. */
	private level(bone: THREE.Object3D, start: THREE.Vector3, end: THREE.Vector3, y: number): void {
		ab.subVectors(end, start);
		const len = ab.length();
		const up = clamp((y - start.y) / Math.max(1e-4, len), -1, 1);
		const flat = Math.hypot(ab.x, ab.z);
		if (flat < 1e-4 || len < 1e-4) return;
		const run = Math.sqrt(1 - up * up) / flat;
		ac.set(ab.x * run, up, ab.z * run);
		r0.setFromUnitVectors(ab.normalize(), ac);
		worldQuat(bone, qa).premultiply(r0);
		bone.quaternion.copy(worldQuat(bone.parent!, qb).invert()).multiply(qa);
		bone.updateWorldMatrix(false, true);
	}

	/** Carry the cup level in front of the ribs, or bring it to the mouth. */
	private holdCup(input: BodyInput, modelRoot: THREE.Object3D): void {
		const arm = this.arms[1]!;
		const k = this.cupHeld;
		const sip = input.sip * input.sip * (3 - 2 * input.sip);
		const tall = modelRoot.scale.y;
		worldQuat(modelRoot, qb);
		// Place of the cup: beside the ribs, forearm level; then in front of the lips.
		// The shoulder moves with each step. The cup follows it late and softly, as a person does who does not want to spill.
		C.setFromMatrixPosition(arm.limb.a.matrixWorld).sub(A.setFromMatrixPosition(modelRoot.matrixWorld)).applyQuaternion(qa.copy(qb).invert());
		const h = Math.min(input.dt, 0.033);
		if (this.cupMean.lengthSq() === 0) this.cupMean.copy(C);
		this.cupMean.lerp(C, 1 - Math.exp(-h * 1.2));
		scratch.subVectors(C, this.cupMean).multiplyScalar(1.5).sub(this.cupSway);
		this.cupVel.addScaledVector(scratch, 150 * h).multiplyScalar(Math.exp(-h * 11));
		this.cupSway.addScaledVector(this.cupVel, h).clampLength(0, 0.06);
		// Shoulder and elbow give with the stride. The hand goes a little forward with the opposite leg and dips when the weight comes down.
		const go = input.moving ? this.stride : this.stride * 0.3;
		T.set(-0.2 + go * 0.014, 1.07 - Math.abs(go) * 0.018, 0.25 + go * 0.048).multiplyScalar(tall).add(this.cupSway).applyQuaternion(qb).add(A.setFromMatrixPosition(modelRoot.matrixWorld));
		const head = this.head;
		if (head && sip > 0) {
			worldQuat(head, qa);
			B.set(0, -0.045, 0.15).applyQuaternion(qb).add(A.setFromMatrixPosition(head.matrixWorld));
			T.lerp(B, sip);
		}
		// Cup frame in the world: up stays up, the hand points forward and inward; it tips toward the face to drink.
		qc.copy(qb).multiply(r0.setFromAxisAngle(axis0.set(0, 1, 0), 0.62 + sip * 0.5)).multiply(r1.setFromAxisAngle(axis1.set(1, 0, 0), -sip * 0.5));
		qc.multiply(r0.copy(this.cupTurn).invert());
		// Wrist position from the cup position.
		T.sub(scratch.copy(this.cupAt).applyQuaternion(qc));
		C.setFromMatrixPosition(arm.limb.c.matrixWorld);
		T.lerp(C, 1 - k);
		const goal = r2q.copy(qc);
		// Elbow low and a little out.
		reach(arm.limb, T);
		// The elbow swings about the line from shoulder to wrist: out and back when the hand comes in.
		A.setFromMatrixPosition(arm.limb.a.matrixWorld);
		axis0.setFromMatrixPosition(arm.limb.c.matrixWorld).sub(A).normalize();
		worldQuat(arm.limb.a, qa).premultiply(r0.setFromAxisAngle(axis0, (go * 0.2 + this.strideVel * 0.012) * k));
		arm.limb.a.quaternion.copy(worldQuat(arm.limb.a.parent!, qb).invert()).multiply(qa);
		arm.limb.a.updateWorldMatrix(false, true);
		worldQuat(arm.limb.b, qa).invert();
		arm.limb.c.quaternion.slerp(qa.multiply(goal), k);
		for (const f of arm.fingers) {
			const base = arm.loose.find((x) => x.bone === f.base)?.rest;
			const mid = arm.loose.find((x) => x.bone === f.mid)?.rest;
			if (base) f.base.quaternion.slerp(r0.copy(base).multiply(r1.setFromAxisAngle(f.axisA, 0.62)), k);
			if (mid) f.mid.quaternion.slerp(r0.copy(mid).multiply(r1.setFromAxisAngle(f.axisB, 0.8)), k);
		}
		arm.limb.c.updateWorldMatrix(false, true);
	}

	restore(): void {
		for (const l of this.layers) l.bone.quaternion.copy(l.clean);
		this.pelvis.position.copy(this.pelvisClean);
	}

	save(): void {
		for (const l of this.layers) l.clean.copy(l.bone.quaternion);
		this.pelvisClean.copy(this.pelvis.position);
	}

	/** Drop all contacts, for example after a teleport or a fall. */
	reset(): void {
		this.lastRoot.set(1e9, 0, 0);
	}

	/** One key goes down. */
	strike(hand: number, finger: number): void {
		const f = this.arms[hand]?.fingers[finger];
		if (f) f.hit = 0.075;
	}

	/** Before the spine moves: pelvis weight, posture targets, hand targets. World matrices must be current. */
	begin(input: BodyInput, root: THREE.Object3D, modelRoot: THREE.Object3D): void {
		const { dt } = input;
		this.postureTimer -= dt;
		if (this.postureTimer <= 0) {
			this.postureTimer = 7 + Math.random() * 16;
			this.postureTarget.set((Math.random() - 0.45) * 0.1, (Math.random() - 0.5) * 0.08, (Math.random() - 0.5) * 0.07);
		}
		const settle = 1 - Math.exp(-dt * 1.7);
		const k = input.seated ? 1 : input.moving ? 0 : 0.45;
		this.posture.x += (this.postureTarget.x * k - this.posture.x) * settle;
		this.posture.y += (this.postureTarget.y * k - this.posture.y) * settle;
		this.posture.z += (this.postureTarget.z * k - this.posture.z) * settle;

		this.keys += ((input.typing ? 1 : 0) - this.keys) * (1 - Math.exp(-dt * 6));
		if (input.holdHands) {
			// The clip was made for a body of scale 1. Remove the stature scale so that every person meets the same keys.
			for (const arm of this.arms) {
				arm.want.setFromMatrixPosition(arm.limb.c.matrixWorld);
				root.worldToLocal(arm.want);
				scratch.copy(arm.want).divide(modelRoot.scale);
				if (this.keys > 0.001) {
					// Put the middle fingertip on the home row: same height and depth for every body, hands together over the main block.
					B.setFromMatrixPosition(arm.tip.matrixWorld);
					root.worldToLocal(B);
					C.set(arm.want.x - B.x * 0.3, arm.want.y + (input.keyTop ?? KEY_TIP_Y) - B.y, arm.want.z + (KEY_ROW_Z - B.z) * 0.7);
					scratch.lerp(C, this.keys);
				}
				arm.want.copy(scratch);
				root.localToWorld(arm.want);
			}
		}

		this.shiftTimer -= dt;
		if (this.shiftTimer <= 0) {
			this.shiftTimer = 3.5 + Math.random() * 7;
			this.shiftTarget = (this.shiftTarget > 0 ? -1 : 1) * (0.012 + Math.random() * 0.02);
		}
		const goal = input.seated || input.moving ? 0 : this.shiftTarget;
		this.shiftVel += ((goal - this.shift) * 9 - this.shiftVel * 6) * dt;
		this.shift += this.shiftVel * dt;
		if (Math.abs(this.shift) > 1e-4) {
			const parent = this.pelvis.parent!;
			// Hip over the standing leg, a little lower, tilted toward the free leg.
			scratch.set(this.shift, -Math.abs(this.shift) * 0.22, 0);
			modelRoot.matrixWorld.decompose(scratch2, qa, scale);
			scratch.applyQuaternion(qa);
			parent.matrixWorld.decompose(scratch2, qb, scale);
			scratch.applyQuaternion(qb.invert()).divide(scale);
			this.pelvis.position.add(scratch);
			this.pelvis.updateWorldMatrix(false, true);
		}
	}

	/** After the spine and head layers. */
	finish(input: BodyInput, root: THREE.Object3D, modelRoot: THREE.Object3D): void {
		const { dt } = input;
		// Shoulders rise with the breath.
		worldQuat(modelRoot, qp);
		for (const arm of this.arms) {
			axis0.set(0, 0, 1).applyQuaternion(qp);
			worldQuat(arm.clav.parent!, qb).invert();
			axis0.applyQuaternion(qb);
			arm.clav.quaternion.premultiply(r0.setFromAxisAngle(axis0, arm.side * (input.breath * 0.5 + 0.5) * (input.moving ? 0.05 : 0.03)));
			arm.clav.updateWorldMatrix(false, true);
		}

		this.cupHeld += ((input.cup ? 1 : 0) - this.cupHeld) * (1 - Math.exp(-dt * 6));
		const wantFree = input.swing && input.moving && !input.carrying ? 1 : 0;
		this.free += (wantFree - this.free) * (1 - Math.exp(-dt * 7));
		if (this.free > 0.01) this.swingArms(input.sprinting);
		// The arms of the recorded walk swing for a brisk march. Here people walk indoors, and one with a cup keeps both arms calm.
		A.setFromMatrixPosition(this.feet[0]!.limb.c.matrixWorld);
		B.setFromMatrixPosition(this.feet[1]!.limb.c.matrixWorld);
		const lead = input.moving ? clamp(scratch.subVectors(A, B).applyQuaternion(qa.copy(qp).invert()).z / 0.6, -1, 1) : 0;
		const h = Math.min(dt, 0.033);
		this.strideVel += ((lead - this.stride) * 95 - this.strideVel * 13) * h;
		this.stride += this.strideVel * h;
		this.calm += ((input.moving && !input.sprinting && !input.swing && !input.carrying ? 0.3 + 0.25 * this.cupHeld : 0) - this.calm) * (1 - Math.exp(-dt * 6));
		if (this.calm > 0.01) this.calmArms();
		// The hands travel to the keys or the table; they do not snap there.
		this.held = input.holdHands ? Math.min(1, this.held + dt / 0.35) : 0;
		if (this.free <= 0.01 && this.held > 0) {
			const k = this.held * this.held * (3 - 2 * this.held);
			for (const arm of this.arms) reach(arm.limb, T.setFromMatrixPosition(arm.limb.c.matrixWorld).lerp(arm.want, k));
		}
		if (this.cupHeld > 0.01) this.holdCup(input, modelRoot);
		this.holdHands(dt, root);

		for (const arm of this.arms) {
			for (const f of arm.fingers) {
				f.hit = Math.max(0, f.hit - dt);
				const goal = f.hit > 0.03 ? 1 : 0;
				if (goal === 0 && f.press < 0.01) { f.press = 0; continue; }
				f.press += (goal - f.press) * (1 - Math.exp(-dt * (goal ? 55 : 24)));
				f.base.quaternion.multiply(r0.setFromAxisAngle(f.axisA, f.press * 0.34));
				f.mid.quaternion.multiply(r0.setFromAxisAngle(f.axisB, f.press * 0.16));
				f.base.updateWorldMatrix(false, true);
			}
		}
		if (input.near) this.plantFeet(input, root, modelRoot);
		else this.reset();
	}

	/** Take the arms a part of the way back to a relaxed hang. */
	private calmArms(): void {
		for (const arm of this.arms) {
			if (arm.side < 0 && this.cupHeld > 0.5) continue;
			worldQuat(arm.limb.a.parent!, qa).invert();
			const chain = [arm.limb.a, arm.limb.b];
			for (let i = 0; i < 2; i++) {
				qc.copy(qp).multiply(r0.setFromAxisAngle(X, i ? -0.24 : -0.02)).multiply(arm.hang[i]!);
				chain[i]!.quaternion.slerp(r1.copy(qa).multiply(qc), this.calm);
				chain[i]!.updateWorldMatrix(false, true);
				worldQuat(chain[i]!, qa).invert();
			}
		}
	}

	private swingArms(sprinting: boolean): void {
		worldQuat(this.pelvis, qb);
		// Each arm answers the opposite leg, so the swing always fits the stride.
		A.setFromMatrixPosition(this.feet[0]!.limb.c.matrixWorld);
		B.setFromMatrixPosition(this.feet[1]!.limb.c.matrixWorld);
		scratch.subVectors(A, B).applyQuaternion(qa.copy(qp).invert());
		const lead = clamp(scratch.z, -0.8, 0.8);
		for (const arm of this.arms) {
			const swing = -arm.side * lead * (sprinting ? 0.95 : 0.62) + (sprinting ? -0.1 : 0.02);
			const elbow = sprinting ? 1.45 + Math.max(0, swing) * 0.5 : 0.22 + Math.max(0, swing) * 0.6;
			const angles = [swing, swing + elbow, swing + elbow + 0.06];
			worldQuat(arm.limb.a.parent!, qa).invert();
			const chain = [arm.limb.a, arm.limb.b, arm.limb.c];
			for (let i = 0; i < 3; i++) {
				// Forward swing is a negative turn around +X.
				qc.copy(qp).multiply(r0.setFromAxisAngle(X, -angles[i]!)).multiply(arm.hang[i]!);
				chain[i]!.quaternion.slerp(r1.copy(qa).multiply(qc), this.free);
				qa.copy(qc).invert();
			}
			for (const l of arm.loose) l.bone.quaternion.slerp(r0.copy(l.rest).slerp(l.bone.quaternion, 0.45), this.free);
			arm.limb.a.updateWorldMatrix(false, true);
		}
	}

	/** Height of the lowest point of a shoe. A turned foot stands on its heel or its tip, not under the ankle. */
	private soleUp(f: Foot): number {
		return Math.min(C.copy(f.heel).applyMatrix4(f.limb.c.matrixWorld).y, C.copy(f.ball).applyMatrix4(f.toe.matrixWorld).y, C.copy(f.tip).applyMatrix4(f.toe.matrixWorld).y);
	}

	private plantFeet(input: BodyInput, root: THREE.Object3D, modelRoot: THREE.Object3D): void {
		const { dt } = input;
		const tall = modelRoot.scale.y;
		const jumped = root.position.distanceToSquared(this.lastRoot) > 0.16;
		this.lastRoot.copy(root.position);
		if (jumped) this.sink = 0;
		let lower = 0;
		if (input.moving && !input.sprinting) {
			// The hips come down until the lower shoe has the floor, and a little more, so the knee of that leg can give.
			const gap = clamp(Math.min(this.soleUp(this.feet[0]!), this.soleUp(this.feet[1]!)) - root.position.y, 0, 0.05) + 0.004 + this.sink;
			lower = gap;
			this.pelvis.parent!.matrixWorld.decompose(scratch2, qb, scale);
			this.pelvis.position.add(scratch.set(0, -gap, 0).applyQuaternion(qb.invert()).divide(scale));
			this.pelvis.updateWorldMatrix(false, true);
		}
		for (let i = 0; i < 2; i++) {
			const f = this.feet[i]!;
			const other = this.feet[1 - i]!;
			A.setFromMatrixPosition(f.limb.c.matrixWorld);
			B.setFromMatrixPosition(f.toe.matrixWorld);
			const ankleUp = A.y - f.restAnkle * tall;
			const toeUp = B.y - f.restToe * tall;
			const shoe = this.soleUp(f) - root.position.y;
			if (jumped) {
				f.off.set(0, 0, 0);
				f.step = 0;
			}
			// The recorded step decides, without the lower hips: else the foot would hold on too long.
			const contact = Math.min(ankleUp, toeUp) + lower < (input.moving ? (f.planted ? 0.02 : 0.016) : 0.05);
			if (contact && f.planted && !jumped && f.step <= 0) {
				// Cancel the travel of the lower point: heel first, then the ball of the foot.
				const heel = ankleUp < toeUp;
				const now = heel ? A : B;
				const was = heel ? f.prevAnkle : f.prevToe;
				f.off.x -= now.x - was.x;
				f.off.z -= now.z - was.z;
			}
			f.planted = contact;
			f.prevAnkle.copy(A);
			f.prevToe.copy(B);
			const reachNow = Math.hypot(f.off.x, f.off.z);
			let lift = 0;
			// A foot that must catch up with the body lifts and steps. It never slides along the floor.
			const slack = input.moving ? 0.16 : input.seated ? 0.12 : 0.085;
			if (f.step <= 0 && reachNow > 0.0015 && (input.moving && !contact || reachNow > slack && other.step <= 0 || reachNow > 0.3)) {
				f.step = 1;
				f.from = reachNow;
			}
			if (f.step > 0) {
				const before = f.step;
				f.step = Math.max(0, f.step - dt / (input.moving ? 0.22 : 0.3));
				const s = (x: number) => x * x * (3 - 2 * x);
				f.off.multiplyScalar(s(f.step) / Math.max(1e-4, s(before)));
				lift = Math.sin(Math.PI * f.step) ** 1.5 * (input.seated ? 0.022 : Math.min(input.moving ? 0.07 : 0.045, f.from * 0.45));
			}
			// Blended poses can put a sole under the floor: bring it back up.
			lift += clamp(-shoe, 0, 0.2);
			if (input.moving && !input.sprinting && shoe > 0) {
				// The shoe that carries the weight touches the floor; the other one passes close to it, as in a walk and not in a jog.
				const near = clamp((0.075 - shoe) / 0.05, 0, 1);
				const down = shoe * near * near * (3 - 2 * near);
				const high = Math.max(0, ankleUp - 0.07 * tall) * 0.42;
				lift -= Math.min(shoe, Math.max(down, Math.min(high, Math.max(0, shoe - 0.012))));
			}
			// A walking leg always takes this path, so the knee never jumps when a correction begins.
			if (!input.moving && reachNow < 0.0015 && lift < 0.001) continue;
			reach(f.limb, T.copy(A).add(f.off).setY(A.y + lift), true);
		}
		const left = input.moving && !input.sprinting ? Math.min(this.soleUp(this.feet[0]!), this.soleUp(this.feet[1]!)) - root.position.y : 0;
		this.sink = clamp(this.sink + (left > 0.001 ? left * (1 - Math.exp(-dt * 40)) : -this.sink * (1 - Math.exp(-dt * 2.5))), 0, 0.05);
	}
}
