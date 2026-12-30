/**
 * Breaks real furniture. A thing is taken out of the merged or instanced meshes that draw it, cut along jagged
 * surfaces, and each cut gets a cap, so every piece has thickness. Whole triangles keep the vertex buffers of their
 * source: a piece costs one small index buffer, and the graphics card gets no copy of a sofa in the middle of a swing.
 */
import * as THREE from "three";
import type { Surface } from "./Wrecks.ts";

type Attr = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
/** One drawable with one material, in the pose in which it stands now. */
export interface Source {
	mesh: THREE.Mesh;
	/** -1 when the mesh is not instanced. */
	instance: number;
	world: THREE.Matrix4;
	material: THREE.Material;
	attrs: Array<[string, Attr]>;
	/** World position of each vertex that was asked for. */
	pos: Float32Array;
	known: Uint8Array;
	look(a: number): { surface: Surface; color: number };
}

/** Floats of one vertex of a cut triangle: world position first, then every attribute of the source in its own space. */
type Vert = number[];
export interface Chunk { refs: Map<Source, number[]>; cut: Map<Source, Vert[]>; core: number[] }
export const emptyChunk = (): Chunk => ({ refs: new Map(), cut: new Map(), core: [] });

/** What shows inside a broken thing. */
export const CORE: Record<Surface, number> = { wood: 0xc79f6c, metal: 0x6d7174, plastic: 0x55585a, cloth: 0xd9c489, paper: 0xd8d2c0, plaster: 0xd9d6cb, glass: 0xb9c6c2, carpet: 0x8a8678, lamp: 0xd8d8d8 };

const V = new THREE.Vector3();
export function worldOf(s: Source, i: number): number {
	const o = i * 3;
	if (!s.known[i]) {
		V.fromBufferAttribute(s.attrs[0]![1] as THREE.BufferAttribute, i).applyMatrix4(s.world);
		s.pos[o] = V.x; s.pos[o + 1] = V.y; s.pos[o + 2] = V.z; s.known[i] = 1;
	}
	return o;
}

export function makeSource(mesh: THREE.Mesh, instance: number, material: THREE.Material, look: Source["look"]): Source {
	const g = mesh.geometry, world = mesh.matrixWorld.clone();
	if (instance >= 0) { const m = new THREE.Matrix4(); (mesh as THREE.InstancedMesh).getMatrixAt(instance, m); world.multiply(m); }
	const n = g.attributes.position!.count, rest = Object.entries(g.attributes).filter(([k]) => k !== "position").sort(([a], [b]) => Number(b === "normal") - Number(a === "normal")) as Array<[string, Attr]>;
	return { mesh, instance, world, material, attrs: [["position", g.attributes.position as Attr], ...rest], pos: new Float32Array(n * 3), known: new Uint8Array(n), look };
}

function vert(s: Source, i: number): Vert {
	const o = worldOf(s, i), v = [s.pos[o]!, s.pos[o + 1]!, s.pos[o + 2]!];
	for (const [, a] of s.attrs) { v.push(a.getX(i)); if (a.itemSize > 1) v.push(a.getY(i)); if (a.itemSize > 2) v.push(a.getZ(i)); if (a.itemSize > 3) v.push(a.getW(i)); }
	return v;
}
const mix = (a: Vert, b: Vert, k: number): Vert => a.map((x, i) => x + (b[i]! - x) * k);

/** A jagged cut: a plane whose height over `t` is a broken line. */
export interface Cut { n: THREE.Vector3; t: THREE.Vector3; b: THREE.Vector3; c: number; t0: number; step: number; h: number[]; amp: number; splinters: boolean }

export function makeCut(normal: THREE.Vector3, through: THREE.Vector3, rng: () => number, amp = 0.018, step = 0.07, reach = 3, splinters = true): Cut {
	const n = normal.clone().normalize();
	// The jag runs along the floor when it can: a board breaks across its width.
	const t = new THREE.Vector3(0, 1, 0).cross(n);
	if (t.lengthSq() < 0.05) t.set(1, 0, 0).cross(n);
	t.normalize();
	const b = new THREE.Vector3().crossVectors(n, t), t0 = t.dot(through) - reach, count = Math.ceil((reach * 2) / step) + 1;
	let last = 0;
	const h = Array.from({ length: count }, () => { const next = (rng() - 0.5) * 2 * amp; last = last * 0.25 + next * 0.75; return last; });
	return { n, t, b, c: n.dot(through), t0, step, h, amp, splinters };
}
const along = (c: Cut, x: number, y: number, z: number) => (c.t.x * x + c.t.y * y + c.t.z * z - c.t0) / c.step;
const strip = (c: Cut, q: number) => Math.max(0, Math.min(c.h.length - 2, Math.floor(q)));
const over = (c: Cut, v: Vert, k: number) => c.n.x * v[0]! + c.n.y * v[1]! + c.n.z * v[2]! - c.c - (c.h[k]! + (c.h[k + 1]! - c.h[k]!) * (along(c, v[0]!, v[1]!, v[2]!) - k));

