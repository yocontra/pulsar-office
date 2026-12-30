import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { CHAIR_SOLIDS, contact, makeChair, pushChair, tableSolids, touch, type ChairBody } from "../web/src/engine/ChairBody";
import type { FloorLayout } from "../web/src/engine/FloorLayout";
import { applyRagdollImpulse, applyRagdollToSkeleton, createRagdollFromActor, disposeRagdoll, loadRagdollPhysics, stepRagdoll, type RagdollBoneEntry, type RagdollHitZone } from "../web/src/engine/RagdollPhysics";

const MODELS = join(import.meta.dir, "../web/public/models");
type Kind = "bat-light" | "bat-heavy" | "saw" | "gun" | "headshot";
type Clip = "SeatedTyping" | "StandAtBossDesk" | "WalkCarryFolder";

/** The skeleton of a character of the game, in the first pose of a clip. No mesh. */
function person(model: number, clip: Clip) {
	const file = readFileSync(join(MODELS, `refiner-${model}.glb`));
	const length = file.readUInt32LE(12);
	const json = JSON.parse(file.subarray(20, 20 + length).toString());
	const bin = file.subarray(28 + length);
	const nodes: THREE.Object3D[] = json.nodes.map((n: any) => {
		const o = new THREE.Bone();
		o.name = n.name ?? "";
		if (n.translation) o.position.fromArray(n.translation);
		if (n.rotation) o.quaternion.fromArray(n.rotation);
		if (n.scale) o.scale.fromArray(n.scale);
		return o;
	});
	json.nodes.forEach((n: any, i: number) => { for (const c of n.children ?? []) nodes[i]!.add(nodes[c]!); });
	const root = new THREE.Group();
	for (const n of nodes) if (!n.parent) root.add(n);
	const bones = new Map<string, RagdollBoneEntry>();
	for (const n of nodes) if (n.name.startsWith("Bip01")) bones.set(n.name, { bone: n as THREE.Bone, restQuat: n.quaternion.clone() });
	const anim = json.animations.find((a: any) => a.name === clip);
	for (const ch of anim.channels) {
		const acc = json.accessors[anim.samplers[ch.sampler].output], view = json.bufferViews[acc.bufferView];
		if (acc.componentType !== 5126) throw new Error("clip is not float");
		const at = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0), read = (n: number) => Array.from({ length: n }, (_, k) => bin.readFloatLE(at + k * 4));
		if (ch.target.path === "rotation") nodes[ch.target.node]!.quaternion.fromArray(read(4));
		if (ch.target.path === "translation") nodes[ch.target.node]!.position.fromArray(read(3));
	}
	root.updateMatrixWorld(true);
	return { root, bones };
}

/** The desk of the game: 2.84 m wide with drawers, panels and legs; the person sits 0.62 m to one side of its middle. */
const DESK = { colliders: [{ minX: -2.04, maxX: 0.8, minZ: 0.28, maxZ: 3.12, label: "desk-1-0" }, { minX: -4, maxX: 4, minZ: -2.2, maxZ: -2, label: "wall" }] } as unknown as FloorLayout;

/** Bones with the distance from the joint to the lowest skin, in m, when the bone lies on the carpet. */
const JOINTS = ["Pelvis", "Spine1", "Spine2", "Neck", "Head", ...["L", "R"].flatMap((s) => ["UpperArm", "Forearm", "Hand", "Thigh", "Calf", "Foot", "Toe0"].map((b) => `${s} ${b}`))];
const LIMBS: Array<[string, string, number]> = [
	["Pelvis", "Spine1", 0.09], ["Spine1", "Spine2", 0.1], ["Spine2", "Neck", 0.09], ["Neck", "Head", 0.05],
	...["L", "R"].flatMap((s): Array<[string, string, number]> => [
		[`${s} UpperArm`, `${s} Forearm`, 0.042], [`${s} Forearm`, `${s} Hand`, 0.032], [`${s} Thigh`, `${s} Calf`, 0.06], [`${s} Calf`, `${s} Foot`, 0.045],
	]),
];

