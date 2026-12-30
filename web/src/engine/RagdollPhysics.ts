import * as THREE from "three";
import { resolvePlayerCollision, type FloorLayout, type Vec3 } from "./FloorLayout.ts";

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
	settled: boolean;
	lastImpactAt: number;
	impactCount: number;
	restPelvisToRootOffset: THREE.Vector3;
	restPelvisBasisInv: THREE.Matrix4;
	restPelvisWorldQuat: THREE.Quaternion;
}

const MASSES: Record<RagdollNodeName, number> = {
	pelvis: 1.9,
	spine: 1.5,
	chest: 1.8,
	head: 0.85,
	lShoulder: 0.72,
	lElbow: 0.50,
	lHand: 0.32,
	rShoulder: 0.72,
	rElbow: 0.50,
	rHand: 0.32,
	lKnee: 0.92,
	lFoot: 0.62,
	rKnee: 0.92,
	rFoot: 0.62,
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
		prev.push(p.clone());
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
		{ a: NODE_INDEX.head, b: NODE_INDEX.pelvis, minDist: pairDist("head", "pelvis") * 0.72, maxDist: pairDist("head", "pelvis") * 1.06, stiffness: 0.78 },
		{ a: NODE_INDEX.lKnee, b: NODE_INDEX.rKnee, minDist: 0.14, maxDist: 0.88, stiffness: 0.50 },
		{ a: NODE_INDEX.lFoot, b: NODE_INDEX.rFoot, minDist: 0.12, maxDist: 1.02, stiffness: 0.45 },
		{ a: NODE_INDEX.chest, b: NODE_INDEX.lKnee, minDist: 0.56, maxDist: 1.24, stiffness: 0.58 },
		{ a: NODE_INDEX.chest, b: NODE_INDEX.rKnee, minDist: 0.56, maxDist: 1.24, stiffness: 0.58 },
		{ a: NODE_INDEX.head, b: NODE_INDEX.lElbow, minDist: 0.28, maxDist: 0.94, stiffness: 0.48 },
		{ a: NODE_INDEX.head, b: NODE_INDEX.rElbow, minDist: 0.28, maxDist: 0.94, stiffness: 0.48 },
		{ a: NODE_INDEX.pelvis, b: NODE_INDEX.lFoot, minDist: 0.58, maxDist: 1.14, stiffness: 0.58 },
		{ a: NODE_INDEX.pelvis, b: NODE_INDEX.rFoot, minDist: 0.58, maxDist: 1.14, stiffness: 0.58 },
	];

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
		settled: false,
		lastImpactAt: -10,
		impactCount: 0,
		restPelvisToRootOffset: new THREE.Vector3().subVectors(pos[NODE_INDEX.pelvis]!, root.position),
		restPelvisBasisInv,
		restPelvisWorldQuat,
	};
}

/**
 * Apply anatomically distinct hit-location impulses so shooting someone in the head,
 * shoulder, chest, stomach, or leg produces unmistakably different ragdoll collapses!
 */
