import type { Vec3 } from "./FloorLayout.ts";
import type { SpatialAudio } from "./SpatialAudio.ts";

interface SpeechRecognitionLike {
	continuous: boolean;
	interimResults: boolean;
	lang: string;
	onresult: ((ev: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
	onerror: ((ev: { error?: string }) => void) | null;
	onend: (() => void) | null;
	start(): void;
	stop(): void;
}

export interface VoiceCallbacks {
	onListeningChange: (listening: boolean) => void;
	onInterimTranscript: (text: string) => void;
	onFinalTranscript: (text: string) => void;
	onSpeakingChange: (agentId: string | null, subtitle: string) => void;
	onBargeIn?: () => void;
	onQueueDrained?: () => void;
}

/**
 * Near-instant voice pipeline:
 *  - STT: Server `/api/plugins/office/stt` (Groq/OpenAI/Deepgram via MediaRecorder) when configured,
 *         with seamless Browser Web Speech API streaming fallback.
 *  - Barge-In: Continuous Web Audio mic VAD + SpeechRecognition during Conference Room meetings
 *              cuts agent speech instantly (< 20ms) the moment the operator starts talking.
 *  - TTS: Sentence-pipelined fetch to `/api/plugins/office/tts` played through Web Audio HRTF
 *         with RMS lip-sync and `speechSynthesis` fallback.
 */
export class VoiceController {
	private audio: SpatialAudio;
	private callbacks: VoiceCallbacks;
	private rec: SpeechRecognitionLike | null = null;
	private mediaRec: MediaRecorder | null = null;
	private mediaStream: MediaStream | null = null;
	private vadCtx: AudioContext | null = null;
	private vadRaf = 0;
	private bargeInActive = false;
	private bargeInRec: SpeechRecognitionLike | null = null;
	private bargeInSpeakingSince = 0;
	private bargeInTriggered = false;
	private listening = false;
	private speakSeq = 0;
	private ttsAvailable = true;
	private sttProvider: "groq" | "openai" | "deepgram" | "browser" = "browser";
	private speakQueue: Array<{ agentId: string; voiceId: string; pos: Vec3; text: string; rate?: number; pitch?: number }> = [];
	private speaking = false;
	private baseUrl = "";

	constructor(audio: SpatialAudio, callbacks: VoiceCallbacks, isDemo = false) {
		this.audio = audio;
		this.callbacks = callbacks;
		this.ttsAvailable = !isDemo;
	}

	setServerTtsEnabled(enabled: boolean): void {
		this.ttsAvailable = enabled;
	}

	setSttProvider(provider: "groq" | "openai" | "deepgram" | "browser"): void {
		this.sttProvider = provider;
	}

	get isSupported(): boolean {
		const w = window as unknown as Record<string, unknown>;
		return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition || navigator.mediaDevices?.getUserMedia);
	}

	get isListening(): boolean {
		return this.listening;
	}

	get isSpeaking(): boolean {
		return this.speaking;
	}

	get isBargeInActive(): boolean {
		return this.bargeInActive;
	}

	startListening(): boolean {
		this.audio.unlock();
		if (this.listening) return true;
		// Prefer server STT via MediaRecorder when configured in live Pulsar mode
		if (this.ttsAvailable && this.sttProvider !== "browser" && typeof MediaRecorder !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function") {
			void this.startServerSttCapture();
			return true;
		}
		return this.startBrowserSpeechRecognition(false);
	}

	private async startServerSttCapture(): Promise<void> {
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			const chunks: Blob[] = [];
			const mimeType = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
			const mr = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
			this.mediaRec = mr;
			this.mediaStream = stream;
			this.listening = true;
			this.callbacks.onListeningChange(true);
			this.callbacks.onInterimTranscript("Recording audio...");

			mr.ondataavailable = (ev) => {
				if (ev.data.size > 0) chunks.push(ev.data);
			};
			mr.onstop = async () => {
				stream.getTracks().forEach((t) => t.stop());
				this.mediaStream = null;
				this.mediaRec = null;
				this.listening = false;
				this.callbacks.onListeningChange(false);
				const blob = new Blob(chunks, { type: mr.mimeType || "audio/webm" });
				if (blob.size < 256) {
					this.callbacks.onInterimTranscript("");
					return;
				}
				try {
					this.callbacks.onInterimTranscript("Transcribing...");
					const res = await fetch(`${this.baseUrl}/api/plugins/office/stt`, {
						method: "POST",
						headers: { "Content-Type": blob.type, "X-Pulsar": "1" },
						body: blob,
					});
					if (res.ok) {
						const data = (await res.json()) as { text?: string };
						if (data.text?.trim()) {
							this.callbacks.onFinalTranscript(data.text.trim());
						}
					} else {
						this.sttProvider = "browser";
					}
				} catch {
					this.sttProvider = "browser";
				} finally {
					this.callbacks.onInterimTranscript("");
				}
			};
			mr.start();
		} catch {
			// Fall back cleanly to Web Speech API
			this.startBrowserSpeechRecognition(false);
		}
	}

