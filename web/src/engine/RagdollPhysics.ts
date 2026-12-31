import type * as Rapier from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { CHAIR_INV_INERTIA, CHAIR_INV_MASS, CHAIR_SOLIDS, chairMoves, rollChair, tableSolids, type ChairBody, type Solid } from "./ChairBody.ts";
import type { AABB, FloorLayout, Vec3 } from "./FloorLayout.ts";

/**
 * Ragdolls on the Rapier physics library. One small world holds only the people who are down, the chairs that they
 * can reach and the furniture near them. Each person is 16 rigid bodies with limited joints.
 *
 * Every body starts without rotation, in the pose of the hit. So the rotation of a body is at all times the turn of
 * its bone since the hit, and the skeleton gets rotations only: no bone changes its length.
 */
export type RagdollHitZone = "head" | "chest" | "stomach" | "lShoulder" | "rShoulder" | "lLeg" | "rLeg";

type Side = "l" | "r";
export type RagdollPart =
	| "pelvis" | "belly" | "chest" | "head"
	| `${Side}UpperArm` | `${Side}Forearm` | `${Side}Hand` | `${Side}Thigh` | `${Side}Shin` | `${Side}Foot`;

export interface RagdollBoneEntry {
	bone: THREE.Bone;
	restQuat: THREE.Quaternion;
	restPos?: THREE.Vector3;
}

/** Parents first. `Bip01 Spine` is not here: it carries the thighs, so it stays locked to the pelvis. */
const PARTS: ReadonlyArray<{ name: RagdollPart; bone: string; parent: RagdollPart | null; mass: number }> = [
	{ name: "pelvis", bone: "Bip01 Pelvis", parent: null, mass: 11 },
	{ name: "belly", bone: "Bip01 Spine1", parent: "pelvis", mass: 9 },
	{ name: "chest", bone: "Bip01 Spine2", parent: "belly", mass: 17 },
	{ name: "head", bone: "Bip01 Head", parent: "chest", mass: 5 },
	...(["l", "r"] as const).flatMap((s) => {
		const S = s.toUpperCase();
		return [
			{ name: `${s}UpperArm`, bone: `Bip01 ${S} UpperArm`, parent: "chest", mass: 2.2 },
			{ name: `${s}Forearm`, bone: `Bip01 ${S} Forearm`, parent: `${s}UpperArm`, mass: 1.4 },
			{ name: `${s}Hand`, bone: `Bip01 ${S} Hand`, parent: `${s}Forearm`, mass: 0.6 },
			{ name: `${s}Thigh`, bone: `Bip01 ${S} Thigh`, parent: "pelvis", mass: 7.5 },
			{ name: `${s}Shin`, bone: `Bip01 ${S} Calf`, parent: `${s}Thigh`, mass: 3.7 },
			{ name: `${s}Foot`, bone: `Bip01 ${S} Foot`, parent: `${s}Shin`, mass: 1.1 },
		] as const;
	}),
];
const INDEX = Object.fromEntries(PARTS.map((p, i) => [p.name, i])) as Record<RagdollPart, number>;

/** Fixed step of the world in seconds. */
export const STEP = 1 / 120;
const DEG = Math.PI / 180;
const TABLE_TOP = /^(desk-|conference-table|coffee-table)/;
/** Furniture farther away than this cannot be reached by a fall. */
const REACH = 2.4;

/** Limits in degrees about the side axis (x), the long axis (y) and the front axis (z) of a joint. */
type Limits = readonly [readonly [number, number], readonly [number, number], readonly [number, number]];

interface Push { dir: THREE.Vector3; kind: keyof typeof MOMENTUM; zone: RagdollHitZone }

export interface RagdollInstance {
	/** The physics parts, in the order of PARTS. Null until Rapier is loaded. */
	bodies: Rapier.RigidBody[] | null;
	/** Pose of each part at the last two steps, for the interpolation. */
	pos: THREE.Vector3[];
	quat: THREE.Quaternion[];
	prevPos: THREE.Vector3[];
	prevQuat: THREE.Quaternion[];
	elapsed: number;
	/** Seconds without a physics world. */
	waited: number;
	settled: boolean;
	lastImpactAt: number;
	impactCount: number;
	/** Chairs that this body can reach. */
	chairs: ChairBody[];
	root: THREE.Object3D;
	parts: PartPose[];
	/** Pose of every bone at the hit. Bones without a body keep it. */
	held: Array<{ bone: THREE.Bone; quat: THREE.Quaternion }>;
	velocity: THREE.Vector3;
	/** Pushes that came before Rapier was ready. */
	waiting: Push[];
	/** How far this person has asked the world to go, in world time. */
	clock: number;
	/** World advance in which this person was last alive; one that nobody steps any more is removed. */
	seen: number;
	/** Seconds without real motion. */
	still: number;
	layout: FloorLayout | null;
	posed: boolean;
	/** Direction in which the last push takes the balance. */
	lean: THREE.Vector3;
	/** Sets the brake of all joints: strong at the hit, weak when the muscles are off. */
	setTone: ((k: number, buckle: boolean) => void) | null;
	/** Side to which a kneeling body rolls: 1 left, -1 right, 0 not chosen yet. */
	rollSide: number;
	/** The person stood inside a chair when the fall began. The chair then pushes the legs out slowly. */
	inChair: boolean;
	onImpact: ((pos: Vec3, impactSpeed: number) => void) | undefined;
}

