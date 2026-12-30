import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** Box with a 45 degree chamfer of `c` metres on all twelve edges, which catches light as a real eased edge does. UVs are in metres. */
export function chamferBox(w: number, h: number, d: number, c: number): THREE.BufferGeometry {
	const H = [w / 2, h / 2, d / 2];
	c = Math.min(c, H[0]! * 0.49, H[1]! * 0.49, H[2]! * 0.49);
	const pos: number[] = [];
	const nor: number[] = [];
	const uv: number[] = [];
	const quad = (p: number[][], n: number[]) => {
		const l = Math.hypot(n[0]!, n[1]!, n[2]!);
		const a = p[0]!, b = p[1]!, e = p[2]!;
		const ux = b[0]! - a[0]!, uy = b[1]! - a[1]!, uz = b[2]! - a[2]!;
		const vx = e[0]! - a[0]!, vy = e[1]! - a[1]!, vz = e[2]! - a[2]!;
		const facing = (uy * vz - uz * vy) * n[0]! + (uz * vx - ux * vz) * n[1]! + (ux * vy - uy * vx) * n[2]!;
		const order = p.length === 4 ? [0, 1, 2, 0, 2, 3] : [0, 1, 2];
		if (facing < 0) order.reverse();
		const ax = Math.abs(n[0]!) > 0.8 ? 0 : Math.abs(n[1]!) > 0.8 ? 1 : 2;
		for (const i of order) {
			const q = p[i]!;
			pos.push(q[0]!, q[1]!, q[2]!);
			nor.push(n[0]! / l, n[1]! / l, n[2]! / l);
			uv.push(ax === 0 ? q[2]! : q[0]!, ax === 1 ? q[2]! : q[1]!);
		}
	};
	const at = (axis: number, v: number, b: number, vb: number, e: number, ve: number) => {
		const p = [0, 0, 0];
		p[axis] = v;
		p[b] = vb;
		p[e] = ve;
		return p;
	};
	for (let a = 0; a < 3; a++) {
		const b = (a + 1) % 3, e = (a + 2) % 3;
		for (const s of [-1, 1]) {
			const n = [0, 0, 0];
			n[a] = s;
			const B = H[b]! - c, E = H[e]! - c;
			quad([at(a, s * H[a]!, b, -B, e, -E), at(a, s * H[a]!, b, B, e, -E), at(a, s * H[a]!, b, B, e, E), at(a, s * H[a]!, b, -B, e, E)], n);
			// Chamfer strip between faces a and b, along e.
			for (const s2 of [-1, 1]) {
				const m = [0, 0, 0];
				m[a] = s;
				m[b] = s2;
				quad([at(a, s * H[a]!, b, s2 * B, e, -E), at(a, s * (H[a]! - c), b, s2 * H[b]!, e, -E), at(a, s * (H[a]! - c), b, s2 * H[b]!, e, E), at(a, s * H[a]!, b, s2 * B, e, E)], m);
			}
		}
	}
	for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
		quad([[x * H[0]!, y * (H[1]! - c), z * (H[2]! - c)], [x * (H[0]! - c), y * H[1]!, z * (H[2]! - c)], [x * (H[0]! - c), y * (H[1]! - c), z * H[2]!]], [x, y, z]);
	}
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
	g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
	return g;
}

/** Merges parts into one non-indexed geometry with position, normal and uv only. The parts are disposed. */
export function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
	const flat = parts.map((p) => {
		const g = p.index ? p.toNonIndexed() : p;
		for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal" && k !== "uv") g.deleteAttribute(k);
		return g;
	});
	const out = mergeGeometries(flat, false)!;
	for (const p of new Set([...parts, ...flat])) p.dispose();
	return out;
}