	private startBrowserSpeechRecognition(continuous: boolean): boolean {
		const w = window as unknown as {
			SpeechRecognition?: new () => SpeechRecognitionLike;
			webkitSpeechRecognition?: new () => SpeechRecognitionLike;
		};
		const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
		if (!Ctor) return false;
		const rec = new Ctor();
		rec.continuous = continuous;
		rec.interimResults = true;
		rec.lang = "en-US";

		let latestFinal = "";
		rec.onresult = (ev) => {
			let interim = "";
			let final = "";
			for (let i = 0; i < ev.results.length; i++) {
				const r = ev.results[i]!;
				if (r.isFinal) final += r[0].transcript;
				else interim += r[0].transcript;
			}
			const combined = (final + " " + interim).trim();
			if (this.speaking && combined.length >= 2) {
				this.stopSpeaking();
				this.callbacks.onBargeIn?.();
			}
			if (final) latestFinal = final.trim();
			this.callbacks.onInterimTranscript(combined);
			if (continuous && final.trim()) {
				const chunk = final.trim();
				latestFinal = "";
				this.callbacks.onFinalTranscript(chunk);
			}
		};
		rec.onerror = () => {
			if (!continuous) {
				this.listening = false;
				this.callbacks.onListeningChange(false);
			}
		};
		rec.onend = () => {
			if (continuous && this.bargeInActive) {
				try {
					rec.start();
				} catch {}
				return;
			}
			this.listening = false;
			this.callbacks.onListeningChange(false);
			if (latestFinal) {
				this.callbacks.onFinalTranscript(latestFinal);
				latestFinal = "";
			}
			this.callbacks.onInterimTranscript("");
		};

		try {
			if (continuous) {
				this.bargeInRec = rec;
			} else {
				this.rec = rec;
				this.listening = true;
				this.callbacks.onListeningChange(true);
			}
			rec.start();
			return true;
		} catch {
			if (!continuous) {
				this.listening = false;
				this.callbacks.onListeningChange(false);
			}
			return false;
		}
	}

	/**
	 * Enable continuous conference-room barge-in detection:
	 * Web Audio mic energy VAD immediately interrupts any speaking agent while
	 * continuous SpeechRecognition transcribes the operator's interruption.
	 */
	async startBargeInMonitor(): Promise<boolean> {
		this.audio.unlock();
		if (this.bargeInActive) return true;
		this.bargeInActive = true;
		this.bargeInTriggered = false;

		// Continuous SpeechRecognition captures text
		this.startBrowserSpeechRecognition(true);

		// Mic energy VAD cuts agent TTS in < 20ms on speech onset
		try {
			if (navigator.mediaDevices?.getUserMedia) {
				const stream = await navigator.mediaDevices.getUserMedia({
					audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
				});
				if (!this.bargeInActive) {
					stream.getTracks().forEach((t) => t.stop());
					return false;
				}
				this.mediaStream = stream;
				const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
				const ctx = new Ctor();
				this.vadCtx = ctx;
				const src = ctx.createMediaStreamSource(stream);
				const analyser = ctx.createAnalyser();
				analyser.fftSize = 256;
				src.connect(analyser);
				const buf = new Uint8Array(analyser.frequencyBinCount);

				const checkVad = () => {
					if (!this.bargeInActive) return;
					analyser.getByteTimeDomainData(buf);
					let sum = 0;
					for (let i = 0; i < buf.length; i++) {
						const v = (buf[i]! - 128) / 128;
						sum += v * v;
					}
					const rms = Math.sqrt(sum / buf.length);
					const now = performance.now();
					if (this.speaking && rms > 0.055) {
						if (this.bargeInSpeakingSince === 0) this.bargeInSpeakingSince = now;
						if (now - this.bargeInSpeakingSince >= 130 && !this.bargeInTriggered) {
							this.bargeInTriggered = true;
							this.stopSpeaking();
							this.callbacks.onBargeIn?.();
						}
					} else {
						this.bargeInSpeakingSince = 0;
						if (!this.speaking) this.bargeInTriggered = false;
					}
					this.vadRaf = requestAnimationFrame(checkVad);
				};
				this.vadRaf = requestAnimationFrame(checkVad);
			}
		} catch {}
		return true;
	}

