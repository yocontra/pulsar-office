import * as THREE from "three";
import { CHAIR_INV_INERTIA, CHAIR_INV_MASS, CHAIR_SOLIDS, chairMoves, contact, rollChair, tableSolids, touch, type ChairBody, type Solid } from "./ChairBody.ts";
import { resolvePlayerCollision, type AABB, type FloorLayout, type Vec3 } from "./FloorLayout.ts";

/**
 * 14-node articulated Verlet / PBD ragdoll physics tuned for Rocketbox humanoid rigs.
 * Supports hit-location-driven impulse reactions (head whip-back, shoulder spin,
 * chest blowback, stomach jackknife fold, and leg sweep!), 3 substeps × 8 PBD
 * iterations, per-node velocity clamping, anatomical limits, and floor impact SFX
 * callbacks. Whole limbs, not only joints, collide with chairs and desks; a chair
 * is a body of the same solver, so the person and the chair push each other.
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
	/** What the clip pose has on top of the solved pose at the moment of the hit. It fades; the motion of the body itself shows at once. */
	startQuats: Array<{ bone: THREE.Bone; quat: THREE.Quaternion }>;
	/** Chairs that this body can reach. */
	chairs: ChairBody[];
	/** Parts of the desks and tables near the body, found in the first step. */
	tables: Solid[] | null;
	/** Depth that each body sample had at the start: a seated person sinks into the cushion. It fades, so nothing jumps. */
	slack: Float32Array | null;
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
/** Fixed solver step: a Verlet velocity is a distance per step, so the step must not follow the frame rate. */
export const STEP = 1 / 180;
/** The start overlap with the cushion is gone after about 0.4 s. */
const SLACK_FADE = Math.exp(-STEP * 6);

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
	const rawDist = (a: RagdollNodeName, b: RagdollNodeName) => pos[NODE_INDEX[a]]!.distanceTo(pos[NODE_INDEX[b]]!);
	/** Distance of the ends of two segments when the joint between them bends by an angle in degrees. */
	const bent = (l: number, m: number, angle: number) => Math.sqrt(l * l + m * m + 2 * l * m * Math.cos((angle * Math.PI) / 180));
	const limits: LimitConstraint[] = [
		// Prevent head folding back into pelvis
		{ a: NODE_INDEX.head, b: NODE_INDEX.pelvis, minDist: pairDist("head", "pelvis") * 0.62, maxDist: pairDist("head", "pelvis") * 1.08, stiffness: 0.7 },
		// A neck bends 55 degrees from the line of the upper back
		{ a: NODE_INDEX.spine, b: NODE_INDEX.head, minDist: bent(rawDist("spine", "chest"), rawDist("chest", "head"), 55), maxDist: 2, stiffness: 0.7 },
		// A back bends 50 degrees in one place
		{ a: NODE_INDEX.pelvis, b: NODE_INDEX.chest, minDist: bent(rawDist("pelvis", "spine"), rawDist("spine", "chest"), 50), maxDist: 2, stiffness: 0.7 },
		// Prevent knees collapsing straight through each other
		{ a: NODE_INDEX.lKnee, b: NODE_INDEX.rKnee, minDist: 0.14, maxDist: 0.72, stiffness: 0.45 },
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

	const rd: RagdollInstance = {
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
		startQuats: [],
		posed: false,
		chairs: [],
		tables: null,
		slack: null,
	};
	// The solver has 14 points and the clip has every bone. Keep the difference and fade it.
	const start = [...bones.values()].map((e) => ({ bone: e.bone, quat: e.bone.quaternion.clone() }));
	applyRagdollToSkeleton(rd, root, bones);
	for (const s of start) s.quat.premultiply(_tmpQ.copy(s.bone.quaternion).invert());
	rd.startQuats = start;
	rd.posed = false;
	return rd;
}

