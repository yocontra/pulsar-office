import { describe, expect, it } from "bun:test";
import type { OfficeAgent } from "../src/shared/types.ts";
import { buildFloorLayout } from "../web/src/engine/FloorLayout.ts";
import { ABSORPTION, allSpaces, buildImpulseResponse, makeSpace, roomRt60, sabineRt60, type SpaceKind } from "../web/src/engine/audio/acoustics.ts";
import { planStep } from "../web/src/engine/audio/foley.ts";
import { lightPanelPositions, nearestPoints } from "../web/src/engine/audio/lightPanels.ts";
import { computePropagation, countWalls, occlusionFor, OPEN_LOWPASS_HZ } from "../web/src/engine/audio/propagation.ts";
import { makeRng, pickVariant } from "../web/src/engine/audio/rng.ts";
import { AIR_LOOP_SEC, airLoopSteps, ballastLoop, compressorLoop, distantLife, footstep, impact, type FloorSurface, type PropMaterial } from "../web/src/engine/audio/synth.ts";
import { VoicePool, type Voice } from "../web/src/engine/audio/voices.ts";

const SR = 48000;
const layout = buildFloorLayout([] as OfficeAgent[], ["alpha", "beta", "gamma"]);
const mid = (b: { minX: number; maxX: number; minZ: number; maxZ: number }, y = 1.6) => ({ x: (b.minX + b.maxX) / 2, y, z: (b.minZ + b.maxZ) / 2 });

/** Share of the energy above a frequency, from a direct DFT on a grid. */
function centroid(x: Float32Array): number {
	let num = 0, den = 0;
	for (let f = 60; f < 12000; f *= 1.12) {
		let re = 0, im = 0;
		for (let i = 0; i < x.length; i++) { const p = (2 * Math.PI * f * i) / SR; re += x[i]! * Math.cos(p); im += x[i]! * Math.sin(p); }
		const e = (re * re + im * im) * f; // equal weight per octave step
		num += e * Math.log(f); den += e;
	}
	return Math.exp(num / den);
}

describe("room acoustics", () => {
	it("keeps mid-band RT60 of each room in the range of real rooms of that type", () => {
		const range: Record<SpaceKind, [number, number]> = {
			wing: [0.35, 0.7], conf: [0.3, 0.7], boss: [0.3, 0.7], coffee: [0.45, 1.0], weapons: [0.5, 1.2], hall: [0.6, 1.3], lobby: [0.75, 1.6],
		};
		for (const [kind, [lo, hi]] of Object.entries(range) as Array<[SpaceKind, [number, number]]>) {
			const t = roomRt60(makeSpace(kind)), mid = (t[2] + t[3]) / 2;
			expect(mid, kind).toBeGreaterThan(lo);
			expect(mid, kind).toBeLessThan(hi);
		}
	});

	it("matches a Sabine sum done by hand", () => {
		const s = makeSpace("wing", 10, 3.25, 10), a = 100 * ABSORPTION.carpet[3]
			+ 100 * (ABSORPTION.mineralCeiling[3] * (1 - s.lightFraction) + ABSORPTION.glass[3] * s.lightFraction) + 130 * ABSORPTION.paintedPanel[3] + 24 * ABSORPTION.upholstery[3];
		expect(sabineRt60(s)[3]).toBeCloseTo((0.161 * 325) / (a + 4 * 0.0011 * 325), 3);
	});

	it("makes the terrazzo lobby live longer than every carpet room of the real floor", () => {
		const spaces = allSpaces(layout), lobby = roomRt60(spaces.find((s) => s.kind === "lobby")!)[3];
		for (const s of spaces) if (["wing", "conf", "boss"].includes(s.kind)) expect(lobby).toBeGreaterThan(roomRt60(s)[3] * 1.4);
	});

	it("builds a response that decays at the RT60 it was given", () => {
		for (const kind of ["lobby", "wing"] as const) {
			const s = makeSpace(kind), ir = buildImpulseResponse(s, SR), rt = roomRt60(s);
			const cum = new Float64Array(ir.left.length + 1);
			for (let i = ir.left.length - 1; i >= 0; i--) cum[i] = cum[i + 1]! + ir.left[i]! ** 2;
			const at = (db: number) => cum.findIndex((e) => 10 * Math.log10(e / cum[0]!) <= db) / SR;
			const t60 = (at(-25) - at(-5)) * 3; // T20
			expect(t60, kind).toBeGreaterThan(Math.min(...rt) * 0.7);
			expect(t60, kind).toBeLessThan(Math.max(...rt) * 1.3);
			expect(ir.left.some((v) => !Number.isFinite(v))).toBe(false);
		}
	});
});

