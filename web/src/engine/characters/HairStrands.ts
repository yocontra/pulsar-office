import * as THREE from "three";
import type { FaceFrame } from "./CharacterMaterials.ts";

/**
 * Loose strands on top of the modelled hair: a soft growth line at forehead, temples, ears and nape, and single
 * hairs that leave the silhouette. Generated once per head model from its own texture (which texels are hair),
 * shared by all people with that head, rigid with the skull, one draw call per person.
 */
export interface HairStrands {
	geometry: THREE.BufferGeometry;
	/** Linear mean colour of the hair texture. */
	color: THREE.Color;
}

const EDGE_CARDS = 620;
const LOOSE_CARDS = 340;
const SEGMENTS = 4;
const COLUMNS = 8;

let strandTexture: THREE.DataTexture | null = null;

/** Eight tufts side by side; root at v = 0. RGB = brightness of the single hair, A = coverage. */
export function strandMap(): THREE.DataTexture {
	if (strandTexture) return strandTexture;
	const w = 512;
	const h = 128;
	const data = new Uint8Array(w * h * 4);
	const cell = w / COLUMNS;
	let s = 4711;
	const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) | 0) >>> 8) / 16777216;
	for (let i = 0; i < w * h; i++) data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 225;
	for (let c = 0; c < COLUMNS; c++) {
		const hairs = c < 5 ? 6 + Math.floor(rnd() * 4) : 1 + Math.floor(rnd() * 2);
		for (let k = 0; k < hairs; k++) {
			const root = cell * (0.2 + rnd() * 0.6);
			const lean = cell * (rnd() - 0.5) * 0.45;
			const wave = cell * (rnd() - 0.5) * 0.16;
			const end = h * (0.55 + rnd() * 0.43);
			const tone = 185 + rnd() * 70;
			// One hair covers less than a pixel: the coverage says how much.
			const solid = 0.8 + rnd() * 0.2;
			for (let y = 0; y < end; y++) {
				const t = y / h;
				const x = root + lean * t * t + wave * Math.sin(t * 5 + k);
				const half = 0.85 * (1 - 0.8 * (y / end) ** 2);
				for (let px = Math.floor(x - 3); px <= Math.ceil(x + 3); px++) {
					if (px < 1 || px >= cell - 1) continue;
					const a = solid * Math.max(0, Math.min(1, half + 0.5 - Math.abs(px - x)));
					const i = (y * w + c * cell + px) * 4;
					if (a * 255 <= data[i + 3]!) continue;
					data[i] = data[i + 1] = data[i + 2] = tone;
					data[i + 3] = a * 255;
				}
			}
		}
	}
	const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
	tex.magFilter = THREE.LinearFilter;
	tex.minFilter = THREE.LinearMipmapLinearFilter;
	tex.generateMipmaps = true;
	tex.anisotropy = 8;
	tex.needsUpdate = true;
	return (strandTexture = tex);
}

function pixels(tex: THREE.Texture | null, size: number): Uint8ClampedArray | null {
	if (!tex?.image) return null;
	const c = document.createElement("canvas");
	c.width = c.height = size;
	const ctx = c.getContext("2d", { willReadFrequently: true });
	if (!ctx) return null;
	ctx.drawImage(tex.image as CanvasImageSource, 0, 0, size, size);
	return ctx.getImageData(0, 0, size, size).data;
}

const linear = (v: number) => (v / 255) ** 2.2;
const known = new WeakMap<THREE.BufferGeometry, HairStrands | null>();

/** `head` must be the skinned head mesh; `others` the scalp and the alpha-cut hair of the same model. */
export function growStrands(head: THREE.SkinnedMesh, others: THREE.SkinnedMesh[], face: FaceFrame): HairStrands | null {
	const cached = known.get(head.geometry);
	if (cached !== undefined) return cached;
	let out: HairStrands | null = null;
	try { out = build(head, others, face); } catch (e) { console.warn("[office] loose hair is off", e); }
	known.set(head.geometry, out);
	return out;
}