/** Sweeps a profile of [outward offset, height above the wall] points round a w x h rectangle with mitred corners. Faces are flat. */
export function mitredFrame(w: number, h: number, profile: Array<[number, number]>): THREE.BufferGeometry {
	const pos: number[] = [];
	const nor: number[] = [];
	const uv: number[] = [];
	const corner = (k: number, o: number): [number, number] => [(k === 0 || k === 3 ? -1 : 1) * (w / 2 + o), (k < 2 ? -1 : 1) * (h / 2 + o)];
	const out: Array<[number, number]> = [[0, -1], [1, 0], [0, 1], [-1, 0]];
	for (let k = 0; k < 4; k++) {
		const n = (k + 1) % 4;
		for (let i = 0; i + 1 < profile.length; i++) {
			const [o0, z0] = profile[i]!, [o1, z1] = profile[i + 1]!;
			const l = Math.hypot(o1 - o0, z1 - z0) || 1;
			const nx = (z0 - z1) / l, nz = (o1 - o0) / l; // profile runs from the picture outward, so the normal points to the viewer
			const a = corner(k, o0), b = corner(n, o0), c = corner(n, o1), d = corner(k, o1);
			const P = [[...a, z0], [...d, z1], [...c, z1], [...a, z0], [...c, z1], [...b, z0]];
			for (const p of P) {
				pos.push(p[0]!, p[1]!, p[2]!);
				nor.push(out[k]![0] * nx, out[k]![1] * nx, nz);
				uv.push(k % 2 ? p[1]! : p[0]!, i * 0.05);
			}
		}
	}
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
	g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
	return g;
}

/** Lathe from [radius, y] points. */
export function turned(points: Array<[number, number]>, segments = 40): THREE.BufferGeometry {
	return new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), segments);
}

/** Wall box at real size. uv = metres along the face and world height; aSurf = joint pitch, face length, joint height, seed. */
export function wallGeometry(w: number, h: number, d: number, baseY: number, seed: number): THREE.BufferGeometry {
	const g = new THREE.BoxGeometry(w, h, d);
	const uv = g.attributes.uv as THREE.BufferAttribute;
	const data = new Float32Array(uv.count * 4);
	const lens = [d, d, w, w, w, w];
	for (let i = 0; i < uv.count; i++) {
		const face = Math.floor(i / 4), len = lens[face]!;
		const cap = face === 2 || face === 3;
		uv.setXY(i, uv.getX(i) * len, cap ? uv.getY(i) * d : baseY + uv.getY(i) * h);
		data[i * 4] = !cap && baseY === 0 && len > 2.2 ? len / Math.floor(len / 1.6) : 0;
		data[i * 4 + 1] = len;
		data[i * 4 + 2] = !cap && baseY === 0 && len > 0.4 ? 2.38 : 0;
		data[i * 4 + 3] = seed + face * 0.13;
	}
	g.setAttribute("aSurf", new THREE.BufferAttribute(data, 4));
	return g;
}

/** Floor plane, already turned to face up. uv = metres from its centre; aSurf = carpet wear layout. */
export function floorGeometry(w: number, d: number, wear: readonly [number, number, number, number] = [0, 0, 0, 0]): THREE.BufferGeometry {
	const g = new THREE.PlaneGeometry(w, d);
	const uv = g.attributes.uv as THREE.BufferAttribute;
	const data = new Float32Array(uv.count * 4);
	for (let i = 0; i < uv.count; i++) {
		uv.setXY(i, (uv.getX(i) - 0.5) * w, (uv.getY(i) - 0.5) * d);
		data.set(wear, i * 4);
	}
	g.setAttribute("aSurf", new THREE.BufferAttribute(data, 4));
	return g;
}

/** Ceiling plane, uv = tile units. */
export function ceilingGeometry(w: number, d: number, nx: number, nz: number): THREE.BufferGeometry {
	// The sheet runs 30 mm into the walls, so no light shows through the joint.
	const lap = 0.03;
	const g = new THREE.PlaneGeometry(w + lap * 2, d + lap * 2);
	const uv = g.attributes.uv as THREE.BufferAttribute;
	for (let i = 0; i < uv.count; i++) uv.setXY(i, ((uv.getX(i) * (w + lap * 2) - lap) / w) * nx, ((uv.getY(i) * (d + lap * 2) - lap) / d) * nz);
	return g;
}
