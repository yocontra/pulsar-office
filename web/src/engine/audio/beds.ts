/** The sound of the building when nobody makes a sound. */
import type { FloorLayout, Vec3 } from "../FloorLayout.ts";
import type { SpaceKind } from "./acoustics.ts";
import { lightPanelPositions, nearestPoints } from "./lightPanels.ts";
import type { SampleKey, SampleLibrary } from "./mix.ts";
import { pickVariant } from "./rng.ts";
import { LIFE_VARIANTS, type LifeKind } from "./synth.ts";
import { computePropagation, OPEN_LOWPASS_HZ, sameSpace } from "./propagation.ts";

export type PlaySpot = (key: SampleKey, pos: Vec3, opts: { gain: number; ref: number; max: number; priority: number; rate?: number }) => void;

/** Supply air per room: the duct (level, low-pass) and the grille (level, band). High ceilings hiss bright, carpet wings are dull. */
const AIR: Record<SpaceKind, readonly [duct: number, ductHz: number, hiss: number, hissLo: number, hissHi: number]> = {
	// Noise with treble, or noise that swells, is heard as wind. So the air is one steady, low tone colour at the edge of hearing.
	lobby: [0.03, 150, 0, 2100, 12000],
	hall: [0.03, 160, 0, 1500, 7600],
	wing: [0.024, 150, 0, 1700, 6800],
	conf: [0.018, 150, 0, 1500, 6000],
	coffee: [0.024, 150, 0, 2300, 10500],
	weapons: [0.024, 130, 0, 2700, 11500],
	boss: [0.014, 130, 0, 1400, 5200],
};
/** What stays when the mains are off: the ground outside, at the edge of hearing. */
const DEAD_AIR = 0.004;
const HUM_LEVEL = 0.2;
const CRT_LEVEL = 0.02;
/** Peak at the ear of a sound from another room, before the walls take the top away. */
const LIFE_LEVEL: Record<LifeKind, number> = { door: 0.024, cough: 0.019, phone: 0.011, capsule: 0.015, chair: 0.018 };
const LIFE = Object.keys(LIFE_LEVEL) as LifeKind[];

interface Emitter { gain: GainNode; filter: BiquadFilterNode; panner: PannerNode; at: Vec3 | null; freeAt: number; level: number }

export class RoomBeds {
	private readonly airGain: GainNode;
	private readonly airFilter: BiquadFilterNode;
	private readonly hissGain: GainNode;
	private readonly hissLo: BiquadFilterNode;
	private readonly hissHi: BiquadFilterNode;
	private readonly airIn: ChannelMergerNode;
	private airReady = false;
	private nextLife: number;
	private lastLife = -1;
	private nextLamp = 0;
	private lamp: Vec3 = { x: 0, y: 2.6, z: 0 };
	private readonly hum: Emitter[] = [];
	private readonly crt: Emitter;
	private readonly cooler: Emitter;
	private readonly boiler: Emitter;
	private readonly sources: AudioScheduledSourceNode[] = [];
	private layout: FloorLayout | null = null;
	private panels: Vec3[] = [];
	private failed: Vec3[] = [];
	private zone: SpaceKind = "lobby";
	private powered = true;
	private at: Vec3 = { x: 0, y: 1.68, z: 0 };
	private nextSlow = 0;
	private nextPlace = 0;
	private nextCreak: number;
	private nextLift: number;
	private nextGlug: number;
	private nextTick = 0;
	private coolerUntil = 0;
	private coolerOn = true;

