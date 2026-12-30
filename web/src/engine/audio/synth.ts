/** Foley and machine sounds, synthesised once into sample arrays. Pure maths, no downloads. */
import { lowpass2 } from "./acoustics.ts";
import { makeRng, type Rng } from "./rng.ts";

export type FloorSurface = "carpet" | "terrazzo" | "tile";
export type PropMaterial = "ceramic" | "paper" | "plastic" | "metal" | "wood" | "glass";
export const STEP_VARIANTS = 6;
export const IMPACT_VARIANTS = 6;
export const KEY_VARIANTS = 8;
export const LIFE_VARIANTS = 3;

/** Mode: frequency (Hz), T60 (s), level. */
type Mode = readonly [number, number, number];

const alloc = (sr: number, sec: number) => new Float32Array(Math.ceil(sr * sec));

/** Decaying sines. `contact` is the contact time: a soft shoe or a soft object cannot excite the high modes. */
function modes(out: Float32Array, sr: number, at: number, list: readonly Mode[], gain: number, contact: number, rnd: Rng, spread = 0.05): void {
	for (const [f0, t60, a0] of list) {
		const f = f0 * (1 + (rnd() - 0.5) * 2 * spread);
		if (f > sr * 0.45) continue;
		const a = (gain * a0 * (0.75 + rnd() * 0.5)) / (1 + (f * contact * 1.6) ** 2);
		const w = (2 * Math.PI * f) / sr, k = Math.exp(-6.9078 / (t60 * sr)), start = Math.floor(at * sr), rise = Math.max(8, contact * sr);
		// A two-pole resonator gives the same decaying sine without a sin() for each sample.
		const end = Math.min(out.length, start + Math.ceil(Math.log(1e-5 / Math.max(a, 1e-5)) / Math.log(k))), c1 = 2 * k * Math.cos(w), c2 = k * k;
		let y1 = 0, y0 = a * k * Math.sin(w);
		for (let i = start + 1, n = 1; i < end; i++, n++) {
			out[i] = out[i]! + y0 * (n < rise ? n / rise : 1);
			const y = c1 * y0 - c2 * y1;
			y1 = y0; y0 = y;
		}
	}
}

/** Noise burst between two frequencies: fast attack, exponential decay. */
function burst(out: Float32Array, sr: number, at: number, attack: number, decay: number, lo: number, hi: number, gain: number, rnd: Rng): void {
	const n = Math.min(out.length - Math.floor(at * sr), Math.ceil(sr * (attack + decay * 5)));
	if (n <= 8) return;
	const x = new Float32Array(n);
	for (let i = 0; i < n; i++) {
		const t = i / sr;
		x[i] = (rnd() * 2 - 1) * (t < attack ? t / attack : Math.exp(-(t - attack) / decay));
	}
	lowpass2(x, hi, sr);
	if (lo > 30) { const low = x.slice(); lowpass2(low, lo, sr); for (let i = 0; i < n; i++) x[i] = x[i]! - low[i]!; }
	const start = Math.floor(at * sr);
	for (let i = 0; i < n; i++) out[start + i] = out[start + i]! + x[i]! * gain;
}

function finish(x: Float32Array, sr: number, peak = 0.9): Float32Array {
	let m = 1e-9;
	for (const v of x) m = Math.max(m, Math.abs(v));
	const g = peak / m, inN = Math.min(24, x.length), outN = Math.min(Math.floor(sr * 0.012), x.length >> 1);
	for (let i = 0; i < x.length; i++) x[i] = x[i]! * g * Math.min(1, i / inN, (x.length - 1 - i) / outN);
	return x;
}

/** Makes the end run into the start without a seam. */
function loopable(x: Float32Array, n: number): Float32Array {
	const fade = x.length - n, out = x.slice(0, n);
	for (let i = 0; i < fade; i++) {
		const t = (i / fade) * Math.PI * 0.5;
		out[i] = x[i]! * Math.sin(t) + x[n + i]! * Math.cos(t);
	}
	return out;
}

