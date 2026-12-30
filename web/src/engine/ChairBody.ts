import { resolvePlayerCollision, type AABB } from "./FloorLayout.ts";

/** A part of a chair or a table: a box, or an upright disc when r is set. In metres, in the frame of its owner. */
export interface Solid { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number; r?: number }

const box = (minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number): Solid => ({ minX, maxX, minY, maxY, minZ, maxZ });
const disc = (r: number, minY: number, maxY: number): Solid => ({ minX: -r, maxX: r, minY, maxY, minZ: -r, maxZ: r, r });

/** Parts of office-chair.glb, measured on the mesh. +Z is the direction in which the person looks. */
export const CHAIR_SOLIDS: readonly Solid[] = [
	box(-0.235, 0.235, 0.36, 0.485, -0.21, 0.235),
	box(-0.215, 0.215, 0.485, 0.72, -0.285, -0.175),
	box(-0.21, 0.21, 0.72, 0.955, -0.3, -0.21),
	box(-0.29, -0.23, 0.38, 0.67, -0.1, 0.14),
	box(0.23, 0.29, 0.38, 0.67, -0.1, 0.14),
	disc(0.28, 0, 0.09),
	disc(0.045, 0.09, 0.36),
];

/** A chair on castors: it rolls and turns on the floor and does not fall over. */
export interface ChairBody {
	key: string;
	x: number; z: number; yaw: number;
	/** m/s and rad/s. */
	vx: number; vz: number; spin: number;
	/** Somebody sits on it, or it belongs to a meeting table: it does not move. */
	fixed: boolean;
	/** The ragdoll that moves it in this frame. */
	driver: object | null;
}
/** 1/kg and 1/(kg m2) of a 14 kg swivel chair. */
export const CHAIR_INV_MASS = 1 / 14;
export const CHAIR_INV_INERTIA = 1 / 0.75;
/** Room that the chair keeps to walls and desks. */
const CLEAR = 0.27;

export const makeChair = (key: string, x: number, z: number, yaw: number, fixed = false): ChairBody =>
	({ key, x, z, yaw, vx: 0, vz: 0, spin: 0, fixed, driver: null });

export const chairMoves = (c: ChairBody) => !c.fixed && (c.vx * c.vx + c.vz * c.vz > 4e-4 || Math.abs(c.spin) > 0.03);

/**
 * The shove that a falling person gives the chair: back from the desk, and to the side that the body does not take.
 * deskYaw is the direction from the chair to the desk.
 */
export function pushChair(c: ChairBody, blow: { x: number; z: number }, deskYaw: number, side: number, hard: boolean): void {
	const bx = -Math.sin(deskYaw), bz = -Math.cos(deskYaw);
	const across = blow.x * bz - blow.z * bx;
	const s = Math.abs(across) > 0.25 ? -Math.sign(across) : side;
	const v = hard ? 2.5 : 2.1;
	c.vx = (bx + bz * s * 0.35) * v;
	c.vz = (bz - bx * s * 0.35) * v;
	c.spin = s * 1.2;
}

/** One step of free rolling. Castors on carpet lose speed fast. */
export function rollChair(c: ChairBody, dt: number, colliders: readonly AABB[] | null, others: Iterable<ChairBody> = []): void {
	if (c.fixed) return;
	const x0 = c.x, z0 = c.z;
	c.x += c.vx * dt;
	c.z += c.vz * dt;
	c.yaw += c.spin * dt;
	for (const o of others) {
		if (o === c) continue;
		const dx = c.x - o.x, dz = c.z - o.z, d = Math.hypot(dx, dz);
		if (d >= 0.56 || d < 1e-4) continue;
		const push = (0.56 - d) / d, mine = o.fixed ? 1 : 0.5;
		c.x += dx * push * mine; c.z += dz * push * mine;
		if (!o.fixed) { o.x -= dx * push * 0.5; o.z -= dz * push * 0.5; }
	}
	if (colliders) {
		const near = colliders.filter((b) => c.x > b.minX - 1 && c.x < b.maxX + 1 && c.z > b.minZ - 1 && c.z < b.maxZ + 1);
		const safe = resolvePlayerCollision({ x: c.x, y: 0, z: c.z }, CLEAR, near);
		c.x = safe.x; c.z = safe.z;
	}
	const drag = Math.exp(-dt * 2.8);
	c.vx = ((c.x - x0) / dt) * drag;
	c.vz = ((c.z - z0) / dt) * drag;
	c.spin *= Math.exp(-dt * 3.4);
}

