/** Buses, room reverb, master chain, and the lazily made sample library. Works on a live or an offline context. */
import { impulseResponseSteps, spaceKey, type AcousticSpace, type ImpulseResponse } from "./acoustics.ts";
import * as synth from "./synth.ts";
import type { FloorSurface, PropMaterial } from "./synth.ts";

/** Runs small jobs between frames. Offline contexts have no frames, so there the jobs run at once. */
export class IdleQueue {
	private jobs: Array<Iterator<unknown>> = [];
	private scheduled = false;
	private disposed = false;
	constructor(private readonly immediate: boolean) {}

	add(job: Iterator<unknown>, urgent = false): void {
		if (this.immediate) { while (!job.next().done); return; }
		if (urgent) this.jobs.unshift(job); else this.jobs.push(job);
		this.schedule();
	}

	dispose(): void { this.disposed = true; this.jobs = []; }

	private schedule(): void {
		if (this.scheduled || this.disposed || this.jobs.length === 0) return;
		this.scheduled = true;
		const run = () => {
			this.scheduled = false;
			if (this.disposed) return;
			const job = this.jobs[0];
			let done = true;
			try { done = job?.next().done ?? true; } catch (e) { console.warn("[audio] a background job failed", e); }
			if (done && job) this.jobs.splice(this.jobs.indexOf(job), 1);
			this.schedule();
		};
		if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 250 });
		else setTimeout(run, 16);
	}
}

export type SampleKey =
	| `step:${FloorSurface}:${"heel" | "toe"}:${number}`
	| `impact:${PropMaterial}:${number}`
	| `breath:${"in" | "out"}:${number}`
	| `${"creak" | "glug" | "handling" | "relay" | "lightfail" | "ballast"}:${number}`
	| `${"key" | "bigkey" | "lamp"}:${number}`
	| `hurt:${"f" | "m"}:${number}`
	| `batcrack:${number}`
	| `wallbreak:${number}`
	| `wallfall:${number}`
	| `life:${synth.LifeKind}:${number}`
	| `hann:${number}:${number}`
	| "tick" | "compressor" | "cloth" | "elevator" | "power:up" | "power:down";

export class SampleLibrary {
	private readonly buffers = new Map<SampleKey, AudioBuffer>();
	constructor(private readonly ctx: BaseAudioContext) {}

	get(key: SampleKey): AudioBuffer {
		let b = this.buffers.get(key);
		if (!b) {
			const data = this.make(key);
			b = this.ctx.createBuffer(1, data.length, this.ctx.sampleRate);
			b.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
			this.buffers.set(key, b);
		}
		return b;
	}

	/** The long bed of air, in many short steps. It is not in the library: only RoomBeds plays it. */
	*air(): Generator<void, AudioBuffer> {
		const data = yield* synth.airLoopSteps(this.ctx.sampleRate), b = this.ctx.createBuffer(1, data.length, this.ctx.sampleRate);
		b.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
		return b;
	}

	/** Makes everything that a player can trigger, one sample per idle slice. */
	*warm(): Generator<void> {
		const keys: SampleKey[] = [];
		for (let i = 0; i < synth.KEY_VARIANTS; i++) keys.push(`key:${i}`, `bigkey:${i % 3}`);
		for (const s of ["carpet", "terrazzo", "tile"] as const) for (let i = 0; i < synth.STEP_VARIANTS; i++) keys.push(`step:${s}:heel:${i}`, `step:${s}:toe:${i}`);
		for (const m of ["ceramic", "paper", "plastic", "metal", "wood", "glass"] as const) for (let i = 0; i < synth.IMPACT_VARIANTS; i++) keys.push(`impact:${m}:${i}`);
		for (let i = 0; i < 3; i++) keys.push(`breath:in:${i}`, `breath:out:${i}`, `creak:${i}`, `glug:${i}`, `handling:${i}`, `relay:${i}`, `lightfail:${i}`);
		for (const k of ["door", "cough", "phone", "capsule", "chair"] as const) for (let i = 0; i < synth.LIFE_VARIANTS; i++) keys.push(`life:${k}:${i}`);
		for (let i = 0; i < 3; i++) keys.push(`lamp:${i}`, `batcrack:${i}`, `wallbreak:${i}`, `wallfall:${i}`);
		for (let i = 0; i < synth.HURT_VARIANTS; i++) keys.push(`hurt:f:${i}`, `hurt:m:${i}`);
		keys.push("tick", "elevator", "power:down", "power:up");
		for (const k of keys) { this.get(k); yield; }
	}

