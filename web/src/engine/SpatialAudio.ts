import type { Vec3 } from "./FloorLayout.ts";
import type { WeaponKind } from "../../../src/shared/firing.ts";

export type AudioZone = "wing" | "coffee" | "hall" | "lobby" | "boss" | "conf" | "weapons";

const VOLUME_STORAGE_KEY = "pulsar-office.audio-volume";
const MUTED_STORAGE_KEY = "pulsar-office.audio-muted";

interface AgentAudioChannel {
	panner: PannerNode;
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
	private ctx: AudioContext | null = null;
	private busSum: GainNode | null = null;
	private reverbNode: ConvolverNode | null = null;
	private reverbReturn: GainNode | null = null;
	private sfxBuffers = new Map<string, AudioBuffer>();
	private sfxLoading = false;
	private sfxRoundRobin = new Map<string, number>();
	private master: GainNode | null = null;
	private ambienceGain: GainNode | null = null;
	private zoneGains: Partial<Record<"ballast" | "serverFan" | "hvac" | "coffeeBoiler" | "bossRoom" | "confHum" | "armoryDrone", GainNode>> = {};
	private currentZone: AudioZone = "lobby";
	private zoneTickTimer: ReturnType<typeof setInterval> | null = null;
	private clockTickFlip = false;
	private channels = new Map<string, AgentAudioChannel>();
	private activeSources = new Set<AudioNode>();
	private muted = readStoredMuted();
	private started = false;
	private volume = readStoredVolume();
	private currentSpeakingId: string | null = null;
	private currentVoiceSource: AudioBufferSourceNode | null = null;
	private stepFlip = false;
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

	unlock(): void {
		if (!this.ctx) {
			const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
			if (!Ctor) return;
			this.ctx = new Ctor();

			// Clean loud two-stage bus:
			// busSum -> glueCompressor -> makeupGain (1.25) -> master (volume) -> brickwall safety limiter -> destination
			this.busSum = this.ctx.createGain();
			this.busSum.gain.value = 1.0;

			const glue = this.ctx.createDynamicsCompressor();
			glue.threshold.value = -16;
			glue.knee.value = 18;
			glue.ratio.value = 4.5;
			glue.attack.value = 0.005;
			glue.release.value = 0.16;

			const makeup = this.ctx.createGain();
			makeup.gain.value = 1.25;

			this.master = this.ctx.createGain();
			this.master.gain.value = this.muted ? 0 : this.volume;

			const limiter = this.ctx.createDynamicsCompressor();
			limiter.threshold.value = -1.5;
			limiter.knee.value = 0;
			limiter.ratio.value = 20;
			limiter.attack.value = 0.001;
			limiter.release.value = 0.05;

			this.busSum.connect(glue);
			glue.connect(makeup);
			makeup.connect(this.master);
			this.master.connect(limiter);
			limiter.connect(this.ctx.destination);

			// Shared procedural office acoustic room impulse response (0.42 s carpeted early reflections)
			this.reverbNode = this.ctx.createConvolver();
			this.reverbNode.buffer = this.createOfficeImpulse(0.42);
			this.reverbReturn = this.ctx.createGain();
			this.reverbReturn.gain.value = 0.16;
			this.reverbNode.connect(this.reverbReturn);
			this.reverbReturn.connect(this.busSum);

			this.startAmbience();
			this.setZone(this.currentZone);
			this.preloadSfx();
			this.started = true;
		}
		if (this.ctx.state === "suspended") {
			void this.ctx.resume().catch(() => {});
		}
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
		if (!this.ctx || !this.ambienceGain) return;
		const t = this.ctx.currentTime;
		const targets: Record<keyof typeof this.zoneGains, number> = {
			ballast: zone === "wing" ? 0.36 : zone === "hall" || zone === "lobby" ? 0.24 : 0.08,
			serverFan: zone === "wing" ? 0.48 : zone === "conf" ? 0.14 : 0.04,
			hvac: zone === "hall" || zone === "lobby" ? 0.52 : zone === "wing" ? 0.18 : 0.12,
			coffeeBoiler: zone === "coffee" ? 0.58 : 0.0,
			bossRoom: zone === "boss" ? 0.30 : 0.0,
			confHum: zone === "conf" ? 0.34 : 0.0,
			armoryDrone: zone === "weapons" ? 0.38 : 0.0,
		};
		for (const [key, g] of Object.entries(this.zoneGains)) {
			if (g) g.gain.setTargetAtTime(targets[key as keyof typeof targets] ?? 0, t, 0.35);
		}
	}