	constructor(private readonly ctx: BaseAudioContext, private readonly out: AudioNode, private readonly lib: SampleLibrary, private readonly spot: PlaySpot) {
		const now = ctx.currentTime;
		this.nextCreak = now + 25 + Math.random() * 50;
		this.nextLift = now + 35 + Math.random() * 60;
		this.nextGlug = now + 12 + Math.random() * 30;
		this.nextLife = now + 15 + Math.random() * 30;
		// The same loop from two places gives two channels with no common part: the air is all around, not in the head.
		this.airGain = ctx.createGain(); this.airGain.gain.value = 0;
		this.airFilter = ctx.createBiquadFilter(); this.airFilter.type = "lowpass"; this.airFilter.frequency.value = 700; this.airFilter.Q.value = 0.4;
		this.hissGain = ctx.createGain(); this.hissGain.gain.value = 0;
		this.hissLo = ctx.createBiquadFilter(); this.hissLo.type = "highpass"; this.hissLo.frequency.value = 2000; this.hissLo.Q.value = 0.5;
		this.hissHi = ctx.createBiquadFilter(); this.hissHi.type = "lowpass"; this.hissHi.frequency.value = 8000; this.hissHi.Q.value = 0.4;
		this.airIn = ctx.createChannelMerger(2);
		this.airIn.connect(this.airFilter); this.airFilter.connect(this.airGain); this.airGain.connect(out);
		this.airIn.connect(this.hissLo); this.hissLo.connect(this.hissHi); this.hissHi.connect(this.hissGain); this.hissGain.connect(out);

		for (let i = 0; i < 3; i++) this.hum.push(this.emitter(this.loop(lib.get(`ballast:${i}`), i * 0.31), 1.1, 1.9));
		this.cooler = this.emitter(this.loop(lib.get("compressor"), 0), 0.9, 1.2);
		this.boiler = this.emitter(null, 0.9, 1.2);
		this.boiler.filter.type = "bandpass"; this.boiler.filter.Q.value = 0.8;
		// 15.734 kHz: the line frequency of NTSC. Skipped where the context cannot carry it.
		const whine = ctx.createOscillator();
		whine.frequency.value = Math.min(15734, ctx.sampleRate * 0.45);
		whine.start(); this.sources.push(whine);
		this.crt = this.emitter(whine, 0.5, 2);
		this.crt.filter.frequency.value = OPEN_LOWPASS_HZ;
	}

	/** Makes the long air loop between frames, then starts it. Give this to the idle queue. */
	*start(): Generator<void> {
		const air = yield* this.lib.air();
		this.loop(air, 0).connect(this.airIn, 0, 0); this.loop(air, 10.3).connect(this.airIn, 0, 1);
		this.loop(air, 17.9).connect(this.boiler.filter);
		this.airReady = true; this.nextSlow = 0;
	}

	setLayout(layout: FloorLayout): void {
		this.layout = layout;
		this.panels = lightPanelPositions(layout);
		this.nextPlace = 0;
	}

	/** Real light positions, when the renderer has a different set from the ceiling grid. */
	setLightPanels(panels: readonly Vec3[]): void { this.panels = panels.map((p) => ({ ...p })); this.nextPlace = 0; }

	/** This light no longer hums. */
	failLight(pos: Vec3): void {
		const p = nearestPoints(this.panels, pos, 1, 3)[0];
		if (p) this.failed.push(p);
		this.nextPlace = 0;
	}

	setZone(zone: SpaceKind): void { if (zone !== this.zone) { this.zone = zone; this.nextSlow = 0; this.nextPlace = 0; } }

	setPowered(on: boolean): void {
		if (on) this.failed = [];
		this.powered = on;
		const t = this.ctx.currentTime;
		if (!on) {
			for (const e of [...this.hum, this.crt, this.cooler, this.boiler]) { e.at = null; e.level = 0; this.ramp(e.gain.gain, 0, t, 0.015); }
			// The dampers shut: every hum and all the air stop together, so that the silence is an event.
			this.ramp(this.airGain.gain, DEAD_AIR, t, 0.05); this.ramp(this.airFilter.frequency, 110, t, 0.05); this.ramp(this.hissGain.gain, 0, t, 0.03);
			this.nextLamp = t + 1.6 + Math.random();
			this.nextLife = Math.max(this.nextLife, t + 3.5);
			this.lamp = { ...(nearestPoints(this.panels, this.at, 6, 12).at(-1) ?? { x: this.at.x + 3, y: 2.6, z: this.at.z - 3 }) };
		} else {
			this.nextSlow = t + 0.8; this.nextPlace = t + 1.1; // the tubes strike after the relay
		}
	}