export function applyRagdollImpulse(
	rd: RagdollInstance,
	hitDirWorld: THREE.Vector3,
	kind: "bat-light" | "bat-heavy" | "saw" | "gun" | "headshot",
	hitZone: RagdollHitZone = kind === "headshot" ? "head" : "chest",
): void {
	const dir = _tmpV.copy(hitDirWorld);
	dir.y = 0;
	if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
	dir.normalize();
	// Horizontal right-hand perpendicular to shot direction
	const sideX = -dir.z;
	const sideZ = dir.x;
	const power =
		kind === "bat-heavy"
			? 1.35
			: kind === "bat-light"
				? 0.95
				: kind === "headshot"
					? 1.15
					: kind === "gun"
						? 1.05
						: 0.85;

	// Use the solver's substep dt (1/180s -> clamped cleanly via velocity scale)
	const dtRef = 1 / 60;
	const kick = (name: RagdollNodeName, vx: number, vy: number, vz: number) => {
		const i = NODE_INDEX[name];
		const clampedX = Math.max(-10, Math.min(10, vx * power));
		const clampedY = Math.max(-6, Math.min(7, vy * power));
		const clampedZ = Math.max(-10, Math.min(10, vz * power));
		rd.prev[i]!.x -= clampedX * dtRef;
		rd.prev[i]!.y -= clampedY * dtRef;
		rd.prev[i]!.z -= clampedZ * dtRef;
	};
	rd.settled = false;

	switch (hitZone) {
		case "head":
			// Sharp cranial whip-back with upper-body follow-through and buckling knees
			kick("head", dir.x * 8.6 + sideX * 1.4, 2.4, dir.z * 8.6 + sideZ * 1.4);
			kick("chest", dir.x * 4.4 + sideX * 0.7, 1.0, dir.z * 4.4 + sideZ * 0.7);
			kick("spine", dir.x * 2.4, 0.4, dir.z * 2.4);
			kick("lHand", sideX * 1.8, 2.2, sideZ * 1.8);
			kick("rHand", -sideX * 1.8, 2.0, -sideZ * 1.8);
			kick("lKnee", dir.x * 1.2, -0.8, dir.z * 1.2);
			kick("rKnee", dir.x * 1.2, -0.8, dir.z * 1.2);
			break;
		case "lShoulder":
		case "rShoulder": {
			// Asymmetric torque: struck shoulder snaps back while opposite shoulder swings forward
			const s = hitZone === "lShoulder" ? 1 : -1;
			const struck: RagdollNodeName = hitZone === "lShoulder" ? "lShoulder" : "rShoulder";
			const struckEl: RagdollNodeName = hitZone === "lShoulder" ? "lElbow" : "rElbow";
			const struckHand: RagdollNodeName = hitZone === "lShoulder" ? "lHand" : "rHand";
			const opp: RagdollNodeName = hitZone === "lShoulder" ? "rShoulder" : "lShoulder";
			kick(struck, dir.x * 7.8 + sideX * s * 2.8, 1.6, dir.z * 7.8 + sideZ * s * 2.8);
			kick(struckEl, dir.x * 6.5 + sideX * s * 3.2, 2.0, dir.z * 6.5 + sideZ * s * 3.2);
			kick(struckHand, dir.x * 5.2 + sideX * s * 3.5, 2.4, dir.z * 5.2 + sideZ * s * 3.5);
			kick(opp, -dir.x * 2.8 - sideX * s * 1.6, 0.5, -dir.z * 2.8 - sideZ * s * 1.6);
			kick("chest", dir.x * 3.8 + sideX * s * 1.5, 0.8, dir.z * 3.8 + sideZ * s * 1.5);
			kick("head", dir.x * 4.0 + sideX * s * 1.4, 1.1, dir.z * 4.0 + sideZ * s * 1.4);
			break;
		}
		case "stomach":
			// Gut-punch jackknife fold: pelvis/spine driven backward, chest & head pitch forward over impact!
			kick("pelvis", dir.x * 6.2, 1.6, dir.z * 6.2);
			kick("spine", dir.x * 6.8, 1.0, dir.z * 6.8);
			kick("chest", -dir.x * 2.2, -1.2, -dir.z * 2.2);
			kick("head", -dir.x * 3.4, -2.0, -dir.z * 3.4);
			kick("lElbow", dir.x * 2.0 - sideX * 1.4, 0.6, dir.z * 2.0 - sideZ * 1.4);
			kick("rElbow", dir.x * 2.0 + sideX * 1.4, 0.6, dir.z * 2.0 + sideZ * 1.4);
			break;
		case "lLeg":
		case "rLeg": {
			// Leg sweep: struck knee & ankle fly backward/sideways while torso drops and tips over swept side!
			const s = hitZone === "lLeg" ? 1 : -1;
			const knee: RagdollNodeName = hitZone === "lLeg" ? "lKnee" : "rKnee";
			const foot: RagdollNodeName = hitZone === "lLeg" ? "lFoot" : "rFoot";
			const oppKnee: RagdollNodeName = hitZone === "lLeg" ? "rKnee" : "lKnee";
			kick(knee, dir.x * 7.6 + sideX * s * 2.4, 3.0, dir.z * 7.6 + sideZ * s * 2.4);
			kick(foot, dir.x * 8.4 + sideX * s * 2.8, 3.8, dir.z * 8.4 + sideZ * s * 2.8);
			kick(oppKnee, dir.x * 2.2, 0.8, dir.z * 2.2);
			kick("pelvis", dir.x * 3.0 + sideX * s * 1.2, -1.4, dir.z * 3.0 + sideZ * s * 1.2);
			kick("chest", -dir.x * 1.2 - sideX * s * 1.6, -1.8, -dir.z * 1.2 - sideZ * s * 1.6);
			kick("head", -dir.x * 1.6 - sideX * s * 1.8, -2.2, -dir.z * 1.6 - sideZ * s * 1.8);
			kick("lHand", sideX * 2.2, 2.6, sideZ * 2.2);
			kick("rHand", -sideX * 2.2, 2.6, -sideZ * 2.2);
			break;
		}
		default:
			// Center-mass chest blowback with trailing arms & legs
			kick("chest", dir.x * 6.4 + sideX * 1.4, 2.4, dir.z * 6.4 + sideZ * 1.4);
			kick("spine", dir.x * 5.2 + sideX * 0.8, 1.8, dir.z * 5.2 + sideZ * 0.8);
			kick("pelvis", dir.x * 4.0, 1.4, dir.z * 4.0);
			kick("head", dir.x * 4.8 + sideX * 1.0, 2.0, dir.z * 4.8 + sideZ * 1.0);
			kick("lKnee", dir.x * 2.8, 1.2, dir.z * 2.8);
			kick("rKnee", dir.x * 2.8, 1.2, dir.z * 2.8);
			kick("lHand", dir.x * 3.8 + sideX * 1.8, 2.4, dir.z * 3.8 + sideZ * 1.8);
			kick("rHand", dir.x * 3.8 - sideX * 1.6, 2.2, dir.z * 3.8 - sideZ * 1.6);
			break;
	}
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
	const substeps = 3;
	const sdt = clampedDt / substeps;
	const gravity = -14.8;
	const airDrag = 0.990;
	// Maximum safe per-substep displacement (~11 m/s) prevents constraint explosions
	const maxStepDist = 11.0 * sdt;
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

		// 2. PBD constraint relaxation (8 iterations -> rock-solid limb lengths & silhouettes)
		for (let iter = 0; iter < 8; iter++) {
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
				pa.x += dx * diff * 0.5;
				pa.y += dy * diff * 0.5;
				pa.z += dz * diff * 0.5;
				pb.x -= dx * diff * 0.5;
				pb.y -= dy * diff * 0.5;
				pb.z -= dz * diff * 0.5;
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

			if (layout) {
				const safe = resolvePlayerCollision({ x: p.x, y: p.y, z: p.z }, rad + 0.04, layout.colliders);
				if (Math.abs(safe.x - p.x) > 1e-4 || Math.abs(safe.z - p.z) > 1e-4) {
					p.x = safe.x;
					p.z = safe.z;
					pr.x = p.x - (p.x - pr.x) * 0.35;
					pr.z = p.z - (p.z - pr.z) * 0.35;
				}
			}
		}
	}

	if (rd.elapsed > 0.90 && maxSpeedSq < 0.012) {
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
	root.updateMatrixWorld(true);
}
