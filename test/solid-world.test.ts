import { describe, expect, it } from "bun:test";
import * as THREE from "three";
import { rayCapsule } from "../web/src/engine/rayCapsule.ts";
import { buildSolidWorld } from "../web/src/engine/SolidMap.ts";
import { OCC_CELLS, OCC_PER_CELL, OccluderGrid } from "../web/src/engine/gi/OccluderGrid.ts";
import { batCrack, footstep, hurt } from "../web/src/engine/audio/synth.ts";

const v = (x: number, y: number, z: number) => ({ x, y, z });

describe("bullets", () => {
	const hit = (y: number) => rayCapsule(v(0, y, 5), v(0, 0, -1), v(0, 1.2, 0), v(0, 1.3, 0), 0.1);
	it("hit inside the radius, at the surface, and miss above it", () => {
		expect(hit(1.25)?.t).toBeCloseTo(4.9, 3);
		expect(hit(1.39)).not.toBeNull();
		expect(hit(1.41)).toBeNull();
		expect(hit(1.09)).toBeNull();
	});
	it("do not hit what is behind", () => expect(rayCapsule(v(0, 1.25, 5), v(0, 0, 1), v(0, 1.2, 0), v(0, 1.3, 0), 0.1)).toBeNull());
	it("hit a capsule end-on", () => expect(rayCapsule(v(0, 0, 5), v(0, 0, -1), v(0, 0, 1), v(0, 0, 0), 0.1)).not.toBeNull());
});

describe("solid world", () => {
	const box = (w: number, h: number, d: number, x: number, y: number, z: number, mat = new THREE.MeshBasicMaterial()) => {
		const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
		m.position.set(x, y, z);
		return m;
	};
	const bounds = { minX: -5, maxX: 5, minZ: -5, maxZ: 5 };
	const solidAt = (boxes: ReturnType<typeof buildSolidWorld>["boxes"], x: number, z: number, r = 0.36) =>
		boxes.some((b) => Math.hypot(x - Math.max(b.minX, Math.min(x, b.maxX)), z - Math.max(b.minZ, Math.min(z, b.maxZ))) < r);
	it("stops a body at a cabinet, not at a rug, a sign or a decal", () => {
		const g = new THREE.Group();
		g.add(box(1, 1.2, 0.5, 2, 0.6, 0), box(2, 0.02, 2, -3, 0.01, 0), box(0.6, 0.3, 0.1, -3, 2.4, 3), box(1, 1, 0.01, -3, 1, -3, new THREE.MeshBasicMaterial({ depthWrite: false })));
		const b = buildSolidWorld([g], bounds, [], []).boxes;
		expect(solidAt(b, 2, 0.4)).toBe(true);
		expect(solidAt(b, 2, 0.75)).toBe(false);
		for (const [x, z] of [[-3, 0], [-3, 3], [-3, -3]] as const) expect(solidAt(b, x, z)).toBe(false);
	});
	it("knows how high a table is, and what stands on it", () => {
		const g = new THREE.Group();
		g.add(box(1.6, 0.75, 0.8, 0, 0.375, 0), box(0.4, 0.4, 0.4, 0.5, 0.95, 0));
		const w = buildSolidWorld([g], bounds, [], [{ minX: -0.8, maxX: 0.8, minZ: -0.4, maxZ: 0.4 }]);
		expect(w.support(-0.3, 0, 1)).toBeCloseTo(0.75, 1);
		expect(w.support(-0.3, 0, 0.5)).toBe(0);
		expect(solidAt(w.around(-0.3, 0, 0, 0.14, []), -0.3, 0)).toBe(true);
		expect(solidAt(w.around(-0.3, 0, 0.75, 0.14, []), -0.3, 0, 0.2)).toBe(false);
		expect(solidAt(w.around(0.5, 0, 0.75, 0.14, []), 0.5, 0, 0.2)).toBe(true);
	});
	it("keeps a doorway open", () => {
		const g = new THREE.Group();
		g.add(box(4, 2, 0.1, 0, 1, 0));
		expect(solidAt(buildSolidWorld([g], bounds, [{ minX: -0.6, maxX: 0.6, minZ: -0.7, maxZ: 0.7 }], []).boxes, 0, 0)).toBe(false);
	});
});

