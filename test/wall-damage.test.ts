import { describe, expect, it } from "bun:test";
import type { WallSegment } from "../web/src/engine/FloorLayout.ts";
import { buildFloorLayout } from "../web/src/engine/FloorLayout.ts";
import { roomsOf, serviceGaps, WallDamage } from "../web/src/engine/WallDamage.ts";

// Two rooms with one wall between them (x = 0), a door in it, and an outer wall at z = 0.
const rooms = [{ id: "a", ceilingY: 3, minX: -6, maxX: -0.11, minZ: 0, maxZ: 8 }, { id: "b", ceilingY: 3, minX: 0.11, maxX: 6, minZ: 0, maxZ: 8 }];
const seg = (o: Partial<WallSegment>): WallSegment => ({ cx: 0, cz: 0, width: 0.22, height: 3, depth: 3, kind: "room", ...o });
const plan = () => [seg({ cz: 1.5 }), seg({ cz: 6, depth: 4 }), seg({ cz: 3.5, depth: 1, height: 0.8, baseY: 2.2 }), seg({ cx: 0, cz: -0.11, width: 12, depth: 0.22 })];
const make = () => { const d = new WallDamage(); d.setPlan(plan(), rooms); return d; };
const right = { x: 1, y: 0, z: 0 };

describe("WallDamage", () => {
	it("a hole lets a bullet through, and the wall beside it does not", () => {
		const d = make(), o = { x: -3, y: 1.4, z: 6 };
		const hit = d.raycast(o, right, 20)!;
		expect(hit.dist).toBeCloseTo(2.89, 2);
		expect(hit.normal.x).toBe(-1);
		expect(d.strike(hit.wall, hit.u, hit.v, 0.4)[0]!.cells.length).toBeGreaterThan(4);
		expect(d.raycast(o, right, 20)).toBeNull();
		expect(d.raycast({ ...o, z: 7.5 }, right, 20)?.dist).toBeCloseTo(2.89, 2);
	});
	it("keeps the damage when the plan is replaced", () => {
		const d = make();
		d.strike(d.walls[1]!, 2, 1.4, 0.4);
		const n = d.walls[1]!.open.reduce((a, b) => a + b, 0);
		d.setPlan(plan().reverse(), rooms);
		expect(d.walls[2]!.open.reduce((a, b) => a + b, 0)).toBe(n);
	});
	it("boxes cover exactly what stands", () => {
		const d = make(), w = d.walls[1]!;
		expect(d.boxes(w)).toHaveLength(1);
		d.strike(w, 2, 1.4, 0.5);
		const area = d.boxes(w).reduce((s, b) => s + (b.maxZ - b.minZ) * (b.maxY - b.minY), 0);
		const left = w.open.length - w.open.reduce((a, b) => a + b, 0);
		expect(area).toBeCloseTo(left * w.su * w.sv, 4);
		expect(d.boxes(w).length).toBeLessThan(12);
	});
	it("a piece that nothing holds falls, and so does a lintel without its wall", () => {
		const d = make(), w = d.walls[1]!;
		let fell = 0;
		for (let u = 0.1; u < 4; u += 0.3) fell += d.strike(w, u, 0.3, 0.45, 2).filter((b) => b.fell).reduce((n, b) => n + b.cells.length, 0);
		expect(fell).toBeGreaterThan(60);
		expect(w.open.every((o) => o === 1)).toBe(true);
		expect(d.walls[2]!.open.every((o) => o === 1)).toBe(true);
		expect(d.walls[0]!.open.some((o) => o === 1)).toBe(false);
	});
	it("an outer wall loses its finish and stays shut", () => {
		const d = make(), w = d.walls[3]!, o = { x: 3, y: 1.4, z: 4 }, dir = { x: 0, y: 0, z: -1 };
		for (let i = 0; i < 20; i++) d.strike(w, 9 + (i % 5) * 0.2, 1.4, 0.5, 2);
		const hit = d.raycast(o, dir, 20)!;
		expect(hit.concrete).toBe(true);
		expect(d.boxes(w)).toHaveLength(1);
		expect(d.breaches(w)).toHaveLength(0);
	});
	it("reports where one can look through", () => {
		const d = make();
		d.strike(d.walls[1]!, 2, 1.4, 0.4);
		const [b, ...more] = d.breaches(d.walls[1]!);
		expect(more).toHaveLength(0);
		expect(b!.from).toBeGreaterThan(5);
		expect(b!.to).toBeLessThan(7);
	});
	it("a light hit only wears the wall, and the next ones break it", () => {
		const d = make(), w = d.walls[1]!;
		expect(d.strike(w, 2.1, 1.4, 0.1, 0.4)).toHaveLength(0);
		expect(d.strike(w, 2.1, 1.4, 0.1, 0.4)).toHaveLength(0);
		expect(d.strike(w, 2.1, 1.4, 0.1, 0.4).length).toBeGreaterThan(0);
	});
	it("the beam between two ceilings stays, and the wall under it still falls", () => {
		const d = new WallDamage();
		d.setPlan(plan(), [{ ...rooms[0]!, ceilingY: 2.5 }, rooms[1]!]);
		const w = d.walls[1]!;
		for (let u = 0.1; u < 4; u += 0.3) d.strike(w, u, 0.3, 0.45, 2);
		const left = [...w.open].map((o, k) => (o ? -1 : Math.floor(k / w.nu) * w.sv)).filter((y) => y >= 0);
		expect(left.length).toBeGreaterThan(0);
		expect(Math.min(...left)).toBeGreaterThanOrEqual(2.5);
	});
	it("rewrites a real plan: bullets, collision and openings see the hole, and a new plan sees it too", () => {
		const d = new WallDamage(), fresh = () => buildFloorLayout([], ["alpha", "beta"]);
		const l = fresh(), whole = l.walls.length;
		d.adopt(l);
		expect(l.walls).toHaveLength(whole);
		// A wall between a room and the corridor.
		const w = d.walls.find((q) => !q.alongX && q.y0 === 0 && q.length > 3 && q.backed[0] === 0)!;
		d.strike(w, 1.5, 0.9, 0.9, 2);
		d.apply(l);
		const y = 1, z = w.u0 + 1.5, solid = (p: typeof l) => p.walls.some((s) => Math.abs(s.cx - w.mid) < 0.01 && z > s.cz - s.depth / 2 && z < s.cz + s.depth / 2 && y > (s.baseY ?? 0) && y < (s.baseY ?? 0) + s.height);
		expect(solid(l)).toBe(false);
		expect(d.openings()).toHaveLength(1);
		const next = fresh();
		expect(solid(next)).toBe(true);
		d.adopt(next);
		expect(solid(next)).toBe(false);
	});

	it("the ends of the service gaps never show in a room that is whole", () => {
		const layout = buildFloorLayout([], ["alpha", "beta", "gamma"]), rooms = roomsOf(layout), caps = serviceGaps(layout).flatMap((g) => g.caps);
		expect(caps.length).toBeGreaterThan(0);
		for (const c of caps) for (const r of rooms) expect(c.maxX > r.minX - 0.01 && c.minX < r.maxX + 0.01 && c.maxZ > r.minZ - 0.01 && c.minZ < r.maxZ + 0.01).toBe(false);
	});
});
