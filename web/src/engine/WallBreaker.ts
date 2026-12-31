import * as THREE from "three";
import type { AABB, FloorLayout } from "./FloorLayout.ts";
import { type Piece, type PieceLook, type Rubble, shardOutline, slabOutline } from "./props/Rubble.ts";
import { type Breach, type Broken, serviceGaps, type Wall, WallDamage, type WallHit } from "./WallDamage.ts";
import { type WallParts, WallView } from "./WallView.ts";

export type WallTool = "gun" | "bat" | "heavy" | "saw";
/** Reach of the damage in metres, and how much of the strength of a board one blow takes. */
const BLOW: Record<WallTool, readonly [number, number]> = { gun: [0.06, 0.62], bat: [0.26, 1.1], heavy: [0.52, 2.2], saw: [0.13, 0.5] };

const BOARD: PieceLook = { front: 0xdfe0da, back: 0x8f8371, layers: [[1, 0xd6d2c6]] };
const SLAB: PieceLook = { front: 0xdfe0da, back: 0xdfe0da, layers: [[1, 0xd6d2c6], [5, 0x4b4640], [1, 0xd6d2c6]] };
const STUD: PieceLook = { front: 0x8b9093, back: 0x8b9093, layers: [[1, 0x7d8285]] };
export const WALL_DUST = 0xdad6cb;

/** What the rest of the office does when a wall breaks. */
export interface WallWorld {
	/** The walls that changed, and all that blocks a person now. */
	changed(walls: readonly Wall[], colliders: AABB[], openings: Breach[]): void;
	/** Things on these places have lost their wall. */
	bare(lost: (box: THREE.Box3) => boolean, dir: THREE.Vector3): void;
	clearMarks(box: THREE.Box3): void;
	chips(at: THREE.Vector3, normal: THREE.Vector3, n: number, speed: number): void;
	dust(at: THREE.Vector3, dir: THREE.Vector3, big: boolean): void;
	/** size 0..1 */
	sound(at: THREE.Vector3, size: number, fell: boolean): void;
}

export class WallBreaker {
	readonly damage = new WallDamage();
	private view: WallView | null = null;
	private layout: FloorLayout | null = null;
	private thuds = 0;

	constructor(private readonly rubble: Rubble, private readonly world: WallWorld, private readonly rnd: () => number = Math.random) {}

	/** A new floor. Its meshes come from the whole plan; then the damage goes back in. */
	build(layout: FloorLayout, parts: WallParts, onCore: (m: THREE.Mesh) => void): void {
		this.view?.dispose();
		this.view = new WallView(parts, onCore, serviceGaps(layout));
		this.adopt(layout);
		this.view.restore(this.damage);
	}

	/** A live update of the plan, with the same walls. */
	adopt(layout: FloorLayout): void { this.layout = layout; this.damage.adopt(layout); }

	update(dt: number): void { this.thuds = Math.max(0, this.thuds - dt); }

	/** A shot or a stroke against the building. Returns the place of the hit, also when the wall only took a mark. */
	hit(origin: THREE.Vector3, dir: THREE.Vector3, reach: number, tool: WallTool): WallHit | null {
		const h = this.aim(origin, dir, reach, tool);
		if (h) this.strike(h, dir, tool);
		return h;
	}

	/** What a tool meets. A bat is wide: when the middle goes through a hole, it still catches the edge, the lower one first, so that a hole grows into a way through. */
	aim(origin: THREE.Vector3, dir: THREE.Vector3, reach: number, tool: WallTool): WallHit | null {
		const h = this.damage.raycast(origin, dir, reach);
		if ((h && !h.concrete) || tool === "gun") return h;
		const right = new THREE.Vector3(-dir.z, 0, dir.x).normalize(), d = new THREE.Vector3(), wide = tool === "saw" ? 0.14 : tool === "heavy" ? 0.55 : 0.34;
		for (const [x, y] of [[0, -wide], [-wide * 0.7, -wide * 0.7], [wide * 0.7, -wide * 0.7], [-wide, 0], [wide, 0], [-wide * 0.7, wide * 0.7], [wide * 0.7, wide * 0.7], [0, wide]] as const) {
			d.copy(dir).addScaledVector(right, x); d.y += y;
			const near = this.damage.raycast(origin, d.normalize(), reach);
			if (near && !near.concrete) return near;
		}
		return h;
	}