	update(now: number, listener: Vec3): void {
		this.at = listener;
		if (now >= this.nextSlow && this.powered && this.airReady) {
			this.nextSlow = now + 3 + Math.random() * 4;
			const [duct, ductHz, hiss, lo, hi] = AIR[this.zone], sway = () => 1;
			this.ramp(this.airGain.gain, duct * sway(), now, 1.1); this.ramp(this.airFilter.frequency, ductHz * sway(), now, 0.9);
			this.ramp(this.hissGain.gain, hiss * sway(), now, 1.4); this.ramp(this.hissLo.frequency, lo, now, 0.5); this.ramp(this.hissHi.frequency, hi * sway(), now, 0.9);
			// Old ballasts drift. Without this a hum is a test tone.
			for (const e of this.hum) if (e.level > 0) this.ramp(e.gain.gain, HUM_LEVEL * (0.75 + Math.random() * 0.5), now, 1.2);
		}
		const layout = this.layout;
		if (!layout) return;
		if (now >= this.nextPlace) { this.nextPlace = now + 0.22; this.place(layout, listener, now); }
		if (now >= this.nextLife) { this.nextLife = now + 25 + Math.random() * 50; this.life(layout, listener); }
		if (!this.powered && now >= this.nextLamp) {
			this.nextLamp = now + 1.8 + Math.random() * 4.2;
			this.spot(`lamp:${Math.floor(Math.random() * 3)}`, this.lamp, { gain: 0.07 + Math.random() * 0.03, ref: 2, max: 30, priority: 2, rate: 0.94 + Math.random() * 0.12 });
		}
		if (now >= this.nextCreak) {
			this.nextCreak = now + 40 + Math.random() * 95;
			const a = Math.random() * Math.PI * 2, r = 4 + Math.random() * 6;
			this.spot(`creak:${Math.floor(Math.random() * 3)}`, { x: listener.x + Math.cos(a) * r, y: 3.4, z: listener.z + Math.sin(a) * r }, { gain: 0.05 + Math.random() * 0.05, ref: 2, max: 20, priority: 1, rate: 0.8 + Math.random() * 0.35 });
		}
		if (now >= this.nextLift) {
			this.nextLift = now + 75 + Math.random() * 110;
			if (this.powered) this.spot("elevator", { x: 0, y: 1.6, z: layout.lobby.maxZ + 1.5 }, { gain: 0.11, ref: 3, max: 45, priority: 1 });
		}
		if (now >= this.nextGlug) {
			this.nextGlug = now + 22 + Math.random() * 45;
			this.spot(`glug:${Math.floor(Math.random() * 3)}`, { ...layout.coffeeRoom.coolerPos, y: 1.15 }, { gain: 0.16, ref: 1, max: 16, priority: 1, rate: 0.9 + Math.random() * 0.2 });
		}
		// The wall clock of the Boss: only when you are in the room.
		if (this.zone === "boss" && now >= this.nextTick) {
			this.nextTick = Math.max(now, this.nextTick + 1 > now ? this.nextTick + 1 : now + 1);
			const b = layout.bossOffice;
			this.spot("tick", { x: b.center.x, y: 2.1, z: b.maxZ - 0.1 }, { gain: 0.04, ref: 1.2, max: 14, priority: 0, rate: Math.floor(now) % 2 ? 1 : 0.93 });
		}
	}

	dispose(): void { for (const s of this.sources) { try { s.stop(); } catch {} s.disconnect(); } }

	/** Somebody else, in a room that is not yours. The doorways and walls of the real floor filter it. */
	private life(layout: FloorLayout, listener: Vec3): void {
		this.lastLife = pickVariant(LIFE.length, this.lastLife);
		const kind = LIFE[this.lastLife]!;
		if (kind === "capsule" && !this.powered) return; // no blower
		const rooms = [...layout.rooms, ...layout.conferenceRooms, layout.coffeeRoom, layout.bossOffice, layout.weaponsRoom];
		// A few tries for a room at a believable distance. No match means a quiet moment.
		for (let i = 0; i < 6; i++) {
			const r = rooms[Math.floor(Math.random() * rooms.length)]!, u = 0.2 + Math.random() * 0.6, v = 0.2 + Math.random() * 0.6;
			const pos = { x: r.minX + (r.maxX - r.minX) * u, y: 1.1, z: r.minZ + (r.maxZ - r.minZ) * v };
			const p = computePropagation(layout, listener, pos);
			if (p.walls === 0 || p.pathLength < 7 || p.pathLength > 42) continue;
			const ref = 3, near = LIFE_LEVEL[kind] * (0.7 + Math.random() * 0.5) * (12 / (12 + p.pathLength)) * 1.8;
			this.spot(`life:${kind}:${Math.floor(Math.random() * LIFE_VARIANTS)}`, pos, { gain: Math.min(1.4, (near * Math.max(ref, p.pathLength)) / ref / p.directGain), ref, max: 60, priority: 2, rate: 0.93 + Math.random() * 0.14 });
			return;
		}
	}