export function footstep(surface: FloorSurface, part: "heel" | "toe", sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed), out = alloc(sr, 0.2), heel = part === "heel";
	if (surface === "carpet") {
		// The pile takes the click away. What remains is weight: a short, dull thud. Noise above 1 kHz here sounds like snow.
		modes(out, sr, 0, [[72, 0.08, 0.5], [128, 0.06, 0.8], [215, 0.045, 0.8], [340, 0.03, 0.5]], heel ? 1 : 0.5, 0.006, rnd, 0.12);
		burst(out, sr, 0, 0.003, heel ? 0.009 : 0.011, 120, 520, heel ? 1.1 : 0.7, rnd);
		burst(out, sr, 0, 0.002, 0.005, 350, 1100, heel ? 0.12 : 0.06, rnd);
	} else if (surface === "terrazzo") {
		// Thick, dense, no ring: a short click from the heel and the slab below it.
		modes(out, sr, 0, [[84, 0.06, 0.32], [240, 0.035, 0.4], [610, 0.03, 0.7], [1350, 0.024, 0.95], [2450, 0.018, 0.85]], heel ? 1 : 0.45, heel ? 0.0004 : 0.0011, rnd, 0.1);
		burst(out, sr, 0, 0.0006, heel ? 0.0032 : 0.005, heel ? 700 : 400, heel ? 4200 : 1900, heel ? 0.9 : 0.5, rnd);
		if (!heel) burst(out, sr, 0.004, 0.004, 0.008, 1200, 3600, 0.07, rnd);
	} else {
		// Thin glazed tile on a mortar bed: brighter, and it rings a little.
		modes(out, sr, 0, [[128, 0.05, 0.24], [520, 0.045, 0.35], [1180, 0.055, 0.65], [2320, 0.055, 0.9], [3900, 0.045, 0.8]], heel ? 1 : 0.45, heel ? 0.0002 : 0.0007, rnd, 0.09);
		burst(out, sr, 0, 0.0005, heel ? 0.0026 : 0.004, heel ? 1100 : 600, heel ? 6000 : 2600, heel ? 0.7 : 0.35, rnd);
		if (!heel) burst(out, sr, 0.004, 0.004, 0.007, 1800, 5000, 0.06, rnd);
	}
	return finish(out, sr);
}

/**
 * What each material does when it is hit. body: low damped modes (weight). partials: how many plate modes, their
 * range, their longest T60 and level. debris: grains that follow (count, spread s, band, level).
 */
interface ImpactRecipe {
	sec: number; contact: number;
	click: readonly [decay: number, lo: number, hi: number, gain: number];
	body: readonly Mode[];
	partials: readonly [count: number, lo: number, hi: number, t60: number, gain: number];
	debris: readonly [count: number, spread: number, lo: number, hi: number, gain: number];
}
const IMPACT: Record<Exclude<PropMaterial, "paper">, ImpactRecipe> = {
	ceramic: { sec: 0.55, contact: 0.00008, click: [0.0022, 1500, 12000, 1.1], body: [[260, 0.05, 0.5], [610, 0.04, 0.5]], partials: [11, 1300, 9500, 0.09, 0.3], debris: [16, 0.3, 2600, 11000, 0.5] },
	plastic: { sec: 0.34, contact: 0.0003, click: [0.004, 500, 7500, 1.1], body: [[170, 0.045, 0.7], [330, 0.035, 0.6]], partials: [9, 480, 4200, 0.028, 0.3], debris: [7, 0.16, 900, 6000, 0.3] },
	metal: { sec: 0.7, contact: 0.00009, click: [0.003, 900, 13000, 1.3], body: [[115, 0.07, 0.8], [215, 0.06, 0.7]], partials: [26, 620, 11000, 0.24, 0.15], debris: [9, 0.22, 1800, 9000, 0.34] },
	wood: { sec: 0.42, contact: 0.0004, click: [0.0045, 350, 6500, 1.2], body: [[95, 0.07, 0.9], [185, 0.055, 0.9], [340, 0.04, 0.5]], partials: [8, 420, 2600, 0.03, 0.28], debris: [10, 0.2, 1100, 7000, 0.3] },
	glass: { sec: 0.8, contact: 0.00005, click: [0.0016, 2200, 15000, 1.1], body: [[420, 0.03, 0.3]], partials: [16, 2300, 14000, 0.16, 0.2], debris: [34, 0.5, 3500, 15000, 0.5] },
};

/** Plate modes: spread over the range in unequal steps, so that no two are in a simple ratio, and high ones die first. */
function plateModes(r: ImpactRecipe["partials"], rnd: Rng): Mode[] {
	const [count, lo, hi, t60, gain] = r, list: Mode[] = [];
	for (let i = 0; i < count; i++) {
		const f = lo * (hi / lo) ** ((i + rnd() * 0.95) / count);
		list.push([f, t60 * (0.35 + rnd() * 0.65) * (lo / f) ** 0.35, gain * (0.35 + rnd() * 0.9)]);
	}
	return list;
}

