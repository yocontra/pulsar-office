import type { Vec3 } from "./FloorLayout.ts";
import type { WeaponKind } from "../../../src/shared/firing.ts";

interface AgentAudioChannel {
	panner: PannerNode;
	filter: BiquadFilterNode;
	gain: GainNode;
	analyser: AnalyserNode;
	data: Uint8Array<ArrayBuffer>;
	speaking: boolean;
	lastTypeAt: number;
	position: Vec3;
}

export class SpatialAudio {
	private ctx: AudioContext | null = null;
	private master: GainNode | null = null;
	private ambienceGain: GainNode | null = null;
	private channels = new Map<string, AgentAudioChannel>();
	private activeSources = new Set<AudioNode>();
	private muted = false;
	private started = false;
	private volume = 0.35;
	private currentSpeakingId: string | null = null;
	private currentVoiceSource: AudioBufferSourceNode | null = null;

	get isMuted(): boolean {
		return this.muted;
	}

	get isReady(): boolean {
		return this.ctx !== null && this.ctx.state === "running";
	}

	unlock(): void {
		if (!this.ctx) {
			const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
			if (!Ctor) return;
			this.ctx = new Ctor();
			this.master = this.ctx.createGain();
			this.master.gain.value = this.muted ? 0 : this.volume;
			const compressor = this.ctx.createDynamicsCompressor();
			compressor.threshold.value = -14;
			compressor.knee.value = 12;
			compressor.ratio.value = 12;
			compressor.attack.value = 0.002;
			compressor.release.value = 0.12;
			this.master.connect(compressor);
			compressor.connect(this.ctx.destination);
			this.startAmbience();
			this.started = true;
		}
		if (this.ctx.state === "suspended") {
			void this.ctx.resume().catch(() => {});
		}
	}

	setMuted(muted: boolean): void {
		this.muted = muted;
		if (this.master && this.ctx) {
			this.master.gain.setTargetAtTime(muted ? 0 : this.volume, this.ctx.currentTime, 0.04);
		}
	}

	private startAmbience(): void {
		if (!this.ctx || !this.master) return;
		const g = this.ctx.createGain();
		g.gain.value = 0.014;
		g.connect(this.master);
		this.ambienceGain = g;

		// Iconic Lumon subtle 60Hz fluorescent ballast hum + soft air vent bed
		const hum = this.ctx.createOscillator();
		hum.type = "triangle";
		hum.frequency.value = 60;
		const humLp = this.ctx.createBiquadFilter();
		humLp.type = "lowpass";
		humLp.frequency.value = 140;
		const humGain = this.ctx.createGain();
		humGain.gain.value = 0.28;
		hum.connect(humLp);
		humLp.connect(humGain);
		humGain.connect(g);
		hum.start();

		const harmonic = this.ctx.createOscillator();
		harmonic.type = "sine";
		harmonic.frequency.value = 120;
		const harmGain = this.ctx.createGain();
		harmGain.gain.value = 0.1;
		harmonic.connect(harmGain);
		harmGain.connect(g);
		harmonic.start();

		// Soft HVAC filtered pink-ish noise
		const len = this.ctx.sampleRate * 2;
		const noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
		const d = noiseBuf.getChannelData(0);
		let b0 = 0;
		for (let i = 0; i < len; i++) {
			const white = Math.random() * 2 - 1;
			b0 = 0.99 * b0 + white * 0.045;
			d[i] = b0 * 0.8;
		}
		const src = this.ctx.createBufferSource();
		src.buffer = noiseBuf;
		src.loop = true;
		const bp = this.ctx.createBiquadFilter();
		bp.type = "bandpass";
		bp.frequency.value = 380;
		bp.Q.value = 0.6;
		src.connect(bp);
		bp.connect(g);
		src.start();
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

	private ensureChannel(agentId: string, pos: Vec3): AgentAudioChannel | null {
		if (!this.ctx || !this.master) return null;
		let ch = this.channels.get(agentId);
		if (!ch) {
			const panner = this.ctx.createPanner();
			panner.panningModel = "HRTF";
			panner.distanceModel = "linear";
			panner.refDistance = 1.0;
			panner.maxDistance = 8.5;
			panner.rolloffFactor = 1.0;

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
			panner.connect(this.master);

			ch = {
				panner,
				filter,
				gain,
				analyser,
				data: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
				speaking: false,
				lastTypeAt: 0,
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
		const targetFreq = occluded ? 520 : 18000;
		const targetGain = occluded ? 0.14 : 1.0;
		ch.filter.frequency.setTargetAtTime(targetFreq, this.ctx.currentTime, 0.08);
		ch.gain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.08);
	}

	/** Heavy vintage Data General Dasher D2 mechanical keystroke synthesized spatially. */
	playKeystroke(agentId: string, pos: Vec3, distanceToPlayer: number): void {
		if (!this.ctx || !this.master || this.muted || this.ctx.state !== "running") return;
		if (distanceToPlayer > 7.5 || this.activeSources.size > 8) return;
		const ch = this.ensureChannel(agentId, pos);
		if (!ch) return;
		const now = this.ctx.currentTime;
		if (now - ch.lastTypeAt < 0.045) return;
		ch.lastTypeAt = now;

		// Short high click transient
		const click = this.ctx.createOscillator();
		click.type = "triangle";
		const pitch = 680 + Math.random() * 520;
		click.frequency.setValueAtTime(pitch, now);
		click.frequency.exponentialRampToValueAtTime(170, now + 0.022);
		const cGain = this.ctx.createGain();
		const vol = 0.032 * (0.7 + Math.random() * 0.5);
		cGain.gain.setValueAtTime(vol, now);
		cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.026);
		click.connect(cGain);
		cGain.connect(ch.filter);
		this.activeSources.add(click);
		click.onended = () => this.activeSources.delete(click);
		click.start(now);
		click.stop(now + 0.03);

		// Occasional deep spacebar thock
		if (Math.random() < 0.14) {
			const thock = this.ctx.createOscillator();
			thock.type = "sine";
			thock.frequency.setValueAtTime(145, now);
			thock.frequency.exponentialRampToValueAtTime(58, now + 0.048);
			const tGain = this.ctx.createGain();
			tGain.gain.setValueAtTime(0.028, now);
			tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.052);
			thock.connect(tGain);
			tGain.connect(ch.filter);
			thock.start(now);
			thock.stop(now + 0.056);
		}
	}

