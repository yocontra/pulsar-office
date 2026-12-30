/**
 * Room acoustics from geometry: octave-band RT60 and a stereo impulse response per room.
 * Pure maths (no AudioContext), so tests and scripts run the code that the game runs.
 */
import type { FloorLayout } from "../FloorLayout.ts";
import { makeRng } from "./rng.ts";

export type SpaceKind = "wing" | "coffee" | "hall" | "lobby" | "boss" | "conf" | "weapons";
/** Octave bands 125, 250, 500, 1k, 2k, 4k Hz. */
export type Bands = readonly [number, number, number, number, number, number];
export const BAND_HZ: Bands = [125, 250, 500, 1000, 2000, 4000];

/** Absorption coefficients from the published table at https://www.acoustic.ua/st/web_absorption_data_eng.pdf */
export const ABSORPTION = {
	/** 6 mm pile carpet bonded to closed-cell foam underlay */
	carpet: [0.03, 0.09, 0.25, 0.31, 0.33, 0.44],
	/** Mineral wool tiles, 180 mm airspace */
	mineralCeiling: [0.42, 0.72, 0.83, 0.88, 0.89, 0.8],
	/** Plasterboard ceiling with a third of it in mineral wool tiles: area mean of those two rows */
	plasterBaffle: [0.34, 0.32, 0.33, 0.33, 0.34, 0.3],
	/** Plasterboard on frame, 100 mm airspace */
	paintedPanel: [0.3, 0.12, 0.08, 0.06, 0.06, 0.05],
	/** Smooth marble or terrazzo slabs */
	terrazzo: [0.01, 0.01, 0.01, 0.01, 0.02, 0.02],
	/** Ceramic tiles with smooth surface */
	tile: [0.01, 0.01, 0.01, 0.02, 0.02, 0.02],
	/** 4 mm glass; also the acrylic diffusers of the light panels */
	glass: [0.3, 0.2, 0.1, 0.07, 0.05, 0.02],
	/** 12 mm wood panelling on 25 mm battens */
	woodPanel: [0.31, 0.33, 0.14, 0.1, 0.1, 0.12],
	/** Seating, slightly upholstered, unoccupied */
	upholstery: [0.07, 0.12, 0.26, 0.42, 0.5, 0.55],
} as const satisfies Record<string, Bands>;
export type SurfaceMaterial = keyof typeof ABSORPTION;

/** Air absorption m (1/m) at 20 C and 50 % humidity, ISO 9613-1. */
const AIR_M: Bands = [0.0001, 0.0003, 0.0006, 0.0011, 0.0023, 0.0068];
const SPEED_OF_SOUND = 343;

export interface AcousticSpace {
	kind: SpaceKind;
	/** Interior size in metres: x, height, z. */
	width: number;
	height: number;
	depth: number;
	floor: SurfaceMaterial;
	ceiling: SurfaceMaterial;
	/** Part of the ceiling that is light panel, not tile. */
	lightFraction: number;
	walls: SurfaceMaterial;
	/** Part of the wall area that is glass. */
	glassFraction: number;
	/** Upholstered area in m2 (chairs, screens). */
	upholstery: number;
	/** Top of the last band (Hz): soft rooms take the air away, polished stone keeps it. */
	topHz: number;
	/** Level of the slap between the two long walls, 0 for rooms where furniture breaks it up. */
	flutter: number;
	/** 1 = furniture mixes the field fully (Sabine holds). 0 = bare box (absorption acts per wall pair). */
	diffusion: number;
}

const LIT_CELL = 0.86 * 0.86;

const FINISH: Record<SpaceKind, Omit<AcousticSpace, "kind" | "width" | "height" | "depth" | "upholstery"> & { upholsteryPerM2: number }> = {
	wing: { floor: "carpet", ceiling: "mineralCeiling", lightFraction: LIT_CELL / 4, walls: "paintedPanel", glassFraction: 0, diffusion: 0.9, topHz: 6000, flutter: 0, upholsteryPerM2: 0.24 },
	coffee: { floor: "tile", ceiling: "mineralCeiling", lightFraction: LIT_CELL / 4, walls: "paintedPanel", glassFraction: 0, diffusion: 0.6, topHz: 10000, flutter: 0, upholsteryPerM2: 0.03 },
	hall: { floor: "carpet", ceiling: "mineralCeiling", lightFraction: LIT_CELL, walls: "paintedPanel", glassFraction: 0, diffusion: 0.15, topHz: 8500, flutter: 0.8, upholsteryPerM2: 0 },
	lobby: { floor: "terrazzo", ceiling: "plasterBaffle", lightFraction: LIT_CELL / 4, walls: "paintedPanel", glassFraction: 0.1, diffusion: 0.1, topHz: 14000, flutter: 0.15, upholsteryPerM2: 0.01 },
	boss: { floor: "carpet", ceiling: "mineralCeiling", lightFraction: LIT_CELL / 4, walls: "woodPanel", glassFraction: 0, diffusion: 0.85, topHz: 5500, flutter: 0, upholsteryPerM2: 0.08 },
	conf: { floor: "carpet", ceiling: "mineralCeiling", lightFraction: LIT_CELL / 4, walls: "paintedPanel", glassFraction: 0.15, diffusion: 0.8, topHz: 6500, flutter: 0, upholsteryPerM2: 0.12 },
	weapons: { floor: "tile", ceiling: "mineralCeiling", lightFraction: LIT_CELL / 4, walls: "paintedPanel", glassFraction: 0.05, diffusion: 0.35, topHz: 12000, flutter: 0.35, upholsteryPerM2: 0 },
};