/** Contact click, body, plate, then the debris. Each seed gives another object of the same material. */
export function impact(material: PropMaterial, sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed);
	if (material === "paper") {
		const out = alloc(sr, 0.34);
		burst(out, sr, 0, 0.003, 0.018, 120, 1700, 1, rnd);
		for (let i = 0; i < 12; i++) burst(out, sr, 0.004 + rnd() ** 1.6 * 0.2, 0.002, 0.004 + rnd() * 0.014, 1100, 5000 + rnd() * 5000, 0.2 + rnd() * 0.45, rnd);
		return finish(out, sr);
	}
	const m = IMPACT[material], out = alloc(sr, m.sec), plate = plateModes(m.partials, rnd);
	burst(out, sr, 0, 0.0003, m.click[0], m.click[1], m.click[2], m.click[3], rnd);
	// The body is mostly noise in a box, not a note: the modes only colour it.
	burst(out, sr, 0.0005, 0.0015, 0.016 + rnd() * 0.01, 70, 900 + rnd() * 500, 1.5, rnd);
	modes(out, sr, 0, m.body, 0.55, 0.0009, rnd, 0.2);
	modes(out, sr, 0, plate, 1, m.contact, rnd, 0.01);
	// It does not land flat: one or two smaller touches, at another place of the plate.
	let at = 0.022 + rnd() * 0.035;
	for (let k = 0, g = 0.34; k < 2; k++, at += 0.03 + rnd() * 0.05, g *= 0.5) {
		burst(out, sr, at, 0.0004, m.click[0] * 1.5, m.click[1], m.click[2] * 0.8, m.click[3] * g, rnd);
		modes(out, sr, at, plateModes(m.partials, rnd), g, m.contact * 2, rnd, 0.01);
	}
	const [count, spread, lo, hi, gain] = m.debris;
	for (let i = 0; i < count; i++) {
		const t = 0.02 + rnd() ** 1.7 * spread, g = gain * (1 - (t / (spread + 0.05)) * 0.75) * (0.25 + rnd() * 0.75);
		burst(out, sr, t, 0.0002, 0.0012 + rnd() * 0.005, lo * (0.8 + rnd() * 0.5), hi * (0.6 + rnd() * 0.4), g, rnd);
	}
	return finish(out, sr);
}

function pink(n: number, rnd: Rng): Float32Array {
	const out = new Float32Array(n);
	let b0 = 0, b1 = 0, b2 = 0;
	for (let i = 0; i < n; i++) {
		const w = rnd() * 2 - 1;
		b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913;
		out[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2;
	}
	return out;
}

/** An ash bat that connects: a hard wooden crack with the short ring of the barrel, over the thud of what it struck. */
export function batCrack(sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed), out = alloc(sr, 0.42), at = 0.0004;
	burst(out, sr, at, 0.0001, 0.0011, 900, 9000, 2.4, rnd);
	burst(out, sr, at, 0.0004, 0.007, 500, 3800, 1.3, rnd);
	// Bending and hoop modes of a bat. Wood is lossy, so they last for hundredths of a second.
	modes(out, sr, at, [[172, 0.11, 0.5], [585, 0.1, 0.8], [1190, 0.075, 1], [1720, 0.06, 0.95], [2480, 0.04, 0.6], [3350, 0.028, 0.35]], 0.8, 0.00012, rnd, 0.03);
	burst(out, sr, at + 0.001, 0.003, 0.03, 50, 260, 2.2, rnd);
	return finish(out, sr);
}

/** A plaster board breaks: the skin snaps, the core crunches, and crumbs run down inside the wall. */
export function wallBreak(sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed), out = alloc(sr, 0.95), at = 0.0004;
	burst(out, sr, at, 0.0002, 0.004, 700, 6200, 1.5, rnd);
	burst(out, sr, at, 0.001, 0.045, 60, 240, 3, rnd);
	burst(out, sr, at + 0.002, 0.002, 0.03, 260, 1500, 1.5, rnd);
	for (let i = 0; i < 16; i++) burst(out, sr, 0.012 + rnd() * rnd() * 0.24, 0.0004, 0.003 + rnd() * 0.012, 350 + rnd() * 500, 2200 + rnd() * 3200, 0.75 * (1 - i / 26), rnd);
	for (let i = 0; i < 22; i++) burst(out, sr, 0.16 + rnd() * 0.6, 0.0005, 0.002 + rnd() * 0.005, 900 + rnd() * 1500, 3600 + rnd() * 3000, 0.12 + 0.12 * rnd(), rnd);
	return finish(out, sr);
}