/** What the skeleton gives at the hit, in world space. */
interface PartPose {
	bone: THREE.Bone | null;
	at: THREE.Vector3;
	world: THREE.Quaternion;
	/** World rotation of the parent bone, inverted. */
	parentInv: THREE.Quaternion;
}

const getBone = (bones: Map<string, RagdollBoneEntry>, name: string): THREE.Bone | null =>
	(bones.get(name) ?? bones.get(name.replace(/[\s_]+/g, "_").toLowerCase()))?.bone ?? null;

// ---------------------------------------------------------------------------------------------- the world

interface ChairMirror { chair: ChairBody; body: Rapier.RigidBody; parts: Rapier.Collider[]; /** How far the seat is pressed down and the back is pressed back, in metres. */ sink: number; lean: number; /** Seconds in which the kick of the legs still drives the chair. */ kick: number }
interface World {
	R: typeof Rapier;
	w: Rapier.World;
	time: number;
	advances: number;
	dolls: Set<RagdollInstance>;
	statics: Map<AABB, Rapier.Collider[]>;
	chairs: Map<ChairBody, ChairMirror>;
}
let world: World | null = null;
let loading: Promise<void> | null = null;
let loadTries = 0;

let rapier: Promise<typeof Rapier> | null = null;
/** The physics library, loaded once for people and for rubble. A failed load can be tried again. */
export function loadRapier(): Promise<typeof Rapier> {
	return (rapier ??= import("@dimforge/rapier3d-compat").then(async (mod) => {
		const R = (mod.default ?? mod) as typeof Rapier;
		await R.init();
		return R;
	}).catch((e) => { rapier = null; throw e; }));
}

/** Loads Rapier in its own chunk. People who are hit before it is ready hold their pose and fall when it is. */
export function loadRagdollPhysics(): Promise<void> {
	return (loading ??= (async () => {
		loadTries++;
		const R = await loadRapier();
		const w = new R.World({ x: 0, y: -9.81, z: 0 });
		w.timestep = STEP;
		w.integrationParameters.numSolverIterations = 10;
		w.integrationParameters.contact_natural_frequency = 55;
		const floor = R.ColliderDesc.cuboid(500, 0.5, 500).setTranslation(0, -0.5, 0).setFriction(0.9).setCollisionGroups(SOLID);
		w.createCollider(floor);
		world = { R, w, time: 0, advances: 0, dolls: new Set(), statics: new Map(), chairs: new Map() };
	})().catch((e) => {
		loading = null;
		console.warn("ragdoll physics did not load", e);
	}));
}

/** The world for other rigid things (props/Rubble.ts), so that people fall over debris and debris falls on people. Null until it is loaded. */
export const sharedWorld = (): { R: typeof Rapier; w: Rapier.World; readonly time: number } | null => world;
/** Takes the shared world forward to `clock`, unless a falling person already did. */
export function stepShared(clock: number): void {
	const wd = world;
	if (!wd) return;
	while (wd.time + STEP <= clock + 1e-6) { wd.advances++; stepWorld(wd); }
}
/** A hull around points (x, y, z, ...). The library cannot make one from points in a plane or a line, and it throws only later; then a box takes its place. */
export function hullShape(R: typeof Rapier, points: Float32Array): Rapier.ColliderDesc {
	const hull = R.ColliderDesc.convexHull(points), raw = hull?.shape.intoRaw() as { free(): void } | undefined;
	if (hull && raw) { raw.free(); return hull; }
	const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
	points.forEach((v, i) => { const k = i % 3; if (v < lo[k]!) lo[k] = v; if (v > hi[k]!) hi[k] = v; });
	const half = (k: number) => Math.max(0.01, (hi[k]! - lo[k]!) / 2 || 0), mid = (k: number) => (points.length ? (hi[k]! + lo[k]!) / 2 : 0);
	return R.ColliderDesc.cuboid(half(0), half(1), half(2)).setTranslation(mid(0), mid(1), mid(2));
}
/** Debris meets the floor, furniture, people and other debris. */
export const DEBRIS = 0x0003_000f;
/** Walls and furniture around moving debris. A door frame stands around the end of a wall, so its parts do not feel them. */
export const DEBRIS_WALLS = 0x0008_0003, DEBRIS_FREE = 0x0003_0007;
/** What is left of a piece of furniture from the plan. The plan itself never learns that something broke. */
let standing: (b: AABB) => readonly AABB[] = (b) => [b];
export function setStanding(f: ((b: AABB) => readonly AABB[]) | null): void { standing = f ?? ((b) => [b]); }

/** Membership in the high half, filter in the low half. */
const PEOPLE = 0x0001_0007, SOLID = 0x0002_0001, CHAIR = 0x0004_0001;

// ------------------------------------------------------------------------------------------ build a person

const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const axisOf = (q: THREE.Quaternion, a: THREE.Vector3) => a.clone().applyQuaternion(q);
/** A frame with its y axis on `up` and its x axis as near to `side` as possible. */
function frame(side: THREE.Vector3, up: THREE.Vector3): THREE.Quaternion {
	const y = up.clone().normalize(), z = new THREE.Vector3().crossVectors(side, y).normalize(), x = new THREE.Vector3().crossVectors(y, z);
	return new THREE.Quaternion().setFromRotationMatrix(_m.makeBasis(x, y, z));
}
/** Frame of a trunk bone. In this rig its local x goes up, y to the front and z to the left. */
const trunkFrame = (q: THREE.Quaternion) => frame(axisOf(q, Z), axisOf(q, X));

