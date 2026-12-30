import * as THREE from "three";
import { resolvePlayerCollision, type AABB, type FloorLayout, type Vec3 } from "./FloorLayout.ts";

/**
 * 14-node articulated Verlet / PBD ragdoll physics tuned for Rocketbox humanoid rigs.
 * Supports hit-location-driven impulse reactions (head whip-back, shoulder spin,
 * chest blowback, stomach jackknife fold, and leg sweep!), 3 substeps × 8 PBD
 * iterations, per-node velocity clamping, anatomical limits, wall/desk collision,
 * and floor impact SFX callbacks.
 */
export type RagdollHitZone =
	| "head"
	| "chest"
	| "stomach"
	| "lShoulder"
	| "rShoulder"
	| "lLeg"
	| "rLeg";

export type RagdollNodeName =
	| "pelvis"
	| "spine"
	| "chest"
	| "head"
	| "lShoulder"
	| "lElbow"
	| "lHand"
	| "rShoulder"
	| "rElbow"
	| "rHand"
	| "lKnee"
	| "lFoot"
	| "rKnee"
	| "rFoot";

const NODE_LIST: RagdollNodeName[] = [
	"pelvis",
	"spine",
	"chest",
	"head",
	"lShoulder",
	"lElbow",
	"lHand",
	"rShoulder",
	"rElbow",
	"rHand",
	"lKnee",
	"lFoot",
	"rKnee",
	"rFoot",
];

const NODE_INDEX = Object.fromEntries(NODE_LIST.map((n, i) => [n, i])) as Record<RagdollNodeName, number>;

const NODE_TO_BONE: Record<RagdollNodeName, string> = {
	pelvis: "Bip01 Pelvis",
	spine: "Bip01 Spine1",
	chest: "Bip01 Spine2",
	head: "Bip01 Head",
	lShoulder: "Bip01 L UpperArm",
	lElbow: "Bip01 L Forearm",
	lHand: "Bip01 L Hand",
	rShoulder: "Bip01 R UpperArm",
	rElbow: "Bip01 R Forearm",
	rHand: "Bip01 R Hand",
	lKnee: "Bip01 L Calf",
	lFoot: "Bip01 L Foot",
	rKnee: "Bip01 R Calf",
	rFoot: "Bip01 R Foot",
};

interface Constraint {
	a: number;
	b: number;
	rest: number;
	stiffness: number;
}

interface LimitConstraint {
	a: number;
	b: number;
	minDist: number;
	maxDist: number;
	stiffness: number;
}

export interface RagdollBoneEntry {
	bone: THREE.Bone;
	restQuat: THREE.Quaternion;
	restPos?: THREE.Vector3;
}

function getBoneEntry(
	bones: Map<string, RagdollBoneEntry>,
	name: string,
): RagdollBoneEntry | undefined {
	return bones.get(name) ?? bones.get(name.replace(/[\s_]+/g, "_").toLowerCase());
}

export interface RagdollInstance {
	pos: THREE.Vector3[];
	prev: THREE.Vector3[];
	invMass: number[];
	constraints: Constraint[];
	limits: LimitConstraint[];
	elapsed: number;
	/** Time that the fixed step has not consumed yet. */
	pending: number;
	settled: boolean;
	lastImpactAt: number;
	impactCount: number;
	restPelvisToRootOffset: THREE.Vector3;
	restPelvisBasisInv: THREE.Matrix4;
	restPelvisWorldQuat: THREE.Quaternion;
	/** Pose at the moment of the hit: the skeleton leaves it over the first frames instead of jumping. */
	startQuats: Array<{ bone: THREE.Bone; quat: THREE.Quaternion }>;
	/** Chair seat under a seated person: it carries the hips until they slide off. */
	seat: { x: number; z: number; y: number } | null;
	posed: boolean;
}

