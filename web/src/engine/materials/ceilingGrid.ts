/** First tiles of a row of lights: at least one tile stays free along each wall. */
const starts = (n: number, span: number, pitch: number): number[] => {
	const count = Math.max(1, Math.floor((n - 2 - span) / pitch) + 1);
	const first = Math.max(0, Math.round((n - (count - 1) * pitch - span) / 2));
	return Array.from({ length: count }, (_, i) => first + i * pitch).filter((i) => i + span <= n);
};

/** The tile grid of a room ceiling. Lights are 2 x 1 tiles; a return grille takes the tile beside every second light. */
export function roomCeilingGrid(w: number, d: number) {
	const nx = Math.max(2, Math.round(w / 0.6)), nz = Math.max(2, Math.round(d / 0.6));
	const xs = starts(nx, 2, 5), zs = starts(nz, 1, 4);
	const grilles: Array<[number, number]> = [];
	for (let gx = 0; gx < xs.length - 1; gx += 2) for (let gz = 0; gz < zs.length; gz += 2) grilles.push([xs[gx]! + 2, zs[gz]!]);
	return { nx, nz, xs, zs, grilles };
}
