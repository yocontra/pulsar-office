import { describe, expect, test } from "bun:test";
import {
	AGENT_RADIUS,
	MIN_AGENT_SEPARATION,
	resolveAgentOverlaps,
	steerAroundAgents,
	type CrowdAgent,
} from "../web/src/engine/characters/CrowdAvoidance.ts";
import { bossStandSlotAt, buildFloorLayout, resolvePlayerCollision } from "../web/src/engine/FloorLayout.ts";
import { planFurniture } from "../web/src/engine/props/PropPlan.ts";

describe("Boss Office stand slots", () => {
	test("all 12 slots and overflow slots sit inside the room, clear of furniture, and spaced apart", () => {
		const layout = buildFloorLayout([]);
		const boss = layout.bossOffice;
		const furniture = planFurniture(layout)
			.filter((f) => f.room === "boss")
			.map((f) => ({
				minX: f.x - f.hx,
				maxX: f.x + f.hx,
				minZ: f.z - f.hz,
				maxZ: f.z + f.hz,
				label: f.kind,
			}));
		const allColliders = [...layout.colliders, ...furniture];

		expect(boss.standSlots.length).toBe(12);
		expect(boss.dropStandPos).toEqual(boss.standSlots[0]!.pos);

		for (let i = 0; i < boss.standSlots.length; i++) {
			const s = boss.standSlots[i]!;
			expect(s.pos.x).toBeGreaterThan(boss.minX + 0.5);
			expect(s.pos.x).toBeLessThan(boss.deskPos.x - 0.8);
			expect(s.pos.z).toBeGreaterThan(boss.minZ + 0.5);
			expect(s.pos.z).toBeLessThan(boss.maxZ - 0.5);

			const clamped = resolvePlayerCollision(s.pos, AGENT_RADIUS, allColliders);
			expect(Math.hypot(clamped.x - s.pos.x, clamped.z - s.pos.z)).toBeLessThan(0.05);

			for (let j = i + 1; j < boss.standSlots.length; j++) {
				const o = boss.standSlots[j]!;
				expect(Math.hypot(s.pos.x - o.pos.x, s.pos.z - o.pos.z)).toBeGreaterThanOrEqual(0.9);
			}
		}

		// Overflow slots (index >= 12) stay inside the room and non-overlapping.
		const extras = [12, 13, 14, 15].map((idx) => bossStandSlotAt(boss, idx));
		for (let i = 0; i < extras.length; i++) {
			const e = extras[i]!;
			expect(e.pos.x).toBeGreaterThan(boss.minX + 0.5);
			expect(e.pos.x).toBeLessThan(boss.maxX - 0.5);
			expect(e.pos.z).toBeGreaterThan(boss.minZ + 0.5);
			expect(e.pos.z).toBeLessThan(boss.maxZ - 0.5);
			for (let j = i + 1; j < extras.length; j++) {
				const o = extras[j]!;
				expect(Math.hypot(e.pos.x - o.pos.x, e.pos.z - o.pos.z)).toBeGreaterThanOrEqual(0.75);
			}
		}
	});
});