	strike(h: WallHit, dir: THREE.Vector3, tool: WallTool): void {
		const [radius, force] = BLOW[tool], broken = this.damage.strike(h.wall, h.u, h.v, radius, force);
		if (!broken.length) return;
		const at = new THREE.Vector3(h.point.x, h.point.y, h.point.z), n = new THREE.Vector3(h.normal.x, h.normal.y, h.normal.z);
		let size = 0, fell = false;
		for (const b of broken) {
			this.world.clearMarks(this.boxOf(b));
			if (b.fell) { this.topple(b, dir); fell = true; } else this.knock(b, at, n, dir, tool);
			size += b.cells.length;
		}
		this.world.sound(at, Math.min(1, size / 40), fell);
		const walls = [...new Set(broken.map((b) => b.wall))];
		for (const w of walls) this.view?.update(w);
		if (this.layout) this.damage.apply(this.layout);
		this.world.changed(walls, this.damage.colliders(), this.damage.openings());
		this.world.bare((box) => walls.some((w) => this.lost(w, box)), dir);
	}

	/** Did this thing hang on a part of the wall that is gone? */
	private lost(w: Wall, b: THREE.Box3): boolean {
		if (b.min.y < 0.25 || b.isEmpty()) return false;
		const n0 = w.alongX ? b.min.z : b.min.x, n1 = w.alongX ? b.max.z : b.max.x, u0 = (w.alongX ? b.min.x : b.min.z) - w.u0, u1 = (w.alongX ? b.max.x : b.max.z) - w.u0;
		if (Math.max(n0 - (w.mid + w.thick / 2), w.mid - w.thick / 2 - n1) > 0.06 || n1 - n0 > 1.2) return false;
		let gone = 0;
		for (const [fu, fv] of [[0.5, 0.5], [0.15, 0.5], [0.85, 0.5], [0.5, 0.15], [0.5, 0.85]] as const) {
			const i = Math.floor((u0 + (u1 - u0) * fu) / w.su), j = Math.floor((b.min.y + (b.max.y - b.min.y) * fv - w.y0) / w.sv);
			if (i >= 0 && j >= 0 && i < w.nu && j < w.nv && w.open[j * w.nu + i]) gone++;
		}
		return gone >= 3;
	}

	/** Columns of these walls that are open at the height of a person, with what is left below: a sill to step or climb on. */
	static sills(walls: readonly Wall[]): Array<{ minX: number; maxX: number; minZ: number; maxZ: number; top: number }> {
		const out: Array<{ minX: number; maxX: number; minZ: number; maxZ: number; top: number }> = [];
		for (const w of walls) for (let i = 0; i < w.nu && w.y0 === 0; i++) {
			let j = 0;
			while (j < w.nv && (!w.open[j * w.nu + i] || w.backed[j * w.nu + i])) j++;
			if (j * w.sv > 2) continue;
			const a = w.u0 + i * w.su, b = a + w.su, n0 = w.mid - w.thick / 2, n1 = w.mid + w.thick / 2;
			out.push(w.alongX ? { minX: a, maxX: b, minZ: n0, maxZ: n1, top: j * w.sv } : { minX: n0, maxX: n1, minZ: a, maxZ: b, top: j * w.sv });
		}
		return out;
	}

	private place(w: Wall, u: number, v: number, n: number): THREE.Vector3 {
		return w.alongX ? new THREE.Vector3(w.u0 + u, w.y0 + v, w.mid + n) : new THREE.Vector3(w.mid + n, w.y0 + v, w.u0 + u);
	}

	private boxOf({ wall: w, cells }: Broken): THREE.Box3 {
		const box = new THREE.Box3();
		for (const k of cells) {
			const i = k % w.nu, j = Math.floor(k / w.nu);
			box.expandByPoint(this.place(w, i * w.su, j * w.sv, -w.thick / 2 - 0.03)).expandByPoint(this.place(w, (i + 1) * w.su, (j + 1) * w.sv, w.thick / 2 + 0.03));
		}
		return box;
	}

