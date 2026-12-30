/** Furniture-scale dressing: one small story per room, built from the shared batches. */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import type { FloorLayout } from "../FloorLayout.ts";
import { cartonsOf, type Place, placer, placerFrom } from "./Furniture.ts";
import { Batch, lathe, mat, type PrintAtlas, type Rect, tube } from "./PropKit.ts";
import { CAFE_TOP_Y, CONF_TOP_Y, COUNTER_TOP_Y, type FurniturePiece, LOBBY_BENCH, LOBBY_TABLE, pick, type PropPlan, type Rng, seeded, span } from "./PropPlan.ts";

export interface StoryKit {
	matte: Batch; satin: Batch; metal: Batch; print: Batch; walnut: Batch; pane: Batch;
	atlas: PrintAtlas;
	/** Sheet pinned to a wall; yaw is the outward direction. */
	pinned: (rect: Rect, x: number, y: number, z: number, yaw: number, w: number, h: number, roll: number, tint?: number) => void;
	frame: (rect: Rect, x: number, y: number, z: number, yaw: number, w: number, h: number, roll: number) => void;
}

const UP = -Math.PI / 2;
const STEEL = 0xb9bcbc, BRASS = 0xb08a3e, KRAFT = 0xa07c50, CHAR = 0x36393a, OXBLOOD = 0x4a2622;
const quad = new THREE.PlaneGeometry(1, 1);
const cube = new THREE.BoxGeometry(1, 1, 1);

const rbox = (w: number, h: number, d: number, r: number, seg = 2) => new RoundedBoxGeometry(w, h, d, seg, r);

/** Flat plate cut to a shape in the floor plane (x, z), from y0 to y1, with a soft edge. */
const plate = (pts: Array<[number, number]>, y0: number, y1: number, soft = 0.002, hole?: [number, number, number]) => {
	const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
	if (hole) shape.holes.push(new THREE.Path().absarc(hole[0], -hole[1], hole[2], 0, Math.PI * 2, true));
	return new THREE.ExtrudeGeometry(shape, { depth: y1 - y0 - soft * 2, bevelEnabled: true, bevelSize: soft, bevelOffset: -soft, bevelThickness: soft, bevelSegments: 2, curveSegments: 24 }).rotateX(-Math.PI / 2).translate(0, y0 + soft, 0);
};
/** Part of a printed cell, in pixels of a `w` x `h` drawing. */
const crop = (c: Rect, w: number, h: number, x: number, y: number, cw: number, ch: number): Rect => ({ u: c.u + (x / w) * c.w, v: c.v + (1 - (y + ch) / h) * c.h, w: (cw / w) * c.w, h: (ch / h) * c.h });