/** Segment masses in kg for a 75 kg adult: the trunk leads the fall and the hands and feet follow. */
const MASSES: Record<RagdollNodeName, number> = {
	pelvis: 11,
	spine: 10,
	chest: 14,
	head: 5,
	lShoulder: 3.4,
	lElbow: 2.1,
	lHand: 1.0,
	rShoulder: 3.4,
	rElbow: 2.1,
	rHand: 1.0,
	lKnee: 7,
	lFoot: 2.6,
	rKnee: 7,
	rFoot: 2.6,
};

const NODE_RADIUS: Record<RagdollNodeName, number> = {
	pelvis: 0.13,
	spine: 0.11,
	chest: 0.13,
	head: 0.11,
	lShoulder: 0.07,
	lElbow: 0.06,
	lHand: 0.05,
	rShoulder: 0.07,
	rElbow: 0.06,
	rHand: 0.05,
	lKnee: 0.075,
	lFoot: 0.065,
	rKnee: 0.075,
	rFoot: 0.065,
};

const BONE_PAIRS: Array<[RagdollNodeName, RagdollNodeName, number]> = [
	["pelvis", "spine", 1.0],
	["spine", "chest", 1.0],
	["chest", "head", 0.98],
	["chest", "lShoulder", 0.96],
	["lShoulder", "lElbow", 0.96],
	["lElbow", "lHand", 0.96],
	["chest", "rShoulder", 0.96],
	["rShoulder", "rElbow", 0.96],
	["rElbow", "rHand", 0.96],
	["pelvis", "lKnee", 1.0],
	["lKnee", "lFoot", 0.96],
	["pelvis", "rKnee", 1.0],
	["rKnee", "rFoot", 0.96],
	// Cross structural braces keep ribcage/shoulders coherent under strong hits
	["lShoulder", "rShoulder", 0.90],
	["lShoulder", "pelvis", 0.72],
	["rShoulder", "pelvis", 0.72],
	["spine", "lShoulder", 0.72],
	["spine", "rShoulder", 0.72],
];

const _tmpV = new THREE.Vector3();
const _tmpA = new THREE.Vector3();
const _tmpB = new THREE.Vector3();
const _tmpCur = new THREE.Vector3();
const _tmpWant = new THREE.Vector3();
const _tmpQ = new THREE.Quaternion();
const _tmpParentQ = new THREE.Quaternion();
const _tmpDeltaQ = new THREE.Quaternion();
const _tmpUp = new THREE.Vector3(0, 1, 0);
const _tmpFwd = new THREE.Vector3();
const _tmpRight = new THREE.Vector3();
const _tmpMat4 = new THREE.Matrix4();
const _tmpRestBasisQ = new THREE.Quaternion();
const _tmpTargetBasisQ = new THREE.Quaternion();
const _tmpVecLerp = new THREE.Vector3();
const _hingeFwd = new THREE.Vector3();
const TABLE_TOP = /^(desk-|conference-table|coffee-table)/;
/** Height of desk and table tops in metres. */
const TOP_Y = 0.75;
/** Fixed solver step: a Verlet velocity is a distance per step, so the step must not follow the frame rate. */
export const STEP = 1 / 180;

function buildOrthonormalBasis(
	pelvis: THREE.Vector3,
	chest: THREE.Vector3,
	lSh: THREE.Vector3,
	rSh: THREE.Vector3,
	outMat: THREE.Matrix4,
): void {
	_tmpUp.copy(chest).sub(pelvis);
	if (_tmpUp.lengthSq() > 1e-5) _tmpUp.normalize();
	else _tmpUp.set(0, 1, 0);
	_tmpRight.copy(lSh).sub(rSh);
	if (_tmpRight.lengthSq() > 1e-5) _tmpRight.normalize();
	else _tmpRight.set(1, 0, 0);
	_tmpFwd.crossVectors(_tmpUp, _tmpRight);
	if (_tmpFwd.lengthSq() > 1e-5) _tmpFwd.normalize();
	else _tmpFwd.set(0, 0, 1);
	_tmpRight.crossVectors(_tmpFwd, _tmpUp).normalize();
	outMat.makeBasis(_tmpRight, _tmpUp, _tmpFwd);
}

