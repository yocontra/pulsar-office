import type { AABB, FloorLayout, WallSegment } from "./FloorLayout.ts";
import { CORRIDOR_CEILING_Y, ROOM_CEILING_Y, WALL_THICKNESS } from "./FloorLayout.ts";

/**
 * What is left of every wall. Drawing, collision, bullets, room visibility and light all read this one model, so a hole
 * is a hole for all of them. The engine owns it: a live update replaces the plan every few seconds, and a rebuild makes
 * new meshes, but the damage stays, because it is kept by the place of the wall.
 */

type V3 = { x: number; y: number; z: number };
export interface Room { id: string; minX: number; maxX: number; minZ: number; maxZ: number; ceilingY: number }
export interface Breach { ax: number; az: number; bx: number; bz: number; from: string; to: string }

export const CELL = 0.25;
/** A leaning piece with less than this share of its width on the floor falls. */
const FOOTING = 0.22;

export interface Wall {
	readonly key: string;
	readonly index: number;
	/** The wall runs along x, or along z. */
	readonly alongX: boolean;
	/** Start of the run, floor of the wall, middle of the thickness. */
	readonly u0: number;
	readonly y0: number;
	readonly mid: number;
	readonly length: number;
	readonly height: number;
	readonly thick: number;
	readonly nu: number;
	readonly nv: number;
	readonly su: number;
	readonly sv: number;
	/** 1: the cell is gone. */
	readonly open: Uint8Array;
	/**
	 * 1: concrete stands behind the finish, because no room is on the other side. 2: the beam between two ceilings of different height.
	 * Such a cell loses its finish but stays shut.
	 */
	readonly backed: Uint8Array;
	/** Hits that a cell has taken without breaking. */
	readonly worn: Float32Array;
}

export interface WallHit { wall: Wall; dist: number; u: number; v: number; point: V3; normal: V3; concrete: boolean }
/** A connected piece that came off, as cells of its wall. `fell`: it lost its hold; the others were struck out. */
export interface Broken { wall: Wall; cells: number[]; fell: boolean }

const roomAt = (rooms: readonly Room[], x: number, z: number) => rooms.find((r) => x > r.minX && x < r.maxX && z > r.minZ && z < r.maxZ) ?? null;
/** The rooms of a plan, with the same names as the room graph. */
export const roomsOf = (l: FloorLayout): Room[] => [
	{ id: "corridor", ...pick(l.corridor), ceilingY: CORRIDOR_CEILING_Y }, { id: "lobby", ...pick(l.lobby), ceilingY: l.lobby.ceilingY },
	...l.rooms.map((r) => ({ id: r.id, ...pick(r), ceilingY: ROOM_CEILING_Y })), ...l.conferenceRooms.map((c, i) => ({ id: `conf-${i}`, ...pick(c), ceilingY: c.ceilingY })),
	{ id: "coffee", ...pick(l.coffeeRoom), ceilingY: l.coffeeRoom.ceilingY }, { id: "boss", ...pick(l.bossOffice), ceilingY: l.bossOffice.ceilingY }, { id: "weapons", ...pick(l.weaponsRoom), ceilingY: l.weaponsRoom.ceilingY },
];
export interface ServiceGap extends Room { caps: Array<{ minX: number; maxX: number; minZ: number; maxZ: number; minY: number }> }
/**
 * The space between two rooms that stand back to back: bare slab above and below, no light. Nobody sees it until a wall
 * breaks, and then it leads from room to room. `caps` close its ends where no wall stands.
 */
