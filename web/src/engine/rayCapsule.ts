interface P { x: number; y: number; z: number }
const dot = (a: P, b: P) => a.x * b.x + a.y * b.y + a.z * b.z;
const sub = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

/** First point of a ray (unit direction) on a capsule from `a` to `b`, or null when it passes by. */
export function rayCapsule(o: P, d: P, a: P, b: P, r: number): { t: number; at: P } | null {
	const ab = sub(b, a), ao = sub(o, a);
	const len2 = dot(ab, ab), abd = dot(ab, d), aob = dot(ab, ao);
	// Closest approach of the ray to the segment.
	const den = len2 - abd * abd;
	let s = den > 1e-9 ? (aob - abd * dot(ao, d)) / den : 0;
	s = Math.max(0, Math.min(1, s));
	const c = { x: a.x + ab.x * s, y: a.y + ab.y * s, z: a.z + ab.z * s };
	const t = Math.max(0, dot(sub(c, o), d));
	// One more step on the segment for the clamped ray point.
	const q = { x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t };
	const s2 = len2 > 1e-9 ? Math.max(0, Math.min(1, dot(sub(q, a), ab) / len2)) : 0;
	const e = sub(q, { x: a.x + ab.x * s2, y: a.y + ab.y * s2, z: a.z + ab.z * s2 });
	const d2 = dot(e, e);
	if (d2 > r * r || (t === 0 && dot(sub(c, o), d) < -r)) return null;
	const back = Math.min(t, Math.sqrt(r * r - d2)), at = t - back;
	return { t: at, at: { x: o.x + d.x * at, y: o.y + d.y * at, z: o.z + d.z * at } };
}
