/**
 * Upholstery, cloth, sheet metal and card for the large furniture. All of it shares one material: every vertex carries
 * its finish (roughness, metalness, kind, wear), so a room of furniture is one draw call.
 */
import * as THREE from "three";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { SurfaceTextures } from "../materials/surfaceShader.ts";

export const enum Kind { Wool = 0, Leather = 1, Enamel = 2, Card = 3, Brushed = 4, Plain = 5, Flutes = 6 }
/** Roughness, metalness, kind, wear. A geometry with its own `wear` attribute adds to the last one. */
export type Finish = readonly [rough: number, metal: number, kind: Kind, wear?: number];
export type P3 = [number, number, number];

export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const smooth = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const bell = (x: number, s: number) => Math.exp(-((x / s) ** 2));
/** Rounded ridges and sharp valleys, as cloth and leather fold. -1..1 */
export const fold = (x: number) => Math.abs(Math.sin(x / 2)) ** 0.75 * 2 - 1;

export class CraftBatch {
	private pos: number[] = []; private nor: number[] = []; private col: number[] = []; private fin: number[] = []; private idx: number[] = [];
	add(g: THREE.BufferGeometry, m: THREE.Matrix4 | null, color: number, f: Finish): this {
		const base = this.pos.length / 3, p = g.attributes.position!, n = g.attributes.normal!, ao = g.attributes.ao, wear = g.attributes.wear;
		const v = new THREE.Vector3(), c = new THREE.Color(color), n3 = new THREE.Matrix3();
		if (m) n3.getNormalMatrix(m);
		for (let i = 0; i < p.count; i++) {
			v.fromBufferAttribute(p, i); if (m) v.applyMatrix4(m); this.pos.push(v.x, v.y, v.z);
			v.fromBufferAttribute(n, i); if (m) v.applyMatrix3(n3).normalize(); this.nor.push(v.x, v.y, v.z);
			const a = ao ? ao.getX(i) : 1;
			this.col.push(c.r * a, c.g * a, c.b * a);
			this.fin.push(f[0], f[1], f[2], (f[3] ?? 0) + (wear ? wear.getX(i) : 0));
		}
		const ix = g.index;
		if (ix) for (let i = 0; i < ix.count; i++) this.idx.push(base + ix.getX(i));
		else for (let i = 0; i < p.count; i++) this.idx.push(base + i);
		return this;
	}
	get empty(): boolean { return this.idx.length === 0; }
	geometry(): THREE.BufferGeometry {
		const g = new THREE.BufferGeometry();
		g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
		g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
		g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
		g.setAttribute("aFin", new THREE.Float32BufferAttribute(this.fin, 4));
		g.setIndex(this.idx);
		return g;
	}
}

type Deform = (p: THREE.Vector3) => void;
interface SoftOptions {
	/** Segments of the flat part per axis. */
	n?: P3;
	/** Segments of each rounded edge, over 45 degrees. */
	k?: number;
	deform?: Deform;
	ao?: (p: THREE.Vector3, n: THREE.Vector3) => number;
	wear?: (p: THREE.Vector3) => number;
}
/** Rounded box with a grid that is dense at the edges, bent by `deform`, with one smooth skin. Edges carry wear. */
export function softBox(w: number, h: number, d: number, r: number, o: SoftOptions = {}): THREE.BufferGeometry {
	const n = o.n ?? [1, 1, 1], k = o.k ?? 3, half = [w / 2, h / 2, d / 2];
	const rows = half.map((L, a) => {
		const inner = L - r, list: number[] = [];
		for (let i = 0; i < k; i++) list.push(-inner - r * Math.tan(((k - i) / k) * Math.PI / 4));
		for (let i = 0; i <= n[a]!; i++) list.push(-inner + (2 * inner * i) / n[a]!);
		for (let i = 1; i <= k; i++) list.push(inner + r * Math.tan((i / k) * Math.PI / 4));
		return list;
	});
	const segs = rows.map((l) => l.length - 1);
	let g: THREE.BufferGeometry = new THREE.BoxGeometry(1, 1, 1, segs[0], segs[1], segs[2]);
	g.deleteAttribute("uv"); g.deleteAttribute("normal"); g.clearGroups();
	g = mergeVertices(g, 1e-5);
	const p = g.attributes.position!, wear = new Float32Array(p.count), v = new THREE.Vector3(), q = new THREE.Vector3();
	for (let i = 0; i < p.count; i++) {
		v.set(rows[0]![Math.round((p.getX(i) + 0.5) * segs[0]!)]!, rows[1]![Math.round((p.getY(i) + 0.5) * segs[1]!)]!, rows[2]![Math.round((p.getZ(i) + 0.5) * segs[2]!)]!);
		q.set(THREE.MathUtils.clamp(v.x, r - half[0]!, half[0]! - r), THREE.MathUtils.clamp(v.y, r - half[1]!, half[1]! - r), THREE.MathUtils.clamp(v.z, r - half[2]!, half[2]! - r));
		v.sub(q).normalize();
		wear[i] = Math.min(1, (1 - Math.max(Math.abs(v.x), Math.abs(v.y), Math.abs(v.z))) / 0.29);
		v.multiplyScalar(r).add(q);
		if (o.wear) wear[i] = wear[i]! + o.wear(v);
		o.deform?.(v);
		p.setXYZ(i, v.x, v.y, v.z);
	}
	g.setAttribute("wear", new THREE.BufferAttribute(wear, 1));
	g.computeVertexNormals();
	if (o.ao) shade(g, o.ao);
	return g;
}