export function serviceGaps(l: FloorLayout, walls: readonly WallSegment[] = l.walls): ServiceGap[] {
	const rooms = roomsOf(l), out: ServiceGap[] = [], W = WALL_THICKNESS;
	// The caps stay between the two walls. Where a wall goes on past the end, a deeper cap would show in the room.
	/** Height of the wall that closes an end. */
	const wallAt = (x: number, z: number) => Math.max(0, ...walls.filter((w) => (w.baseY ?? 0) === 0 && Math.abs(x - w.cx) < w.width / 2 + 0.01 && Math.abs(z - w.cz) < w.depth / 2 + 0.01).map((w) => w.height));
	for (const a of rooms) for (const b of rooms) for (const alongX of [true, false]) {
		// alongX: b lies behind a in z, so the space between them runs along x.
		const near = alongX ? a.maxZ : a.maxX, far = alongX ? b.minZ : b.minX, from = alongX ? Math.max(a.minX, b.minX) : Math.max(a.minZ, b.minZ), to = alongX ? Math.min(a.maxX, b.maxX) : Math.min(a.maxZ, b.maxZ);
		if (a === b || far - near < 2 * W + 0.2 || far - near > 4 || to - from < 1) continue;
		const r = alongX ? { minX: from, maxX: to, minZ: near + W, maxZ: far - W } : { minX: near + W, maxX: far - W, minZ: from, maxZ: to };
		if (rooms.some((q) => q.minX < r.maxX && q.maxX > r.minX && q.minZ < r.maxZ && q.maxZ > r.minZ)) continue;
		const mid = (near + far) / 2, top = Math.min(a.ceilingY, b.ceilingY), caps = ([[from, -1], [to, 1]] as const).map(([e, s]) => [e, s, alongX ? wallAt(e + s * 0.11, mid) : wallAt(mid, e + s * 0.11)] as const).filter(([, , y]) => y < top - 0.01)
			.map(([e, s, minY]) => { const p = Math.min(e, e + s * 0.2), q = Math.max(e, e + s * 0.2); const n = near + W - 0.02, f = far - W + 0.02; return alongX ? { minX: p, maxX: q, minZ: n, maxZ: f, minY } : { minX: n, maxX: f, minZ: p, maxZ: q, minY }; });
		out.push({ id: `gap-${out.length}`, ...r, ceilingY: Math.min(a.ceilingY, b.ceilingY), caps });
	}
	return out;
}
const pick = (r: { minX: number; maxX: number; minZ: number; maxZ: number }) => ({ minX: r.minX, maxX: r.maxX, minZ: r.minZ, maxZ: r.maxZ });
const keyOf = (w: WallSegment) => `${w.cx.toFixed(2)}|${(w.baseY ?? 0).toFixed(2)}|${w.cz.toFixed(2)}|${w.width.toFixed(2)}x${w.depth.toFixed(2)}`;
/** Fixed noise per cell, so that the same blow leaves the same edge after a rebuild. */
export const cellNoise = (a: number, b: number, c: number) => {
	const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
	return s - Math.floor(s);
};

export class WallDamage {
	walls: Wall[] = [];
	/** Grows with every change. */
	version = 0;
	private readonly kept = new Map<string, { open: Uint8Array; worn: Float32Array }>();

	private rooms: readonly Room[] = [];
	private segments: readonly WallSegment[] = [];

	/** Takes a new plan of the floor and rewrites its walls to what still stands. All that reads the plan then sees the holes. */
	adopt(layout: FloorLayout): void {
		this.setPlan(layout.walls, [...roomsOf(layout), ...serviceGaps(layout)]);
		this.apply(layout);
	}

	/** After each change. The lists are replaced, never changed in place. */
	apply(layout: FloorLayout): void {
		const hurt = this.walls.filter((w) => this.damaged(w));
		if (!hurt.length && layout.walls === this.segments) return;
		layout.walls = this.walls.flatMap((w, i): WallSegment[] => {
			const s = this.segments[i]!;
			if (!hurt.includes(w)) return [s];
			return this.boxes(w).map((b) => ({ cx: (b.minX + b.maxX) / 2, cz: (b.minZ + b.maxZ) / 2, width: b.maxX - b.minX, depth: b.maxZ - b.minZ, height: b.maxY - b.minY, baseY: b.minY, kind: s.kind }));
		});
		layout.colliders = [...layout.colliders.filter((c) => !c.label?.startsWith("wall-")), ...this.colliders()];
	}

	/** Collision of all walls. A wall without damage gives the same box each time, so that physics keeps it. */
	colliders(): AABB[] {
		return this.walls.flatMap((w, i) => {
			if (this.damaged(w)) {
				let c = this.torn.get(w.key);
				if (!c) this.torn.set(w.key, (c = this.boxes(w).filter((b) => b.minY < 2.3).map((b) => ({ ...b, label: `wall-${this.segments[i]!.kind}` }))));
				return c;
			}
			if (w.y0 > 0) return [];
			const s = this.segments[i]!;
			let c = this.whole.get(w.key);
			if (!c) this.whole.set(w.key, (c = { minX: s.cx - s.width / 2, maxX: s.cx + s.width / 2, minZ: s.cz - s.depth / 2, maxZ: s.cz + s.depth / 2, label: `wall-${s.kind}` }));
			return [c];
		});
	}
	private readonly whole = new Map<string, AABB>();
	/** Kept until the next blow against that wall. */
	private readonly torn = new Map<string, AABB[]>();

