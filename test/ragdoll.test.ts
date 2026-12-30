import { describe, expect, test } from "bun:test";
import * as THREE from "three";
import { CHAIR_SOLIDS, contact, makeChair, pushChair, tableSolids, touch, type ChairBody } from "../web/src/engine/ChairBody";
import type { FloorLayout } from "../web/src/engine/FloorLayout";
import { applyRagdollImpulse, createRagdollFromActor, STEP, stepRagdoll, type RagdollBoneEntry, type RagdollHitZone } from "../web/src/engine/RagdollPhysics";

/** Joints of a person of 1.75 m, +Z forward, +X to the left. */
const STAND: Record<string, [number, number, number]> = {
	Pelvis: [0, 0.95, 0], Spine1: [0, 1.1, 0], Spine2: [0, 1.28, 0], Head: [0, 1.56, 0.02],
	"L UpperArm": [0.19, 1.4, 0], "L Forearm": [0.23, 1.12, 0], "L Hand": [0.24, 0.87, 0.04],
	"R UpperArm": [-0.19, 1.4, 0], "R Forearm": [-0.23, 1.12, 0], "R Hand": [-0.24, 0.87, 0.04],
	"L Calf": [0.1, 0.5, 0.03], "L Foot": [0.1, 0.09, 0], "R Calf": [-0.1, 0.5, 0.03], "R Foot": [-0.1, 0.09, 0],
};
/** Typing at a desk: hands on the keys, knees under the top. */
const SEATED: typeof STAND = {
	Pelvis: [0, 0.55, 0], Spine1: [0, 0.68, 0.01], Spine2: [0, 0.87, 0.04], Head: [0, 1.17, 0.1],
	"L UpperArm": [0.18, 1.0, 0.03], "L Forearm": [0.24, 0.77, 0.15], "L Hand": [0.09, 0.84, 0.35],
	"R UpperArm": [-0.18, 1.0, 0.03], "R Forearm": [-0.24, 0.77, 0.15], "R Hand": [-0.09, 0.84, 0.35],
	"L Calf": [0.12, 0.52, 0.44], "L Foot": [0.12, 0.1, 0.42], "R Calf": [-0.12, 0.52, 0.44], "R Foot": [-0.12, 0.1, 0.42],
};
const DESK = { colliders: [{ minX: -0.9, maxX: 0.9, minZ: 0.28, maxZ: 1.1, label: "desk-1-0" }] } as unknown as FloorLayout;
const PELVIS = 0;

function person(STAND: Record<string, [number, number, number]>) {
	const root = new THREE.Group();
	const bones = new Map<string, RagdollBoneEntry>();
	for (const [name, p] of Object.entries(STAND)) {
		const bone = new THREE.Bone();
		bone.position.set(...p);
		root.add(bone);
		bones.set(`bip01_${name.replace(/ /g, "_").toLowerCase()}`, { bone, restQuat: bone.quaternion.clone() });
	}
	return { root, bones };
}

function fall(zone: RagdollHitZone, kind: "bat-light" | "bat-heavy" | "gun", seated = false) {
	const { root, bones } = person(seated ? SEATED : STAND);
	const rd = createRagdollFromActor(root, bones);
	if (seated) {
		const chair = makeChair("own", 0, 0, 0);
		pushChair(chair, { x: 0, z: -1 }, 0, 1, kind !== "gun");
		rd.chairs.push(chair);
	}
	const start = rd.pos.map((p) => p.clone());
	const topStart = Math.max(...start.map((p) => p.y));
	applyRagdollImpulse(rd, new THREE.Vector3(0, 0, -1), kind, zone);
	let speed = 0;
	let top = 0;
	let jump = 0;
	const last = rd.pos.map((p) => p.clone());
	for (let f = 0; f < 60 * 6; f++) {
		stepRagdoll(rd, 1 / 60, seated ? DESK : null);
		const flat = Math.hypot(rd.pos[PELVIS]!.x - last[PELVIS]!.x, rd.pos[PELVIS]!.z - last[PELVIS]!.z) * 60;
		speed = Math.max(speed, flat);
		if (f === 0) jump = Math.max(...rd.pos.map((p, i) => p.distanceTo(start[i]!)));
		top = Math.max(top, ...rd.pos.map((p) => p.y));
		rd.pos.forEach((p, i) => last[i]!.copy(p));
	}
	const travel = Math.hypot(rd.pos[PELVIS]!.x, rd.pos[PELVIS]!.z);
	return { rd, speed, rise: top - topStart, jump, travel, pelvisY: rd.pos[PELVIS]!.y };
}

describe("ragdoll", () => {
	for (const [zone, kind, seated] of [
		["chest", "bat-heavy", false], ["head", "bat-heavy", false], ["stomach", "bat-light", false], ["lShoulder", "bat-light", false], ["rLeg", "gun", false], ["chest", "gun", false],
		["chest", "bat-heavy", true], ["lShoulder", "bat-light", true], ["head", "gun", true],
	] as const) {
		test(`${kind} to the ${zone} of a ${seated ? "seated" : "standing"} person: the body drops, nobody flies`, () => {
			const r = fall(zone, kind, seated);
			if (process.env.SHOW) console.log(zone, kind, { speed: r.speed, rise: r.rise, jump: r.jump, travel: r.travel, pelvisY: r.pelvisY, t: r.rd.elapsed, settled: r.rd.settled });
			expect(r.jump).toBeLessThan(0.08);
			expect(r.speed).toBeLessThan(2.5);
			expect(r.rise).toBeLessThan(0.03);
			expect(r.travel).toBeLessThan(1.1);
			expect(r.pelvisY).toBeLessThan(0.35);
			expect(r.rd.settled).toBe(true);
		});
	}
});

