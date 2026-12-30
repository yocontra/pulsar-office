import { describe, expect, it } from "bun:test";
import * as THREE from "three";
import { loadRapier } from "../web/src/engine/RagdollPhysics.ts";
import { brokenOutline, pieceGeometry, Rubble } from "../web/src/engine/props/Rubble.ts";

const look = { front: 0xffffff, back: 0x998877, layers: [[1, 0xeeeeee], [4, 0x333333], [1, 0xeeeeee]] as const };
let s = 7;
const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
const piece = (y: number, thick = 0.1) => ({ outline: brokenOutline(0.8, 0.6, rnd), thick, look, pos: { x: 0, y, z: 0 }, quat: new THREE.Quaternion() });
const run = (r: Rubble, sec: number) => { for (let i = 0; i < sec * 60; i++) r.update(1 / 60); };
const heights = (r: Rubble) => (r as unknown as { pieces: Array<{ pos: THREE.Vector3 }> }).pieces.map((p) => p.pos.y);

describe("Rubble", () => {
	it("faces of a piece point outwards", () => {
		const g = pieceGeometry(piece(0)), p = g.attributes.position!, i = g.index!, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
		for (let k = 0; k < i.count; k += 3) {
			a.fromBufferAttribute(p, i.getX(k)); b.fromBufferAttribute(p, i.getX(k + 1)); c.fromBufferAttribute(p, i.getX(k + 2));
			const f = b.clone().sub(a).cross(c.clone().sub(a));
			if (f.length() > 1e-9) expect(f.dot(n.fromBufferAttribute(g.attributes.normal!, i.getX(k)))).toBeGreaterThan(0);
		}
	});
	it("pieces fall, lie on a table, and fall again when the table goes", async () => {
		const r = new Rubble();
		await loadRapier(); await Promise.resolve();
		const table = { minX: -1, maxX: 1, minZ: -1, maxZ: 1, minY: 0, maxY: 0.75 };
		r.setSolids([table]);
		r.add({ ...piece(1.6), quat: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.6) });
		run(r, 5);
		expect(r.moving).toBe(0);
		expect(heights(r)[0]).toBeCloseTo(0.8, 1);
		r.setSolids([]);
		run(r, 5);
		expect(heights(r)[0]).toBeLessThan(0.2);
		r.dispose();
	});
	it("keeps the number of pieces limited", async () => {
		const r = new Rubble();
		await loadRapier(); await Promise.resolve();
		for (let i = 0; i < 450; i++) { r.add({ ...piece(0.3 + (i % 9) * 0.2, 0.03), pos: { x: i % 20, y: 0.3, z: Math.floor(i / 20) } }); }
		expect(r.count).toBeLessThanOrEqual(419);
		r.dispose();
	});
});