	/** Openings between two rooms, for the choice of what to draw. */
	openings(): Breach[] {
		const at = (w: Wall, u: number, side: number) => roomAt(this.rooms, w.alongX ? u : w.mid + side * (w.thick / 2 + 0.12), w.alongX ? w.mid + side * (w.thick / 2 + 0.12) : u);
		return this.walls.filter((w) => w.y0 === 0 && this.damaged(w)).flatMap((w) => this.breaches(w).flatMap(({ from, to }): Breach[] => {
			const out: Breach[] = [];
			// A long opening can pass more than one room.
			for (let u = from; u < to - 1e-3; u += w.su) {
				const a = at(w, u + w.su / 2, -1)?.id, b = at(w, u + w.su / 2, 1)?.id, last = out.at(-1), end = u + w.su;
				if (!a || !b || a === b) continue;
				if (last && last.from === a && last.to === b) { if (w.alongX) last.bx = end; else last.bz = end; continue; }
				out.push(w.alongX ? { ax: u, az: w.mid, bx: end, bz: w.mid, from: a, to: b } : { ax: w.mid, az: u, bx: w.mid, bz: end, from: a, to: b });
			}
			return out;
		}));
	}

	/** Call for every new plan. Damage of a wall that is still in the plan comes back. */
	setPlan(segments: readonly WallSegment[], rooms: readonly Room[]): void {
		this.rooms = rooms;
		this.segments = segments;
		this.walls = segments.map((s, index) => {
			const key = keyOf(s), alongX = s.width >= s.depth;
			const length = alongX ? s.width : s.depth, thick = alongX ? s.depth : s.width, y0 = s.baseY ?? 0;
			const nu = Math.max(1, Math.round(length / CELL)), nv = Math.max(1, Math.round(s.height / CELL));
			const u0 = (alongX ? s.cx : s.cz) - length / 2, mid = alongX ? s.cz : s.cx, su = length / nu;
			let saved = this.kept.get(key);
			if (!saved || saved.open.length !== nu * nv) this.kept.set(key, (saved = { open: new Uint8Array(nu * nv), worn: new Float32Array(nu * nv) }));
			const backed = new Uint8Array(nu * nv), off = thick / 2 + 0.12;
			for (let i = 0; i < nu; i++) {
				const u = u0 + (i + 0.5) * su;
				const a = alongX ? roomAt(rooms, u, mid - off) : roomAt(rooms, mid - off, u), b = alongX ? roomAt(rooms, u, mid + off) : roomAt(rooms, mid + off, u);
				const top = a && b ? Math.min(a.ceilingY, b.ceilingY) : 0;
				for (let j = 0; j < nv; j++) backed[j * nu + i] = !top ? 1 : y0 + (j + 0.5) * (s.height / nv) > top ? 2 : 0;
			}
			return { key, index, alongX, u0, y0, mid, length, height: s.height, thick, nu, nv, su, sv: s.height / nv, open: saved.open, backed, worn: saved.worn };
		});
		this.version++;
	}

	damaged(w: Wall): boolean { return w.open.includes(1); }

	/** The first wall that still stands on the way. Through a hole the ray goes on to the next wall. */
	raycast(o: V3, d: V3, max: number): WallHit | null {
		let best: WallHit | null = null;
		for (const w of this.walls) {
			const hit = this.rayWall(w, o, d, best?.dist ?? max);
			if (hit) best = hit;
		}
		return best;
	}