/** A place on the body: between two joints, or beyond the second one for skull, fingers and soles. */
interface Sample { a: number; b: number; t: number; r: number; side: number; toe: number }
const SAMPLES: Sample[] = [];
const sample = (a: RagdollNodeName, b: RagdollNodeName, t: number, r: number, side = 0, toe = 0) => SAMPLES.push({ a: NODE_INDEX[a], b: NODE_INDEX[b], t, r, side, toe });
/** Half of the distance between the hip joints. */
const HIP = 0.09;
sample("pelvis", "spine", 0, 0.12);
for (const s of [-1, 1]) sample("pelvis", "spine", 0, 0.1, s * HIP);
sample("pelvis", "spine", 0.5, 0.125);
sample("spine", "chest", 0, 0.125);
sample("spine", "chest", 0.5, 0.13);
sample("spine", "chest", 1, 0.13);
sample("chest", "head", 0.5, 0.075);
sample("chest", "head", 1, 0.085);
sample("chest", "head", 1.32, 0.1);
for (const [l, s] of [["l", 1], ["r", -1]] as const) {
	sample("chest", `${l}Shoulder`, 0.5, 0.09);
	sample("chest", `${l}Shoulder`, 1, 0.068);
	for (const t of [0.25, 0.5, 0.75, 1]) sample(`${l}Shoulder`, `${l}Elbow`, t, 0.056 - 0.01 * t);
	for (const t of [0.25, 0.5, 0.75, 1, 1.3]) sample(`${l}Elbow`, `${l}Hand`, t, 0.044 - 0.013 * t);
	for (const t of [0.17, 0.34, 0.5, 0.67, 0.84, 1]) sample("pelvis", `${l}Knee`, t, 0.092 - 0.03 * t, s * HIP * (1 - t));
	for (const t of [0.17, 0.34, 0.5, 0.67, 0.84, 1]) sample(`${l}Knee`, `${l}Foot`, t, 0.06 - 0.014 * t);
	sample(`${l}Knee`, `${l}Foot`, 1.08, 0.036, 0, s * 0.07);
	sample(`${l}Knee`, `${l}Foot`, 1.08, 0.034, 0, s * 0.145);
}
const _side = new THREE.Vector3();
const _toe = [new THREE.Vector3(), new THREE.Vector3()] as const;
const _at = new THREE.Vector3();

const placeSample = (rd: RagdollInstance, s: Sample, out: THREE.Vector3): THREE.Vector3 => {
	out.lerpVectors(rd.pos[s.a]!, rd.pos[s.b]!, s.t);
	if (s.side) out.addScaledVector(_side, s.side);
	if (s.toe) out.addScaledVector(_toe[s.toe > 0 ? 0 : 1], Math.abs(s.toe));
	return out;
};

/** Directions of the hips and the toes for this step, turned the same way as applyRagdollToSkeleton turns the bones. */
function bodyFrame(rd: RagdollInstance): void {
	buildOrthonormalBasis(rd.pos[NODE_INDEX.pelvis]!, rd.pos[NODE_INDEX.chest]!, rd.pos[NODE_INDEX.lShoulder]!, rd.pos[NODE_INDEX.rShoulder]!, _tmpMat4);
	_side.copy(_tmpRight);
	// The basis points to the back of the body (up x left).
	_hingeFwd.copy(_tmpFwd).negate();
	for (const i of [0, 1] as const) {
		const knee = rd.pos[i ? NODE_INDEX.rKnee : NODE_INDEX.lKnee]!, foot = rd.pos[i ? NODE_INDEX.rFoot : NODE_INDEX.lFoot]!;
		const down = _tmpA.copy(_tmpUp).negate(), thigh = _tmpB.copy(knee).sub(rd.pos[NODE_INDEX.pelvis]!).addScaledVector(_side, i ? HIP : -HIP);
		_toe[i].copy(_hingeFwd);
		if (thigh.lengthSq() < 1e-5) continue;
		_tmpQ.setFromUnitVectors(down, thigh.normalize());
		_toe[i].applyQuaternion(_tmpQ);
		const shin = _tmpV.copy(foot).sub(knee);
		if (shin.lengthSq() > 1e-5) _toe[i].applyQuaternion(_tmpQ.setFromUnitVectors(thigh, shin.normalize()));
	}
}