/** Splits a convex polygon where f changes its sign. Returns the parts and the crossing points. */
function split(poly: Vert[], f: number[]): { up: Vert[]; down: Vert[]; cross: Vert[] } {
	const up: Vert[] = [], down: Vert[] = [], cross: Vert[] = [];
	for (let i = 0; i < poly.length; i++) {
		const a = poly[i]!, b = poly[(i + 1) % poly.length]!, fa = f[i]!, fb = f[(i + 1) % poly.length]!;
		if (fa >= 0) up.push(a); else down.push(a);
		if ((fa >= 0) !== (fb >= 0)) { const m = mix(a, b, fa / (fa - fb)); up.push(m); down.push(m); cross.push(m); }
	}
	return { up, down, cross };
}

interface Seam { k: number; a: Vert; b: Vert; s: Source | null; i: number }

/** Cuts a chunk in two: the side to which the normal points, and the other. Caps close both. */
export function cutChunk(chunk: Chunk, cut: Cut, rng: () => number): [Chunk, Chunk] {
	const out: [Chunk, Chunk] = [emptyChunk(), emptyChunk()], seams: Seam[] = [], { n, c, amp } = cut;
	const fan = (list: Vert[], poly: Vert[]) => { for (let i = 1; i + 1 < poly.length; i++) list.push(poly[0]!, poly[i]!, poly[i + 1]!); };
	/** Returns 1 or 0 for a triangle on one side; else null, with its parts already stored. */
	const triangle = (tri: Vert[], keep: (side: 0 | 1, poly: Vert[]) => void, s: Source | null, i: number): 0 | 1 | null => {
		let lo = Infinity, hi = -Infinity;
		for (const v of tri) { const q = along(cut, v[0]!, v[1]!, v[2]!); if (q < lo) lo = q; if (q > hi) hi = q; }
		let rest = tri;
		const parts: Array<[0 | 1, Vert[]]> = [], mine: Seam[] = [];
		for (let k = strip(cut, lo); rest.length > 2; k++) {
			let now = rest;
			if (k + 1 < hi && k + 1 < cut.h.length - 1) { const e = split(rest, rest.map((v) => along(cut, v[0]!, v[1]!, v[2]!) - (k + 1))); now = e.down; rest = e.up; }
			else rest = [];
			if (now.length < 3) continue;
			const { up, down, cross } = split(now, now.map((v) => over(cut, v, k)));
			if (up.length > 2) parts.push([0, up]);
			if (down.length > 2) parts.push([1, down]);
			if (cross.length === 2) mine.push({ k, a: cross[0]!, b: cross[1]!, s, i });
		}
		if (!parts.length) return 0;
		if (parts.every(([q]) => q === parts[0]![0])) return parts[0]![0];
		for (const [q, p] of parts) keep(q, p);
		seams.push(...mine);
		return null;
	};
	for (const [s, list] of chunk.refs) {
		const sides: [number[], number[]] = [[], []], cuts: [Vert[], Vert[]] = [[], []];
		for (let i = 0; i < list.length; i += 3) {
			let up = 0, down = 0;
			for (let j = 0; j < 3; j++) { const o = worldOf(s, list[i + j]!), d = n.x * s.pos[o]! + n.y * s.pos[o + 1]! + n.z * s.pos[o + 2]! - c; if (d > amp) up++; else if (d < -amp) down++; }
			let side: 0 | 1 | null = up === 3 ? 0 : down === 3 ? 1 : null;
			if (side === null) side = triangle([vert(s, list[i]!), vert(s, list[i + 1]!), vert(s, list[i + 2]!)], (q, p) => fan(cuts[q], p), s, list[i]!);
			if (side !== null) sides[side].push(list[i]!, list[i + 1]!, list[i + 2]!);
		}
		for (const q of [0, 1] as const) { if (sides[q].length) out[q].refs.set(s, sides[q]); if (cuts[q].length) out[q].cut.set(s, cuts[q]); }
	}
	for (const [s, list] of chunk.cut) {
		const at = (q: 0 | 1) => { let l = out[q].cut.get(s); if (!l) out[q].cut.set(s, (l = [])); return l; };
		for (let i = 0; i < list.length; i += 3) {
			const tri = [list[i]!, list[i + 1]!, list[i + 2]!], side = triangle(tri, (q, p) => fan(at(q), p), s, -1);
			if (side !== null) at(side).push(...tri);
		}
	}
	// Old break faces are cut too. Nine floats of a core vertex: position, normal, colour.
	for (let i = 0; i < chunk.core.length; i += 27) {
		const tri = [0, 9, 18].map((o) => chunk.core.slice(i + o, i + o + 9)), put = (q: 0 | 1, p: Vert[]) => { const l: Vert[] = []; fan(l, p); for (const v of l) out[q].core.push(...v); };
		const side = triangle(tri, put, null, -1);
		if (side !== null) for (const v of tri) out[side].core.push(...v);
	}
	cap(cut, seams, out, rng);
	return out;
}