	/** Play spatialized TTS AudioBuffer from an agent's exact 3D desk location. */
	async playVoiceBuffer(agentId: string, pos: Vec3, audioBytes: ArrayBuffer, pitchRate = 1.0): Promise<void> {
		this.unlock();
		if (!this.ctx || !this.master) return;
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
		if (!this.ctx || !this.master || pcm.length === 0) return;
		// Apply a crisp 4ms fade-in/fade-out ramp to prevent boundary clicks/pops
		const cleaned = new Float32Array(pcm.length);
		const fadeLen = Math.min(Math.floor(sampleRate * 0.004), Math.floor(pcm.length * 0.5));
		for (let i = 0; i < pcm.length; i++) {
			let s = pcm[i]!;
			if (!Number.isFinite(s)) s = 0;
			if (i < fadeLen) s *= i / fadeLen;
			else if (i >= pcm.length - fadeLen) s *= (pcm.length - 1 - i) / fadeLen;
			cleaned[i] = s;
		}
		const buf = this.ctx.createBuffer(1, cleaned.length, sampleRate);
		buf.copyToChannel(cleaned as Float32Array<ArrayBuffer>, 0);
		// Keep playbackRate at 1.0 so Kokoro's native sample cadence stays crystal clear without resampling artifacts
		return this.playAudioBuffer(agentId, pos, buf, 1.0);
	}