	private createOfficeImpulse(durationSec = 0.42): AudioBuffer {
		const sr = this.ctx!.sampleRate;
		const len = Math.floor(sr * durationSec);
		const buf = this.ctx!.createBuffer(2, len, sr);
		for (let ch = 0; ch < 2; ch++) {
			const data = buf.getChannelData(ch);
			for (let i = 0; i < len; i++) {
				const t = i / sr;
				data[i] = (Math.random() * 2 - 1) * Math.exp(-6.9 * t / durationSec) * 0.45;
			}
			// Carpeted-office early reflections
			const taps: Array<[number, number]> = ch === 0
				? [[0.0085, 0.55], [0.017, 0.36], [0.029, 0.24], [0.044, 0.14]]
				: [[0.0102, 0.52], [0.0195, 0.34], [0.032, 0.22], [0.047, 0.13]];
			for (const [sec, amp] of taps) {
				const idx = Math.floor(sr * sec);
				if (idx < len) data[idx] = (data[idx] ?? 0) + amp;
			}
		}
		return buf;
	}

	private preloadSfx(): void {
		if (this.sfxLoading || !this.ctx) return;
		this.sfxLoading = true;
		const base = import.meta.env.BASE_URL || "./";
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
		for (const name of names) {
			void fetch(`${prefix}${name}.mp3`)
				.then((r) => (r.ok ? r.arrayBuffer() : null))
				.then((ab) => (ab && this.ctx ? this.ctx.decodeAudioData(ab) : null))
				.then((decoded) => {
					if (decoded) this.sfxBuffers.set(name, decoded);
				})
				.catch(() => {});
		}
	}

	private playSample(
		pool: string[],
		opts?: { pos?: Vec3; gain?: number; pitchJitter?: number; gainJitterDb?: number; wet?: number; rate?: number; refDist?: number; maxDist?: number },
	): boolean {
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return false;
		const available = pool.filter((n) => this.sfxBuffers.has(n));
		if (available.length === 0) return false;
		const rrKey = pool[0]!;
		const idx = (this.sfxRoundRobin.get(rrKey) ?? 0) % available.length;
		this.sfxRoundRobin.set(rrKey, idx + 1);
		const buf = this.sfxBuffers.get(available[idx]!);
		if (!buf) return false;

		const src = this.ctx.createBufferSource();
		src.buffer = buf;
		const pj = opts?.pitchJitter ?? 0.035;
		const rate = (opts?.rate ?? 1.0) * (1 + (Math.random() * 2 - 1) * pj);
		src.playbackRate.value = Math.max(0.75, Math.min(1.35, rate));

		const gj = opts?.gainJitterDb ?? 1.2;
		const jitterGain = Math.pow(10, ((Math.random() * 2 - 1) * gj) / 20);
		const g = this.ctx.createGain();
		g.gain.value = (opts?.gain ?? 0.8) * jitterGain;
		src.connect(g);

		const wet = opts?.wet ?? 0.14;
		if (opts?.pos) {
			const panner = this.makePanner(opts.pos, opts.refDist ?? 2.2, opts.maxDist ?? 28, 1.0);
			g.connect(panner);
			panner.connect(this.busSum);
			if (this.reverbNode && wet > 0) {
				const send = this.ctx.createGain();
				send.gain.value = wet;
				g.connect(send);
				send.connect(this.reverbNode);
				src.onended = () => {
					panner.disconnect();
					send.disconnect();
				};
			} else {
				src.onended = () => panner.disconnect();
			}
		} else {
			g.connect(this.busSum);
			if (this.reverbNode && wet > 0) {
				const send = this.ctx.createGain();
				send.gain.value = wet;
				g.connect(send);
				send.connect(this.reverbNode);
				src.onended = () => send.disconnect();
			}
		}
		src.start();
		return true;
	}