describe("propagation", () => {
	it("never gets louder or brighter with more walls or a longer detour", () => {
		for (const d of [0, 0.05, 0.4, 2, 9]) for (let w = 0; w < 6; w++) {
			const a = occlusionFor(w, d), more = occlusionFor(w + 1, d), longer = occlusionFor(w, d + 0.5);
			expect(more.directGain).toBeLessThanOrEqual(a.directGain);
			expect(more.lowpassHz).toBeLessThanOrEqual(a.lowpassHz);
			expect(longer.directGain).toBeLessThanOrEqual(a.directGain);
			expect(longer.lowpassHz).toBeLessThanOrEqual(a.lowpassHz);
		}
	});

	it("is open inside one room and through an open doorway in line", () => {
		const r = layout.rooms[0]!, c = mid(r);
		expect(computePropagation(layout, c, { ...c, x: c.x + 2 })).toMatchObject({ directGain: 1, lowpassHz: OPEN_LOWPASS_HZ, walls: 0 });
		const door = r.door.pos, inside = { x: door.x - r.door.normalX * 2, y: 1.6, z: door.z }, outside = { x: door.x + r.door.normalX * 1.2, y: 1.6, z: door.z };
		expect(countWalls(layout, outside.x, outside.z, inside.x, inside.z)).toBe(0);
		expect(computePropagation(layout, outside, inside).directGain).toBe(1);
	});

	it("brings sound from another room in through the doorway, darker and at the real path length", () => {
		const r = layout.rooms[0]!, src = mid(r), me = { x: 0, y: 1.68, z: r.door.pos.z + 5 };
		const p = computePropagation(layout, me, src), straight = Math.hypot(src.x - me.x, src.z - me.z);
		expect(p.directGain).toBeLessThan(0.8);
		expect(p.lowpassHz).toBeLessThan(4000);
		expect(p.pathLength).toBeGreaterThan(straight);
		const angle = (q: { x: number; z: number }) => Math.atan2(q.x - me.x, q.z - me.z);
		const toDoor = Math.abs(angle(p.virtualPos) - angle(r.door.pos)), toSource = Math.abs(angle(p.virtualPos) - angle(src));
		expect(toDoor).toBeLessThan(0.25);
		expect(toDoor).toBeLessThan(toSource);
		expect(Math.hypot(p.virtualPos.x - me.x, p.virtualPos.z - me.z)).toBeCloseTo(p.pathLength, 3);
	});

	it("does not jump while the listener walks past and into a doorway", () => {
		const r = layout.rooms[0]!, src = mid(r);
		let last: ReturnType<typeof computePropagation> | null = null;
		for (let i = 0; i <= 160; i++) {
			const t = i / 160, me = { x: r.door.pos.x + r.door.normalX * (1.2 - 2.4 * t), y: 1.68, z: r.door.pos.z + 3 * (1 - t) ** 2 };
			const p = computePropagation(layout, me, src);
			// Inside the 0.2 m of the wall itself the walls of the frame can come and go by one.
			if (last) expect(Math.abs(20 * Math.log10(p.directGain / last.directGain))).toBeLessThan(4.5);
			last = p;
		}
		expect(last!.directGain).toBe(1);
	});
});

describe("voices and variation", () => {
	const voice = (priority: number, startedAt: number, endsAt = 100): Voice => ({ priority, startedAt, endsAt });

	it("never holds more voices than the limit, and steals the least important, then the oldest", () => {
		const stolen: Voice[] = [], pool = new VoicePool<Voice>(3, (v) => stolen.push(v), () => {});
		const a = voice(2, 0), b = voice(1, 1), c = voice(1, 2);
		for (const v of [a, b, c]) expect(pool.add(v)).toBe(true);
		expect(pool.add(voice(3, 3))).toBe(true);
		expect(stolen).toEqual([b]);
		expect(pool.size).toBe(3);
		expect(pool.canPlay(0, 4)).toBe(false);
		expect(pool.add(voice(0, 4))).toBe(false);
		for (let i = 0; i < 200; i++) { pool.add(voice(3, 5 + i * 0.01)); expect(pool.size).toBeLessThanOrEqual(3); }
	});

	it("frees voices that ended", () => {
		let ended = 0;
		const pool = new VoicePool<Voice>(2, () => { throw new Error("nothing to steal"); }, () => ended++);
		pool.add(voice(1, 0, 1)); pool.add(voice(1, 0, 1));
		expect(pool.add(voice(0, 2, 3))).toBe(true);
		expect(ended).toBe(2);
	});

	it("never picks the same sample twice in a row and uses all of them", () => {
		const rnd = makeRng(5), seen = new Set<number>();
		for (let i = 0, last = -1; i < 500; i++) { const v = pickVariant(6, last, rnd); expect(v).not.toBe(last); expect(v).toBeLessThan(6); seen.add(v); last = v; }
		expect(seen.size).toBe(6);
	});

	it("makes a faster step louder, brighter and tighter", () => {
		const walk = planStep(1.5), run = planStep(7.2);
		expect(run.heel).toBeGreaterThan(walk.heel);
		expect(run.lowpassHz).toBeGreaterThan(walk.lowpassHz);
		expect(run.gap).toBeLessThan(walk.gap);
	});
});

