/** Foley and machine sounds, synthesised once into sample arrays. Pure maths, no downloads. */
import { lowpass2 } from "./acoustics.ts";
import { makeRng, type Rng } from "./rng.ts";

export type FloorSurface = "carpet" | "terrazzo" | "tile";
export type PropMaterial = "ceramic" | "paper" | "plastic" | "metal" | "wood" | "glass";
export const STEP_VARIANTS = 6;
export const IMPACT_VARIANTS = 4;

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
		let env = a;
		for (let i = start; i < out.length && env > 1e-5; i++) {
			const n = i - start;
			out[i] = out[i]! + env * Math.sin(w * n) * (n < rise ? n / rise : 1);
			env *= k;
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
		// The pile takes the click away. What remains is weight and a brush of fibres.
		modes(out, sr, 0, [[62, 0.11, 1], [118, 0.07, 0.6], [205, 0.045, 0.28]], heel ? 1 : 0.55, 0.006, rnd, 0.12);
		burst(out, sr, 0, 0.004, heel ? 0.014 : 0.02, 90, 620, heel ? 1.5 : 1.0, rnd);
		burst(out, sr, 0.004, 0.012, heel ? 0.016 : 0.034, 1300, 4200, heel ? 0.16 : 0.24, rnd);
	} else if (surface === "terrazzo") {
		// Thick, dense, no ring: a short click from the heel and the slab below it.
		modes(out, sr, 0, [[84, 0.06, 0.32], [240, 0.035, 0.4], [610, 0.03, 0.7], [1350, 0.024, 0.95], [2450, 0.018, 0.85]], heel ? 1 : 0.45, heel ? 0.0004 : 0.0011, rnd, 0.1);
		burst(out, sr, 0, 0.0006, heel ? 0.0045 : 0.008, 900, heel ? 6500 : 4200, heel ? 1.5 : 0.9, rnd);
		if (!heel) burst(out, sr, 0.006, 0.014, 0.022, 2200, 7000, 0.2, rnd);
	} else {
		// Thin glazed tile on a mortar bed: brighter, and it rings a little.
		modes(out, sr, 0, [[128, 0.05, 0.24], [520, 0.045, 0.35], [1180, 0.055, 0.65], [2320, 0.055, 0.9], [3900, 0.045, 0.8]], heel ? 1 : 0.45, heel ? 0.0002 : 0.0007, rnd, 0.09);
		burst(out, sr, 0, 0.0005, heel ? 0.0032 : 0.006, 1500, 9500, heel ? 0.9 : 0.6, rnd);
		if (!heel) burst(out, sr, 0.005, 0.01, 0.018, 3000, 9000, 0.2, rnd);
	}
	return finish(out, sr);
}

const IMPACT_MODES: Record<Exclude<PropMaterial, "paper">, { modes: readonly Mode[]; contact: number; sec: number; noise: readonly [number, number, number, number] }> = {
	ceramic: { modes: [[1140, 0.16, 0.8], [2470, 0.2, 1], [3880, 0.13, 0.7], [5610, 0.09, 0.5], [7350, 0.06, 0.3]], contact: 0.00008, sec: 0.32, noise: [0.002, 1500, 9000, 0.7] },
	plastic: { modes: [[310, 0.05, 1], [770, 0.045, 0.9], [1340, 0.035, 0.6], [2280, 0.025, 0.4]], contact: 0.0004, sec: 0.16, noise: [0.005, 500, 4500, 0.8] },
	metal: { modes: [[415, 0.5, 0.7], [910, 0.62, 1], [1535, 0.45, 0.8], [2390, 0.4, 0.7], [3640, 0.28, 0.5], [5120, 0.2, 0.35], [7010, 0.13, 0.2]], contact: 0.0001, sec: 0.75, noise: [0.003, 1200, 9000, 0.6] },
	wood: { modes: [[190, 0.09, 1], [430, 0.075, 0.9], [860, 0.05, 0.6], [1580, 0.032, 0.35]], contact: 0.0005, sec: 0.2, noise: [0.005, 250, 3200, 0.7] },
	glass: { modes: [[1870, 0.42, 0.8], [4240, 0.48, 1], [6880, 0.3, 0.6], [9350, 0.2, 0.35]], contact: 0.00005, sec: 0.6, noise: [0.0015, 2500, 12000, 0.6] },
};