export function createRagdollFromActor(
	root: THREE.Object3D,
	bones: Map<string, RagdollBoneEntry>,
	/** World velocity of the body before the hit, in m/s. */
	velocity?: THREE.Vector3,
): RagdollInstance {
	root.updateMatrixWorld(true);
	const parts = PARTS.map(({ bone: name }): PartPose => {
		const bone = getBone(bones, name);
		return {
			bone,
			at: bone ? bone.getWorldPosition(new THREE.Vector3()) : root.position.clone().setY(1),
			world: bone ? bone.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion(),
			parentInv: bone?.parent ? bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert() : new THREE.Quaternion(),
		};
	});
	const rd: RagdollInstance = {
		bodies: null,
		pos: parts.map((p) => p.at.clone()),
		quat: parts.map(() => new THREE.Quaternion()),
		prevPos: parts.map((p) => p.at.clone()),
		prevQuat: parts.map(() => new THREE.Quaternion()),
		elapsed: 0,
		settled: false, waited: 0,
		lastImpactAt: -10,
		impactCount: 0,
		chairs: [],
		root,
		parts,
		held: [...bones.values()].map((e) => ({ bone: e.bone, quat: e.bone.quaternion.clone() })),
		velocity: velocity?.clone() ?? new THREE.Vector3(),
		waiting: [],
		clock: 0,
		seen: 0,
		still: 0,
		layout: null,
		posed: false,
		lean: new THREE.Vector3(),
		setTone: null,
		rollSide: 0,
		inChair: false,
		onImpact: undefined,
	};
	// A person has one body: a new fall replaces the old one.
	if (world) for (const old of world.dolls) if (old.root === root) removeDoll(world, old);
	return rd;
}

