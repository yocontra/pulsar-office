import { clamp } from "./math.ts";

/**
 * A hand as one continuous skin. The fingers close until they touch the real cross-section of the handle,
 * so every grip has contact and no finger hangs in the air. Built once per grip when the assets load.
 *
 * Right hand space: origin at the wrist, -Z to the fingertips, palm faces -Y, thumb on the -X side.
 */

export type Grip = "relaxed" | "bat" | "saw" | "gun" | "support" | "magazine" | "slide";

/** Cross-section of a handle that runs along X: half thickness (off the palm), half depth (towards the fingers), corner. */
interface Handle { hy: number; hz: number; r: number; z?: number }
const HANDLES: Record<Exclude<Grip, "relaxed">, Handle> = {
	bat: { hy: 0.0158, hz: 0.0158, r: 0.0158, z: -0.076 },
	saw: { hy: 0.0132, hz: 0.0108, r: 0.009, z: -0.078 },
	gun: { hy: 0.023, hz: 0.025, r: 0.009, z: -0.0745 },
	support: { hy: 0.036, hz: 0.040, r: 0.03, z: -0.088 },
	magazine: { hy: 0.0125, hz: 0.018, r: 0.004, z: -0.08 },
	slide: { hy: 0.022, hz: 0.022, r: 0.006, z: -0.08 },
};
const PALM = 0.0135;

/** Centre of the held handle in right hand space. */
export function handleCentre(grip: Grip): [number, number, number] {
	if (grip === "relaxed") return [0, -0.03, -0.085];
	const h = HANDLES[grip];
	return [0, -(PALM + h.hy), h.z!];
}

export function handleDistance(grip: Grip, y: number, z: number): number {
	if (grip === "relaxed") return 1;
	const h = HANDLES[grip];
	const qy = Math.abs(y + PALM + h.hy) - h.hy + h.r, qz = Math.abs(z - h.z!) - h.hz + h.r;
	return Math.hypot(Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qy, qz), 0) - h.r;
}

/** Tapered bone. */
export interface Bone { ax: number; ay: number; az: number; bx: number; by: number; bz: number; ra: number; rb: number }
interface Finger { bones: Bone[]; angles: number[]; thumb: boolean; cx: number; cy: number; cz: number; reach: number }

/** With a bounding sphere, so that the distance field can skip fingers that are far away. */
function bounded(bones: Bone[], angles: number[], thumb: boolean): Finger {
	const m = bones[1]!, cx = (m.ax + m.bx) / 2, cy = (m.ay + m.by) / 2, cz = (m.az + m.bz) / 2;
	const reach = Math.max(...bones.flatMap((b) => [Math.hypot(b.ax - cx, b.ay - cy, b.az - cz) + b.ra, Math.hypot(b.bx - cx, b.by - cy, b.bz - cz) + b.rb]));
	return { bones, angles, thumb, cx, cy, cz, reach };
}

const DEG = Math.PI / 180;
const DIGITS = [
	{ x: -0.0285, y: 0.0005, z: -0.0915, len: [0.042, 0.0255, 0.0195], r: [0.0101, 0.0089, 0.0082, 0.0066], spread: -0.05 },
	{ x: -0.0085, y: 0.003, z: -0.0955, len: [0.046, 0.029, 0.0205], r: [0.0103, 0.0091, 0.0084, 0.0067], spread: -0.01 },
	{ x: 0.0115, y: 0.0015, z: -0.0905, len: [0.0425, 0.027, 0.0205], r: [0.0098, 0.0087, 0.008, 0.0064], spread: 0.03 },
	{ x: 0.0295, y: -0.003, z: -0.081, len: [0.034, 0.0205, 0.0185], r: [0.0087, 0.0077, 0.0071, 0.0058], spread: 0.075 },
];
const LIMITS = [96, 112, 72];
/** How far a fingertip bends back when it presses on something, in degrees. */
const FLAT = 16;