/** The desk of the game: 2.84 m wide with drawers, panels and legs; the person sits 0.62 m to one side of its middle. */
const BIG_DESK = { colliders: [{ minX: -2.04, maxX: 0.8, minZ: 0.28, maxZ: 3.12, label: "desk-1-0" }] } as unknown as FloorLayout;

/** Joint pairs with the radius of the limb in m, by the order of the nodes. Not the samples of the solver: 40 places on each limb. */
const LIMBS: Array<[number, number, number]> = [
	[0, 1, 0.12], [1, 2, 0.12], [2, 3, 0.07], [2, 4, 0.07], [2, 7, 0.07], [4, 5, 0.045], [5, 6, 0.032], [7, 8, 0.045], [8, 9, 0.032], [0, 10, 0.065], [10, 11, 0.045], [0, 12, 0.065], [12, 13, 0.045],
];
function deepest(points: THREE.Vector3[], chairs: ChairBody[], layout: FloorLayout): number {
	const tables = layout.colliders.flatMap(tableSolids), p = new THREE.Vector3();
	let worst = 0;
	for (const [a, b, r] of LIMBS) for (let i = 0; i <= 40; i++) {
		p.lerpVectors(points[a]!, points[b]!, i / 40);
		for (const t of tables) if (touch(t, p.x, p.y, p.z, r)) worst = Math.max(worst, contact.depth);
		for (const c of chairs) {
			const q = p.clone().sub(new THREE.Vector3(c.x, 0, c.z)).applyAxisAngle(new THREE.Vector3(0, 1, 0), -c.yaw);
			for (const s of CHAIR_SOLIDS) if (touch(s, q.x, q.y, q.z, r)) worst = Math.max(worst, contact.depth);
		}
	}
	return worst;
}

/** A seated person is knocked down; the other three chairs and a coworker's chair are near. */
function fallFromChair(seed: number, angle: number, kind: "bat-light" | "bat-heavy" | "saw" | "gun", zone: RagdollHitZone) {
	const { root, bones } = person(SEATED);
	let state = seed * 7919 + 1;
	const random = () => ((state = (state * 48271) % 2147483647) / 2147483647) * 2 - 1;
	for (const { bone } of bones.values()) bone.position.add(new THREE.Vector3(random(), random(), random()).multiplyScalar(0.012));
	const rd = createRagdollFromActor(root, bones);
	const own = makeChair("own", 0, 0, random() * 0.4), other = makeChair("other", 0.95 + random() * 0.1, -0.5, 1 + random(), seed % 2 === 0);
	rd.chairs.push(own, other);
	const dir = new THREE.Vector3(Math.sin(angle), 0, Math.cos(angle));
	pushChair(own, dir, 0, seed % 2 ? 1 : -1, kind.startsWith("bat"));
	applyRagdollImpulse(rd, dir, kind, zone);
	let falling = 0;
	for (let f = 0; f < 60 * 6 && !rd.settled; f++) {
		stepRagdoll(rd, 1 / 60, BIG_DESK);
		if (rd.elapsed > 0.4) falling = Math.max(falling, deepest(rd.pos, rd.chairs, BIG_DESK));
	}
	return { rd, own, falling, rest: deepest(rd.pos, rd.chairs, BIG_DESK), rolled: Math.hypot(own.x, own.z), pelvisY: rd.pos[PELVIS]!.y };
}

describe("a person who is knocked off a chair", () => {
	test("the measurement finds a chair that stands in a body", () => {
		const r = fallFromChair(1, 0, "bat-heavy", "chest");
		r.own.x = r.rd.pos[PELVIS]!.x; r.own.z = r.rd.pos[PELVIS]!.z;
		expect(deepest(r.rd.pos, r.rd.chairs, BIG_DESK)).toBeGreaterThan(0.05);
	});
	for (const [kind, zone] of [["bat-heavy", "chest"], ["bat-light", "lShoulder"], ["saw", "head"], ["gun", "stomach"]] as const) {
		test(`${kind} to the ${zone}: no limb is in a chair or desk, from 8 directions and 4 seeds`, () => {
			let rest = 0, falling = 0, rolled = 9, high = 0;
			for (let seed = 0; seed < 4; seed++) for (let k = 0; k < 8; k++) {
				const r = fallFromChair(seed, (k * Math.PI) / 4, kind, zone);
				if (process.env.SHOW) console.log(kind, seed, k * 45, `rest ${(r.rest * 100).toFixed(1)} fall ${(r.falling * 100).toFixed(1)} cm, chair ${r.rolled.toFixed(2)} m, hips ${r.pelvisY.toFixed(2)} m, t ${r.rd.elapsed.toFixed(1)}`);
				rest = Math.max(rest, r.rest); falling = Math.max(falling, r.falling); rolled = Math.min(rolled, r.rolled); high = Math.max(high, r.pelvisY);
				expect(r.rd.settled).toBe(true);
			}
			console.log(`${kind}: at rest ${(rest * 100).toFixed(1)} cm, in the fall ${(falling * 100).toFixed(1)} cm, chair rolls at least ${rolled.toFixed(2)} m, hips at most ${high.toFixed(2)} m`);
			expect(rest).toBeLessThan(0.02);
			expect(falling).toBeLessThan(0.04);
			expect(rolled).toBeGreaterThan(0.3);
			expect(high).toBeLessThan(0.4);
		}, 60_000);
	}
});