/** The parts of a desk or table. Legs go under the top and heads rest on it, but nothing goes through it. */
export function tableSolids(b: AABB): Solid[] {
	const desk = (b.label ?? "").startsWith("desk-") && b.maxX - b.minX > 2.5;
	// The collider of a desk is a little larger than the desk.
	const e = desk ? 0.054 : 0;
	const out = [box(b.minX + e, b.maxX - e, 0.695, 0.745, b.minZ + e, b.maxZ - e)];
	if (!desk) return out;
	const x = (b.minX + b.maxX) / 2, z = (b.minZ + b.maxZ) / 2;
	const at = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => out.push(box(x + x0, x + x1, y0, y1, z + z0, z + z1));
	for (const s of [-1, 1]) {
		// Drawers, then the panels under the top, then the legs.
		at(-0.21, 0.21, 0.4, 0.7, s < 0 ? -1.31 : 0.8, s < 0 ? -0.8 : 1.31);
		at(s < 0 ? -1.31 : 0.8, s < 0 ? -0.8 : 1.31, 0.4, 0.7, -0.21, 0.21);
		for (const t of [-1, 1]) at(s * 1.185 - 0.065, s * 1.185 + 0.065, 0.05, 0.7, t * 1.185 - 0.065, t * 1.185 + 0.065);
	}
	at(-0.72, 0.72, 0.31, 0.69, -0.72, 0.72);
	at(-0.21, 0.21, 0, 0.7, -0.21, 0.21);
	return out;
}

/** Contact normal and depth of the last hit from touch(). */
export const contact = { nx: 0, ny: 0, nz: 0, depth: 0 };

/** Depth of a sphere in a solid, in the frame of the solid. Returns false when they do not touch. */
export function touch(s: Solid, x: number, y: number, z: number, r: number): boolean {
	if (y > s.maxY + r || y < s.minY - r || x > s.maxX + r || x < s.minX - r || z > s.maxZ + r || z < s.minZ - r) return false;
	let qx: number, qz: number, inside: boolean;
	const qy = Math.max(s.minY, Math.min(s.maxY, y));
	const flat = s.r === undefined ? 0 : Math.hypot(x, z);
	if (s.r === undefined) {
		qx = Math.max(s.minX, Math.min(s.maxX, x));
		qz = Math.max(s.minZ, Math.min(s.maxZ, z));
		inside = qx === x && qz === z && qy === y;
	} else {
		const k = flat > s.r ? s.r / flat : 1;
		qx = x * k; qz = z * k;
		inside = k === 1 && qy === y;
	}
	if (!inside) {
		const dx = x - qx, dy = y - qy, dz = z - qz, d = Math.hypot(dx, dy, dz);
		if (d >= r || d < 1e-7) return false;
		contact.nx = dx / d; contact.ny = dy / d; contact.nz = dz / d;
		contact.depth = r - d;
		return true;
	}
	// The centre is in the solid: leave by the nearest face.
	const up = s.maxY - y, down = y - s.minY;
	let best = up;
	contact.nx = contact.nz = 0; contact.ny = 1;
	if (down < best && s.minY > 0.05) { best = down; contact.ny = -1; }
	if (s.r !== undefined) {
		if (s.r - flat < best && flat > 1e-4) { best = s.r - flat; contact.ny = 0; contact.nx = x / flat; contact.nz = z / flat; }
	} else {
		for (const [d, nx, nz] of [[s.maxX - x, 1, 0], [x - s.minX, -1, 0], [s.maxZ - z, 0, 1], [z - s.minZ, 0, -1]] as const) {
			if (d < best) { best = d; contact.ny = 0; contact.nx = nx; contact.nz = nz; }
		}
	}
	contact.depth = best + r;
	return true;
}