/** Closes the cut. The outline of each solid is a loop; in each strip of the jag its hull is one flat face. */
function cap(cut: Cut, seams: Seam[], out: [Chunk, Chunk], rng: () => number): void {
	const root: number[] = [], ids = new Map<string, number>();
	const find = (i: number): number => { while (root[i] !== i) i = root[i] = root[root[i]!]!; return i; };
	const id = (v: Vert) => { const k = `${Math.round(v[0]! * 4000)},${Math.round(v[1]! * 4000)},${Math.round(v[2]! * 4000)}`; let i = ids.get(k); if (i === undefined) { ids.set(k, (i = root.length)); root.push(i); } return i; };
	const ends = seams.map((s) => { const a = id(s.a), b = id(s.b); root[find(a)] = find(b); return a; });
	const loops = new Map<number, Seam[]>();
	seams.forEach((s, i) => { const r = find(ends[i]!), l = loops.get(r); if (l) l.push(s); else loops.set(r, [s]); });
	const col = new THREE.Color(), p = new THREE.Vector3(), { n, t, b } = cut;
	let spikes = 160;
	for (const loop of loops.values()) {
		const src = loop.find((s) => s.s && s.i >= 0), look = src ? src.s!.look(src.i) : { surface: "wood" as Surface, color: 0 };
		if (look.surface === "glass" || look.surface === "lamp") continue;
		const strips = new Map<number, Array<[number, number]>>();
		for (const s of loop) for (const v of [s.a, s.b]) { let l = strips.get(s.k); if (!l) strips.set(s.k, (l = [])); p.set(v[0]!, v[1]!, v[2]!); l.push([t.dot(p), b.dot(p)]); }
		const wood = look.surface === "wood" && cut.splinters;
		for (const [k, pts] of strips) {
			const ring = hull2(pts);
			if (ring.length < 3 || area2(ring) < 2e-6) continue;
			const slope = (cut.h[k + 1]! - cut.h[k]!) / cut.step, face = n.clone().addScaledVector(t, -slope).normalize();
			const lift = (q: readonly [number, number], extra = 0) => { const f = (q[0] - cut.t0) / cut.step - k; return new THREE.Vector3().addScaledVector(n, cut.c + cut.h[k]! + (cut.h[k + 1]! - cut.h[k]!) * f + extra).addScaledVector(t, q[0]).addScaledVector(b, q[1]); };
			col.setHex(look.surface === "plastic" ? look.color : CORE[look.surface]).multiplyScalar(0.86 + rng() * 0.26);
			const push = (side: 0 | 1, a: THREE.Vector3, bb: THREE.Vector3, d: THREE.Vector3, nn: THREE.Vector3, shade = 1) => {
				const flip = p.subVectors(bb, a).cross(V.subVectors(d, a)).dot(nn) < 0;
				for (const q of flip ? [a, d, bb] : [a, bb, d]) out[side].core.push(q.x, q.y, q.z, nn.x, nn.y, nn.z, col.r * shade, col.g * shade, col.b * shade);
			};
			const pt = ring.map((q) => lift(q)), back = face.clone().negate();
			for (let i = 1; i + 1 < pt.length; i++) { push(0, pt[0]!, pt[i]!, pt[i + 1]!, back); push(1, pt[0]!, pt[i]!, pt[i + 1]!, face); }
			if (!wood) continue;
			// Torn fibres stand out of the break.
			for (let m = Math.min(5, 1 + Math.round(area2(ring) / 0.0005)); m > 0 && spikes > 0; m--, spikes--) {
				const i = 1 + Math.floor(rng() * (ring.length - 2)), u = Math.sqrt(rng()), w = rng(), q: [number, number] = [0, 1].map((e) => ring[0]![e]! * (1 - u) + (ring[i]![e]! * (1 - w) + ring[i + 1]![e]! * w) * u) as [number, number];
				const side = rng() < 0.5 ? 0 : 1, out1 = side ? 1 : -1, w2 = 0.003 + rng() * 0.006, len = 0.012 + rng() ** 2 * 0.05;
				const base = [0, 2.1, 4.2].map((e) => lift([q[0] + Math.cos(e) * w2, q[1] + Math.sin(e) * w2 * 0.6])), tip = lift([q[0] + (rng() - 0.5) * 0.012, q[1] + (rng() - 0.5) * 0.008], out1 * len);
				for (let e = 0; e < 3; e++) { const a = base[e]!, d = base[(e + 1) % 3]!, nn = new THREE.Vector3().subVectors(d, a).cross(V.subVectors(tip, a)).normalize(); if (nn.dot(p.copy(a).add(d).multiplyScalar(0.5).sub(lift(q))) < 0) nn.negate(); push(side, a, d, tip, nn, 1.12); }
			}
		}
	}
}