/** A section of wall lands: a deep blow, boards clap on the floor, and rubble settles. */
export function wallFall(sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed), out = alloc(sr, 1.5), at = 0.0005;
	burst(out, sr, at, 0.003, 0.11, 32, 130, 3.4, rnd);
	burst(out, sr, at, 0.001, 0.035, 120, 900, 2, rnd);
	burst(out, sr, 0.03 + rnd() * 0.05, 0.001, 0.05, 90, 700, 1.4, rnd);
	for (let i = 0; i < 26; i++) burst(out, sr, 0.03 + rnd() * rnd() * 0.75, 0.0006, 0.004 + rnd() * 0.018, 200 + rnd() * 500, 1500 + rnd() * 3000, 0.55 * (1 - i / 40), rnd);
	for (let i = 0; i < 24; i++) burst(out, sr, 0.35 + rnd() * 0.95, 0.0006, 0.003 + rnd() * 0.006, 800 + rnd() * 1300, 3200 + rnd() * 2600, 0.1 * (0.4 + rnd()), rnd);
	return finish(out, sr);
}

export const HURT_VARIANTS = 4;

/** "Eugh": air driven out through a tight throat. The pitch jumps and falls, the vowel closes, and it ends as breath. */
export function hurt(female: boolean, sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed), sec = 0.36 + rnd() * 0.18, out = alloc(sr, sec);
	const top = (female ? 330 : 196) * (0.9 + rnd() * 0.22), low = top * (0.5 + rnd() * 0.1), tract = female ? 1.16 : 1;
	const mix = (a: number, b: number, k: number) => a + (b - a) * k;
	const bands = [[590, 440, 90, 1], [1480, 980, 130, 1.1], [2520, 2320, 190, 0.85], [3500, 3400, 280, 0.5]] as const;
	const y1 = [0, 0, 0, 0], y2 = [0, 0, 0, 0];
	let phase = 0, jitter = 1, shimmer = 1, prev = 0, cycle = 0;
	for (let i = 0; i < out.length; i++) {
		const t = i / sr, k = t / sec;
		const f0 = mix(low, top, Math.min(1, t / 0.035) * (1 - Math.min(1, Math.max(0, (t - 0.05) / (sec - 0.05))) ** 0.8)) * jitter;
		phase += f0 / sr;
		if (phase >= 1) {
			phase -= 1; cycle++;
			// A strained voice is rough: every second pulse is weaker, and no two are equal.
			jitter = 1 + (rnd() - 0.5) * 0.05;
			shimmer = (cycle % 2 ? 1 : 0.74) * (0.88 + rnd() * 0.24);
		}
		// Rosenberg pulse: opens slowly, closes fast. Its slope excites the throat.
		const flow = phase < 0.42 ? 0.5 - 0.5 * Math.cos((Math.PI * phase) / 0.42) : phase < 0.58 ? Math.cos((Math.PI * (phase - 0.42)) / 0.32) : 0;
		const pulse = (flow - prev) * (sr / 48000) * shimmer;
		prev = flow;
		const voiced = Math.min(1, t / 0.012) * (1 - Math.max(0, (k - 0.62) / 0.38)) ** 1.3;
		const breath = (rnd() * 2 - 1) * (0.02 + 0.075 * Math.min(1, Math.max(0, (k - 0.45) / 0.3))) * (1 - k) ** 0.6;
		const x = pulse * voiced * 2 + breath;
		let sum = 0;
		for (let b = 0; b < 4; b++) {
			const [from, to, width, level] = bands[b]!;
			const f = mix(from, to, k ** 0.7) * tract, r = Math.exp((-Math.PI * width) / sr);
			const y = x * (1 - r) * 8 + 2 * r * Math.cos((2 * Math.PI * f) / sr) * y1[b]! - r * r * y2[b]!;
			y2[b] = y1[b]!; y1[b] = y;
			sum += (b % 2 ? -1 : 1) * y * level;
		}
		out[i] = sum;
	}
	return finish(out, sr);
}

/** Longer than an ear remembers, and the channels and layers read it from different places. */
export const AIR_LOOP_SEC = 24;

/**
 * Supply air: duct rumble below 100 Hz and the full noise of the grille up to 16 kHz. The rooms filter it.
 * A generator: about 10 ms of work for each second of sound, so the game makes it between frames.
 */