export function impact(material: PropMaterial, sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed);
	if (material === "paper") {
		const out = alloc(sr, 0.3);
		burst(out, sr, 0, 0.004, 0.02, 180, 1500, 1, rnd);
		for (let i = 0; i < 7; i++) burst(out, sr, 0.005 + rnd() * 0.12, 0.003, 0.006 + rnd() * 0.014, 1100, 6500, 0.25 + rnd() * 0.45, rnd);
		return finish(out, sr);
	}
	const m = IMPACT_MODES[material], out = alloc(sr, m.sec);
	modes(out, sr, 0, m.modes, 1, m.contact, rnd, 0.06);
	// The second, smaller touch of an object that does not land flat.
	modes(out, sr, 0.018 + rnd() * 0.03, m.modes, 0.22 + rnd() * 0.15, m.contact * 2, rnd, 0.06);
	burst(out, sr, 0, 0.0005, m.noise[0], m.noise[1], m.noise[2], m.noise[3], rnd);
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

/** Supply air: duct rumble below 100 Hz and a soft hiss at the grille. */
export function hvacLoop(sr: number): Float32Array {
	const n = sr * 6, m = n + Math.floor(sr * 0.5), rnd = makeRng(41);
	const air = pink(m, rnd), rumble = pink(m, rnd);
	lowpass2(air, 900, sr); lowpass2(rumble, 85, sr);
	for (let i = 0; i < m; i++) air[i] = air[i]! * 0.8 + rumble[i]! * 1.7;
	return finish2(loopable(air, n));
}

/** Loops keep their first and last sample: only the level changes. */
function finish2(x: Float32Array, rms = 0.2): Float32Array {
	let e = 0;
	for (const v of x) e += v * v;
	const g = rms / Math.sqrt(e / x.length + 1e-12);
	for (let i = 0; i < x.length; i++) x[i] = Math.max(-1, Math.min(1, x[i]! * g));
	return x;
}

/** Magnetic ballast on 60 Hz mains: the core is pulled twice per cycle, so 120 Hz and its harmonics. */
export function ballastLoop(sr: number, seed: number): Float32Array {
	const rnd = makeRng(seed), out = new Float32Array(sr);
	const levels = [1, 0.55, 0.3, 0.24, 0.12, 0.14, 0.07, 0.08, 0.04, 0.05, 0.03, 0.03, 0.02, 0.02];
	levels.forEach((a, h) => {
		const w = (2 * Math.PI * 120 * (h + 1)) / sr, p = rnd() * Math.PI * 2, g = a * (0.6 + rnd() * 0.8);
		// 2 Hz sway, a whole number of cycles in the loop.
		for (let i = 0; i < sr; i++) out[i] = out[i]! + g * Math.sin(w * i + p) * (1 + 0.12 * Math.sin((2 * Math.PI * 2 * i) / sr + p));
	});
	return finish2(out);
}

/** Small hermetic compressor and its case (water cooler). */
export function compressorLoop(sr: number): Float32Array {
	const n = sr * 2, m = n + Math.floor(sr * 0.25), rnd = makeRng(77), x = pink(m, rnd);
	lowpass2(x, 420, sr);
	for (let i = 0; i < m; i++) {
		const t = i / sr;
		x[i] = x[i]! * 0.35 + 0.3 * Math.sin(2 * Math.PI * 58 * t) + 0.17 * Math.sin(2 * Math.PI * 116 * t + 1) + 0.08 * Math.sin(2 * Math.PI * 232 * t + 2) + 0.04 * Math.sin(2 * Math.PI * 348 * t);
	}
	return finish2(loopable(x, n));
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

/** The air handler runs down (or up). The room bed changes at the same time in RoomBeds. */
export function powerSweep(up: boolean, sr: number): Float32Array {
	const rnd = makeRng(up ? 31 : 32), dur = up ? 3.6 : 3.8, out = alloc(sr, dur), wind = pink(out.length, rnd);
	let ph = 0, lp = 0, lp2 = 0;
	for (let i = 0; i < out.length; i++) {
		const t = i / sr, speed = up ? 1 - Math.exp(-t / 0.95) : Math.exp(-t / 1.05);
		ph += (2 * Math.PI * (14 + 104 * speed)) / sr;
		const k = 1 - Math.exp((-2 * Math.PI * (60 + 1300 * speed * speed)) / sr);
		lp += k * (wind[i]! - lp); lp2 += k * (lp - lp2);
		const env = up ? Math.min(1, t / 0.4) * Math.min(1, (dur - t) / 1.5) : Math.min(1, speed * 1.6) * Math.min(1, (dur - t) / 0.6);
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