type Body = ReturnType<typeof person>;
const place = (b: Body, name: string) => b.bones.get(`Bip01 ${name}`)!.bone.getWorldPosition(new THREE.Vector3());
const spot = (b: Body) => Object.fromEntries(JOINTS.map((j) => [j, place(b, j)])) as Record<string, THREE.Vector3>;
const lengths = (p: Record<string, THREE.Vector3>) => LIMBS.map(([a, b]) => p[a]!.distanceTo(p[b]!));

function deepest(p: Record<string, THREE.Vector3>, chairs: ChairBody[], layout: FloorLayout | null): number {
	const tables = (layout?.colliders ?? []).filter((b) => b.label?.startsWith("desk")).flatMap(tableSolids), q = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
	let worst = 0;
	for (const [a, b, r] of LIMBS) for (let i = 0; i <= 20; i++) {
		q.lerpVectors(p[a]!, p[b]!, i / 20);
		for (const t of tables) if (touch(t, q.x, q.y, q.z, r)) worst = Math.max(worst, contact.depth);
		for (const c of chairs) {
			const l = q.clone().sub(new THREE.Vector3(c.x, 0, c.z)).applyAxisAngle(up, -c.yaw);
			for (const s of CHAIR_SOLIDS) if (touch(s, l.x, l.y, l.z, r)) worst = Math.max(worst, contact.depth);
		}
	}
	return worst;
}

/** Bend of a joint in degrees: positive the natural way, negative backwards. `side` is the hinge axis in the frame of the upper bone, taken in the first pose. */
function bend(b: Body, a: string, j: string, c: string, hinge: THREE.Vector3): number {
	const u = place(b, j).sub(place(b, a)).normalize(), v = place(b, c).sub(place(b, j)).normalize();
	const axis = hinge.clone().applyQuaternion(b.bones.get(`Bip01 ${a}`)!.bone.getWorldQuaternion(new THREE.Quaternion()));
	return THREE.MathUtils.radToDeg(Math.atan2(new THREE.Vector3().crossVectors(u, v).dot(axis), u.dot(v)));
}