	private async playAudioBuffer(
		agentId: string,
		pos: Vec3,
		decoded: AudioBuffer,
		pitchRate = 1.0,
	): Promise<void> {
		if (!this.ctx || !this.master) return;
		this.stopCurrentVoice();
		const ch = this.ensureChannel(agentId, pos);
		if (!ch) return;

		const src = this.ctx.createBufferSource();
		src.buffer = decoded;
		src.playbackRate.value = Math.max(0.92, Math.min(1.08, pitchRate));
		const voiceGain = this.ctx.createGain();
		voiceGain.gain.value = 0.65;
		src.connect(voiceGain);
		voiceGain.connect(ch.analyser);

		// Slight ducking of ambient hum during voice
		if (this.ambienceGain) {
			this.ambienceGain.gain.setTargetAtTime(0.006, this.ctx.currentTime, 0.08);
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
					this.ambienceGain.gain.setTargetAtTime(0.014, this.ctx.currentTime, 0.25);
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
	}

	/** Real-time normalized RMS voice loudness (0..1) for agent lip-sync/jaw animation. */
	getSpeakingAmplitude(agentId: string): number {
		const ch = this.channels.get(agentId);
		if (!ch || !ch.speaking) return 0;
		ch.analyser.getByteTimeDomainData(ch.data);
		let sum = 0;
		for (let i = 0; i < ch.data.length; i++) {
			const v = (ch.data[i]! - 128) / 128;
			sum += v * v;
		}
		return Math.min(1, Math.sqrt(sum / ch.data.length) * 4.5);
	}

	/** Two-tone Lumon elevator/attention chime (clean, uncanny mid-century tone). */
	playAlertChime(pos: Vec3, urgent = true): void {
		if (!this.ctx || !this.master || this.muted || this.ctx.state !== "running") return;
		const panner = this.ctx.createPanner();
		panner.panningModel = "HRTF";
		panner.distanceModel = "linear";
		panner.refDistance = 1.0;
		panner.maxDistance = 14;
		panner.rolloffFactor = 1.0;
		panner.positionX.value = pos.x;
		panner.positionY.value = pos.y;
		panner.positionZ.value = pos.z;
		panner.connect(this.master);

		const now = this.ctx.currentTime;
		const notes = urgent ? [523.25, 392.0] : [587.33, 880.0];
		notes.forEach((freq, idx) => {
			const osc = this.ctx!.createOscillator();
			osc.type = "sine";
			osc.frequency.value = freq;
			const g = this.ctx!.createGain();
			const t0 = now + idx * 0.16;
			g.gain.setValueAtTime(0.001, t0);
			g.gain.linearRampToValueAtTime(0.045, t0 + 0.02);
			g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.55);
			osc.connect(g);
			g.connect(panner);
			osc.start(t0);
			osc.stop(t0 + 0.6);
		});
	}

	/** Pneumatic tube launch whoosh sound. */
	playTubeWhoosh(pos: Vec3): void {
		if (!this.ctx || !this.master || this.muted || this.ctx.state !== "running") return;
		const len = Math.floor(this.ctx.sampleRate * 0.48);
		const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
		const d = buf.getChannelData(0);
		for (let i = 0; i < len; i++) {
			const env = Math.sin((i / len) * Math.PI);
			d[i] = (Math.random() * 2 - 1) * env;
		}
		const src = this.ctx.createBufferSource();
		src.buffer = buf;
		const bp = this.ctx.createBiquadFilter();
		bp.type = "bandpass";
		const now = this.ctx.currentTime;
		bp.frequency.setValueAtTime(280, now);
		bp.frequency.exponentialRampToValueAtTime(1650, now + 0.22);
		bp.frequency.exponentialRampToValueAtTime(420, now + 0.48);
		bp.Q.value = 1.4;
		const g = this.ctx.createGain();
		g.gain.value = 0.05;
		const p = this.ctx.createPanner();
		p.panningModel = "HRTF";
		p.distanceModel = "linear";
		p.refDistance = 1.0;
		p.maxDistance = 12;
		p.rolloffFactor = 1.0;
		p.positionX.value = pos.x;
		p.positionY.value = pos.y;
		p.positionZ.value = pos.z;
		src.connect(bp);
		bp.connect(g);
		g.connect(p);
		p.connect(this.master);
		src.start(now);
	}

	private stepFlip = false;
	private agentStepAt = new Map<string, number>();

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

		// Layer 1: muted heel impact thud
		const thud = this.ctx.createOscillator();
		thud.type = surface === "carpet" ? "sine" : "triangle";
		const baseFreq = surface === "carpet" ? 86 : surface === "stone" ? 112 : 138;
		thud.frequency.setValueAtTime(baseFreq * jitter, now);
		thud.frequency.exponentialRampToValueAtTime(36, now + 0.075);
		const tg = this.ctx.createGain();
		const thudVol = (sprinting ? 0.13 : 0.088) * volumeScale;
		tg.gain.setValueAtTime(thudVol, now);
		tg.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
		thud.connect(tg);
		tg.connect(target);
		this.activeSources.add(thud);
		thud.onended = () => this.activeSources.delete(thud);
		thud.start(now);
		thud.stop(now + 0.09);