export function shade(g: THREE.BufferGeometry, ao: (p: THREE.Vector3, n: THREE.Vector3) => number): THREE.BufferGeometry {
	const p = g.attributes.position!, m = g.attributes.normal!, out = new Float32Array(p.count), v = new THREE.Vector3(), q = new THREE.Vector3();
	for (let i = 0; i < p.count; i++) out[i] = ao(v.fromBufferAttribute(p, i), q.fromBufferAttribute(m, i));
	g.setAttribute("ao", new THREE.BufferAttribute(out, 1));
	return g;
}

/** Welt cord round the edge of a softBox. `axis` is the normal of the face, `side` its sign. The cord follows the same deform. */
export function piping(w: number, h: number, d: number, r: number, axis: 0 | 1 | 2, side: number, radius: number, deform?: Deform): THREE.BufferGeometry {
	const half = [w / 2, h / 2, d / 2], a = (axis + 1) % 3, b = (axis + 2) % 3, e = r * 0.7071, pts: THREE.Vector3[] = [];
	const ia = half[a]! - r, ib = half[b]! - r;
	const put = (x: number, y: number) => {
		const v = new THREE.Vector3(); v.setComponent(axis, side * (half[axis]! - r + e)); v.setComponent(a, x); v.setComponent(b, y);
		deform?.(v); pts.push(v);
	};
	for (let c = 0; c < 4; c++) {
		const sa = c === 0 || c === 3 ? 1 : -1, sb = c < 2 ? 1 : -1, t0 = (c * Math.PI) / 2;
		for (let i = 0; i <= 4; i++) { const t = t0 + (i / 4) * (Math.PI / 2); put(sa * ia + Math.cos(t) * e, sb * ib + Math.sin(t) * e); }
		const na = c === 0 || c === 1 ? -1 : 1, nb = c === 0 || c === 3 ? 1 : -1; // corner that comes next
		for (let i = 1; i < 8; i++) { const f = i / 8, t = t0 + Math.PI / 2; put(THREE.MathUtils.lerp(sa * ia, na * ia, f) + Math.cos(t) * e, THREE.MathUtils.lerp(sb * ib, nb * ib, f) + Math.sin(t) * e); }
	}
	return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true, "catmullrom", 0.3), 84, radius, 5, true);
}