	private createPinkNoiseBuffer(seconds = 2): AudioBuffer {
		const len = Math.floor(this.ctx!.sampleRate * seconds);
		const buf = this.ctx!.createBuffer(1, len, this.ctx!.sampleRate);
		const d = buf.getChannelData(0);
		let b0 = 0;
		for (let i = 0; i < len; i++) {
			const white = Math.random() * 2 - 1;
			b0 = 0.99 * b0 + white * 0.055;
			d[i] = b0 * 0.9;
		}
		return buf;
	}

	private startAmbience(): void {
		if (!this.ctx || !this.busSum) return;
		const g = this.ctx.createGain();
		g.gain.value = 0.085;
		g.connect(this.busSum);
		this.ambienceGain = g;

		const noiseBuf = this.createPinkNoiseBuffer(2.5);

		// 1. Fluorescent ballast hum (60 Hz + 120 Hz)
		const ballast = this.ctx.createGain();
		ballast.gain.value = 0.24;
		ballast.connect(g);
		const hum = this.ctx.createOscillator();
		hum.type = "triangle";
		hum.frequency.value = 60;
		const humLp = this.ctx.createBiquadFilter();
		humLp.type = "lowpass";
		humLp.frequency.value = 135;
		const humSub = this.ctx.createGain();
		humSub.gain.value = 0.42;
		hum.connect(humLp);
		humLp.connect(humSub);
		humSub.connect(ballast);
		hum.start();
		const h2 = this.ctx.createOscillator();
		h2.type = "sine";
		h2.frequency.value = 120;
		const h2g = this.ctx.createGain();
		h2g.gain.value = 0.14;
		h2.connect(h2g);
		h2g.connect(ballast);
		h2.start();
		this.zoneGains.ballast = ballast;

		// 2. Wing CRT / server rack fan whirr
		const serverFan = this.ctx.createGain();
		serverFan.gain.value = 0.04;
		serverFan.connect(g);
		const sSrc = this.ctx.createBufferSource();
		sSrc.buffer = noiseBuf;
		sSrc.loop = true;
		const sBp = this.ctx.createBiquadFilter();
		sBp.type = "bandpass";
		sBp.frequency.value = 950;
		sBp.Q.value = 1.1;
		sSrc.connect(sBp);
		sBp.connect(serverFan);
		sSrc.start();
		this.zoneGains.serverFan = serverFan;

		// 3. Corridor / Lobby HVAC duct air bed
		const hvac = this.ctx.createGain();
		hvac.gain.value = 0.52;
		hvac.connect(g);
		const hSrc = this.ctx.createBufferSource();
		hSrc.buffer = noiseBuf;
		hSrc.loop = true;
		const hBp = this.ctx.createBiquadFilter();
		hBp.type = "bandpass";
		hBp.frequency.value = 460;
		hBp.Q.value = 0.55;
		hSrc.connect(hBp);
		hBp.connect(hvac);
		hSrc.start();
		this.zoneGains.hvac = hvac;

		// 4. Coffee Room warm espresso boiler hum
		const coffeeBoiler = this.ctx.createGain();
		coffeeBoiler.gain.value = 0;
		coffeeBoiler.connect(g);
		const cSrc = this.ctx.createBufferSource();
		cSrc.buffer = noiseBuf;
		cSrc.loop = true;
		const cLp = this.ctx.createBiquadFilter();
		cLp.type = "lowpass";
		cLp.frequency.value = 240;
		cLp.Q.value = 0.7;
		cSrc.connect(cLp);
		cLp.connect(coffeeBoiler);
		cSrc.start();
		const cThrob = this.ctx.createOscillator();
		cThrob.type = "sine";
		cThrob.frequency.value = 95;
		const cTg = this.ctx.createGain();
		cTg.gain.value = 0.25;
		cThrob.connect(cTg);
		cTg.connect(coffeeBoiler);
		cThrob.start();
		this.zoneGains.coffeeBoiler = coffeeBoiler;

		// 5. Boss's Office deep damped walnut room tone
		const bossRoom = this.ctx.createGain();
		bossRoom.gain.value = 0;
		bossRoom.connect(g);
		const bSrc = this.ctx.createBufferSource();
		bSrc.buffer = noiseBuf;
		bSrc.loop = true;
		const bLp = this.ctx.createBiquadFilter();
		bLp.type = "lowpass";
		bLp.frequency.value = 190;
		bLp.Q.value = 0.6;
		bSrc.connect(bLp);
		bLp.connect(bossRoom);
		bSrc.start();
		this.zoneGains.bossRoom = bossRoom;

		// 6. Conference Room tight HVAC/projector hum
		const confHum = this.ctx.createGain();
		confHum.gain.value = 0;
		confHum.connect(g);
		const cfOsc = this.ctx.createOscillator();
		cfOsc.type = "triangle";
		cfOsc.frequency.value = 180;
		const cfLp = this.ctx.createBiquadFilter();
		cfLp.type = "lowpass";
		cfLp.frequency.value = 260;
		const cfOg = this.ctx.createGain();
		cfOg.gain.value = 0.22;
		cfOsc.connect(cfLp);
		cfLp.connect(cfOg);
		cfOg.connect(confHum);
		cfOsc.start();
		this.zoneGains.confHum = confHum;

		// 7. Armory muted low metallic drone
		const armoryDrone = this.ctx.createGain();
		armoryDrone.gain.value = 0;
		armoryDrone.connect(g);
		const aOsc = this.ctx.createOscillator();
		aOsc.type = "sawtooth";
		aOsc.frequency.value = 55;
		const aLp = this.ctx.createBiquadFilter();
		aLp.type = "lowpass";
		aLp.frequency.value = 160;
		const aOg = this.ctx.createGain();
		aOg.gain.value = 0.28;
		aOsc.connect(aLp);
		aLp.connect(aOg);
		aOg.connect(armoryDrone);
		aOsc.start();
		this.zoneGains.armoryDrone = armoryDrone;

		// Periodic diegetic room ticks (Boss's Office wall clock tick + rare Coffee Room ceramic clink)
		this.zoneTickTimer = setInterval(() => {
			if (!this.ctx || !this.ambienceGain || this.muted || this.ctx.state !== "running") return;
			const now = this.ctx.currentTime;
			if (this.currentZone === "boss") {
				this.clockTickFlip = !this.clockTickFlip;
				const osc = this.ctx.createOscillator();
				osc.type = "triangle";
				osc.frequency.value = this.clockTickFlip ? 1850 : 1620;
				const tg = this.ctx.createGain();
				tg.gain.setValueAtTime(0.055, now);
				tg.gain.exponentialRampToValueAtTime(0.001, now + 0.016);
				osc.connect(tg);
				tg.connect(this.ambienceGain);
				osc.start(now);
				osc.stop(now + 0.02);
			} else if (this.currentZone === "coffee" && Math.random() < 0.16) {
				for (const [f, d] of [[2650, 0], [3420, 0.05]] as Array<[number, number]>) {
					const osc = this.ctx.createOscillator();
					osc.type = "sine";
					osc.frequency.value = f + Math.random() * 140;
					const tg = this.ctx.createGain();
					tg.gain.setValueAtTime(0.001, now + d);
					tg.gain.linearRampToValueAtTime(0.065, now + d + 0.004);
					tg.gain.exponentialRampToValueAtTime(0.001, now + d + 0.055);
					osc.connect(tg);
					tg.connect(this.ambienceGain);
					osc.start(now + d);
					osc.stop(now + d + 0.06);
				}
			}
		}, 1000);
	}

