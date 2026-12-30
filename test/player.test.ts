import { describe, expect, it } from "bun:test";
import type { AABB } from "../web/src/engine/FloorLayout.ts";
import { HeadMotion, type StepEvent } from "../web/src/engine/player/HeadMotion.ts";
import { canSprint, type LocomotionState, type MoveIntent, SPRINT_SPEED, stepLocomotion, WALK_SPEED } from "../web/src/engine/player/Locomotion.ts";
import { Spring } from "../web/src/engine/player/math.ts";
import { raycastLayout } from "../web/src/engine/player/raycast.ts";
import { buildFloorLayout, PLAYER_RADIUS } from "../web/src/engine/FloorLayout.ts";

const still: MoveIntent = { forward: 0, right: 0, yaw: 0, sprint: false, crouch: false, grounded: true };
const start = (): LocomotionState => ({ x: 0, z: 0, vx: 0, vz: 0 });
const SCRIPT: Array<Partial<MoveIntent>> = [
	{ forward: 1 }, { forward: 1, sprint: true }, { forward: 1, sprint: true, yaw: 1.2 }, { right: 1, yaw: 1.2 },
	{ forward: -1, yaw: 0.4 }, {}, { forward: Math.SQRT1_2, right: -Math.SQRT1_2, sprint: true }, {},
];

/** Plays the script in half-second parts: a whole number of frames at 30, 60 and 144 fps. */
function play(fps: number, colliders: AABB[] = []) {
	const s = start();
	let length = 0;
	const corners: Array<[number, number]> = [];
	for (const part of SCRIPT) {
		for (let f = 0; f < fps / 2; f++) length += stepLocomotion(s, { ...still, ...part }, 1 / fps, PLAYER_RADIUS, colliders);
		corners.push([s.x, s.z]);
	}
	return { length, corners };
}

describe("player movement", () => {
	it("takes the same path at 30, 60 and 144 fps", () => {
		const walls: AABB[] = [{ minX: -20, maxX: 20, minZ: -3.2, maxZ: -3 }, { minX: 1.5, maxX: 2.4, minZ: -2, maxZ: 0 }];
		for (const colliders of [[], walls]) {
			const ref = play(144, colliders);
			for (const fps of [30, 60]) {
				const run = play(fps, colliders);
				expect(Math.abs(run.length / ref.length - 1)).toBeLessThan(0.02);
				run.corners.forEach(([x, z], k) => {
					expect(Math.hypot(x - ref.corners[k]![0], z - ref.corners[k]![1])).toBeLessThan(ref.length * 0.02);
				});
			}
		}
	});

	it("stops from a full sprint within 0.25 s, and faster than it starts", () => {
		for (const fps of [30, 60, 144]) {
			const s = { ...start(), vz: -SPRINT_SPEED };
			let t = 0;
			while (Math.hypot(s.vx, s.vz) > 0) { stepLocomotion(s, still, 1 / fps, PLAYER_RADIUS, []); t += 1 / fps; }
			expect(t).toBeLessThanOrEqual(0.25);
		}
		const s = start();
		let up = 0;
		while (Math.hypot(s.vx, s.vz) < WALK_SPEED * 0.95) { stepLocomotion(s, { ...still, forward: 1 }, 1 / 240, PLAYER_RADIUS, []); up += 1 / 240; }
		let down = 0;
		while (Math.hypot(s.vx, s.vz) > 0) { stepLocomotion(s, still, 1 / 240, PLAYER_RADIUS, []); down += 1 / 240; }
		expect(down).toBeLessThan(up);
	});

	it("reacts in the first frame", () => {
		const s = start();
		stepLocomotion(s, { ...still, forward: 1 }, 1 / 60, PLAYER_RADIUS, []);
		expect(Math.hypot(s.vx, s.vz)).toBeGreaterThan(WALK_SPEED * 0.15);
	});

	it("never passes a wall at sprint speed, at any angle or frame rate", () => {
		for (const thick of [0.22, 0.02]) {
			for (const dt of [1 / 144, 1 / 60, 1 / 30, 0.05]) {
				for (let yaw = -1.5; yaw <= 1.5; yaw += 0.1) {
					const s = { ...start(), z: 1.37 };
					for (let t = 0; t < 1.5; t += dt) stepLocomotion(s, { ...still, forward: 1, sprint: true, yaw }, dt, PLAYER_RADIUS, [{ minX: -50, maxX: 50, minZ: -thick, maxZ: 0 }]);
					expect(s.z).toBeGreaterThan(PLAYER_RADIUS - 0.001);
				}
			}
		}
	});

	it("slides along a wall with its tangential speed", () => {
		const s = { ...start(), z: 0.36 };
		for (let f = 0; f < 60; f++) stepLocomotion(s, { ...still, forward: 1, yaw: Math.PI / 4 }, 1 / 60, PLAYER_RADIUS, [{ minX: -50, maxX: 50, minZ: -1, maxZ: 0 }]);
		expect(Math.abs(s.vx)).toBeCloseTo(WALK_SPEED * Math.SQRT1_2, 1);
		expect(s.vz).toBeCloseTo(0, 3);
	});

	it("sprints only forwards, and loses some speed in a turn and backwards", () => {
		expect(canSprint({ forward: 0, sprint: true, crouch: false })).toBe(false);
		expect(canSprint({ forward: -1, sprint: true, crouch: false })).toBe(false);
		expect(canSprint({ forward: 1, sprint: true, crouch: false })).toBe(true);
		const s = { ...start(), vz: -SPRINT_SPEED };
		let slowest = Infinity;
		for (let f = 0; f < 60; f++) {
			stepLocomotion(s, { ...still, forward: 1, sprint: true, yaw: (f / 60) * Math.PI }, 1 / 60, PLAYER_RADIUS, []);
			slowest = Math.min(slowest, Math.hypot(s.vx, s.vz));
		}
		expect(slowest).toBeLessThan(SPRINT_SPEED * 0.97);
		expect(slowest).toBeGreaterThan(SPRINT_SPEED * 0.75);
	});
});