export function* airLoopSteps(sr: number): Generator<void, Float32Array> {
	const n = sr * AIR_LOOP_SEC, m = n + Math.floor(sr * 0.5), rnd = makeRng(41), out = new Float32Array(m);
	let b0 = 0, b1 = 0, b2 = 0, r0 = 0, r1 = 0;
	const k = 1 - Math.exp((-2 * Math.PI * 85) / sr);
	for (let i = 0; i < m; i++) {
		const w = rnd() * 2 - 1;
		b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913;
		const p = (b0 + b1 + b2 + w * 0.1848) * 0.2;
		r0 += k * (p - r0); r1 += k * (r0 - r1);
		out[i] = p * 0.8 + r1 * 0.9;
		if (i % (sr >> 1) === 0) yield;
	}
	const looped = loopable(out, n);
	yield;
	return finish2(looped);
}

/** Loops keep their first and last sample: only the level changes. */
function finish2(x: Float32Array, rms = 0.2): Float32Array {
	let e = 0;
	for (const v of x) e += v * v;
	const g = rms / Math.sqrt(e / x.length + 1e-12);
	for (let i = 0; i < x.length; i++) x[i] = Math.max(-1, Math.min(1, x[i]! * g));
	return x;
}

/**
 * Magnetic ballast on 60 Hz mains: the core is pulled twice per cycle, so 120 Hz and its harmonics, and the arc
 * strikes again on each half cycle, which is the thin buzz up to 5 kHz. RoomBeds adds the slow drift.
 */
export function ballastLoop(sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed), out = new Float32Array(sr);
	for (let h = 1; h <= 42; h++) {
		const w = (2 * Math.PI * 120 * h) / sr, p = rnd() * Math.PI * 2, g = (h < 9 ? h ** -0.85 : 0.155 * (9 / h) ** 1.1) * (0.5 + rnd());
		for (let i = 0; i < sr; i++) out[i] = out[i]! + g * Math.sin(w * i + p);
	}
	return finish2(out);
}

/** Small hermetic compressor and its case (water cooler). */
export function compressorLoop(sr: number): Float32Array {
	// Whole cycles in two seconds, and no noise: a short noise loop is heard as a pulse. The air of the room covers it.
	const x = new Float32Array(sr * 2);
	for (const [f, g, p] of [[58, 0.3, 0], [116, 0.17, 1], [174, 0.05, 0.4], [232, 0.08, 2], [348, 0.04, 0], [406, 0.02, 2.2], [521, 0.012, 0.7]] as const) {
		for (let i = 0; i < x.length; i++) x[i] = x[i]! + g * Math.sin((2 * Math.PI * f * i) / sr + p);
	}
	return finish2(x);
}

/** Cloth on cloth: many small friction grains. */
export function clothLoop(sr: number): Float32Array {
	const n = sr * 3, m = n + Math.floor(sr * 0.2), rnd = makeRng(123), x = new Float32Array(m);
	for (let i = 0; i < 150; i++) burst(x, sr, rnd() * 3.1, 0.006 + rnd() * 0.02, 0.012 + rnd() * 0.03, 700, 3200 + rnd() * 2600, 0.3 + rnd() * 0.7, rnd);
	return finish2(loopable(x, n), 0.12);
}

export function breath(inhale: boolean, sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed), dur = inhale ? 0.52 : 0.68, out = alloc(sr, dur + 0.05), n = Math.floor(dur * sr);
	const x = new Float32Array(out.length), y = new Float32Array(out.length);
	for (let i = 0; i < n; i++) {
		const t = i / n, env = inhale ? Math.sin(Math.PI * t ** 1.4) : Math.sin(Math.PI * t ** 0.55) * (1 - t * 0.4);
		x[i] = (rnd() * 2 - 1) * env; y[i] = (rnd() * 2 - 1) * env;
	}
	// Two broad vocal-tract bands. In through the nose is higher and thinner than out through the mouth.
	const band = (z: Float32Array, lo: number, hi: number, g: number) => {
		lowpass2(z, hi, sr); const low = z.slice(); lowpass2(low, lo, sr);
		for (let i = 0; i < out.length; i++) out[i] = out[i]! + (z[i]! - low[i]!) * g;
	};
	band(x, inhale ? 900 : 380, inhale ? 2100 : 1100, 1); band(y, inhale ? 2600 : 1500, inhale ? 5200 : 3000, inhale ? 0.5 : 0.35);
	return finish(out, sr);
}