	private rayWall(w: Wall, o: V3, d: V3, max: number): WallHit | null {
		const ou = w.alongX ? o.x : o.z, on = w.alongX ? o.z : o.x, du = w.alongX ? d.x : d.z, dn = w.alongX ? d.z : d.x;
		const lo = [w.u0, w.y0, w.mid - w.thick / 2], hi = [w.u0 + w.length, w.y0 + w.height, w.mid + w.thick / 2];
		const op = [ou, o.y, on], dp = [du, d.y, dn];
		let near = 0, far = max, axis = -1;
		for (let i = 0; i < 3; i++) {
			const inv = 1 / (Math.abs(dp[i]!) < 1e-7 ? 1e-7 : dp[i]!);
			const a = (lo[i]! - op[i]!) * inv, b = (hi[i]! - op[i]!) * inv, t0 = Math.min(a, b), t1 = Math.max(a, b);
			if (t0 > near) { near = t0; axis = i; }
			far = Math.min(far, t1);
		}
		if (near >= far) return null;
		// Cell by cell through the thickness.
		let i = Math.floor((ou + du * (near + 1e-6) - w.u0) / w.su), j = Math.floor((o.y + d.y * (near + 1e-6) - w.y0) / w.sv), t = near;
		i = Math.min(w.nu - 1, Math.max(0, i)); j = Math.min(w.nv - 1, Math.max(0, j));
		const si = du > 0 ? 1 : -1, sj = d.y > 0 ? 1 : -1;
		while (i >= 0 && j >= 0 && i < w.nu && j < w.nv && t < far) {
			const k = j * w.nu + i, gone = w.open[k] === 1;
			// Bare concrete stands a little behind the lost finish.
			if (!gone || w.backed[k]) {
				const at = Math.max(t, 0), n = [0, 0, 0];
				if (axis >= 0) n[axis] = dp[axis]! > 0 ? -1 : 1;
				const normal = w.alongX ? { x: n[0]!, y: n[1]!, z: n[2]! } : { x: n[2]!, y: n[1]!, z: n[0]! };
				return { wall: w, dist: at, u: ou + du * at - w.u0, v: o.y + d.y * at - w.y0, point: { x: o.x + d.x * at, y: o.y + d.y * at, z: o.z + d.z * at }, normal, concrete: gone };
			}
			const tu = Math.abs(du) < 1e-7 ? Infinity : (w.u0 + (i + (si > 0 ? 1 : 0)) * w.su - ou) / du;
			const tv = Math.abs(d.y) < 1e-7 ? Infinity : (w.y0 + (j + (sj > 0 ? 1 : 0)) * w.sv - o.y) / d.y;
			if (tu < tv) { t = tu; i += si; axis = 0; } else { t = tv; j += sj; axis = 1; }
		}
		return null;
	}

	/**
	 * A blow at u, v. Cells within the radius go; the edge is uneven, and cells near it wear and go with the next blow.
	 * Then all that has lost its hold falls. Returns the pieces, or nothing when the wall only took a mark.
	 */
	strike(w: Wall, u: number, v: number, radius: number, force = 1): Broken[] {
		const out: number[] = [];
		const r = radius + CELL * 1.2;
		for (let j = Math.max(0, Math.floor((v - r) / w.sv)); j < w.nv && j * w.sv < v + r; j++) {
			for (let i = Math.max(0, Math.floor((u - r) / w.su)); i < w.nu && i * w.su < u + r; i++) {
				const k = j * w.nu + i;
				if (w.open[k]) continue;
				const dist = Math.hypot((i + 0.5) * w.su - u, (j + 0.5) * w.sv - v);
				const reach = radius * (0.72 + 0.56 * cellNoise(i, j, w.index));
				if (dist > r) continue;
				w.worn[k] = w.worn[k]! + force * Math.max(0, 1 - Math.max(0, dist - reach) / (CELL * 1.2));
				if (w.worn[k]! >= 1) out.push(k);
			}
		}
		if (!out.length) return [];
		for (const k of out) w.open[k] = 1;
		this.torn.delete(w.key);
		this.version++;
		return [{ wall: w, cells: out, fell: false }, ...this.collapse()];
	}

	/** Standing pieces that nothing holds any more. Repeats, because a fallen wall can take the hold of the lintel beside it. */
	private collapse(): Broken[] {
		const fallen: Broken[] = [];
		for (let again = true; again; ) {
			again = false;
			for (const w of this.walls) {
				if (!this.damaged(w) && w.y0 === 0) continue;
				for (const part of this.parts(w)) {
					if (this.held(w, part)) continue;
					for (const k of part) w.open[k] = 1;
					this.torn.delete(w.key);
					fallen.push({ wall: w, cells: part, fell: true });
					again = true;
				}
			}
		}
		return fallen;
	}

	private parts(w: Wall): number[][] {
		const seen = new Uint8Array(w.open.length), out: number[][] = [];
		for (let s = 0; s < seen.length; s++) {
			if (seen[s] || w.open[s] || w.backed[s] === 2) continue;
			const part = [s];
			seen[s] = 1;
			for (let q = 0; q < part.length; q++) {
				const k = part[q]!, i = k % w.nu;
				for (const n of [i > 0 ? k - 1 : -1, i < w.nu - 1 ? k + 1 : -1, k - w.nu, k + w.nu]) {
					if (n < 0 || n >= seen.length || seen[n] || w.open[n] || w.backed[n] === 2) continue;
					seen[n] = 1;
					part.push(n);
				}
			}
			out.push(part);
		}
		return out;
	}