describe("head motion", () => {
	const walk = (fps: number, seconds: number, speed: number, comfort = 1) => {
		const h = new HeadMotion(), steps: StepEvent[] = [];
		let peak = 0, gaze = 0;
		h.onStep = (e) => steps.push(e);
		h.wake();
		for (let f = 0; f < seconds * fps; f++) {
			h.update({ dt: 1 / fps, travelled: speed / fps, speed, velRight: 0, yawRate: 0, sprinting: speed > 5, crouching: false, grounded: true, comfort });
			peak = Math.max(peak, Math.abs(h.up));
			if (f > fps) gaze = Math.max(gaze, Math.abs(h.right - h.yaw * 4.5));
		}
		return { h, steps, peak, gaze };
	};

	it("steps with alternating feet and a longer stride at speed, the same at every frame rate", () => {
		const slow = walk(60, 4, 3.4).steps, fast = walk(60, 4, 7).steps;
		slow.forEach((e, k) => { if (k) expect(e.foot).not.toBe(slow[k - 1]!.foot); });
		expect(fast.length).toBeGreaterThan(slow.length);
		expect(fast.length / slow.length).toBeLessThan(7 / 3.4);
		for (const fps of [30, 144]) expect(Math.abs(walk(fps, 4, 3.4).steps.length - slow.length)).toBeLessThanOrEqual(1);
	});

	it("keeps the gaze point steady, and moves far less with reduced motion", () => {
		expect(walk(60, 4, 3.4).gaze).toBeLessThan(1e-6);
		expect(walk(60, 4, 7, 0.12).peak).toBeLessThan(walk(60, 4, 7).peak * 0.25);
	});

	it("does not move a placed camera before the first input", () => {
		const h = new HeadMotion();
		for (let f = 0; f < 200; f++) h.update({ dt: 1 / 60, travelled: 0, speed: 0, velRight: 0, yawRate: 0, sprinting: false, crouching: false, grounded: true, comfort: 1 });
		expect([h.right, h.up, h.pitch, h.yaw, h.roll].every((v) => v === 0 || Math.abs(v) < 1e-12)).toBe(true);
	});

	it("solves springs exactly for any split of the time", () => {
		for (const zeta of [0.4, 1]) {
			const a = new Spring(18, zeta), b = new Spring(18, zeta);
			a.kick(0.1); b.kick(0.1);
			a.step(0.3, 0.1);
			for (let k = 0; k < 10; k++) b.step(0.3, 0.01);
			expect(a.x).toBeCloseTo(b.x, 10);
			expect(a.v).toBeCloseTo(b.v, 10);
		}
	});
});

describe("shot surfaces", () => {
	const l = buildFloorLayout([], ["alpha", "beta"]);
	it("finds walls, floor and ceiling with a normal that faces the shooter", () => {
		const z = (l.corridor.minZ + l.corridor.maxZ) / 2;
		const down = raycastLayout(l, 0, 1.6, z, 0, -1, 0, 40)!, up = raycastLayout(l, 0, 1.6, z, 0, 1, 0, 40)!;
		expect([down.surface, down.ny, down.t]).toEqual(["carpet", 1, 1.6]);
		expect([up.surface, up.ny]).toEqual(["ceiling", -1]);
		const wall = l.walls.find((w) => w.kind === "corridor" || w.kind === "room")!;
		const side = raycastLayout(l, wall.cx + wall.width / 2 + 0.5, (wall.baseY ?? 0) + wall.height / 2, wall.cz, -1, 0, 0, 5)!;
		expect(side.t).toBeLessThanOrEqual(0.5 + 1e-9);
		expect(side.nx).toBe(1);
	});
});