	private make(key: SampleKey): Float32Array {
		const sr = this.ctx.sampleRate, p = key.split(":"), n = Number(p[p.length - 1]);
		switch (p[0]) {
			case "step": return synth.footstep(p[1] as FloorSurface, p[2] as "heel" | "toe", sr, 1000 + n * 17 + (p[2] === "toe" ? 500 : 0));
			case "impact": return synth.impact(p[1] as PropMaterial, sr, 3000 + n * 31);
			case "breath": return synth.breath(p[1] === "in", sr, 5000 + n * 7);
			case "creak": return synth.creak(sr, 6000 + n * 13);
			case "glug": return synth.coolerGlug(sr, 6500 + n);
			case "handling": return synth.handling(sr, 7000 + n * 3);
			case "relay": return synth.relayClunk(sr, 7500 + n);
			case "lightfail": return synth.lightFail(sr, 8000 + n * 5);
			case "ballast": return synth.ballastLoop(sr, 8500 + n);
			case "hann": return synth.hannNoise(sr, Number(p[1]) / 1000, 9000 + n);
			case "key": return synth.keyClick(sr, 9500 + n * 11, false);
			case "bigkey": return synth.keyClick(sr, 9700 + n * 11, true);
			case "lamp": return synth.lampRelay(sr, 9800 + n * 7);
			case "life": return synth.distantLife(p[1] as synth.LifeKind, sr, 9900 + n * 19);
			case "batcrack": return synth.batCrack(sr, 10200 + n * 23);
			case "wallbreak": return synth.wallBreak(sr, 11300 + n * 29);
			case "wallfall": return synth.wallFall(sr, 11900 + n * 31);
			case "hurt": return synth.hurt(p[1] === "f", sr, 10400 + n * 7919);
			case "tick": return synth.clockTick(sr);
			case "compressor": return synth.compressorLoop(sr);
			case "cloth": return synth.clothLoop(sr);
			case "elevator": return synth.distantElevator(sr);
			default: return key === "power:up" ? synth.powerSweep(sr) : synth.powerCut(sr);
		}
	}
}

/** A quiet office at night: about 20 dB below a voice at 1.5 m. */
const BEDS_LEVEL = 0.3;
export const VOICE_LEVEL = 0.8;
const FADE_SEC = 0.4;
const curve = (up: boolean) => Float32Array.from({ length: 33 }, (_, i) => (up ? Math.sin : Math.cos)((i / 32) * Math.PI * 0.5)) as Float32Array<ArrayBuffer>;
const FADE_IN = curve(true), FADE_OUT = curve(false);

/** One pair of convolvers for the whole game. On a new room the idle one gets the new response, then they cross over. */
export class RoomReverb {
	readonly input: GainNode;
	private readonly slots: Array<{ conv: ConvolverNode; gain: GainNode; key: string }>;
	private active = 0;
	private busyUntil = 0;
	private fading = false;
	private wanted: AcousticSpace | null = null;
	private readonly responses = new Map<string, AudioBuffer>();
	private readonly building = new Set<string>();

	constructor(private readonly ctx: BaseAudioContext, out: AudioNode, private readonly queue: IdleQueue) {
		this.input = ctx.createGain();
		this.slots = [0, 1].map(() => {
			const conv = ctx.createConvolver(), gain = ctx.createGain();
			conv.normalize = false; // the responses carry the real level of each room
			gain.gain.value = 0;
			conv.connect(gain); gain.connect(out);
			return { conv, gain, key: "" };
		});
	}

	get currentKey(): string { return this.slots[this.active]!.key; }

	prepare(space: AcousticSpace, urgent = false): void {
		const key = spaceKey(space);
		if (this.responses.has(key) || (this.building.has(key) && !urgent)) return;
		this.building.add(key);
		this.queue.add(this.build(space, key), urgent);
	}

