/** The sounds of the player's own body: shoes, clothes, breath, and the object in the hand. */
import type { WeaponKind } from "../../../../src/shared/firing.ts";
import type { Vec3 } from "../FloorLayout.ts";
import type { SampleKey, SampleLibrary } from "./mix.ts";
import { pickVariant } from "./rng.ts";
import { STEP_VARIANTS, type FloorSurface } from "./synth.ts";

export interface FoleyShot { gain: number; delay?: number; rate?: number; pan?: number; lowpassHz?: number; priority: number; wet?: number }
export type PlayOwn = (key: SampleKey, shot: FoleyShot) => void;

/** Peak levels that make the three floors equally "one step" loud to the ear, not equal in dB. */
export const STEP_LEVEL: Record<FloorSurface, number> = { carpet: 0.19, terrazzo: 0.2, tile: 0.18 };

/** Heel and toe of one step. Speed makes it louder, brighter, and shorter between heel and toe. */
export function planStep(speed: number, weight = 1): { heel: number; toe: number; gap: number; lowpassHz: number } {
	const s = Math.max(0.3, Math.min(8, speed));
	return {
		heel: Math.min(1.5, 0.62 + 0.11 * s) * weight,
		toe: Math.min(1.1, 0.34 + 0.08 * s) * weight,
		gap: Math.max(0.035, 0.135 - 0.0125 * s),
		lowpassHz: Math.min(16000, 3500 + 1900 * s),
	};
}

export class PlayerFoley {
	private readonly last = new Map<string, number>();
	private readonly cloth: GainNode;
	private readonly clothSource: AudioBufferSourceNode;
	private left = false;
	private held: WeaponKind | null = null;
	private vx = 0;
	private vz = 0;
	private rub = 0;
	private clothLevel = 0;
	private exertion = 0;
	private inhaleNext = true;
	private nextBreath = 0;
	/** Horizontal speed in m/s, from the listener. */
	speed = 0;

	constructor(private readonly ctx: BaseAudioContext, bus: AudioNode, lib: SampleLibrary, private readonly play: PlayOwn) {
		this.cloth = ctx.createGain(); this.cloth.gain.value = 0;
		this.clothSource = ctx.createBufferSource();
		this.clothSource.buffer = lib.get("cloth"); this.clothSource.loop = true; this.clothSource.start();
		this.clothSource.connect(this.cloth); this.cloth.connect(bus);
	}

	setHeld(kind: WeaponKind | null): void { this.held = kind; }

	step(surface: FloorSurface, speed: number, weight = 1): void {
		this.left = !this.left;
		const p = planStep(speed, weight), level = STEP_LEVEL[surface], pan = this.left ? -0.16 : 0.16;
		this.play(`step:${surface}:heel:${this.variant(`${surface}h`, STEP_VARIANTS)}`, { gain: level * p.heel * this.jitter(1.5), rate: 0.95 + Math.random() * 0.1, pan, lowpassHz: p.lowpassHz, priority: 3, wet: 1 });
		this.play(`step:${surface}:toe:${this.variant(`${surface}t`, STEP_VARIANTS)}`, { gain: level * p.toe * this.jitter(1.5), rate: 0.95 + Math.random() * 0.1, delay: p.gap * (0.9 + Math.random() * 0.2), pan, lowpassHz: p.lowpassHz, priority: 2, wet: 1 });
		// Cloth is heard when somebody starts to run, not on each step and not on a look around: there it sounds like a fault.
		this.rub = Math.min(1.2, this.rub + Math.max(0, speed - 4) * 0.05);
		if (this.held && Math.random() < 0.35 + speed * 0.06) this.handle(0.03 + speed * 0.006);
	}

	jump(surface: FloorSurface): void {
		this.play(`step:${surface}:toe:${this.variant(`${surface}t`, STEP_VARIANTS)}`, { gain: STEP_LEVEL[surface] * 0.95, rate: 0.92, priority: 3, wet: 1 });
		this.rub = 1.2;
		if (this.held) this.handle(0.06);
	}

	land(surface: FloorSurface, impact: number): void {
		const w = Math.max(0.7, Math.min(1.7, impact / 3.4));
		this.step(surface, 5, w); // two shoes, a few ms apart
		this.play(`step:${surface}:heel:${this.variant(`${surface}h`, STEP_VARIANTS)}`, { gain: STEP_LEVEL[surface] * w, delay: 0.018, rate: 0.84, pan: this.left ? 0.16 : -0.16, priority: 3, wet: 1 });
		if (this.held) this.handle(0.09);
	}

	/** Small sound of the object in the hand. */
	handle(gain = 0.07): void { this.play(`handling:${this.variant("handling", 3)}`, { gain: gain * this.jitter(2), rate: this.held === "bat" ? 0.7 : 0.9 + Math.random() * 0.2, lowpassHz: this.held === "bat" ? 2400 : 9000, priority: 1, wet: 0.5 }); }

	/** Speed, acceleration and turn rate drive cloth and breath. `dt` in seconds. */
	update(now: number, dt: number, moved: Vec3, turn: number): void {
		const vx = moved.x / dt, vz = moved.z / dt, speed = Math.hypot(vx, vz);
		if (speed > 14) return; // fast travel is not a run
		const accel = Math.hypot(vx - this.vx, vz - this.vz) / dt, k = 1 - Math.exp(-dt / 0.06);
		this.vx += (vx - this.vx) * k; this.vz += (vz - this.vz) * k;
		this.speed = Math.hypot(this.vx, this.vz);

		const want = Math.min(1, Math.max(0, accel - 2) * 0.004);
		this.rub = Math.max(want, this.rub * Math.exp(-dt / 0.13));
		const level = this.rub < 0.02 ? 0 : 0.055 * Math.min(1, this.rub);
		if (Math.abs(level - this.clothLevel) > 0.008 || (level === 0 && this.clothLevel !== 0)) {
			this.clothLevel = level;
			this.cloth.gain.cancelScheduledValues(now); this.cloth.gain.setTargetAtTime(level, now, 0.035);
		}

		// About 9 s of running to be out of breath, about 14 s to recover.
		this.exertion = Math.max(0, Math.min(1, this.exertion + (this.speed > 5 ? dt / 9 : -dt / 14)));
		if (this.exertion > 0.22 && now >= this.nextBreath) {
			const e = this.exertion, kind = this.inhaleNext ? "in" : "out";
			this.play(`breath:${kind}:${this.variant(`b${kind}`, 3)}`, { gain: (kind === "in" ? 0.05 : 0.075) * (0.25 + e), rate: 0.92 + e * 0.22, priority: 2, wet: 0.4 });
			this.nextBreath = now + (kind === "in" ? 0.62 : 0.95) * (1.55 - 0.75 * e);
			this.inhaleNext = !this.inhaleNext;
		}
	}

	dispose(): void { try { this.clothSource.stop(); } catch {} this.clothSource.disconnect(); }

	private jitter(db: number): number { return 10 ** (((Math.random() * 2 - 1) * db) / 20); }
	private variant(pool: string, count: number): number {
		const v = pickVariant(count, this.last.get(pool) ?? -1);
		this.last.set(pool, v);
		return v;
	}
}