function fall(o: { model?: number; clip: Clip; kind: Kind; zone: RagdollHitZone; angle?: number; side?: number; velocity?: THREE.Vector3; desk?: boolean; keep?: boolean }) {
	const seated = o.clip === "SeatedTyping", layout = o.desk ?? seated ? DESK : null;
	const body = person(o.model ?? 0, o.clip);
	const start = spot(body), len = lengths(start);
	const hinges = (["L", "R"] as const).flatMap((s) => ([["Thigh", "Calf", "Foot"], ["UpperArm", "Forearm", "Hand"]] as const).map((names) => {
		const [a, j, c] = names.map((n) => `${s} ${n}`) as [string, string, string];
		const q = body.bones.get(`Bip01 ${a}`)!.bone.getWorldQuaternion(new THREE.Quaternion());
		const z = new THREE.Vector3(0, 0, 1), bent = new THREE.Vector3().crossVectors(start[j]!.clone().sub(start[a]!), start[c]!.clone().sub(start[j]!));
		if (bent.dot(z.clone().applyQuaternion(q)) < 0) z.negate();
		return { a, j, c, z };
	}));
	const rd = createRagdollFromActor(body.root, body.bones, o.velocity);
	const chairs: ChairBody[] = [];
	const angle = o.angle ?? Math.PI, dir = new THREE.Vector3(Math.sin(angle), 0, Math.cos(angle));
	if (seated) {
		const own = makeChair("own", 0, 0, 0), other = makeChair("other", 1, -0.6, 1, true);
		pushChair(own, dir, 0, o.side ?? 1, o.kind.startsWith("bat"));
		chairs.push(own, other);
		rd.chairs.push(own, other);
	}
	applyRagdollImpulse(rd, dir, o.kind, o.zone);
	const r = { body, rd, chairs, stretch: 0, low: 9, high: 0, minBend: 999, maxBend: 0, speed: 0, jump: 0, down: 9, furniture: 0, nan: false, start, end: start };
	let last = start;
	const top = Math.max(...Object.values(start).map((p) => p.y));
	for (let f = 0; f < 60 * 5 && !rd.settled; f++) {
		stepRagdoll(rd, 1 / 60, layout);
		applyRagdollToSkeleton(rd, body.root, body.bones);
		const p = spot(body);
		r.nan ||= Object.values(p).some((v) => !Number.isFinite(v.x + v.y + v.z));
		lengths(p).forEach((l, i) => { r.stretch = Math.max(r.stretch, Math.abs(l - len[i]!)); });
		for (const [a, b, rad] of LIMBS) r.low = Math.min(r.low, p[a]!.y - rad, p[b]!.y - (b.endsWith("Foot") ? 0.04 : rad * 0.8));
		r.high = Math.max(r.high, ...Object.values(p).map((v) => v.y - top));
		for (const h of hinges) { const b = bend(body, h.a, h.j, h.c, h.z); r.minBend = Math.min(r.minBend, b); r.maxBend = Math.max(r.maxBend, b); }
		if (f === 0) r.jump = Math.max(...JOINTS.map((j) => p[j]!.distanceTo(start[j]!)));
		r.speed = Math.max(r.speed, Math.hypot(p.Pelvis!.x - last.Pelvis!.x, p.Pelvis!.z - last.Pelvis!.z) * 60);
		if (r.down > 8 && p.Pelvis!.y < 0.3 && p.Spine2!.y < 0.5) r.down = rd.elapsed;
		if (rd.elapsed > 0.5) r.furniture = Math.max(r.furniture, deepest(p, chairs, layout));
		last = r.end = p;
	}
	if (!o.keep) disposeRagdoll(rd);
	return { ...r, rest: deepest(r.end, chairs, layout), travel: r.end.Pelvis!.distanceTo(start.Pelvis!.clone().setY(r.end.Pelvis!.y)) };
}
const show = (name: string, r: ReturnType<typeof fall>) => {
	if (process.env.SHOW) console.log(name, `t ${r.rd.elapsed.toFixed(2)} down ${r.down.toFixed(2)} stretch ${(r.stretch * 1000).toFixed(2)}mm low ${(r.low * 100).toFixed(1)}cm rise ${(r.high * 100).toFixed(1)} bend ${r.minBend.toFixed(0)}..${r.maxBend.toFixed(0)} speed ${r.speed.toFixed(1)} jump ${(r.jump * 100).toFixed(1)} travel ${r.travel.toFixed(2)} furn ${(r.furniture * 100).toFixed(1)}/${(r.rest * 100).toFixed(1)}cm hips ${r.end.Pelvis!.y.toFixed(2)} head ${r.end.Head!.y.toFixed(2)}`);
};

function sound(r: ReturnType<typeof fall>): void {
	expect(r.nan).toBe(false);
	expect(r.stretch).toBeLessThan(0.001);
	expect(r.low).toBeGreaterThan(-0.02);
	expect(r.minBend).toBeGreaterThan(-6);
	expect(r.maxBend).toBeLessThan(155);
	expect(r.rd.settled).toBe(true);
	expect(r.rd.elapsed).toBeLessThan(4);
}

beforeAll(loadRagdollPhysics);

