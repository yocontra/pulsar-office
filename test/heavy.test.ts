import { describe, expect, test } from "bun:test";
import * as THREE from "three";
import { cutChunk, emptyChunk, isEmpty, makeCut, makeSource, meshesOf, shapeOf } from "../web/src/engine/props/Fracture.ts";
import { ceilingGrid } from "../web/src/engine/props/Ceilings.ts";
import { type HeavyKind, HeavyLedger, type HeavyWeapon } from "../web/src/engine/props/HeavyRules.ts";
import { makePiece, Wreckage } from "../web/src/engine/props/Wreckage.ts";
import { loadRagdollPhysics, sharedWorld, stepShared } from "../web/src/engine/RagdollPhysics.ts";
import { seeded } from "../web/src/engine/props/PropPlan.ts";

const blows = (kind: HeavyKind, weapon: HeavyWeapon) => { const l = new HeavyLedger(); let n = 0; while (n < 60) { n++; if (l.strike("a", kind, weapon, [0, 0], [0, 1, 0], [1, 0, 0]).stage === 3) return n; } return Infinity; };

describe("stages", () => {
	test("a thing is marked, then split, then a wreck, and never jumps over the split", () => {
		const l = new HeavyLedger(), seen: number[] = [];
		for (let i = 0; i < 12; i++) seen.push(l.strike("desk", "desk", "gun", [0, 0], [0, 0.7, 0], [1, 0, 0]).stage);
		expect(seen[0]).toBe(1);
		expect(seen).toContain(2);
		expect(seen.at(-1)).toBe(3);
		expect(l.strike("other", "desk", "heavy", [0, 0], [0, 0.7, 0], [1, 0, 0]).stage).toBe(2);
	});
	test("a heavy swing does far more than a bullet", () => {
		for (const k of ["desk", "table", "counter", "case", "chair", "frame"] as const) expect(blows(k, "gun")).toBeGreaterThanOrEqual(2 * blows(k, "heavy"));
	});
	test("lift doors never open a way", () => { expect(blows("lift", "heavy")).toBe(Infinity); });
	test("a wreck stays a wreck, also when its support goes later", () => {
		const l = new HeavyLedger();
		expect(l.fell("brewer", [1, 2], [0, 0, 1])).toBe(0);
		expect(l.stage("brewer")).toBe(3);
		expect(l.strike("brewer", "machine", "gun", [1, 2], [0, 0, 0], [1, 0, 0])).toEqual({ stage: 3, from: 3 });
	});
});

const table = () => { const m = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.04, 0.8).translate(0, 0.72, 0), new THREE.MeshStandardMaterial()); m.updateMatrixWorld(true); const s = makeSource(m, -1, m.material, () => ({ surface: "wood", color: 0x996633 })); const c = emptyChunk(); c.refs.set(s, Array.from({ length: m.geometry.index!.count }, (_, i) => m.geometry.index!.getX(i))); return c; };
/** Signed volume of all triangles: right only when the surface is closed. */
function volume(meshes: THREE.Mesh[]): number {
	let v = 0; const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
	for (const m of meshes) { const p = m.geometry.attributes.position!, ix = m.geometry.index; for (let i = 0; i < (ix ? ix.count : p.count); i += 3) { const [x, y, z] = [0, 1, 2].map((k) => (ix ? ix.getX(i + k) : i + k)) as [number, number, number]; v += a.fromBufferAttribute(p, x).applyMatrix4(m.matrix).dot(b.fromBufferAttribute(p, y).applyMatrix4(m.matrix).cross(c.fromBufferAttribute(p, z).applyMatrix4(m.matrix))) / 6; } }
	return v;
}
describe("fracture", () => {
	test("both parts of a cut table are closed and keep the thickness and the volume", () => {
		const rng = seeded("t"), [a, b] = cutChunk(table(), makeCut(new THREE.Vector3(1, 0, 0.2), new THREE.Vector3(0.1, 0.74, 0), rng, 0.02, 0.05, 2, false), rng), mat = new THREE.MeshStandardMaterial();
		expect(isEmpty(a) || isEmpty(b)).toBe(false);
		const va = volume(meshesOf(a, mat)), vb = volume(meshesOf(b, mat));
		expect(va).toBeGreaterThan(0.015); expect(vb).toBeGreaterThan(0.015);
		expect(Math.abs(va + vb - 1.6 * 0.04 * 0.8)).toBeLessThan(0.003);
		for (const c of [a, b]) { const { box } = shapeOf(c); expect(box.max.y - box.min.y).toBeCloseTo(0.04, 2); }
	});
	test("the same seed gives the same break", () => {
		const run = () => { const r = seeded("same"); return cutChunk(table(), makeCut(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0.74, 0), r), r)[0].core.length; };
		expect(run()).toBe(run());
	});
});

