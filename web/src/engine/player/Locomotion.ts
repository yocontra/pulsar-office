import { type AABB, resolvePlayerCollision } from "../FloorLayout.ts";

export const WALK_SPEED = 3.4;
export const SPRINT_SPEED = 7.0;
export const CROUCH_SPEED = 1.7;

/** Ground response in 1/s. A sprint builds up slower than a walk; a stop is quicker than any start. */
const WALK_RESPONSE = 12;
const SPRINT_RESPONSE = 7.5;
const STOP_RESPONSE = 10;
/** Constant shoe friction in m/s^2: it makes a stop finish instead of creeping towards zero. */
const STOP_FRICTION = 9;
const AIR_RESPONSE = 2.2;
/** Longest move between two collision tests; far below the player radius, so no wall can be skipped. */
const MAX_STEP = 0.1;

export interface MoveIntent {
	/** Local input, each -1..1, already limited to unit length. */
	forward: number;
	right: number;
	yaw: number;
	sprint: boolean;
	crouch: boolean;
	grounded: boolean;
}

export interface LocomotionState { x: number; z: number; vx: number; vz: number }

/** Sprint needs clear forward input: no sprint on the spot, sideways, or backwards. */
export const canSprint = (i: Pick<MoveIntent, "forward" | "sprint" | "crouch">): boolean =>
	i.sprint && !i.crouch && i.forward > 0.35;

export function targetSpeed(i: MoveIntent): number {
	if (canSprint(i)) return SPRINT_SPEED;
	const base = i.crouch ? CROUCH_SPEED : WALK_SPEED;
	const mag = Math.hypot(i.forward, i.right) || 1;
	// People are slower backwards (0.76) and a little slower sideways (0.92).
	const f = i.forward / mag, r = i.right / mag;
	return base * Math.hypot(f * (f < 0 ? 0.76 : 1), r * 0.92);
}

const penetrates = (x: number, z: number, radius: number, colliders: readonly AABB[]): boolean => {
	const r = radius - 0.01;
	for (const b of colliders) {
		const dx = x - Math.max(b.minX, Math.min(x, b.maxX));
		const dz = z - Math.max(b.minZ, Math.min(z, b.maxZ));
		if (dx * dx + dz * dz < r * r) return true;
	}
	return false;
};

/**
 * Advance the body by dt. Between contacts the motion is the exact integral of its equation, so the
 * path is the same at every frame rate. Returns the distance really covered on the floor.
 */
export function stepLocomotion(s: LocomotionState, i: MoveIntent, dt: number, radius: number, colliders: readonly AABB[]): number {
	const mag = Math.hypot(i.forward, i.right);
	const moving = mag > 0.01;
	const speed = moving ? targetSpeed(i) : 0;
	const sin = Math.sin(i.yaw), cos = Math.cos(i.yaw);
	const tx = (-sin * i.forward + cos * i.right) * speed;
	const tz = (-cos * i.forward - sin * i.right) * speed;
	const fastest = Math.max(Math.hypot(s.vx, s.vz), Math.hypot(tx, tz));
	const n = Math.max(1, Math.ceil((fastest * dt) / MAX_STEP));
	const h = dt / n;
	let travelled = 0;
	for (let k = 0; k < n; k++) {
		let nx = s.x, nz = s.z;
		if (moving || !i.grounded) {
			const rate = !i.grounded ? AIR_RESPONSE : canSprint(i) ? SPRINT_RESPONSE : WALK_RESPONSE;
			// Without input in the air, momentum is kept.
			const gx = moving ? tx : s.vx, gz = moving ? tz : s.vz;
			const e = Math.exp(-rate * h), a = (1 - e) / rate;
			nx += gx * h + (s.vx - gx) * a;
			nz += gz * h + (s.vz - gz) * a;
			s.vx = gx + (s.vx - gx) * e;
			s.vz = gz + (s.vz - gz) * e;
		} else {
			const v = Math.hypot(s.vx, s.vz);
			if (v > 0) {
				// dv/dt = -k v - c along the direction of travel, exact up to the moment of rest.
				const c = STOP_FRICTION / STOP_RESPONSE;
				const t = Math.min(h, Math.log(1 + v / c) / STOP_RESPONSE);
				const e = Math.exp(-STOP_RESPONSE * t);
				const d = ((v + c) * (1 - e)) / STOP_RESPONSE - c * t;
				const v1 = t < h ? 0 : (v + c) * e - c;
				nx += (s.vx / v) * d;
				nz += (s.vz / v) * d;
				s.vx *= v1 / v;
				s.vz *= v1 / v;
			}
		}
		const r = resolvePlayerCollision({ x: nx, y: 0, z: nz }, radius, colliders);
		const px = r.x - nx, pz = r.z - nz, push = Math.hypot(px, pz);
		if (push > 1e-6) {
			// Slide: only the part of the velocity that points into the surface is lost.
			const ux = px / push, uz = pz / push, into = s.vx * ux + s.vz * uz;
			if (into < 0) { s.vx -= ux * into; s.vz -= uz * into; }
			// Wedged between two boxes: stay where the body last fitted.
			if (penetrates(r.x, r.z, radius, colliders) && !penetrates(s.x, s.z, radius, colliders)) {
				s.vx = 0; s.vz = 0;
				break;
			}
		}
		travelled += Math.hypot(r.x - s.x, r.z - s.z);
		s.x = r.x;
		s.z = r.z;
	}
	return travelled;
}