const ZONES: RagdollHitZone[] = ["head", "chest", "stomach", "lShoulder", "rShoulder", "lLeg", "rLeg"];
describe("a struck person", () => {
	for (const clip of ["StandAtBossDesk", "SeatedTyping", "WalkCarryFolder"] as const) for (const zone of ZONES) {
		test(`${clip}, hit in the ${zone}: the body falls, keeps its shape and comes to rest`, () => {
			for (const [kind, angle] of [["bat-heavy", Math.PI], ["gun", Math.PI / 2], ["bat-heavy", 0], ["gun", Math.PI]] as const) {
				const r = fall({ clip, zone, kind, angle, model: ZONES.indexOf(zone), velocity: clip === "WalkCarryFolder" ? new THREE.Vector3(0, 0, 1.3) : undefined });
				show(`${clip} ${zone} ${kind} ${((angle * 180) / Math.PI).toFixed(0)}`, r);
				sound(r);
				expect(r.jump).toBeLessThan(0.1);
				expect(r.high).toBeLessThan(0.06);
				// A walking person already has 1.3 m/s.
				expect(r.speed).toBeLessThan(clip === "WalkCarryFolder" ? 4.3 : 3.5);
				expect(r.travel).toBeLessThan(1.6);
				expect(r.end.Pelvis!.y).toBeLessThan(0.4);
			}
		}, 30_000);
	}

	test("a chair rolls away and no limb ends in a chair or a desk", () => {
		let rest = 0, falling = 0;
		for (const kind of ["bat-heavy", "saw", "gun"] as const) for (let k = 0; k < 8; k++) {
			const r = fall({ clip: "SeatedTyping", zone: "chest", kind, angle: (k * Math.PI) / 4, side: k % 2 ? 1 : -1, model: k });
			show(`chair ${kind} ${k * 45}`, r);
			sound(r);
			rest = Math.max(rest, r.rest); falling = Math.max(falling, r.furniture);
			expect(Math.hypot(r.chairs[0]!.x, r.chairs[0]!.z)).toBeGreaterThan(0.25);
		}
		expect(rest).toBeLessThan(0.025);
		expect(falling).toBeLessThan(0.05);
	}, 60_000);

	test("a second hit on a body at rest moves it, and it comes to rest again", () => {
		const r = fall({ clip: "StandAtBossDesk", zone: "chest", kind: "gun", keep: true });
		const before = r.end.Spine2!.clone();
		r.rd.elapsed = 0.5;
		applyRagdollImpulse(r.rd, new THREE.Vector3(1, 0, 0), "bat-heavy", "chest");
		for (let f = 0; f < 240 && !r.rd.settled; f++) { stepRagdoll(r.rd, 1 / 60, null); applyRagdollToSkeleton(r.rd, r.body.root, r.body.bones); }
		expect(r.rd.settled).toBe(true);
		expect(place(r.body, "Spine2").distanceTo(before)).toBeGreaterThan(0.05);
		expect(place(r.body, "Spine2").distanceTo(before)).toBeLessThan(0.8);
		disposeRagdoll(r.rd);
	}, 30_000);

	test("a person who stands in a fixed chair is not thrown out of it", () => {
		for (const angle of [0, 2, 4]) for (const model of [0, 3]) {
			const p = person(model, "StandAtBossDesk"), rd = createRagdollFromActor(p.root, p.bones);
			rd.chairs.push(makeChair("meeting", 0, 0.05, 0, true));
			applyRagdollImpulse(rd, new THREE.Vector3(Math.sin(angle), 0, Math.cos(angle)), "saw", "lShoulder");
			let foot = 0;
			for (let f = 0; f < 240 && !rd.settled; f++) {
				stepRagdoll(rd, 1 / 60, null);
				applyRagdollToSkeleton(rd, p.root, p.bones);
				if (rd.elapsed < 0.6) foot = Math.max(foot, place(p, "L Foot").y, place(p, "R Foot").y);
			}
			if (process.env.SHOW) console.log("in chair", angle, model, "foot", foot.toFixed(2));
			disposeRagdoll(rd);
			expect(rd.settled).toBe(true);
			expect(foot).toBeLessThan(0.5);
		}
	}, 30_000);

	test("two people fall at the same time and each one keeps the clock of the game", () => {
		const a = person(0, "StandAtBossDesk"), b = person(1, "StandAtBossDesk");
		b.root.position.x = 0.7;
		const dolls = [a, b].map((p) => createRagdollFromActor(p.root, p.bones));
		for (const d of dolls) applyRagdollImpulse(d, new THREE.Vector3(0, 0, -1), "bat-light", "chest");
		for (let f = 0; f < 240; f++) for (const d of dolls) stepRagdoll(d, 1 / 60, null);
		for (const d of dolls) { expect(d.settled).toBe(true); expect(d.pos[0]!.y).toBeLessThan(0.35); disposeRagdoll(d); }
	}, 30_000);
});
