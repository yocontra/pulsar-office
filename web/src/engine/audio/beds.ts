/** The sound of the building when nobody makes a sound. */
import type { FloorLayout, Vec3 } from "../FloorLayout.ts";
import type { SpaceKind } from "./acoustics.ts";
import { lightPanelPositions, nearestPoints } from "./lightPanels.ts";
import type { SampleKey, SampleLibrary } from "./mix.ts";
import { computePropagation, OPEN_LOWPASS_HZ, sameSpace } from "./propagation.ts";

export type PlaySpot = (key: SampleKey, pos: Vec3, opts: { gain: number; ref: number; max: number; priority: number; rate?: number }) => void;

/** Supply air per room: level, and how much of the hiss at the grille gets through. */
const AIR: Record<SpaceKind, readonly [level: number, lowpassHz: number]> = {
	hall: [0.1, 1100], lobby: [0.075, 620], wing: [0.062, 850], conf: [0.055, 1500], coffee: [0.05, 700], weapons: [0.066, 300], boss: [0.03, 380],
};
const HUM_LEVEL = 0.05;
const CRT_LEVEL = 0.0032;

interface Emitter { gain: GainNode; filter: BiquadFilterNode; panner: PannerNode; at: Vec3 | null; freeAt: number; level: number }

export class RoomBeds {
	private readonly airGain: GainNode;
	private readonly airFilter: BiquadFilterNode;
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
		// The same loop from two places gives two channels with no common part: the air is all around, not in the head.
		this.airGain = ctx.createGain(); this.airGain.gain.value = 0;
		this.airFilter = ctx.createBiquadFilter(); this.airFilter.type = "lowpass"; this.airFilter.frequency.value = 700; this.airFilter.Q.value = 0.4;
		const merge = ctx.createChannelMerger(2), air = lib.get("hvac");
		[0, 2.7].forEach((offset, ch) => { const s = this.loop(air, offset); s.connect(merge, 0, ch); });
		merge.connect(this.airFilter); this.airFilter.connect(this.airGain); this.airGain.connect(out);

		for (let i = 0; i < 3; i++) this.hum.push(this.emitter(this.loop(lib.get(`ballast:${i}`), i * 0.31), 1.1, 1.3));
		this.cooler = this.emitter(this.loop(lib.get("compressor"), 0), 0.9, 1.2);
		this.boiler = this.emitter(this.loop(air, 4.1), 0.9, 1.2);
		this.boiler.filter.type = "bandpass"; this.boiler.filter.Q.value = 0.8;
		// 15.734 kHz: the line frequency of NTSC. Skipped where the context cannot carry it.
		const whine = ctx.createOscillator();
		whine.frequency.value = Math.min(15734, ctx.sampleRate * 0.45);
		whine.start(); this.sources.push(whine);
		this.crt = this.emitter(whine, 0.5, 2);
		this.crt.filter.frequency.value = OPEN_LOWPASS_HZ;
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
			// The fan has mass: the air dies away with it.
			this.ramp(this.airGain.gain, 0.004, t, 0.9); this.ramp(this.airFilter.frequency, 120, t, 0.8);
			this.nextSlow = t + 6;
		} else {
			this.nextSlow = t + 0.8; this.nextPlace = t + 1.1; // the tubes strike after the relay
		}
	}

	update(now: number, listener: Vec3): void {
		if (now >= this.nextSlow) {
			this.nextSlow = now + 3 + Math.random() * 4;
			const [level, hz] = AIR[this.zone], sway = 1 + (Math.random() - 0.5) * 0.36;
			this.ramp(this.airGain.gain, this.powered ? level * sway : 0.004, now, this.powered ? 1.1 : 2);
			if (this.powered) this.ramp(this.airFilter.frequency, hz * (1 + (Math.random() - 0.5) * 0.3), now, 0.9);
		}
		const layout = this.layout;
		if (!layout) return;
		if (now >= this.nextPlace) { this.nextPlace = now + 0.22; this.place(layout, listener, now); }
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
			this.spot(`impact:wood:${Math.floor(now) % 2}`, { x: b.center.x, y: 2.1, z: b.maxZ - 0.1 }, { gain: 0.022, ref: 1.2, max: 14, priority: 0, rate: 1.9 });
		}
	}

	dispose(): void { for (const s of this.sources) { try { s.stop(); } catch {} s.disconnect(); } }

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

	private emitter(src: AudioNode, ref: number, rolloff: number): Emitter {
		const gain = this.ctx.createGain(), filter = this.ctx.createBiquadFilter(), panner = this.ctx.createPanner();
		gain.gain.value = 0; filter.type = "lowpass"; filter.frequency.value = 6000;
		panner.panningModel = "equalpower"; panner.distanceModel = "inverse"; panner.refDistance = ref; panner.rolloffFactor = rolloff; panner.maxDistance = 30;
		src.connect(filter); filter.connect(gain); gain.connect(panner); panner.connect(this.out);
		return { gain, filter, panner, at: null, freeAt: 0, level: 0 };
	}

	private move(e: Emitter, p: Vec3): void {
		const t = this.ctx.currentTime;
		e.panner.positionX.setTargetAtTime(p.x, t, 0.03); e.panner.positionY.setTargetAtTime(p.y, t, 0.03); e.panner.positionZ.setTargetAtTime(p.z, t, 0.03);
	}

	private ramp(p: AudioParam, v: number, now: number, tau: number): void { p.cancelScheduledValues(now); p.setTargetAtTime(v, now, tau); }
}