/** Moves a body sample out by the contact of the last touch() and gives the chair its share. */
function pushOut(rd: RagdollInstance, s: Sample, depth: number, chair: ChairBody | null, grip: number): void {
	const { nx, ny, nz } = contact;
	const ka = s.side || s.toe ? (s.toe ? 0 : 1 - s.t) : 1 - s.t;
	const kb = s.toe ? 1 : s.t;
	const wa = rd.invMass[s.a]!, wb = rd.invMass[s.b]!;
	const rx = chair ? _at.x - chair.x : 0, rz = chair ? _at.z - chair.z : 0;
	const arm = rz * nx - rx * nz;
	const free = chair && !chair.fixed;
	const w = wa * ka * ka + wb * kb * kb + (free ? (nx * nx + nz * nz) * CHAIR_INV_MASS + arm * arm * CHAIR_INV_INERTIA : 0);
	const k = depth / w;
	const a = rd.pos[s.a]!, b = rd.pos[s.b]!;
	a.x += nx * k * wa * ka; a.y += ny * k * wa * ka; a.z += nz * k * wa * ka;
	b.x += nx * k * wb * kb; b.y += ny * k * wb * kb; b.z += nz * k * wb * kb;
	if (free) {
		chair.x -= nx * k * CHAIR_INV_MASS;
		chair.z -= nz * k * CHAIR_INV_MASS;
		chair.yaw -= arm * k * CHAIR_INV_INERTIA;
	}
	if (!grip) return;
	for (const [i, share] of [[s.a, Math.abs(ka)], [s.b, Math.abs(kb)]] as const) {
		const p = rd.pos[i]!, pr = rd.prev[i]!, g = grip * Math.min(1, share);
		pr.x += (p.x - pr.x - (chair ? chair.vx * STEP : 0)) * g;
		pr.y += (p.y - pr.y) * g;
		pr.z += (p.z - pr.z - (chair ? chair.vz * STEP : 0)) * g;
	}
}

/** Deepest place of the body in a chair or desk, in metres. With push it also moves the two apart. */
export function solveContacts(rd: RagdollInstance, push: boolean, grip = 0, useSlack = true): number {
	let worst = 0;
	for (let i = 0; i < SAMPLES.length; i++) {
		const s = SAMPLES[i]!;
		const slack = useSlack && rd.slack ? rd.slack[i]! : 0;
		placeSample(rd, s, _at);
		if (push && (s.t > 1 || s.toe) && _at.y < s.r) {
			contact.nx = contact.nz = 0; contact.ny = 1;
			pushOut(rd, s, s.r - _at.y, null, 0);
			placeSample(rd, s, _at);
		}
		for (const c of rd.chairs) {
			const dx = _at.x - c.x, dz = _at.z - c.z;
			if (dx * dx + dz * dz > 0.3 || _at.y > 1.1) continue;
			const cos = Math.cos(c.yaw), sin = Math.sin(c.yaw);
			for (const part of CHAIR_SOLIDS) {
				const lx = (_at.x - c.x) * cos - (_at.z - c.z) * sin, lz = (_at.x - c.x) * sin + (_at.z - c.z) * cos;
				if (!touch(part, lx, _at.y, lz, s.r) || contact.depth <= slack) continue;
				const depth = contact.depth - slack;
				if (depth > worst) worst = depth;
				if (!push) continue;
				const { nx, nz } = contact;
				contact.nx = nx * cos + nz * sin;
				contact.nz = -nx * sin + nz * cos;
				pushOut(rd, s, depth, c, grip);
				placeSample(rd, s, _at);
			}
		}
		if (rd.tables && _at.y < 0.9) for (const part of rd.tables) {
			if (!touch(part, _at.x, _at.y, _at.z, s.r) || contact.depth <= slack) continue;
			const depth = contact.depth - slack;
			if (depth > worst) worst = depth;
			if (!push) continue;
			pushOut(rd, s, depth, null, grip);
			placeSample(rd, s, _at);
		}
	}
	return worst;
}

/** The deepest overlap that each sample has now is allowed at first. */
function measureSlack(rd: RagdollInstance): Float32Array {
	const out = new Float32Array(SAMPLES.length);
	for (let i = 0; i < SAMPLES.length; i++) {
		const s = SAMPLES[i]!;
		placeSample(rd, s, _at);
		for (const c of rd.chairs) {
			const cos = Math.cos(c.yaw), sin = Math.sin(c.yaw), dx = _at.x - c.x, dz = _at.z - c.z;
			for (const part of CHAIR_SOLIDS) if (touch(part, dx * cos - dz * sin, _at.y, dx * sin + dz * cos, s.r)) out[i] = Math.max(out[i]!, contact.depth);
		}
		for (const part of rd.tables ?? []) if (touch(part, _at.x, _at.y, _at.z, s.r)) out[i] = Math.max(out[i]!, contact.depth);
	}
	return out;
}

/** Momentum in kg m/s that each weapon leaves in the body. A 1 kg bat at 7 m/s that rebounds a little gives about 9; the rest is follow-through of the arms. */
const MOMENTUM = { "bat-light": 17, "bat-heavy": 26, saw: 12, gun: 5, headshot: 8 } as const;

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