function build(wd: World, rd: RagdollInstance): void {
	const { R, w } = wd;
	const P = (n: RagdollPart) => rd.parts[INDEX[n]]!;
	/** Size of this person against the 1.78 m of the base model. */
	const size = THREE.MathUtils.clamp(P("lThigh").at.distanceTo(P("lShin").at) / 0.4, 0.8, 1.2);
	const bodies = PARTS.map((_, i) => {
		const at = rd.parts[i]!.at, v = rd.velocity;
		return w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(at.x, at.y, at.z).setLinvel(v.x, v.y, v.z).setCcdEnabled(true).setAngularDamping(0.6).setLinearDamping(0.05).setCanSleep(false));
	});
	rd.bodies = bodies;

	const shape = (name: RagdollPart, desc: Rapier.ColliderDesc, center: THREE.Vector3, q: THREE.Quaternion) => {
		const at = P(name).at;
		w.createCollider(desc.setTranslation(center.x - at.x, center.y - at.y, center.z - at.z).setRotation(q)
			.setMass(PARTS[INDEX[name]]!.mass).setFriction(0.7).setRestitution(0.02).setCollisionGroups(PEOPLE), bodies[INDEX[name]]!);
	};
	/** A capsule along `axis` between two distances from `from`, its round ends included. */
	const capsule = (name: RagdollPart, from: THREE.Vector3, axis: THREE.Vector3, a: number, b: number, r: number) => {
		const dir = axis.clone().normalize();
		shape(name, R.ColliderDesc.capsule(Math.max(0.005, (b - a) / 2 - r), r), from.clone().addScaledVector(dir, (a + b) / 2), new THREE.Quaternion().setFromUnitVectors(Y, dir));
	};

	const pelvisF = trunkFrame(P("pelvis").world), bellyF = trunkFrame(P("belly").world), chestF = trunkFrame(P("chest").world), headF = trunkFrame(P("head").world);
	const hips = P("lThigh").at.clone().add(P("rThigh").at).multiplyScalar(0.5);
	capsule("pelvis", hips.clone().addScaledVector(axisOf(pelvisF, Y), 0.015 * size), axisOf(pelvisF, X), -0.17 * size, 0.17 * size, 0.105 * size);
	const waist = P("belly").at.clone().lerp(P("chest").at, 0.5);
	capsule("belly", waist, axisOf(bellyF, X), -0.16 * size, 0.16 * size, 0.105 * size);
	const ribs = P("chest").at.clone().addScaledVector(axisOf(chestF, Y), 0.09 * size).addScaledVector(axisOf(chestF, Z), 0.01 * size);
	shape("chest", R.ColliderDesc.roundCuboid(0.105 * size, 0.08 * size, 0.055 * size, 0.055 * size), ribs, chestF);
	capsule("head", P("head").at.clone().addScaledVector(axisOf(headF, Z), 0.025 * size), axisOf(headF, Y), -0.02 * size, 0.2 * size, 0.095 * size);

	const brakes: Array<(k: number, buckle: boolean) => void> = [];
	rd.setTone = (k, buckle) => { for (const b of brakes) b(k, buckle); };
	const joint = (child: RagdollPart, fParent: THREE.Quaternion, fChild: THREE.Quaternion, limits: Limits, tone: number, hinge = false) => {
		const ci = INDEX[child], pi = INDEX[PARTS[ci]!.parent!];
		const at = rd.parts[ci]!.at, from = rd.parts[pi]!.at;
		// The zero of a limit is the middle of its range: the joint then never comes near a half turn.
		const mid = _q2.setFromEuler(new THREE.Euler(...(limits.map(([a, b]) => ((a + b) / 2) * DEG) as [number, number, number]), "XZY"));
		const f1 = fParent.clone().multiply(mid);
		const now = f1.clone().invert().multiply(fChild);
		if (now.w < 0) now.set(-now.x, -now.y, -now.z, -now.w);
		const mask = hinge ? 0b110111 : 0b000111;
		const data = R.JointData.generic({ x: at.x - from.x, y: at.y - from.y, z: at.z - from.z }, { x: 0, y: 0, z: 0 }, X, mask as Rapier.JointAxesMask);
		const j = w.createImpulseJoint(data, bodies[pi]!, bodies[ci]!, true);
		j.setFrameX1(f1);
		j.setFrameX2(fChild);
		j.setContactsEnabled(false);
		// Rapier limits all axes of a joint, but its public API offers this only for hinges.
		const raw = (j as unknown as { rawSet: { jointSetLimits(h: number, axis: number, min: number, max: number): void; jointConfigureMotorVelocity(h: number, axis: number, v: number, f: number): void } }).rawSet;
		for (const [k, c] of [now.x, now.y, now.z].entries()) {
			if (hinge && k) break;
			const half = ((limits[k]![1] - limits[k]![0]) / 2) * DEG, is = 2 * Math.asin(THREE.MathUtils.clamp(c, -1, 1));
			// A pose that is already past a limit starts there: a correction would throw the person into the air.
			raw.jointSetLimits(j.handle, 3 + k, Math.min(-half, is - 0.01), Math.max(half, is + 0.01));
			// Muscles without tension still brake a joint.
			raw.jointConfigureMotorVelocity(j.handle, 3 + k, 0, tone);
			const knee = child.endsWith("Shin");
			brakes.push((f, buckle) => knee && buckle ? raw.jointConfigureMotorVelocity(j.handle, 3, 5, 22) : raw.jointConfigureMotorVelocity(j.handle, 3 + k, 0, tone * f));
		}
	};
	const at = (n: RagdollPart) => P(n).at;
	const spine: Limits = [[-14, 28], [-14, 14], [-14, 14]];
	joint("belly", trunkFrame(P("pelvis").world), bellyF, spine, 3);
	joint("chest", bellyF, chestF, spine, 3);
	joint("head", chestF, headF, [[-35, 38], [-45, 45], [-28, 28]], 1);

	const down = axisOf(chestF, Y).negate(), left = axisOf(chestF, X), front = axisOf(chestF, Z);
	for (const s of ["l", "r"] as const) {
		const out = s === "l" ? 1 : -1;
		// Arms. The elbow axis comes from its bend; a straight arm has the hinge axis of the rig.
		const upper = at(`${s}Forearm`).clone().sub(at(`${s}UpperArm`)), fore = at(`${s}Hand`).clone().sub(at(`${s}Forearm`));
		const elbow = new THREE.Vector3().crossVectors(upper, fore);
		if (elbow.length() < 0.2 * upper.length() * fore.length()) {
			const rig = axisOf(P(`${s}UpperArm`).world, Z);
			elbow.copy(rig).multiplyScalar(rig.dot(elbow.lengthSq() > 1e-6 ? elbow : left.clone().negate()) < 0 ? -1 : 1);
		}
		const upperF = frame(elbow.clone().negate(), upper.clone().negate());
		const reach = down.clone().multiplyScalar(0.75).addScaledVector(left, out * 0.45).addScaledVector(front, 0.45).normalize();
		const shoulderF = new THREE.Quaternion().setFromUnitVectors(down, reach).multiply(chestF);
		joint(`${s}UpperArm`, shoulderF, upperF, [[-75, 75], [-50, 50], [-70, 70]], 0.6);
		const foreF = frame(elbow.clone().negate(), fore.clone().negate());
		joint(`${s}Forearm`, upperF, foreF, [[-140, -3], [0, 0], [0, 0]], 0.35, true);
		joint(`${s}Hand`, foreF, foreF, [[-35, 35], [-25, 25], [-25, 25]], 0.12);
		capsule(`${s}UpperArm`, at(`${s}UpperArm`), upper, -0.045, upper.length() + 0.02, 0.054 * size);
		capsule(`${s}Forearm`, at(`${s}Forearm`), fore, -0.02, fore.length() + 0.02, 0.041 * size);
		const hand = axisOf(P(`${s}Hand`).world, X);
		capsule(`${s}Hand`, at(`${s}Hand`), hand, 0, 0.16 * size, 0.026 * size);

		// Legs. The rig bends a knee about the local z of the thigh.
		const thigh = at(`${s}Shin`).clone().sub(at(`${s}Thigh`)), shin = at(`${s}Foot`).clone().sub(at(`${s}Shin`));
		const knee = new THREE.Vector3().crossVectors(thigh, shin);
		if (knee.length() < 0.2 * thigh.length() * shin.length()) {
			knee.copy(axisOf(P(`${s}Thigh`).world, Z));
			if (knee.dot(axisOf(pelvisF, X)) < 0) knee.negate();
		}
		const thighF = frame(knee, thigh.clone().negate()), shinF = frame(knee, shin.clone().negate());
		joint(`${s}Thigh`, pelvisF, thighF, [[-115, 12], [-30, 30], s === "l" ? [-12, 42] : [-42, 12]], 2.5);
		joint(`${s}Shin`, thighF, shinF, [[2, 135], [0, 0], [0, 0]], 1.4, true);
		joint(`${s}Foot`, shinF, shinF, [[-22, 28], [-8, 8], [-12, 12]], 0.4);
		capsule(`${s}Thigh`, at(`${s}Thigh`), thigh, 0.02, thigh.length() + 0.03, 0.072 * size);
		capsule(`${s}Shin`, at(`${s}Shin`), shin, -0.03, shin.length() + 0.035, 0.052 * size);
		// In this rig the local x of a foot goes down to the sole and y to the toes.
		const footQ = P(`${s}Foot`).world, sole = axisOf(footQ, X), toe = axisOf(footQ, Y);
		shape(`${s}Foot`, R.ColliderDesc.roundCuboid(0.025 * size, 0.018 * size, 0.105 * size, 0.018 * size),
			at(`${s}Foot`).clone().addScaledVector(sole, 0.058 * size).addScaledVector(toe, 0.065 * size), frame(axisOf(footQ, Z), sole.clone().negate()));
	}
	wd.dolls.add(rd);
	rd.clock = wd.time;
	rd.seen = wd.advances;
	for (const c of rd.chairs) mirrorChair(wd, rd, c);
	addStatics(wd, rd);
	for (const p of rd.waiting.splice(0)) push(rd, p);
}