describe("contact shadow cells", () => {
	it("list the box near by and nothing far away", () => {
		const g = new OccluderGrid();
		g.fill([{ x: 1, y: 0, z: 1, w: 1 }], 1, 0, 0);
		const first = (x: number, z: number) => g.bytes[(Math.floor((z - g.origin.y) * 2) * OCC_CELLS + Math.floor((x - g.origin.x) * 2)) * OCC_PER_CELL];
		expect(first(1.2, 1.2)).toBe(0);
		expect(first(5, 5)).toBe(255);
	});
	it("keep the strongest boxes when a cell is full", () => {
		const g = new OccluderGrid(), many = Array.from({ length: 40 }, (_, i) => ({ x: i < 39 ? 3 : 0.2, y: 0, z: 0.2, w: 16 }));
		g.fill(many, 40, 0, 0);
		const at = (Math.floor((0.2 - g.origin.y) * 2) * OCC_CELLS + Math.floor((0.2 - g.origin.x) * 2)) * OCC_PER_CELL;
		expect([...g.bytes.slice(at, at + OCC_PER_CELL)]).toContain(39);
	});
});

describe("carpet steps", () => {
	it("are dull: hiss stays well under the thud, or it sounds like snow", () => {
		for (const part of ["heel", "toe"] as const) {
			const sr = 48000, x = footstep("carpet", part, sr, 1000);
			// One-pole split at 1.2 kHz.
			let lp = 0, lo = 0, hi = 0;
			const k = 1 - Math.exp((-2 * Math.PI * 1200) / sr);
			for (const s of x) { lp += (s - lp) * k; lo += lp * lp; hi += (s - lp) ** 2; }
			expect(10 * Math.log10(hi / lo)).toBeLessThan(-9);
		}
	});
});

describe("hits", () => {
	const sr = 48000;
	/** Pitch by autocorrelation over 60 ms. */
	const pitch = (x: Float32Array, at: number) => {
		const n = 0.06 * sr, s = Math.floor(at * sr);
		let best = 0, lag = 0;
		for (let l = Math.floor(sr / 420); l < sr / 70; l++) {
			let c = 0;
			for (let i = 0; i < n; i++) c += x[s + i]! * x[s + i + l]!;
			if (c > best * 1.02) { best = c; lag = l; }
		}
		return sr / lag;
	};
	it("a cry is voiced, falls in pitch, and differs between two people", () => {
		const m = hurt(false, sr, 10400), f = hurt(true, sr, 10400);
		expect(pitch(m, 0.05)).toBeGreaterThan(pitch(m, 0.22) * 1.1);
		expect(pitch(f, 0.05)).toBeGreaterThan(pitch(m, 0.05) * 1.3);
		expect(m.length / sr).toBeLessThan(0.6);
	});
	it("a bat cracks: the peak comes at once and is gone in a tenth of a second", () => {
		const x = batCrack(sr, 10200), rms = (a: number, b: number) => Math.sqrt(x.slice(a * sr, b * sr).reduce((s, v) => s + v * v, 0) / ((b - a) * sr));
		expect(x.findIndex((v) => Math.abs(v) > 0.6)).toBeLessThan(0.004 * sr);
		expect(rms(0, 0.01)).toBeGreaterThan(rms(0.1, 0.14) * 20);
	});
});

describe("a broken thing", () => {
	it("does not stay behind as an invisible wall, and its neighbour stays", async () => {
		const THREE = await import("three");
		const { buildSolidWorld } = await import("../web/src/engine/SolidMap.ts");
		const g = new THREE.Group();
		for (const x of [2, 4]) { const m = new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.4, 0.4), new THREE.MeshBasicMaterial()); m.position.set(x, 0.7, 2); g.add(m); }
		const w = buildSolidWorld([g], { minX: 0, maxX: 6, minZ: 0, maxZ: 4 }, [], []);
		expect(w.boxes.some((b) => b.maxX < 3)).toBe(true);
		expect(w.support(2, 2, 2)).toBeGreaterThan(1.3);
		w.remove(1.8, 2.2, 1.8, 2.2, 0);
		expect(w.boxes.some((b) => b.maxX < 3)).toBe(false);
		expect(w.boxes.some((b) => b.minX > 3)).toBe(true);
		expect(w.support(2, 2, 2)).toBe(0);
	});
	it("one steps over the stump of a broken wall, but not over a whole wall or a low table", () => {
		const w = buildSolidWorld([], { minX: 0, maxX: 6, minZ: 0, maxZ: 4 }, [], []), at = (label: string, maxY: number) => { w.boxes.length = 0; w.boxes.push({ minX: 1, maxX: 3, minZ: 1.9, maxZ: 2.1, minY: 0, maxY, label }); return w.around(2, 1.5, 0, 0.14, []).length; };
		expect(at("wall-room", 0.25)).toBe(0);
		expect(at("wall-room", 0.5)).toBe(1);
		expect(at("coffee-table", 0.25)).toBe(1);
	});
});
