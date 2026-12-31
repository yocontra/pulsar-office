import type { FloorLayout, Vec3 } from "./FloorLayout.ts";
import type { WeaponKind } from "../../../src/shared/firing.ts";
import { acousticSpaceAt, allSpaces, makeSpace, spaceKey } from "./audio/acoustics.ts";
import { RoomBeds } from "./audio/beds.ts";
import { planStep, PlayerFoley, STEP_LEVEL } from "./audio/foley.ts";
import { IdleQueue, MixGraph, SampleLibrary, VOICE_LEVEL, type SampleKey } from "./audio/mix.ts";
import { computePropagation, OPEN_LOWPASS_HZ, sameSpace } from "./audio/propagation.ts";
import { pickVariant } from "./audio/rng.ts";
import { HURT_VARIANTS, IMPACT_VARIANTS, KEY_VARIANTS, STEP_VARIANTS, type FloorSurface, type PropMaterial } from "./audio/synth.ts";
import { VoicePool, type Voice } from "./audio/voices.ts";

export type { PropMaterial } from "./audio/synth.ts";

export type AudioZone = "wing" | "coffee" | "hall" | "lobby" | "boss" | "conf" | "weapons";

const VOLUME_STORAGE_KEY = "pulsar-office.audio-volume";
const MUTED_STORAGE_KEY = "pulsar-office.audio-muted";

/** What the engine calls the floors. "stone" is the terrazzo of the lobby. */
type StepSurface = "carpet" | "stone" | "tile";
const FLOOR: Record<StepSurface, FloorSurface> = { carpet: "carpet", stone: "terrazzo", tile: "tile" };

/** Direct sound to room sound. 1 would be the exact physical ratio, which is wetter than a close game mix wants. */
const REVERB_TRIM = 0.6;
/** Room on a voice. Carpet, partitions and ceiling tile leave little: the words stay in front of it. */
const VOICE_ROOM = 0.16;
/** One-shot voices at the same time. The least important and oldest one gives way. */
const MAX_VOICES = 28;
/** The older one-shots give their wet part as a small number; this one means "as the room does it". */
const NATURAL_WET = 0.16;

/** Peak level of a 4 m/s hit, at the reference distance. */
const IMPACT_LEVEL: Record<PropMaterial, number> = { ceramic: 0.42, paper: 0.2, plastic: 0.3, metal: 0.42, wood: 0.4, glass: 0.4 };
/** A colleague's step at 1.8 m, relative to your own. */
const AGENT_STEP = 1.3;

interface OneShot extends Voice {
	input: GainNode;
	nodes: AudioNode[];
}

interface SpotOptions {
	ref?: number;
	max?: number;
	rolloff?: number;
	/** Seconds until the voice can be cleaned up. */
	dur: number;
	priority?: number;
	wet?: number;
}

interface AgentAudioChannel {
	panner: PannerNode;
	send: GainNode;
	propagated: string;
	filter: BiquadFilterNode;
	gain: GainNode;
	analyser: AnalyserNode;
	data: Uint8Array<ArrayBuffer>;
	speaking: boolean;
	lastTypeAt: number;
	lastSwivelAt: number;
	position: Vec3;
}

function readStoredVolume(): number {
	try {
		const raw = localStorage.getItem(VOLUME_STORAGE_KEY);
		if (raw !== null) {
			const n = Number(raw);
			if (Number.isFinite(n)) return Math.max(0, Math.min(1, n));
		}
	} catch {}
	return 0.80;
}

function readStoredMuted(): boolean {
	try {
		return localStorage.getItem(MUTED_STORAGE_KEY) === "1";
	} catch {
		return false;
	}
}

export class SpatialAudio {
	private nextWhoosh = 0;
	/** Knocks of falling things that were heard just now. */
	private knocks = 0;
	private knockAt = 0;
	private readonly hurtAt = new Map<string, number>();
	private ctx: BaseAudioContext | null = null;
	private busSum: GainNode | null = null;
	private mix: MixGraph | null = null;
	private queue: IdleQueue | null = null;
	private lib: SampleLibrary | null = null;
	private beds: RoomBeds | null = null;
	private foley: PlayerFoley | null = null;
	private layout: FloorLayout | null = null;
	private offline = false;
	private listener: Vec3 = { x: 0, y: 1.68, z: 0 };
	private listenerDir: Vec3 = { x: 0, y: 0, z: -1 };
	private lastListenerAt = 0;
	private lastSpaceAt = 0;
	private spaceKeyNow = "";
	private noiseTurn = 0;
	private readonly lastVariant = new Map<string, number>();
	private readonly voices = new VoicePool<OneShot>(
		MAX_VOICES,
		(v) => {
			// Fade for 10 ms, so that a stolen voice does not click.
			const t = this.ctx?.currentTime ?? 0;
			v.input.gain.cancelScheduledValues(t);
			v.input.gain.setTargetAtTime(0, t, 0.003);
			setTimeout(() => v.nodes.forEach((n) => n.disconnect()), 60);
		},
		(v) => v.nodes.forEach((n) => n.disconnect()),
	);
	private sfxBuffers = new Map<string, AudioBuffer>();
	private sfxLoading = false;
	/** Settles when every recorded sample is decoded or has failed. */
	sfxReady: Promise<void> = Promise.resolve();
	private sfxRoundRobin = new Map<string, number>();
	private master: GainNode | null = null;
	private currentZone: AudioZone = "lobby";
	private channels = new Map<string, AgentAudioChannel>();
	private muted = readStoredMuted();
	private started = false;
	private volume = readStoredVolume();
	private currentSpeakingId: string | null = null;
	private currentVoiceSource: AudioBufferSourceNode | null = null;
	private agentStepAt = new Map<string, number>();

	get isMuted(): boolean {
		return this.muted;
	}

	getVolume(): number {
		return this.volume;
	}

	get isReady(): boolean {
		return this.ctx !== null && this.ctx.state === "running";
	}

	/** True when a new sound can start now. */
	private get live(): boolean {
		return this.ctx !== null && !this.muted && (this.offline || this.ctx.state === "running");
	}

	unlock(): void {
		if (!this.ctx) {
			const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
			if (!Ctor) return;
			this.start(new Ctor());
		}
		if (!this.offline && this.ctx?.state === "suspended") {
			void (this.ctx as AudioContext).resume().catch(() => {});
		}
	}

	/** Runs the same graph in an OfflineAudioContext (scripts/audio/render-scenes.ts). */
	startOffline(ctx: OfflineAudioContext): void {
		this.offline = true;
		this.start(ctx);
	}