/** Takes a person out of the physics at once. Without this call it happens soon after the last stepRagdoll. */
export function disposeRagdoll(rd: RagdollInstance): void {
	if (world && rd.bodies) removeDoll(world, rd);
}

function removeDoll(wd: World, rd: RagdollInstance): void {
	for (const b of rd.bodies ?? []) wd.w.removeRigidBody(b);
	rd.bodies = null;
	wd.dolls.delete(rd);
	for (const [c, m] of wd.chairs) {
		if ([...wd.dolls].some((d) => d.chairs.includes(c))) continue;
		wd.w.removeRigidBody(m.body);
		wd.chairs.delete(c);
	}
	if (wd.dolls.size) return;
	for (const list of wd.statics.values()) for (const c of list) wd.w.removeCollider(c, false);
	wd.statics.clear();
}

// ----------------------------------------------------------------------------------- furniture and chairs

function addStatics(wd: World, rd: RagdollInstance): void {
	const at = rd.pos[0]!, { R, w } = wd;
	const near = (rd.layout?.colliders ?? []).flatMap((b) => standing(b)).filter((b) => at.x > b.minX - REACH && at.x < b.maxX + REACH && at.z > b.minZ - REACH && at.z < b.maxZ + REACH);
	for (const b of near) {
		if (wd.statics.has(b)) continue;
		// Walls and cupboards are solid from floor to ceiling. Desks and tables have parts of their own.
		const solids: Solid[] = TABLE_TOP.test(b.label ?? "") ? tableSolids(b) : [{ ...b, minY: 0, maxY: 3 }];
		wd.statics.set(b, solids.map((s) => w.createCollider(solidShape(R, s).setTranslation((s.minX + s.maxX) / 2, (s.minY + s.maxY) / 2, (s.minZ + s.maxZ) / 2).setFriction(0.5).setCollisionGroups(SOLID))));
	}
}

const solidShape = (R: typeof Rapier, s: Solid) => s.r === undefined
	? R.ColliderDesc.cuboid(Math.max(0.005, (s.maxX - s.minX) / 2), (s.maxY - s.minY) / 2, Math.max(0.005, (s.maxZ - s.minZ) / 2))
	: R.ColliderDesc.cylinder((s.maxY - s.minY) / 2, s.r);

function mirrorChair(wd: World, rd: RagdollInstance, chair: ChairBody): void {
	const hip = rd.parts[0]!.at;
	if (hip.y > 0.7 && Math.hypot(hip.x - chair.x, hip.z - chair.z) < 0.42) rd.inChair = true;
	if (wd.chairs.has(chair)) return;
	const { R, w } = wd;
	const free = !chair.fixed;
	const desc = !free ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.dynamic().enabledTranslations(true, false, true).enabledRotations(false, true, false).setCanSleep(false);
	const body = w.createRigidBody(desc);
	const parts = CHAIR_SOLIDS.map((s) => w.createCollider(solidShape(R, s).setTranslation((s.minX + s.maxX) / 2, (s.minY + s.maxY) / 2, (s.minZ + s.maxZ) / 2)
		.setDensity(0).setFriction(0.15).setCollisionGroups(CHAIR), body));
	const m: ChairMirror = { chair, body, parts, sink: 0, lean: 0, kick: Math.hypot(chair.vx, chair.vz) > 1 ? 0.45 : 0 };
	// A seated person presses the cushion and the back. The chair starts pressed and swells back, so nobody is thrown off.
	for (const name of ["pelvis", "lThigh", "rThigh", "belly", "chest"] as const) {
		const p = _v.copy(rd.parts[INDEX[name]]!.at).sub(_v2.set(chair.x, 0, chair.z)).applyAxisAngle(Y, -chair.yaw);
		if (Math.abs(p.x) > 0.3 || p.z < -0.35 || p.z > 0.3 || p.y > 1) continue;
		if (p.y < 0.75) m.sink = Math.max(m.sink, CHAIR_SOLIDS[0]!.maxY - (p.y - 0.12));
		else m.lean = Math.max(m.lean, CHAIR_SOLIDS[1]!.maxZ - (p.z - 0.13));
		if (name === "pelvis" && p.y < 0.75) m.lean = Math.max(m.lean, CHAIR_SOLIDS[1]!.maxZ - (p.z - 0.12));
	}
	m.sink = Math.min(m.sink, 0.11);
	m.lean = Math.min(m.lean, 0.15);
	wd.chairs.set(chair, m);
	if (free) weighChair(m);
	pressChair(m);
	placeChair(m);
}