export function createRagdollFromActor(
	root: THREE.Object3D,
	bones: Map<string, RagdollBoneEntry>,
	/** World velocity of the body before the hit, in m/s. */
	velocity?: THREE.Vector3,
): RagdollInstance {
	root.updateMatrixWorld(true);
	const pos: THREE.Vector3[] = [];
	const prev: THREE.Vector3[] = [];
	const invMass: number[] = [];

	const fallbackOffset: Record<RagdollNodeName, Vec3> = {
		pelvis: { x: 0, y: 0.94, z: 0 },
		spine: { x: 0, y: 1.12, z: 0 },
		chest: { x: 0, y: 1.32, z: 0 },
		head: { x: 0, y: 1.56, z: 0 },
		lShoulder: { x: 0.19, y: 1.38, z: 0 },
		lElbow: { x: 0.34, y: 1.14, z: 0.04 },
		lHand: { x: 0.38, y: 0.90, z: 0.10 },
		rShoulder: { x: -0.19, y: 1.38, z: 0 },
		rElbow: { x: -0.34, y: 1.14, z: 0.04 },
		rHand: { x: -0.38, y: 0.90, z: 0.10 },
		lKnee: { x: 0.10, y: 0.48, z: 0.03 },
		lFoot: { x: 0.11, y: 0.08, z: 0.02 },
		rKnee: { x: -0.10, y: 0.48, z: 0.03 },
		rFoot: { x: -0.11, y: 0.08, z: 0.02 },
	};

	for (const name of NODE_LIST) {
		const b = getBoneEntry(bones, NODE_TO_BONE[name]);
		const p = new THREE.Vector3();
		if (b) {
			b.bone.getWorldPosition(p);
		} else {
			const f = fallbackOffset[name];
			p.set(f.x, f.y, f.z).applyMatrix4(root.matrixWorld);
		}
		p.y = Math.max(NODE_RADIUS[name] + 0.01, p.y);
		pos.push(p);
		prev.push(velocity ? p.clone().addScaledVector(velocity, -STEP) : p.clone());
		invMass.push(1.0 / MASSES[name]);
	}

	const constraints: Constraint[] = [];
	for (const [aName, bName, stiffness] of BONE_PAIRS) {
		const a = NODE_INDEX[aName];
		const b = NODE_INDEX[bName];
		const dist = Math.max(0.08, pos[a]!.distanceTo(pos[b]!));
		constraints.push({ a, b, rest: dist, stiffness });
	}

	const pairDist = (aName: RagdollNodeName, bName: RagdollNodeName) =>
		Math.max(0.12, pos[NODE_INDEX[aName]]!.distanceTo(pos[NODE_INDEX[bName]]!));
	const limits: LimitConstraint[] = [
		// Prevent head folding back into pelvis
		{ a: NODE_INDEX.head, b: NODE_INDEX.pelvis, minDist: pairDist("head", "pelvis") * 0.62, maxDist: pairDist("head", "pelvis") * 1.08, stiffness: 0.7 },
		// Prevent knees collapsing straight through each other
		{ a: NODE_INDEX.lKnee, b: NODE_INDEX.rKnee, minDist: 0.14, maxDist: 0.92, stiffness: 0.45 },
		{ a: NODE_INDEX.lFoot, b: NODE_INDEX.rFoot, minDist: 0.12, maxDist: 1.05, stiffness: 0.4 },
		// Keep chest & spine upright-ish range and prevent jackknife / pretzel limb collapse
		{ a: NODE_INDEX.chest, b: NODE_INDEX.lKnee, minDist: 0.56, maxDist: 1.25, stiffness: 0.55 },
		{ a: NODE_INDEX.chest, b: NODE_INDEX.rKnee, minDist: 0.56, maxDist: 1.25, stiffness: 0.55 },
		{ a: NODE_INDEX.head, b: NODE_INDEX.lElbow, minDist: 0.28, maxDist: 0.95, stiffness: 0.45 },
		{ a: NODE_INDEX.head, b: NODE_INDEX.rElbow, minDist: 0.28, maxDist: 0.95, stiffness: 0.45 },
		{ a: NODE_INDEX.pelvis, b: NODE_INDEX.lFoot, minDist: 0.42, maxDist: 1.15, stiffness: 0.55 },
		{ a: NODE_INDEX.pelvis, b: NODE_INDEX.rFoot, minDist: 0.42, maxDist: 1.15, stiffness: 0.55 },
		// An elbow folds to about 35 degrees, not to zero
		{ a: NODE_INDEX.lShoulder, b: NODE_INDEX.lHand, minDist: 0.17, maxDist: 0.72, stiffness: 0.6 },
		{ a: NODE_INDEX.rShoulder, b: NODE_INDEX.rHand, minDist: 0.17, maxDist: 0.72, stiffness: 0.6 },
		// Hands and knees do not pass through the trunk
		{ a: NODE_INDEX.spine, b: NODE_INDEX.lHand, minDist: 0.19, maxDist: 1.3, stiffness: 0.5 },
		{ a: NODE_INDEX.spine, b: NODE_INDEX.rHand, minDist: 0.19, maxDist: 1.3, stiffness: 0.5 },
		{ a: NODE_INDEX.lHand, b: NODE_INDEX.rHand, minDist: 0.1, maxDist: 2, stiffness: 0.4 },
	];

	// A seated or crouched body starts inside some of these limits. They begin at the present distance and close
	// slowly; a sudden correction would throw the person into the air.
	for (const lim of limits) {
		const d = pos[lim.a]!.distanceTo(pos[lim.b]!);
		lim.minDist = Math.min(lim.minDist, d);
		lim.maxDist = Math.max(lim.maxDist, d);
	}

	const restPelvisWorldQuat = new THREE.Quaternion();
	const pelvisBone = getBoneEntry(bones, "Bip01 Pelvis");
	if (pelvisBone) pelvisBone.bone.getWorldQuaternion(restPelvisWorldQuat);

	const restPelvisBasisInv = new THREE.Matrix4();
	buildOrthonormalBasis(
		pos[NODE_INDEX.pelvis]!,
		pos[NODE_INDEX.chest]!,
		pos[NODE_INDEX.lShoulder]!,
		pos[NODE_INDEX.rShoulder]!,
		restPelvisBasisInv,
	);
	restPelvisBasisInv.invert();

	return {
		pos,
		prev,
		invMass,
		constraints,
		limits,
		elapsed: 0,
		pending: 0,
		settled: false,
		lastImpactAt: -10,
		impactCount: 0,
		restPelvisToRootOffset: new THREE.Vector3().subVectors(pos[NODE_INDEX.pelvis]!, root.position),
		restPelvisBasisInv,
		restPelvisWorldQuat,
		startQuats: [...bones.values()].map((e) => ({ bone: e.bone, quat: e.bone.quaternion.clone() })),
		posed: false,
		seat: null,
	};
}

