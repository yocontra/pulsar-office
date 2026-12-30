import { CORRIDOR_CEILING_Y, type FloorLayout, floorSurfaceAt, ROOM_CEILING_Y } from "../FloorLayout.ts";

export type HitSurface = "carpet" | "stone" | "tile" | "plaster" | "ceiling" | "wood" | "metal";
export interface WorldHit { t: number; x: number; y: number; z: number; nx: number; ny: number; nz: number; surface: HitSurface;
	/** The box of a piece of furniture, which is larger than the furniture itself. */
	furniture: boolean }

const heightOf = (label = ""): number =>
	/cooler/.test(label) ? 1.2 : /counter|bench|reception/.test(label) ? 1.0 : /coffee-table/.test(label) ? 0.48 : 0.76;
const materialOf = (label = ""): HitSurface => (/cooler|bench/.test(label) ? "metal" : "wood");

/** First wall, furniture box, floor or ceiling along a unit ray. Cheap enough for once per frame (slab tests only). */
export function raycastLayout(l: FloorLayout, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number, furnished = true): WorldHit | null {
	let best = max, axis = -1, surface: HitSurface = "plaster", furniture = false;
	// Most boxes are nowhere near a short ray: compare floor-plan bounds before the slab test.
	const ax0 = Math.min(ox, ox + dx * max), ax1 = Math.max(ox, ox + dx * max), az0 = Math.min(oz, oz + dz * max), az1 = Math.max(oz, oz + dz * max);
	const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, s: HitSurface) => {
		if (x1 < ax0 || x0 > ax1 || z1 < az0 || z0 > az1) return;
		let t0 = 0, t1 = best, ax = -1;
		for (let a = 0; a < 3; a++) {
			const o = a === 0 ? ox : a === 1 ? oy : oz, d = a === 0 ? dx : a === 1 ? dy : dz;
			const lo = a === 0 ? x0 : a === 1 ? y0 : z0, hi = a === 0 ? x1 : a === 1 ? y1 : z1;
			if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) return; continue; }
			let n = (lo - o) / d, f = (hi - o) / d;
			if (n > f) { const q = n; n = f; f = q; }
			if (n > t0) { t0 = n; ax = a; }
			if (f < t1) t1 = f;
			if (t0 > t1) return;
		}
		if (ax >= 0 && t0 < best) { best = t0; axis = ax; surface = s; }
	};
	for (const w of l.walls) {
		const y0 = w.baseY ?? 0;
		box(w.cx - w.width / 2, w.cx + w.width / 2, y0, y0 + w.height, w.cz - w.depth / 2, w.cz + w.depth / 2, "plaster");
	}
	const bare = best;
	if (furnished) for (const c of l.colliders) {
		if (c.maxX < ax0 || c.minX > ax1 || c.maxZ < az0 || c.minZ > az1 || c.label?.startsWith("wall-")) continue;
		box(c.minX, c.maxX, c.minY ?? 0, c.maxY ?? heightOf(c.label), c.minZ, c.maxZ, materialOf(c.label));
	}
	furniture = best < bare;
	if (dy < -1e-6 && -oy / dy < best) {
		best = -oy / dy; axis = 1; furniture = false; surface = floorSurfaceAt(l, ox + dx * best, oz + dz * best);
	} else if (dy > 1e-6) {
		const inHall = ox >= l.corridor.minX && ox <= l.corridor.maxX;
		const t = ((inHall ? CORRIDOR_CEILING_Y : ROOM_CEILING_Y) - oy) / dy;
		if (t > 0 && t < best) { best = t; axis = 1; surface = "ceiling"; furniture = false; }
	}
	if (axis < 0) return null;
	return {
		t: best, x: ox + dx * best, y: oy + dy * best, z: oz + dz * best,
		nx: axis === 0 ? -Math.sign(dx) : 0, ny: axis === 1 ? -Math.sign(dy) : 0, nz: axis === 2 ? -Math.sign(dz) : 0, surface, furniture,
	};
}