/** While the kick acts, the person cannot hold the chair back: it leaves from under the body. */
function weighChair(m: ChairMirror): void {
	const k = m.kick > 0 ? 15 : 1, i = k / CHAIR_INV_INERTIA;
	m.body.setAdditionalMassProperties(k / CHAIR_INV_MASS, { x: 0, y: 0, z: 0 }, { x: i, y: i, z: i }, { x: 0, y: 0, z: 0, w: 1 }, true);
}

function pressChair(m: ChairMirror): void {
	for (const i of [0, 1, 2]) {
		const s = CHAIR_SOLIDS[i]!, y = (s.minY + s.maxY) / 2 - (i ? 0 : m.sink), z = (s.minZ + s.maxZ) / 2 - (i ? m.lean : 0);
		m.parts[i]!.setTranslationWrtParent({ x: (s.minX + s.maxX) / 2, y, z });
	}
}

function placeChair({ chair: c, body }: ChairMirror): void {
	body.setTranslation({ x: c.x, y: 0, z: c.z }, true);
	body.setRotation(_q.setFromAxisAngle(Y, c.yaw), true);
	if (c.fixed) return;
	body.setLinvel({ x: c.vx, y: 0, z: c.vz }, true);
	body.setAngvel({ x: 0, y: c.spin, z: 0 }, true);
}

// ------------------------------------------------------------------------------------------------ pushes

/** Momentum in kg m/s that each weapon leaves in the body. A 1 kg bat at 7 m/s that rebounds a little gives about 9; the rest is follow-through of the arms. */
const MOMENTUM = { "bat-light": 24, "bat-heavy": 38, saw: 18, gun: 9, headshot: 12 } as const;

/** Where the push goes. The struck part takes most of it; the second name is the joint at which it acts. */
const HIT_SHARE: Record<RagdollHitZone, ReadonlyArray<readonly [RagdollPart, RagdollPart, number]>> = {
	head: [["head", "head", 0.4], ["chest", "head", 0.6]],
	lShoulder: [["lUpperArm", "lUpperArm", 0.25], ["chest", "lUpperArm", 0.75]],
	rShoulder: [["rUpperArm", "rUpperArm", 0.25], ["chest", "rUpperArm", 0.75]],
	chest: [["chest", "chest", 0.75], ["belly", "belly", 0.25]],
	stomach: [["belly", "belly", 0.5], ["pelvis", "pelvis", 0.5]],
	lLeg: [["lThigh", "lShin", 0.5], ["lShin", "lShin", 0.5]],
	rLeg: [["rThigh", "rShin", 0.5], ["rShin", "rShin", 0.5]],
};

/** Push the body at the place of the hit. The fall itself comes from the loss of muscle tone, not from the weapon. */
export function applyRagdollImpulse(
	rd: RagdollInstance,
	hitDirWorld: THREE.Vector3,
	kind: keyof typeof MOMENTUM,
	hitZone: RagdollHitZone = kind === "headshot" ? "head" : "chest",
): void {
	const dir = hitDirWorld.clone().setY(0);
	if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
	const p: Push = { dir: dir.normalize(), kind, zone: hitZone };
	rd.posed = false;
	if (rd.bodies) push(rd, p);
	else rd.waiting.push(p);
}

function push(rd: RagdollInstance, { dir, kind, zone }: Push): void {
	const bodies = rd.bodies!, R = world!.R;
	if (rd.settled) for (const b of bodies) {
		b.setBodyType(R.RigidBodyType.Dynamic, true);
		// A fixed body has no mass until the next step, and a push would do nothing.
		b.recomputeMassPropertiesFromColliders();
	}
	rd.settled = false;
	rd.still = 0;
	rd.rollSide = 0;
	// A leg that is swept away drops the body to the other side. A chair that leaves takes the seat away, so the body slides off the other way.
	rd.lean.copy(dir).multiplyScalar(zone === "lLeg" || zone === "rLeg" ? -1 : 1);
	for (const c of rd.chairs) {
		if (!((world!.chairs.get(c)?.kick ?? 0) > 0)) continue;
		rd.lean.multiplyScalar(0.4).addScaledVector(_v.set(c.vx, 0, c.vz).normalize(), -0.6);
	}
	// A blow on somebody who lies there comes from above with the full arms.
	const lying = rd.pos[INDEX.chest]!.y < 0.35 ? 1.6 : 1;
	for (const [name, place, share] of HIT_SHARE[zone]) {
		const i = INDEX[name];
		// A light part such as the head must not leave the body: 4 m/s is the limit for a push.
		const j = Math.min(4 * PARTS[i]!.mass, MOMENTUM[kind] * share * lying);
		bodies[i]!.applyImpulseAtPoint(_v.copy(dir).multiplyScalar(j), rd.pos[INDEX[place]]!, true);
	}
	// The knees of a standing person give way, one before the other, and the weight follows them down.
	if (rd.pos[0]!.y < 0.75) return;
	const face = axisOf(trunkFrame(_q.copy(rd.quat[0]!).multiply(rd.parts[0]!.world)), Z).setY(0).normalize();
	for (const [s, v] of [["l", 1.1], ["r", 0.7]] as const) {
		bodies[INDEX[`${s}Thigh`]]!.applyImpulseAtPoint(_v.copy(face).multiplyScalar(v * 5), rd.pos[INDEX[`${s}Shin`]]!, true);
	}
}

