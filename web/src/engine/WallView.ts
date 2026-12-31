import * as THREE from "three";
import { cellNoise, type ServiceGap, type Wall, type WallDamage } from "./WallDamage.ts";

/**
 * Draws the walls that have damage. A whole wall keeps its own box, so an office that nobody touched looks as before.
 * A damaged wall is two painted boards with a torn edge, steel studs between them, and concrete where no room lies behind.
 */

const BOARD = 0.026, SUB = 4, INSET = 0.034, STUD_PITCH = 0.6;
const GYPSUM = 0xd9d5c9, CORE = 0xb9b4a6, PAPER = 0x8f8371, STEEL = 0x7d8285, CONCRETE = 0x86857f, DARK = 0x2b2926, PLATE = 0x6a5a45;

export interface WallParts { meshes: THREE.Mesh[]; baseboards: THREE.InstancedMesh | null; /** Instance of the skirting of each wall, or -1. */ baseIndex: number[]; group: THREE.Group }

class Build {
	pos: number[] = []; nor: number[] = []; uv: number[] = []; surf: number[] = []; col: number[] = []; raw: number[] = []; idx: number[] = [];
	private readonly c = new THREE.Color();
	vert(p: readonly number[], n: readonly number[]): number { this.pos.push(p[0]!, p[1]!, p[2]!); this.nor.push(n[0]!, n[1]!, n[2]!); return this.pos.length / 3 - 1; }
	paint(p: readonly number[], n: readonly number[], u: number, v: number, s: readonly number[]): number { this.uv.push(u, v); this.surf.push(...s); return this.vert(p, n); }
	tint(p: readonly number[], n: readonly number[], hex: number, tone = 1): number {
		this.raw.push(hex === CONCRETE ? 1 : 0);
		 this.c.setHex(hex); this.col.push(this.c.r * tone, this.c.g * tone, this.c.b * tone); return this.vert(p, n); }
	/** Four corners in order; the triangle order follows the normal. */
	quad(a: readonly number[], b: readonly number[], c: readonly number[], d: readonly number[], n: readonly number[], hex: number, tone = 1): void {
		const i = this.tint(a, n, hex, tone); this.tint(b, n, hex, tone); this.tint(c, n, hex, tone); this.tint(d, n, hex, tone);
		this.tri(i, i + 1, i + 2, n); this.tri(i, i + 2, i + 3, n);
	}
	tri(i: number, j: number, k: number, n: readonly number[]): void {
		const p = this.pos, ax = p[j * 3]! - p[i * 3]!, ay = p[j * 3 + 1]! - p[i * 3 + 1]!, az = p[j * 3 + 2]! - p[i * 3 + 2]!, bx = p[k * 3]! - p[i * 3]!, by = p[k * 3 + 1]! - p[i * 3 + 1]!, bz = p[k * 3 + 2]! - p[i * 3 + 2]!;
		const s = (ay * bz - az * by) * n[0]! + (az * bx - ax * bz) * n[1]! + (ax * by - ay * bx) * n[2]!;
		if (s >= 0) this.idx.push(i, j, k); else this.idx.push(i, k, j);
	}
	geometry(painted: boolean): THREE.BufferGeometry {
		const g = new THREE.BufferGeometry();
		g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
		g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
		if (painted) { g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2)); g.setAttribute("aSurf", new THREE.Float32BufferAttribute(this.surf, 4)); }
		else { g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3)); g.setAttribute("aRaw", new THREE.Float32BufferAttribute(this.raw, 1)); }
		g.setIndex(this.idx);
		g.computeBoundingSphere(); g.computeBoundingBox();
		return g;
	}
}

type P2 = readonly [number, number];