/** A thigh goes 20 degrees behind the trunk at most. */
function limitHip(rd: RagdollInstance, knee: number, forward: THREE.Vector3): void {
	const a = rd.pos[NODE_INDEX.pelvis]!, k = rd.pos[knee]!;
	const x = k.x - a.x, y = k.y - a.y, z = k.z - a.z;
	const d = x * forward.x + y * forward.y + z * forward.z + 0.34 * Math.hypot(x, y, z);
	if (d >= 0) return;
	const wa = rd.invMass[NODE_INDEX.pelvis]!, wk = rd.invMass[knee]!, push = (-d * 0.4) / (wa + wk);
	k.addScaledVector(forward, push * wk);
	a.addScaledVector(forward, -push * wa);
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
	if (!rd.tables) {
		const hip = rd.pos[NODE_INDEX.pelvis]!;
		rd.tables = (layout?.colliders ?? []).filter((b) => TABLE_TOP.test(b.label ?? "") && hip.x > b.minX - 2.4 && hip.x < b.maxX + 2.4 && hip.z > b.minZ - 2.4 && hip.z < b.maxZ + 2.4).flatMap(tableSolids);
	}
	const mine = rd.chairs.filter((c) => !c.driver || c.driver === rd);
	for (const c of mine) c.driver = rd;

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
		bodyFrame(rd);
		if (rd.slack) for (let i = 0; i < rd.slack.length; i++) rd.slack[i]! *= SLACK_FADE;
		else rd.slack = measureSlack(rd);
		for (const c of mine) rollChair(c, STEP, layout?.colliders ?? null, rd.chairs);
		const chairAt = mine.map((c) => [c.x, c.z, c.yaw] as const);
		for (let iter = 0; iter < 7; iter++) {
			limitHinge(rd, NODE_INDEX.pelvis, NODE_INDEX.lKnee, NODE_INDEX.lFoot, _hingeFwd, 1);
			limitHinge(rd, NODE_INDEX.pelvis, NODE_INDEX.rKnee, NODE_INDEX.rFoot, _hingeFwd, 1);
			limitHinge(rd, NODE_INDEX.lShoulder, NODE_INDEX.lElbow, NODE_INDEX.lHand, _hingeFwd, -1);
			limitHinge(rd, NODE_INDEX.rShoulder, NODE_INDEX.rElbow, NODE_INDEX.rHand, _hingeFwd, -1);
			limitHip(rd, NODE_INDEX.lKnee, _hingeFwd);
			limitHip(rd, NODE_INDEX.rKnee, _hingeFwd);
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
			// Every second pass is enough, and the last one always decides.
			if (iter % 2 === 0) solveContacts(rd, true, iter === 6 ? 0.05 : 0);
		}
		// What the body did to the chair stays in the chair as speed.
		for (const [i, c] of mine.entries()) {
			if (c.fixed) continue;
			const [x, z, yaw] = chairAt[i]!;
			const cap = (v: number, m: number) => Math.max(-m, Math.min(m, v));
			c.vx = cap(c.vx + ((c.x - x) / STEP) * 0.6, 3);
			c.vz = cap(c.vz + ((c.z - z) / STEP) * 0.6, 3);
			c.spin = cap(c.spin + ((c.yaw - yaw) / STEP) * 0.5, 5);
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

			if (layout) {
				// Walls and furniture are solid from floor to ceiling. Desks and tables have parts of their own (tableSolids).
				let solid: AABB[] | null = null;
				for (const box of layout.colliders) {
					if (p.x < box.minX - 0.3 || p.x > box.maxX + 0.3 || p.z < box.minZ - 0.3 || p.z > box.maxZ + 0.3) continue;
					if (!TABLE_TOP.test(box.label ?? "")) (solid ??= []).push(box);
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

	if (rd.elapsed < 4 && mine.some(chairMoves)) return;
	if ((rd.elapsed > 0.85 && maxSpeedSq < 0.015) || (rd.elapsed > 2.6 && maxSpeedSq < 0.12) || rd.elapsed > 5) {
		rd.settled = true;
		for (const c of mine) c.vx = c.vz = c.spin = 0;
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
	const leave = rd.elapsed / 0.3;
	if (leave < 1) {
		const k = 1 - leave * leave * (3 - 2 * leave);
		for (const { bone, quat } of rd.startQuats) if (bone !== bPelvis) bone.quaternion.multiply(_tmpDeltaQ.identity().slerp(quat, k));
	}
	root.updateMatrixWorld(true);
}
