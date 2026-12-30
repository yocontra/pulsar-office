import { describe, expect, test } from "bun:test";
import type { OfficeAgent } from "../src/shared/types.ts";
import { buildFloorLayout } from "../web/src/engine/FloorLayout.ts";
import { planProps, PROP_BODY } from "../web/src/engine/props/PropPlan.ts";
import { type BodyDef, PropSolver, type StaticShape } from "../web/src/engine/props/PropSolver.ts";

const DESK: StaticShape = { minX: -1.366, maxX: 1.366, minY: 0.698, maxY: 0.74, minZ: -1.366, maxZ: 1.366, material: "wood" };
const WALL: StaticShape = { minX: 3, maxX: 3.22, minY: 0, maxY: 3.25, minZ: -5, maxZ: 5, material: "plaster" };
const mug = (o: Partial<BodyDef> = {}): BodyDef => ({ type: "mug", shape: "cylinder", hx: 0.041, hy: 0.047, hz: 0.041, mass: 0.34, x: 0.5, y: 1.0, z: 0.5, ...o });
const run = (s: PropSolver, seconds: number, each?: () => void) => {
	for (let i = 0; i < seconds * 120; i++) { s.step(); each?.(); }
};

describe("PropSolver", () => {
	test("a mug falls to rest upright on the desk and sleeps", () => {
		const s = new PropSolver([DESK]);
		const b = s.add(mug());
		run(s, 3);
		expect(b.y).toBeCloseTo(0.74 + 0.047, 2);
		expect(b.r[4]).toBeGreaterThan(0.99);
		expect(b.awake).toBe(false);
		expect(s.awakeCount).toBe(0);
	});

	test("boxes stack and the stack sleeps", () => {
		const s = new PropSolver([DESK]);
		const boxes = [0, 1, 2].map((i) => s.add({ type: "binder", shape: "box", hx: 0.14, hy: 0.03, hz: 0.16, mass: 0.9, x: 0.6, y: 0.78 + i * 0.07, z: 0.6, yaw: i * 0.1 }));
		run(s, 4);
		boxes.forEach((b, i) => expect(Math.abs(b.y - (0.77 + i * 0.06))).toBeLessThan(0.006));
		expect(s.awakeCount).toBe(0);
	});

	test("fast bodies tunnel through neither the wall nor the thin desk", () => {
		for (const v of [6, 14, 60]) {
			const s = new PropSolver([WALL, DESK]);
			const wall = s.add(mug({ x: 1.8, y: 1.4 }));
			wall.vx = v; wall.wz = 30;
			const desk = s.add({ type: "pen", shape: "cylinder", hx: 0.0045, hy: 0.07, hz: 0.0045, mass: 0.012, x: 0, y: 1.8, z: 0 });
			desk.vy = -v;
			let maxX = 0, minY = 9;
			run(s, 1, () => { maxX = Math.max(maxX, wall.x); minY = Math.min(minY, desk.y); });
			expect(maxX).toBeLessThan(3);
			expect(minY).toBeGreaterThan(0.735);
		}
	});

	test("a pen rolls off the edge and lands on the floor", () => {
		const s = new PropSolver([DESK]);
		const b = s.add({ type: "pen", shape: "cylinder", hx: 0.0045, hy: 0.07, hz: 0.0045, mass: 0.012, x: 1.3, y: 0.7446, z: 0, quat: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], friction: 0.4 });
		b.vx = 0.7;
		run(s, 6);
		expect(b.y).toBeLessThan(0.02);
		expect(b.awake).toBe(false);
	});

	test("paper falls much slower than a mug", () => {
		const s = new PropSolver([]);
		const p = s.add({ type: "paper", shape: "sheet", hx: 0.105, hy: 0.0005, hz: 0.1485, mass: 0.005, x: 0, y: 2, z: 0, quat: [0.17, 0, 0.1, 0.98] });
		const m = s.add(mug({ x: 2, y: 2 }));
		let tp = 0, tm = 0, t = 0;
		run(s, 8, () => { t += 1 / 120; if (!tp && p.y < 0.03) tp = t; if (!tm && m.y < 0.06) tm = t; });
		expect(tm).toBeLessThan(0.7);
		expect(tp).toBeGreaterThan(tm * 1.7);
		expect(p.awake).toBe(false);
	});

	test("a page falls at about 1 to 1.5 m/s and lies flat, also when it starts upright against a wall", () => {
		const wall: StaticShape = { ...DESK, minX: 0.3, maxX: 0.5, minY: 0, maxY: 2.5, minZ: -2, maxZ: 2 };
		const s = new PropSolver([wall]);
		const sheet = { type: "leaf", shape: "sheet", hx: 0.105, hy: 0.0004, hz: 0.1485, mass: 0.005 } as const;
		const free = s.add({ ...sheet, x: -3, y: 2, z: 0, quat: [0.17, 0, 0.1, 0.98] });
		const lean = s.add({ ...sheet, x: 0.24, y: 0.1, z: 0, quat: [0, 0, 0.5, 0.866] });
		let t = 0, landed = 0;
		run(s, 9, () => { t += 1 / 120; if (!landed && free.y < 0.03) landed = t; });
		expect(2 / landed).toBeGreaterThan(0.8);
		expect(2 / landed).toBeLessThan(1.7);
		for (const b of [free, lean]) { expect(Math.abs(b.r[4]!)).toBeGreaterThan(0.95); expect(b.awake).toBe(false); }
	});

	test("a hard landing breaks, a soft one does not", () => {
		const s = new PropSolver([]);
		const broken: number[] = [];
		s.onBreak = (b) => { broken.push(b.index); s.remove(b); };
		s.add(mug({ y: 0.9, breakSpeed: 2.8 }));
		s.add(mug({ x: 2, y: 0.12, breakSpeed: 2.8 }));
		run(s, 2);
		expect(broken).toEqual([0]);
		expect(s.awakeCount).toBe(0);
	});

	test("removing a support wakes what rested on it", () => {
		const s = new PropSolver([DESK]);
		const base = s.add({ type: "binder", shape: "box", hx: 0.14, hy: 0.03, hz: 0.16, mass: 0.9, x: 0, y: 0.77, z: 0, asleep: true });
		const top = s.add(mug({ x: 0, y: 0.847, z: 0, asleep: true }));
		run(s, 0.5);
		expect(top.y).toBe(0.847);
		s.remove(base);
		run(s, 2);
		expect(top.y).toBeCloseTo(0.787, 2);
	});

	test("the same input gives the same result", () => {
		const play = () => {
			const s = new PropSolver([DESK, WALL]);
			for (let i = 0; i < 12; i++) {
				const b = s.add(mug({ x: Math.sin(i) * 0.9, y: 1 + i * 0.12, z: Math.cos(i * 1.7) * 0.9 }));
				b.vx = Math.sin(i * 3) * 2; b.wz = i;
			}
			run(s, 5);
			return s.bodies.map((b) => [b.x, b.y, b.z, b.qx, b.qw]);
		};
		expect(play()).toEqual(play());
	});

	test("a ray stops at the first surface and reports its face", () => {
		const s = new PropSolver([WALL]);
		const hit = s.raycast(0, 1.5, 0, 1, 0, 0, 24)!;
		expect(hit.x).toBeCloseTo(3);
		expect([hit.nx, hit.material, hit.body]).toEqual([-1, "plaster", null]);
		const b = s.add(mug({ x: 1, y: 1.5, z: 0, asleep: true }));
		expect(s.raycast(0, 1.5, 0, 1, 0, 0, 24)!.body).toBe(b);
	});

	test("a busy desk steps well inside the frame budget and sleeping bodies cost nothing", () => {
		const s = new PropSolver([DESK, WALL]);
		for (let i = 0; i < 300; i++) s.add(mug({ x: (i % 20) - 10, y: 0.047, z: 6 + Math.floor(i / 20), asleep: true }));
		for (let i = 0; i < 24; i++) s.add(mug({ x: ((i % 6) - 2.5) * 0.3, y: 1 + Math.floor(i / 6) * 0.2, z: 0 }));
		run(s, 0.3);
		// Best of many: the machine that runs the tests is shared.
		let busy = Infinity;
		for (let i = 0; i < 60; i++) {
			for (const b of s.bodies) if (b.index >= 300) { b.vy += 0.3; s.wake(b); }
			const t0 = performance.now();
			s.step();
			busy = Math.min(busy, performance.now() - t0);
		}
		run(s, 8);
		const t1 = performance.now();
		for (let i = 0; i < 1000; i++) s.step();
		const idle = (performance.now() - t1) / 1000;
		console.log(`busy ${busy.toFixed(3)} ms/step, idle ${idle.toFixed(5)} ms/step, awake ${s.awakeCount}`);
		expect(busy).toBeLessThan(0.4);
		expect(s.awakeCount).toBe(0);
		expect(idle).toBeLessThan(0.01);
	});
});