/** Momentum in kg m/s that each weapon leaves in the body. A 1 kg bat at 7 m/s that rebounds a little gives about 9; the rest is follow-through of the arms. */
const MOMENTUM = { "bat-light": 11, "bat-heavy": 17, saw: 7, gun: 4, headshot: 5 } as const;

/** Where the push goes: the struck node takes most of it, its neighbours the rest. */
const HIT_SHARE: Record<RagdollHitZone, Array<[RagdollNodeName, number]>> = {
	head: [["head", 0.55], ["chest", 0.45]],
	lShoulder: [["lShoulder", 0.4], ["lElbow", 0.15], ["chest", 0.45]],
	rShoulder: [["rShoulder", 0.4], ["rElbow", 0.15], ["chest", 0.45]],
	chest: [["chest", 0.7], ["spine", 0.3]],
	stomach: [["spine", 0.55], ["pelvis", 0.45]],
	lLeg: [["lKnee", 0.75], ["lFoot", 0.25]],
	rLeg: [["rKnee", 0.75], ["rFoot", 0.25]],
};

/** Push the body at the place of the hit. The fall itself comes from the loss of muscle tone, not from the weapon. */
export function applyRagdollImpulse(
	rd: RagdollInstance,
	hitDirWorld: THREE.Vector3,
	kind: keyof typeof MOMENTUM,
	hitZone: RagdollHitZone = kind === "headshot" ? "head" : "chest",
): void {
	const dir = _tmpV.copy(hitDirWorld).setY(0);
	if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
	dir.normalize();
	rd.settled = false;
	rd.posed = false;
	for (const [name, share] of HIT_SHARE[hitZone]) {
		const i = NODE_INDEX[name];
		// A light node such as the head must not leave the body: 4 m/s is the limit for a push.
		const v = Math.min(4, MOMENTUM[kind] * share * rd.invMass[i]!);
		rd.prev[i]!.addScaledVector(dir, -v * STEP);
	}
	// The knees give way: they go forward and the weight follows them down.
	const face = _tmpA.crossVectors(_tmpB.subVectors(rd.pos[NODE_INDEX.lShoulder]!, rd.pos[NODE_INDEX.rShoulder]!), _tmpUp.set(0, 1, 0)).setY(0);
	if (face.lengthSq() > 1e-5) {
		face.normalize();
		for (const name of ["lKnee", "rKnee"] as const) rd.prev[NODE_INDEX[name]]!.addScaledVector(face, -0.7 * STEP);
	}
}

