import { describe, expect, it } from "bun:test";
import * as THREE from "three";
import { buildFloorLayout } from "../web/src/engine/FloorLayout.ts";
import { Rubble } from "../web/src/engine/props/Rubble.ts";
import { loadRapier } from "../web/src/engine/RagdollPhysics.ts";
import { WallBreaker } from "../web/src/engine/WallBreaker.ts";

let s = 11;
const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;

describe("a wall that falls", () => {
	it("comes down in slabs, comes apart, and lies still a few seconds later", async () => {
		const rubble = new Rubble(), layout = buildFloorLayout([], ["alpha", "beta"]);
		await loadRapier(); await Promise.resolve();
		let fell = 0;
		const walls = new WallBreaker(rubble, { changed: (_, colliders) => rubble.setSolids(colliders), bare: () => {}, clearMarks: () => {}, chips: () => {}, dust: () => {}, sound: (_a, _b, f) => { if (f) fell++; } }, rnd);
		walls.adopt(layout);
		rubble.setSolids(walls.damage.colliders());
		const w = walls.damage.walls.find((q) => !q.alongX && q.y0 === 0 && q.length > 4 && q.backed[0] === 0)!, dir = new THREE.Vector3(1, 0, 0);
		for (let u = 0.2; u < w.length; u += 0.45) walls.strike({ wall: w, u, v: 0.3, point: { x: w.mid, y: 0.3, z: w.u0 + u }, normal: { x: -1, y: 0, z: 0 }, dist: 1, concrete: false }, dir, "heavy");
		const log: number[] = [];
		for (let t = 0; t < 7; t++) { for (let i = 0; i < 60; i++) rubble.update(1 / 60); log.push(rubble.moving); }
		if (process.env.LOG) console.log(rubble.count, log.join(" "), (rubble as unknown as { pieces: Array<{ still: boolean; tips: number; half: number; vel: THREE.Vector3; pos: THREE.Vector3 }> }).pieces.filter((p) => !p.still).slice(0, 6).map((p) => `${p.tips} h${p.half.toFixed(2)} v${p.vel.length().toFixed(3)} y${p.pos.y.toFixed(2)}`).join(" | "));
		expect(fell).toBeGreaterThan(0);
		expect(rubble.count).toBeGreaterThan(40);
		expect(log.at(-1)!).toBeLessThan(rubble.count * 0.1);
		const ys = (rubble as unknown as { pieces: Array<{ pos: THREE.Vector3 }> }).pieces.map((p) => p.pos.y);
		expect(Math.min(...ys)).toBeGreaterThan(-0.05);
		rubble.dispose();
	}, 60_000);
});