/** Structure that settles: stick-slip pulses that excite a beam. */
export function creak(sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed), dur = 0.5 + rnd() * 0.6, out = alloc(sr, dur + 0.4);
	const list: Mode[] = [[170 + rnd() * 90, 0.12, 1], [390 + rnd() * 120, 0.09, 0.7], [720 + rnd() * 200, 0.05, 0.4], [1250 + rnd() * 300, 0.03, 0.2]];
	let t = 0.01;
	while (t < dur) {
		const u = t / dur;
		modes(out, sr, t, list, Math.sin(Math.PI * u) ** 1.5 * (0.5 + rnd() * 0.5), 0.0006, rnd, 0.01);
		t += 1 / (24 + 46 * Math.sin(Math.PI * u) + rnd() * 14);
	}
	return finish(out, sr);
}

/** Lift behind two walls: winding motor, then the doors. */
export function distantElevator(sr: number): Float32Array {
	const rnd = makeRng(9), out = alloc(sr, 7.5), noise = pink(out.length, rnd);
	lowpass2(noise, 160, sr);
	let ph = 0;
	for (let i = 0; i < out.length; i++) {
		const t = i / sr, env = Math.min(1, t / 1.6, Math.max(0, (6.2 - t) / 1.1));
		ph += (2 * Math.PI * (36 + 14 * Math.min(1, t / 1.5, Math.max(0.2, (6.4 - t) / 1.2)))) / sr;
		out[i] = env * (0.5 * Math.sin(ph) + 0.3 * Math.sin(2 * ph + 0.5) + 0.14 * Math.sin(3 * ph) + noise[i]! * 1.4);
	}
	modes(out, sr, 6.35, [[58, 0.3, 1], [97, 0.22, 0.7], [160, 0.15, 0.4]], 0.9, 0.004, rnd);
	modes(out, sr, 6.6, [[64, 0.25, 0.7], [131, 0.18, 0.5]], 0.6, 0.004, rnd);
	return finish(out, sr);
}

/** Air bubbles that go up into the bottle: each one is a short sine that rises. */
export function coolerGlug(sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed), out = alloc(sr, 1.1);
	for (let b = 0, at = 0.01; b < 5 && at < 0.85; b++, at += 0.09 + rnd() * 0.13) {
		const f0 = 210 + rnd() * 160, start = Math.floor(at * sr);
		let ph = 0;
		for (let i = 0; i < sr * 0.16 && start + i < out.length; i++) {
			const t = i / sr;
			ph += (2 * Math.PI * f0 * (1 + t * 3.2)) / sr;
			out[start + i] = out[start + i]! + Math.sin(ph) * Math.exp(-t / 0.03) * Math.min(1, t / 0.004) * (0.6 + rnd() * 0.02);
		}
	}
	return finish(out, sr);
}

/** Loose parts of a held object: sling, magazine, chain. */
export function handling(sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed), out = alloc(sr, 0.24);
	for (let i = 0, at = 0; i < 4; i++, at += 0.014 + rnd() * 0.04) modes(out, sr, at, [[1650, 0.03, 0.7], [2900, 0.045, 1], [4700, 0.03, 0.6]], 0.4 + rnd() * 0.6, 0.0001, rnd, 0.2);
	burst(out, sr, 0, 0.012, 0.03, 500, 2600, 0.7, rnd);
	return finish(out, sr);
}

/** Contactor in a steel box: magnet closes, contacts bounce, box answers. */
export function relayClunk(sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed), out = alloc(sr, 0.5);
	const box: Mode[] = [[92, 0.16, 1], [178, 0.2, 0.9], [345, 0.16, 0.6], [730, 0.12, 0.4], [1480, 0.07, 0.3], [2650, 0.04, 0.2]];
	modes(out, sr, 0, box, 1, 0.0003, rnd);
	modes(out, sr, 0.009, box, 0.35, 0.0002, rnd); modes(out, sr, 0.021, box, 0.14, 0.0002, rnd);
	burst(out, sr, 0, 0.0004, 0.003, 1200, 8000, 0.6, rnd);
	return finish(out, sr);
}

/** The mains go: the dampers fall shut and the air stops against them. No hum is left after it. */
export function powerCut(sr: number): Float32Array {
	const rnd = makeRng(32), out = alloc(sr, 0.5);
	burst(out, sr, 0, 0.004, 0.05, 35, 260, 1, rnd);
	modes(out, sr, 0.03, [[47, 0.16, 1], [83, 0.12, 0.6]], 0.5, 0.004, rnd);
	return finish(out, sr);
}