/** A sheet with thickness: the outer skin, the lining and the rim, from a surface function over u, v in 0..1. */
export function sheet(at: (u: number, v: number, out: THREE.Vector3) => void, nu: number, nv: number, thick: number, outward: (p: THREE.Vector3) => THREE.Vector3, ao?: (u: number, v: number) => number) {
	const g = new THREE.PlaneGeometry(1, 1, nu, nv), p = g.attributes.position!, v = new THREE.Vector3(), q = new THREE.Vector3();
	const aos = new Float32Array(p.count);
	for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) { at(i / nu, j / nv, v); const k = j * (nu + 1) + i; p.setXYZ(k, v.x, v.y, v.z); aos[k] = ao ? ao(i / nu, j / nv) : 1; }
	g.deleteAttribute("uv");
	const flip = (t: THREE.BufferGeometry) => { const ix = t.index!; for (let i = 0; i < ix.count; i += 3) { const k = ix.getX(i); ix.setX(i, ix.getX(i + 1)); ix.setX(i + 1, k); } };
	g.computeVertexNormals();
	let vote = 0;
	for (let i = 0; i < p.count; i += 3) vote += Math.sign(q.fromBufferAttribute(g.attributes.normal!, i).dot(outward(v.fromBufferAttribute(p, i))));
	if (vote < 0) { flip(g); g.computeVertexNormals(); }
	g.setAttribute("ao", new THREE.BufferAttribute(aos, 1));
	const inner = g.clone(), ip = inner.attributes.position!, nn = g.attributes.normal!;
	for (let i = 0; i < p.count; i++) ip.setXYZ(i, p.getX(i) - nn.getX(i) * thick, p.getY(i) - nn.getY(i) * thick, p.getZ(i) - nn.getZ(i) * thick);
	flip(inner); inner.computeVertexNormals();
	const ring: number[] = [];
	for (let i = 0; i < nu; i++) ring.push(i);
	for (let j = 0; j < nv; j++) ring.push(j * (nu + 1) + nu);
	for (let i = nu; i > 0; i--) ring.push(nv * (nu + 1) + i);
	for (let j = nv; j > 0; j--) ring.push(j * (nu + 1));
	const rp: number[] = [], ri: number[] = [];
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i]!, b = ring[(i + 1) % ring.length]!, o = rp.length / 3;
		for (const [s, k] of [[p, a], [p, b], [ip, b], [ip, a]] as const) rp.push(s.getX(k), s.getY(k), s.getZ(k));
		if (vote < 0) ri.push(o, o + 1, o + 2, o, o + 2, o + 3); else ri.push(o, o + 2, o + 1, o, o + 3, o + 2);
	}
	const rim = new THREE.BufferGeometry();
	rim.setAttribute("position", new THREE.Float32BufferAttribute(rp, 3)); rim.setIndex(ri); rim.computeVertexNormals();
	return { outer: g, inner, rim };
}

