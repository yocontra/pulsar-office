import { resolvePlayerCollision, type AABB } from "../FloorLayout.ts";

export const AGENT_RADIUS = 0.32;
export const MIN_AGENT_SEPARATION = 0.68;
export const AVOID_LOOKAHEAD = 1.6;
export const AVOID_RANGE = 2.4;

export interface CrowdAgent {
	id: string;
	x: number;
	z: number;
	vx: number;
	vz: number;
	/** 1 = moving walker, 0.35 = standing idle, 0 = pinned (seated in chair / meeting) */
	weight: number;
}

function pairAngle(a: string, b: string): number {
	const key = a < b ? `${a}|${b}` : `${b}|${a}`;
	let h = 2166136261;
	for (let i = 0; i < key.length; i++) {
		h ^= key.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return ((h >>> 0) % 360) * (Math.PI / 180);
}

/**
 * Predictive right-hand steering, immediate proximity repulsion, and tight-corridor
 * yielding so moving agents route cleanly around coworkers without deadlocking.
 */
export function steerAroundAgents(
	self: CrowdAgent,
	prefVx: number,
	prefVz: number,
	maxSpeed: number,
	peers: readonly CrowdAgent[],
): { vx: number; vz: number; speedScale: number } {
	const prefSpeed = Math.hypot(prefVx, prefVz);
	if (prefSpeed < 1e-4) return { vx: 0, vz: 0, speedScale: 1 };

	const fx = prefVx / prefSpeed;
	const fz = prefVz / prefSpeed;
	// Right-hand unit vector in Three.js Y-up space.
	const rightX = -fz;
	const rightZ = fx;

	let steerX = 0;
	let steerZ = 0;
	let speedScale = 1;
	const clearance = MIN_AGENT_SEPARATION + 0.22;
	const repulseRange = MIN_AGENT_SEPARATION + 0.28;

	for (const p of peers) {
		if (p.id === self.id) continue;
		const dx = p.x - self.x;
		const dz = p.z - self.z;
		const d = Math.hypot(dx, dz);
		if (d >= AVOID_RANGE) continue;

		const forward = dx * fx + dz * fz;
		const lateral = dx * rightX + dz * rightZ;
		if (forward < -0.25 && d >= MIN_AGENT_SEPARATION) continue;

		// 1. Immediate proximity repulsion
		if (d < repulseRange) {
			const awayX = d > 1e-4 ? -dx / d : rightX;
			const awayZ = d > 1e-4 ? -dz / d : rightZ;
			const strength = ((repulseRange - d) / repulseRange) * maxSpeed * 1.15;
			steerX += awayX * strength;
			steerZ += awayZ * strength;
		}

		// 2. Predictive closest-approach steering
		if (forward > -0.1) {
			const rvx = prefVx - p.vx;
			const rvz = prefVz - p.vz;
			const rv2 = rvx * rvx + rvz * rvz;
			if (rv2 > 1e-4) {
				const rawT = (dx * rvx + dz * rvz) / rv2;
				const tca = Math.max(0, Math.min(AVOID_LOOKAHEAD, rawT));
				const cx = dx - rvx * tca;
				const cz = dz - rvz * tca;
				const cDist = Math.hypot(cx, cz);
				if (cDist < clearance) {
					const pSpeed = Math.hypot(p.vx, p.vz);
					const headingDot = pSpeed > 0.08 ? (fx * p.vx + fz * p.vz) / pSpeed : 0;
					const headOn = headingDot < -0.25;
					const side = headOn || Math.abs(lateral) < 0.14 ? 1 : lateral > 0 ? -1 : 1;
					const urgency = (1 - tca / AVOID_LOOKAHEAD) * (1 - cDist / clearance);
					const push = maxSpeed * 1.35 * urgency;
					steerX += rightX * side * push;
					steerZ += rightZ * side * push;

					if (forward > 0 && forward < 1.1 && Math.abs(lateral) < 0.45) {
						if (headingDot < -0.35 && self.id.localeCompare(p.id) > 0) {
							speedScale = Math.min(speedScale, 0.35);
						} else if (headingDot > 0.5 && pSpeed < prefSpeed) {
							speedScale = Math.min(speedScale, 0.65);
						}
					}
				}
			}
		}
	}

	let vx = prefVx * speedScale + steerX;
	let vz = prefVz * speedScale + steerZ;
	const combined = Math.hypot(vx, vz);
	const cap = Math.min(maxSpeed * 1.08, Math.max(0.15, prefSpeed * speedScale + 0.35));
	if (combined > cap) {
		const s = cap / combined;
		vx *= s;
		vz *= s;
	}
	return { vx, vz, speedScale };
}

/**
 * Hard pairwise circle separation with wall/furniture clamping so agents can never
 * pass through or stand on top of each other, while keeping seated agents pinned.
 */
export function resolveAgentOverlaps(
	agents: CrowdAgent[],
	colliders: readonly AABB[],
	iterations = 3,
): void {
	const count = agents.length;
	for (let iter = 0; iter < iterations; iter++) {
		const moved = new Uint8Array(count);
		for (let i = 0; i < count; i++) {
			const a = agents[i]!;
			for (let j = i + 1; j < count; j++) {
				const b = agents[j]!;
				const totalW = a.weight + b.weight;
				if (totalW <= 0) continue;
				const dx = a.x - b.x;
				const dz = a.z - b.z;
				const dist = Math.hypot(dx, dz);
				if (dist >= MIN_AGENT_SEPARATION) continue;
				let nx: number;
				let nz: number;
				if (dist > 1e-4) {
					nx = dx / dist;
					nz = dz / dist;
				} else {
					const ang = pairAngle(a.id, b.id);
					nx = Math.cos(ang);
					nz = Math.sin(ang);
				}
				const push = MIN_AGENT_SEPARATION - dist + 0.005;
				if (a.weight > 0) {
					const shareA = a.weight / totalW;
					a.x += nx * push * shareA;
					a.z += nz * push * shareA;
					moved[i] = 1;
				}
				if (b.weight > 0) {
					const shareB = b.weight / totalW;
					b.x -= nx * push * shareB;
					b.z -= nz * push * shareB;
					moved[j] = 1;
				}
			}
		}
		for (let i = 0; i < count; i++) {
			if (!moved[i]) continue;
			const a = agents[i]!;
			if (a.weight <= 0) continue;
			const safe = resolvePlayerCollision({ x: a.x, y: 0, z: a.z }, AGENT_RADIUS, colliders);
			a.x = safe.x;
			a.z = safe.z;
		}
	}
}