/**
 * Hinge limit: a knee stays in front of the hip-ankle line and an elbow behind the shoulder-wrist line.
 * The correction moves the joint and both ends by their mass, so it adds no momentum.
 */
function limitHinge(rd: RagdollInstance, top: number, joint: number, end: number, forward: THREE.Vector3, sign: number): void {
	const a = rd.pos[top]!;
	const j = rd.pos[joint]!;
	const b = rd.pos[end]!;
	const d = ((j.x - (a.x + b.x) * 0.5) * forward.x + (j.y - (a.y + b.y) * 0.5) * forward.y + (j.z - (a.z + b.z) * 0.5) * forward.z) * sign;
	if (d >= 0) return;
	const wj = rd.invMass[joint]!;
	const wa = rd.invMass[top]! * 0.5;
	const wb = rd.invMass[end]! * 0.5;
	const k = (-d * 0.4 * sign) / (wj + (wa + wb) * 0.5);
	j.addScaledVector(forward, k * wj);
	a.addScaledVector(forward, -k * wa);
	b.addScaledVector(forward, -k * wb);
}

export function stepRagdoll(
	rd: RagdollInstance,
	dt: number,
	layout: FloorLayout | null,
	onBodyImpact?: (pos: Vec3, impactSpeed: number) => void,
): void {
	if (rd.settled) return;
	const clampedDt = Math.min(0.033, Math.max(0.001, dt));
	rd.elapsed += clampedDt;
	rd.pending += clampedDt;
	const substeps = Math.floor(rd.pending / STEP + 1e-6);
	if (substeps === 0) return;
	const sdt = STEP;
	rd.pending -= substeps * STEP;
	const gravity = -9.81;
	// Muscles and carpet take the last energy out of the body, so it comes to rest instead of creeping.
	const calm = Math.max(0, Math.min(1, (rd.elapsed - 0.9) / 1.2));
	const airDrag = 0.9965 - calm * 0.05;
	// No node may move faster than 11 m/s: a guard for the constraint solver.
	const maxStepDist = 11 * STEP;
	const maxStepDistSq = maxStepDist * maxStepDist;

	let maxSpeedSq = 0;

	for (let step = 0; step < substeps; step++) {
		// 1. Velocity-clamped Verlet integration
		for (let i = 0; i < NODE_LIST.length; i++) {
			const p = rd.pos[i]!;
			const pr = rd.prev[i]!;
			let vx = (p.x - pr.x) * airDrag;
			let vy = (p.y - pr.y) * airDrag;
			let vz = (p.z - pr.z) * airDrag;
			const vSq = vx * vx + vy * vy + vz * vz;
			if (vSq > maxStepDistSq) {
				const k = maxStepDist / Math.sqrt(vSq);
				vx *= k;
				vy *= k;
				vz *= k;
			}
			pr.copy(p);
			p.x += vx;
			p.y += vy + gravity * sdt * sdt;
			p.z += vz;
			const spdSq = (vx * vx + vy * vy + vz * vz) / (sdt * sdt);
			if (spdSq > maxSpeedSq) maxSpeedSq = spdSq;
		}

		// 2. Constraint relaxation (5 PBD iterations)
		buildOrthonormalBasis(rd.pos[NODE_INDEX.pelvis]!, rd.pos[NODE_INDEX.chest]!, rd.pos[NODE_INDEX.lShoulder]!, rd.pos[NODE_INDEX.rShoulder]!, _tmpMat4);
		// The basis points to the back of the body (up x left).
		_hingeFwd.copy(_tmpFwd).negate();
		for (let iter = 0; iter < 7; iter++) {
			limitHinge(rd, NODE_INDEX.pelvis, NODE_INDEX.lKnee, NODE_INDEX.lFoot, _hingeFwd, 1);
			limitHinge(rd, NODE_INDEX.pelvis, NODE_INDEX.rKnee, NODE_INDEX.rFoot, _hingeFwd, 1);
			limitHinge(rd, NODE_INDEX.lShoulder, NODE_INDEX.lElbow, NODE_INDEX.lHand, _hingeFwd, -1);
			limitHinge(rd, NODE_INDEX.rShoulder, NODE_INDEX.rElbow, NODE_INDEX.rHand, _hingeFwd, -1);
			for (const c of rd.constraints) {
				const pa = rd.pos[c.a]!;
				const pb = rd.pos[c.b]!;
				const wa = rd.invMass[c.a]!;
				const wb = rd.invMass[c.b]!;
				const wSum = wa + wb;
				if (wSum <= 1e-6) continue;
				const dx = pb.x - pa.x;
				const dy = pb.y - pa.y;
				const dz = pb.z - pa.z;
				const dist = Math.hypot(dx, dy, dz);
				if (dist < 1e-5) continue;
				const diff = ((dist - c.rest) / dist) * c.stiffness;
				const sa = wa / wSum;
				const sb = wb / wSum;
				pa.x += dx * diff * sa;
				pa.y += dy * diff * sa;
				pa.z += dz * diff * sa;
				pb.x -= dx * diff * sb;
				pb.y -= dy * diff * sb;
				pb.z -= dz * diff * sb;
			}
			for (const lim of rd.limits) {
				const pa = rd.pos[lim.a]!;
				const pb = rd.pos[lim.b]!;
				const dx = pb.x - pa.x;
				const dy = pb.y - pa.y;
				const dz = pb.z - pa.z;
				const dist = Math.hypot(dx, dy, dz);
				if (dist < 1e-5) continue;
				let target = dist;
				if (dist < lim.minDist) target = lim.minDist;
				else if (dist > lim.maxDist) target = lim.maxDist;
				else continue;
				const diff = ((dist - target) / dist) * lim.stiffness;
				const wa = rd.invMass[lim.a]! / (rd.invMass[lim.a]! + rd.invMass[lim.b]!);
				const wb = 1 - wa;
				pa.x += dx * diff * wa;
				pa.y += dy * diff * wa;
				pa.z += dz * diff * wa;
				pb.x -= dx * diff * wb;
				pb.y -= dy * diff * wb;
				pb.z -= dz * diff * wb;
			}
		}

		// 3. Floor & wall/desk collision + progressive carpet friction + impact SFX detection
		const settleFriction = rd.elapsed > 0.65 ? 0.25 : 0.45;
		for (let i = 0; i < NODE_LIST.length; i++) {
			const name = NODE_LIST[i]!;
			const rad = NODE_RADIUS[name];
			const p = rd.pos[i]!;
			const pr = rd.prev[i]!;

			if (p.y < rad) {
				const vy = (p.y - pr.y) / sdt;
				const impactSpd = -vy;
				p.y = rad;
				const bounce = impactSpd > 2.4 ? 0.12 : 0.0;
				pr.y = p.y + impactSpd * bounce * sdt;
				pr.x = p.x - (p.x - pr.x) * settleFriction;
				pr.z = p.z - (p.z - pr.z) * settleFriction;
				if (
					(name === "pelvis" || name === "chest" || name === "head") &&
					impactSpd > 1.8 &&
					rd.impactCount < 2 &&
					rd.elapsed - rd.lastImpactAt > 0.16
				) {
					rd.lastImpactAt = rd.elapsed;
					rd.impactCount++;
					onBodyImpact?.({ x: p.x, y: p.y, z: p.z }, impactSpd);
				}
			}

			if (rd.seat && name === "pelvis") {
				if (Math.hypot(p.x - rd.seat.x, p.z - rd.seat.z) > 0.2) rd.seat = null;
				else if (p.y < rd.seat.y) {
					p.y = rd.seat.y;
					pr.y = p.y;
					pr.x += (p.x - pr.x) * 0.012;
					pr.z += (p.z - pr.z) * 0.012;
				}
			}

			if (layout) {
				// A desk or table is a top on legs: arms and head rest on it, legs go under it. All other boxes are solid.
				let solid: AABB[] | null = null;
				for (const box of layout.colliders) {
					if (p.x < box.minX - 0.3 || p.x > box.maxX + 0.3 || p.z < box.minZ - 0.3 || p.z > box.maxZ + 0.3) continue;
					if (!TABLE_TOP.test(box.label ?? "")) {
						(solid ??= []).push(box);
						continue;
					}
					if (p.x < box.minX || p.x > box.maxX || p.z < box.minZ || p.z > box.maxZ) continue;
					if (pr.y >= TOP_Y - 0.02 && p.y < TOP_Y + rad * 0.6) {
						p.y = TOP_Y + rad * 0.6;
						pr.y = p.y;
						pr.x += (p.x - pr.x) * 0.2;
						pr.z += (p.z - pr.z) * 0.2;
					} else if (pr.y < TOP_Y - 0.02 && p.y > pr.y && p.y > TOP_Y - 0.06) p.y = pr.y;
				}
				if (!solid) continue;
				const safe = resolvePlayerCollision({ x: p.x, y: p.y, z: p.z }, rad + 0.04, solid);
				if (Math.abs(safe.x - p.x) > 1e-4 || Math.abs(safe.z - p.z) > 1e-4) {
					p.x = safe.x;
					p.z = safe.z;
					pr.x = p.x - (p.x - pr.x) * 0.35;
					pr.z = p.z - (p.z - pr.z) * 0.35;
				}
			}
		}
	}

	if ((rd.elapsed > 0.85 && maxSpeedSq < 0.015) || (rd.elapsed > 2.6 && maxSpeedSq < 0.12) || rd.elapsed > 5) {
		rd.settled = true;
	}
}

