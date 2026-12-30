import * as THREE from "three";
import type { PropMaterial } from "../audio/synth.ts";

type XYZ = { x: number; y: number; z: number };

/** One small piece of merged or instanced geometry that belongs to some object. */
export interface BreakPart {
	box: THREE.Box3;
	color: number;
	material: PropMaterial;
	/** Printed quads and dirt follow the object that they lie on, but are no object of their own. */
	flat?: boolean;
	/** Parts with the same name are one thing, whatever their size. */
	unit?: string | null;
	/** Holds water, so it leaves a puddle. */
	wet?: boolean;
	/** Moves the part from its first place. */
	move?(m: THREE.Matrix4): void;
	/** Lowest point after such a move. */
	lowest?(m: THREE.Matrix4): number;
	/** Distance along the ray to the surface, or null. */
	hit(ray: THREE.Ray): number | null;
	hide(): void;
}

export interface Breakable { key: string; box: THREE.Box3; parts: BreakPart[]; material: PropMaterial; broken: boolean; unit?: string }

/** Larger parts are furniture. They hold the small things and do not break. */
const LARGE = 0.5;
const TOUCH = 0.004;

const extent = (b: THREE.Box3) => Math.max(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
const near = (a: THREE.Box3, b: THREE.Box3, e: number) =>
	a.min.x <= b.max.x + e && b.min.x <= a.max.x + e && a.min.y <= b.max.y + e && b.min.y <= a.max.y + e && a.min.z <= b.max.z + e && b.min.z <= a.max.z + e;
/** How deep two boxes overlap on their shallowest axis; negative when they are apart. */
const depth = (a: THREE.Box3, b: THREE.Box3) => Math.min(
	Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x),
	Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y),
	Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z),
);

/** Joins parts that touch to objects. What is built into furniture (handles, hinges, feet) stays with the furniture. */
export function groupParts(all: readonly BreakPart[]): Breakable[] {
	const parts = all.filter((p) => !p.unit), units = new Map<string, BreakPart[]>();
	for (const p of all) if (p.unit) { const l = units.get(p.unit); if (l) l.push(p); else units.set(p.unit, [p]); }
	const large = parts.filter((p) => !p.flat && extent(p.box) > LARGE);
	const small = parts.filter((p) => !p.flat && extent(p.box) <= LARGE).sort((a, b) => a.box.min.x - b.box.min.x);
	const root = small.map((_, i) => i);
	const find = (i: number): number => { while (root[i] !== i) { root[i] = root[root[i]!]!; i = root[i]!; } return i; };
	for (let i = 0; i < small.length; i++) for (let j = i + 1; j < small.length && small[j]!.box.min.x <= small[i]!.box.max.x + TOUCH; j++) {
		if (near(small[i]!.box, small[j]!.box, TOUCH)) root[find(j)] = find(i);
	}
	const sets = new Map<number, BreakPart[]>();
	small.forEach((p, i) => { const k = find(i); const l = sets.get(k); if (l) l.push(p); else sets.set(k, [p]); });
	const out: Breakable[] = [];
	const finish = (list: BreakPart[], box: THREE.Box3, unit?: string) => {
		const share = new Map<PropMaterial, number>();
		for (const p of list) { const s = p.box.getSize(new THREE.Vector3()); share.set(p.material, (share.get(p.material) ?? 0) + s.x * s.y + s.y * s.z + s.x * s.z); }
		const material = [...share].sort((a, b) => b[1] - a[1])[0]![0];
		const c = box.getCenter(new THREE.Vector3());
		out.push({ key: `${Math.round(c.x * 50)},${Math.round(c.y * 50)},${Math.round(c.z * 50)}`, box, parts: list, material, broken: false, unit });
	};
	for (const [name, list] of units) finish(list, list.reduce((b, p) => b.union(p.box), new THREE.Box3()), name);
	for (const list of sets.values()) {
		const box = list.reduce((b, p) => b.union(p.box), new THREE.Box3());
		const e = extent(box);
		// Not a crumb, not furniture, not a cable or a mat on the floor.
		if (e < 0.03 || e > 0.75 || box.max.y < 0.1) continue;
		if (large.some((l) => depth(box, l.box) > 0.006)) continue;
		finish(list, box);
	}
	for (const p of parts) {
		if (!p.flat || extent(p.box) > LARGE) continue;
		const { x, y, z } = p.box.getCenter(new THREE.Vector3());
		out.find(({ box: b }) => x > b.min.x - 0.01 && x < b.max.x + 0.01 && z > b.min.z - 0.01 && z < b.max.z + 0.01 && y > b.min.y - 0.012 && y < b.max.y + 0.012)?.parts.push(p);
	}
	return out;
}

