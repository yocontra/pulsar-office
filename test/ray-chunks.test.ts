import { describe, expect, it } from "bun:test";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { raycastMesh } from "../web/src/engine/props/RayChunks.ts";

let s = 5;
const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
const parts = Array.from({ length: 60 }, () => new THREE.SphereGeometry(0.25 + rnd() * 0.5, 14, 10).translate(rnd() * 10, rnd() * 3, rnd() * 10));
const mesh = new THREE.Mesh(mergeGeometries(parts), new THREE.MeshBasicMaterial());
mesh.position.set(3, 0.2, -4); mesh.rotation.y = 0.7; mesh.updateMatrixWorld(true);

/** All hits of both ways, for many rays. */
function compare(rays: number): number {
	let hits = 0;
	for (let i = 0; i < rays; i++) {
		const o = new THREE.Vector3(rnd() * 14, rnd() * 3, -4 - rnd() * 12), d = mesh.localToWorld(new THREE.Vector3(rnd() * 10, rnd() * 3, rnd() * 10)).sub(o).normalize(), c = new THREE.Raycaster(o, d, 0, 4 + rnd() * 12);
		const a: THREE.Intersection[] = [], b: THREE.Intersection[] = [];
		THREE.Mesh.prototype.raycast.call(mesh, c, a); raycastMesh(mesh, c, b);
		expect(b.map((h) => [h.faceIndex, h.distance])).toEqual(a.map((h) => [h.faceIndex, h.distance]));
		hits += a.length;
	}
	return hits;
}

describe("rays against large meshes", () => {
	it("finds the same hits as three.js", () => {
		expect(mesh.geometry.index!.count / 3).toBeGreaterThan(1500);
		expect(compare(300)).toBeGreaterThan(50);
		expect(mesh.geometry.drawRange).toEqual({ start: 0, count: Infinity });
	});
	it("sees that triangles were taken away", () => {
		const g = mesh.geometry, rest = Array.from(g.index!.array).slice(0, Math.floor(g.index!.count / 2 / 3) * 3);
		g.setIndex(rest);
		expect(compare(300)).toBeGreaterThan(20);
		(g.index!.array as Uint16Array).fill(0, 0, 3000); g.index!.needsUpdate = true;
		compare(100);
	});
});