const FRAG = /* glsl */ `
{
	vec3 N = normalize(vCfN), aN = abs(N);
	vec2 p = aN.y > 0.6 ? vCfP.xz : aN.x > aN.z ? vCfP.zy : vCfP.xy;
	float k = floor(vCf.z + 0.5), wear = vCf.w;
	bool steel = k == 4.0;
	vec3 mac = texture2D(uCfMacro, p * 0.9 + 0.13).rgb;
	vec3 fine = texture2D(uCfMacro, steel ? p * vec2(1.3, 120.0) : p * 6.3).rgb;
	vec3 t = texture2D(uCfPaint, p * (k == 1.0 ? 5.0 : k == 0.0 ? 9.0 : 1.4)).rgb;
	vec3 lint = texture2D(uCfMacro, p * 31.0).rgb;
	vec2 tn = t.xy * 2.0 - 1.0, bump = vec2(0.0);
	float px = max(length(dFdx(p)), length(dFdy(p)));
	float nv = clamp(dot(N, normalize(cameraPosition - vCfP)), 0.0, 1.0);
	if (k == 0.0) {
		// Wool: twill lines while they are wider than a pixel, a mottled nap, and fibre ends that catch light at the rim.
		float twill = sin((p.x + p.y) * 1570.0) * (1.0 - smoothstep(0.0006, 0.0018, px));
		diffuseColor.rgb *= (0.94 + 0.12 * fine.r) * (0.88 + 0.24 * lint.r) * (1.0 + 0.12 * twill) * (1.0 + 0.55 * pow(1.0 - nv, 3.0));
		bump = tn * 0.8; cfR += (fine.r - 0.5) * 0.06;
	} else if (k == 1.0) {
		// Hide: grain, a dry polish where people sit, and dye that has gone from the edges.
		float bare = smoothstep(0.35, 1.1, wear * (0.45 + 1.1 * fine.r) + (mac.r - 0.5) * 0.3);
		float crack = smoothstep(0.62, 0.8, fine.g) * 0.35;
		diffuseColor.rgb = mix(diffuseColor.rgb * (0.86 + 0.28 * mac.r) * (1.0 - crack), diffuseColor.rgb * vec3(2.1, 1.9, 1.7) + 0.012, bare * 0.55);
		cfR += (mac.r - 0.5) * 0.22 + (fine.r - 0.5) * 0.14 + bare * 0.12;
		bump = tn * 0.55 + (mac.rb - 0.5) * 0.05;
	} else if (k == 2.0) {
		// Enamel on thin sheet: long waves in the metal, a film of hands, and chips to the primer at hard edges and handles.
		float film = smoothstep(0.2, 0.85, mac.r + (fine.r - 0.5) * 0.12);
		cfR += film * 0.1 + fine.g * 0.04 + min(wear, 1.0) * 0.05;
		bump = tn * 0.035 + (texture2D(uCfMacro, p * 0.37).rb - 0.5) * 0.045;
		float chip = smoothstep(0.78, 0.86, wear * (0.52 + 0.75 * fine.r) + (mac.b - 0.4) * 0.25);
		diffuseColor.rgb *= 0.97 + 0.06 * mac.r;
		// Bare steel inside a dark line of primer
		diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.5, 0.48, 0.44), chip) * (1.0 - 1.6 * chip * (1.0 - chip));
		cfR = mix(cfR, 0.45, chip); cfM = mix(cfM, 0.6, chip);
	} else if (k == 3.0) {
		// Kraft liner: faint print-through of the flutes, fibres, and a pale fuzz on every handled edge.
		float flute = sin(p.x * 780.0) * (1.0 - smoothstep(0.0015, 0.004, px));
		diffuseColor.rgb *= (0.9 + 0.2 * mac.r) * (0.94 + 0.12 * fine.r) * (1.0 + 0.035 * flute);
		diffuseColor.rgb *= 1.0 + 0.3 * smoothstep(0.4, 1.0, wear * (0.5 + fine.r));
		bump = tn * 0.25 + vec2(0.03 * flute, 0.0);
	} else if (steel) {
		diffuseColor.rgb *= 0.93 + 0.14 * fine.r;
		cfR += (fine.r - 0.5) * 0.05 + (mac.r - 0.5) * 0.06;
		bump = vec2(0.0, (fine.r - 0.5) * 0.016) + (mac.rb - 0.5) * 0.008;
	} else if (k == 6.0) {
		// Cut edge of the board: flutes in shadow between two liners.
		float s = sin((vCfP.x + vCfP.z) * 780.0);
		diffuseColor.rgb *= mix(0.62, 0.42 + 0.5 * smoothstep(-0.4, 0.7, s), 1.0 - smoothstep(0.002, 0.005, px));
	} else {
		diffuseColor.rgb *= 0.94 + 0.12 * mac.r;
		cfR += (fine.r - 0.5) * 0.12;
		bump = (mac.rb - 0.5) * 0.02;
	}
	cfR = clamp(cfR, 0.12, 1.0);
	cfN = N + (aN.y > 0.6 ? vec3(bump.x, 0.0, bump.y) : aN.x > aN.z ? vec3(0.0, bump.y, bump.x) : vec3(bump, 0.0));
}
`;

export function craftMaterial(maps: SurfaceTextures): THREE.MeshStandardMaterial {
	const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5 });
	const { macro, paint } = maps;
	if (!macro || !paint) return m;
	m.onBeforeCompile = (s) => {
		s.uniforms.uCfMacro = { value: macro };
		s.uniforms.uCfPaint = { value: paint };
		s.vertexShader = s.vertexShader
			.replace("#include <common>", "#include <common>\nattribute vec4 aFin; varying vec4 vCf; varying vec3 vCfP; varying vec3 vCfN;")
			.replace("#include <project_vertex>", "#include <project_vertex>\nvCf = aFin; vCfP = (modelMatrix * vec4(transformed, 1.0)).xyz; vCfN = mat3(modelMatrix) * objectNormal;");
		s.fragmentShader = s.fragmentShader
			.replace("#include <common>", "#include <common>\nvarying vec4 vCf; varying vec3 vCfP; varying vec3 vCfN; uniform sampler2D uCfMacro; uniform sampler2D uCfPaint;")
			// After the vertex colour, so that wear can change the colour of the part.
			.replace("#include <color_fragment>", `#include <color_fragment>\nfloat cfR = vCf.x, cfM = vCf.y; vec3 cfN = vCfN;\n${FRAG}`)
			.replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = cfR;")
			.replace("#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\nmetalnessFactor = cfM;")
			.replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>\nnormal = normalize((viewMatrix * vec4(normalize(cfN), 0.0)).xyz);");
	};
	m.customProgramCacheKey = () => "craft";
	return m;
}