/** Parts of a merged geometry: vertex ranges that `Batch.add` recorded. */
export function batchParts(geometry: THREE.BufferGeometry, ranges: ReadonlyArray<{ from: number; to: number; start: number; end: number; color: number; unit?: string | null }>, material: PropMaterial, flat = false): BreakPart[] {
	const pos = geometry.attributes.position as THREE.BufferAttribute, nor = geometry.attributes.normal as THREE.BufferAttribute | undefined, index = geometry.index!;
	const v = new THREE.Vector3();
	return ranges.map(({ from, to, start, end, color, unit }) => {
		let rest: { p: Float32Array; n: Float32Array } | null = null;
		const first = () => (rest ??= { p: (pos.array as Float32Array).slice(from * 3, to * 3), n: nor ? (nor.array as Float32Array).slice(from * 3, to * 3) : new Float32Array((to - from) * 3) });
		const box = new THREE.Box3();
		for (let i = from; i < to; i++) box.expandByPoint(v.fromBufferAttribute(pos, i));
		return {
			box, color, material, flat, unit,
			move: (m) => {
				const r = first();
				for (let i = from; i < to; i++) {
					v.fromArray(r.p, (i - from) * 3).applyMatrix4(m); pos.setXYZ(i, v.x, v.y, v.z);
					if (nor) { v.fromArray(r.n, (i - from) * 3).transformDirection(m); nor.setXYZ(i, v.x, v.y, v.z); }
				}
				for (const a of nor ? [pos, nor] : [pos]) { a.addUpdateRange(from * 3, (to - from) * 3); a.needsUpdate = true; }
			},
			lowest: (m) => { const r = first(); let low = Infinity; for (let i = 0; i < r.p.length; i += 3) low = Math.min(low, v.fromArray(r.p, i).applyMatrix4(m).y); return low; },
			hit: (ray) => {
				const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), at = new THREE.Vector3();
				let best: number | null = null;
				for (let i = start; i < end; i += 3) {
					a.fromBufferAttribute(pos, index.getX(i)); b.fromBufferAttribute(pos, index.getX(i + 1)); c.fromBufferAttribute(pos, index.getX(i + 2));
					if (!ray.intersectTriangle(a, b, c, false, at)) continue;
					const d = at.distanceTo(ray.origin);
					if (best === null || d < best) best = d;
				}
				return best;
			},
			hide: () => {
				const { x, y, z } = v.fromBufferAttribute(pos, from);
				for (let i = from; i < to; i++) pos.setXYZ(i, x, y, z);
				pos.addUpdateRange(from * 3, (to - from) * 3);
				pos.needsUpdate = true;
			},
		} satisfies BreakPart;
	});
}

/** Each instance is one part. Its box is exact enough for a glass. */
export function instanceParts(mesh: THREE.InstancedMesh, material: PropMaterial, color: number): BreakPart[] {
	mesh.updateWorldMatrix(true, false);
	mesh.geometry.computeBoundingBox();
	const m = new THREE.Matrix4(), at = new THREE.Vector3();
	return Array.from({ length: mesh.count }, (_, i) => {
		mesh.getMatrixAt(i, m);
		const box = mesh.geometry.boundingBox!.clone().applyMatrix4(m.premultiply(mesh.matrixWorld));
		return {
			box, color, material, wet: true,
			hit: (ray) => (ray.intersectBox(box, at) ? at.distanceTo(ray.origin) : null),
			hide: () => { mesh.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0)); mesh.instanceMatrix.needsUpdate = true; },
		} satisfies BreakPart;
	});
}

/** Units with a wall or a floor in their name fall in one piece; the others go to pieces. */
export const falls = (o: Breakable) => /^(frame|easel|dial)/.test(o.unit ?? "");