		// Layer 2: short surface scuff burst
		const dur = surface === "carpet" ? 0.055 : 0.04;
		const len = Math.max(128, Math.floor(this.ctx.sampleRate * dur));
		const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
		const d = buf.getChannelData(0);
		for (let i = 0; i < len; i++) {
			const env = Math.sin((i / len) * Math.PI);
			d[i] = (Math.random() * 2 - 1) * env;
		}
		const noise = this.ctx.createBufferSource();
		noise.buffer = buf;
		const bp = this.ctx.createBiquadFilter();
		bp.type = "bandpass";
		bp.frequency.value = (surface === "carpet" ? 650 : surface === "stone" ? 1900 : 2400) * jitter;
		bp.Q.value = surface === "carpet" ? 0.9 : 1.8;
		const ng = this.ctx.createGain();
		ng.gain.value = (sprinting ? 0.085 : 0.052) * volumeScale * (surface === "carpet" ? 0.72 : 1.0);
		noise.connect(bp);
		bp.connect(ng);
		ng.connect(target);
		noise.start(now);
	}

	playFootstep(surface: "carpet" | "stone" | "tile" = "carpet", sprinting = false): void {
		if (!this.ctx || !this.master || this.muted || this.ctx.state !== "running") return;
		this.playFootstepLayer(this.master, surface, sprinting, 1.0);
	}

	playAgentFootstep(
		agentId: string,
		pos: Vec3,
		surface: "carpet" | "stone" | "tile",
		sprinting: boolean,
		distanceToPlayer: number,
	): void {
		if (!this.ctx || !this.master || this.muted || this.ctx.state !== "running") return;
		if (distanceToPlayer > 12 || this.activeSources.size > 14) return;
		const now = this.ctx.currentTime;
		const prev = this.agentStepAt.get(agentId) ?? 0;
		if (now - prev < 0.22) return;
		this.agentStepAt.set(agentId, now);
		const ch = this.ensureChannel(agentId, pos);
		if (!ch) return;
		this.playFootstepLayer(ch.filter, surface, sprinting, 0.82);
	}

	/** Crisp muted paper folder thud when an agent sets work output onto the Boss's walnut desk. */
	playFolderDrop(pos: Vec3): void {
		if (!this.ctx || !this.master || this.muted || this.ctx.state !== "running") return;
		const panner = this.ctx.createPanner();
		panner.panningModel = "HRTF";
		panner.distanceModel = "linear";
		panner.refDistance = 1.2;
		panner.maxDistance = 24;
		panner.rolloffFactor = 1.0;
		panner.positionX.value = pos.x;
		panner.positionY.value = pos.y;
		panner.positionZ.value = pos.z;
		panner.connect(this.master);
		const now = this.ctx.currentTime;
		const osc = this.ctx.createOscillator();
		osc.type = "triangle";
		osc.frequency.setValueAtTime(165, now);
		osc.frequency.exponentialRampToValueAtTime(52, now + 0.09);
		const g = this.ctx.createGain();
		g.gain.setValueAtTime(0.055, now);
		g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
		osc.connect(g);
		g.connect(panner);
		osc.start(now);
		osc.stop(now + 0.12);
	}

	/** Tactile metallic rack click when picking up a weapon. */
	playWeaponPickup(): void {
		if (!this.ctx || !this.master || this.muted || this.ctx.state !== "running") return;
		const now = this.ctx.currentTime;
		const notes = [320, 640];
		notes.forEach((f, idx) => {
			const osc = this.ctx!.createOscillator();
			osc.type = "triangle";
			osc.frequency.setValueAtTime(f, now + idx * 0.045);
			osc.frequency.exponentialRampToValueAtTime(f * 1.35, now + idx * 0.045 + 0.06);
			const g = this.ctx!.createGain();
			g.gain.setValueAtTime(0.04, now + idx * 0.045);
			g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.045 + 0.08);
			osc.connect(g);
			g.connect(this.master!);
			osc.start(now + idx * 0.045);
			osc.stop(now + idx * 0.045 + 0.09);
		});
	}

	/** Synthesized weapon SFX: bat whoosh, dual-detuned saw rasp, or layered retro sidearm crack. */
	playWeaponSwing(kind: WeaponKind): void {
		if (!this.ctx || !this.master || this.muted || this.ctx.state !== "running") return;
		const now = this.ctx.currentTime;
		if (kind === "bat") {
			const len = Math.floor(this.ctx.sampleRate * 0.24);
			const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
			const d = buf.getChannelData(0);
			for (let i = 0; i < len; i++) {
				const t = i / len;
				d[i] = (Math.random() * 2 - 1) * Math.sin(t * Math.PI) * (0.4 + 0.6 * Math.sin(t * Math.PI));
			}
			const src = this.ctx.createBufferSource();
			src.buffer = buf;
			const bp = this.ctx.createBiquadFilter();
			bp.type = "bandpass";
			bp.Q.value = 1.6;
			bp.frequency.setValueAtTime(280, now);
			bp.frequency.exponentialRampToValueAtTime(720, now + 0.08);
			bp.frequency.exponentialRampToValueAtTime(140, now + 0.22);
			const g = this.ctx.createGain();
			g.gain.value = 0.14;
			src.connect(bp);
			bp.connect(g);
			g.connect(this.master);
			src.start(now);
		} else if (kind === "saw") {
			for (const detune of [-11, 11]) {
				const osc = this.ctx.createOscillator();
				osc.type = "sawtooth";
				osc.detune.value = detune;
				osc.frequency.setValueAtTime(104, now);
				osc.frequency.linearRampToValueAtTime(192, now + 0.14);
				osc.frequency.linearRampToValueAtTime(92, now + 0.36);
				const lp = this.ctx.createBiquadFilter();
				lp.type = "lowpass";
				lp.frequency.value = 1650;
				const g = this.ctx.createGain();
				g.gain.setValueAtTime(0.001, now);
				g.gain.linearRampToValueAtTime(0.055, now + 0.035);
				g.gain.exponentialRampToValueAtTime(0.001, now + 0.39);
				osc.connect(lp);
				lp.connect(g);
				g.connect(this.master);
				osc.start(now);
				osc.stop(now + 0.41);
			}
		} else {
			// Layered sidearm shot: supersonic crack + bass thump + slide clack + brass shell tinkle
			const len = Math.floor(this.ctx.sampleRate * 0.22);
			const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
			const d = buf.getChannelData(0);
			for (let i = 0; i < len; i++) {
				d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.5);
			}
			const src = this.ctx.createBufferSource();
			src.buffer = buf;
			const hp = this.ctx.createBiquadFilter();
			hp.type = "highpass";
			hp.frequency.value = 260;
			const lp = this.ctx.createBiquadFilter();
			lp.type = "lowpass";
			lp.frequency.setValueAtTime(4800, now);
			lp.frequency.exponentialRampToValueAtTime(420, now + 0.19);
			const g = this.ctx.createGain();
			g.gain.value = 0.16;
			src.connect(hp);
			hp.connect(lp);
			lp.connect(g);
			g.connect(this.master);
			src.start(now);

			const thump = this.ctx.createOscillator();
			thump.type = "sine";
			thump.frequency.setValueAtTime(220, now);
			thump.frequency.exponentialRampToValueAtTime(40, now + 0.13);
			const tg = this.ctx.createGain();
			tg.gain.setValueAtTime(0.14, now);
			tg.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
			thump.connect(tg);
			tg.connect(this.master);
			thump.start(now);
			thump.stop(now + 0.15);

			// Slide clack
			const clack = this.ctx.createOscillator();
			clack.type = "square";
			clack.frequency.setValueAtTime(980, now + 0.06);
			clack.frequency.exponentialRampToValueAtTime(340, now + 0.095);
			const cg = this.ctx.createGain();
			cg.gain.setValueAtTime(0.001, now + 0.058);
			cg.gain.linearRampToValueAtTime(0.032, now + 0.064);
			cg.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
			clack.connect(cg);
			cg.connect(this.master);
			clack.start(now + 0.058);
			clack.stop(now + 0.105);

			// Brass shell bounce
			const ping = this.ctx.createOscillator();
			ping.type = "sine";
			ping.frequency.value = 3950 + Math.random() * 450;
			const pg = this.ctx.createGain();
			pg.gain.setValueAtTime(0.001, now + 0.34);
			pg.gain.linearRampToValueAtTime(0.012, now + 0.345);
			pg.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
			ping.connect(pg);
			pg.connect(this.master);
			ping.start(now + 0.34);
			ping.stop(now + 0.43);
		}
	}

	/** Spatialized impact sound when a weapon connects with an agent (walnut crack / saw bite / bullet thud). */
	playWeaponHit(kind: WeaponKind, pos: Vec3): void {
		if (!this.ctx || !this.master || this.muted || this.ctx.state !== "running") return;
		const panner = this.ctx.createPanner();
		panner.panningModel = "HRTF";
		panner.distanceModel = "linear";
		panner.refDistance = 1.2;
		panner.maxDistance = 22;
		panner.rolloffFactor = 1.0;
		panner.positionX.value = pos.x;
		panner.positionY.value = pos.y;
		panner.positionZ.value = pos.z;
		panner.connect(this.master);

		const now = this.ctx.currentTime;
		const body = this.ctx.createOscillator();
		body.type = kind === "bat" ? "triangle" : kind === "saw" ? "sawtooth" : "sine";
		body.frequency.setValueAtTime(kind === "bat" ? 310 : kind === "saw" ? 210 : 160, now);
		body.frequency.exponentialRampToValueAtTime(kind === "bat" ? 90 : 48, now + 0.14);
		const bg = this.ctx.createGain();
		bg.gain.setValueAtTime(kind === "bat" ? 0.15 : 0.11, now);
		bg.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
		body.connect(bg);
		bg.connect(panner);
		body.start(now);
		body.stop(now + 0.17);

		// Crisp impact crack / metallic spark
		const len = Math.floor(this.ctx.sampleRate * 0.08);
		const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
		const d = buf.getChannelData(0);
		for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
		const n = this.ctx.createBufferSource();
		n.buffer = buf;
		const bp = this.ctx.createBiquadFilter();
		bp.type = "bandpass";
		bp.frequency.value = kind === "saw" ? 2800 : 1200;
		const ng = this.ctx.createGain();
		ng.gain.value = 0.09;
		n.connect(bp);
		bp.connect(ng);
		ng.connect(panner);
		n.start(now);
	}

	/** Descending Lumon termination chime + CRT power-down sweep when an agent is severed. */
	playSeveranceChime(pos: Vec3): void {
		if (!this.ctx || !this.master || this.muted || this.ctx.state !== "running") return;
		const panner = this.ctx.createPanner();
		panner.panningModel = "HRTF";
		panner.distanceModel = "linear";
		panner.refDistance = 1.2;
		panner.maxDistance = 24;
		panner.rolloffFactor = 1.0;
		panner.positionX.value = pos.x;
		panner.positionY.value = pos.y;
		panner.positionZ.value = pos.z;
		panner.connect(this.master);

		const now = this.ctx.currentTime;
		const notes = [523.25, 440.0, 329.63];
		notes.forEach((freq, idx) => {
			const osc = this.ctx!.createOscillator();
			osc.type = "triangle";
			const t0 = now + idx * 0.12;
			osc.frequency.setValueAtTime(freq, t0);
			const g = this.ctx!.createGain();
			g.gain.setValueAtTime(0.001, t0);
			g.gain.linearRampToValueAtTime(0.05, t0 + 0.015);
			g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.35);
			osc.connect(g);
			g.connect(panner);
			osc.start(t0);
			osc.stop(t0 + 0.38);
		});
		// Subtle CRT shutdown whine
		const crt = this.ctx.createOscillator();
		crt.type = "sine";
		crt.frequency.setValueAtTime(1400, now);
		crt.frequency.exponentialRampToValueAtTime(120, now + 0.42);
		const cg = this.ctx.createGain();
		cg.gain.setValueAtTime(0.016, now);
		cg.gain.exponentialRampToValueAtTime(0.001, now + 0.44);
		crt.connect(cg);
		cg.connect(panner);
		crt.start(now);
		crt.stop(now + 0.46);
	}

	dispose(): void {
		this.stopCurrentVoice();
		void this.ctx?.close();
		this.ctx = null;
	}
}
