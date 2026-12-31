import * as THREE from "three";
import type { AABB } from "./FloorLayout.ts";

const CELL = 0.08;
/** Between shin and chest: what stops a walking person. Paper, cables and door sills are below, signs and lamps above. */
const LOW = 0.28;
const HIGH = 1.45;
/** Something above a surface up to here means that nobody can stand on it. */
const HEADROOM = 2.2;
const TALL = 99;
/** What a foot climbs without a jump, and what the arms add at the end of a jump. */
export const STEP_UP = 0.14;
export const MANTLE = 0.26;
/** What is left of a broken wall stops nobody below this height. */
const STUMP = 0.3;

/** Marks on a floor grid every place where a triangle passes through the height of a body. */
export class SolidGrid {
	readonly nx: number;
	readonly nz: number;
	readonly cells: Uint8Array;
	/** Height of the highest surface in the cell. */
	readonly tops: Float32Array;
	constructor(readonly minX: number, readonly minZ: number, maxX: number, maxZ: number) {
		this.nx = Math.max(1, Math.ceil((maxX - minX) / CELL));
		this.nz = Math.max(1, Math.ceil((maxZ - minZ) / CELL));
		this.cells = new Uint8Array(this.nx * this.nz);
		this.tops = new Float32Array(this.nx * this.nz);
	}

	private mark(x: number, y: number, z: number): void {
		const i = Math.floor((x - this.minX) / CELL), j = Math.floor((z - this.minZ) / CELL);
		if (i < 0 || j < 0 || i >= this.nx || j >= this.nz) return;
		const k = j * this.nx + i;
		if (y <= HIGH) this.cells[k] = 1;
		this.tops[k] = Math.max(this.tops[k]!, y);
	}

	triangle(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): void {
		if (Math.max(a.y, b.y, c.y) < LOW || Math.min(a.y, b.y, c.y) > HEADROOM) return;
		const ab = a.distanceTo(b), ac = a.distanceTo(c), bc = b.distanceTo(c);
		const n = Math.min(400, Math.ceil(Math.max(ab, ac, bc) / (CELL * 0.7)));
		for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) {
			const u = n ? i / n : 0, v = n ? j / n : 0, w = 1 - u - v;
			const y = a.y * w + b.y * u + c.y * v;
			if (y < LOW || y > HEADROOM) continue;
			this.mark(a.x * w + b.x * u + c.x * v, y, a.z * w + b.z * u + c.z * v);
		}
	}

	/** Lower what stands in this box to a height. */
	lower(b: AABB, to: number): void {
		for (let j = Math.max(0, Math.floor((b.minZ - this.minZ) / CELL)); j < this.nz && this.minZ + j * CELL < b.maxZ; j++) {
			for (let i = Math.max(0, Math.floor((b.minX - this.minX) / CELL)); i < this.nx && this.minX + i * CELL < b.maxX; i++) {
				const k = j * this.nx + i;
				if (to < LOW) this.cells[k] = 0;
				this.tops[k] = Math.min(this.tops[k]!, to);
			}
		}
	}

	raise(b: AABB, to: number): void {
		for (let j = Math.max(0, Math.floor((b.minZ - this.minZ) / CELL)); j < this.nz && this.minZ + j * CELL < b.maxZ; j++)
			for (let i = Math.max(0, Math.floor((b.minX - this.minX) / CELL)); i < this.nx && this.minX + i * CELL < b.maxX; i++) {
				const k = j * this.nx + i;
				if (to >= LOW) this.cells[k] = 1;
				this.tops[k] = Math.max(this.tops[k]!, to);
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

	topAt(k: number): number { return this.cells[k] ? (this.tops[k]! > HIGH ? TALL : this.tops[k]!) : 0; }

	/** The usual height of what stands in this rectangle: a desk counts as its top, not as the terminal on it. */
	height(b: AABB): number {
		const list: number[] = [];
		for (let j = Math.max(0, Math.floor((b.minZ - this.minZ) / CELL)); j < this.nz && this.minZ + j * CELL < b.maxZ; j++)
			for (let i = Math.max(0, Math.floor((b.minX - this.minX) / CELL)); i < this.nx && this.minX + i * CELL < b.maxX; i++) {
				const t = this.topAt(j * this.nx + i);
				if (t) list.push(t);
			}
		return list.length ? list.sort((p, q) => p - q)[list.length >> 1]! : TALL;
	}

	/** The highest surface under a foot that is not above `reach`. */
	support(x: number, z: number, reach: number): number {
		let best = 0;
		const i0 = Math.floor((x - 0.1 - this.minX) / CELL), i1 = Math.floor((x + 0.1 - this.minX) / CELL);
		const j0 = Math.floor((z - 0.1 - this.minZ) / CELL), j1 = Math.floor((z + 0.1 - this.minZ) / CELL);
		for (let j = Math.max(0, j0); j <= Math.min(this.nz - 1, j1); j++) for (let i = Math.max(0, i0); i <= Math.min(this.nx - 1, i1); i++) {
			const t = this.topAt(j * this.nx + i);
			if (t <= reach && t > best) best = t;
		}
		return best;
	}

	/** Covers the marked cells with as few boxes as a greedy pass finds. Each box has one height. */
	boxes(): AABB[] {
		const { nx, nz } = this, out: AABB[] = [];
		// Heights in steps of 6 cm; 255 is too tall to climb.
		const left = this.cells.map((c, k) => (c ? (this.tops[k]! > HIGH ? 255 : Math.max(1, Math.round(this.tops[k]! / 0.06))) : 0));
		for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
			const level = left[j * nx + i]!;
			if (!level) continue;
			let w = 1, h = 1;
			while (i + w < nx && left[j * nx + i + w] === level) w++;
			grow: while (j + h < nz) {
				for (let k = 0; k < w; k++) if (left[(j + h) * nx + i + k] !== level) break grow;
				h++;
			}
			for (let r = 0; r < h; r++) left.fill(0, (j + r) * nx + i, (j + r) * nx + i + w);
			// A body turns its shoulder past furniture, so these boxes are a little smaller than what they stand for.
			const sx = Math.min(0.1, (w * CELL) / 2 - 0.01), sz = Math.min(0.1, (h * CELL) / 2 - 0.01);
			out.push({ maxY: level === 255 ? TALL : level * 0.06, minX: this.minX + i * CELL + sx, maxX: this.minX + (i + w) * CELL - sx, minZ: this.minZ + j * CELL + sz, maxZ: this.minZ + (j + h) * CELL - sz, label: "solid" });
		}
		return out;
	}
}