/** Joint angles of one digit: 0 points along -Z, 90 straight down from the palm. */
function closeFinger(grip: Grip, d: (typeof DIGITS)[number], index: number): Finger {
	const bones: Bone[] = [], angles: number[] = [];
	let y = d.y, z = d.z, x = d.x, a = -14;
	const fixed = grip === "relaxed" ? [20 + index * 5, 52 + index * 7, 78 + index * 8] : grip === "gun" && index === 0 ? [17, 60, 94] : null;
	for (let i = 0; i < 3; i++) {
		const L = d.len[i]!, r0 = d.r[i]!, r1 = d.r[i + 1]!;
		if (fixed) a = fixed[i]!;
		else {
			const from = a, to = i === 0 ? LIMITS[0]! : a + LIMITS[i]!;
			for (let t = from + (i === 0 ? 0 : i === 1 ? 4 : -FLAT); t <= to; t += 1) {
				let free = 1;
				for (let k = 2; k <= 6; k++) {
					const u = k / 6, s = Math.sin(t * DEG) * L * u, c = Math.cos(t * DEG) * L * u;
					free = Math.min(free, handleDistance(grip, y - s, z - c) - (r0 + (r1 - r0) * u));
				}
				if (i === 1) {
					// The pad of the fingertip lands flat: the middle joint stops when the tip, bent slightly back, touches.
					const ex = y - Math.sin(t * DEG) * L, ez = z - Math.cos(t * DEG) * L, T = d.len[2]!;
					for (let k = 1; k <= 6; k++) {
						const u = k / 6, b = (t - FLAT) * DEG;
						free = Math.min(free, handleDistance(grip, ex - Math.sin(b) * T * u, ez - Math.cos(b) * T * u) - (r1 + (d.r[3]! - r1) * u));
					}
				}
				a = t;
				// The skin gives by half a millimetre.
				if (free < -0.0005) break;
			}
		}
		const s = Math.sin(a * DEG) * L, c = Math.cos(a * DEG) * L, side = d.spread * L * Math.max(0.15, Math.cos(a * DEG));
		bones.push({ ax: x, ay: y, az: z, bx: x + side, by: y - s, bz: z - c, ra: r0, rb: r1 });
		angles.push(a * DEG);
		x += side; y -= s; z -= c;
	}
	return bounded(bones, angles, false);
}

/** The thumb goes down behind the handle and closes from the other side: 0 points down, 90 forward, 180 up. */
function closeThumb(grip: Grip): Finger {
	const len = [0.043, 0.032, 0.0245], r = [0.0135, 0.0112, 0.0102, 0.0078];
	const side = grip === "relaxed" ? [-0.55, -0.3, -0.1] : [-0.34, -0.16, -0.05];
	const fixed = grip === "relaxed" ? [58, 74, 86] : null;
	const bones: Bone[] = [], angles: number[] = [];
	let x = -0.0195, y = -0.0065, z = -0.021, b = 0;
	for (let i = 0; i < 3; i++) {
		const L = len[i]!, sx = side[i]! * L, flat = Math.sqrt(L * L - sx * sx);
		const hits = (t: number): boolean => {
			for (let k = 2; k <= 6; k++) {
				const u = k / 6, rr = r[i]! + (r[i + 1]! - r[i]!) * u;
				if (handleDistance(grip, y - Math.cos(t * DEG) * flat * u, z - Math.sin(t * DEG) * flat * u) - rr < -0.0006) return true;
			}
			return false;
		};
		if (fixed) b = fixed[i]!;
		else {
			let t = i === 0 ? 62 : b - 6;
			if (hits(t)) while (t > -35 && hits(t)) t--;
			else while (t < (i === 0 ? 62 : b + 78) && !hits(t + 1)) t++;
			b = t;
		}
		const dy = -Math.cos(b * DEG) * flat, dz = -Math.sin(b * DEG) * flat;
		bones.push({ ax: x, ay: y, az: z, bx: x + sx, by: y + dy, bz: z + dz, ra: r[i]!, rb: r[i + 1]! });
		angles.push(b * DEG);
		x += sx; y += dy; z += dz;
	}
	return bounded(bones, angles, true);
}

export const closeHand = (grip: Grip): Finger[] => [closeThumb(grip), ...DIGITS.map((d, i) => closeFinger(grip, d, i))];

const bone = (b: Bone, x: number, y: number, z: number): number => {
	const dx = b.bx - b.ax, dy = b.by - b.ay, dz = b.bz - b.az, px = x - b.ax, py = y - b.ay, pz = z - b.az;
	const t = clamp((px * dx + py * dy + pz * dz) / (dx * dx + dy * dy + dz * dz), 0, 1);
	return Math.sqrt((px - dx * t) ** 2 + (py - dy * t) ** 2 + (pz - dz * t) ** 2) - (b.ra + (b.rb - b.ra) * t);
};
const smin = (a: number, b: number, k: number): number => {
	const h = Math.max(k - Math.abs(a - b), 0) / k;
	return Math.min(a, b) - h * h * k * 0.25;
};
const ball = (x: number, y: number, z: number, cx: number, cy: number, cz: number, rx: number, ry: number, rz: number): number => {
	const a = (x - cx) / rx, b = (y - cy) / ry, c = (z - cz) / rz, k = Math.sqrt(a * a + b * b + c * c);
	return (k - 1) * Math.min(rx, ry, rz) * (k > 1 ? 1 : 0.9);
};