function aimBoneWorldSegment(
	bone: THREE.Bone,
	childPos: THREE.Vector3,
	childBone: THREE.Bone | null,
	targetWorldPos: THREE.Vector3,
): void {
	const parent = bone.parent;
	if (!parent) return;
	parent.updateMatrixWorld(true);
	bone.getWorldPosition(_tmpA);
	if (childBone) {
		childBone.getWorldPosition(_tmpCur);
	} else {
		_tmpCur.copy(childPos);
	}
	_tmpCur.sub(_tmpA);
	_tmpWant.copy(targetWorldPos).sub(_tmpA);
	if (_tmpCur.lengthSq() < 1e-5 || _tmpWant.lengthSq() < 1e-5) return;
	_tmpCur.normalize();
	_tmpWant.normalize();
	_tmpDeltaQ.setFromUnitVectors(_tmpCur, _tmpWant);
	bone.getWorldQuaternion(_tmpQ);
	_tmpQ.premultiply(_tmpDeltaQ);
	parent.getWorldQuaternion(_tmpParentQ);
	bone.quaternion.copy(_tmpParentQ.invert().multiply(_tmpQ)).normalize();
}

export function applyRagdollToSkeleton(
	rd: RagdollInstance,
	root: THREE.Object3D,
	bones: Map<string, RagdollBoneEntry>,
): void {
	// The rest pose is final: nothing to solve until the next push.
	if (rd.settled && rd.posed) return;
	rd.posed = rd.settled;
	const pelvis = rd.pos[NODE_INDEX.pelvis]!;
	const spine = rd.pos[NODE_INDEX.spine]!;
	const chest = rd.pos[NODE_INDEX.chest]!;
	const lSh = rd.pos[NODE_INDEX.lShoulder]!;
	const rSh = rd.pos[NODE_INDEX.rShoulder]!;

	// Keep root grounded beneath pelvis so contactShadow & raycasts stay flush on the carpet
	root.position.set(pelvis.x, 0, pelvis.z);
	root.rotation.set(0, root.rotation.y, 0);
	root.updateMatrixWorld(true);

	for (const entry of bones.values()) entry.bone.quaternion.copy(entry.restQuat);
	root.updateMatrixWorld(true);

	const bPelvis = getBoneEntry(bones, "Bip01 Pelvis")?.bone;
	if (bPelvis && bPelvis.parent) {
		_tmpB.copy(pelvis);
		bPelvis.parent.worldToLocal(_tmpB);
		bPelvis.position.copy(_tmpB);
		buildOrthonormalBasis(pelvis, chest, lSh, rSh, _tmpMat4);
		_tmpTargetBasisQ.setFromRotationMatrix(_tmpMat4);
		_tmpRestBasisQ.setFromRotationMatrix(rd.restPelvisBasisInv);
		_tmpQ.copy(_tmpTargetBasisQ).multiply(_tmpRestBasisQ).multiply(rd.restPelvisWorldQuat);
		bPelvis.parent.getWorldQuaternion(_tmpParentQ);
		bPelvis.quaternion.copy(_tmpParentQ.invert().multiply(_tmpQ)).normalize();
		root.updateMatrixWorld(true);
	}

	const chain: Array<[string, string | null, RagdollNodeName]> = [
		["Bip01 Spine1", "Bip01 Spine2", "chest"],
		["Bip01 Spine2", "Bip01 Head", "head"],
		["Bip01 L Thigh", "Bip01 L Calf", "lKnee"],
		["Bip01 L Calf", "Bip01 L Foot", "lFoot"],
		["Bip01 R Thigh", "Bip01 R Calf", "rKnee"],
		["Bip01 R Calf", "Bip01 R Foot", "rFoot"],
		["Bip01 L UpperArm", "Bip01 L Forearm", "lElbow"],
		["Bip01 L Forearm", "Bip01 L Hand", "lHand"],
		["Bip01 R UpperArm", "Bip01 R Forearm", "rElbow"],
		["Bip01 R Forearm", "Bip01 R Hand", "rHand"],
	];
	for (const [bName, childName, targetNode] of chain) {
		const b = getBoneEntry(bones, bName)?.bone;
		if (!b) continue;
		const c = childName ? (getBoneEntry(bones, childName)?.bone ?? null) : null;
		const targetPos = targetNode === "chest"
			? _tmpVecLerp.copy(spine).lerp(chest, 0.75)
			: rd.pos[NODE_INDEX[targetNode]]!;
		aimBoneWorldSegment(b, targetPos, c, targetPos);
	}
	const leave = rd.elapsed / 0.16;
	if (leave < 1) {
		const k = 1 - leave * leave * (3 - 2 * leave);
		for (const { bone, quat } of rd.startQuats) if (bone !== bPelvis) bone.quaternion.slerp(quat, k);
	}
	root.updateMatrixWorld(true);
}