/**
 * Boxes of everything that is visibly there and that the plan of the floor does not know: plants, carts, cabinets,
 * benches, easels, chairs of the meeting rooms. What you can see, you cannot walk through.
 */
export function buildSolidWorld(groups: readonly THREE.Object3D[], bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, open: readonly AABB[], known: readonly AABB[]): SolidWorld {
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
	// Walls and desks have exact boxes in the plan. Their height comes from what stands there.
	const plan = known.map((k) => ({ ...k, maxY: k.maxY ?? grid.height(k) }));
	const inside = (b: AABB) => known.some((k) => (k.minY ?? 0) < LOW + 0.3 && (b.minX + b.maxX) / 2 > k.minX - CELL && (b.minX + b.maxX) / 2 < k.maxX + CELL && (b.minZ + b.maxZ) / 2 > k.minZ - CELL && (b.minZ + b.maxZ) / 2 < k.maxZ + CELL);
	const loose: AABB[] = [], onTop: AABB[] = [];
	for (const b of grid.boxes()) (inside(b) ? onTop : loose).push(b);
	return new SolidWorld(grid, [...plan, ...loose], onTop);
}

/** Everything that stops a walking person, with the height of its top, so that a jump can end on it. */
export class SolidWorld {
	private readonly near: AABB[] = [];
	/** `onTop` stands on something of the plan (a terminal on a desk): it matters only to who climbed up there. */
	constructor(readonly grid: SolidGrid, readonly boxes: AABB[], readonly onTop: AABB[]) {}

	/** A thing broke: nobody walks into it or stands on it any more. What is wider than the thing stays. */
	remove(minX: number, maxX: number, minZ: number, maxZ: number, minY: number): void {
		const floor = minY < 0.3, w = maxX - minX + 0.4, d = maxZ - minZ + 0.4;
		const gone = (b: AABB) => {
			const x = (b.minX + b.maxX) / 2, z = (b.minZ + b.maxZ) / 2;
			return x > minX - 0.05 && x < maxX + 0.05 && z > minZ - 0.05 && z < maxZ + 0.05 && b.maxX - b.minX < w && b.maxZ - b.minZ < d;
		};
		for (const list of floor ? [this.boxes, this.onTop] : [this.onTop]) {
			for (let i = list.length - 1; i >= 0; i--) if (gone(list[i]!)) list.splice(i, 1);
		}
		this.grid.lower({ minX, maxX, minZ, maxZ }, floor ? 0 : minY);
	}

	/** Walls changed. `lost`: places where a wall is now only as high as `top`. */
	setWalls(walls: readonly AABB[], lost: ReadonlyArray<{ minX: number; maxX: number; minZ: number; maxZ: number; top: number }>): void {
		for (let i = this.boxes.length - 1; i >= 0; i--) if (this.boxes[i]!.label?.startsWith("wall-")) this.boxes.splice(i, 1);
		this.boxes.unshift(...walls);
		for (const l of lost) this.grid.lower(l, l.top);
	}
	/** Something new is in the way: a part of a desk that still stands, or a large piece of a wreck. */
	add(b: AABB & { maxY: number }): void { this.boxes.push(b); this.grid.raise(b, b.maxY); }

	support(x: number, z: number, reach: number): number { return this.grid.support(x, z, reach); }

	/** What is in the way of a body with its feet at this height. The list is reused. */
	around(x: number, z: number, feet: number, step: number, people: readonly AABB[]): AABB[] {
		const list = this.near;
		list.length = 0;
		const add = (b: AABB) => {
			if (b.minX > x + 1.6 || b.maxX < x - 1.6 || b.minZ > z + 1.6 || b.maxZ < z - 1.6) return;
			if ((b.maxY ?? TALL) <= feet + step || (b.minY ?? 0) > feet + 1.7) return;
			// One steps over the stump of a broken wall.
			if ((b.maxY ?? TALL) <= STUMP && b.label?.startsWith("wall-")) return;
			// A jump goes over a chair; a chair on the way to a table is no wall.
			if (feet > 0.35 && (b.maxY ?? TALL) < 1.12 && b.maxX - b.minX < 0.8 && b.maxZ - b.minZ < 0.8) return;
			list.push(b);
		};
		for (const b of this.boxes) add(b);
		if (feet > 0.3) for (const b of this.onTop) add(b);
		for (const b of people) add(b);
		return list;
	}
}
