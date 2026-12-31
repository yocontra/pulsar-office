import { describe, expect, it } from "bun:test";
import { buildFloorLayout } from "../web/src/engine/FloorLayout.ts";
import { RoomGraph } from "../web/src/engine/RoomCulling.ts";
import { serviceGaps } from "../web/src/engine/WallDamage.ts";
import { DemoSimulator } from "../web/src/net/demo-sim.ts";

const layout = buildFloorLayout(new DemoSimulator().snapshot().agents, []);
const graph = new RoomGraph(layout);
const HALF = 0.98;
/** Concrete ends of the service gaps that stand on the floor. */
const ends = serviceGaps(layout).flatMap((g) => g.caps).filter((c) => c.minY < 1);

/** Walks many rays through the real walls and reports every room that a ray reaches. */
function reached(x: number, z: number, yaw: number): Set<string> {
	const out = new Set<string>();
	for (let a = -HALF; a <= HALF; a += 0.01) {
		const dx = Math.cos(yaw + a), dz = Math.sin(yaw + a);
		for (let t = 0; t < 60; t += 0.05) {
			const px = x + dx * t, pz = z + dz * t;
			// At eye height a lintel does not block; only walls that stand on the floor do.
			if (layout.walls.some((w) => (w.baseY ?? 0) < 1 && Math.abs(px - w.cx) < w.width / 2 && Math.abs(pz - w.cz) < w.depth / 2)) break;
			if (ends.some((c) => px > c.minX && px < c.maxX && pz > c.minZ && pz < c.maxZ)) break;
			const q = graph.zoneAt(px, pz, -0.2);
			if (q) out.add(q.id);
		}
	}
	return out;
}

describe("RoomGraph", () => {
	it("never hides a room that a straight line of sight reaches", () => {
		let checked = 0;
		for (const q of graph.zones) {
			for (const [fx, fz] of [[0.5, 0.5], [0.15, 0.2], [0.85, 0.8]] as const) {
				const x = q.minX + (q.maxX - q.minX) * fx, z = q.minZ + (q.maxZ - q.minZ) * fz;
				for (let yaw = 0; yaw < 6.2; yaw += 0.78) {
					const seen = graph.visibleFrom(x, z, Math.cos(yaw), Math.sin(yaw), HALF);
					for (const id of reached(x, z, yaw)) {
						expect(seen === null || seen.has(id), `${id} from ${q.id} yaw ${yaw.toFixed(2)}`).toBe(true);
						checked++;
					}
				}
			}
		}
		expect(checked).toBeGreaterThan(200);
	}, 60_000);

	it("hides most of the floor from inside a room that faces away from its door", () => {
		const r = layout.rooms[0]!;
		const seen = graph.visibleFrom((r.minX + r.maxX) / 2, (r.minZ + r.maxZ) / 2, -r.door.normalX, -r.door.normalZ, HALF)!;
		expect([...seen.keys()]).toEqual([r.id]);
	});
});