describe("synthesis", () => {
	it("orders the floors by brightness: carpet, terrazzo, tile", () => {
		const c = (s: FloorSurface) => [0, 1, 2].reduce((a, i) => a + centroid(footstep(s, "heel", SR, 1000 + i * 17)), 0) / 3;
		const carpet = c("carpet"), terrazzo = c("terrazzo"), tile = c("tile");
		expect(terrazzo).toBeGreaterThan(carpet * 3);
		expect(tile).toBeGreaterThan(terrazzo * 1.15);
	});

	it("gives a metal hit no note: the ring has no strong partial, and the variants do not share one", () => {
		// The strongest 1/24-octave line between 60 and 360 ms, against the sum of all of them.
		const peak = (x: Float32Array) => {
			let best = 0, at = 0, sum = 0;
			for (let f = 200; f < 8000; f *= 2 ** (1 / 24)) {
				let re = 0, im = 0;
				for (let i = Math.floor(SR * 0.06); i < Math.min(x.length, SR * 0.36); i++) { const p = (2 * Math.PI * f * i) / SR; re += x[i]! * Math.cos(p); im += x[i]! * Math.sin(p); }
				const e = re * re + im * im;
				sum += e;
				if (e > best) { best = e; at = f; }
			}
			return { at, share: best / sum };
		};
		const hits = [0, 1, 2, 3].map((i) => peak(impact("metal", SR, 3000 + i * 31)));
		for (const h of hits) expect(h.share).toBeLessThan(0.45);
		expect(new Set(hits.map((h) => Math.round(h.at))).size).toBeGreaterThan(2);
	});

	it("starts and ends each one-shot at zero and keeps it below full scale", () => {
		const all = [...(["carpet", "terrazzo", "tile"] as const).map((s) => footstep(s, "toe", SR, 3)), ...(["ceramic", "paper", "plastic", "metal", "wood", "glass"] as PropMaterial[]).map((m) => impact(m, SR, 3)), ...(["door", "cough", "phone", "capsule", "chair"] as const).map((k) => distantLife(k, SR, 3))];
		for (const x of all) {
			expect(Math.abs(x[0]!)).toBeLessThan(0.01);
			expect(Math.abs(x[x.length - 1]!)).toBeLessThan(0.01);
			expect(x.every((v) => Math.abs(v) <= 0.91)).toBe(true);
		}
	});

	it("loops without a step at the seam, and the air does not repeat for 20 s", () => {
		const it = airLoopSteps(SR);
		let step = it.next();
		while (!step.done) step = it.next();
		const air = step.value;
		expect(AIR_LOOP_SEC).toBeGreaterThanOrEqual(20);
		expect(air.length).toBe(SR * AIR_LOOP_SEC);
		for (const x of [air, ballastLoop(SR, 1), compressorLoop(SR)]) {
			let max = 0;
			for (let i = 1; i < x.length; i++) max = Math.max(max, Math.abs(x[i]! - x[i - 1]!));
			expect(Math.abs(x[0]! - x[x.length - 1]!)).toBeLessThanOrEqual(max);
		}
	});

	it("finds the light panels above the listener, nearest first", () => {
		const me = { ...mid(layout.rooms[0]!), y: 1.68 }, near = nearestPoints(lightPanelPositions(layout), me, 3, 9);
		expect(near).toHaveLength(3);
		const d = near.map((p) => Math.hypot(p.x - me.x, p.z - me.z));
		expect(d[0]).toBeLessThanOrEqual(d[1]!);
		expect(d[2]).toBeLessThan(5);
	});
});