// ----------------------------------------------------------------------------------------------- stepping

export function stepRagdoll(
	rd: RagdollInstance,
	dt: number,
	layout: FloorLayout | null,
	onBodyImpact?: (pos: Vec3, impactSpeed: number) => void,
): void {
	const wd = world;
	if (!wd) {
		// Not loaded yet, or not at all (offline, a blocked file). Nobody may stay frozen for that: they stagger and go on.
		if (!loading && loadTries < 3) void loadRagdollPhysics();
		rd.waited += dt;
		if (rd.waited > 2.5) rd.settled = true;
		return;
	}
	rd.seen = wd.advances;
	if (rd.settled) return;
	const newRoom = rd.layout !== layout;
	rd.layout = layout;
	rd.onImpact = onBodyImpact;
	if (!rd.bodies) build(wd, rd);
	else if (newRoom) addStatics(wd, rd);
	const h = Math.min(0.033, Math.max(0.001, dt));
	rd.elapsed += h;
	rd.clock = Math.max(rd.clock + h, wd.time);
	// Each person asks for time, but the world is shared: only the one who is ahead moves it.
	if (rd.clock < wd.time + STEP - 1e-6) return;
	wd.advances++;
	for (const d of wd.dolls) if (wd.advances - d.seen > 8) removeDoll(wd, d);
	while (wd.time + STEP <= rd.clock + 1e-6) stepWorld(wd);
}

/** Part, the height above which it still has to fall, and its pull to the side in m/s2. */
const LEAN = [[INDEX.pelvis, 0.24, 2.2], [INDEX.belly, 0.28, 2.6], [INDEX.chest, 0.28, 3], [INDEX.head, 0.3, 3]] as const;

/** True when a knee is bent less than 60 degrees. A knee that is already bent must stay loose, or it holds the crouch. */
function straightLegs(d: RagdollInstance): boolean {
	return (["l", "r"] as const).some((s) => {
		const hip = d.pos[INDEX[`${s}Thigh`]]!, knee = d.pos[INDEX[`${s}Shin`]]!, foot = d.pos[INDEX[`${s}Foot`]]!;
		return _v.subVectors(knee, hip).angleTo(_v2.subVectors(foot, knee)) < 60 * DEG;
	});
}

