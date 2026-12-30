/** Small seeded generator (mulberry32), so every synthesised buffer is repeatable in tests. */
export type Rng = () => number;

export function makeRng(seed: number): Rng {
	let s = seed | 0;
	return () => {
		s = (s + 0x6d2b79f5) | 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Variant index in [0, count) that is never equal to the previous one (when there is a choice). */
export function pickVariant(count: number, last: number, rnd: Rng = Math.random): number {
	if (count <= 1) return 0;
	if (last < 0 || last >= count) return Math.min(count - 1, Math.floor(rnd() * count));
	const k = Math.min(count - 2, Math.floor(rnd() * (count - 1)));
	return k >= last ? k + 1 : k;
}