/** Geometry of one damaged wall around the centre of its box: what is painted, and what shows inside. */
export function wallRemains(w: Wall): { paint: THREE.BufferGeometry; core: THREE.BufferGeometry } {
	const paint = new Build(), core = new Build();
	const { nu, nv, su, sv, open, backed, length: L, height: H, thick: T } = w;
	const cu = L / 2, cv = H / 2;
	const at = (u: number, v: number, n: number): number[] => (w.alongX ? [u - cu, v - cv, n] : [n, v - cv, u - cu]);
	const dir = (u: number, v: number, n: number): number[] => (w.alongX ? [u, v, n] : [n, v, u]);
	const lost = (i: number, j: number) => i >= 0 && j >= 0 && i < nu && j < nv && open[j * nu + i] === 1;
	const stands = (i: number, j: number) => i >= 0 && j >= 0 && i < nu && j < nv && open[j * nu + i] === 0;
	const seed = w.index * 3.7;

	for (const side of [1, -1]) {
		const n = dir(0, 0, side), h = T / 2, salt = seed + side * 0.5;
		/** Grid corner. Where a hole touches it, it leaves its place. The outer edge of the wall stays straight. */
		const corner = (i: number, j: number): P2 => {
			const near = +lost(i - 1, j - 1) + +lost(i, j - 1) + +lost(i - 1, j) + +lost(i, j);
			const u = i * su, v = j * sv;
			if (!near) return [u, v];
			const edgeU = i === 0 || i === nu, edgeV = j === 0 || j === nv;
			return [edgeU ? u : u + (cellNoise(i, j, salt) - 0.5) * su * 0.62, edgeV ? v : v + (cellNoise(j, i, salt + 9) - 0.5) * sv * 0.62];
		};
		/** The points from a to b (without b). A torn edge is uneven. The noise comes from the grid edge, so both cells beside it agree. */
		const edge = (i0: number, j0: number, i1: number, j1: number, torn: boolean): P2[] => {
			const flip = i1 < i0 || j1 < j0, a = flip ? corner(i1, j1) : corner(i0, j0), b = flip ? corner(i0, j0) : corner(i1, j1);
			if (!torn) return [flip ? b : a];
			const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, tx = -(b[1] - a[1]) / len, ty = (b[0] - a[0]) / len, pts: P2[] = [a];
			const kx = Math.min(i0, i1) + (i0 === i1 ? 0.5 : 0), ky = Math.min(j0, j1) + (j0 === j1 ? 0.5 : 0);
			for (let q = 1; q < SUB; q++) {
				const t = (q + (cellNoise(kx + q, ky, salt) - 0.5) * 0.6) / SUB, o = (cellNoise(kx, ky + q, salt + 3) - 0.5) * 0.075;
				pts.push([a[0] + (b[0] - a[0]) * t + tx * o, a[1] + (b[1] - a[1]) * t + ty * o]);
			}
			pts.push(b);
			if (flip) pts.reverse();
			return pts.slice(0, -1);
		};
		const face = w.alongX ? (side > 0 ? 4 : 5) : side > 0 ? 0 : 1;
		const surf = [w.y0 === 0 && L > 2.2 ? L / Math.floor(L / 1.6) : 0, L, w.y0 === 0 && L > 0.4 ? 2.38 : 0, w.index + face * 0.13];
		const back = w.alongX ? side < 0 : side > 0;
		const put = (p: P2) => paint.paint(at(p[0], p[1], h * side), n, back ? L - p[0] : p[0], w.y0 + p[1], surf);
		for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
			if (!stands(i, j)) continue;
			const torn = [lost(i, j - 1), lost(i + 1, j), lost(i, j + 1), lost(i - 1, j)];
			const sides = [edge(i, j, i + 1, j, torn[0]!), edge(i + 1, j, i + 1, j + 1, torn[1]!), edge(i + 1, j + 1, i, j + 1, torn[2]!), edge(i, j + 1, i, j, torn[3]!)];
			const ring = sides.flat();
			const mid: P2 = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
			if (ring.length === 4) {
				const k = ring.map(put);
				paint.tri(k[0]!, k[1]!, k[2]!, n); paint.tri(k[0]!, k[2]!, k[3]!, n);
			} else {
				const c = put(mid), k = ring.map(put);
				for (let q = 0; q < k.length; q++) paint.tri(c, k[q]!, k[(q + 1) % k.length]!, n);
			}
			// The back of the board shows from the other side of a hole.
			if (torn.some(Boolean) || lost(i - 1, j - 1) || lost(i + 1, j + 1) || lost(i - 1, j + 1) || lost(i + 1, j - 1)) {
				const m = dir(0, 0, -side), z = (h - BOARD) * side, c = core.tint(at(mid[0], mid[1], z), m, PAPER), k = ring.map((p) => core.tint(at(p[0], p[1], z), m, PAPER, 0.92 + 0.16 * cellNoise(p[0] * 9, p[1] * 9, 1)));
				for (let q = 0; q < k.length; q++) core.tri(c, k[q]!, k[(q + 1) % k.length]!, m);
			}
			// The torn edge: paint pulled off a little further than the gypsum, then the thickness of the board.
			let at0 = 0;
			for (let s = 0; s < 4; s++) {
				const list = sides[s]!;
				if (torn[s]) for (let q = 0; q < list.length; q++) {
					const a = ring[at0 + q]!, b = ring[(at0 + q + 1) % ring.length]!, len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
					const ox = (b[1] - a[1]) / len, oy = -(b[0] - a[0]) / len;
					const lip = (p: P2): P2 => { const g = 0.006 + 0.03 * cellNoise(p[0] * 31, p[1] * 37, salt); return [p[0] + ox * g, p[1] + oy * g]; };
					const a1 = lip(a), b1 = lip(b), z0 = h * side, z1 = (h - 0.004) * side, z2 = (h - BOARD) * side, tone = 0.9 + 0.2 * cellNoise(a[0] * 17, a[1] * 13, salt);
					core.quad(at(a[0], a[1], z0), at(b[0], b[1], z0), at(b1[0], b1[1], z1), at(a1[0], a1[1], z1), dir(ox * 0.3, oy * 0.3, side * 0.95), GYPSUM, tone);
					core.quad(at(a1[0], a1[1], z1), at(b1[0], b1[1], z1), at(b[0], b[1], z2), at(a[0], a[1], z2), dir(ox, oy, 0), CORE, tone);
				}
				at0 += list.length;
			}
		}
		// Cracks run away from the corners of a hole.
		for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
			const holes = [[i - 1, j - 1], [i, j - 1], [i - 1, j], [i, j]] as const, gone = holes.filter(([p, q]) => lost(p, q));
			if (!gone.length || gone.length > 2 || cellNoise(i * 3, j * 5, salt) > 0.62) continue;
			const [u, v] = corner(i, j);
			let dx = 0, dy = 0;
			for (const [p, q] of gone) { dx -= p + 0.5 - i; dy -= q + 0.5 - j; }
			let a = Math.atan2(dy, dx) + (cellNoise(i, j, salt + 5) - 0.5) * 1.2, x = u, y = v;
			const steps = 3 + Math.floor(cellNoise(j, i, salt + 7) * 6);
			for (let q = 0; q < steps; q++) {
				a += (cellNoise(i + q, j, salt + 11) - 0.5) * 1.5;
				const x1 = x + Math.cos(a) * 0.055, y1 = y + Math.sin(a) * 0.055;
				if (!stands(Math.floor(x1 / su), Math.floor(y1 / sv))) { if (q > 0) break; x = x1; y = y1; continue; }
				const wide = 0.0022 * (1 - q / (steps + 1)), px = -Math.sin(a) * wide, py = Math.cos(a) * wide, z = (h + 0.0008) * side;
				core.quad(at(x - px, y - py, z), at(x1 - px, y1 - py, z), at(x1 + px, y1 + py, z), at(x + px, y + py, z), n, DARK);
				x = x1; y = y1;
			}
		}
	}

	const box = (u0: number, u1: number, v0: number, v1: number, n0: number, n1: number, hex: number) => {
		core.quad(at(u0, v0, n1), at(u1, v0, n1), at(u1, v1, n1), at(u0, v1, n1), dir(0, 0, 1), hex);
		core.quad(at(u0, v0, n0), at(u1, v0, n0), at(u1, v1, n0), at(u0, v1, n0), dir(0, 0, -1), hex);
		core.quad(at(u0, v0, n0), at(u0, v0, n1), at(u0, v1, n1), at(u0, v1, n0), dir(-1, 0, 0), hex, 0.9);
		core.quad(at(u1, v0, n0), at(u1, v0, n1), at(u1, v1, n1), at(u1, v1, n0), dir(1, 0, 0), hex, 0.9);
		core.quad(at(u0, v1, n0), at(u1, v1, n0), at(u1, v1, n1), at(u0, v1, n1), dir(0, 1, 0), hex);
		core.quad(at(u0, v0, n0), at(u1, v0, n0), at(u1, v0, n1), at(u0, v0, n1), dir(0, -1, 0), hex, 0.8);
	};
	const inner = T / 2 - INSET;
	// Concrete behind the finish, and the beam between two ceilings, as runs of columns with the same rows.
	const span = (i: number): P2 | null => { let a = -1, b = -1; for (let j = 0; j < nv; j++) if (backed[j * nu + i]) { if (a < 0) a = j; b = j; } return a < 0 ? null : [a, b + 1]; };
	for (let i = 0; i < nu; ) {
		const s = span(i);
		let e = i + 1;
		while (e < nu) { const t = span(e); if ((s === null) !== (t === null) || (s && t && (s[0] !== t[0] || s[1] !== t[1]))) break; e++; }
		if (s) box(i * su, e * su, s[0] * sv, s[1] * sv, -inner, inner, CONCRETE);
		i = e;
	}
	// Studs stand where the boards beside them stand. At a hole they are torn off a little way in.
	for (let q = 0; q * STUD_PITCH < L; q++) {
		const u = Math.min(L - 0.03, Math.max(0.03, q * STUD_PITCH)), i = Math.min(nu - 1, Math.floor(u / su));
		for (let j = 0; j < nv; ) {
			if (!stands(i, j) || backed[j * nu + i]) { j++; continue; }
			let e = j;
			while (e < nv && stands(i, e) && !backed[e * nu + i]) e++;
			const v0 = j === 0 ? 0 : j * sv - 0.09 * cellNoise(i, j, seed), v1 = e >= nv ? H : e * sv + 0.12 * cellNoise(i, e, seed + 2);
			box(u - 0.022, u + 0.022, v0, v1, -(T / 2 - BOARD) + 0.001, T / 2 - BOARD - 0.001, STEEL);
			j = e;
		}
	}
	// What a lost wall leaves on the floor and at the ceiling: the plate that held it. The ends of standing skirting get a cap.
	for (let i = 0; i < nu; i++) {
		if (w.y0 === 0 && lost(i, 0) && !backed[i]) box(i * su, (i + 1) * su, 0, 0.006, -T / 2 - 0.006, T / 2 + 0.006, PLATE);
		// In front of concrete the floor ends where the finish stood.
		if (w.y0 === 0 && lost(i, 0) && backed[i] === 1) for (const s of [-1, 1]) box(i * su, (i + 1) * su, 0, 0.005, s > 0 ? inner - 0.01 : -T / 2 - 0.012, s > 0 ? T / 2 + 0.012 : -inner + 0.01, CONCRETE);
		if (lost(i, nv - 1) && !backed[(nv - 1) * nu + i]) box(i * su, (i + 1) * su, H - 0.012, H, -T / 2, T / 2, STEEL);
		if (w.y0 === 0 && stands(i, 0)) for (const [s, u] of [[-1, i * su], [1, (i + 1) * su]] as const) {
			if (lost(i + s, 0)) core.quad(at(u, 0, -T / 2 - 0.008), at(u, 0, T / 2 + 0.008), at(u, 0.098, T / 2 + 0.008), at(u, 0.098, -T / 2 - 0.008), dir(s, 0, 0), CORE);
		}
	}
	// Ends, top and underside of the painted box, where they still stand.
	const cap = (u0: number, u1: number, v0: number, v1: number, n: number[], flat: boolean) => {
		const s = [0, flat ? L : T, 0, w.index + 0.3], c = flat ? [at(u0, v0, -T / 2), at(u1, v0, -T / 2), at(u1, v0, T / 2), at(u0, v0, T / 2)] : [at(u0, v0, -T / 2), at(u0, v0, T / 2), at(u0, v1, T / 2), at(u0, v1, -T / 2)];
		const k = c.map((p, q) => paint.paint(p, n, flat ? (q === 1 || q === 2 ? u1 : u0) : q === 1 || q === 2 ? T : 0, flat ? (q > 1 ? T : 0) : w.y0 + (q > 1 ? v1 : v0), s));
		paint.tri(k[0]!, k[1]!, k[2]!, n); paint.tri(k[0]!, k[2]!, k[3]!, n);
	};
	for (let j = 0; j < nv; j++) { if (stands(0, j)) cap(0, 0, j * sv, (j + 1) * sv, dir(-1, 0, 0), false); if (stands(nu - 1, j)) cap(L, L, j * sv, (j + 1) * sv, dir(1, 0, 0), false); }
	for (let i = 0; i < nu; i++) { if (w.y0 > 0 && stands(i, 0)) cap(i * su, (i + 1) * su, 0, 0, dir(0, -1, 0), true); if (stands(i, nv - 1)) cap(i * su, (i + 1) * su, H, H, dir(0, 1, 0), true); }
	return { paint: paint.geometry(true), core: core.geometry(false) };
}

