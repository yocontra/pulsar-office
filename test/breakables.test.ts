import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import * as THREE from "three";
import { Breakables, batchParts } from "../web/src/engine/props/Breakables.ts";
import { Batch } from "../web/src/engine/props/PropKit.ts";
import { Wrecks } from "../web/src/engine/props/Wrecks.ts";

const at = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);
/** A table with a handle built into it, a two-part cup on top, and a lone vase. */
function scene(broken = new Set<string>()) {
	const b = new Batch();
	b.add(new THREE.BoxGeometry(1.6, 0.04, 0.8), at(0, 0.7, 0), 1);
	b.add(new THREE.BoxGeometry(0.1, 0.06, 0.06), at(0.4, 0.7, 0.4), 2);
	b.add(new THREE.BoxGeometry(0.08, 0.1, 0.08), at(0, 0.771, 0), 3);
	b.add(new THREE.BoxGeometry(0.03, 0.05, 0.02), at(0.05, 0.771, 0), 4);
	b.add(new THREE.BoxGeometry(0.1, 0.2, 0.1), at(-0.5, 0.821, 0), 5);
	const g = b.geometry();
	return { g, things: new Breakables(batchParts(g, b.ranges, "ceramic"), broken) };
}
const from = { x: 0, y: 0.78, z: 3 }, ahead = { x: 0, y: 0, z: -1 };

describe("breakable things", () => {
	it("joins the parts of a cup and leaves the table and its handle whole", () => {
		const { things } = scene();
		expect(things.objects.map((o) => o.parts.map((p) => p.color).sort()).sort()).toEqual([[3, 4], [5]]);
	});
	it("a shot takes out only the thing that it meets", () => {
		const { g, things } = scene();
		const hit = things.raycast(from, ahead, 10)!;
		expect(hit.dist).toBeCloseTo(2.96, 2);
		things.smash(hit.object);
		expect(things.raycast(from, ahead, 10)).toBeNull();
		expect(things.raycast({ ...from, x: -0.5 }, ahead, 10)).not.toBeNull();
		g.computeBoundingBox();
		expect(g.boundingBox!.max.x).toBeCloseTo(0.8, 3);
	});
	it("a shot past the cup, or one that stops earlier, breaks nothing", () => {
		const { things } = scene();
		expect(things.raycast({ ...from, y: 0.9 }, ahead, 10)).toBeNull();
		expect(things.raycast(from, ahead, 2)).toBeNull();
	});
	it("a swing reaches what is near its path", () => {
		const { things } = scene();
		expect(things.sweep({ x: 0, y: 1.2, z: 1 }, { x: 0, y: -0.4, z: -1 }, 1.3, 0.24)).toHaveLength(1);
		expect(things.sweep({ x: 0, y: 1.2, z: 3 }, ahead, 1.3, 0.24)).toHaveLength(0);
	});
	it("stays broken when the floor is built again", () => {
		const broken = new Set<string>(), first = scene(broken).things;
		first.smash(first.raycast(from, ahead, 10)!.object);
		expect(scene(broken).things.objects.filter((o) => o.broken)).toHaveLength(1);
	});
});