	setSpace(space: AcousticSpace): void {
		this.wanted = space;
		this.prepare(space, true);
	}

	/** Call often. Starts a waiting crossover, and unplugs the silent convolver so that it costs nothing. */
	update(now: number): void {
		if (now < this.busyUntil) return;
		if (this.fading) {
			this.fading = false;
			this.input.disconnect(this.slots[1 - this.active]!.conv);
		}
		if (!this.wanted) return;
		const key = spaceKey(this.wanted), buffer = this.responses.get(key), cur = this.slots[this.active]!;
		if (key === cur.key) { this.wanted = null; return; }
		if (!buffer) return;
		this.wanted = null;
		const next = this.slots[1 - this.active]!;
		next.conv.buffer = buffer; next.key = key;
		this.input.connect(next.conv);
		if (cur.key === "") next.gain.gain.setValueAtTime(1, now);
		else {
			cur.gain.gain.setValueCurveAtTime(FADE_OUT, now, FADE_SEC);
			next.gain.gain.setValueCurveAtTime(FADE_IN, now, FADE_SEC);
			this.fading = true;
			// The tail of the old room must end before its convolver is unplugged.
			this.busyUntil = now + FADE_SEC + 0.05;
		}
		this.active = 1 - this.active;
	}

	private *build(space: AcousticSpace, key: string): Generator<void> {
		if (this.responses.has(key)) return;
		const ir: ImpulseResponse = yield* impulseResponseSteps(space, this.ctx.sampleRate);
		const b = this.ctx.createBuffer(2, ir.left.length, ir.sampleRate);
		b.copyToChannel(ir.left as Float32Array<ArrayBuffer>, 0); b.copyToChannel(ir.right as Float32Array<ArrayBuffer>, 1);
		this.responses.set(key, b);
		this.building.delete(key);
	}
}

export class MixGraph {
	readonly beds: GainNode;
	readonly foley: GainNode;
	readonly fx: GainNode;
	readonly voice: GainNode;
	readonly master: GainNode;
	readonly reverb: RoomReverb;

	constructor(private readonly ctx: BaseAudioContext, queue: IdleQueue, volume: number) {
		const gain = (v: number) => { const g = ctx.createGain(); g.gain.value = v; return g; };
		const mix = gain(1);
		this.beds = gain(BEDS_LEVEL); this.foley = gain(1); this.fx = gain(1); this.voice = gain(VOICE_LEVEL);
		for (const b of [this.beds, this.foley, this.fx, this.voice]) b.connect(mix);
		const wet = gain(1);
		wet.connect(mix);
		this.reverb = new RoomReverb(ctx, wet, queue);

		const glue = ctx.createDynamicsCompressor();
		glue.threshold.value = -20; glue.knee.value = 14; glue.ratio.value = 2.2; glue.attack.value = 0.012; glue.release.value = 0.2;
		const limiter = ctx.createDynamicsCompressor();
		limiter.threshold.value = -7; limiter.knee.value = 2; limiter.ratio.value = 20; limiter.attack.value = 0.001; limiter.release.value = 0.08;
		// The limiter has an attack time, so the first millisecond of a gunshot passes. This curve is the hard ceiling:
		// straight up to -4 dBFS, then a bend that never goes above -1.6 dBFS.
		const clip = ctx.createWaveShaper();
		const knee = 0.63, ceiling = 0.83;
		clip.curve = Float32Array.from({ length: 4097 }, (_, i) => {
			const x = (i / 2048 - 1) * 1, a = Math.abs(x);
			return Math.sign(x) * (a < knee ? a : knee + (ceiling - knee) * Math.tanh((a - knee) / (ceiling - knee)));
		}) as Float32Array<ArrayBuffer>;
		clip.oversample = "4x";
		this.master = gain(volume);
		mix.connect(glue); glue.connect(limiter); limiter.connect(clip); clip.connect(this.master); this.master.connect(ctx.destination);
	}

	/** Beds step back while somebody speaks. */
	duckBeds(on: boolean): void {
		this.beds.gain.setTargetAtTime(BEDS_LEVEL * (on ? 0.42 : 1), this.ctx.currentTime, on ? 0.09 : 0.45);
	}
}
