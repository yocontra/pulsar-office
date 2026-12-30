import * as THREE from "three";
import type { AABB } from "./FloorLayout.ts";

const CELL = 0.08;
/** Between shin and chest: what stops a walking person. Paper, cables and door sills are below, signs and lamps above. */
const LOW = 0.28;
const HIGH = 1.45;

/** Marks on a floor grid every place where a triangle passes through the height of a body. */
export class SolidGrid {
	readonly nx: number;
	readonly nz: number;
	readonly cells: Uint8Array;
	constructor(readonly minX: number, readonly minZ: number, maxX: number, maxZ: number) {
		this.nx = Math.max(1, Math.ceil((maxX - minX) / CELL));
		this.nz = Math.max(1, Math.ceil((maxZ - minZ) / CELL));
		this.cells = new Uint8Array(this.nx * this.nz);
	}

	private mark(x: number, z: number): void {
		const i = Math.floor((x - this.minX) / CELL), j = Math.floor((z - this.minZ) / CELL);
		if (i >= 0 && j >= 0 && i < this.nx && j < this.nz) this.cells[j * this.nx + i] = 1;
	}

	triangle(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): void {
		if (Math.max(a.y, b.y, c.y) < LOW || Math.min(a.y, b.y, c.y) > HIGH) return;
		const ab = a.distanceTo(b), ac = a.distanceTo(c), bc = b.distanceTo(c);
		const n = Math.min(400, Math.ceil(Math.max(ab, ac, bc) / (CELL * 0.7)));
		for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) {
			const u = n ? i / n : 0, v = n ? j / n : 0, w = 1 - u - v;
			const y = a.y * w + b.y * u + c.y * v;
			if (y < LOW || y > HIGH) continue;
			this.mark(a.x * w + b.x * u + c.x * v, a.z * w + b.z * u + c.z * v);
		}
	}

	/** Free the cells of a door opening or any other place that must stay open. */
	clear(b: AABB): void {
		for (let j = 0; j < this.nz; j++) {
			const z = this.minZ + (j + 0.5) * CELL;
			if (z < b.minZ || z > b.maxZ) continue;
			for (let i = 0; i < this.nx; i++) {
				const x = this.minX + (i + 0.5) * CELL;
				if (x >= b.minX && x <= b.maxX) this.cells[j * this.nx + i] = 0;
			}
		}
	}

	/** Covers the marked cells with as few boxes as a greedy pass finds. */
	boxes(): AABB[] {
		const { nx, nz } = this, left = this.cells.slice(), out: AABB[] = [];
		for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
			if (!left[j * nx + i]) continue;
			let w = 1, h = 1;
			while (i + w < nx && left[j * nx + i + w]) w++;
			grow: while (j + h < nz) {
				for (let k = 0; k < w; k++) if (!left[(j + h) * nx + i + k]) break grow;
				h++;
			}
			for (let r = 0; r < h; r++) left.fill(0, (j + r) * nx + i, (j + r) * nx + i + w);
			// A body turns its shoulder past furniture, so these boxes are a little smaller than what they stand for.
			const sx = Math.min(0.1, (w * CELL) / 2 - 0.01), sz = Math.min(0.1, (h * CELL) / 2 - 0.01);
			out.push({ minX: this.minX + i * CELL + sx, maxX: this.minX + (i + w) * CELL - sx, minZ: this.minZ + j * CELL + sz, maxZ: this.minZ + (j + h) * CELL - sz, label: "solid" });
		}
		return out;
	}
}

/**
 * Boxes of everything that is visibly there and that the plan of the floor does not know: plants, carts, cabinets,
 * benches, easels, chairs of the meeting rooms. What you can see, you cannot walk through.
 */
export function solidBoxes(groups: readonly THREE.Object3D[], bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, open: readonly AABB[], known: readonly AABB[]): AABB[] {
	const grid = new SolidGrid(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ);
	const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), m = new THREE.Matrix4();
	const visit = (o: THREE.Object3D): void => {
		if (o.userData.walkThrough) return;
		const mesh = o as THREE.InstancedMesh;
		if (mesh.isMesh && !(mesh as unknown as THREE.SkinnedMesh).isSkinnedMesh) {
			const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
			// Decals, light shafts and steam draw no depth: nothing solid.
			if (mat && (mat.depthWrite || mesh.userData.treatAsOpaque)) {
				const pos = mesh.geometry.attributes.position, idx = mesh.geometry.index;
				const count = idx ? idx.count : pos ? pos.count : 0;
				for (let k = 0; pos && k < (mesh.isInstancedMesh ? mesh.count : 1); k++) {
					m.copy(mesh.matrixWorld);
					if (mesh.isInstancedMesh) { mesh.getMatrixAt(k, m); m.premultiply(mesh.matrixWorld); }
					for (let i = 0; i + 2 < count; i += 3) {
						a.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(m);
						b.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1).applyMatrix4(m);
						c.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2).applyMatrix4(m);
						grid.triangle(a, b, c);
					}
				}
			}
		}
		for (const child of o.children) visit(child);
	};
	for (const g of groups) { g.updateMatrixWorld(true); visit(g); }
	for (const o of open) grid.clear(o);
	// Walls and desks have their exact boxes already.
	for (const k of known) if ((k.minY ?? 0) < LOW + 0.3) grid.clear({ ...k, minX: k.minX - CELL, maxX: k.maxX + CELL, minZ: k.minZ - CELL, maxZ: k.maxZ + CELL });
	return grid.boxes();
}