/** Distance to the skin. Approximate away from the surface, smooth on it. */
function skin(fingers: Finger[], x: number, y: number, z: number): number {
	// Metacarpals, the two muscle pads of the palm, and a flattened wrist.
	let d = 1;
	for (const m of DIGITS) d = smin(d, bone({ ax: m.x * 0.55, ay: -0.002, az: -0.012, bx: m.x, by: m.y - 0.0015, bz: m.z, ra: 0.0128, rb: 0.0108 }, x, y, z), 0.011);
	d = smin(d, ball(x, y, z, 0.021, -0.0085, -0.042, 0.0135, 0.0115, 0.031), 0.012);
	d = smin(d, ball(x, y, z, 0.002, -0.0065, -0.074, 0.032, 0.0095, 0.014), 0.01);
	const w = Math.hypot(x / 0.0275, (y + 0.001) / 0.0195), wrist = Math.max((w - 1) * 0.0195, z - 0.05, -0.03 - z);
	d = smin(d, wrist, 0.018);
	for (const f of fingers) {
		if (Math.sqrt((x - f.cx) ** 2 + (y - f.cy) ** 2 + (z - f.cz) ** 2) - f.reach > d + 0.018) continue;
		const b = f.bones;
		let q = smin(bone(b[0]!, x, y, z), bone(b[1]!, x, y, z), 0.0042);
		q = smin(q, bone(b[2]!, x, y, z), 0.0036);
		// Wide at the root (the web of the hand), a clean crease between neighbours.
		const o = b[0]!, reach = f.thumb ? 0.045 : 0.026;
		const k = Math.sqrt((x - o.ax) ** 2 + (y - o.ay) ** 2 + (z - o.az) ** 2) / reach;
		d = smin(d, q, f.thumb ? 0.017 - 0.0155 * clamp(k - 0.35, 0, 1) : 0.0105 - 0.0093 * clamp(k, 0, 1));
	}
	return d;
}

/** Naive surface nets over a sparse grid. */
function polygonise(f: (x: number, y: number, z: number) => number, lo: number[], hi: number[], h: number): { pos: number[]; idx: number[] } {
	const B = 4, n = [0, 1, 2].map((a) => Math.ceil((hi[a]! - lo[a]!) / h / B) * B + 1) as [number, number, number];
	const [nx, ny, nz] = n, at = (i: number, j: number, k: number) => i + nx * (j + ny * k);
	const v = new Float32Array(nx * ny * nz).fill(1), cellOf = new Int32Array(nx * ny * nz).fill(-1);
	const reach = B * h * 0.88 + 0.006;
	for (let k = 0; k < nz; k += B) for (let j = 0; j < ny; j += B) for (let i = 0; i < nx; i += B) {
		const mid = f(lo[0]! + (i + B / 2) * h, lo[1]! + (j + B / 2) * h, lo[2]! + (k + B / 2) * h);
		const near = Math.abs(mid) < reach;
		for (let c = k; c < Math.min(k + B, nz); c++) for (let b = j; b < Math.min(j + B, ny); b++) for (let a = i; a < Math.min(i + B, nx); a++) {
			v[at(a, b, c)] = near ? f(lo[0]! + a * h, lo[1]! + b * h, lo[2]! + c * h) : mid;
		}
	}
	const pos: number[] = [], idx: number[] = [];
	for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
		let sx = 0, sy = 0, sz = 0, c = 0;
		for (let e = 0; e < 12; e++) {
			const ax = e >> 2, p = e & 1, q = (e >> 1) & 1;
			const a0 = ax === 0 ? [0, p, q] : ax === 1 ? [p, 0, q] : [p, q, 0];
			const A = v[at(i + a0[0]!, j + a0[1]!, k + a0[2]!)]!;
			const D = v[at(i + a0[0]! + (ax === 0 ? 1 : 0), j + a0[1]! + (ax === 1 ? 1 : 0), k + a0[2]! + (ax === 2 ? 1 : 0))]!;
			if (A < 0 === D < 0) continue;
			const t = A / (A - D);
			sx += a0[0]! + (ax === 0 ? t : 0); sy += a0[1]! + (ax === 1 ? t : 0); sz += a0[2]! + (ax === 2 ? t : 0); c++;
		}
		if (!c) continue;
		cellOf[at(i, j, k)] = pos.length / 3;
		pos.push(lo[0]! + (i + sx / c) * h, lo[1]! + (j + sy / c) * h, lo[2]! + (k + sz / c) * h);
	}
	const step = [1, nx, nx * ny] as const;
	for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
		const o = at(i, j, k), A = v[o]!;
		for (let ax = 0; ax < 3; ax++) {
			const D = v[o + step[ax]!]!;
			if (A < 0 === D < 0) continue;
			const u = step[(ax + 1) % 3]!, w = step[(ax + 2) % 3]!;
			const a = cellOf[o]!, b = cellOf[o - u]!, c = cellOf[o - u - w]!, d = cellOf[o - w]!;
			if (a < 0 || b < 0 || c < 0 || d < 0) continue;
			if (A < 0) idx.push(a, b, c, a, c, d);
			else idx.push(a, c, b, a, d, c);
		}
	}
	return { pos, idx };
}