/** Sizes that are used until the game supplies the real layout. */
export const DEFAULT_SIZE: Record<SpaceKind, readonly [number, number, number]> = {
	wing: [11.4, 3.25, 11.4], coffee: [9, 3.2, 8.2], hall: [3, 2.95, 36], lobby: [10.4, 3.4, 10],
	boss: [7.5, 3.2, 8], conf: [8, 3.2, 8], weapons: [7, 3.2, 7],
};

export function makeSpace(kind: SpaceKind, width?: number, height?: number, depth?: number): AcousticSpace {
	const [dw, dh, dd] = DEFAULT_SIZE[kind];
	// Half-metre steps: rooms of nearly the same size share one impulse response.
	const q = (v: number, step: number) => Math.max(step, Math.round(v / step) * step);
	const w = q(width ?? dw, 0.5), h = q(height ?? dh, 0.05), d = q(depth ?? dd, 0.5);
	const { upholsteryPerM2, ...finish } = FINISH[kind];
	return { kind, width: w, height: h, depth: d, ...finish, upholstery: upholsteryPerM2 * w * d };
}

export const spaceKey = (s: AcousticSpace): string => `${s.kind}:${s.width}x${s.height.toFixed(2)}x${s.depth}`;

/** The room (or corridor, or lobby) at a floor position. */
export function acousticSpaceAt(layout: FloorLayout, x: number, z: number): AcousticSpace {
	const box = (kind: SpaceKind, b: { minX: number; maxX: number; minZ: number; maxZ: number; ceilingY: number }) =>
		x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ ? makeSpace(kind, b.maxX - b.minX, b.ceilingY, b.maxZ - b.minZ) : null;
	for (const r of layout.rooms) { const s = box("wing", r); if (s) return s; }
	for (const c of layout.conferenceRooms) { const s = box("conf", c); if (s) return s; }
	const s = box("coffee", layout.coffeeRoom) ?? box("boss", layout.bossOffice) ?? box("weapons", layout.weaponsRoom);
	if (s) return s;
	const b = z > layout.lobby.minZ ? layout.lobby : layout.corridor;
	return makeSpace(b === layout.lobby ? "lobby" : "hall", b.maxX - b.minX, b.ceilingY, b.maxZ - b.minZ);
}

