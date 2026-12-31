import { describe, expect, it } from "bun:test";
import * as THREE from "three";
import { joinGeometry, Packs } from "../web/src/engine/props/Packs.ts";

const wood = new THREE.MeshBasicMaterial(), steel = new THREE.MeshBasicMaterial();
const part = (x: number, m: THREE.Material) => { const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), m); mesh.position.x = x; mesh.rotation.y = 0.4; mesh.updateMatrixWorld(true); return { meshes: [mesh], body: { lying: true } }; };

describe("Packs", () => {
	it("joins still parts by material, and opens when one moves", () => {
		const p = new Packs<string>(), parts = [part(0, wood), part(3, wood), part(6, steel)], run = (s: number) => { for (let i = 0; i < s * 60; i++) p.update(1 / 60); };
		for (const q of parts) p.add("desk", q);
		parts[0]!.body.lying = false; run(3);
		expect(p.group.children.length).toBe(0);
		parts[0]!.body.lying = true; run(3);
		expect(p.group.children.length).toBe(2);
		const seen = new THREE.Camera().layers;
		expect(parts.every((q) => !q.meshes[0]!.layers.test(seen))).toBe(true);
		p.touch("desk");
		expect(p.group.children.length).toBe(0);
		expect(parts.every((q) => q.meshes[0]!.layers.test(seen))).toBe(true);
		p.dispose();
	});
	it("a joined mesh has the same triangles at the same places", () => {
		const a = part(2, wood).meshes[0]!, b = part(5, wood).meshes[0]!, g = joinGeometry([a, b]), v = new THREE.Vector3(), w = new THREE.Vector3(), n = a.geometry.index!.count;
		expect(g.index!.count).toBe(n * 2);
		for (let i = 0; i < n * 2; i++) {
			const m = i < n ? a : b;
			v.fromBufferAttribute(g.attributes.position!, g.index!.getX(i)); w.fromBufferAttribute(m.geometry.attributes.position!, m.geometry.index!.getX(i % n)).applyMatrix4(m.matrixWorld);
			expect(v.distanceTo(w)).toBeLessThan(1e-5);
		}
	});
});