	private start(ctx: BaseAudioContext): void {
		this.ctx = ctx;
		this.queue = new IdleQueue(this.offline);
		this.lib = new SampleLibrary(ctx);
		this.mix = new MixGraph(ctx, this.queue, this.muted ? 0 : this.volume);
		this.master = this.mix.master;
		this.busSum = this.mix.fx;
		this.beds = new RoomBeds(ctx, this.mix.beds, this.lib, (key, pos, o) => this.playBuffer(key, pos, o));
		this.foley = new PlayerFoley(ctx, this.mix.foley, this.lib, (key, shot) => this.playOwn(key, shot));
		this.started = true;
		if (this.layout) this.setLayout(this.layout);
		else this.setZone(this.currentZone);
		this.queue.add(this.beds.start());
		this.queue.add(this.lib.warm());
		this.preloadSfx();
	}

	/**
	 * Give the floor plan after each rebuild. It drives the room acoustics, the doorway paths, and the places of
	 * the ballasts and tubes. Without it everything still plays, with default room sizes and no doorway paths.
	 */
	setLayout(layout: FloorLayout): void {
		this.layout = layout;
		this.spaceKeyNow = "";
		if (!this.mix) return;
		this.beds?.setLayout(layout);
		this.updateSpace();
		for (const s of allSpaces(layout)) this.mix.reverb.prepare(s);
		for (const ch of this.channels.values()) ch.propagated = "";
	}

	/** Positions of the light panels, when they differ from the ceiling grid. */
	setLightPanels(panels: readonly Vec3[]): void {
		this.beds?.setLightPanels(panels);
	}

	private updateSpace(): void {
		if (!this.layout || !this.mix) return;
		const space = acousticSpaceAt(this.layout, this.listener.x, this.listener.z), key = spaceKey(space);
		if (key === this.spaceKeyNow) return;
		this.spaceKeyNow = key;
		this.mix.reverb.setSpace(space);
		this.beds?.setZone(space.kind);
	}

	setMuted(muted: boolean): void {
		this.muted = muted;
		try {
			localStorage.setItem(MUTED_STORAGE_KEY, muted ? "1" : "0");
		} catch {}
		if (this.master && this.ctx) {
			this.master.gain.setTargetAtTime(muted ? 0 : this.volume, this.ctx.currentTime, 0.03);
		}
	}

