import * as THREE from "three";

/** Triangles in one box. */
const RUN = 128;
/** Smaller meshes are quick enough without boxes. */
const LARGE = 1500;

interface Chunks { index: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null; version: number; moved: number; boxes: Float32Array }
const known = new WeakMap<THREE.BufferGeometry, Chunks>();
const ray = new THREE.Ray(), inverse = new THREE.Matrix4(), box = new THREE.Box3(), at = new THREE.Vector3();
const versionOf = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null | undefined) => (a ? ("version" in a ? a.version : a.data.version) : 0);

function chunksOf(g: THREE.BufferGeometry): Chunks {
	const pos = g.attributes.position!, ix = g.index, old = known.get(g);
	if (old && old.index === ix && old.version === versionOf(ix) && old.moved === versionOf(pos)) return old;
	const n = ix ? ix.count : pos.count, boxes = new Float32Array(Math.ceil(n / (RUN * 3)) * 6);
	for (let c = 0, k = 0; c < n; c += RUN * 3, k += 6) {
		let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
		for (let i = c, e = Math.min(n, c + RUN * 3); i < e; i++) {
			const v = ix ? ix.getX(i) : i, x = pos.getX(v), y = pos.getY(v), z = pos.getZ(v);
			if (x < x0) x0 = x; if (x > x1) x1 = x;
			if (y < y0) y0 = y; if (y > y1) y1 = y;
			if (z < z0) z0 = z; if (z > z1) z1 = z;
		}
		// Rounding must not lose a flat box.
		boxes.set([x0 - 1e-3, y0 - 1e-3, z0 - 1e-3, x1 + 1e-3, y1 + 1e-3, z1 + 1e-3], k);
	}
	const made = { index: ix, version: versionOf(ix), moved: versionOf(pos), boxes };
	known.set(g, made);
	return made;
}

const plain = (m: THREE.Mesh) => {
	const g = m.geometry, n = g.index ? g.index.count : (g.attributes.position?.count ?? 0);
	return n > LARGE * 3 && !Array.isArray(m.material) && !(m as THREE.InstancedMesh).isInstancedMesh && !(m as THREE.SkinnedMesh).isSkinnedMesh && !g.morphAttributes.position && g.drawRange.start === 0 && g.drawRange.count === Infinity;
};

/** The boxes are made now and not at the first blow. */
export function prepareRays(mesh: THREE.Mesh): void { if (plain(mesh)) chunksOf(mesh.geometry); }

/** The same hits as Mesh.raycast. Large merged meshes list their things one after another, so most runs of triangles are far from the ray. */
export function raycastMesh(mesh: THREE.Mesh, caster: THREE.Raycaster, found: THREE.Intersection[]): void {
	if ((mesh as THREE.InstancedMesh).isInstancedMesh) { THREE.InstancedMesh.prototype.raycast.call(mesh as THREE.InstancedMesh, caster, found); return; }
	if (!plain(mesh)) { THREE.Mesh.prototype.raycast.call(mesh, caster, found); return; }
	const g = mesh.geometry, { boxes } = chunksOf(g);
	ray.copy(caster.ray).applyMatrix4(inverse.copy(mesh.matrixWorld).invert());
	let from = -1;
	const test = (to: number) => { g.setDrawRange(from * RUN * 3, (to - from) * RUN * 3); THREE.Mesh.prototype.raycast.call(mesh, caster, found); from = -1; };
	try {
		const n = boxes.length / 6;
		for (let c = 0; c < n; c++) {
			const k = c * 6;
			box.min.set(boxes[k]!, boxes[k + 1]!, boxes[k + 2]!); box.max.set(boxes[k + 3]!, boxes[k + 4]!, boxes[k + 5]!);
			const near = box.containsPoint(ray.origin) || (ray.intersectBox(box, at) !== null && at.applyMatrix4(mesh.matrixWorld).distanceTo(caster.ray.origin) <= caster.far + 1e-3);
			if (near && from < 0) from = c;
			else if (!near && from >= 0) test(c);
		}
		if (from >= 0) test(n);
	} finally { g.setDrawRange(0, Infinity); }
}
