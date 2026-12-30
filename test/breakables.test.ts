import { describe, expect, it } from "bun:test";
import * as THREE from "three";
import { Breakables, batchParts } from "../web/src/engine/props/Breakables.ts";
import { Batch } from "../web/src/engine/props/PropKit.ts";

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