export interface HandData { position: Float32Array; normal: Float32Array; skin: Float32Array; nail: Float32Array; index: Uint32Array }

export function buildHand(grip: Grip, cell: number): HandData {
	const fingers = closeHand(grip), f = (x: number, y: number, z: number) => skin(fingers, x, y, z);
	const lo = [-0.045, -0.035, -0.12], hi = [0.05, 0.03, 0.04];
	for (const g of fingers) for (const b of g.bones) {
		lo[0] = Math.min(lo[0]!, b.bx - 0.016); lo[1] = Math.min(lo[1]!, b.by - 0.016); lo[2] = Math.min(lo[2]!, b.bz - 0.016);
		hi[0] = Math.max(hi[0]!, b.bx + 0.016); hi[1] = Math.max(hi[1]!, b.by + 0.016);
	}
	const { pos, idx } = polygonise(f, lo, hi, cell);
	const count = pos.length / 3, P = new Float32Array(pos), N = new Float32Array(count * 3), S = new Float32Array(count * 2), L = new Float32Array(count * 3);
	const e = 0.0009;
	for (let i = 0; i < count; i++) {
		let x = P[i * 3]!, y = P[i * 3 + 1]!, z = P[i * 3 + 2]!;
		let gx = 0, gy = 0, gz = 0;
		for (let pass = 0; pass < 2; pass++) {
			gx = f(x + e, y, z) - f(x - e, y, z); gy = f(x, y + e, z) - f(x, y - e, z); gz = f(x, y, z + e) - f(x, y, z - e);
			const l = Math.hypot(gx, gy, gz) || 1;
			gx /= l; gy /= l; gz /= l;
			// Pull the vertex onto the true surface: removes the grid pattern.
			if (pass === 0) { const d = clamp(f(x, y, z), -cell, cell); x -= gx * d; y -= gy * d; z -= gz * d; }
		}
		P.set([x, y, z], i * 3);
		N.set([gx, gy, gz], i * 3);
		// Shade where fingers and palm close on each other or on the handle.
		let open = 1;
		for (const s of [0.004, 0.010]) open *= 0.45 + 0.55 * clamp(Math.min(f(x + gx * s, y + gy * s, z + gz * s), handleDistance(grip, y + gy * s, z + gz * s) + 0.001) / s, 0, 1);
		let blood = 0, best = 1;
		for (const g of fingers) {
			const b = g.bones[2]!, a = g.angles[2]!;
			// Direction of the back of the finger, where the nail and the knuckles are.
			const ny = g.thumb ? -Math.sin(a) : Math.cos(a), nz = g.thumb ? Math.cos(a) : -Math.sin(a);
			const d = bone(b, x, y, z), dx = b.bx - b.ax, dy = b.by - b.ay, dz = b.bz - b.az, len = Math.hypot(dx, dy, dz);
			if (d < best) {
				best = d;
				const along = ((x - b.ax) * dx + (y - b.ay) * dy + (z - b.az) * dz) / (len * len), across = x - b.ax - dx * along;
				L.set([across / (b.rb * 0.86), (along - 0.72) / 0.5, gy * ny + gz * nz], i * 3);
			}
			blood = Math.max(blood, 0.9 * Math.exp(-(((x - b.bx) ** 2 + (y - b.by) ** 2 + (z - b.bz) ** 2) / 0.00022)));
			for (const j of g.bones) {
				const top = clamp(g.thumb ? 0.4 : gy * Math.cos(a * 0.5) - gz * Math.sin(a * 0.5), 0, 1);
				blood = Math.max(blood, 0.75 * top * Math.exp(-(((x - j.ax) ** 2 + (y - j.ay) ** 2 + (z - j.az) ** 2) / 0.00016)));
			}
		}
		S[i * 2] = blood;
		S[i * 2 + 1] = open;
	}
	return { position: P, normal: N, skin: S, nail: L, index: new Uint32Array(idx) };
}