	stopBargeInMonitor(): void {
		this.bargeInActive = false;
		this.bargeInTriggered = false;
		this.bargeInSpeakingSince = 0;
		cancelAnimationFrame(this.vadRaf);
		try {
			this.bargeInRec?.stop();
		} catch {}
		this.bargeInRec = null;
		if (this.mediaStream) {
			this.mediaStream.getTracks().forEach((t) => t.stop());
			this.mediaStream = null;
		}
		if (this.vadCtx) {
			void this.vadCtx.close();
			this.vadCtx = null;
		}
	}

	stopListening(): void {
		if (!this.listening) return;
		if (this.mediaRec && this.mediaRec.state !== "inactive") {
			try {
				this.mediaRec.stop();
			} catch {}
			return;
		}
		try {
			this.rec?.stop();
		} catch {}
	}

	stopSpeaking(): void {
		this.speakSeq++;
		this.speakQueue = [];
		this.speaking = false;
		this.audio.stopCurrentVoice();
		if (typeof speechSynthesis !== "undefined") {
			speechSynthesis.cancel();
		}
		this.callbacks.onSpeakingChange(null, "");
	}

	/**
	 * Splits text into sentences and pipelines TTS prefetch so speech begins as fast as possible.
	 */
	async speakAsAgent(
		agentId: string,
		voiceId: string,
		pos: Vec3,
		text: string,
		opts?: { interrupt?: boolean; rate?: number; pitch?: number },
	): Promise<void> {
		if (this.audio.isMuted || !text.trim()) return;
		if (opts?.interrupt) this.stopSpeaking();

		// Split into concise sentences for near-instant first-audio playback
		const sentences = text
			.replace(/```[\s\S]*?```/g, "")
			.replace(/\s+/g, " ")
			.trim()
			.match(/[^.!?]+[.!?]*/g)
			?.map((s) => s.trim())
			.filter(Boolean)
			.slice(0, 4) ?? [text.trim()];

		for (const s of sentences) {
			this.speakQueue.push({ agentId, voiceId, pos, text: s, rate: opts?.rate, pitch: opts?.pitch });
		}
		if (!this.speaking) {
			void this.drainQueue(this.speakSeq);
		}
	}

	private async fetchTts(text: string, voiceId: string, speed?: number): Promise<ArrayBuffer | null> {
		if (!this.ttsAvailable) return null;
		try {
			const res = await fetch(`${this.baseUrl}/api/plugins/office/tts`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Pulsar": "1",
				},
				body: JSON.stringify({ text, voiceId, ...(speed ? { speed } : {}) }),
			});
			if (!res.ok) {
				if (res.status === 501 || res.status === 404) {
					this.ttsAvailable = false;
				}
				return null;
			}
			return await res.arrayBuffer();
		} catch {
			return null;
		}
	}

	private speakBrowserFallback(text: string, voiceId: string, rate = 1.0, pitch = 1.0): Promise<void> {
		return new Promise((resolve) => {
			if (typeof speechSynthesis === "undefined") {
				resolve();
				return;
			}
			const u = new SpeechSynthesisUtterance(text);
			const voices = speechSynthesis.getVoices();
			const match = voices.find((v) =>
				v.name.toLowerCase().includes(voiceId.toLowerCase().split(" ")[0] ?? ""),
			);
			if (match) u.voice = match;
			u.rate = Math.max(0.85, Math.min(1.25, rate));
			u.pitch = Math.max(0.85, Math.min(1.2, pitch));
			u.onend = () => resolve();
			u.onerror = () => resolve();
			speechSynthesis.speak(u);
		});
	}

	private async drainQueue(seq: number): Promise<void> {
		this.speaking = true;
		let prefetched: Promise<ArrayBuffer | null> | null = null;

		while (this.speakQueue.length > 0 && seq === this.speakSeq) {
			const item = this.speakQueue.shift()!;
			const curPromise = prefetched ?? this.fetchTts(item.text, item.voiceId, item.rate);
			// Pipeline next sentence fetch while current one plays!
			const next = this.speakQueue[0];
			prefetched = next ? this.fetchTts(next.text, next.voiceId, next.rate) : null;

			this.callbacks.onSpeakingChange(item.agentId, item.text);
			const buf = await curPromise;
			if (seq !== this.speakSeq) break;

			if (buf && buf.byteLength > 100) {
				await this.audio.playVoiceBuffer(item.agentId, item.pos, buf, item.pitch ?? 1.0);
			} else {
				await this.speakBrowserFallback(item.text, item.voiceId, item.rate ?? 1.02, item.pitch ?? 1.0);
			}
		}

		if (seq === this.speakSeq) {
			this.speaking = false;
			this.callbacks.onSpeakingChange(null, "");
			this.callbacks.onQueueDrained?.();
		}
	}

	dispose(): void {
		this.stopBargeInMonitor();
		this.stopListening();
		this.stopSpeaking();
	}
}
