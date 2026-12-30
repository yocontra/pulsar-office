/** Where the ballasts hang. The same grid rule as buildCeilingGrid in Architecture.ts. */
import type { FloorLayout, Vec3 } from "../FloorLayout.ts";

interface Box { minX: number; maxX: number; minZ: number; maxZ: number; ceilingY: number }

function grid(b: Box, cell: readonly [number, number], every: number, out: Vec3[]): void {
	const w = b.maxX - b.minX, d = b.maxZ - b.minZ;
	const nx = Math.max(1, Math.round(w / cell[0])), nz = Math.max(1, Math.round(d / cell[1]));
	for (let ix = 0; ix < nx; ix += every) for (let iz = 0; iz < nz; iz += every) {
		out.push({ x: b.minX + ((ix + 0.5) * w) / nx, y: b.ceilingY, z: b.minZ + ((iz + 0.5) * d) / nz });
	}
}

export function lightPanelPositions(layout: FloorLayout): Vec3[] {
	const out: Vec3[] = [];
	grid(layout.lobby, [1.6, 1.6], 2, out);
	grid(layout.corridor, [1.5, 2.2], 1, out);
	for (const r of layout.rooms) grid(r, [1.5, 1.5], 2, out);
	grid(layout.bossOffice, [1.5, 1.5], 2, out);
	grid(layout.weaponsRoom, [1.5, 1.5], 2, out);
	for (const c of layout.conferenceRooms) grid(c, [1.6, 1.6], 2, out);
	grid(layout.coffeeRoom, [1.6, 1.6], 2, out);
	return out;
}

/** The nearest `count` points within `range` that `accept` allows, nearest first. */
export function nearestPoints(points: readonly Vec3[], from: Vec3, count: number, range: number, accept: (p: Vec3) => boolean = () => true): Vec3[] {
	const best: Array<{ p: Vec3; d: number }> = [];
	for (const p of points) {
		const d = (p.x - from.x) ** 2 + (p.y - from.y) ** 2 + (p.z - from.z) ** 2;
		if (d > range * range || (best.length === count && d >= best[count - 1]!.d) || !accept(p)) continue;
		let i = best.length;
		while (i > 0 && best[i - 1]!.d > d) i--;
		best.splice(i, 0, { p, d });
		if (best.length > count) best.pop();
	}
	return best.map((b) => b.p);
}