describe("planProps", () => {
	const agents = Array.from({ length: 14 }, (_, i) => ({ id: `a${i}`, name: `A${i}`, project: `p${i % 3}`, cwd: null, status: "idle", needsYou: null, subagentsRunning: i === 2 ? 2 : 0 }) as unknown as OfficeAgent);
	const layout = buildFloorLayout(agents);

	test("is deterministic and has unique keys", () => {
		const a = planProps(layout), b = planProps(layout);
		expect(a.props).toEqual(b.props);
		expect(new Set(a.props.map((p) => p.key)).size).toBe(a.props.length);
	});

	test("a push slides a terminal a few centimetres and it stays on the desk", () => {
		const plan = planProps(layout);
		const s = new PropSolver(plan.statics, plan.floorAt);
		const t = plan.props.find((p) => p.kind === "terminal")!;
		const b = s.add({ type: "terminal", ...PROP_BODY.terminal, x: t.x, y: t.y, z: t.z, yaw: t.yaw, asleep: true });
		s.wake(b);
		b.vx = Math.sin(t.yaw) * -0.85; b.vz = Math.cos(t.yaw) * -0.85; b.vy = 0.1;
		run(s, 3);
		const d = Math.hypot(b.x - t.x, b.z - t.z);
		expect(d).toBeGreaterThan(0.02);
		expect(d).toBeLessThan(0.15);
		expect(b.y).toBeCloseTo(t.y, 2);
		expect(b.awake).toBe(false);
	});

	test("every prop is placed at rest: awake, it stays where it is", () => {
		const plan = planProps(layout);
		const s = new PropSolver(plan.statics, plan.floorAt);
		const R = Math.SQRT1_2;
		const bodies = plan.props.map((p) => {
			const [c, n] = [Math.cos(p.yaw / 2), Math.sin(p.yaw / 2)];
			// yaw * pitch(+/-90 degrees), as PropPhysics poses pens and shelved binders
			const e = p.pose === "lying" ? R : p.pose === "upright" ? -R : 0, w = p.pose ? R : 1;
			return s.add({ type: p.kind, ...PROP_BODY[p.kind], breakSpeed: undefined, x: p.x, y: p.y, z: p.z, quat: [c * e, n * w, -n * e, c * w] });
		});
		run(s, 1.5);
		const strays = bodies.map((b, i) => ({ key: plan.props[i]!.key, d: Math.hypot(b.x - plan.props[i]!.x, b.y - plan.props[i]!.y, b.z - plan.props[i]!.z), y: b.y - plan.props[i]!.y })).filter((o) => o.d > 0.012);
		if (strays.length) console.log(strays);
		expect(strays).toEqual([]);
	}, 30_000);

	test("furniture leaves doors, seats, pickups and walking lines free", () => {
		const { colliders, furniture } = planProps(layout);
		const boxes = colliders.map((c) => ({ ...c }));
		const gap = (c: (typeof boxes)[number], x: number, z: number) => Math.hypot(Math.max(c.minX - x, 0, x - c.maxX), Math.max(c.minZ - z, 0, z - c.maxZ));
		const zones = [layout.bossOffice, layout.weaponsRoom, layout.coffeeRoom, ...layout.rooms, ...layout.conferenceRooms];
		const points: Array<[string, { x: number; z: number }, number]> = [
			...zones.map((z) => ["door", z.door.pos, 0.9] as [string, { x: number; z: number }, number]),
			...zones.map((z) => ["vantage", z.vantagePos, 0.35] as [string, { x: number; z: number }, number]),
			...layout.weaponsRoom.pickups.map((p) => ["pickup", { x: p.pos.x + 0.9, z: p.pos.z }, 0.35] as [string, { x: number; z: number }, number]),
			...layout.coffeeRoom.socialSlots.map((s) => ["coffee slot", s.pos, 0.3] as [string, { x: number; z: number }, number]),
			...layout.conferenceRooms.flatMap((c) => c.seatSlots.map((s) => ["seat", s.pos, 0.4] as [string, { x: number; z: number }, number])),
			...[...layout.desksByKey.values()].map((d) => ["stand", d.standPos, 0.4] as [string, { x: number; z: number }, number]),
			["drop", layout.bossOffice.dropStandPos, 0.6],
		];
		// The straight walk from the boss's door to the desk
		for (let x = layout.bossOffice.minX; x < layout.bossOffice.dropStandPos.x; x += 0.2) points.push(["boss path", { x, z: 0 }, 0.6]);
		const bad = points.flatMap(([name, p, min]) => boxes.filter((c) => gap(c, p.x, p.z) < min).map((c) => `${c.label} blocks ${name}`));
		for (const [i, a] of boxes.entries()) for (const b of [...boxes.slice(i + 1), ...layout.colliders]) if (a.minX < b.maxX - 0.005 && a.maxX > b.minX + 0.005 && a.minZ < b.maxZ - 0.005 && a.maxZ > b.minZ + 0.005) bad.push(`${a.label} is inside ${b.label}`);
		expect(bad).toEqual([]);
		expect(new Set(furniture.map((f) => f.room)).size).toBe(4 + layout.rooms.length + layout.conferenceRooms.length);
	});
});
