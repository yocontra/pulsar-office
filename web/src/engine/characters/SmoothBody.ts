import * as THREE from "three";

/**
 * One subdivision of the worker models at load: every edge gets a middle point on a curved (PN) patch, so skulls,
 * shoulders and cuffs lose their straight facets. The original vertices keep their place and their order and come first.
 */
const SMOOTH = /_(body|head|scalp|hands)/i;

interface Joined { n: THREE.Vector3; sharp: boolean }
const place = (x: number, y: number, z: number) => `${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`;

export function smoothBody(root: THREE.Object3D): number {
	const meshes: THREE.Mesh[] = [];
	root.traverse((o) => {
		const m = o as THREE.Mesh;
		if (m.isMesh && m.geometry.index && m.geometry.attributes.normal && !m.geometry.userData.baseVertices && !Object.keys(m.geometry.morphAttributes).length && [m.material].flat().some((x) => SMOOTH.test(x.name))) meshes.push(m);
	});
	// Vertices at the same place, also in two meshes (neck, wrist, UV seams), must bend the same way, or the skin opens.
	const joined = new Map<string, Joined>();
	const v = new THREE.Vector3();
	for (const { geometry: g } of meshes) {
		const p = g.attributes.position!, n = g.attributes.normal!;
		for (let i = 0; i < p.count; i++) {
			const id = place(p.getX(i), p.getY(i), p.getZ(i)), at = joined.get(id);
			v.fromBufferAttribute(n, i);
			if (!at) joined.set(id, { n: v.clone(), sharp: false });
			else {
				// A fold or the two sides of a cloth: leave it as it is.
				if (v.dot(at.n) < 0.35 * at.n.length()) at.sharp = true;
				at.n.add(v);
			}
		}
	}
	for (const j of joined.values()) j.n.normalize();
	let added = 0;
	for (const m of meshes) added += split(m.geometry, joined);
	return added;
}

function split(g: THREE.BufferGeometry, joined: Map<string, Joined>): number {
	const p = g.attributes.position!, base = p.count, old = g.index!;
	const pairs: number[] = [], middle = new Map<number, number>();
	const mid = (a: number, b: number) => {
		const id = a < b ? a * base + b : b * base + a;
		let i = middle.get(id);
		if (i === undefined) {
			i = base + pairs.length / 2;
			middle.set(id, i);
			pairs.push(Math.min(a, b), Math.max(a, b));
		}
		return i;
	};
	const index = new Uint32Array(old.count * 4);
	for (let i = 0, o = 0; i < old.count; i += 3) {
		const a = old.getX(i), b = old.getX(i + 1), c = old.getX(i + 2), ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
		index.set([a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca], o);
		o += 12;
	}
	const n = pairs.length / 2;
	const A = new THREE.Vector3(), B = new THREE.Vector3(), E = new THREE.Vector3();
	for (const [name, attr] of Object.entries(g.attributes) as Array<[string, THREE.BufferAttribute]>) {
		const size = attr.itemSize, from = attr.array;
		const to = new (from.constructor as new (n: number) => Float32Array)((base + n) * size);
		to.set(from as Float32Array);
		if (name !== "skinIndex" && name !== "skinWeight") {
			const whole = !(from instanceof Float32Array);
			for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) {
				const x = (from[pairs[i * 2]! * size + k]! + from[pairs[i * 2 + 1]! * size + k]!) / 2;
				to[(base + i) * size + k] = whole ? Math.round(x) : x;
			}
		}
		if (name === "position") for (let i = 0; i < n; i++) {
			A.fromBufferAttribute(attr, pairs[i * 2]!);
			B.fromBufferAttribute(attr, pairs[i * 2 + 1]!);
			const a = joined.get(place(A.x, A.y, A.z))!, b = joined.get(place(B.x, B.y, B.z))!;
			if (a.sharp || b.sharp || a.n.dot(b.n) < 0.2) continue;
			E.subVectors(B, A);
			const len = E.length();
			// Middle of the cubic edge of a PN triangle.
			A.copy(a.n).multiplyScalar(-E.dot(a.n) / 8).addScaledVector(b.n, E.dot(b.n) / 8).clampLength(0, len * 0.14);
			to[(base + i) * 3] += A.x; to[(base + i) * 3 + 1] += A.y; to[(base + i) * 3 + 2] += A.z;
		}
		if (name === "normal") for (let i = base; i < base + n; i++) A.fromArray(to, i * 3).normalize().toArray(to, i * 3);
		const next = new THREE.BufferAttribute(to, size, attr.normalized);
		g.setAttribute(name, next);
	}
	const si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
	if (si && sw) for (let i = 0; i < n; i++) {
		const w = new Map<number, number>();
		for (const from of [pairs[i * 2]!, pairs[i * 2 + 1]!]) for (let k = 0; k < 4; k++) {
			const x = sw.getComponent(from, k);
			if (x > 0) w.set(si.getComponent(from, k), (w.get(si.getComponent(from, k)) ?? 0) + x);
		}
		const best = [...w].sort((a, b) => b[1] - a[1]).slice(0, 4), sum = best.reduce((s, x) => s + x[1], 0) || 1;
		for (let k = 0; k < 4; k++) {
			si.setComponent(base + i, k, best[k]?.[0] ?? 0);
			sw.setComponent(base + i, k, (best[k]?.[1] ?? 0) / sum);
		}
	}
	// scripts/bake-body-shade.ts traces the model as it is in the file.
	g.userData.baseVertices = base;
	g.userData.baseIndex = Array.from(old.array);
	g.setIndex(new THREE.BufferAttribute(base + n < 65536 ? new Uint16Array(index) : index, 1));
	g.boundingBox = null;
	g.boundingSphere = null;
	return n;
}