	private place(layout: FloorLayout, listener: Vec3, now: number): void {
		if (!this.powered) return;
		const near = nearestPoints(this.panels, listener, this.hum.length, 9, (p) => !this.failed.includes(p) && sameSpace(layout, listener, p));
		// Emitters that already sit at a wanted panel stay. The others fade out, move, and fade in.
		const free = this.hum.filter((e) => !(e.at && near.includes(e.at)));
		for (const p of near) {
			if (this.hum.some((e) => e.at === p)) continue;
			const e = free.find((f) => f.level === 0 && now >= f.freeAt);
			if (!e) continue;
			e.at = p; e.level = HUM_LEVEL;
			this.move(e, p);
			this.ramp(e.gain.gain, HUM_LEVEL, now, 0.12);
		}
		for (const e of free) if (e.level > 0 && !(e.at && near.includes(e.at))) { e.level = 0; e.at = null; e.freeAt = now + 0.5; this.ramp(e.gain.gain, 0, now, 0.09); }

		let tube: Vec3 | null = null, best = 2.6;
		const test = (p: Vec3) => { const d = Math.hypot(p.x - listener.x, p.z - listener.z); if (d < best) { best = d; tube = p; } };
		for (const r of layout.rooms) {
			if (listener.x < r.minX || listener.x > r.maxX || listener.z < r.minZ || listener.z > r.maxZ) continue;
			for (const d of r.desks) test(d.terminalPos);
		}
		if (this.zone === "boss") test(layout.bossOffice.managerPcPos);
		if (tube && this.crt.at !== tube && this.crt.level > 0) { this.crt.level = 0; this.crt.at = null; this.ramp(this.crt.gain.gain, 0, now, 0.05); }
		else if (tube && this.crt.level === 0) { this.crt.at = tube; this.crt.level = CRT_LEVEL; this.move(this.crt, { ...(tube as Vec3), y: 1.05 }); this.ramp(this.crt.gain.gain, CRT_LEVEL, now, 0.15); }
		else if (!tube && this.crt.level > 0) { this.crt.level = 0; this.crt.at = null; this.ramp(this.crt.gain.gain, 0, now, 0.1); }

		if (now >= this.coolerUntil) {
			if (this.coolerUntil > 0) this.coolerOn = !this.coolerOn;
			this.coolerUntil = now + (this.coolerOn ? 40 : 30) + Math.random() * 30;
		}
		this.machine(layout, this.cooler, { ...layout.coffeeRoom.coolerPos, y: 0.4 }, this.coolerOn ? 0.075 : 0, listener, now);
		this.machine(layout, this.boiler, { ...layout.coffeeRoom.counterPos, y: 1.1 }, 0.06, listener, now, 340);
	}

	private machine(layout: FloorLayout, e: Emitter, pos: Vec3, level: number, listener: Vec3, now: number, centre = 0): void {
		const p = computePropagation(layout, listener, pos), g = p.pathLength > 16 ? 0 : level * p.directGain;
		if (g === 0 && e.level === 0) return;
		e.level = g;
		this.move(e, p.virtualPos);
		this.ramp(e.gain.gain, g, now, 0.18);
		this.ramp(e.filter.frequency, centre || Math.min(1200, p.lowpassHz), now, 0.18);
	}

	private loop(buffer: AudioBuffer, offset: number): AudioBufferSourceNode {
		const s = this.ctx.createBufferSource();
		s.buffer = buffer; s.loop = true; s.start(0, offset % buffer.duration);
		this.sources.push(s);
		return s;
	}

	private emitter(src: AudioNode | null, ref: number, rolloff: number): Emitter {
		const gain = this.ctx.createGain(), filter = this.ctx.createBiquadFilter(), panner = this.ctx.createPanner();
		gain.gain.value = 0; filter.type = "lowpass"; filter.frequency.value = 6000;
		panner.panningModel = "equalpower"; panner.distanceModel = "inverse"; panner.refDistance = ref; panner.rolloffFactor = rolloff; panner.maxDistance = 30;
		src?.connect(filter); filter.connect(gain); gain.connect(panner); panner.connect(this.out);
		return { gain, filter, panner, at: null, freeAt: 0, level: 0 };
	}

	private move(e: Emitter, p: Vec3): void {
		const t = this.ctx.currentTime;
		e.panner.positionX.setTargetAtTime(p.x, t, 0.03); e.panner.positionY.setTargetAtTime(p.y, t, 0.03); e.panner.positionZ.setTargetAtTime(p.z, t, 0.03);
	}

	private ramp(p: AudioParam, v: number, now: number, tau: number): void { p.cancelScheduledValues(now); p.setTargetAtTime(v, now, tau); }
}