/** Every distinct space of a floor, so that the impulse responses can be made before the player gets there. */
export function allSpaces(layout: FloorLayout): AcousticSpace[] {
	const out = new Map<string, AcousticSpace>();
	const mid = (b: { minX: number; maxX: number; minZ: number; maxZ: number }) => {
		const s = acousticSpaceAt(layout, (b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2);
		out.set(spaceKey(s), s);
	};
	mid(layout.lobby); mid(layout.corridor);
	for (const r of layout.rooms) mid(r);
	mid(layout.coffeeRoom); mid(layout.bossOffice); mid(layout.weaponsRoom);
	for (const c of layout.conferenceRooms) mid(c);
	return [...out.values()];
}

const mapBands = (f: (i: number) => number): Bands => [f(0), f(1), f(2), f(3), f(4), f(5)];
const alphaCeiling = (s: AcousticSpace, i: number) => ABSORPTION[s.ceiling][i]! * (1 - s.lightFraction) + ABSORPTION.glass[i]! * s.lightFraction;
const alphaWall = (s: AcousticSpace, i: number) => ABSORPTION[s.walls][i]! * (1 - s.glassFraction) + ABSORPTION.glass[i]! * s.glassFraction;

/** Total absorption area A (m2 sabin) per band, without air. */
export function absorptionArea(s: AcousticSpace): Bands {
	const plan = s.width * s.depth, walls = 2 * s.height * (s.width + s.depth);
	return mapBands((i) => plan * (ABSORPTION[s.floor][i]! + alphaCeiling(s, i)) + walls * alphaWall(s, i) + s.upholstery * ABSORPTION.upholstery[i]!);
}

/** Sabine: T = 0.161 V / (A + 4 m V). */
export function sabineRt60(s: AcousticSpace): Bands {
	const v = s.width * s.depth * s.height, a = absorptionArea(s);
	return mapBands((i) => (0.161 * v) / (a[i]! + 4 * AIR_M[i]! * v));
}

/**
 * RT60 for the tail. Sabine assumes a diffuse field. In a bare room with one soft surface (the ceiling), sound
 * between the hard walls lives longer, so the lobby and the corridor lean to Arau-Puchades (one Sabine time for
 * each wall pair, area-weighted geometric mean). Furnished rooms stay with Sabine.
 */
export function roomRt60(s: AcousticSpace): Bands {
	const v = s.width * s.depth * s.height;
	const sz = 2 * s.width * s.depth, sx = 2 * s.height * s.depth, sy = 2 * s.height * s.width, total = sx + sy + sz;
	const sabine = sabineRt60(s);
	return mapBands((i) => {
		const air = 4 * AIR_M[i]! * v, soft = (s.upholstery * ABSORPTION.upholstery[i]!) / total;
		const t = (alpha: number) => (0.161 * v) / (total * (alpha + soft) + air);
		const vertical = t((ABSORPTION[s.floor][i]! + alphaCeiling(s, i)) / 2), lateral = t(alphaWall(s, i));
		const arau = vertical ** (sz / total) * lateral ** ((sx + sy) / total);
		return sabine[i]! ** s.diffusion * arau ** (1 - s.diffusion);
	});
}

/** Two-pole Butterworth low-pass, in place. */
export function lowpass2(x: Float32Array, hz: number, sr: number): void {
	const w = (2 * Math.PI * Math.min(hz, sr * 0.45)) / sr, c = Math.cos(w), al = Math.sin(w) * Math.SQRT1_2;
	const b1 = (1 - c) / (1 + al), b0 = b1 / 2, a1 = (-2 * c) / (1 + al), a2 = (1 - al) / (1 + al);
	let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
	for (let i = 0; i < x.length; i++) {
		const v = x[i]!, y = b0 * v + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
		x2 = x1; x1 = v; y2 = y1; y1 = Math.abs(y) < 1e-20 ? 0 : y;
		x[i] = y1;
	}
}

export interface ImpulseResponse { left: Float32Array; right: Float32Array; sampleRate: number }

/**
 * Stereo impulse response WITHOUT the direct sound. Level is physical: 1.0 is the direct sound at 1 m, so a send of
 * (source level at 1 m) gives the correct wet/dry ratio and a hard room is louder than a soft one.
 *
 * Early part: image sources (Allen and Berkley) with per-band wall reflection. Late part: noise with the RT60 of each
 * band at the level that the image density gives (4 pi c / V), faded in around the mixing time sqrt(V) ms.
 * This is a generator so that the game can spread the work: it yields after each band.
 */
export function* impulseResponseSteps(s: AcousticSpace, sampleRate: number): Generator<void, ImpulseResponse> {
	const rt = roomRt60(s), v = s.width * s.depth * s.height;
	const len = Math.ceil(sampleRate * Math.min(1.8, 0.05 + Math.max(...rt) * 0.8));
	const left = new Float32Array(len), right = new Float32Array(len);
	const mix = Math.max(0.012, Math.sqrt(v) / 1000), mixEnd = mix * 3;
	const rnd = makeRng(Math.round(v * 97) + s.kind.length * 7919);

	// A listener off the centre and a source 1.6 m away: a person is rarely at the exact middle of a room.
	const L = [s.width * 0.42, 1.68, s.depth * 0.44] as const;
	const S = [s.width * 0.42 + 0.7, 1.1, Math.max(0.3, s.depth * 0.44 - 1.4)] as const;
	const dim = [s.width, s.height, s.depth] as const;
	const reach = mixEnd * SPEED_OF_SOUND;
	const images: Array<{ t: number; gl: number; gr: number; itd: number; nw: number; nf: number; nc: number }> = [];
	const N = dim.map((d) => Math.ceil(reach / (2 * d)));
	for (let a = -N[0]!; a <= N[0]!; a++) for (let b = -N[1]!; b <= N[1]!; b++) for (let c = -N[2]!; c <= N[2]!; c++) {
		for (let p = 0; p < 8; p++) {
			const px = p & 1, py = (p >> 1) & 1, pz = p >> 2;
			const nx = Math.abs(2 * a - px), ny0 = Math.abs(b - py), ny1 = Math.abs(b), nz = Math.abs(2 * c - pz);
			const order = nx + ny0 + ny1 + nz;
			if (order === 0) continue;
			// A few centimetres of scatter per bounce stop the metallic ring of a perfect shoebox.
			const j = () => (rnd() - 0.5) * 0.05 * order;
			const dx = (1 - 2 * px) * S[0] + 2 * a * dim[0] - L[0] + j();
			const dy = (1 - 2 * py) * S[1] + 2 * b * dim[1] - L[1] + j();
			const dz = (1 - 2 * pz) * S[2] + 2 * c * dim[2] - L[2] + j();
			const r = Math.hypot(dx, dy, dz), t = r / SPEED_OF_SOUND;
			if (t > mixEnd || r < 0.3) continue;
			const fade = t < mix ? 1 : Math.cos(((t - mix) / (mixEnd - mix)) * Math.PI * 0.5);
			const side = dx / r;
			images.push({
				t, itd: side * 0.00032, nw: nx + nz, nf: ny0, nc: ny1,
				gl: (fade / r) * Math.sqrt(1 - 0.75 * side), gr: (fade / r) * Math.sqrt(1 + 0.75 * side),
			});
		}
	}

	const tmpL = new Float32Array(len), tmpR = new Float32Array(len);
	const put = (buf: Float32Array, t: number, g: number) => {
		const at = t * sampleRate, i = Math.floor(at), f = at - i;
		if (i < 0 || i + 1 >= len) return;
		buf[i] = buf[i]! + g * (1 - f); buf[i + 1] = buf[i + 1]! + g * f;
	};
	const sigma0 = Math.sqrt((4 * Math.PI * SPEED_OF_SOUND) / v / sampleRate);
	const mixAt = Math.floor(mix * sampleRate), mixLen = Math.floor((mixEnd - mix) * sampleRate);
	for (let band = 0; band < 6; band++) {
		tmpL.fill(0); tmpR.fill(0);
		const rW = Math.sqrt(1 - alphaWall(s, band)), rF = Math.sqrt(1 - ABSORPTION[s.floor][band]!), rC = Math.sqrt(1 - alphaCeiling(s, band));
		for (const im of images) {
			const g = rW ** im.nw * rF ** im.nf * rC ** im.nc * Math.exp(-0.5 * AIR_M[band]! * im.t * SPEED_OF_SOUND);
			put(tmpL, im.t + im.itd, g * im.gl); put(tmpR, im.t - im.itd, g * im.gr);
		}
		// Two bare parallel walls throw the sound from side to side: a train of slaps, one ear and then the other.
		if (s.flutter > 0) {
			const across = Math.min(s.width, s.depth), trip = across / SPEED_OF_SOUND;
			for (let n = 2; n * trip < len / sampleRate; n++) {
				const g = (s.flutter * 0.42 * (rW * 0.965) ** n) / Math.sqrt(n * across);
				if (g < 1e-4) break;
				put(tmpL, n * trip, n & 1 ? g : g * 0.35); put(tmpR, n * trip, n & 1 ? g * 0.35 : g);
			}
		}
		const k = Math.exp(-6.9078 / (rt[band]! * sampleRate));
		let env = sigma0 * k ** mixAt;
		for (let i = mixAt; i < len; i++) {
			const up = i - mixAt < mixLen ? Math.sin(((i - mixAt) / mixLen) * Math.PI * 0.5) : 1;
			// Uniform noise times sqrt(3) has unit variance.
			const g = env * up * 3.4641;
			tmpL[i] = tmpL[i]! + (rnd() - 0.5) * g; tmpR[i] = tmpR[i]! + (rnd() - 0.5) * g;
			env *= k;
		}
		// Band = LP(upper edge) - LP(lower edge). The six bands add up to a flat response.
		for (const [src, out] of [[tmpL, left], [tmpR, right]] as const) {
			if (band > 0) {
				const low = src.slice(); lowpass2(low, BAND_HZ[band]! / Math.SQRT2, sampleRate);
				for (let i = 0; i < len; i++) out[i] = out[i]! - low[i]!;
			}
			if (band < 5) lowpass2(src, BAND_HZ[band]! * Math.SQRT2, sampleRate);
			else lowpass2(src, s.topHz, sampleRate); // air and soft furniture above the last measured band
			for (let i = 0; i < len; i++) out[i] = out[i]! + src[i]!;
		}
		yield;
	}
	const fadeN = Math.floor(sampleRate * 0.03);
	for (let i = 0; i < fadeN; i++) { const g = i / fadeN; left[len - 1 - i] = left[len - 1 - i]! * g; right[len - 1 - i] = right[len - 1 - i]! * g; }
	return { left, right, sampleRate };
}

export function buildImpulseResponse(s: AcousticSpace, sampleRate: number): ImpulseResponse {
	const it = impulseResponseSteps(s, sampleRate);
	for (;;) { const r = it.next(); if (r.done) return r.value; }
}