describe("CrowdAvoidance", () => {
	test("head-on walkers steer right, pass cleanly without overlap, and reach their goals", () => {
		const a: CrowdAgent = { id: "agent-a", x: 0, z: -4, vx: 0, vz: 0, weight: 1 };
		const b: CrowdAgent = { id: "agent-b", x: 0, z: 4, vx: 0, vz: 0, weight: 1 };
		const goalA = { x: 0, z: 4 };
		const goalB = { x: 0, z: -4 };
		const dt = 1 / 60;
		const speed = 1.45;
		let minDist = Infinity;

		for (let step = 0; step < 600; step++) {
			const snap: CrowdAgent[] = [
				{ ...a },
				{ ...b },
			];
			for (const [me, goal] of [
				[a, goalA],
				[b, goalB],
			] as const) {
				const dx = goal.x - me.x;
				const dz = goal.z - me.z;
				const d = Math.hypot(dx, dz);
				if (d < 0.15) {
					me.vx = 0;
					me.vz = 0;
					continue;
				}
				const s = steerAroundAgents(me, (dx / d) * speed, (dz / d) * speed, speed, snap);
				me.vx = s.vx;
				me.vz = s.vz;
				me.x += me.vx * dt;
				me.z += me.vz * dt;
			}
			const list = [a, b];
			resolveAgentOverlaps(list, [], 3);
			minDist = Math.min(minDist, Math.hypot(a.x - b.x, a.z - b.z));
			if (Math.hypot(a.x - goalA.x, a.z - goalA.z) < 0.2 && Math.hypot(b.x - goalB.x, b.z - goalB.z) < 0.2) {
				break;
			}
		}

		expect(minDist).toBeGreaterThanOrEqual(MIN_AGENT_SEPARATION - 0.02);
		expect(Math.hypot(a.x - goalA.x, a.z - goalA.z)).toBeLessThan(0.25);
		expect(Math.hypot(b.x - goalB.x, b.z - goalB.z)).toBeLessThan(0.25);
	});

	test("walker steers around a stationary standing agent", () => {
		const walker: CrowdAgent = { id: "walker", x: 0, z: -3, vx: 0, vz: 0, weight: 1 };
		const stander: CrowdAgent = { id: "stander", x: 0, z: 0, vx: 0, vz: 0, weight: 0.35 };
		const goal = { x: 0, z: 3 };
		const dt = 1 / 60;
		const speed = 1.45;
		let minDist = Infinity;

		for (let step = 0; step < 500; step++) {
			const dx = goal.x - walker.x;
			const dz = goal.z - walker.z;
			const d = Math.hypot(dx, dz);
			if (d < 0.15) break;
			const s = steerAroundAgents(walker, (dx / d) * speed, (dz / d) * speed, speed, [walker, stander]);
			walker.vx = s.vx;
			walker.vz = s.vz;
			walker.x += walker.vx * dt;
			walker.z += walker.vz * dt;
			resolveAgentOverlaps([walker, { ...stander }], [], 3);
			minDist = Math.min(minDist, Math.hypot(walker.x - stander.x, walker.z - stander.z));
		}

		expect(minDist).toBeGreaterThanOrEqual(MIN_AGENT_SEPARATION - 0.05);
		expect(Math.hypot(walker.x - goal.x, walker.z - goal.z)).toBeLessThan(0.25);
	});

	test("resolveAgentOverlaps separates coincident agents, pins seated agents, and respects walls", () => {
		const coincident: CrowdAgent[] = [
			{ id: "a", x: 0, z: 0, vx: 0, vz: 0, weight: 1 },
			{ id: "b", x: 0, z: 0, vx: 0, vz: 0, weight: 1 },
		];
		resolveAgentOverlaps(coincident, [], 3);
		expect(
			Math.hypot(coincident[0]!.x - coincident[1]!.x, coincident[0]!.z - coincident[1]!.z),
		).toBeGreaterThanOrEqual(MIN_AGENT_SEPARATION);

		const withSeated: CrowdAgent[] = [
			{ id: "seated", x: 2, z: 2, vx: 0, vz: 0, weight: 0 },
			{ id: "walker", x: 2.1, z: 2, vx: 0, vz: 0, weight: 1 },
		];
		resolveAgentOverlaps(withSeated, [], 3);
		expect(withSeated[0]!.x).toBe(2);
		expect(withSeated[0]!.z).toBe(2);
		expect(Math.hypot(withSeated[1]!.x - 2, withSeated[1]!.z - 2)).toBeGreaterThanOrEqual(
			MIN_AGENT_SEPARATION,
		);

		const wall = [{ minX: -1, maxX: 1, minZ: 0.4, maxZ: 0.62, label: "wall" }];
		const walled: CrowdAgent[] = [
			{ id: "south", x: 0, z: 0.1, vx: 0, vz: 0, weight: 1 },
			{ id: "north", x: 0, z: 0.0, vx: 0, vz: 0, weight: 1 },
		];
		resolveAgentOverlaps(walled, wall, 3);
		// Wall sits at z=0.4..0.62, so separation must keep agent center <= 0.4 - AGENT_RADIUS.
		expect(walled[0]!.z).toBeLessThanOrEqual(0.4 - AGENT_RADIUS + 0.002);
	});
});