/** The small things on tables, shelves and walls. A hit removes the thing; the caller throws the pieces. */
export class Breakables {
	readonly objects: Breakable[];
	/** What belongs to no object: papers and stains on a wall, long banners, boards. They go only with the wall behind them. */
	readonly fixed: Array<{ key: string; box: THREE.Box3; parts: BreakPart[] }>;
	constructor(parts: readonly BreakPart[], private readonly broken: Set<string>) {
		this.objects = groupParts(parts);
		const taken = new Set(this.objects.flatMap((o) => o.parts));
		// Parts that touch hang together: a cabinet with its door and frame.
		const sets: Array<{ box: THREE.Box3; parts: BreakPart[] }> = [];
		for (const p of parts) {
			if (taken.has(p) || p.box.min.y < 0.25) continue;
			const mine = sets.filter((s) => near(s.box, p.box, TOUCH)), all = { box: p.box.clone(), parts: [p] };
			for (const s of mine) { all.box.union(s.box); all.parts.push(...s.parts); sets.splice(sets.indexOf(s), 1); }
			sets.push(all);
		}
		this.fixed = sets.map((s) => { const c = s.box.getCenter(new THREE.Vector3()); return { ...s, key: `fixed:${[c.x, c.y, c.z].map((q) => Math.round(q * 200)).join()}` }; });
		for (const { key, parts: list } of this.fixed) if (broken.has(key)) for (const p of list) p.hide();
		for (const o of this.objects) if (broken.has(o.key)) { if (falls(o)) o.broken = true; else this.hide(o); }
	}

	/** Takes down the fixed parts whose wall is gone, and tells which. */
	takeDown(lost: (box: THREE.Box3) => boolean): BreakPart[] {
		return this.fixed.filter(({ key, box }) => !this.broken.has(key) && lost(box)).flatMap(({ key, parts }) => { this.broken.add(key); for (const p of parts) p.hide(); return parts; });
	}

	/** What stands on a thing that has just gone. */
	above(box: THREE.Box3): Breakable[] {
		return this.objects.filter(({ broken, unit, box: b }) => !broken && !unit && Math.abs(b.min.y - box.max.y) < 0.012 && b.min.x < box.max.x && b.max.x > box.min.x && b.min.z < box.max.z && b.max.z > box.min.z);
	}

	/** Counts as broken, but its parts stay: the caller moves them. */
	drop(o: Breakable): void { this.broken.add(o.key); o.broken = true; this.onGone?.(o); }

	raycast(origin: XYZ, dir: XYZ, maxDist: number): { object: Breakable; dist: number } | null {
		const ray = new THREE.Ray(new THREE.Vector3().copy(origin as THREE.Vector3), new THREE.Vector3().copy(dir as THREE.Vector3).normalize());
		const at = new THREE.Vector3();
		let best: { object: Breakable; dist: number } | null = null;
		for (const o of this.objects) {
			if (o.broken || !ray.intersectBox(o.box, at) || at.distanceTo(ray.origin) > (best?.dist ?? maxDist)) continue;
			for (const p of o.parts) {
				if ((p.flat && !p.unit) || !ray.intersectsBox(p.box)) continue;
				const d = p.hit(ray);
				if (d !== null && d <= (best?.dist ?? maxDist)) best = { object: o, dist: d };
			}
		}
		return best;
	}

	/** Everything that a swing of this width reaches, nearest first. */
	sweep(origin: XYZ, dir: XYZ, reach: number, radius: number): Breakable[] {
		const o = new THREE.Vector3().copy(origin as THREE.Vector3), d = new THREE.Vector3().copy(dir as THREE.Vector3).normalize();
		const seg = new THREE.Line3(o, o.clone().addScaledVector(d, reach)), c = new THREE.Vector3(), q = new THREE.Vector3();
		return this.objects
			.filter((b) => !b.broken && b.box.distanceToPoint(seg.closestPointToPoint(b.box.getCenter(c), true, q)) < radius)
			.sort((a, b) => a.box.distanceToPoint(o) - b.box.distanceToPoint(o));
	}

	smash(o: Breakable): void {
		this.broken.add(o.key);
		this.hide(o);
	}

	/** Tells the engine that a thing is gone. */
	onGone: ((o: { box: THREE.Box3 }) => void) | null = null;
	/** Boxes of fixtures that fell or broke, for a floor that is built again. */
	readonly cleared: THREE.Box3[] = [];
	clearSpace(box: THREE.Box3): void { this.cleared.push(box.clone()); this.onGone?.({ box }); }

	private hide(o: Breakable): void {
		o.broken = true;
		this.onGone?.(o);
		for (const p of o.parts) p.hide();
	}
}
