import { describe, expect, test } from "bun:test";
import * as THREE from "three";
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
		rd.seat = { x: 0, y: 0.54, z: 0 };
		for (const p of rd.prev) p.addScaledVector(new THREE.Vector3(0.7, 0, -0.6), -STEP);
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
			expect(r.speed).toBeLessThan(2);
			expect(r.rise).toBeLessThan(0.03);
			expect(r.travel).toBeLessThan(1.1);
			expect(r.pelvisY).toBeLessThan(0.35);
			expect(r.rd.settled).toBe(true);
		});
	}
});