	setVolume(vol: number): void {
		const clamped = Math.max(0, Math.min(1, Number.isFinite(vol) ? vol : 0.8));
		this.volume = clamped;
		try {
			localStorage.setItem(VOLUME_STORAGE_KEY, clamped.toFixed(2));
		} catch {}
		if (this.master && this.ctx && !this.muted) {
			this.master.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.03);
		}
	}

	setZone(zone: AudioZone): void {
		this.currentZone = zone;
		if (!this.mix || this.layout) return; // the floor plan knows better, and it knows the size
		this.mix.reverb.setSpace(makeSpace(zone));
		this.beds?.setZone(zone);
	}

	/** Voice that starts at a place. Returns the node to feed, or null when more important sounds fill the pool. */
	private makeSpot(pos: Vec3 | null, o: SpotOptions): GainNode | null {
		if (!this.ctx || !this.mix || !this.live) return null;
		const now = this.ctx.currentTime, priority = o.priority ?? 3;
		if (!this.voices.canPlay(priority, now)) return null;
		const input = this.ctx.createGain(), send = this.ctx.createGain();
		const nodes: AudioNode[] = [input, send];
		const wet = (REVERB_TRIM * (o.wet ?? NATURAL_WET)) / NATURAL_WET;
		if (pos) {
			const ref = o.ref ?? 2, p = this.layout ? computePropagation(this.layout, this.listener, pos) : null;
			let tail: AudioNode = input;
			if (p && p.walls > 0) {
				const lp = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
				lp.type = "lowpass"; lp.Q.value = 0.5; lp.frequency.value = p.lowpassHz; g.gain.value = p.directGain;
				input.connect(lp); lp.connect(g); tail = g; nodes.push(lp, g);
			}
			const panner = this.makePanner(p?.virtualPos ?? pos, ref, o.max ?? 26, o.rolloff ?? 1);
			tail.connect(panner); panner.connect(this.mix.fx); tail.connect(send); nodes.push(panner);
			send.gain.value = wet * ref * this.wetFactor(pos, p?.pathLength ?? 0);
		} else {
			// On the player: about 0.8 m from the ears.
			input.connect(this.mix.fx); input.connect(send);
			send.gain.value = wet * 0.8;
		}
		send.connect(this.mix.reverb.input);
		return this.voices.add({ priority, startedAt: now, endsAt: now + o.dur + 0.05, input, nodes }) ? input : null;
	}

	/** Sound from another room comes in through the door, so only what is left at the door excites this room. */
	private wetFactor(pos: Vec3, pathLength: number): number {
		if (!this.layout || sameSpace(this.layout, this.listener, pos)) return 1;
		return Math.min(1, 1.6 / Math.max(1, pathLength));
	}

	/** Voice inside the channel of an agent, so that it moves and is occluded with the agent. */
	private channelVoice(ch: AgentAudioChannel, dur: number, priority: number): GainNode | null {
		if (!this.ctx || !this.live) return null;
		const now = this.ctx.currentTime;
		if (!this.voices.canPlay(priority, now)) return null;
		const input = this.ctx.createGain();
		input.connect(ch.filter);
		return this.voices.add({ priority, startedAt: now, endsAt: now + dur + 0.05, input, nodes: [input] }) ? input : null;
	}

	private playBuffer(key: SampleKey, pos: Vec3, o: { gain: number; ref: number; max: number; priority: number; rate?: number; lowpassHz?: number; wet?: number }): void {
		if (!this.ctx || !this.lib || !this.live) return;
		const buffer = this.lib.get(key), rate = o.rate ?? 1;
		const out = this.makeSpot(pos, { ref: o.ref, max: o.max, dur: buffer.duration / rate, priority: o.priority, wet: o.wet });
		if (!out) return;
		out.gain.value = o.gain;
		const src = this.ctx.createBufferSource();
		src.buffer = buffer; src.playbackRate.value = rate;
		this.connectBright(src, out, o.lowpassHz);
		src.start();
	}

	/** A sound on the player's body: a little left or right, and into the room like every other sound. */
	private playOwn(key: SampleKey, o: { gain: number; delay?: number; rate?: number; pan?: number; lowpassHz?: number; priority: number; wet?: number }): void {
		if (!this.ctx || !this.mix || !this.lib || !this.live) return;
		const now = this.ctx.currentTime, buffer = this.lib.get(key), rate = o.rate ?? 1, delay = o.delay ?? 0;
		if (!this.voices.canPlay(o.priority, now)) return;
		const input = this.ctx.createGain(), pan = this.ctx.createStereoPanner(), send = this.ctx.createGain();
		input.gain.value = o.gain; pan.pan.value = o.pan ?? 0;
		send.gain.value = REVERB_TRIM * 0.8 * (o.wet ?? 1); // the shoes are 1.6 m below the ears
		input.connect(pan); pan.connect(this.mix.foley); input.connect(send); send.connect(this.mix.reverb.input);
		if (!this.voices.add({ priority: o.priority, startedAt: now, endsAt: now + delay + buffer.duration / rate + 0.05, input, nodes: [input, pan, send] })) return;
		const src = this.ctx.createBufferSource();
		src.buffer = buffer; src.playbackRate.value = rate;
		this.connectBright(src, input, o.lowpassHz);
		src.start(now + delay);
	}

	private connectBright(src: AudioNode, out: AudioNode, lowpassHz?: number): void {
		if (!lowpassHz || !this.ctx || lowpassHz > 15000) { src.connect(out); return; }
		const lp = this.ctx.createBiquadFilter();
		lp.type = "lowpass"; lp.frequency.value = lowpassHz; lp.Q.value = 0.5;
		src.connect(lp); lp.connect(out);
	}

	/** Shared noise with a smooth start and end. The older sounds used to fill a new buffer for each click. */
	private noise(sec: number): AudioBufferSourceNode {
		this.noiseTurn = (this.noiseTurn + 1) % 4;
		const n = this.ctx!.createBufferSource();
		n.buffer = this.lib!.get(`hann:${Math.round(sec * 1000)}:${this.noiseTurn}`);
		return n;
	}

	private preloadSfx(): void {
		if (this.sfxLoading || !this.ctx) return;
		this.sfxLoading = true;
		const base = import.meta.env?.BASE_URL || "./";
		const prefix = `${base.endsWith("/") ? base : `${base}/`}sfx/`;
		const names = [
			"bat-swing-0", "bat-swing-1", "bat-swing-2",
			"bat-hit-0", "bat-hit-1", "bat-hit-2", "bat-heavy",
			"saw-slash-0", "saw-slash-1", "saw-slash-2",
			"saw-hit-0", "saw-hit-1",
			"gun-shot-0", "gun-shot-1", "gun-shot-2",
			"gun-casing-0", "gun-casing-1", "gun-dryfire", "gun-reload",
			"equip-bat", "equip-saw", "equip-gun",
			"hit-confirm", "headshot-ding",
			"body-thud-0", "body-thud-1", "chair-kick",
		];
		this.sfxReady = Promise.all(names.map((name) =>
			fetch(`${prefix}${name}.mp3`)
				.then((r) => (r.ok ? r.arrayBuffer() : null))
				.then((ab) => (ab && this.ctx ? this.ctx.decodeAudioData(ab) : null))
				.then((decoded) => {
					if (decoded) this.sfxBuffers.set(name, decoded);
				})
				.catch(() => {}),
		)).then(() => {});
	}

	private playSample(
		pool: string[],
		opts?: { pos?: Vec3; gain?: number; pitchJitter?: number; gainJitterDb?: number; wet?: number; rate?: number; refDist?: number; maxDist?: number },
	): boolean {
		if (!this.ctx || !this.live) return false;
		const available = pool.filter((n) => this.sfxBuffers.has(n));
		if (available.length === 0) return false;
		const rrKey = pool[0]!;
		const idx = (this.sfxRoundRobin.get(rrKey) ?? 0) % available.length;
		this.sfxRoundRobin.set(rrKey, idx + 1);
		const buf = this.sfxBuffers.get(available[idx]!);
		if (!buf) return false;

		const pj = opts?.pitchJitter ?? 0.035;
		const rate = Math.max(0.75, Math.min(1.35, (opts?.rate ?? 1.0) * (1 + (Math.random() * 2 - 1) * pj)));
		const out = this.makeSpot(opts?.pos ?? null, { ref: opts?.refDist ?? 2.2, max: opts?.maxDist ?? 28, dur: buf.duration / rate, priority: 4, wet: opts?.wet });
		if (!out) return true;
		const gj = opts?.gainJitterDb ?? 1.2;
		out.gain.value = (opts?.gain ?? 0.8) * Math.pow(10, ((Math.random() * 2 - 1) * gj) / 20);
		const src = this.ctx.createBufferSource();
		src.buffer = buf;
		src.playbackRate.value = rate;
		src.connect(out);
		src.start();
		return true;
	}

	updateListener(pos: Vec3, forward: Vec3, up: Vec3): void {
		if (!this.ctx || !this.started) return;
		const L = this.ctx.listener;
		const t = this.ctx.currentTime, was = this.listener, dir = this.listenerDir;
		const moved = { x: pos.x - was.x, y: pos.y - was.y, z: pos.z - was.z };
		const turn = Math.hypot(forward.x - dir.x, forward.y - dir.y, forward.z - dir.z);
		if (L.positionX) {
			// Only when something changed: a still player adds no automation events.
			// A jump in direction is a click in every sound that plays. The ear follows the head within a few hundredths of a second.
			const glide = (q: AudioParam, v: number) => { if (this.lastListenerAt === 0) q.setValueAtTime(v, t); else q.setTargetAtTime(v, t, 0.025); };
			if (Math.abs(moved.x) + Math.abs(moved.y) + Math.abs(moved.z) > 1e-4 || this.lastListenerAt === 0) {
				glide(L.positionX, pos.x);
				glide(L.positionY, pos.y);
				glide(L.positionZ, pos.z);
			}
			if (turn > 1e-4 || this.lastListenerAt === 0) {
				glide(L.forwardX, forward.x);
				glide(L.forwardY, forward.y);
				glide(L.forwardZ, forward.z);
				glide(L.upX, up.x);
				glide(L.upY, up.y);
				glide(L.upZ, up.z);
			}
		} else {
			(L as unknown as { setPosition(x: number, y: number, z: number): void }).setPosition(pos.x, pos.y, pos.z);
			(L as unknown as { setOrientation(...v: number[]): void }).setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
		}
		const dt = t - this.lastListenerAt;
		if (dt < 0.004) return; // the audio clock moves in blocks; wait for a real step
		this.listener = { x: pos.x, y: pos.y, z: pos.z };
		this.listenerDir = { x: forward.x, y: forward.y, z: forward.z };
		const first = this.lastListenerAt === 0;
		this.lastListenerAt = t;
		if (t - this.lastSpaceAt > 0.1 || first) {
			this.lastSpaceAt = t;
			this.updateSpace();
			this.voices.reap(t);
		}
		this.mix?.reverb.update(t);
		if (!this.muted) this.beds?.update(t, this.listener);
		if (!first) this.foley?.update(t, Math.min(0.1, dt), moved, turn / dt);
	}

	private makePanner(pos: Vec3, refDist = 1.8, maxDist = 24.0, rolloff = 1.15): PannerNode {
		const p = this.ctx!.createPanner();
		// HRTF changes its filters in steps while the head turns: measured clicks of -24 dBFS, against -56 dBFS here.
		p.panningModel = "equalpower";
		p.distanceModel = "inverse";
		p.refDistance = refDist;
		p.maxDistance = maxDist;
		p.rolloffFactor = rolloff;
		p.positionX.value = pos.x;
		p.positionY.value = pos.y;
		p.positionZ.value = pos.z;
		return p;
	}

	private ensureChannel(agentId: string, pos: Vec3): AgentAudioChannel | null {
		if (!this.ctx || !this.busSum) return null;
		let ch = this.channels.get(agentId);
		if (!ch) {
			const panner = this.makePanner(pos, 1.8, 24.0, 1.15);
			const filter = this.ctx.createBiquadFilter();
			filter.type = "lowpass";
			filter.frequency.value = 18000;
			const gain = this.ctx.createGain();
			gain.gain.value = 1.0;
			const analyser = this.ctx.createAnalyser();
			analyser.fftSize = 256;

			analyser.connect(filter);
			filter.connect(gain);
			gain.connect(panner);
			panner.connect(this.mix!.voice);
			const send = this.ctx.createGain();
			send.gain.value = VOICE_ROOM;
			gain.connect(send);
			send.connect(this.mix!.reverb.input);

			ch = {
				panner,
				send,
				propagated: "",
				filter,
				gain,
				analyser,
				data: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
				speaking: false,
				lastTypeAt: 0,
				lastSwivelAt: 0,
				position: pos,
			};
			this.channels.set(agentId, ch);
		}
		this.placeChannel(ch, pos);
		return ch;
	}

	updateAgentPosition(agentId: string, pos: Vec3): void {
		const ch = this.channels.get(agentId);
		if (!ch || !this.ctx) return;
		this.placeChannel(ch, pos);
	}

	private placeChannel(ch: AgentAudioChannel, pos: Vec3): void {
		if (!this.ctx) return;
		ch.position = pos;
		const L = this.listener;
		// 5 cm steps: below that no ear hears a difference, and most agents sit still.
		const key = `${Math.round(pos.x * 20)},${Math.round(pos.y * 20)},${Math.round(pos.z * 20)},${Math.round(L.x * 20)},${Math.round(L.z * 20)}`;
		if (key === ch.propagated) return;
		const first = ch.propagated === "";
		ch.propagated = key;
		if (!this.layout) { this.moveChannel(ch, pos, first); return; }
		const p = computePropagation(this.layout, L, pos);
		this.applyPropagation(ch, p.directGain, p.lowpassHz, p.virtualPos, this.wetFactor(pos, p.pathLength), first);
	}

	private applyPropagation(ch: AgentAudioChannel, directGain: number, lowpassHz: number, virtualPos: Vec3, wet: number, snap = false): void {
		if (!this.ctx) return;
		const t = this.ctx.currentTime, tau = snap ? 0.001 : 0.06;
		ch.filter.frequency.setTargetAtTime(Math.min(OPEN_LOWPASS_HZ, lowpassHz), t, tau);
		ch.gain.gain.setTargetAtTime(directGain, t, tau);
		ch.send.gain.setTargetAtTime(VOICE_ROOM * wet, t, tau);
		this.moveChannel(ch, virtualPos, snap);
	}

	private moveChannel(ch: AgentAudioChannel, p: Vec3, snap: boolean): void {
		const t = this.ctx!.currentTime;
		for (const [param, v] of [[ch.panner.positionX, p.x], [ch.panner.positionY, p.y], [ch.panner.positionZ, p.z]] as const) {
			if (snap) param.setValueAtTime(v, t);
			else param.setTargetAtTime(v, t, 0.04);
		}
	}

	/** Set the path of an agent's sound by hand. With a floor plan the game does this itself for each move. */
	setPropagation(agentId: string, p: { directGain: number; lowpassHz: number; virtualPos: Vec3 }): void {
		const ch = this.channels.get(agentId);
		if (ch) this.applyPropagation(ch, p.directGain, p.lowpassHz, p.virtualPos, p.directGain);
	}

	/** Yes/no occlusion for callers without a floor plan. With a floor plan the doorway path replaces it. */
	setOcclusion(agentId: string, occluded: boolean): void {
		const ch = this.channels.get(agentId);
		if (!ch || this.layout) return;
		this.applyPropagation(ch, occluded ? 0.34 : 1, occluded ? 720 : OPEN_LOWPASS_HZ, ch.position, occluded ? 0.34 : 1);
	}

	/** Heavy vintage Data General Dasher D2 mechanical keystroke synthesized spatially. */
	playKeystroke(agentId: string, pos: Vec3, distanceToPlayer: number, kind: "key" | "space" | "return" = "key"): void {
		if (!this.ctx || !this.live) return;
		if (distanceToPlayer > 13.5) return;
		const ch = this.ensureChannel(agentId, pos);
		if (!ch) return;
		const now = this.ctx.currentTime;
		if (now - ch.lastTypeAt < 0.036) return;
		const out = this.channelVoice(ch, 0.19, 1);
		if (!out) return;
		ch.lastTypeAt = now;

		const big = kind !== "key", src = this.ctx.createBufferSource(), g = this.ctx.createGain();
		src.buffer = this.lib!.get(big ? `bigkey:${this.variant("bigkey", 3)}` : `key:${this.variant("key", KEY_VARIANTS)}`);
		src.playbackRate.value = 0.9 + Math.random() * 0.2;
		g.gain.value = (big ? 0.24 : 0.17) * (0.55 + Math.random() * 0.6);
		src.connect(g); g.connect(out);
		src.start(now);
	}

	/** Subtle hydraulic/leather swivel creak when a seated agent turns to face the operator. */
	playChairSwivel(agentId: string, pos: Vec3, distanceToPlayer: number): void {
		if (!this.ctx || !this.live) return;
		if (distanceToPlayer > 11.0) return;
		const ch = this.ensureChannel(agentId, pos);
		if (!ch) return;
		const now = this.ctx.currentTime;
		if (now - ch.lastSwivelAt < 1.8) return;
		const out = this.channelVoice(ch, 0.17, 1);
		if (!out) return;
		ch.lastSwivelAt = now;

		const squeak = this.ctx.createOscillator();
		squeak.type = "sine";
		squeak.frequency.setValueAtTime(420, now);
		squeak.frequency.exponentialRampToValueAtTime(690, now + 0.07);
		squeak.frequency.exponentialRampToValueAtTime(510, now + 0.14);
		const bp = this.ctx.createBiquadFilter();
		bp.type = "bandpass";
		bp.frequency.value = 620;
		bp.Q.value = 4.0;
		const sg = this.ctx.createGain();
		sg.gain.setValueAtTime(0.001, now);
		sg.gain.linearRampToValueAtTime(0.085, now + 0.02);
		sg.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
		squeak.connect(bp);
		bp.connect(sg);
		sg.connect(out);
		squeak.start(now);
		squeak.stop(now + 0.16);

		const n = this.noise(0.11);
		const nbp = this.ctx.createBiquadFilter();
		nbp.type = "bandpass";
		nbp.frequency.value = 900;
		nbp.Q.value = 2.2;
		const ng = this.ctx.createGain();
		ng.gain.value = 0.095;
		n.connect(nbp);
		nbp.connect(ng);
		ng.connect(out);
		n.start(now);
	}

	/** Play spatialized TTS AudioBuffer from an agent's exact 3D desk location. */
	async playVoiceBuffer(agentId: string, pos: Vec3, audioBytes: ArrayBuffer, pitchRate = 1.0): Promise<void> {
		this.unlock();
		if (!this.ctx || !this.busSum) return;
		const decoded = await this.ctx.decodeAudioData(audioBytes.slice(0));
		return this.playAudioBuffer(agentId, pos, decoded, pitchRate);
	}

	/** Play raw neural TTS Float32Array PCM samples through the agent's 3D panner & lip-sync analyser. */
	async playPcmBuffer(
		agentId: string,
		pos: Vec3,
		pcm: Float32Array,
		sampleRate: number,
		_pitchRate = 1.0,
	): Promise<void> {
		this.unlock();
		if (!this.ctx || !this.busSum || pcm.length === 0) return;
		let peak = 0;
		for (let i = 0; i < pcm.length; i++) {
			const s = Math.abs(pcm[i]!);
			if (Number.isFinite(s) && s > peak) peak = s;
		}
		const norm = peak > 0.02 ? Math.min(2.2, 0.88 / peak) : 1.0;
		const cleaned = new Float32Array(pcm.length);
		const fadeLen = Math.min(Math.floor(sampleRate * 0.004), Math.floor(pcm.length * 0.5));
		for (let i = 0; i < pcm.length; i++) {
			let s = pcm[i]!;
			if (!Number.isFinite(s)) s = 0;
			s *= norm;
			if (i < fadeLen) s *= i / fadeLen;
			else if (i >= pcm.length - fadeLen) s *= (pcm.length - 1 - i) / fadeLen;
			cleaned[i] = Math.max(-1, Math.min(1, s));
		}
		const buf = this.ctx.createBuffer(1, cleaned.length, sampleRate);
		buf.copyToChannel(cleaned as Float32Array<ArrayBuffer>, 0);
		return this.playAudioBuffer(agentId, pos, buf, 1.0);
	}

	private async playAudioBuffer(
		agentId: string,
		pos: Vec3,
		decoded: AudioBuffer,
		pitchRate = 1.0,
	): Promise<void> {
		if (!this.ctx || !this.busSum) return;
		this.stopCurrentVoice();
		const ch = this.ensureChannel(agentId, pos);
		if (!ch) return;

		const src = this.ctx.createBufferSource();
		src.buffer = decoded;
		src.playbackRate.value = Math.max(0.92, Math.min(1.08, pitchRate));

		// Subtle broadcast vocal warmth EQ + gentle room reverb send so neural speech sits inside the office
		const hp = this.ctx.createBiquadFilter();
		hp.type = "highpass";
		hp.frequency.value = 85;
		const warmth = this.ctx.createBiquadFilter();
		warmth.type = "lowshelf";
		warmth.frequency.value = 180;
		warmth.gain.value = 1.8;
		const deHarsh = this.ctx.createBiquadFilter();
		deHarsh.type = "peaking";
		deHarsh.frequency.value = 3100;
		deHarsh.Q.value = 1.4;
		deHarsh.gain.value = -2.2;

		const voiceGain = this.ctx.createGain();
		voiceGain.gain.value = 1.22;
		src.connect(hp);
		hp.connect(warmth);
		warmth.connect(deHarsh);
		deHarsh.connect(voiceGain);
		voiceGain.connect(ch.analyser);

		this.mix?.duckBeds(true);
		ch.speaking = true;
		this.currentSpeakingId = agentId;
		this.currentVoiceSource = src;

		return new Promise((resolve) => {
			src.onended = () => {
				if (this.currentVoiceSource && this.currentVoiceSource !== src && this.currentSpeakingId === agentId) {
					resolve(); // the same agent already says the next line
					return;
				}
				ch.speaking = false;
				if (this.currentSpeakingId === agentId) {
					this.currentSpeakingId = null;
					this.currentVoiceSource = null;
				}
				if (!this.currentSpeakingId) this.mix?.duckBeds(false);
				resolve();
			};
			src.start();
		});
	}

	stopCurrentVoice(): void {
		if (this.currentVoiceSource) {
			try {
				this.currentVoiceSource.stop();
			} catch {}
			this.currentVoiceSource = null;
		}
		if (this.currentSpeakingId) {
			const ch = this.channels.get(this.currentSpeakingId);
			if (ch) ch.speaking = false;
			this.currentSpeakingId = null;
		}
		this.mix?.duckBeds(false);
	}

	getSpeakingAmplitude(agentId: string): number {
		const ch = this.channels.get(agentId);
		if (!ch || !ch.speaking) return 0;
		ch.analyser.getByteTimeDomainData(ch.data);
		let sum = 0;
		for (let i = 0; i < ch.data.length; i++) {
			const v = (ch.data[i]! - 128) / 128;
			sum += v * v;
		}
		return Math.min(1, Math.sqrt(sum / ch.data.length) * 3.0);
	}

	/** Two-tone Lumon attention chime. */
	playAlertChime(pos: Vec3, urgent = true): void {
		if (!this.ctx || !this.live) return;
		const panner = this.makeSpot(pos, { ref: 2.2, max: 28, rolloff: 0.9, dur: 0.8, priority: 5 });
		if (!panner) return;
		const now = this.ctx.currentTime;
		const notes = urgent ? [523.25, 392.0] : [587.33, 880.0];
		notes.forEach((freq, idx) => {
			const osc = this.ctx!.createOscillator();
			osc.type = "sine";
			osc.frequency.value = freq;
			const g = this.ctx!.createGain();
			const t0 = now + idx * 0.16;
			g.gain.setValueAtTime(0.001, t0);
			g.gain.linearRampToValueAtTime(0.22, t0 + 0.018);
			g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.56);
			osc.connect(g);
			g.connect(panner);
			osc.onended = () => {
				if (idx === notes.length - 1) panner.disconnect();
			};
			osc.start(t0);
			osc.stop(t0 + 0.6);
		});
	}

	/** Elevator chime + sliding stainless-steel door swoosh on arrival/departure. */
	playElevator(kind: "arrive" | "depart", pos: Vec3): void {
		if (!this.ctx || !this.live) return;
		const panner = this.makeSpot(pos, { ref: 2.5, max: 28, rolloff: 0.85, dur: 1.2, priority: 5 });
		if (!panner) return;
		const now = this.ctx.currentTime;
		const notes = kind === "arrive" ? [659.25, 880.0] : [523.25, 392.0];
		notes.forEach((freq, idx) => {
			const t0 = now + idx * 0.19;
			const osc = this.ctx!.createOscillator();
			osc.type = "sine";
			osc.frequency.value = freq;
			const g = this.ctx!.createGain();
			g.gain.setValueAtTime(0.001, t0);
			g.gain.linearRampToValueAtTime(0.22, t0 + 0.01);
			g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.9);
			osc.connect(g);
			g.connect(panner);
			osc.start(t0);
			osc.stop(t0 + 0.95);
		});
		const swoosh = this.noise(0.52);
		const bp = this.ctx.createBiquadFilter();
		bp.type = "bandpass";
		bp.Q.value = 1.2;
		bp.frequency.setValueAtTime(260, now + 0.18);
		bp.frequency.exponentialRampToValueAtTime(780, now + 0.42);
		bp.frequency.exponentialRampToValueAtTime(210, now + 0.7);
		const sg = this.ctx.createGain();
		sg.gain.value = 0.18;
		swoosh.connect(bp);
		bp.connect(sg);
		sg.connect(panner);
		swoosh.onended = () => panner.disconnect();
		swoosh.start(now + 0.18);
	}

	/** Pneumatic tube launch whoosh with brass latch snap. */
	playTubeWhoosh(pos: Vec3): void {
		if (!this.ctx || !this.live) return;
		// Only for who stands at the pipe, and not again and again.
		const L = this.listener;
		if (this.ctx.currentTime < this.nextWhoosh || Math.hypot(pos.x - L.x, pos.z - L.z) > 4.5) return;
		this.nextWhoosh = this.ctx.currentTime + 25;
		const panner = this.makeSpot(pos, { ref: 1, max: 6, rolloff: 1.6, dur: 0.5, priority: 5 });
		if (!panner) return;
		const now = this.ctx.currentTime;
		const latch = this.ctx.createOscillator();
		latch.type = "triangle";
		latch.frequency.setValueAtTime(1100, now);
		latch.frequency.exponentialRampToValueAtTime(380, now + 0.03);
		const lg = this.ctx.createGain();
		lg.gain.setValueAtTime(0.09, now);
		lg.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
		latch.connect(lg);
		lg.connect(panner);
		latch.start(now);
		latch.stop(now + 0.04);

		const src = this.noise(0.48);
		const bp = this.ctx.createBiquadFilter();
		bp.type = "bandpass";
		bp.frequency.setValueAtTime(280, now);
		bp.frequency.exponentialRampToValueAtTime(620, now + 0.22);
		bp.frequency.exponentialRampToValueAtTime(300, now + 0.48);
		bp.Q.value = 1.4;
		const g = this.ctx.createGain();
		g.gain.value = 0.1;
		src.connect(bp);
		bp.connect(g);
		g.connect(panner);
		src.onended = () => panner.disconnect();
		src.start(now);
	}

	/** One step of the player: heel, then toe, left and right in turn. `speed` in m/s; by default the real speed. */
	playFootstep(surface: StepSurface = "carpet", sprinting = false, speed?: number): void {
		const v = speed ?? (this.foley && this.foley.speed > 0.4 ? this.foley.speed : sprinting ? 7.2 : 3.4);
		this.foley?.step(FLOOR[surface], v);
	}

	playJump(surface: StepSurface = "carpet"): void {
		this.foley?.jump(FLOOR[surface]);
	}

	playLand(surface: StepSurface = "carpet", impactSpeed = 4.6): void {
		this.foley?.land(FLOOR[surface], impactSpeed);
	}

	/** Tell the foley what the player holds, so that steps and landings also move the object. */
	setHeldWeapon(kind: WeaponKind | null): void {
		this.foley?.setHeld(kind);
	}

	/** A prop hits something. `speed` in m/s. */
	playImpact(pos: Vec3, speed: number, material: PropMaterial): void {
		if (speed < 0.25) return;
		// When much falls at once, single knocks melt into noise. After the first few only some are heard, and hard ones first.
		const now = performance.now();
		this.knocks = Math.max(0, this.knocks - (now - this.knockAt) / 75);
		this.knockAt = now;
		if (this.knocks > (speed > 3 ? 8 : 5)) return;
		this.knocks++;
		const v = Math.min(1.5, speed / 4), level = IMPACT_LEVEL[material];
		this.playBuffer(`impact:${material}:${this.variant(material, IMPACT_VARIANTS)}`, pos, {
			gain: 0.4 * level * v ** 1.2, ref: 1.6, max: 26, priority: 3, rate: 0.93 + Math.random() * 0.14, lowpassHz: 1800 + 3400 * speed,
		});
	}

	/** Wood on something hard enough to answer. */
	playBatCrack(pos: Vec3, heavy = false): void {
		this.playBuffer(`batcrack:${this.variant("batcrack", 3)}`, pos, { gain: heavy ? 0.85 : 0.66, ref: 2.2, max: 34, priority: 5, rate: (heavy ? 0.92 : 1) * (0.96 + Math.random() * 0.08) });
	}

	/** A wall gives way. `size` 0..1: from one board to a whole section. */
	playWallBreak(pos: Vec3, size: number, fell: boolean): void {
		const kind = fell ? "wallfall" : "wallbreak";
		this.playBuffer(`${kind}:${this.variant(kind, 3)}`, pos, { gain: (fell ? 0.5 : 0.42) + size * 0.4, ref: 2.6, max: 42, priority: 5, rate: 1.12 - size * 0.24 });
	}

	/** The cry of somebody who is hit. `id` gives each person a pitch of their own. */
	playHurt(id: string, voiceId: string, pos: Vec3, hard: boolean): void {
		const now = performance.now();
		if (now - (this.hurtAt.get(id) ?? -1e9) < 260) return;
		this.hurtAt.set(id, now);
		let h = 0;
		for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
		const own = 0.92 + ((h >>> 0) % 17) / 100, sex = /^[ab]f_/.test(voiceId) ? "f" : "m";
		this.playBuffer(`hurt:${sex}:${this.variant("hurt", HURT_VARIANTS)}`, pos, { gain: hard ? 0.62 : 0.48, ref: 1.8, max: 30, priority: 5, rate: own * (0.97 + Math.random() * 0.06) });
	}

	/** Mains off: the contactor drops, and the air, ballasts, tubes and machines stop together. */
	playPowerDown(): void {
		this.beds?.setPowered(false);
		this.playPower(false);
	}

	/** Mains on: contactor, the fan runs up, then the ballasts strike. */
	playPowerUp(): void {
		this.beds?.setPowered(true);
		this.playPower(true);
	}

	private playPower(up: boolean): void {
		const L = this.listener;
		this.playRelayClunk({ x: L.x + 2.5, y: 2.6, z: L.z + 3.5 });
		this.playBuffer(up ? "power:up" : "power:down", { x: L.x, y: 4.2, z: L.z - 0.5 }, { gain: 0.3, ref: 2.5, max: 30, priority: 6 });
	}

	/** One light panel dies. Its ballast stays silent until the power comes back. */
	playLightFail(pos: Vec3): void {
		this.beds?.failLight(pos);
		this.playBuffer(`lightfail:${this.variant("lightfail", 3)}`, pos, { gain: 0.34, ref: 2, max: 30, priority: 5, rate: 0.95 + Math.random() * 0.1 });
	}

	playRelayClunk(pos: Vec3): void {
		this.playBuffer(`relay:${this.variant("relay", 3)}`, pos, { gain: 0.62, ref: 2.6, max: 45, priority: 5, rate: 0.94 + Math.random() * 0.1 });
	}

	private variant(pool: string, count: number): number {
		const v = pickVariant(count, this.lastVariant.get(pool) ?? -1);
		this.lastVariant.set(pool, v);
		return v;
	}

	playAgentFootstep(
		agentId: string,
		pos: Vec3,
		surface: "carpet" | "stone" | "tile",
		sprinting: boolean,
		distanceToPlayer: number,
	): void {
		if (!this.ctx || !this.live) return;
		if (!this.lib || distanceToPlayer > 18) return;
		const now = this.ctx.currentTime;
		const prev = this.agentStepAt.get(agentId) ?? 0;
		if (now - prev < 0.22) return;
		this.agentStepAt.set(agentId, now);
		const ch = this.ensureChannel(agentId, pos);
		if (!ch) return;
		const floor = FLOOR[surface], step = planStep(sprinting ? 6 : 1.4), dur = 0.3;
		const out = this.channelVoice(ch, dur, 2);
		if (!out) return;
		for (const [part, gain, at] of [["heel", step.heel, 0], ["toe", step.toe, step.gap]] as const) {
			const src = this.ctx.createBufferSource(), g = this.ctx.createGain();
			src.buffer = this.lib.get(`step:${floor}:${part}:${this.variant(`agent-${floor}-${part}`, STEP_VARIANTS)}`);
			src.playbackRate.value = 0.9 + Math.random() * 0.16;
			g.gain.value = AGENT_STEP * STEP_LEVEL[floor] * gain;
			src.connect(g);
			g.connect(out);
			src.start(now + at);
		}
	}

	/** Crisp paper rustle (2D UI for dossier open, or 3D spatial on delivery). */
	playPaperRustle(pos?: Vec3): void {
		if (!this.ctx || !this.live) return;
		const target = this.makeSpot(pos ?? null, { ref: 2.0, max: 26, dur: 0.16 });
		if (!target) return;
		const now = this.ctx.currentTime;
		for (const [offset, dur] of [[0, 0.075], [0.055, 0.095]] as Array<[number, number]>) {
			const n = this.noise(dur);
			const bp = this.ctx.createBiquadFilter();
			bp.type = "bandpass";
			bp.frequency.setValueAtTime(1600, now + offset);
			bp.frequency.exponentialRampToValueAtTime(2900, now + offset + dur);
			bp.Q.value = 1.5;
			const ng = this.ctx.createGain();
			ng.gain.value = pos ? 0.20 : 0.18;
			n.connect(bp);
			bp.connect(ng);
			ng.connect(target);
			if (pos && offset > 0) n.onended = () => target.disconnect();
			n.start(now + offset);
		}
	}

	/** Subtle CRT terminal relay click for inspector open/tab/close. */
	playCrtClick(kind: "open" | "tab" | "close" = "tab"): void {
		if (!this.ctx || !this.live) return;
		const now = this.ctx.currentTime;
		const osc = this.ctx.createOscillator();
		osc.type = kind === "open" ? "square" : "triangle";
		const f0 = kind === "open" ? 1400 : kind === "tab" ? 1950 : 820;
		const f1 = kind === "open" ? 260 : kind === "tab" ? 480 : 240;
		osc.frequency.setValueAtTime(f0, now);
		osc.frequency.exponentialRampToValueAtTime(f1, now + 0.018);
		const lp = this.ctx.createBiquadFilter();
		lp.type = "lowpass";
		lp.frequency.value = 3200;
		const g = this.ctx.createGain();
		g.gain.setValueAtTime(kind === "open" ? 0.10 : 0.085, now);
		g.gain.exponentialRampToValueAtTime(0.001, now + 0.024);
		osc.connect(lp);
		lp.connect(g);
		g.connect(this.busSum!);
		osc.start(now);
		osc.stop(now + 0.03);
	}

	/** Crisp muted paper folder thud + rustle when an agent sets work output onto the Boss's walnut desk. */
	playFolderDrop(pos: Vec3): void {
		if (!this.ctx || !this.live) return;
		const panner = this.makeSpot(pos, { ref: 2.0, max: 28, rolloff: 1.0, dur: 0.15, priority: 5 });
		if (!panner) return;
		const now = this.ctx.currentTime;
		const osc = this.ctx.createOscillator();
		osc.type = "triangle";
		osc.frequency.setValueAtTime(165, now);
		osc.frequency.exponentialRampToValueAtTime(52, now + 0.09);
		const g = this.ctx.createGain();
		g.gain.setValueAtTime(0.26, now);
		g.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
		osc.connect(g);
		g.connect(panner);
		osc.onended = () => panner.disconnect();
		osc.start(now);
		osc.stop(now + 0.13);
		this.playPaperRustle(pos);
	}

	/** Tactile metallic rack click when picking up a weapon. */
	playWeaponPickup(kind: WeaponKind = "gun"): void {
		this.playEquipWeapon(kind);
	}

	/** Distinct weapon equip foley per weapon. */
	playEquipWeapon(kind: WeaponKind): void {
		this.foley?.setHeld(kind);
		if (this.playSample([`equip-${kind}`], { gain: 0.14, wet: 0.14 })) return;
		if (!this.ctx || !this.live) return;
		const now = this.ctx.currentTime;
		const osc = this.ctx.createOscillator();
		osc.type = "triangle";
		osc.frequency.setValueAtTime(kind === "bat" ? 240 : kind === "saw" ? 540 : 420, now);
		const g = this.ctx.createGain();
		g.gain.setValueAtTime(0.16, now);
		g.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
		osc.connect(g);
		g.connect(this.busSum!);
		osc.start(now);
		osc.stop(now + 0.09);
	}

	/** Multi-stage tactical sidearm reload sequence (mag drop -> insert -> slide rack). */
	playReloadSound(): void {
		this.playSample(["gun-reload"], { gain: 0.2, pitchJitter: 0.015, gainJitterDb: 0.5, wet: 0.18 });
	}

	/** Crisp empty-mag dry-fire click. */
	playDryFire(): void {
		this.playSample(["gun-dryfire"], { gain: 0.24, pitchJitter: 0.04, wet: 0.10 });
	}

	/** Delayed brass shell casing bouncing on carpet/tile. */
	playShellCasing(pos: Vec3): void {
		this.playSample(["gun-casing-0", "gun-casing-1"], { pos, gain: 0.15, pitchJitter: 0.05, wet: 0.3, refDist: 1.5, maxDist: 14 });
	}

	/** Weighty carpet body-fall thud triggered by Ragdoll floor impacts. */
	playBodyThud(pos: Vec3, impactSpeed = 3.0): void {
		const norm = Math.max(0.28, Math.min(1.0, impactSpeed / 5.5));
		this.playSample(["body-thud-0", "body-thud-1"], { pos, gain: 0.17 * norm, pitchJitter: 0.06, wet: 0.18, refDist: 2.2, maxDist: 24 });
	}

	/** Spinning swivel-chair bump/rattle when hitting a seated agent. */
	playChairKick(pos: Vec3): void {
		this.playSample(["chair-kick"], { pos, gain: 0.06, pitchJitter: 0.05, wet: 0.16, refDist: 1.8, maxDist: 18 });
	}

	/** Subtle tactile hit confirmation / metallic headshot ding. */
	playHeadshotConfirm(): void {
		this.playSample(["headshot-ding"], { gain: 0.12, pitchJitter: 0.02, wet: 0.12 });
	}

	/**
	 * Weapon sounds. The shot is the loudest thing in the building and alone reaches the limiter; the bat and the saw stay
	 * about 8 dB below it, where the limiter does not flatten them. The two compressors of the master chain add about 10 dB, so these gains look small. All of them excite the room that they are in.
	 */
	playWeaponSwing(kind: WeaponKind, heavy = false): void {
		if (kind === "bat") {
			this.playSample(["bat-swing-0", "bat-swing-1", "bat-swing-2"], {
				gain: heavy ? 0.12 : 0.09,
				rate: heavy ? 0.88 : 1.0,
				wet: 0.4,
			});
		} else if (kind === "saw") {
			this.playSample(["saw-slash-0", "saw-slash-1", "saw-slash-2"], {
				gain: 0.09,
				wet: 0.4,
			});
		} else {
			this.playSample(["gun-shot-0", "gun-shot-1", "gun-shot-2"], {
				gain: 1.5,
				pitchJitter: 0.03,
				gainJitterDb: 0.5,
				wet: 0.6,
			});
		}
	}

	/** Spatialized impact sound when a weapon connects with an agent. */
	playWeaponHit(kind: WeaponKind, pos: Vec3, heavy = false, headshot = false): void {
		if (kind === "bat") {
			const pool = heavy ? ["bat-heavy"] : ["bat-hit-0", "bat-hit-1", "bat-hit-2"];
			this.playSample(pool, { pos, gain: heavy ? 0.05 : 0.07, gainJitterDb: 0.7, wet: 0.7, refDist: 2.4, maxDist: 30 });
		} else if (kind === "saw") {
			this.playSample(["saw-hit-0", "saw-hit-1"], { pos, gain: 0.062, gainJitterDb: 0.7, wet: 0.7, refDist: 2.2, maxDist: 28 });
		} else {
			this.playSample(["hit-confirm"], { gain: 0.14, wet: 0.4 });
		}
		if (headshot) this.playHeadshotConfirm();
	}

	/** Descending Lumon termination chime + CRT power-down sweep when an agent is severed. */
	playSeveranceChime(pos: Vec3): void {
		if (!this.ctx || !this.live) return;
		const panner = this.makeSpot(pos, { ref: 2.2, max: 28, rolloff: 0.9, dur: 0.65, priority: 5 });
		if (!panner) return;
		const now = this.ctx.currentTime;
		const notes = [523.25, 440.0, 329.63];
		notes.forEach((freq, idx) => {
			const osc = this.ctx!.createOscillator();
			osc.type = "triangle";
			const t0 = now + idx * 0.12;
			osc.frequency.setValueAtTime(freq, t0);
			const g = this.ctx!.createGain();
			g.gain.setValueAtTime(0.001, t0);
			g.gain.linearRampToValueAtTime(0.24, t0 + 0.015);
			g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.35);
			osc.connect(g);
			g.connect(panner);
			osc.start(t0);
			osc.stop(t0 + 0.38);
		});
		const crt = this.ctx.createOscillator();
		crt.type = "sine";
		crt.frequency.setValueAtTime(1400, now);
		crt.frequency.exponentialRampToValueAtTime(120, now + 0.42);
		const cg = this.ctx.createGain();
		cg.gain.setValueAtTime(0.08, now);
		cg.gain.exponentialRampToValueAtTime(0.001, now + 0.44);
		crt.connect(cg);
		cg.connect(panner);
		crt.onended = () => panner.disconnect();
		crt.start(now);
		crt.stop(now + 0.46);
	}

	dispose(): void {
		this.stopCurrentVoice();
		this.queue?.dispose();
		this.beds?.dispose();
		this.foley?.dispose();
		if (this.ctx && !this.offline) void (this.ctx as AudioContext).close().catch(() => {});
		this.ctx = null;
		this.mix = null;
	}
}
