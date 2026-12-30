import { expect, test } from "bun:test";
import * as THREE from "three";
import { smoothBody } from "../web/src/engine/characters/SmoothBody";

/** A coarse skinned ball in two meshes that meet at the equator, like a head on a neck. */
function halves() {
	const root = new THREE.Group();
	for (const [name, from] of [["m_head", 0], ["m_body", Math.PI / 2]] as const) {
		const g = new THREE.SphereGeometry(1, 10, 4, 0, Math.PI * 2, from, Math.PI / 2), n = g.attributes.position!.count;
		g.setAttribute("skinIndex", new THREE.BufferAttribute(Uint8Array.from({ length: n * 4 }, (_, i) => (i % 4 === 0 ? i % 7 : i % 4)), 4));
		g.setAttribute("skinWeight", new THREE.BufferAttribute(Float32Array.from({ length: n * 4 }, (_, i) => [0.7, 0.3, 0, 0][i % 4]!), 4));
		root.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ name })));
	}
	return root;
}
const count = (o: THREE.Object3D) => (o as THREE.Mesh).geometry.attributes.position!.count;

test("subdivision rounds the form, keeps the first vertices, the seam and the skin weights", () => {
	const flat = halves(), root = halves();
	expect(smoothBody(root)).toBeGreaterThan(0);
	expect(smoothBody(root)).toBe(0);
	const rim: string[][] = [];
	root.children.forEach((o, i) => {
		const g = (o as THREE.Mesh).geometry, p = g.attributes.position!, w = g.attributes.skinWeight!, base = count(flat.children[i]!);
		expect([...p.array.slice(0, base * 3)]).toEqual([...(flat.children[i] as THREE.Mesh).geometry.attributes.position!.array]);
		const ring: string[] = [];
		for (let k = 0; k < p.count; k++) {
			// The chord of an edge lies up to 8 % inside the ball.
			expect(Math.hypot(p.getX(k), p.getY(k), p.getZ(k))).toBeGreaterThan(0.985);
			expect(w.getX(k) + w.getY(k) + w.getZ(k) + w.getW(k)).toBeCloseTo(1, 5);
			if (Math.abs(p.getY(k)) < 1e-4) ring.push(`${p.getX(k).toFixed(4)},${p.getZ(k).toFixed(4)}`.replaceAll("-0.0000", "0.0000"));
		}
		rim.push([...new Set(ring)].sort());
	});
	expect(rim[0]!.length).toBe(20);
	expect(rim[0]).toEqual(rim[1]!);
});