/** Small relay of a battery lamp: it tests its cell, again and again. */
export function lampRelay(sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed), out = alloc(sr, 0.14);
	for (const [at, g] of [[0, 1], [0.011 + rnd() * 0.006, 0.4], [0.05 + rnd() * 0.02, 0.55]] as const) {
		burst(out, sr, at, 0.0002, 0.0014, 1400, 11000, g, rnd);
		modes(out, sr, at, plateModes([7, 700, 5200, 0.022, 0.3], rnd), g, 0.0001, rnd, 0.02);
	}
	return finish(out, sr);
}

/** The air handler runs up. The room bed changes at the same time in RoomBeds. */
export function powerSweep(sr: number): Float32Array {
	const rnd = makeRng(31), dur = 3.6, out = alloc(sr, dur), wind = pink(out.length, rnd);
	let ph = 0, lp = 0, lp2 = 0;
	for (let i = 0; i < out.length; i++) {
		const t = i / sr, speed = 1 - Math.exp(-t / 0.95);
		ph += (2 * Math.PI * (14 + 104 * speed)) / sr;
		const k = 1 - Math.exp((-2 * Math.PI * (60 + 1300 * speed * speed)) / sr);
		lp += k * (wind[i]! - lp); lp2 += k * (lp - lp2);
		const env = Math.min(1, t / 0.4) * Math.min(1, (dur - t) / 1.5);
		out[i] = env * (lp2 * 1.5 + 0.22 * Math.sin(ph) + 0.14 * Math.sin(2 * ph + 1) + 0.09 * Math.sin(5 * ph) + 0.05 * Math.sin(9 * ph));
	}
	return finish(out, sr);
}

/** A tube dies: the ballast buzzes in bursts, small arcs, then the glass cools with a tick. */
export function lightFail(sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed), out = alloc(sr, 1.3);
	for (let b = 0, at = 0; b < 5; b++) {
		const len = 0.03 + rnd() * 0.11, start = Math.floor(at * sr), n = Math.floor(len * sr), g = 0.45 + rnd() * 0.5;
		for (let i = 0; i < n && start + i < out.length; i++) {
			const arc = Math.abs(Math.sin((2 * Math.PI * 60 * i) / sr)) ** 9;
			out[start + i] = out[start + i]! + g * Math.min(1, i / 60, (n - i) / 60) * (0.5 * Math.sin((2 * Math.PI * 120 * i) / sr) + arc * (0.35 + (rnd() - 0.5) * 1.1));
		}
		burst(out, sr, at, 0.0003, 0.0025, 1800, 11000, 0.5, rnd);
		at += len + 0.03 + rnd() * 0.12;
	}
	modes(out, sr, 1.0 + rnd() * 0.1, [[3300, 0.09, 1], [5200, 0.07, 0.6]], 0.16, 0.00005, rnd);
	return finish(out, sr);
}

/** White noise with a smooth start and end, for the older one-shot sounds. */
export function hannNoise(sr: number, sec: number, seed: number): Float32Array {
	const rnd = makeRng(seed), out = alloc(sr, sec);
	for (let i = 0; i < out.length; i++) out[i] = (rnd() * 2 - 1) * Math.sin((i / out.length) * Math.PI);
	return out;
}

/** One key of a heavy terminal keyboard: the cap meets the plate, the spring and the case answer, the key comes back. */
export function keyClick(sr: number, seed: number, big: boolean): Float32Array {
	const rnd = makeRng(seed), out = alloc(sr, big ? 0.17 : 0.12), up = 0.045 + rnd() * 0.03;
	burst(out, sr, 0, 0.0003, 0.0022, 1300, 9500, 1, rnd);
	burst(out, sr, 0.0005, 0.001, big ? 0.013 : 0.007, 140, big ? 900 : 1700, big ? 1.7 : 1.1, rnd);
	modes(out, sr, 0, plateModes([8, big ? 190 : 420, 4600, 0.03, 0.22], rnd), 1, 0.0002, rnd, 0.02);
	burst(out, sr, up, 0.0003, 0.0018, 2100, 10500, 0.3 + rnd() * 0.2, rnd);
	return finish(out, sr);
}

/** The wall clock: one thin tooth. */
export function clockTick(sr: number): Float32Array {
	const rnd = makeRng(88), out = alloc(sr, 0.06);
	burst(out, sr, 0, 0.0002, 0.0015, 900, 6500, 1, rnd);
	modes(out, sr, 0, plateModes([6, 800, 4200, 0.018, 0.4], rnd), 1, 0.0002, rnd, 0.02);
	return finish(out, sr);
}