	private held(w: Wall, part: readonly number[]): boolean {
		// The finish on concrete is glued all over.
		if (part.some((k) => w.backed[k] === 1)) return true;
		let foot = 0, minI = w.nu, maxI = 0, left = false, right = false;
		for (const k of part) {
			const i = k % w.nu, j = Math.floor(k / w.nu);
			minI = Math.min(minI, i); maxI = Math.max(maxI, i);
			if (j === 0 && w.y0 === 0) foot++;
			// The ends hold on to the wall beside them.
			const y = w.y0 + (j + 0.5) * w.sv;
			if (i === 0 && !left) left = this.solidAt(w, w.u0 - 0.06, y);
			if (i === w.nu - 1 && !right) right = this.solidAt(w, w.u0 + w.length + 0.06, y);
		}
		if (w.y0 > 0) return left && right;
		// Side walls keep a narrow piece up. A wide one needs at least a corner on the floor.
		if (left || right) return foot > 0 || (left && right && (maxI - minI + 1) * w.su < 1.3);
		return foot >= Math.max(1, (maxI - minI + 1) * FOOTING);
	}

	/** Does another wall stand at the end of this one? */
	private solidAt(self: Wall, u: number, y: number): boolean {
		const x = self.alongX ? u : self.mid, z = self.alongX ? self.mid : u;
		for (const w of this.walls) {
			if (w === self) continue;
			const a = (w.alongX ? x : z) - w.u0, n = Math.abs((w.alongX ? z : x) - w.mid);
			if (a < -0.02 || a > w.length + 0.02 || n > w.thick / 2 + 0.02 || y < w.y0 || y > w.y0 + w.height) continue;
			const i = Math.min(w.nu - 1, Math.max(0, Math.floor(a / w.su))), j = Math.min(w.nv - 1, Math.floor((y - w.y0) / w.sv));
			if (!w.open[j * w.nu + i] || w.backed[j * w.nu + i]) return true;
		}
		return false;
	}

	/** The standing part as few boxes. `what`: all that blocks (with concrete), or only cells of one kind. */
	boxes(w: Wall): Array<Required<Omit<AABB, "label">>> {
		const used = new Uint8Array(w.open.length), out: Array<Required<Omit<AABB, "label">>> = [];
		const solid = (k: number) => !used[k] && (!w.open[k] || w.backed[k]! > 0);
		for (let i = 0; i < w.nu; i++) for (let j = 0; j < w.nv; j++) {
			if (!solid(j * w.nu + i)) continue;
			// Tall first, then wide: columns from floor to ceiling are what most of a wall is.
			let h = 1, l = 1;
			while (j + h < w.nv && solid((j + h) * w.nu + i)) h++;
			wide: while (i + l < w.nu) {
				for (let q = 0; q < h; q++) if (!solid((j + q) * w.nu + i + l)) break wide;
				l++;
			}
			for (let q = 0; q < h; q++) for (let p = 0; p < l; p++) used[(j + q) * w.nu + i + p] = 1;
			const a = w.u0 + i * w.su, b = a + l * w.su, n0 = w.mid - w.thick / 2, n1 = w.mid + w.thick / 2;
			const minY = w.y0 + j * w.sv, maxY = minY + h * w.sv;
			out.push(w.alongX ? { minX: a, maxX: b, minZ: n0, maxZ: n1, minY, maxY } : { minX: n0, maxX: n1, minZ: a, maxZ: b, minY, maxY });
		}
		return out;
	}

	/** Openings that one can look through, as runs along the wall. */
	breaches(w: Wall): Array<{ from: number; to: number }> {
		const out: Array<{ from: number; to: number }> = [];
		for (let i = 0; i < w.nu; i++) {
			let see = false;
			for (let j = 0; j < w.nv && !see; j++) see = w.open[j * w.nu + i] === 1 && !w.backed[j * w.nu + i];
			if (!see) continue;
			const last = out.at(-1), from = w.u0 + i * w.su, to = from + w.su;
			if (last && last.to > from - 1e-4) last.to = to; else out.push({ from, to });
		}
		return out;
	}
}
