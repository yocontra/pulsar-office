import { HAND_RIG } from "./handRig.generated.ts";

/**
 * How a hand closes. The fingers of the real hand model bend until their skin touches the cross-section of
 * the handle, so every grip has contact and no finger hangs in the air.
 *
 * Right hand space: origin at the wrist, -Z to the fingertips, palm faces -Y, thumb on the -X side.
 */

export type Grip = "relaxed" | "bat" | "saw" | "gun" | "support" | "magazine" | "slide";

/** Cross-section of a handle that runs along X: half thickness (off the palm), half depth (towards the fingers), corner. */
interface Handle { hy: number; hz: number; r: number; z?: number }
const HANDLES: Record<Exclude<Grip, "relaxed">, Handle> = {
	bat: { hy: 0.0158, hz: 0.0158, r: 0.0158, z: -0.090 },
	saw: { hy: 0.0132, hz: 0.0108, r: 0.009, z: -0.092 },
	gun: { hy: 0.0162, hz: 0.025, r: 0.009, z: -0.089 },
	support: { hy: 0.031, hz: 0.040, r: 0.03, z: -0.100 },
	magazine: { hy: 0.0125, hz: 0.018, r: 0.004, z: -0.092 },
	slide: { hy: 0.0145, hz: 0.0135, r: 0.005, z: -0.092 },
};
const PALM = HAND_RIG.palm;

/** Centre of the held handle in right hand space. */
export function handleCentre(grip: Grip): [number, number, number] {
	if (grip === "relaxed") return [0, -PALM - 0.016, -0.095];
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
export interface Finger { bones: Bone[]; angles: number[] }

const DEG = Math.PI / 180;
type Digit = (typeof HAND_RIG)["digits"]["I"];
const digit = (d: { joints: readonly (readonly number[])[]; radii: readonly number[] }, spread: number) => ({
	x: d.joints[0]![0]!, y: d.joints[0]![1]!, z: d.joints[0]![2]!, r: d.radii, spread,
	len: [0, 1, 2].map((i) => Math.hypot(...[0, 1, 2].map((c) => d.joints[i + 1]![c]! - d.joints[i]![c]!))),
});
const { T: THUMB, I, M, R, P } = HAND_RIG.digits as unknown as Record<"T" | "I" | "M" | "R" | "P", Digit>;
const DIGITS = [digit(I, -0.02), digit(M, 0), digit(R, 0.02), digit(P, 0.05)];
/** The index finger reaches up to the trigger. */
const TRIGGER = { angles: [8, 35, 88], spread: -0.36 };
const LIMITS = [96, 112, 72];
/** How far a fingertip bends back when it presses on something, in degrees. */
const FLAT = 16;

/** Joint angles of one digit: 0 points along -Z, 90 straight down from the palm. */
function closeFinger(grip: Grip, d: (typeof DIGITS)[number], index: number): Finger {
	const bones: Bone[] = [], angles: number[] = [];
	let y = d.y, z = d.z, x = d.x, a = -14;
	const fixed = grip === "relaxed" ? [20 + index * 5, 52 + index * 7, 78 + index * 8] : grip === "gun" && index === 0 ? TRIGGER.angles : null;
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
		const s = Math.sin(a * DEG) * L, c = Math.cos(a * DEG) * L, spread = grip === "gun" && index === 0 ? TRIGGER.spread : grip === "relaxed" ? d.spread * 2.5 : d.spread, side = spread * L * Math.max(0.15, Math.cos(a * DEG));
		bones.push({ ax: x, ay: y, az: z, bx: x + side, by: y - s, bz: z - c, ra: r0, rb: r1 });
		angles.push(a * DEG);
		x += side; y -= s; z -= c;
	}
	return { bones, angles };
}

/** The thumb goes down behind the handle and closes from the other side: 0 points down, 90 forward, 180 up. */
function closeThumb(grip: Grip): Finger {
	const t0 = digit(THUMB, 0), len = t0.len, r = t0.r;
	const side = grip === "relaxed" ? [-0.6, -0.42, -0.25] : [-0.5, -0.24, -0.08];
	const fixed = grip === "relaxed" ? [58, 74, 86] : null;
	const bones: Bone[] = [], angles: number[] = [];
	let x = t0.x, y = t0.y, z = t0.z, b = 0;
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
	return { bones, angles };
}

export const closeHand = (grip: Grip): Finger[] => [closeThumb(grip), ...DIGITS.map((d, i) => closeFinger(grip, d, i))];