export function hull2(pts: Array<[number, number]>): Array<[number, number]> {
	const l = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const half = (list: Array<[number, number]>) => {
		const h: Array<[number, number]> = [];
		for (const q of list) { while (h.length > 1) { const a = h[h.length - 2]!, b = h[h.length - 1]!; if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) > 1e-10) break; h.pop(); } h.push(q); }
		h.pop();
		return h;
	};
	return [...half(l), ...half(l.reverse())];
}
function area2(r: Array<[number, number]>): number { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i]!, q = r[(i + 1) % r.length]!; a += p[0] * q[1] - q[0] * p[1]; } return Math.abs(a) / 2; }

export const isEmpty = (c: Chunk) => !c.refs.size && !c.cut.size && !c.core.length;

/** Bounds, middle and a small set of outer points of a chunk. */
export function shapeOf(c: Chunk): { box: THREE.Box3; hull: THREE.Vector3[] } {
	const box = new THREE.Box3(), dirs = DIRS, best = dirs.map(() => -Infinity), at = dirs.map(() => new THREE.Vector3());
	const see = (x: number, y: number, z: number) => {
		box.expandByPoint(V.set(x, y, z));
		for (let i = 0; i < dirs.length; i++) { const d = dirs[i]!, q = d[0] * x + d[1] * y + d[2] * z; if (q > best[i]!) { best[i] = q; at[i]!.set(x, y, z); } }
	};
	for (const [s, l] of c.refs) { const step = Math.max(1, Math.floor(l.length / 2400)); for (let i = 0; i < l.length; i += step) { const o = worldOf(s, l[i]!); see(s.pos[o]!, s.pos[o + 1]!, s.pos[o + 2]!); } }
	for (const l of c.cut.values()) { const step = Math.max(1, Math.floor(l.length / 1200)); for (let i = 0; i < l.length; i += step) see(l[i]![0]!, l[i]![1]!, l[i]![2]!); }
	if (box.isEmpty()) for (let i = 0; i < c.core.length; i += 9) see(c.core[i]!, c.core[i + 1]!, c.core[i + 2]!);
	const hull: THREE.Vector3[] = [];
	for (const p of at) if (!hull.some((q) => q.distanceToSquared(p) < 1e-5)) hull.push(p.clone());
	return { box, hull };
}
const DIRS: Array<[number, number, number]> = [];
for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (x || y || z) { const l = Math.hypot(x, y, z); DIRS.push([x / l, y / l, z / l]); }