	updateListener(pos: Vec3, forward: Vec3, up: Vec3): void {
		if (!this.ctx || !this.started) return;
		const L = this.ctx.listener;
		const t = this.ctx.currentTime;
		if (L.positionX) {
			L.positionX.setValueAtTime(pos.x, t);
			L.positionY.setValueAtTime(pos.y, t);
			L.positionZ.setValueAtTime(pos.z, t);
			L.forwardX.setValueAtTime(forward.x, t);
			L.forwardY.setValueAtTime(forward.y, t);
			L.forwardZ.setValueAtTime(forward.z, t);
			L.upX.setValueAtTime(up.x, t);
			L.upY.setValueAtTime(up.y, t);
			L.upZ.setValueAtTime(up.z, t);
		}
	}

	private makePanner(pos: Vec3, refDist = 1.8, maxDist = 24.0, rolloff = 1.15): PannerNode {
		const p = this.ctx!.createPanner();
		p.panningModel = "HRTF";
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
			panner.connect(this.busSum);

			ch = {
				panner,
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
		ch.position = pos;
		const t = this.ctx.currentTime;
		ch.panner.positionX.setValueAtTime(pos.x, t);
		ch.panner.positionY.setValueAtTime(pos.y, t);
		ch.panner.positionZ.setValueAtTime(pos.z, t);
		return ch;
	}

	updateAgentPosition(agentId: string, pos: Vec3): void {
		const ch = this.channels.get(agentId);
		if (!ch || !this.ctx) return;
		ch.position = pos;
		const t = this.ctx.currentTime;
		ch.panner.positionX.setValueAtTime(pos.x, t);
		ch.panner.positionY.setValueAtTime(pos.y, t);
		ch.panner.positionZ.setValueAtTime(pos.z, t);
	}

	setOcclusion(agentId: string, occluded: boolean): void {
		const ch = this.channels.get(agentId);
		if (!ch || !this.ctx) return;
		const targetFreq = occluded ? 720 : 18000;
		const targetGain = occluded ? 0.34 : 1.0;
		ch.filter.frequency.setTargetAtTime(targetFreq, this.ctx.currentTime, 0.08);
		ch.gain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.08);
	}