function build(head: THREE.SkinnedMesh, others: THREE.SkinnedMesh[], face: FaceFrame): HairStrands | null {
	const cards = others.find((m) => /opacity/i.test((m.material as THREE.Material).name));
	if (!cards) return null; // a bald head
	const size = 512;
	const map = pixels((head.material as THREE.MeshStandardMaterial).map, size);
	const hair = pixels((cards.material as THREE.MeshStandardMaterial).map, 64);
	if (!map || !hair) return null;
	const color = new THREE.Color(0, 0, 0);
	let weight = 0;
	for (let i = 0; i < hair.length; i += 4) {
		const a = hair[i + 3]! / 255;
		if (a < 0.5) continue;
		color.r += linear(hair[i]!) * a; color.g += linear(hair[i + 1]!) * a; color.b += linear(hair[i + 2]!) * a;
		weight += a;
	}
	if (weight === 0) return null;
	color.multiplyScalar(1 / weight);

	const hairAt = (u: number, v: number): number => {
		const x = Math.max(0, Math.min(size - 1, Math.round(u * size)));
		const y = Math.max(0, Math.min(size - 1, Math.round(v * size)));
		const i = (y * size + x) * 4;
		const l = 0.2126 * linear(map[i]!) + 0.7152 * linear(map[i + 1]!) + 0.0722 * linear(map[i + 2]!);
		const t = Math.max(0, Math.min(1, (l - face.hairLum * 0.65) / (face.hairLum * 0.8)));
		return 1 - t * t * (3 - 2 * t);
	};

	let s = 90210;
	const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) | 0) >>> 8) / 16777216;
	const unit = 1 / new THREE.Vector3().setFromMatrixColumn(face.matrix, 0).length();
	const pos: number[] = [];
	const nor: number[] = [];
	const uvs: number[] = [];
	const col: number[] = [];
	const index: number[] = [];
	const P = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
	const N = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
	const p = new THREE.Vector3();
	const n = new THREE.Vector3();
	const f = new THREE.Vector3();
	const dir = new THREE.Vector3();
	const side = new THREE.Vector3();
	const q = new THREE.Vector3();
	const down = new THREE.Vector3(0, -1, 0).transformDirection(face.matrix.clone().invert());

	const card = (length: number, width: number, lift: number, sag: number, roll: number, column: number, tone: number) => {
		side.crossVectors(n, dir).normalize().applyAxisAngle(dir, roll);
		const base = pos.length / 3;
		for (let k = 0; k <= SEGMENTS; k++) {
			const t = k / SEGMENTS;
			q.copy(p).addScaledVector(dir, length * t).addScaledVector(n, unit * 0.012 + lift * length * t * t).addScaledVector(down, sag * length * t * t);
			const half = width * 0.5 * (1 - t * 0.35);
			const shade = tone * (0.72 + 0.4 * Math.min(1, t * 1.8));
			for (const e of [-1, 1]) {
				pos.push(q.x + side.x * half * e, q.y + side.y * half * e, q.z + side.z * half * e);
				nor.push(n.x, n.y, n.z);
				uvs.push((column + (e + 1) / 2) / COLUMNS, t);
				col.push(shade, shade, shade);
			}
			if (k > 0) {
				const a = base + k * 2;
				index.push(a - 2, a - 1, a, a - 1, a + 1, a);
			}
		}
	};

	/** Random points on the triangles of a mesh, by area. */
	const scatter = (mesh: THREE.SkinnedMesh, tries: number, use: (u: number, v: number, tri: number[]) => boolean, wanted: number) => {
		const g = mesh.geometry;
		const gp = g.getAttribute("position");
		const gn = g.getAttribute("normal");
		const gu = g.getAttribute("uv");
		// The triangles of the file, not the smoothed ones: the hair keeps its places.
		const own = g.userData.baseIndex as number[] | undefined;
		const gi = own ? new THREE.Uint16BufferAttribute(own, 1) : g.index;
		if (!gi || !gn || !gu) return;
		const sum: number[] = [];
		let area = 0;
		for (let i = 0; i < gi.count; i += 3) {
			for (let k = 0; k < 3; k++) P[k]!.fromBufferAttribute(gp, gi.getX(i + k));
			f.copy(P[0]!).add(P[1]!).add(P[2]!).divideScalar(3).applyMatrix4(face.matrix);
			// Above the nape only: the neck moves on its own bone.
			if (f.y > -1.5) area += q.subVectors(P[1]!, P[0]!).cross(side.subVectors(P[2]!, P[0]!)).length();
			sum.push(area);
		}
		let made = 0;
		for (let c = 0; c < tries && made < wanted; c++) {
			const r = rnd() * area;
			let lo = 0;
			let hi = sum.length - 1;
			while (lo < hi) { const m = (lo + hi) >> 1; if (sum[m]! < r) lo = m + 1; else hi = m; }
			const tri = [gi.getX(lo * 3), gi.getX(lo * 3 + 1), gi.getX(lo * 3 + 2)];
			let a = rnd();
			let b = rnd();
			if (a + b > 1) { a = 1 - a; b = 1 - b; }
			const w = [1 - a - b, a, b];
			p.set(0, 0, 0); n.set(0, 0, 0);
			let u = 0;
			let v = 0;
			for (let k = 0; k < 3; k++) {
				P[k]!.fromBufferAttribute(gp, tri[k]!);
				N[k]!.fromBufferAttribute(gn, tri[k]!);
				p.addScaledVector(P[k]!, w[k]!);
				n.addScaledVector(N[k]!, w[k]!);
				u += gu.getX(tri[k]!) * w[k]!;
				v += gu.getY(tri[k]!) * w[k]!;
			}
			n.normalize();
			f.copy(p).applyMatrix4(face.matrix);
			if (use(u, v, tri)) made++;
		}
	};
	const fall = () => {
		dir.subVectors(p, face.crown);
		dir.addScaledVector(n, -dir.dot(n)).normalize();
	};

	// 1. The growth line: fine short hairs that begin on the skin and run into the hair.
	const e1 = new THREE.Vector3();
	const e2 = new THREE.Vector3();
	const step = 7 / size;
	const gu = head.geometry.getAttribute("uv");
	scatter(head, 60000, (u, v, tri) => {
		// Brows, lashes, lips and beard are not a growth line.
		if (f.z > -0.75 && f.y < 0.85 && Math.abs(f.x) < 1.0) return false;
		if (f.y < -1.3) return false;
		// The dark folds of the ear are not hair.
		if (((Math.abs(f.x) - 1.25) / 0.42) ** 2 + ((f.y + 0.32) / 0.62) ** 2 + ((f.z + 1.25) / 0.5) ** 2 < 1) return false;
		const du = hairAt(u + step, v) - hairAt(u - step, v);
		const dv = hairAt(u, v + step) - hairAt(u, v - step);
		const steep = Math.hypot(du, dv);
		if (steep < 0.3) return false;
		// Texture direction to surface direction.
		e1.subVectors(P[1]!, P[0]!);
		e2.subVectors(P[2]!, P[0]!);
		const u1 = gu.getX(tri[1]!) - gu.getX(tri[0]!);
		const v1 = gu.getY(tri[1]!) - gu.getY(tri[0]!);
		const u2 = gu.getX(tri[2]!) - gu.getX(tri[0]!);
		const v2 = gu.getY(tri[2]!) - gu.getY(tri[0]!);
		const det = u1 * v2 - u2 * v1;
		if (Math.abs(det) < 1e-12) return false;
		const ka = (du * v2 - dv * u2) / det;
		const kb = (dv * u1 - du * v1) / det;
		q.copy(e1).multiplyScalar(ka).addScaledVector(e2, kb);
		if (q.lengthSq() < 1e-16) return false;
		q.normalize();
		fall();
		// At the forehead the hair runs back from the line; at the sides and the nape it lies along the fall.
		const back = Math.max(0.25, Math.min(1, (f.y - 0.2) / 1.0));
		dir.multiplyScalar(1 - back).addScaledVector(q, back);
		side.crossVectors(n, dir);
		dir.addScaledVector(side, (rnd() - 0.5) * 0.9);
		dir.addScaledVector(n, -dir.dot(n)).normalize();
		p.addScaledVector(q, -unit * (0.02 + rnd() * 0.11));
		card(unit * (0.13 + rnd() * 0.2), unit * (0.05 + rnd() * 0.05), 0.04 + rnd() * 0.1, 0, (rnd() - 0.5) * 0.7, Math.floor(rnd() * COLUMNS), 0.8 + rnd() * 0.4);
		return true;
	}, EDGE_CARDS);

	// 2. Hairs that left the comb: on the outside of the hair, lifted at the tip, turned at random so the outline shows them.
	const outer = others.filter((m) => m.geometry.index);
	const shell = new THREE.Vector3();
	for (const m of outer) {
		const share = Math.round(LOOSE_CARDS / outer.length);
		const flat = m === cards;
		scatter(m, 20000, (u, v) => {
			if (f.y < (Math.abs(f.x) < 1 && f.z > -0.5 ? 0.95 : -0.9)) return false;
			if (!flat && hairAt(u, v) < 0.9) return false;
			// The head form gives the outside: normals of cut cards point anywhere.
			shell.set(f.x / 1.5, (f.y - 0.25) / 2.1, (f.z + 1.35) / 2.3).normalize();
			n.copy(shell).transformDirection(face.matrix.clone().invert());
			fall();
			side.crossVectors(n, dir);
			dir.addScaledVector(side, (rnd() - 0.5) * 0.8);
			dir.addScaledVector(n, -dir.dot(n)).normalize();
			card(unit * (0.3 + rnd() * 0.42), unit * (0.05 + rnd() * 0.05), 0.06 + rnd() * rnd() * 0.4, 0.14, rnd() * Math.PI, rnd() < 0.2 ? Math.floor(rnd() * 5) : 5 + Math.floor(rnd() * 3), 0.85 + rnd() * 0.5);
			return true;
		}, share);
	}
	if (index.length === 0) return null;
	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	geometry.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
	geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
	geometry.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
	geometry.setIndex(index);
	return { geometry, color };
}