describe("rubble", () => {
	// With the real library, as in the game. Without it (before it is loaded) the pieces take a simple fall.
	test("a piece falls, lies flat on the floor and then costs nothing", async () => {
		await loadRagdollPhysics();
		expect(sharedWorld()).not.toBeNull();
		const r = new Wreckage(() => [], stepShared), { box, hull } = shapeOf(table());
		let rest = 0; const p = makePiece(hull, box, "wood", 160, () => {}); p.onRest = () => { rest++; };
		r.launch(p, new THREE.Vector3(0.4, 0, 0), new THREE.Vector3(0.5, 0, 0.8));
		for (let i = 0; i < 900 && !p.lying; i++) r.update(1 / 60);
		expect(p.lying).toBe(true); expect(rest).toBe(1); expect(r.moving).toBeFalsy();
		const low = Math.min(...p.hull.map((h) => h.clone().applyQuaternion(p.quat).y + p.pos.y));
		expect(Math.abs(low)).toBeLessThan(0.03);
		expect(p.pos.y).toBeLessThan(0.3);
		const back = makePiece(hull, box, "wood", 160, () => {}); r.put(back, r.pose(p));
		expect(back.pos.distanceTo(p.pos)).toBeLessThan(1e-6);
		r.dispose();
	});
	test("a flat piece has a body too", async () => {
		await loadRagdollPhysics();
		const r = new Wreckage(() => [], stepShared), flat = [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]].map(([x, y, z]) => new THREE.Vector3(x, y, z)), line = [[0, 1, 0], [1, 1, 0]].map(([x, y, z]) => new THREE.Vector3(x, y, z));
		for (const hull of [flat, line, [new THREE.Vector3(0, 1, 0)]]) {
			const p = makePiece(hull, new THREE.Box3().setFromPoints(hull), "wood", 160, () => {});
			r.launch(p, new THREE.Vector3(), new THREE.Vector3());
			for (let i = 0; i < 900 && !p.lying; i++) r.update(1 / 60);
			expect(p.pos.y).toBeLessThan(0.05);
		}
		r.dispose();
	});
	test("a piece that leans on a wall falls when the wall goes", async () => {
		await loadRagdollPhysics();
		const wall = { minX: 0.5, maxX: 0.7, minZ: -2, maxZ: 2, minY: 0, maxY: 3 }, solids = [wall];
		const r = new Wreckage(() => solids, stepShared), box = new THREE.Box3(new THREE.Vector3(-0.1, 0, -0.4), new THREE.Vector3(0.1, 1.9, 0.4));
		const hull = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
		const p = makePiece(hull, box, "wood", 160, () => {}), run = () => { for (let i = 0; i < 900 && !p.lying; i++) r.update(1 / 60); };
		p.pos.x = 0.2; p.quat.setFromAxisAngle(new THREE.Vector3(0, 0, 1), -0.2);
		r.launch(p, new THREE.Vector3(), new THREE.Vector3()); run();
		expect(p.pos.y).toBeGreaterThan(0.7);
		solids.length = 0; r.refresh(null);
		r.lean(new THREE.Box3(new THREE.Vector3(0.5, 0, -2), new THREE.Vector3(0.7, 3, 2))); run();
		expect(p.pos.y).toBeLessThan(0.3);
		r.dispose();
	});
});

describe("ceiling", () => {
	const plan = { zoneId: "r", minX: 0, minZ: 0, sx: 0.6, sz: 0.6, nx: 5, nz: 4, cy: 3, lamps: [], grilles: [] };
	test("a hole takes two triangles, and the texture stays in place", () => {
		const whole = ceilingGrid(plan, new Set()), holed = ceilingGrid(plan, new Set(["2/1"]));
		expect(whole.index!.count - holed.index!.count).toBe(6);
		const uv = whole.attributes.uv!, p = whole.attributes.position!;
		for (let i = 0; i < p.count; i++) expect(uv.getX(i)).toBeCloseTo((p.getX(i) + 1.5) / 0.6, 4);
	});
});