/** The inside of a wall. Concrete shows its casting: board joints, clouds, pores and the dabs of glue that held the finish. */
function rawMaterial(): THREE.MeshStandardMaterial {
	const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 });
	m.onBeforeCompile = (s) => {
		s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute float aRaw;\nvarying float vRaw;\nvarying vec3 vRawP;\nvarying vec3 vRawN;")
			.replace("#include <begin_vertex>", "#include <begin_vertex>\nvRaw = aRaw;\nvRawP = (modelMatrix * vec4(position, 1.0)).xyz;\nvRawN = normal;");
		s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>
varying float vRaw;
varying vec3 vRawP;
varying vec3 vRawN;
float rwH(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float rwN(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(rwH(i), rwH(i + vec2(1.0, 0.0)), f.x), mix(rwH(i + vec2(0.0, 1.0)), rwH(i + vec2(1.0, 1.0)), f.x), f.y); }`)
			.replace("#include <color_fragment>", `#include <color_fragment>
{
	vec2 q = abs(vRawN.y) > 0.5 ? vRawP.xz : vec2(abs(vRawN.x) > 0.5 ? vRawP.z : vRawP.x, vRawP.y);
	float fw = max(length(fwidth(q)), 1e-5), near = clamp(0.012 / fw, 0.0, 1.0);
	float tone = 0.9 + 0.2 * rwN(q * 26.0) * near + 0.1 * (rwN(q * 5.0) - 0.5);
	if (vRaw > 0.5 && abs(vRawN.y) < 0.5) {
		float plank = floor(q.y / 0.19), seam = smoothstep(fw + 0.004, 0.0, abs(fract(q.y / 0.19 + 0.5) - 0.5) * 0.19);
		float cloud = rwN(q * 1.3) * 0.6 + rwN(q * 3.7 + 9.0) * 0.4, grain = rwN(vec2(q.x * 3.0 + plank * 17.0, q.y * 90.0));
		tone = 0.74 + 0.42 * cloud + 0.08 * (rwH(vec2(plank, 3.0)) - 0.5) + 0.09 * (grain - 0.5) * near - 0.22 * seam;
		vec2 pore = q * 34.0; tone -= 0.4 * near * step(0.965, rwH(floor(pore))) * smoothstep(0.42, 0.2, length(fract(pore) - 0.5));
		// Glue: a dab each half metre, pressed flat, with the marks of the trowel.
		vec2 g = q / vec2(0.42, 0.5), c = floor(g), o = vec2(rwH(c), rwH(c + 7.0)) * 0.3 - 0.15;
		float r = length((fract(g) - 0.5 - o) * vec2(0.42, 0.5)) + (rwN(q * 19.0) - 0.5) * 0.045, dab = smoothstep(0.066, 0.058, r) * step(0.3, rwH(c + 3.0));
		diffuseColor.rgb = mix(diffuseColor.rgb * tone, vec3(0.62, 0.6, 0.54) * (0.86 + 0.2 * rwN(vec2(q.x * 70.0, q.y * 9.0))), dab * 0.6);
	} else diffuseColor.rgb *= tone;
}`);
	};
	m.customProgramCacheKey = () => "wall-raw";
	return m;
}

/** Slab, ends and a duct of the space between two rooms. */
function gapGeometry(q: ServiceGap): THREE.BufferGeometry {
	const b = new Build(), y = q.ceilingY, box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, hex: number) => {
		for (const s of [1, -1]) {
			const x = s > 0 ? x1 : x0, h = s > 0 ? y1 : y0, z = s > 0 ? z1 : z0;
			b.quad([x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0], [s, 0, 0], hex);
			b.quad([x0, h, z0], [x1, h, z0], [x1, h, z1], [x0, h, z1], [0, s, 0], hex);
			b.quad([x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], [0, 0, s], hex);
		}
	};
	box(q.minX, q.maxX, -0.05, 0, q.minZ, q.maxZ, CONCRETE);
	box(q.minX, q.maxX, y, y + 0.05, q.minZ, q.maxZ, CONCRETE);
	for (const c of q.caps) box(c.minX, c.maxX, c.minY, y, c.minZ, c.maxZ, CONCRETE);
	const long = q.maxX - q.minX > q.maxZ - q.minZ, wide = long ? q.maxZ - q.minZ : q.maxX - q.minX, at = (long ? q.minZ : q.minX) + wide * 0.5, d = Math.min(0.24, wide * 0.32);
	if (long) box(q.minX, q.maxX, y - 0.42, y - 0.1, at - d, at + d, STEEL); else box(at - d, at + d, y - 0.42, y - 0.1, q.minZ, q.maxZ, STEEL);
	return b.geometry(false);
}

const POWDER = 160;
/** Soft, broken-up white: plaster dust as it lies on a floor. */
function powderTexture(): THREE.DataTexture {
	const n = 128, d = new Uint8Array(n * n * 4), blob = (x: number, y: number, f: number, s: number) => {
		const i = Math.floor(x * f), j = Math.floor(y * f), a = x * f - i, b = y * f - j, u = a * a * (3 - 2 * a), v = b * b * (3 - 2 * b);
		return (cellNoise(i, j, s) * (1 - u) + cellNoise(i + 1, j, s) * u) * (1 - v) + (cellNoise(i, j + 1, s) * (1 - u) + cellNoise(i + 1, j + 1, s) * u) * v;
	};
	for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
		const u = x / n, v = y / n, r = Math.hypot(u - 0.5, v - 0.5) * 2, cloud = blob(u, v, 5, 1) * 0.5 + blob(u, v, 13, 2) * 0.3 + blob(u, v, 37, 3) * 0.2;
		const grain = cellNoise(x, y, 5) > 0.93 ? 0.35 : 0, fall = Math.max(0, 1 - r - (cloud - 0.5) * 0.9), k = Math.min(1, fall * 1.5) * (0.35 + cloud * 0.75) + grain * Math.min(1, fall * 3);
		d.set([255, 255, 255, Math.round(255 * Math.min(0.85, k) * (r < 1 ? 1 : 0))], (y * n + x) * 4);
	}
	const t = new THREE.DataTexture(d, n, n);
	t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = 8; t.needsUpdate = true;
	return t;
}

export class WallView {
	readonly group = new THREE.Group();
	private readonly material = rawMaterial();
	private readonly powderTex = powderTexture();
	private readonly powderMat = new THREE.MeshStandardMaterial({ color: 0xd8d4ca, map: this.powderTex, transparent: true, opacity: 0.62, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
	private readonly powders = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.powderMat, POWDER);
	private powderAt = 1;
	private readonly lastPowder: THREE.Vector3[] = [];
	private readonly cores = new Map<number, THREE.Mesh>();
	private bits: THREE.InstancedMesh | null = null;
	private readonly runs = new Map<number, THREE.Matrix4[]>();

	constructor(private readonly parts: WallParts, private readonly onCore: (m: THREE.Mesh) => void, gaps: readonly ServiceGap[] = []) {
		this.group.name = "BrokenWalls";
		// Ready on the GPU before the first blow: one small triangle below the floor.
		const g = new THREE.BufferGeometry();
		g.setAttribute("position", new THREE.Float32BufferAttribute([0, -50, 0, 0.01, -50, 0, 0, -50, 0.01], 3));
		g.setAttribute("normal", new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
		g.setAttribute("color", new THREE.Float32BufferAttribute(new Array(9).fill(1), 3));
		g.setAttribute("aRaw", new THREE.Float32BufferAttribute([0, 0, 0], 1));
		g.setIndex([0, 1, 2]);
		const warm = new THREE.Mesh(g, this.material);
		warm.receiveShadow = true;
		warm.userData.walkThrough = warm.userData.everyRoom = true;
		this.group.add(warm);
		for (const q of gaps) {
			const m = new THREE.Mesh(gapGeometry(q), this.material);
			m.name = "ServiceGap";
			m.receiveShadow = true;
			m.userData.walkThrough = true;
			this.group.add(m);
		}
		this.powders.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, -50, 0));
		this.powders.count = 1;
		this.powders.frustumCulled = false;
		this.powders.receiveShadow = true;
		this.powders.userData.walkThrough = this.powders.userData.everyRoom = true;
		this.powders.raycast = () => {};
		this.group.add(this.powders);
		const b = parts.baseboards;
		if (b) {
			this.bits = new THREE.InstancedMesh(b.geometry, b.material, 512);
			this.bits.frustumCulled = false;
			this.bits.userData.walkThrough = this.bits.userData.everyRoom = true;
			this.bits.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, -50, 0));
			this.bits.count = 1;
			this.group.add(this.bits);
		}
		parts.group.add(this.group);
		// The first run of new code is slow. It runs here on a wall that does not exist, not at the first blow.
		const nu = 16, nv = 12, open = new Uint8Array(nu * nv).map((_, i) => (i % 7 === 3 ? 1 : 0));
		for (let i = 0; i < 6; i++) { const r = wallRemains({ key: "", index: i, alongX: i % 2 === 0, u0: 0, y0: 0, mid: 0, length: 4, height: 3, thick: 0.22, nu, nv, su: 0.25, sv: 0.25, open, backed: new Uint8Array(nu * nv), worn: new Float32Array(0) }); r.paint.dispose(); r.core.dispose(); }
	}

	/** Plaster dust on the floor. The oldest patch gives way. */
	powder(at: THREE.Vector3, size: number, rnd: () => number): void {
		// Dust on dust does not add up to a white floor.
		if (this.lastPowder.some((p) => Math.hypot(p.x - at.x, p.z - at.z) < size * 0.42)) return;
		this.lastPowder.push(at.clone());
		if (this.lastPowder.length > POWDER) this.lastPowder.shift();
		const s = size * (0.8 + rnd() * 0.5), k = this.powderAt;
		this.powders.setMatrixAt(k, new THREE.Matrix4().compose(new THREE.Vector3(at.x, 0.004 + (k % 8) * 0.0004, at.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * 6.28), new THREE.Vector3(s, 1, s * (0.7 + rnd() * 0.4))));
		this.powders.count = Math.max(this.powders.count, k + 1);
		this.powders.instanceMatrix.needsUpdate = true;
		this.powderAt = k + 1 >= POWDER ? 1 : k + 1;
	}

	/** Draws a wall again after a change. */
	update(w: Wall): void {
		const mesh = this.parts.meshes[w.index];
		if (!mesh) return;
		const { paint, core } = wallRemains(w);
		// The first time this is the box of the whole wall, which nobody needs any more.
		mesh.geometry.dispose();
		mesh.geometry = paint;
		mesh.visible = paint.index!.count > 0;
		let c = this.cores.get(w.index);
		if (c) { c.geometry.dispose(); c.geometry = core; } else {
			c = new THREE.Mesh(core, this.material);
			c.name = "WallCore";
			c.receiveShadow = c.castShadow = true;
			c.userData.walkThrough = c.userData.everyRoom = true;
			c.position.copy(mesh.position);
			this.group.add(c);
			c.updateMatrixWorld(true);
			this.cores.set(w.index, c);
		}
		this.onCore(c);
		this.skirting(w);
	}

	private skirting(w: Wall): void {
		const { baseboards: b, baseIndex } = this.parts, k = baseIndex[w.index] ?? -1;
		if (!b || !this.bits || k < 0) return;
		const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(), list: THREE.Matrix4[] = [];
		if (!this.runs.has(w.index)) { b.setMatrixAt(k, m.makeScale(0, 0, 0)); b.instanceMatrix.needsUpdate = true; }
		const h = w.alongX ? 0.104 : 0.1;
		q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), w.alongX ? 0 : Math.PI / 2);
		for (let i = 0; i < w.nu; i++) {
			if (w.open[i]) continue;
			let e = i;
			while (e < w.nu && !w.open[e]) e++;
			const u = w.u0 + ((i + e) / 2) * w.su;
			list.push(new THREE.Matrix4().compose(p.set(w.alongX ? u : w.mid, h / 2, w.alongX ? w.mid : u), q, s.set((e - i) * w.su, h, w.thick + 0.018)));
			i = e;
		}
		this.runs.set(w.index, list);
		const all = [...this.runs.values()].flat().slice(0, 511);
		all.forEach((x, i) => this.bits!.setMatrixAt(i + 1, x));
		this.bits.count = all.length + 1;
		this.bits.instanceMatrix.needsUpdate = true;
	}

	/** Everything that has damage, after a rebuild of the floor. */
	restore(d: WallDamage): void { for (const w of d.walls) if (d.damaged(w)) this.update(w); }

	dispose(): void {
		this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== (this.bits as unknown as THREE.Mesh)) m.geometry.dispose(); });
		this.bits?.dispose();
		this.powders.dispose();
		this.powderTex.dispose();
		this.powderMat.dispose();
		this.material.dispose();
		this.group.removeFromParent();
	}
}