/** Meshes of a chunk, at the place where it stood. */
export function meshesOf(c: Chunk, core: THREE.Material): THREE.Mesh[] {
	const out: THREE.Mesh[] = [];
	const add = (g: THREE.BufferGeometry, m: THREE.Material, world: THREE.Matrix4 | null) => {
		const mesh = new THREE.Mesh(g, m);
		mesh.castShadow = mesh.receiveShadow = true;
		mesh.matrixAutoUpdate = false;
		if (world) mesh.matrix.copy(world);
		out.push(mesh);
		return mesh;
	};
	for (const [s, l] of c.refs) {
		const g = new THREE.BufferGeometry(), n = s.known.length, box = new THREE.Box3(), a = s.attrs[0]![1] as THREE.BufferAttribute;
		for (const [k, at] of s.attrs) g.setAttribute(k, at);
		g.setIndex(n > 65535 ? new THREE.Uint32BufferAttribute(l, 1) : new THREE.Uint16BufferAttribute(l, 1));
		for (const i of l) box.expandByPoint(V.fromBufferAttribute(a, i));
		g.boundingBox = box; g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
		add(g, s.material, s.world).name = s.mesh.name;
	}
	for (const [s, l] of c.cut) {
		const g = new THREE.BufferGeometry();
		let o = 3;
		for (const [k, at] of s.attrs) { const w = at.itemSize, f = new Float32Array(l.length * w); l.forEach((v, i) => { for (let j = 0; j < w; j++) f[i * w + j] = v[o + j]!; }); g.setAttribute(k, new THREE.BufferAttribute(f, w)); o += w; }
		g.computeBoundingBox(); g.computeBoundingSphere();
		add(g, s.material, s.world).name = s.mesh.name;
	}
	if (c.core.length) {
		const n = c.core.length / 9, g = new THREE.BufferGeometry(), p = new Float32Array(n * 3), q = new Float32Array(n * 3), k = new Float32Array(n * 3), uv = new Float32Array(n * 2);
		for (let i = 0; i < n; i++) {
			const o = i * 9;
			for (let j = 0; j < 3; j++) { p[i * 3 + j] = c.core[o + j]!; q[i * 3 + j] = c.core[o + 3 + j]!; k[i * 3 + j] = c.core[o + 6 + j]!; }
			// The chips of the board are laid on along the floor plan and the height.
			uv[i * 2] = (p[i * 3]! + p[i * 3 + 2]!) / 0.24; uv[i * 2 + 1] = (p[i * 3 + 1]! + p[i * 3]! * 0.3) / 0.24;
		}
		g.setAttribute("position", new THREE.BufferAttribute(p, 3)); g.setAttribute("normal", new THREE.BufferAttribute(q, 3)); g.setAttribute("color", new THREE.BufferAttribute(k, 3)); g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
		g.computeBoundingBox(); g.computeBoundingSphere();
		const m = add(g, core, null); m.name = "HeavyCore"; m.userData.surface = "wood";
	}
	return out;
}