function stepWorld(wd: World): void {
	const live = [...wd.dolls].filter((d) => !d.settled);
	const fade = Math.exp(-STEP * 6);
	for (const m of wd.chairs.values()) {
		if (m.sink + m.lean > 0) {
			m.sink = m.sink < 0.001 ? 0 : m.sink * fade;
			m.lean = m.lean < 0.001 ? 0 : m.lean * fade;
			pressChair(m);
		}
		if (m.kick > 0 && (m.kick -= STEP) <= 0) weighChair(m);
		if (!m.chair.fixed) placeChair(m);
	}
	const before = live.map((d) => {
		// The legs give way in a quarter of a second, not at once: the body tips over them in the direction of the push.
		// Two straight legs can carry a body that is folded over them. So the knees buckle while the hips are high.
		if (d.elapsed < 2.4) d.setTone!(1 + 7 * Math.exp(-d.elapsed / 0.22) + 3 * THREE.MathUtils.smoothstep(d.elapsed, 1, 2.2), d.elapsed > 0.25 && d.elapsed < 2.3 && d.pos[0]!.y > 0.38 && straightLegs(d));
		// Without balance a body does not stop on its knees or in a chair.
		// A body that already goes that way fast enough needs no help.
		const go = d.bodies![0]!.linvel(), drift = go.x * d.lean.x + go.z * d.lean.z;
		if (d.elapsed < 2.6 && drift < 1.2) for (const [i, high, a] of LEAN) if (d.pos[i]!.y > (d.elapsed < 1.3 ? high : 0.32)) d.bodies![i]!.applyImpulse(_v.copy(d.lean).multiplyScalar(PARTS[i]!.mass * a * STEP), true);
		for (let i = 0; i < PARTS.length; i++) { d.prevPos[i]!.copy(d.pos[i]!); d.prevQuat[i]!.copy(d.quat[i]!); }
		// Folded over the knees with the hips on top is no place to rest: the body rolls to the side that is lower.
		const hip = d.pos[0]!, over = d.pos[INDEX.chest]!.y < hip.y + 0.05;
		if (d.elapsed > 0.45 && d.elapsed < 2.8 && over && hip.y > 0.24) {
			_v.copy(X).applyQuaternion(trunkFrame(_q.copy(d.quat[0]!).multiply(d.parts[0]!.world)));
			d.rollSide ||= _v.y > 0 ? -1 : 1;
			_v.setY(0).normalize().multiplyScalar(d.rollSide);
			// Knees apart are a wide base: the pull grows until the body tips, and ends when it moves.
			const v = d.bodies![0]!.linvel(), pull = v.x * _v.x + v.z * _v.z > 0.7 ? 0 : Math.min(14, 4 + 12 * Math.max(0, d.elapsed - 0.8));
			_v.multiplyScalar(pull * STEP);
			for (const i of [INDEX.pelvis, INDEX.belly, INDEX.lThigh, INDEX.rThigh]) d.bodies![i]!.applyImpulse(_v2.copy(_v).multiplyScalar(PARTS[i]!.mass), true);
		}
		return [0, 2, 3].map((i) => d.bodies![i]!.linvel().y);
	});
	wd.w.step();
	wd.time += STEP;

	const cap = (v: number, m: number) => Math.max(-m, Math.min(m, v));
	for (const m of wd.chairs.values()) {
		const c = m.chair;
		if (c.fixed) continue;
		// The library decides the speed; the castors and the walls decide where the chair can go.
		const v = m.body.linvel();
		c.vx = cap(v.x, 3); c.vz = cap(v.z, 3); c.spin = cap(m.body.angvel().y, 5);
		const owner = live.find((d) => d.chairs.includes(c));
		if (!owner) continue;
		c.driver = owner;
		rollChair(c, STEP, owner.layout?.colliders ?? null, owner.chairs);
	}

	for (const [n, d] of live.entries()) {
		let fast = 0;
		// Muscles and carpet take the last energy out of the body, so it comes to rest instead of creeping.
		const calm = THREE.MathUtils.clamp((d.elapsed - 0.9) / 1.4, 0, 1);
		for (let i = 0; i < PARTS.length; i++) {
			const b = d.bodies![i]!;
			let v = b.linvel(), a = b.angvel();
			// A guard for deep contacts: no part of a falling person is faster than this.
			const slow = d.inChair && d.elapsed < 0.7, vk = (slow ? 1.8 : 8) / Math.hypot(v.x, v.y, v.z), ak = (slow ? 4 : 25) / Math.hypot(a.x, a.y, a.z);
			if (vk < 1) b.setLinvel(v = { x: v.x * vk, y: v.y * vk, z: v.z * vk }, true);
			if (ak < 1) b.setAngvel(a = { x: a.x * ak, y: a.y * ak, z: a.z * ak }, true);
			d.pos[i]!.copy(b.translation() as THREE.Vector3);
			d.quat[i]!.copy(b.rotation() as THREE.Quaternion);
			fast = Math.max(fast, v.x * v.x + v.y * v.y + v.z * v.z, (a.x * a.x + a.y * a.y + a.z * a.z) * 0.04);
			b.setLinearDamping(0.05 + calm * 6);
			b.setAngularDamping(0.6 + calm * 14);
		}
		for (const [k, i] of [0, 2, 3].entries()) {
			const was = -before[n]![k]!, p = d.pos[i]!;
			if (was < 1.4 || p.y > 0.4 || was + d.bodies![i]!.linvel().y < was * 0.35 || d.impactCount >= 2 || d.elapsed - d.lastImpactAt < 0.16) continue;
			d.lastImpactAt = d.elapsed;
			d.impactCount++;
			d.onImpact?.({ x: p.x, y: p.y, z: p.z }, was);
		}
		d.still = fast < (d.elapsed > 2 ? 0.03 : 0.012) ? d.still + STEP : 0;
		if (d.elapsed < 3.5 && ((d.still < 0.2 || d.elapsed < 0.9) || d.chairs.some((c) => c.driver === d && chairMoves(c)))) continue;
		d.settled = true;
		for (let i = 0; i < PARTS.length; i++) {
			d.bodies![i]!.setBodyType(wd.R.RigidBodyType.Fixed, false);
			d.prevPos[i]!.copy(d.pos[i]!);
			d.prevQuat[i]!.copy(d.quat[i]!);
		}
		for (const c of d.chairs) if (c.driver === d) c.vx = c.vz = c.spin = 0;
	}
}

// ----------------------------------------------------------------------------------------------- skeleton

const _turn = PARTS.map(() => new THREE.Quaternion());

export function applyRagdollToSkeleton(rd: RagdollInstance, root: THREE.Object3D, bones: Map<string, RagdollBoneEntry>): void {
	// The rest pose is final: nothing to do until the next push.
	if (rd.settled && rd.posed) return;
	rd.posed = rd.settled;
	for (const h of rd.held) h.bone.quaternion.copy(h.quat);
	const k = rd.settled || !world || !rd.bodies ? 1 : THREE.MathUtils.clamp((rd.clock - world.time) / STEP, 0, 1);
	const hip = _v.lerpVectors(rd.prevPos[0]!, rd.pos[0]!, k);

	// The root stays on the carpet under the hips, for the contact shadow and the hit tests.
	root.position.set(hip.x, 0, hip.z);
	root.rotation.set(0, root.rotation.y, 0);
	root.updateMatrixWorld(true);
	const pelvis = rd.parts[0]!.bone ?? getBone(bones, PARTS[0]!.bone);
	if (pelvis?.parent) pelvis.position.copy(pelvis.parent.worldToLocal(hip));
	for (const [i, { bone, world: start, parentInv }] of rd.parts.entries()) {
		const turn = _turn[i]!.slerpQuaternions(rd.prevQuat[i]!, rd.quat[i]!, k);
		if (!bone) continue;
		// Bones between two parts keep their pose, so the parent bone turned exactly as the parent part did.
		const parent = PARTS[i]!.parent;
		bone.quaternion.copy(parentInv);
		if (parent) bone.quaternion.multiply(_q.copy(_turn[INDEX[parent]]!).invert());
		bone.quaternion.multiply(turn).multiply(start).normalize();
	}
	root.updateMatrixWorld(true);
}