export type LifeKind = "door" | "cough" | "phone" | "capsule" | "chair";

/** Other people, somewhere else in the building. The walls filter them later, so these are the full sounds. */
export function distantLife(kind: LifeKind, sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed);
	if (kind === "door") {
		// The closer lets it go: latch, slab, frame.
		const out = alloc(sr, 1.1), at = 0.3 + rnd() * 0.15;
		burst(out, sr, 0, 0.16, 0.07, 160, 900, 0.12, rnd);
		burst(out, sr, at, 0.002, 0.035, 45, 420, 1.6, rnd);
		modes(out, sr, at, [[68, 0.16, 1], [121, 0.12, 0.7], [233, 0.08, 0.4]], 0.8, 0.002, rnd, 0.15);
		for (const d of [0.018, 0.047]) burst(out, sr, at + d + rnd() * 0.01, 0.0004, 0.004, 700, 6000, 0.5, rnd);
		return finish(out, sr);
	}
	if (kind === "cough") {
		const out = alloc(sr, 1.3), count = 2 + Math.floor(rnd() * 1.6);
		for (let c = 0, at = 0.02; c < count; c++, at += 0.3 + rnd() * 0.12) {
			const g = c === 0 ? 1 : 0.6 + rnd() * 0.25;
			for (const [lo, hi, a] of [[320, 760, 1.4], [950, 1700, 0.9], [2200, 3600, 0.35]] as const) burst(out, sr, at, 0.006, 0.045 + rnd() * 0.02, lo, hi, a * g, rnd);
			// The folds rattle for a moment: rough, and never the same twice.
			for (let k = 0, t = at + 0.03; k < 9; k++, t += 0.0075 + rnd() * 0.004) burst(out, sr, t, 0.0008, 0.003, 180, 900, 0.8 * g * (1 - k / 10), rnd);
		}
		return finish(out, sr);
	}
	if (kind === "phone") {
		// Electromechanical ringer: the clapper hits two small gongs 20 times each second.
		const out = alloc(sr, 3.4), gongs = [plateModes([5, 1150, 5200, 0.3, 0.4], rnd), plateModes([5, 1400, 6100, 0.3, 0.4], rnd)];
		const hits = gongs.map((g) => { const h = alloc(sr, 0.35); modes(h, sr, 0, g, 1, 0.00015, rnd, 0.001); return h; });
		for (const ring of [0, 2]) for (let k = 0; k < 24; k++) {
			const hit = hits[k % 2]!, start = Math.floor((ring + k * 0.05 + rnd() * 0.004) * sr), g = 0.4 + rnd() * 0.12;
			for (let i = 0; i < hit.length && start + i < out.length; i++) out[start + i] = out[start + i]! + hit[i]! * g;
		}
		return finish(out, sr);
	}
	if (kind === "capsule") {
		// A carrier in the pneumatic tube: it comes, passes the joints, and drops in the basket.
		const out = alloc(sr, 2.3), n = Math.floor(sr * 1.7), x = pink(n, rnd);
		let l1 = 0, l2 = 0;
		for (let i = 0; i < n; i++) {
			const t = i / n, k = 1 - Math.exp((-2 * Math.PI * (300 + 2300 * t * t)) / sr);
			l1 += k * (x[i]! - l1); l2 += k * (l1 - l2);
			out[i] = (l1 - l2 * 0.4) * Math.sin(Math.PI * Math.min(1, t * 0.55)) * Math.min(1, (1 - t) * 14) * 1.5;
		}
		for (let k = 0; k < 5; k++) burst(out, sr, 0.35 + k * 0.27 - k * k * 0.012, 0.0006, 0.007, 250, 2600, 0.35 + k * 0.05, rnd);
		burst(out, sr, 1.72, 0.0008, 0.02, 90, 1800, 1.5, rnd); burst(out, sr, 1.81, 0.0008, 0.012, 200, 3000, 0.6, rnd);
		return finish(out, sr);
	}
	// Chair: casters on a hard mat, then the seat takes the weight.
	const out = alloc(sr, 1.0);
	for (let k = 0, t = 0; t < 0.55; k++, t += 0.012 + rnd() * 0.022) burst(out, sr, t, 0.001, 0.006 + rnd() * 0.006, 160, 1500 + rnd() * 900, Math.sin((Math.PI * (t + 0.05)) / 0.65) * (0.3 + rnd() * 0.5), rnd);
	burst(out, sr, 0.62, 0.006, 0.05, 60, 480, 1.2, rnd);
	return finish(out, sr);
}