/** Pushes a round hollow with creases into a chunk. Triangles near the blow are divided, so a flat door can bend. */
export function dent(c: Chunk, at: THREE.Vector3, dir: THREE.Vector3, radius: number, depth: number, rng: () => number): void {
	const a0 = rng() * 6.28, a1 = rng() * 6.28, side = new THREE.Vector3(0, 1, 0).cross(dir), up = new THREE.Vector3();
	if (side.lengthSq() < 0.01) side.set(1, 0, 0);
	side.normalize(); up.crossVectors(dir, side).normalize();
	const deep = (x: number, y: number, z: number) => {
		const dx = x - at.x, dy = y - at.y, dz = z - at.z, d = Math.hypot(dx, dy, dz) / radius;
		if (d >= 1) return 0;
		const u = dx * side.x + dy * side.y + dz * side.z, w = dx * up.x + dy * up.y + dz * up.z, ang = Math.atan2(w, u);
		const crease = 1 - 0.45 * Math.abs(Math.sin(ang * 1.5 + a0)) * Math.min(1, d * 2) - 0.2 * Math.abs(Math.sin(ang * 2.5 + a1)) * d;
		return depth * (1 - d * d) ** 1.6 * crease;
	};
	const L = radius / 5, near = (a: Vert, b: Vert) => {
		const ex = b[0]! - a[0]!, ey = b[1]! - a[1]!, ez = b[2]! - a[2]!, l2 = ex * ex + ey * ey + ez * ez;
		if (l2 < L * L) return false;
		const k = Math.max(0, Math.min(1, ((at.x - a[0]!) * ex + (at.y - a[1]!) * ey + (at.z - a[2]!) * ez) / l2));
		return Math.hypot(a[0]! + ex * k - at.x, a[1]! + ey * k - at.y, a[2]! + ez * k - at.z) < radius;
	};
	for (const s of new Set([...c.refs.keys(), ...c.cut.keys()])) {
		const stay: number[] = [], work: Vert[][] = [], done: Vert[] = c.cut.get(s) ?? [], old = done.splice(0);
		const refs = c.refs.get(s) ?? [];
		const touches = (t: Vert[]) => new THREE.Triangle(new THREE.Vector3(...(t[0]!.slice(0, 3) as [number, number, number])), new THREE.Vector3(...(t[1]!.slice(0, 3) as [number, number, number])), new THREE.Vector3(...(t[2]!.slice(0, 3) as [number, number, number]))).closestPointToPoint(at, V).distanceTo(at) < radius;
		for (let i = 0; i < refs.length; i += 3) {
			let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
			for (let j = 0; j < 3; j++) { const o = worldOf(s, refs[i + j]!); for (let e = 0; e < 3; e++) { lo[e] = Math.min(lo[e]!, s.pos[o + e]!); hi[e] = Math.max(hi[e]!, s.pos[o + e]!); } }
			const q = [at.x, at.y, at.z], far = q.some((v, e) => v < lo[e]! - radius || v > hi[e]! + radius);
			const t = far ? null : [vert(s, refs[i]!), vert(s, refs[i + 1]!), vert(s, refs[i + 2]!)];
			if (t && touches(t)) work.push(t); else stay.push(refs[i]!, refs[i + 1]!, refs[i + 2]!);
		}
		for (let i = 0; i < old.length; i += 3) { const t = [old[i]!, old[i + 1]!, old[i + 2]!]; if (touches(t)) work.push(t); else done.push(...t); }
		if (!work.length) { if (old.length) c.cut.set(s, done); continue; }
		const inv = s.world.clone().invert(), n3 = new THREE.Matrix3().getNormalMatrix(inv), hasN = s.attrs[1]?.[0] === "normal", N = new THREE.Vector3(), g = new THREE.Vector3(), flat = new THREE.Matrix3().getNormalMatrix(s.world);
		const move = (v: Vert): Vert => {
			const f = deep(v[0]!, v[1]!, v[2]!);
			if (!f) return v;
			const w = [...v], e = 0.004;
			w[0] = v[0]! + dir.x * f; w[1] = v[1]! + dir.y * f; w[2] = v[2]! + dir.z * f;
			V.set(w[0]!, w[1]!, w[2]!).applyMatrix4(inv); w[3] = V.x; w[4] = V.y; w[5] = V.z;
			if (hasN) {
				g.set(deep(v[0]! + e, v[1]!, v[2]!) - f, deep(v[0]!, v[1]! + e, v[2]!) - f, deep(v[0]!, v[1]!, v[2]! + e) - f).divideScalar(e);
				N.set(v[6]!, v[7]!, v[8]!).applyMatrix3(flat).normalize();
				g.addScaledVector(N, -g.dot(N)).multiplyScalar(-N.dot(dir));
				N.add(g).normalize().applyMatrix3(n3).normalize(); w[6] = N.x; w[7] = N.y; w[8] = N.z;
			}
			return w;
		};
		let budget = 6000;
		while (work.length) {
			const [a, b, d] = work.pop()! as [Vert, Vert, Vert], x = budget > 0 && near(a, b), y = budget > 0 && near(b, d), z = budget > 0 && near(d, a);
			budget--;
			if (!x && !y && !z) { done.push(move(a), move(b), move(d)); continue; }
			const ab = x ? mix(a, b, 0.5) : null, bd = y ? mix(b, d, 0.5) : null, da = z ? mix(d, a, 0.5) : null;
			if (ab && bd && da) work.push([a, ab, da], [ab, b, bd], [da, bd, d], [ab, bd, da]);
			else if (ab && bd) work.push([ab, b, bd], [a, ab, bd], [a, bd, d]);
			else if (bd && da) work.push([bd, d, da], [b, bd, da], [b, da, a]);
			else if (da && ab) work.push([da, a, ab], [d, da, ab], [d, ab, b]);
			else if (ab) work.push([a, ab, d], [ab, b, d]);
			else if (bd) work.push([b, bd, a], [bd, d, a]);
			else if (da) work.push([d, da, b], [da, a, b]);
		}
		if (stay.length) c.refs.set(s, stay); else c.refs.delete(s);
		c.cut.set(s, done);
	}
}