export function buildRoomStories(layout: FloorLayout, plan: PropPlan, kit: StoryKit): void {
	const { matte, satin, metal, print, walnut, pane, atlas, pinned, frame } = kit;
	const story = atlas.story;
	const flat = (rect: Rect, m: THREE.Matrix4, tint = 0xffffff) => print.add(quad, m, tint, rect);

	/** Loose heap of folders and sheets; the pile leans more as it grows. */
	const heap = (r: Rng, at: Place, w: number, d: number, h: number, lean: number) => {
		let y = 0;
		while (y < h) {
			const t = span(r, 0.006, 0.02), k = y / h;
			const folder = r() < 0.35;
			matte.add(cube, at(lean * k * k + span(r, -0.012, 0.012), y + t / 2, span(r, -0.012, 0.012), span(r, -0.2, 0.2) * (0.3 + k), 0, span(r, -0.02, 0.02) * k, [w * (folder ? 1.06 : 1), t * 0.94, d * (folder ? 1.04 : 1)]), folder ? pick(r, [0xc9a866, 0xb8945a, 0x8d9c7a]) : pick(r, [0xe6e2d4, 0xdfd9c6, 0xebe8dd]));
			y += t;
		}
		flat(pick(r, atlas.pages), at(lean, y + 0.001, 0, span(r, -0.2, 0.2), UP, 0, [w * 0.98, d * 0.98, 1]));
	};
	/** Wire tray, open to +Z. */
	const tray = (at: Place, w: number, d: number) => {
		metal.add(cube, at(0, 0.004, 0, 0, 0, 0, [w, 0.003, d]), 0x4a5253);
		for (const s of [-1, 1]) metal.add(cube, at((s * w) / 2, 0.03, 0, 0, 0, 0, [0.004, 0.056, d]), 0x4a5253);
		metal.add(cube, at(0, 0.03, -d / 2, 0, 0, 0, [w, 0.056, 0.004]), 0x4a5253);
	};
	/** Labels of the cartons in Furniture.ts, each one stuck on by hand. */
	const labels = (p: FurniturePiece) => cartonsOf(p).forEach((c, i) => {
		const m = placerFrom(c.m);
		flat(story.label.get(c.label)!, m(((i * 37) % 5 - 3) * 0.012, c.h * 0.6, c.d / 2 + (c.open ? 0.0072 : 0.0025), 0, 0, [0.03, -0.05, 0.015, -0.02][i % 4]!, [Math.min(0.24, c.w * 0.62), Math.min(0.06, c.w * 0.155), 1]));
	});
	const easel = (at: Place, rect: Rect) => {
		for (const s of [-1, 1]) walnut.add(cube, at(s * 0.2, 0.86, 0.02, 0, -0.13, s * 0.1, [0.032, 1.74, 0.022]), 0xffffff);
		walnut.add(cube, at(0, 0.8, -0.24, 0, 0.2, 0, [0.03, 1.62, 0.022]), 0xffffff);
		walnut.add(cube, at(0, 0.74, 0.075, 0, -0.13, 0, [0.72, 0.03, 0.05]), 0xffffff);
		matte.add(cube, at(0, 1.22, 0.02, 0, -0.13, 0, [0.7, 0.96, 0.014]), 0x5b4a38);
		matte.add(cube, at(0, 1.225, 0.0315, 0, -0.13, 0, [0.655, 0.915, 0.012]), 0xe9e5da);
		flat(rect, at(0, 1.2245, 0.0385, 0, -0.13, 0, [0.65, 0.91, 1]));
		metal.add(cube, at(0, 1.672, -0.022, 0, -0.13, 0, [0.66, 0.035, 0.03]), STEEL);
		for (const [x, c] of [[-0.16, 0x1f3f7a], [-0.02, 0x8a1f22], [0.13, 0x343a3c]] as const) satin.add(new THREE.CylinderGeometry(0.009, 0.009, 0.13, 10).rotateZ(Math.PI / 2), at(x, 0.766, 0.09, 0.1), c);
	};

	const build: Record<FurniturePiece["kind"], (p: FurniturePiece, at: Place, r: Rng) => void> = {
		sofa: () => {},
		lowTable: (p, at) => {
			walnut.add(rbox(p.hx * 2, 0.035, p.hz * 2, 0.012), at(0, p.h - 0.0175, 0), 0xffffff);
			for (const s of [-1, 1]) for (const q of [-1, 1]) walnut.add(new THREE.CylinderGeometry(0.016, 0.01, p.h - 0.03, 10), at(s * (p.hx - 0.07), (p.h - 0.03) / 2, q * (p.hz - 0.06), 0, q * 0.1, s * -0.1), 0xffffff);
			satin.add(lathe([[0, 0], [0.07, 0], [0.085, 0.03], [0.076, 0.032], [0.062, 0.01], [0, 0.01]], 32), at(0.26, p.h, 0.05), 0x2f5d4c);
			for (let i = 0; i < 5; i++) matte.add(new THREE.CylinderGeometry(0.004, 0.004, 0.03 + (i % 3) * 0.008, 8).rotateZ(Math.PI / 2), at(0.26 + Math.cos(i * 1.9) * 0.03, p.h + 0.016, 0.05 + Math.sin(i * 1.9) * 0.03, i * 1.3), i % 2 ? 0xe2dccb : 0xb98a4a);
			for (let i = 0; i < 3; i++) { matte.add(cube, at(-0.16, p.h + 0.003 + i * 0.006, 0, 0.1 + i * 0.22, 0, 0, [0.208, 0.0055, 0.277]), 0xe5e0d0); if (i === 2) flat(atlas.mags[2]!, at(-0.16, p.h + 0.0186, 0, 0.54, UP, 0, [0.21, 0.28, 1])); }
			// Second place, golf
			const cup = at(0.06, p.h, -0.13);
			walnut.add(new THREE.CylinderGeometry(0.036, 0.042, 0.035, 24), cup.clone().multiply(mat(0, 0.0175, 0)), 0xffffff);
			metal.add(lathe([[0, 0.035], [0.02, 0.036], [0.008, 0.05], [0.007, 0.085], [0.022, 0.1], [0.04, 0.13], [0.045, 0.18], [0.041, 0.18], [0.035, 0.135], [0, 0.105]], 28), cup, BRASS);
			for (const s of [-1, 1]) metal.add(tube([[s * 0.042, 0.17, 0], [s * 0.07, 0.165, 0], [s * 0.066, 0.13, 0], [s * 0.034, 0.12, 0]], 0.004, 14, 8), cup, BRASS);
		},
		cabinet: (p, at, r) => {
			const c = [0x8b9184, 0x7f8679][p.variant % 2]!;
			satin.add(rbox(p.hx * 2 - 0.006, p.h - 0.03, p.hz * 2 - 0.03, 0.006, 1), at(0, p.h / 2 + 0.012, -0.012), c);
			matte.add(cube, at(0, 0.015, -0.02, 0, 0, 0, [p.hx * 2 - 0.05, 0.03, p.hz * 2 - 0.08]), CHAR);
			for (let i = 0; i < 4; i++) {
				const y = 0.05 + (i + 0.5) * ((p.h - 0.07) / 4), out = p.variant === 1 && i === 2 ? 0.34 : 0;
				satin.add(rbox(p.hx * 2 - 0.03, (p.h - 0.07) / 4 - 0.012, 0.022, 0.005), at(0, y, p.hz - 0.018 + out), c);
				metal.add(rbox(0.1, 0.014, 0.022, 0.005), at(0, y + 0.035, p.hz + 0.005 + out), STEEL);
				flat(story.label.get(["A - A", "A - A (CONT.)", "MISC.", "B - Z"][i]!)!, at(0, y + 0.075, p.hz - 0.0062 + out, 0, 0, 0, [0.09, 0.0225, 1]));
				if (!out) continue;
				for (const s of [-1, 1]) metal.add(cube, at(s * (p.hx - 0.03), y - 0.02, p.hz + out / 2 - 0.02, 0, 0, 0, [0.004, 0.2, out]), 0x8d938f);
				for (let k = 0; k < 14; k++) matte.add(cube, at(span(r, -0.008, 0.008), y + 0.005 + span(r, 0, 0.05), p.hz - 0.01 + k * 0.022, 0, span(r, -0.12, 0.2), span(r, -0.04, 0.04), [p.hx * 2 - 0.09, 0.235, 0.004 + r() * 0.008]), pick(r, [0xc9a866, 0xb8945a, 0xd2b67a, 0xe6e2d4]));
			}
			if (p.variant === 0) heap(r, placerFrom(at(0, p.h - 0.002, 0.02, 0.1)), 0.23, 0.31, 0.2, 0.03);
			else satin.add(lathe([[0, 0], [0.07, 0], [0.09, 0.1], [0.094, 0.13], [0.086, 0.13], [0.08, 0.1], [0, 0.09]], 28), at(0.03, p.h - 0.002, 0.05), 0xb9b09a);
		},
		archive: (p, _at, r) => {
			labels(p);
			const m = placerFrom(cartonsOf(p)[1]!.m);
			for (let k = 0; k < 16; k++) matte.add(cube, m(span(r, -0.01, 0.01), 0.15 + span(r, 0, 0.045), -p.hz + 0.05 + k * 0.0195, 0, span(r, -0.16, 0.16), span(r, -0.05, 0.05), [0.33, 0.22, 0.003 + r() * 0.01]), pick(r, [0xc9a866, 0xe6e2d4, 0xdfd9c6, 0xd2b67a]));
		},
		coatStand: (_p, at) => {
			walnut.add(new THREE.CylinderGeometry(0.016, 0.02, 1.74, 14), at(0, 0.89, 0), 0xffffff);
			for (let i = 0; i < 4; i++) {
				const a = (i * Math.PI) / 2 + 0.3;
				walnut.add(tube([[0, 0.1, 0], [0.1, 0.09, 0], [0.2, 0.035, 0], [0.235, 0.012, 0]], 0.012, 12, 8), at(0, 0, 0, a), 0xffffff);
				walnut.add(tube([[0, 1.62, 0], [0.08, 1.64, 0], [0.13, 1.69, 0], [0.135, 1.74, 0]], 0.008, 12, 8), at(0, 0, 0, a), 0xffffff);
			}
			walnut.add(new THREE.SphereGeometry(0.026, 16, 12), at(0, 1.775, 0), 0xffffff);
			// A hat that nobody has claimed. The overcoat is in Furniture.ts.
			matte.add(lathe([[0.15, 0], [0.152, 0.006], [0.09, 0.012], [0.086, 0.09], [0.06, 0.112], [0, 0.098]], 28), at(-0.09, 1.73, 0.03, 0, 0.18, 0.3), 0x36393c);
			satin.add(lathe([[0.0915, 0.014], [0.0905, 0.036], [0.088, 0.036]], 28), at(-0.09, 1.73, 0.03, 0, 0.18, 0.3), 0x363a3c);
		},
		lockers: (p, at) => {
			const n = 4, w = (p.hx * 2) / n, d = p.hz * 2;
			for (let i = 0; i < n; i++) {
				const x = (i - (n - 1) / 2) * w, open = i === 2, c = [0x4f6158, 0x4a5c54, 0x4f6158, 0x54665d][i]!;
				for (const s of [-1, 1]) satin.add(cube, at(x + s * (w / 2 - 0.004), p.h / 2 + 0.03, -0.01, 0, 0, 0, [0.006, p.h - 0.06, d - 0.02]), c);
				satin.add(cube, at(x, p.h - 0.004, -0.01, 0, 0, 0, [w, 0.008, d - 0.02]), c).add(cube, at(x, 0.07, -0.01, 0, 0, 0, [w, 0.008, d - 0.02]), c).add(cube, at(x, p.h / 2 + 0.03, -d / 2 + 0.006, 0, 0, 0, [w, p.h - 0.06, 0.006]), 0x3a4842);
				const door = placerFrom(at(x - w / 2 + 0.006, 0, d / 2 - 0.018, open ? -1.05 : 0));
				satin.add(rbox(w - 0.014, p.h - 0.11, 0.018, 0.004, 1), door(w / 2 - 0.006, p.h / 2 + 0.03, 0), c);
				for (let k = 0; k < 6; k++) for (const y of [p.h - 0.2, 0.26]) matte.add(cube, door(w / 2 - 0.006, y - k * 0.022, 0.0092, 0, 0, 0, [w * 0.5, 0.006, 0.001]), 0x363a38);
				metal.add(rbox(0.018, 0.1, 0.022, 0.005), door(w - 0.05, p.h * 0.52, 0.016), STEEL);
				flat(story.label.get(["LOCKER 1", "LOCKER 2", "LOCKER 3", "LOCKER 4"][i]!)!, door(w / 2 - 0.006, p.h - 0.375, 0.0102, 0, 0, 0, [0.12, 0.03, 1]));
				if (i === 3) for (const s of [-1, 1]) matte.add(cube, door(w / 2 - 0.006, p.h * 0.62, 0.0106, 0, 0, s * 0.75, [w * 1.25, 0.045, 0.001]), 0xc8a62e);
				if (i === 3) flat(story.label.get("DO NOT OPEN")!, door(w / 2 - 0.006, p.h * 0.62, 0.0126, 0, 0, -0.05, [0.26, 0.065, 1]));
				if (!open) continue;
				// Locker 3: an apron, one boot, and a lunch from another decade.
				matte.add(cube, at(x, 1.5, -0.02, 0, 0, 0, [w - 0.02, 0.006, d - 0.05]), 0x3a4842);
				metal.add(tube([[x - 0.13, 1.33, -0.03], [x, 1.41, -0.03], [x + 0.13, 1.33, -0.03]], 0.004, 14, 6), at(0, 0, 0), STEEL).add(tube([[x, 1.41, -0.03], [x, 1.455, -0.03], [x + 0.018, 1.47, -0.03], [x + 0.03, 1.455, -0.03]], 0.003, 12, 6), at(0, 0, 0), STEEL);
				const apron = lathe([[0.03, 1.4], [0.09, 1.37], [0.135, 1.31], [0.14, 1.05], [0.15, 0.72], [0.14, 0.72], [0.02, 1.36]], 28), v = apron.attributes.position!;
				for (let k = 0; k < v.count; k++) { const a = Math.atan2(v.getZ(k), v.getX(k)), f = 1 + 0.1 * Math.sin(a * 5 + 1) * Math.max(0, 1.36 - v.getY(k)); v.setX(k, v.getX(k) * f); v.setZ(k, v.getZ(k) * f * 0.42); }
				apron.computeVertexNormals();
				matte.add(apron, at(x, 0, -0.03), 0x55604f);
				satin.add(rbox(0.1, 0.26, 0.11, 0.03, 3), at(x - 0.06, 0.2, -0.04), 0x3b3936).add(rbox(0.1, 0.09, 0.25, 0.035, 3), at(x - 0.06, 0.12, 0.03), 0x3b3936);
				satin.add(rbox(0.22, 0.14, 0.13, 0.03, 3), at(x, 1.575, 0.02, 0.1), 0x7e2a22);
			}
		},
		crate: (p, at, r) => {
			const w = p.hx * 2, d = p.hz * 2, h = p.h;
			const pine = () => pick(r, [0x9d7d50, 0xa88859, 0x927247, 0xa3834f]);
			for (const s of [-1, 1]) matte.add(cube, at(0, h * 0.28, s * (d / 2 - 0.022), 0, 0, 0, [w - 0.04, h * 0.54, 0.004]), 0x41372b).add(cube, at(s * (w / 2 - 0.022), h * 0.28, 0, 0, 0, 0, [0.004, h * 0.54, d - 0.04]), 0x41372b);
			for (let i = 0; i < 4; i++) for (const s of [-1, 1]) {
				const y = 0.03 + (i + 0.5) * ((h - 0.03) / 4), t = (h - 0.03) / 4 - 0.012;
				matte.add(rbox(w, t, 0.018, 0.003, 1), at(0, y, s * (d / 2 - 0.009), 0, 0, span(r, -0.006, 0.006)), pine());
				matte.add(rbox(0.018, t, d - 0.038, 0.003, 1), at(s * (w / 2 - 0.009), y, 0), pine());
				for (const q of [-1, 1]) metal.add(new THREE.CylinderGeometry(0.004, 0.004, 0.002, 8).rotateX(Math.PI / 2), at(q * (w / 2 - 0.04), y, s * (d / 2 + 0.0005)), 0x5b5f5c);
			}
			for (const s of [-1, 1]) for (const q of [-1, 1]) matte.add(cube, at(s * (w / 2 - 0.035), h / 2, q * (d / 2 - 0.035), 0, 0, 0, [0.036, h - 0.01, 0.036]), pine());
			matte.add(cube, at(0, h * 0.55, 0, 0, 0, 0, [w - 0.04, 0.02, d - 0.04]), 0x8d7a49);
			for (let i = 0; i < 90; i++) matte.add(cube, at(span(r, -w / 2 + 0.06, w / 2 - 0.06), h * 0.57 + r() * 0.07, span(r, -d / 2 + 0.06, d / 2 - 0.06), r() * 6.28, span(r, -0.5, 0.5), span(r, -0.4, 0.4), [0.16, 0.0025, 0.004]), pick(r, [0xb59f63, 0xa48d52, 0xc4b078]));
			// Spare bats, handles up
			for (let i = 0; i < 4; i++) walnut.add(lathe([[0, 0], [0.02, 0], [0.033, 0.03], [0.034, 0.24], [0.02, 0.45], [0.0125, 0.62], [0.0125, 0.8], [0.024, 0.815], [0.022, 0.83], [0, 0.832]], 16), at(-0.12 + i * 0.08, 0.05, -0.1 + (i % 2) * 0.12, i * 1.9, 0.16 + i * 0.05), 0xffffff);
			flat(story.label.get("RETURN TO: US")!, at(0, h * 0.5, d / 2 + 0.0012, 0, 0, 0.01, [0.32, 0.08, 1]));
		},
		fridge: (p, at, r) => {
			// Cabinet, doors, handles and hinges: Furniture.ts
			const w = p.hx * 2, d = p.hz * 2;
			flat(story.label.get("MISC.")!, at(w / 2 - 0.13, p.h - 0.075, d / 2 + 0.0058, 0, 0, 0, [0.072, 0.018, 1]));
			// The correspondence
			const z = d / 2 + 0.0015;
			const notes: Array<[Rect, number, number, number, number]> = [[story.fridge[0]!, 0.05, 0.98, 0.2, 0.15], [story.fridge[1]!, 0.16, 0.77, 0.17, 0.1275], [story.fridge[2]!, -0.03, 0.6, 0.19, 0.1425], [atlas.sticky[2]!, 0.02, 1.32, 0.075, 0.075], [atlas.sticky[0]!, 0.2, 1.06, 0.075, 0.075]];
			for (const [rect, x, y, nw, nh] of notes) {
				flat(rect, at(x, y, z, 0, 0, span(r, -0.1, 0.1), [nw, nh, 1]));
				satin.add(new THREE.CylinderGeometry(0.011, 0.011, 0.006, 14).rotateX(Math.PI / 2), at(x, y + nh * 0.4, z + 0.003), pick(r, [0x9c2a24, 0x2b5f86, 0xd8c14e]));
			}
			// On top: a cereal box, and a plant that did its best
			const box = placerFrom(at(0.2, p.h, -0.06, 0.25));
			matte.add(rbox(0.19, 0.27, 0.06, 0.003, 1), box(0, 0.135, 0), 0xb5652a);
			for (const q of [-1, 1]) matte.add(cube, box(0, 0.276, q * 0.012, 0, q * 0.62, 0, [0.186, 0.0016, 0.034]), 0xa3895e);
			flat(crop(story.vending, 400, 640, 0, 0, 400, 92), box(0, 0.215, 0.0306, 0, 0, 0, [0.184, 0.042, 1]));
			flat(crop(story.vending, 400, 640, 14, 108, 54, 76), box(0, 0.105, 0.0306, 0, 0, 0, [0.1, 0.14, 1]));
			satin.add(lathe([[0, 0], [0.055, 0], [0.07, 0.1], [0.064, 0.1], [0.05, 0.08], [0, 0.08]], 24), at(-0.18, p.h, 0), 0x9a5a3c);
			for (let i = 0; i < 5; i++) matte.add(tube([[0, 0.08, 0], [0.02, 0.2 - i * 0.015, 0], [0.07, 0.19 - i * 0.03, 0], [0.105, 0.07 - i * 0.01, 0]], 0.0035, 10, 5), at(-0.18, p.h, 0, i * 1.26), 0x7a6a3a);
		},
		vending: (p, at) => {
			const w = p.hx * 2, d = p.hz * 2, F = d / 2, wx = -0.1, ww = w * 0.72, s = (p.h * 0.7) / 640, y0 = p.h * 0.21, y1 = y0 + 548 * s, DEEP = 0.17;
			// Cabinet, door and sign box: Furniture.ts
			const left = wx - ww / 2, right = wx + ww / 2;
			matte.add(cube, at(wx, (y0 + y1) / 2, F - DEEP + 0.004, 0, 0, 0, [ww, y1 - y0, 0.004]), 0x35332d);
			// Sign box above the window
			flat(crop(story.vending, 400, 640, 0, 0, 400, 92), at(wx, y1 + 46 * s + 0.008, F + 0.0216, 0, 0, 0, [ww, 92 * s, 1]));
			// Shelves, wire coils, and one flavour
			const px = ww / 400;
			for (let k = 0; k < 5; k++) {
				const sy = y1 - (108 + k * 105 + 78 - 92) * s;
				metal.add(cube, at(wx, sy - 0.003, F - DEEP / 2 - 0.008, 0, 0, 0, [ww, 0.005, DEEP - 0.028]), 0x9da3a0);
				flat(crop(story.vending, 400, 640, 0, 108 + k * 105 + 78, 400, 24), at(wx, sy - 24 * s * 0.5, F - 0.019, 0, 0.0, 0, [ww, 24 * s, 1]));
				for (let i = 0; i < 6; i++) {
					const x = left + (14 + i * 63 + 27) * px, sold = (k * 5 + i * 3) % 11 === 4, n = sold ? 5 : 3;
					metal.add(tube(Array.from({ length: n * 6 + 1 }, (_, q) => [Math.cos(q * 1.047) * 0.036, 0.04 + Math.sin(q * 1.047) * 0.036, -0.008 - q * (0.115 / (n * 6))] as [number, number, number]), 0.0014, n * 7, 3), at(x, sy, F - 0.026), 0x8d938f);
					if (sold) continue;
					for (const [z, tilt] of [[F - 0.05, -0.05 - (i % 3) * 0.02], [F - 0.105, -0.03]] as const) {
						const bag = placerFrom(at(x, sy, z, ((i * 7 + k * 3) % 5 - 2) * 0.03, tilt));
						satin.add(rbox(0.082, 0.136, 0.034, 0.013, 1), bag(0, 0.069, 0), 0xb3a27a);
						if (z > F - 0.06) flat(crop(story.vending, 400, 640, 14, 108, 54, 76), bag(0, 0.069, 0.0174, 0, 0, 0, [0.06, 0.112, 1]));
					}
				}
			}
			Batch.as(`window#${p.x.toFixed(1)},${p.z.toFixed(1)}`, () => pane.add(quad, at(wx, (y0 + y1) / 2, F - 0.008, 0, 0, 0, [ww, y1 - y0, 1]), 0xffffff));
			for (const q of [-1, 1]) metal.add(rbox(0.016, y1 - y0 + 0.02, 0.022, 0.005, 2), at(wx + q * (ww / 2), (y0 + y1) / 2, F + 0.003), STEEL).add(rbox(ww + 0.016, 0.016, 0.022, 0.005, 2), at(wx, (y0 + y1) / 2 + q * (y1 - y0) / 2, F + 0.003), STEEL);
			// Coin side: keys, slot, coin return
			const cx = (right + w / 2) / 2 + 0.003, cy = p.h * 0.66;
			metal.add(rbox(0.118, 0.46, 0.014, 0.006, 2), at(cx, cy, F + 0.004), 0x8f9491);
			matte.add(rbox(0.09, 0.034, 0.006, 0.0025, 1), at(cx, cy + 0.185, F + 0.0105), 0x343735);
			for (let i = 0; i < 8; i++) satin.add(rbox(0.032, 0.024, 0.016, 0.005, 2), at(cx - 0.021 + (i % 2) * 0.042, cy + 0.13 - Math.floor(i / 2) * 0.036, F + 0.0145), 0xd8d0b4);
			metal.add(lathe([[0, 0], [0.021, 0], [0.021, 0.005], [0.017, 0.008], [0, 0.008]], 24), at(cx, cy - 0.055, F + 0.01, 0, Math.PI / 2), STEEL);
			matte.add(cube, at(cx, cy - 0.055, F + 0.0186, 0, 0, 0, [0.0035, 0.026, 0.001]), 0x343434);
			matte.add(rbox(0.07, 0.056, 0.012, 0.005, 2), at(cx, cy - 0.165, F + 0.008), 0x343735);
			metal.add(rbox(0.058, 0.034, 0.004, 0.0018, 1), at(cx, cy - 0.16, F + 0.0155, 0, 0.22), 0x9da3a0);
			// Delivery flap
			matte.add(rbox(ww * 0.86, 0.16, 0.018, 0.008, 2), at(wx, 0.215, F - 0.001), 0x343735);
			metal.add(rbox(ww * 0.8, 0.115, 0.01, 0.004, 2), at(wx, 0.215, F + 0.013, 0, 0.13), 0x6d7371);
			metal.add(rbox(ww * 0.4, 0.012, 0.014, 0.005, 2), at(wx, 0.176, F + 0.024), STEEL);
			flat(story.label.get("OUT OF ORDER SINCE 09:00")!, at(-0.08, p.h * 0.5, F - 0.0065, 0, 0, -0.12, [0.5, 0.125, 1]));
		},
		mailCart: (p, at, r) => {
			const w = p.hx * 2, d = p.hz * 2, top = 0.82;
			for (const s of [-1, 1]) for (const q of [-1, 1]) {
				metal.add(new THREE.CylinderGeometry(0.011, 0.011, 0.84, 10), at(s * (w / 2 - 0.03), 0.5, q * (d / 2 - 0.03)), STEEL);
				matte.add(new THREE.CylinderGeometry(0.038, 0.038, 0.022, 18).rotateZ(Math.PI / 2), at(s * (w / 2 - 0.03), 0.038, q * (d / 2 - 0.03), 0.5), 0x383939);
			}
			metal.add(tube([[-w / 2 + 0.03, 0.9, -d / 2 + 0.03], [-w / 2 - 0.06, 0.97, -d / 2 + 0.05], [-w / 2 - 0.06, 0.97, d / 2 - 0.05], [-w / 2 + 0.03, 0.9, d / 2 - 0.03]], 0.011, 24, 8), at(0, 0, 0), STEEL);
			for (const y of [0.2, top]) {
				satin.add(cube, at(0, y, 0, 0, 0, 0, [w - 0.04, 0.008, d - 0.04]), 0x55645c);
				for (const q of [-1, 1]) satin.add(cube, at(0, y + 0.045, q * (d / 2 - 0.03), 0, 0, 0, [w - 0.06, 0.09, 0.005]), 0x55645c);
				for (const q of [-1, 1]) satin.add(cube, at(q * (w / 2 - 0.03), y + 0.045, 0, 0, 0, 0, [0.005, 0.09, d - 0.06]), 0x55645c);
			}
			heap(r, placerFrom(at(-0.27, top + 0.004, 0, 1.5)), 0.23, 0.31, 0.26, 0.03);
			heap(r, placerFrom(at(0.03, top + 0.004, 0.0, 1.62)), 0.23, 0.31, 0.4, -0.05);
			heap(r, placerFrom(at(0.31, top + 0.004, 0, 1.5)), 0.22, 0.3, 0.19, 0.02);
			heap(r, placerFrom(at(-0.2, 0.204, 0, 1.6)), 0.23, 0.31, 0.3, 0.02);
			heap(r, placerFrom(at(0.18, 0.204, 0, 1.5)), 0.23, 0.31, 0.38, 0.03);
			flat(story.label.get("TODAY'S MAIL (1 OF 9)")!, at(0, top + 0.045, d / 2 - 0.0265, 0, 0, 0, [0.34, 0.085, 1]));
			// What fell off
			for (let i = 0; i < 13; i++) {
				const m = at(span(r, -0.85, 0.95), 0.0022 + i * 0.0006, d / 2 + span(r, 0.05, 0.6), r() * 6.28, UP, 0, [0.23, 0.115, 1]);
				if (i % 3 === 0) flat(pick(r, atlas.pages), m.multiply(mat(0, 0, 0, 0, 0, 0, [0.92, 2.58, 1])));
				else print.add(quad, m, pick(r, [0xe6dfc9, 0xd9c79a, 0xece8dc]), story.envelope);
			}
		},
		moving: (p, at, r) => {
			labels(p);
			const open = placerFrom(at(0.16, 0, 0.02, -0.05));
			satin.add(lathe([[0, 0], [0.07, 0], [0.09, 0.02], [0.03, 0.05], [0.012, 0.07], [0.012, 0.3]], 20), open(-0.12, 0.2, 0, 0, 0.1, 0.2), 0x2f5d4c);
			satin.add(lathe([[0.03, 0.3], [0.1, 0.22], [0.105, 0.22], [0.034, 0.31]], 24), open(-0.17, 0.215, 0.02, 0, 0.1, 0.2), 0xb98a2e);
			for (let i = 0; i < 3; i++) matte.add(new THREE.CylinderGeometry(0.022, 0.022, 0.62, 14), open(0.08 + i * 0.045, 0.36, -0.08 + i * 0.05, 0, 0.12, -0.15 - i * 0.05), [0xe6e2d4, 0xd8cfb4, 0xe6e2d4][i]!);
			// Hand truck, ready since the memo
			for (const s of [-1, 1]) {
				metal.add(tube([[0.62 + s * 0.17, 0.12, 0.05], [0.62 + s * 0.17, 0.7, -0.08], [0.62 + s * 0.15, 1.12, -0.17], [0.62 + s * 0.06, 1.2, -0.185]], 0.013, 20, 8), at(0, 0, 0), 0x8a2f24);
				matte.add(new THREE.CylinderGeometry(0.095, 0.095, 0.045, 24).rotateZ(Math.PI / 2), at(0.62 + s * 0.2, 0.095, -0.02), 0x383939);
			}
			for (const y of [0.35, 0.6, 0.85]) metal.add(cube, at(0.62, y, 0.05 - (y - 0.12) * 0.22, 0, 0, 0, [0.33, 0.03, 0.012]), 0x8a2f24);
			metal.add(cube, at(0.62, 0.012, 0.13, 0, 0, 0, [0.36, 0.008, 0.2]), 0x5f6462);
		},
		easel: (p, at) => Batch.as(`easel@${p.yaw.toFixed(4)}#${p.x.toFixed(1)},${p.z.toFixed(1)}`, () => easel(at, story.flip[p.variant]!)),
		suitcase: (p, at) => {
			const w = p.hx * 2, d = p.hz * 2;
			satin.add(rbox(w, p.h - 0.07, d, 0.03, 4), at(0, (p.h - 0.07) / 2 + 0.008, 0), 0x6b4a30);
			for (const s of [-1, 1]) for (const q of [-1, 1]) metal.add(rbox(0.05, 0.05, d + 0.006, 0.018), at(s * (w / 2 - 0.023), q > 0 ? p.h - 0.088 : 0.034, 0), BRASS);
			satin.add(tube([[-0.07, p.h - 0.066, 0], [-0.06, p.h - 0.03, 0], [0.06, p.h - 0.03, 0], [0.07, p.h - 0.066, 0]], 0.009, 18, 8), at(0, 0, 0), 0x3a281b);
			for (const s of [-1, 1]) metal.add(rbox(0.034, 0.026, 0.01, 0.003, 1), at(s * 0.13, p.h - 0.11, d / 2 + 0.002), BRASS);
			flat(story.label.get("TICKET 4,112")!, at(0.02, p.h * 0.42, d / 2 + 0.0015, 0, 0, 0.12, [0.16, 0.04, 1]));
		},
	};
	for (const p of plan.furniture) build[p.kind](p, placer(p.x, 0, p.z, p.yaw), seeded(`${p.room}/${p.kind}/${p.variant}`));

	// --- Lobby: the queue ---
	{
		const L = layout.lobby, b = LOBBY_BENCH, t = LOBBY_TABLE;
		walnut.add(rbox(t.half * 2, 0.028, t.half * 2, 0.007, 3), mat(t.x, t.topY - 0.014, t.z), 0xffffff);
		const at = placer(L.maxX, 2.02, b.z, -Math.PI / 2);
		satin.add(rbox(0.66, 0.36, 0.05, 0.012), at(0, 0, 0.025), 0x373938);
		flat(story.serving, at(0, 0, 0.0505, 0, 0, 0, [0.62, 0.31, 1]));
		flat(story.label.get("TICKET 4,113")!, mat(b.x - 0.1, b.seatY + 0.002, b.z + 0.06, 0.7, UP, 0, [0.12, 0.03, 1]));
	}

	// --- Boss: the inbox is full, so the boss practises putting ---
	{
		const b = layout.bossOffice, r = seeded("boss#story"), top = 0.772;
		matte.add(rbox(3.0, 0.012, 2.2, 0.005, 1), mat(b.minX + 2.1, 0.006, b.minZ + 1.5), 0xa89f88);
		matte.add(cube, mat(b.minX + 2.1, 0.0123, b.minZ + 1.5, 0, 0, 0, [2.8, 0.0012, 2.0]), 0x7e8d7c).add(cube, mat(b.minX + 2.1, 0.0128, b.minZ + 1.5, 0, 0, 0, [2.72, 0.0012, 1.92]), 0xb3aa93);
		const inX = b.deskPos.x - 0.34;
		const inbox = placer(inX, top, 1.06, -Math.PI / 2 + 0.05), outbox = placer(inX - 0.02, top, 0.6, -Math.PI / 2 - 0.03);
		tray(inbox, 0.25, 0.33); tray(outbox, 0.25, 0.33);
		heap(r, placerFrom(inbox(0, 0.007, 0)), 0.23, 0.31, 0.42, 0.055);
		flat(story.label.get("IN")!, inbox(0, 0.02, 0.167, 0, 0, 0, [0.12, 0.03, 1])); flat(story.label.get("OUT")!, outbox(0, 0.02, 0.167, 0, 0, 0, [0.12, 0.03, 1]));
		metal.add(tube([[-0.012, 0.008, 0], [0.012, 0.008, 0.001], [0.014, 0.008, 0.006], [-0.01, 0.008, 0.007]], 0.0006, 12, 5), outbox(0.03, 0, 0.02, 0.8), STEEL);
		// Putting green
		const gx = b.minX + 2.34, gz = -1.42;
		// Turf 12 mm thick on a felt back. One end is still rolled, the other climbs a walnut ramp to a real cup.
		const ramp = 0.75, end = gx + 1.42, cup = gx + 1.24, half = 0.19;
		matte.add(rbox(2.2, 0.006, half * 2 + 0.008, 0.0025, 1), mat(gx - 0.42, 0.003, gz), 0x3a3c34);
		matte.add(rbox(2.2, 0.009, half * 2, 0.004, 2), mat(gx - 0.42, 0.0105, gz), 0x3f6336);
		const roll: Array<[number, number]> = [];
		for (let i = 0; i <= 44; i++) { const a = -Math.PI / 2 - i * 0.3, q = 0.062 - i * 0.00105; roll.push([Math.cos(a) * q, 0.062 + Math.sin(a) * q]); }
		const spiral = new THREE.PlaneGeometry(1, half * 2, 44, 1), sp = spiral.attributes.position!;
		for (const [skin, color] of [[0, 0x3a3c34], [-0.005, 0x3f6336]] as const) {
			for (let i = 0; i <= 44; i++) for (let k = 0; k < 2; k++) { const [x, y] = roll[i]!, l = Math.hypot(x, y - 0.062) || 1, f = 1 + skin / l; sp.setXYZ(k * 45 + i, x * f, 0.062 + (y - 0.062) * f, (k ? 1 : -1) * half); }
			for (let i = 0; i < spiral.index!.count && skin; i += 3) { const ix = spiral.index!, t = ix.getX(i); ix.setX(i, ix.getX(i + 1)); ix.setX(i + 1, t); }
			spiral.computeVertexNormals();
			matte.add(spiral, mat(gx - 1.52, 0.001, gz), color);
		}
		const slope = 0.045, flatY = 0.058, wedge = (z: number, t: number, lift: number) => new THREE.ExtrudeGeometry(new THREE.Shape([[end - ramp, 0], [end, 0], [end, flatY + lift], [end - ramp + 0.32, flatY + lift], [end - ramp, 0.014 + lift]].map(([x, y]) => new THREE.Vector2(x, y))), { depth: t, bevelEnabled: true, bevelSize: 0.002, bevelThickness: 0.002, bevelSegments: 1 }).translate(0, 0, z);
		for (const q of [-1, 1]) walnut.add(wedge(gz + q * (half + 0.011) - 0.007, 0.014, 0.016), null, 0xffffff);
		walnut.add(rbox(0.02, 0.15, half * 2 + 0.05, 0.005, 2), mat(end + 0.012, 0.075, gz), 0xffffff);
		matte.add(plate([[end - ramp + 0.32, gz - half], [end, gz - half], [end, gz + half], [end - ramp + 0.32, gz + half]], flatY - 0.004, flatY + 0.005, 0.001, [cup, gz, 0.054]), null, 0x3f6336);
		matte.add(cube, mat(end - ramp + 0.16, 0.007 + (flatY + 0.014) / 2, gz, 0, 0, Math.atan2(slope - 0.001, 0.32), [0.324, 0.008, half * 2]), 0x3f6336);
		matte.add(lathe([[0.054, 0.0045], [0.054, -0.052], [0, -0.052]], 32, false), mat(cup, flatY, gz), 0x34342f);
		metal.add(new THREE.TorusGeometry(0.0545, 0.0018, 8, 40).rotateX(Math.PI / 2), mat(cup, flatY + 0.005, gz), 0xd5d6d0);
		// Pile: short blades, thickest where the light meets the edge
		const blade = new THREE.BufferGeometry();
		blade.setAttribute("position", new THREE.Float32BufferAttribute([-0.0016, 0, 0, 0.0016, 0, 0, 0.0004, 0.009, 0.002], 3));
		blade.setAttribute("normal", new THREE.Float32BufferAttribute([0, 1, 0.2, 0, 1, 0.2, 0, 1, 0.2], 3));
		for (let i = 0; i < 2600; i++) {
			const x = span(r, gx - 1.5, end - 0.01), z = span(r, -1, 1), zz = gz + Math.sign(z) * (i % 3 ? Math.abs(z) : 1 - z * z * 0.04) * (half - 0.003);
			if (Math.hypot(x - cup, zz - gz) < 0.058) continue;
			const y = x > end - ramp + 0.32 ? flatY + 0.004 : x > end - ramp ? 0.015 + ((x - end + ramp) / 0.32) * slope : 0.0145;
			matte.add(blade, mat(x, y, zz, r() * 6.28, span(r, -0.3, 0.3), 0, span(r, 0.75, 1.2)), pick(r, [0x4a7340, 0x3f6637, 0x567d48, 0x44693b]));
		}
		metal.add(new THREE.CylinderGeometry(0.0028, 0.0028, 0.5, 10), mat(cup, flatY + 0.2, gz), 0xd5d6d0);
		const flag = new THREE.PlaneGeometry(0.13, 0.085, 8, 2), fp = flag.attributes.position!;
		for (let i = 0; i < fp.count; i++) { const u = fp.getX(i) / 0.13 + 0.5; fp.setZ(i, 0.012 * Math.sin(u * 5) * u); fp.setY(i, fp.getY(i) * (1 - 0.5 * u) - 0.016 * u * u); }
		flag.computeVertexNormals();
		const back = flag.clone(), bi = back.index!;
		for (let i = 0; i < bi.count; i += 3) { const k = bi.getX(i); bi.setX(i, bi.getX(i + 1)); bi.setX(i + 1, k); }
		back.computeVertexNormals();
		for (const f of [flag, back]) matte.add(f, mat(cup + 0.067, flatY + 0.4, gz), 0x9c3b2e);
		const ball = new THREE.SphereGeometry(0.0213, 20, 14);
		for (const [x, z] of [[gx + 1.32, gz + 0.3], [gx + 0.9, gz - 0.33], [gx + 1.72, gz + 0.12], [gx + 1.55, gz - 0.42], [gx - 1.0, gz + 0.02]] as const) satin.add(ball, mat(x, x === gx - 1.0 ? 0.0383 : 0.0213, z), 0xe9e7de);
		const putter = placer(b.minX + 3.2, 0, b.minZ + 0.62, 0);
		metal.add(new THREE.CylinderGeometry(0.0055, 0.0045, 0.8, 10).translate(0, 0.42, 0), putter(0, 0, 0, 0, -0.2, 0.18), STEEL);
		matte.add(new THREE.CylinderGeometry(0.0125, 0.0095, 0.25, 12).translate(0, 0.85, 0), putter(0, 0, 0, 0, -0.2, 0.18), 0x383939);
		metal.add(rbox(0.11, 0.024, 0.02, 0.006), putter(0.03, 0.014, 0.0), BRASS);
		// World clocks. The world is small.
		// Three purchases from three decades: brass with a flat dial, black bakelite, and a steel one that hangs a little crooked.
		const clocks = [
			{ name: "LOBBY", R: 0.155, rim: BRASS, depth: 0.036, y: 0, roll: 0.012, h: 5.0, m: 1.05, s: 3.6, hand: 0x1a1a1a, sweep: 0xa3271f },
			{ name: "CORRIDOR", R: 0.176, rim: 0x23211f, depth: 0.058, y: 0.004, roll: -0.02, h: 5.03, m: 1.41, s: 0.9, hand: 0x15181a, sweep: 0x15181a },
			{ name: "ANNEX", R: 0.142, rim: STEEL, depth: 0.028, y: -0.006, roll: 0.05, h: 4.93, m: 0.21, s: 5.2, hand: 0x23303c, sweep: 0xb06a24 },
		] as const;
		clocks.forEach((k, i) => {
			Batch.unit = `dial@${(-Math.PI / 2).toFixed(4)}#${i}`;
			const at = placerFrom(placer(b.maxX, 1.98 + k.y, 2.0 + i * 0.52, -Math.PI / 2)(0, 0, 0, 0, 0, k.roll)), { R, depth: D } = k, face = D * 0.55;
			const rim: Array<[number, number]> = i === 1
				? [[0, 0], [R * 0.93, 0], [R, D * 0.3], [R, D * 0.55], [R * 0.95, D * 0.88], [R * 0.88, D], [R * 0.84, D * 0.92], [R * 0.82, face], [0, face - 0.002]]
				: i === 0 ? [[0, 0], [R, 0], [R * 1.03, D * 0.35], [R, D * 0.94], [R * 0.94, D], [R * 0.91, face], [0, face - 0.002]]
				: [[0, 0], [R, 0], [R, D * 0.97], [R * 0.985, D], [R * 0.965, D], [R * 0.955, face], [0, face - 0.002]];
			(i === 1 ? satin : metal).add(lathe(rim, 56).rotateX(Math.PI / 2), at(0, 0, 0), k.rim);
			const dialR = R * [0.91, 0.82, 0.955][i]!;
			print.add(new THREE.CircleGeometry(0.5, 48), at(0, 0, face, 0, 0, 0, [dialR * 2, dialR * 2, 1]), 0xffffff, story.dials[i]!);
			const hand = (a: number, len: number, wide: number, z: number, c: number) => matte.add(cube, at(0, 0, face + z, 0, 0, -a).multiply(mat(0, len * 0.4, 0, 0, 0, 0, [wide, len * 1.2, 0.0012])), c);
			hand(k.h, dialR * 0.5, i === 1 ? 0.012 : 0.008, 0.003, k.hand); hand(k.m, dialR * 0.78, i === 1 ? 0.008 : 0.005, 0.0055, k.hand); hand(k.s, dialR * 0.84, 0.0016, 0.008, k.sweep);
			metal.add(new THREE.CylinderGeometry(0.006, 0.006, 0.01, 16).rotateX(Math.PI / 2), at(0, 0, face + 0.005), k.rim === STEEL ? STEEL : BRASS);
			pane.add(new THREE.CircleGeometry(dialR, 40), at(0, 0, face + 0.0105), 0xffffff);
			Batch.unit = null;
			flat(story.label.get(k.name)!, placer(b.maxX, 1.75, 2.0 + i * 0.52, -Math.PI / 2)(0, 0, 0.004, 0, 0, [0.01, -0.006, 0.02][i]!, [0.22, 0.055, 1]));
		});
	}

	// --- Armoury: everything is signed out properly ---
	{
		const w = layout.weaponsRoom, r = seeded("weapons#story"), Y = 0.856, bx = w.minX + 0.72;
		frame(story.log, w.minX + 4.75, 1.56, w.minZ, 0, 1.26, 0.882, 0);
		metal.add(tube([[-0.5, -0.45, 0.02], [-0.485, -0.56, 0.02], [-0.44, -0.6, 0.02], [-0.4, -0.56, 0.02], [-0.385, -0.455, 0.02]], 0.0022, 24, 5), placer(w.minX + 4.75, 1.56, w.minZ, 0)(0, 0, 0), STEEL);
		satin.add(new THREE.CylinderGeometry(0.0045, 0.0045, 0.14, 8), placer(w.minX + 4.75, 1.56, w.minZ, 0)(-0.385, -0.52, 0.012, 0, 0, 0.03), 0x1f3f7a);
		pinned(story.target, w.minX, 1.55, 3.45, Math.PI / 2, 0.62, 0.62, 0.02);
		for (let i = 0; i < 9; i++) { const a = r() * 6.28, q = span(r, 0.33, 0.52); matte.add(new THREE.CylinderGeometry(0.007, 0.007, 0.002, 10).rotateZ(Math.PI / 2), mat(w.minX + 0.0025, 1.55 + Math.sin(a) * q, 3.45 + Math.cos(a) * q), 0x393934); }
		// Ledger on the bench, open at today
		const book = placer(bx, Y, 0.68, Math.PI / 2 + 0.12);
		satin.add(rbox(0.46, 0.012, 0.31, 0.004, 1), book(0, 0.006, 0), 0x5b1f1c);
		for (const s of [-1, 1]) matte.add(rbox(0.215, 0.022, 0.288, 0.006), book(s * 0.109, 0.022, 0, 0, 0, s * -0.03), 0xe9e4d3);
		flat(story.ledger, book(0, 0.0365, 0, 0, UP, 0, [0.42, 0.28, 1]));
		// Ear defenders, oil can, rag, a mug of cleaning rods
		for (const s of [-1, 1]) satin.add(lathe([[0, 0], [0.036, 0], [0.04, 0.012], [0.034, 0.03], [0, 0.034]], 24).rotateZ(s * -Math.PI / 2), mat(bx + 0.05, Y + 0.04, -0.66 + s * 0.05, 1.57), 0x8a2f24);
		matte.add(new THREE.TorusGeometry(0.072, 0.007, 8, 28, Math.PI), mat(bx + 0.05, Y + 0.055, -0.66, 1.57), 0x383939);
		metal.add(lathe([[0, 0], [0.036, 0], [0.036, 0.07], [0.012, 0.1], [0.006, 0.11], [0.003, 0.2], [0, 0.2]], 20), mat(bx - 0.12, Y, -0.86), 0x8d3a28);
		matte.add(rbox(0.2, 0.016, 0.15, 0.007), mat(bx + 0.12, Y + 0.008, -0.9, 0.4), 0x9c8f74).add(rbox(0.14, 0.014, 0.12, 0.006), mat(bx + 0.1, Y + 0.022, -0.88, 0.9), 0x8f8267);
		// Workbench: steel edge with rivets, a slatted shelf. Legs, drawers and the board are in Furniture.ts.
		const wx = w.minX + 0.64, front = wx + 0.46;
		metal.add(rbox(0.006, 0.05, 4.79, 0.002, 1), mat(front + 0.001, 0.828, 0), 0x9da3a0);
		for (let i = 0; i < 17; i++) metal.add(new THREE.SphereGeometry(0.006, 10, 6), mat(front + 0.0035, 0.826, -2.3 + i * 0.2875, 0, 0, 0, [0.45, 1, 1]), STEEL);
		for (let i = 0; i < 5; i++) walnut.add(rbox(0.125, 0.018, 4.5, 0.004, 1), mat(wx - 0.29 + i * 0.145, 0.157, 0), 0xffffff);
		const unit = placer(front - 0.03, 0, 1.5, Math.PI / 2);
		for (let i = 0; i < 2; i++) for (let k = 0; k < 2; k++) flat(story.label.get(["MISC.", "A - A", "B - Z", "A - A (CONT.)"][i * 2 + k]!)!, unit(-0.21 + i * 0.42, 0.709 - k * 0.176, 0.0075 + (i === 1 && k === 0 ? 0.05 : [0, 0.002, 0, 0.004][i * 2 + k]!), 0, 0, 0, [0.07, 0.0175, 1]));
		// Ammunition cans on the shelf: pressed sides, a lid with a rolled edge, a latch, a wire bail
		for (const [z, yaw] of [[-1.18, 0.08], [-0.98, -0.05], [-0.36, 0.14], [0.1, -0.03], [0.3, 0.06]] as const) {
			const at = placer(w.minX + 0.86, 0.166, z, Math.PI / 2 + yaw), O = 0x3d4632, L = 0x46503a;
			satin.add(rbox(0.145, 0.168, 0.272, 0.014, 2), at(0, 0.086, 0), O);
			for (const s of [-1, 1]) {
				satin.add(rbox(0.006, 0.1, 0.2, 0.0028, 1), at(s * 0.0725, 0.082, 0), L);
				satin.add(rbox(0.09, 0.1, 0.006, 0.0028, 1), at(0, 0.075, s * 0.136), L);
				metal.add(tube([[-0.036, 0, 0], [-0.034, -0.04, 0.008], [0.034, -0.04, 0.008], [0.036, 0, 0]], 0.0028, 18, 6), at(0, 0.152, s * 0.1395, s > 0 ? 0 : Math.PI), 0x6d7371);
			}
			satin.add(rbox(0.158, 0.03, 0.288, 0.011, 2), at(0, 0.181, 0), L);
			satin.add(rbox(0.118, 0.006, 0.24, 0.0028, 2), at(0, 0.1965, 0), O);
			metal.add(rbox(0.044, 0.062, 0.008, 0.003, 2), at(0, 0.158, 0.1465, 0, -0.03), 0x7a807d);
			metal.add(new THREE.CylinderGeometry(0.004, 0.004, 0.06, 10).rotateZ(Math.PI / 2), at(0, 0.187, 0.148), 0x9da3a0);
			satin.add(tube([[0, 0.197, -0.062], [0, 0.216, -0.054], [0, 0.219, 0], [0, 0.216, 0.054], [0, 0.197, 0.062]], 0.0045, 24, 8), at(0, 0, 0), 0x343a2b);
			flat(story.label.get("RETURN TO: US")!, at(0, 0.09, 0.1396, 0, 0, 0, [0.082, 0.0205, 1]));
		}
	}

	// --- Coffee: a party that nobody came to ---
	{
		const c = layout.coffeeRoom, r = seeded("coffee#story"), t = c.tables[1] ?? c.tables[0]!;
		const W = 4.0, H = 0.305, g = new THREE.PlaneGeometry(W, H, 48, 2), p = g.attributes.position!;
		for (let i = 0; i < p.count; i++) {
			const x = p.getX(i), u = x / W;
			// It hangs from two and a half pins.
			p.setY(i, p.getY(i) - 0.16 * (1 - (2 * u) ** 2) - (u > 0.28 ? (u - 0.28) ** 2 * 5 : 0));
			p.setZ(i, 0.02 + 0.012 * Math.sin(x * 5) + (u > 0.28 ? (u - 0.28) * 0.25 : 0));
		}
		g.computeVertexNormals();
		print.add(g, mat(c.minX + 4.75, 2.6, c.minZ), 0xffffff, story.banner);
		// Cake with one slice gone, plates that were not needed, two hats
		const Y = CAFE_TOP_Y, at = placer(t.x + 0.02, Y, t.z - 0.03, 0.35);
		matte.add(rbox(0.4, 0.008, 0.29, 0.003, 1), at(0, 0.004, 0), 0xd9d2bd);
		// One corner is cut out, so the cake shows its layers
		const ICING = 0xe9e2cf, SPONGE = 0xb98a4e, crumb = [0xa87a40, 0xc4965a, 0x93652f];
		const slab = (m: Place, x0: number, x1: number, z0: number, z1: number, cut?: [number, number]) => {
			const pts: Array<[number, number]> = cut ? [[x0, z0], [x1, z0], [x1, cut[1]], [cut[0], cut[1]], [cut[0], z1], [x0, z1]] : [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
			for (const [a, b, c, soft] of [[0.009, 0.036, SPONGE, 0.0025], [0.035, 0.0415, 0xeee3c6, 0.002], [0.0405, 0.067, SPONGE, 0.0025]] as const) matte.add(plate(pts, a, b, soft), m(0, 0, 0), c);
			satin.add(plate(pts, 0.066, 0.0775, 0.0038), m(0, 0, 0), ICING);
		};
		const cakeAt = placerFrom(at(-0.012, 0, 0)), nx = 0.079, nz = 0.036;
		slab(cakeAt, -0.161, 0.161, -0.106, 0.106, [nx, nz]);
		for (const [x, z, a, b] of [[0, -0.107, 0.33, 0.008], [-0.041, 0.107, 0.248, 0.008], [-0.161, 0, 0.008, 0.22], [0.161, -0.036, 0.008, 0.148]] as const) satin.add(rbox(a, 0.07, b, 0.0036, 3), cakeAt(x, 0.043, z), ICING);
		for (let i = 0; i < 90; i++) { // crumbs on the cut faces and on the board
			const k = i % 3, y = span(r, 0.011, 0.064), dot = span(r, 0.0016, 0.0036);
			matte.add(new THREE.IcosahedronGeometry(dot, 0), k === 0 ? cakeAt(nx, y, span(r, nz, 0.1)) : k === 1 ? cakeAt(span(r, nx, 0.156), y, nz) : cakeAt(span(r, nx, 0.17), 0.009, span(r, nz, 0.12)), pick(r, crumb));
		}
		{
			const w0 = 0.31, d0 = 0.2, g = new THREE.ShapeGeometry(new THREE.Shape([[-w0 / 2, -d0 / 2], [nx - 0.004, -d0 / 2], [nx - 0.004, -nz + 0.004], [w0 / 2, -nz + 0.004], [w0 / 2, d0 / 2], [-w0 / 2, d0 / 2]].map(([x, y]) => new THREE.Vector2(x, y)))), q = g.attributes.position!, t = g.attributes.uv!;
			for (let i = 0; i < q.count; i++) t.setXY(i, q.getX(i) / w0 + 0.5, q.getY(i) / d0 + 0.5);
			print.add(g, cakeAt(0, 0.0779, 0, 0, UP), 0xffffff, story.cake);
		}
		for (let i = 0; i < 26; i++) { const s = i / 26 * 2 * (0.32 + 0.21); let x = 0, z = 0; if (s < 0.32) { x = -0.16 + s; z = -0.105; } else if (s < 0.53) { x = 0.16; z = -0.105 + s - 0.32; } else if (s < 0.85) { x = 0.16 - (s - 0.53); z = 0.105; } else { x = -0.16; z = 0.105 - (s - 0.85); } if (x > nx - 0.012 && z > nz - 0.012) continue; satin.add(new THREE.SphereGeometry(0.009, 8, 6), at(x - 0.012, 0.08, z), 0x2f6b52); }
		satin.add(new THREE.CylinderGeometry(0.0035, 0.0035, 0.06, 8), at(0.09, 0.108, -0.05), 0xd0c8b0); matte.add(new THREE.CylinderGeometry(0.0006, 0.0006, 0.01, 5), at(0.09, 0.142, -0.05), 0x393937);
		const dish = lathe([[0, 0], [0.055, 0], [0.085, 0.01], [0.086, 0.0118], [0.054, 0.002], [0, 0.002]], 28);
		for (let i = 0; i < 9; i++) matte.add(dish, mat(t.x + 0.3, Y + i * 0.0032, t.z + 0.24, i), 0xe8e4d8);
		matte.add(dish, mat(t.x - 0.3, Y, t.z - 0.22), 0xe8e4d8);
		{
			const slice = placer(t.x - 0.3, Y + 0.0015, t.z - 0.22, 2.3), sat = placerFrom(slice(0, -0.007, 0));
			slab(sat, -0.034, 0.034, -0.029, 0.029);
			satin.add(rbox(0.007, 0.069, 0.063, 0.0033, 3), sat(-0.036, 0.0432, 0.001), ICING).add(rbox(0.074, 0.069, 0.007, 0.0033, 3), sat(-0.0015, 0.0432, 0.031), ICING);
			satin.add(new THREE.SphereGeometry(0.0085, 14, 10), sat(-0.024, 0.08, 0.02, 0, 0, 0, [1, 0.8, 1]), 0x2f6b52);
			for (let i = 0; i < 34; i++) matte.add(new THREE.IcosahedronGeometry(span(r, 0.001, 0.0034), 0), i % 2 ? sat(0.034, span(r, 0.012, 0.064), span(r, -0.026, 0.026)) : slice(span(r, 0.03, 0.062), 0.003, span(r, -0.04, 0.04)), pick(r, crumb));
			// Cake fork, not used
			const fork = placerFrom(slice(-0.004, 0.0065, -0.058, 0.12));
			metal.add(tube([[-0.075, 0.0055, 0], [-0.03, 0.002, 0], [0.012, 0.0045, 0], [0.03, 0.001, 0]], 0.0021, 20, 6), fork(0, 0, 0, 0, 0, 0, [1, 0.7, 1.7]), STEEL);
			for (const z of [-0.0055, 0, 0.0055]) metal.add(tube([[0.026, 0.0013, z * 0.6], [0.036, 0.001, z], [0.058, 0.003, z]], 0.0011, 10, 5), fork(0, 0, 0), STEEL);
		}
		// Paper hats: striped card, a glued seam, a rolled edge, a tissue tuft and an elastic
		const hatAt = [mat(t.x + 0.3, Y + 0.002, t.z - 0.24), mat(c.counterPos.x - 0.2, COUNTER_TOP_Y + 0.002, c.counterPos.z + 1.45)];
		hatAt.forEach((m, n) => {
			const [main, alt] = [[0x9c3b2e, 0xe6dfc9], [0x2f6b52, 0xe0d8bd]][n]!, H = 0.17, R0 = 0.062, rad = (y: number) => R0 * (1 - y / H) + 0.0035;
			const hat = placerFrom(m);
			for (let i = 0; i < 9; i++) { const a = (i / 9) * H * 0.97, b = ((i + 1) / 9) * H * 0.97; matte.add(lathe([[rad(a), a], [rad(b), b]], 40, false), hat(0, 0, 0), i % 2 ? alt! : main!); }
			matte.add(lathe([[rad(0.05) - 0.002, 0.05], [rad(0) - 0.0012, 0]], 40, false), hat(0, 0, 0), 0xb9b19b);
			matte.add(new THREE.TorusGeometry(rad(0) - 0.0004, 0.0014, 6, 44).rotateX(Math.PI / 2), hat(0, 0.0012, 0), alt!);
			matte.add(cube, hat(0, H / 2, (rad(0) + rad(H)) / 2 + 0.0004, 0, -Math.atan2(R0, H), 0, [0.007, Math.hypot(H, R0) * 0.97, 0.0009]), main!);
			for (let i = 0; i < 26; i++) { const a = i * 2.4, lift = 0.25 + (i % 5) * 0.28, q = 0.023; matte.add(tube([[0, 0, 0], [Math.cos(a) * q * 0.6, lift * q, Math.sin(a) * q * 0.6], [Math.cos(a) * q, lift * q - 0.004, Math.sin(a) * q]], 0.0013, 5, 4), hat(0, H - 0.003, 0), i % 3 ? 0xe6dfc9 : 0xc8a62e); }
			satin.add(tube([[-rad(0.006), 0.006, 0], [-0.085, 0.0015, 0.03], [-0.045, 0.0012, 0.088], [0.03, 0.0012, 0.082], [0.078, 0.0015, 0.035], [rad(0.006), 0.006, 0]], 0.0008, 36, 4), hat(0, 0, 0, n * 1.3), 0xe9e4d6);
		});
		// Confetti, one handful
		for (let i = 0; i < 70; i++) { const a = r() * 6.28, d = 0.62 + r() * r() * 1.1; matte.add(quad, mat(t.x + Math.cos(a) * d, 0.0014, t.z + Math.sin(a) * d, r() * 6.28, UP, 0, [0.009, 0.009, 1]), pick(r, [0x9c3b2e, 0x2f6b52, 0xc8a62e, 0x2b5f86])); }
	}

	// --- Conference rooms: the seat that is expecting news ---
	for (const c of layout.conferenceRooms) {
		const along = c.side !== "north";
		const at = placer(c.tablePos.x + (along ? 0.49 : 0.74), CONF_TOP_Y, c.tablePos.z + (along ? 0.74 : 0.49), along ? 0 : Math.PI / 2);
		satin.add(rbox(0.23, 0.075, 0.115, 0.006, 1), at(-0.24, 0.0375, -0.12, 0.2), 0x7d9a8c);
		matte.add(new THREE.PlaneGeometry(0.1, 0.09, 3, 3), at(-0.24, 0.11, -0.12, 0.3, -0.2), 0xf0ede4).add(new THREE.PlaneGeometry(0.1, 0.09), at(-0.24, 0.11, -0.12, 3.44, -0.2), 0xf0ede4);
		print.add(quad, at(0.05, 0.0014, 0.06, 0.06, UP, 0, [0.24, 0.12, 1]), 0xffffff, story.envelope);
		const card = at(0.06, 0, -0.14, -0.05);
		for (const s of [0, Math.PI]) flat(story.label.get("YOU")!, card.clone().multiply(mat(0, 0.0275, Math.cos(s) * 0.0145, s, -0.46, 0, [0.2, 0.05, 1])));
	}
}