	/** Heavy vintage Data General Dasher D2 mechanical keystroke synthesized spatially. */
	playKeystroke(agentId: string, pos: Vec3, distanceToPlayer: number, kind: "key" | "space" | "return" = "key"): void {
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return;
		if (distanceToPlayer > 13.5 || this.activeSources.size > 14) return;
		const ch = this.ensureChannel(agentId, pos);
		if (!ch) return;
		const now = this.ctx.currentTime;
		if (now - ch.lastTypeAt < 0.036) return;
		ch.lastTypeAt = now;

		const click = this.ctx.createOscillator();
		click.type = "triangle";
		const pitch = 680 + Math.random() * 520;
		click.frequency.setValueAtTime(pitch, now);
		click.frequency.exponentialRampToValueAtTime(170, now + 0.022);
		const cGain = this.ctx.createGain();
		const vol = 0.14 * (0.72 + Math.random() * 0.48);
		cGain.gain.setValueAtTime(vol, now);
		cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.026);
		click.connect(cGain);
		cGain.connect(ch.filter);
		this.activeSources.add(click);
		click.onended = () => this.activeSources.delete(click);
		click.start(now);
		click.stop(now + 0.03);

		if (kind === "return") {
			const ret = this.ctx.createOscillator();
			ret.type = "triangle";
			ret.frequency.setValueAtTime(210, now);
			ret.frequency.exponentialRampToValueAtTime(78, now + 0.055);
			const rGain = this.ctx.createGain();
			rGain.gain.setValueAtTime(0.15, now);
			rGain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
			ret.connect(rGain);
			rGain.connect(ch.filter);
			ret.start(now);
			ret.stop(now + 0.065);
		} else if (kind === "space" || Math.random() < 0.15) {
			const thock = this.ctx.createOscillator();
			thock.type = "sine";
			thock.frequency.setValueAtTime(145, now);
			thock.frequency.exponentialRampToValueAtTime(58, now + 0.048);
			const tGain = this.ctx.createGain();
			tGain.gain.setValueAtTime(0.12, now);
			tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.052);
			thock.connect(tGain);
			tGain.connect(ch.filter);
			thock.start(now);
			thock.stop(now + 0.056);
		}
	}

	/** Subtle hydraulic/leather swivel creak when a seated agent turns to face the operator. */
	playChairSwivel(agentId: string, pos: Vec3, distanceToPlayer: number): void {
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return;
		if (distanceToPlayer > 11.0 || this.activeSources.size > 16) return;
		const ch = this.ensureChannel(agentId, pos);
		if (!ch) return;
		const now = this.ctx.currentTime;
		if (now - ch.lastSwivelAt < 1.8) return;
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
		sg.connect(ch.filter);
		squeak.start(now);
		squeak.stop(now + 0.16);

		const len = Math.floor(this.ctx.sampleRate * 0.11);
		const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
		const d = buf.getChannelData(0);
		for (let i = 0; i < len; i++) {
			d[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI);
		}
		const n = this.ctx.createBufferSource();
		n.buffer = buf;
		const nbp = this.ctx.createBiquadFilter();
		nbp.type = "bandpass";
		nbp.frequency.value = 900;
		nbp.Q.value = 2.2;
		const ng = this.ctx.createGain();
		ng.gain.value = 0.095;
		n.connect(nbp);
		nbp.connect(ng);
		ng.connect(ch.filter);
		n.start(now);
	}

	/** Play spatialized TTS AudioBuffer from an agent's exact 3D desk location. */
	async playVoiceBuffer(agentId: string, pos: Vec3, audioBytes: ArrayBuffer, pitchRate = 1.0): Promise<void> {
		this.unlock();
		if (!this.ctx || !this.busSum) return;
		const decoded = await this.ctx.decodeAudioData(audioBytes.slice(0));
		return this.playAudioBuffer(agentId, pos, decoded, pitchRate);
	}

	/** Play raw neural TTS Float32Array PCM samples through the agent's 3D HRTF panner & lip-sync analyser. */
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

		if (this.reverbNode) {
			const revSend = this.ctx.createGain();
			revSend.gain.value = 0.12;
			deHarsh.connect(revSend);
			revSend.connect(this.reverbNode);
			src.addEventListener("ended", () => revSend.disconnect(), { once: true });
		}

		if (this.ambienceGain) {
			this.ambienceGain.gain.setTargetAtTime(0.032, this.ctx.currentTime, 0.08);
		}
		ch.speaking = true;
		this.currentSpeakingId = agentId;
		this.currentVoiceSource = src;

		return new Promise((resolve) => {
			src.onended = () => {
				ch.speaking = false;
				if (this.currentSpeakingId === agentId) {
					this.currentSpeakingId = null;
					this.currentVoiceSource = null;
				}
				if (this.ambienceGain && this.ctx) {
					this.ambienceGain.gain.setTargetAtTime(0.085, this.ctx.currentTime, 0.25);
				}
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
		if (this.ambienceGain && this.ctx) {
			this.ambienceGain.gain.setTargetAtTime(0.085, this.ctx.currentTime, 0.18);
		}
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
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return;
		const panner = this.makePanner(pos, 2.2, 28, 0.9);
		panner.connect(this.busSum);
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
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return;
		const panner = this.makePanner(pos, 2.5, 28, 0.85);
		panner.connect(this.busSum);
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
		const len = Math.floor(this.ctx.sampleRate * 0.52);
		const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
		const d = buf.getChannelData(0);
		for (let i = 0; i < len; i++) {
			d[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI);
		}
		const swoosh = this.ctx.createBufferSource();
		swoosh.buffer = buf;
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
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return;
		const panner = this.makePanner(pos, 2.0, 24, 1.0);
		panner.connect(this.busSum);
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

		const len = Math.floor(this.ctx.sampleRate * 0.48);
		const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
		const d = buf.getChannelData(0);
		for (let i = 0; i < len; i++) {
			d[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI);
		}
		const src = this.ctx.createBufferSource();
		src.buffer = buf;
		const bp = this.ctx.createBiquadFilter();
		bp.type = "bandpass";
		bp.frequency.setValueAtTime(280, now);
		bp.frequency.exponentialRampToValueAtTime(1650, now + 0.22);
		bp.frequency.exponentialRampToValueAtTime(420, now + 0.48);
		bp.Q.value = 1.4;
		const g = this.ctx.createGain();
		g.gain.value = 0.24;
		src.connect(bp);
		bp.connect(g);
		g.connect(panner);
		src.onended = () => panner.disconnect();
		src.start(now);
	}

	private playFootstepLayer(
		target: AudioNode,
		surface: "carpet" | "stone" | "tile",
		sprinting: boolean,
		volumeScale = 1.0,
	): void {
		if (!this.ctx) return;
		const now = this.ctx.currentTime;
		this.stepFlip = !this.stepFlip;
		const jitter = this.stepFlip ? 1.06 : 0.94;

		const thud = this.ctx.createOscillator();
		thud.type = surface === "carpet" ? "sine" : "triangle";
		const baseFreq = surface === "carpet" ? 86 : surface === "stone" ? 112 : 138;
		thud.frequency.setValueAtTime(baseFreq * jitter, now);
		thud.frequency.exponentialRampToValueAtTime(36, now + 0.075);
		const tg = this.ctx.createGain();
		const thudVol = (sprinting ? 0.34 : 0.24) * volumeScale;
		tg.gain.setValueAtTime(thudVol, now);
		tg.gain.exponentialRampToValueAtTime(0.001, now + 0.088);
		thud.connect(tg);
		tg.connect(target);
		this.activeSources.add(thud);
		thud.onended = () => this.activeSources.delete(thud);
		thud.start(now);
		thud.stop(now + 0.095);

		const dur = surface === "carpet" ? 0.055 : 0.04;
		const len = Math.max(128, Math.floor(this.ctx.sampleRate * dur));
		const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
		const d = buf.getChannelData(0);
		for (let i = 0; i < len; i++) {
			d[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI);
		}
		const noise = this.ctx.createBufferSource();
		noise.buffer = buf;
		const bp = this.ctx.createBiquadFilter();
		bp.type = "bandpass";
		bp.frequency.value = (surface === "carpet" ? 650 : surface === "stone" ? 1900 : 2400) * jitter;
		bp.Q.value = surface === "carpet" ? 0.9 : 1.8;
		const ng = this.ctx.createGain();
		ng.gain.value = (sprinting ? 0.23 : 0.15) * volumeScale * (surface === "carpet" ? 0.72 : 1.0);
		noise.connect(bp);
		bp.connect(ng);
		ng.connect(target);
		noise.start(now);
	}

	playFootstep(surface: "carpet" | "stone" | "tile" = "carpet", sprinting = false): void {
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return;
		this.playFootstepLayer(this.busSum, surface, sprinting, 1.0);
	}

	playJump(surface: "carpet" | "stone" | "tile" = "carpet"): void {
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return;
		const now = this.ctx.currentTime;
		const push = this.ctx.createOscillator();
		push.type = "sine";
		push.frequency.setValueAtTime(surface === "carpet" ? 90 : 112, now);
		push.frequency.exponentialRampToValueAtTime(165, now + 0.08);
		const pg = this.ctx.createGain();
		pg.gain.setValueAtTime(0.16, now);
		pg.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
		push.connect(pg);
		pg.connect(this.busSum);
		push.start(now);
		push.stop(now + 0.1);
	}

	playLand(surface: "carpet" | "stone" | "tile" = "carpet", impactSpeed = 4.6): void {
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return;
		const k = Math.max(0.45, Math.min(1.25, impactSpeed / 4.8));
		this.playFootstepLayer(this.busSum, surface, true, 1.1 * k);
	}

	playAgentFootstep(
		agentId: string,
		pos: Vec3,
		surface: "carpet" | "stone" | "tile",
		sprinting: boolean,
		distanceToPlayer: number,
	): void {
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return;
		if (distanceToPlayer > 18 || this.activeSources.size > 16) return;
		const now = this.ctx.currentTime;
		const prev = this.agentStepAt.get(agentId) ?? 0;
		if (now - prev < 0.22) return;
		this.agentStepAt.set(agentId, now);
		const ch = this.ensureChannel(agentId, pos);
		if (!ch) return;
		this.playFootstepLayer(ch.filter, surface, sprinting, 0.70);
	}

	/** Crisp paper rustle (2D UI for dossier open, or 3D spatial on delivery). */
	playPaperRustle(pos?: Vec3): void {
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return;
		const target: AudioNode = pos ? this.makePanner(pos, 2.0, 26, 1.0) : this.busSum;
		if (pos) target.connect(this.busSum);
		const now = this.ctx.currentTime;
		for (const [offset, dur] of [[0, 0.075], [0.055, 0.095]] as Array<[number, number]>) {
			const len = Math.floor(this.ctx.sampleRate * dur);
			const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
			const d = buf.getChannelData(0);
			for (let i = 0; i < len; i++) {
				d[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI);
			}
			const n = this.ctx.createBufferSource();
			n.buffer = buf;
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
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return;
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
		g.connect(this.busSum);
		osc.start(now);
		osc.stop(now + 0.03);
	}

	/** Crisp muted paper folder thud + rustle when an agent sets work output onto the Boss's walnut desk. */
	playFolderDrop(pos: Vec3): void {
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return;
		const panner = this.makePanner(pos, 2.0, 28, 1.0);
		panner.connect(this.busSum);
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
		if (this.playSample([`equip-${kind}`], { gain: 0.56, wet: 0.14 })) return;
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return;
		const now = this.ctx.currentTime;
		const osc = this.ctx.createOscillator();
		osc.type = "triangle";
		osc.frequency.setValueAtTime(kind === "bat" ? 240 : kind === "saw" ? 540 : 420, now);
		const g = this.ctx.createGain();
		g.gain.setValueAtTime(0.16, now);
		g.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
		osc.connect(g);
		g.connect(this.busSum);
		osc.start(now);
		osc.stop(now + 0.09);
	}

	/** Multi-stage tactical sidearm reload sequence (mag drop -> insert -> slide rack). */
	playReloadSound(): void {
		this.playSample(["gun-reload"], { gain: 0.68, pitchJitter: 0.015, gainJitterDb: 0.5, wet: 0.18 });
	}

	/** Crisp empty-mag dry-fire click. */
	playDryFire(): void {
		this.playSample(["gun-dryfire"], { gain: 0.52, pitchJitter: 0.04, wet: 0.10 });
	}

	/** Delayed brass shell casing bouncing on carpet/tile. */
	playShellCasing(pos: Vec3): void {
		this.playSample(["gun-casing-0", "gun-casing-1"], { pos, gain: 0.36, pitchJitter: 0.05, wet: 0.14, refDist: 1.5, maxDist: 14 });
	}

	/** Weighty carpet body-fall thud triggered by Ragdoll floor impacts. */
	playBodyThud(pos: Vec3, impactSpeed = 3.0): void {
		const norm = Math.max(0.28, Math.min(1.0, impactSpeed / 5.5));
		this.playSample(["body-thud-0", "body-thud-1"], { pos, gain: 0.78 * norm, pitchJitter: 0.06, wet: 0.18, refDist: 2.2, maxDist: 24 });
	}

	/** Spinning swivel-chair bump/rattle when hitting a seated agent. */
	playChairKick(pos: Vec3): void {
		this.playSample(["chair-kick"], { pos, gain: 0.56, pitchJitter: 0.05, wet: 0.16, refDist: 1.8, maxDist: 18 });
	}

	/** Subtle tactile hit confirmation / metallic headshot ding. */
	playHeadshotConfirm(): void {
		this.playSample(["headshot-ding"], { gain: 0.44, pitchJitter: 0.02, wet: 0.12 });
	}

	/** Multi-layer studio physical-modeling weapon SFX (falls back quietly if still decoding). */
	playWeaponSwing(kind: WeaponKind, heavy = false): void {
		if (kind === "bat") {
			this.playSample(["bat-swing-0", "bat-swing-1", "bat-swing-2"], {
				gain: heavy ? 0.88 : 0.68,
				rate: heavy ? 0.88 : 1.0,
				wet: 0.16,
			});
		} else if (kind === "saw") {
			this.playSample(["saw-slash-0", "saw-slash-1", "saw-slash-2"], {
				gain: 0.68,
				wet: 0.16,
			});
		} else {
			this.playSample(["gun-shot-0", "gun-shot-1", "gun-shot-2"], {
				gain: 0.82,
				pitchJitter: 0.03,
				wet: 0.24,
			});
		}
	}

	/** Spatialized impact sound when a weapon connects with an agent. */
	playWeaponHit(kind: WeaponKind, pos: Vec3, heavy = false, headshot = false): void {
		if (kind === "bat") {
			const pool = heavy ? ["bat-heavy"] : ["bat-hit-0", "bat-hit-1", "bat-hit-2"];
			this.playSample(pool, { pos, gain: heavy ? 0.96 : 0.82, wet: 0.22, refDist: 2.4, maxDist: 30 });
		} else if (kind === "saw") {
			this.playSample(["saw-hit-0", "saw-hit-1"], { pos, gain: 0.82, wet: 0.18, refDist: 2.2, maxDist: 28 });
		} else {
			this.playSample(["hit-confirm"], { gain: 0.48, wet: 0.06 });
		}
		if (headshot) this.playHeadshotConfirm();
	}

	/** Descending Lumon termination chime + CRT power-down sweep when an agent is severed. */
	playSeveranceChime(pos: Vec3): void {
		if (!this.ctx || !this.busSum || this.muted || this.ctx.state !== "running") return;
		const panner = this.makePanner(pos, 2.2, 28, 0.9);
		panner.connect(this.busSum);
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
		if (this.zoneTickTimer) {
			clearInterval(this.zoneTickTimer);
			this.zoneTickTimer = null;
		}
		this.stopCurrentVoice();
		void this.ctx?.close();
		this.ctx = null;
	}
}