describe("wrecks and marks", () => {
	// A canvas that takes every call and draws nothing.
	const ctx: unknown = new Proxy({}, { get: (_, k) => (k === "createRadialGradient" ? () => ({ addColorStop() {} }) : () => {}), set: () => true });
	const had = globalThis.document;
	beforeAll(() => { (globalThis as { document: unknown }).document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) }; });
	afterAll(() => { (globalThis as { document: unknown }).document = had; });

	/** A plaster wall at z = 0 with a lit board, a clock, and a certificate from a batch. */
	function room(smashed = new Set<string>()) {
		const mesh = (name: string, w: number, h: number, x: number, y: number, z: number, surface?: string) => {
			const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.04), new THREE.MeshStandardMaterial({ emissive: 0xffffff }));
			m.name = name; m.position.set(x, y, z); if (surface) m.userData.surface = surface;
			return m;
		};
		const arch = new THREE.Group(), dressing = new THREE.Group(), work = { group: new THREE.Group(), desks: new Map() };
		const wall = mesh("Wall", 8, 3, 0, 1.5, -0.02, "plaster"), board = mesh("Board", 1, 0.6, -2, 1.5, 0.02), clock = mesh("Clock", 0.3, 0.3, 2, 2, 0.02);
		const bits = new THREE.InstancedMesh(new THREE.BoxGeometry(0.1, 0.1, 0.02), new THREE.MeshStandardMaterial(), 2);
		bits.name = "Switches"; bits.userData.fixture = { kind: "bits", material: "plastic" };
		bits.setMatrixAt(0, at(1, 1.2, 0.01)); bits.setMatrixAt(1, at(-0.8, 1.2, 0.01));
		arch.add(wall, board, clock, bits);
		Object.assign(arch.userData, { brokenLaptops: new Set(), liveFixtures: () => [], fixtures: [
			{ kind: "board", key: "board", material: "plastic", colors: [1], objects: [board] },
			{ kind: "fall", key: "clock", material: "plastic", colors: [2], objects: [clock], facing: 0 },
		] });
		const b = new Batch();
		Batch.as("frame@0.0000#0", () => { b.add(new THREE.BoxGeometry(0.6, 0.02, 0.02), at(0, 1.8, 0.01), 7); b.add(new THREE.PlaneGeometry(0.58, 0.4), at(0, 1.6, 0.01), 8); });
		const g = b.geometry(), print = new THREE.Mesh(g, new THREE.MeshStandardMaterial());
		print.name = "Dressing_Print"; dressing.add(print);
		const things = new Breakables(batchParts(g, b.ranges, "wood", true), smashed), moving = new Set<(dt: number) => boolean>(), decals: Array<{ kind: string; z: number }> = [];
		const props = {
			group: new THREE.Group(), addDecal: (p: THREE.Vector3, _: unknown, kind: string) => decals.push({ kind, z: p.z }), animate: (f: (dt: number) => boolean) => moving.add(f),
			supportBelow: () => 0, room: () => 3, chips() {}, burst() {}, clearDecals() {},
		};
		const w = new Wrecks(arch, dressing, work as never, things, props as never, smashed, { hit() {}, sparks() {}, dust() {} });
		const shoot = (x: number, y: number) => { const o = new THREE.Vector3(x, y, 4), d = new THREE.Vector3(0, 0, -1), h = w.raycast(o, d, 40)!; w.shot(h, o, d, d); return h; };
		const settle = () => { for (let i = 0; i < 300 && moving.size; i++) for (const f of moving) if (!f(1 / 60)) moving.delete(f); };
		return { w, things, smashed, board, clock, g, decals, shoot, settle, moving };
	}
	const low = (o: THREE.Object3D) => { o.updateWorldMatrix(true, true); return new THREE.Box3().setFromObject(o, true).min.y; };

	it("leaves a hole in a bare wall, on its face", () => {
		const r = room();
		expect(r.shoot(3, 1).surface).toBe("plaster");
		expect(r.decals.map((d) => d.kind)).toEqual(["bullet"]);
		expect(r.decals[0]!.z).toBeCloseTo(0, 6);
	});
	it("a board takes one bullet and dies from the second", () => {
		const r = room(), live = r.board.material;
		r.shoot(-2, 1.5);
		expect(r.board.material).toBe(live);
		r.shoot(-2, 1.5);
		expect(r.board.material).not.toBe(live);
		expect(r.board.visible).toBe(true);
	});
	it("a clock falls to the floor, stops there, and is found there by the next bullet", () => {
		const r = room();
		r.shoot(2, 2);
		r.settle();
		expect(r.moving.size).toBe(0);
		expect(low(r.clock)).toBeCloseTo(0.002, 3);
		expect(r.shoot(2, 2).mesh.name).toBe("Wall");
		expect(r.shoot(2, 0.15).mesh.name).toBe("Clock");
	});
	it("a certificate is one thing in spite of its size, and all of it falls", () => {
		const r = room(), o = r.things.objects[0]!;
		expect(o.parts.length).toBe(2);
		const hit = r.things.raycast({ x: 0, y: 1.6, z: 3 }, ahead, 10)!;
		r.w.breakObject(hit.object, ahead);
		r.settle();
		r.g.computeBoundingBox();
		expect(r.g.boundingBox!.min.y).toBeCloseTo(0.002, 3);
		expect(r.g.boundingBox!.max.y).toBeLessThan(0.5);
	});
	it("a switch goes by itself, and stays gone when the floor is built again", () => {
		const a = room();
		expect(a.shoot(1, 1.2).mesh.name).toBe("Switches");
		expect(a.shoot(1, 1.2).mesh.name).toBe("Wall");
		const b = room(a.smashed);
		expect(b.shoot(1, 1.2).mesh.name).toBe("Wall");
		expect(b.shoot(-0.8, 1.2).mesh.name).toBe("Switches");
	});
	it("a floor that is built again has its wrecks where they were", () => {
		const a = room();
		a.shoot(2, 2); a.w.breakObject(a.things.objects[0]!, ahead); a.settle();
		const b = room(a.smashed);
		expect(b.moving.size).toBe(0);
		expect(low(b.clock)).toBeCloseTo(0.002, 3);
		b.g.computeBoundingBox();
		expect(b.g.boundingBox!.min.y).toBeCloseTo(0.002, 3);
	});
});