	private facing(w: Wall): THREE.Quaternion { return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), w.alongX ? 0 : Math.PI / 2); }

	/** Boards struck out of the wall: pieces fly on through the hole, some come back from the near side. */
	private knock(b: Broken, at: THREE.Vector3, n: THREE.Vector3, dir: THREE.Vector3, tool: WallTool): void {
		const { rnd } = this, w = b.wall, through = !w.backed[b.cells[0]!];
		const near = w.alongX ? Math.sign(n.z || -dir.z) : Math.sign(n.x || -dir.x), power = tool === "heavy" ? 3.4 : tool === "bat" ? 2.3 : 1.2;
		for (const [q, k] of b.cells.entries()) {
			if (q >= 16) break;
			const u = ((k % w.nu) + 0.5) * w.su, v = (Math.floor(k / w.nu) + 0.5) * w.sv;
			for (const side of through ? [near, -near] : [near]) {
				if (side === near && rnd() < 0.3) continue;
				const out = this.place(w, u, v, side * (w.thick / 2 + 0.02)), s = 0.07 + 0.34 * rnd() ** 1.7;
				const back = side === near ? 0.35 : 1, vel = dir.clone().multiplyScalar(side === near ? -power * back : power * (0.6 + rnd() * 0.6));
				vel.x += (rnd() - 0.5) * 1.2; vel.y += rnd() * 1.2; vel.z += (rnd() - 0.5) * 1.2;
				const quat = this.facing(w).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler((rnd() - 0.5) * 0.5, side < 0 ? Math.PI : 0, (rnd() - 0.5) * 1.5)));
				this.rubble.add({ outline: shardOutline(s, rnd), thick: 0.024, look: BOARD, pos: out, quat, vel, spin: { x: (rnd() - 0.5) * 9, y: (rnd() - 0.5) * 9, z: (rnd() - 0.5) * 9 }, density: 750 });
			}
		}
		for (const side of through ? [near, -near] : [near]) {
			const foot = this.place(w, w.alongX ? at.x - w.u0 : at.z - w.u0, -w.y0, side * (w.thick / 2 + (side === near ? 0.22 : 0.55)));
			this.view?.powder(foot, tool === "gun" ? 0.35 : tool === "heavy" ? 1.5 : 0.95, rnd);
		}
		this.world.chips(at, n, tool === "heavy" ? 46 : tool === "gun" ? 9 : 26, tool === "gun" ? 0.8 : 1.3);
		const puffs = tool === "heavy" ? 7 : tool === "bat" ? 4 : 2;
		for (let i = 0; i < puffs; i++) {
			const k = b.cells[Math.floor(rnd() * b.cells.length)]!, p = this.place(w, ((k % w.nu) + 0.5) * w.su, (Math.floor(k / w.nu) + 0.5) * w.sv, near * (w.thick / 2 + 0.05));
			this.world.dust(p, i % 2 ? n : dir, tool === "heavy");
		}
		this.rubble.push(at, dir, 0.7, power * 0.5);
	}

	/** A part that lost its hold tips over in slabs of full thickness, away from who struck it. */
	private topple(b: Broken, dir: THREE.Vector3): void {
		const { rnd } = this, w = b.wall, way = Math.sign(w.alongX ? dir.z : dir.x) || 1, blocks = new Map<string, number[]>();
		const step = b.cells.length > 160 ? 5 : b.cells.length > 40 ? 4 : 3;
		for (const k of b.cells) {
			const j = Math.floor(k / w.nu), id = `${Math.floor(((k % w.nu) + (j % (step * 2) >= step ? 2 : 0)) / step)}|${Math.floor(j / step)}`;
			const list = blocks.get(id);
			if (list) list.push(k); else blocks.set(id, [k]);
		}
		let dust = 0;
		for (const cells of blocks.values()) {
			const is = cells.map((k) => k % w.nu), js = cells.map((k) => Math.floor(k / w.nu)), i0 = Math.min(...is), i1 = Math.max(...is) + 1, j0 = Math.min(...js), j1 = Math.max(...js) + 1;
			const u = ((i0 + i1) / 2) * w.su, v = ((j0 + j1) / 2) * w.sv, spin = 0.7 + rnd() * 0.5, lift = w.y0 + v;
			const p = this.place(w, u, v, 0), vel = w.alongX ? new THREE.Vector3((rnd() - 0.5) * 0.3, 0, way * spin * lift) : new THREE.Vector3(way * spin * lift, 0, (rnd() - 0.5) * 0.3);
			this.rubble.add({
				outline: slabOutline((i1 - i0) * w.su * 0.98, (j1 - j0) * w.sv * 0.98, rnd), thick: w.thick - 0.01, breaksInto: (q, turn, v1) => this.comeApart((i1 - i0) * w.su, (j1 - j0) * w.sv, w.thick, q, turn, v1), look: SLAB, pos: p, quat: this.facing(w), vel,
				spin: w.alongX ? { x: way * spin, y: 0, z: 0 } : { x: 0, y: 0, z: -way * spin }, density: 190,
				onLand: (q, speed) => this.land(q, speed),
			});
			if (dust % 3 === 0 && dust < 18) this.view?.powder(new THREE.Vector3(p.x, 0, p.z).add(w.alongX ? new THREE.Vector3(0, 0, way * lift * 0.7) : new THREE.Vector3(way * lift * 0.7, 0, 0)), 1.7, rnd);
			if (dust++ < 14) this.world.dust(p, new THREE.Vector3(0, -0.4, 0), true);
		}
	}

	/** A partition is two boards on studs. When it lands, the boards crack and come off, and the studs lie bare. */
	private comeApart(wide: number, high: number, thick: number, at: THREE.Vector3, turn: THREE.Quaternion, vel: THREE.Vector3): Piece[] {
		const { rnd } = this, out: Piece[] = [], put = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(turn).add(at);
		const v = () => ({ x: vel.x * 0.5 + (rnd() - 0.5) * 0.7, y: rnd() * 0.5, z: vel.z * 0.5 + (rnd() - 0.5) * 0.7 }), w = () => ({ x: (rnd() - 0.5) * 1.6, y: (rnd() - 0.5) * 1.6, z: (rnd() - 0.5) * 1.6 });
		for (const side of [1, -1]) {
			const quat = side > 0 ? turn.clone() : turn.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI)), z = side * (thick / 2 - 0.013);
			// A crack across the longer way, not in the middle.
			const cut = 0.32 + rnd() * 0.36, tall = high > wide;
			for (const [c, size] of [[(cut - 1) / 2, cut], [cut / 2, 1 - cut]] as const) {
				out.push({ outline: tall ? slabOutline(wide * 0.97, high * size, rnd) : slabOutline(wide * size, high * 0.97, rnd), thick: 0.025, look: BOARD, pos: tall ? put(0, c * high, z) : put(c * wide * side, 0, z), quat: quat.clone(), vel: v(), spin: w(), density: 750 });
			}
			for (let i = 0; i < 2; i++) out.push({ outline: shardOutline(0.07 + rnd() * 0.16, rnd), thick: 0.025, look: BOARD, pos: put((rnd() - 0.5) * wide, (rnd() - 0.5) * high, z * 1.3), quat: quat.clone(), vel: v(), spin: w(), density: 750 });
		}
		const len = high * (0.7 + rnd() * 0.3), half = thick / 2 - 0.045;
		out.push({ outline: [[-0.022, -len / 2], [0.022, -len / 2], [0.022, len / 2], [-0.022, len / 2]], thick: half * 2, look: STUD, pos: put((rnd() - 0.5) * wide * 0.6, 0, 0), quat: turn.clone(), vel: v(), spin: w(), density: 500 });
		return out;
	}

	private land(q: { x: number; y: number; z: number }, speed: number): void {
		const at = new THREE.Vector3(q.x, 0.08, q.z);
		if (speed > 2.2) for (let i = 0; i < 3; i++) this.world.dust(at, new THREE.Vector3(this.rnd() - 0.5, 0.15, this.rnd() - 0.5), true);
		if (this.thuds > 0) return;
		this.thuds = 0.09;
		this.world.sound(at, Math.min(0.7, speed / 8), true);
	}

	dispose(): void { this.view?.dispose(); this.view = null; }
}
