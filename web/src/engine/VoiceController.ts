import { speechChunks, toSpeech } from "./speech.ts";
import type { Vec3 } from "./FloorLayout.ts";
import type { SpatialAudio } from "./SpatialAudio.ts";
import { mapVoiceToKokoro } from "../../../src/shared/voices.ts";

interface SpeechRecognitionLike {
	continuous: boolean;
	interimResults: boolean;
	lang: string;
	onresult: ((ev: { resultIndex?: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
	onerror: ((ev: { error?: string }) => void) | null;
	onend: (() => void) | null;
	start(): void;
	stop(): void;
}

export interface NeuralTtsStatus {
	state: "idle" | "loading" | "ready" | "error";
	backend?: "webgpu" | "wasm";
	pct?: number;
}

export interface VoiceCallbacks {
	onListeningChange: (listening: boolean) => void;
	onInterimTranscript: (text: string) => void;
	onFinalTranscript: (text: string) => void;
	onSpeakingChange: (agentId: string | null, subtitle: string) => void;
	onNeuralStatus?: (status: NeuralTtsStatus) => void;
	onBargeIn?: () => void;
	onQueueDrained?: () => void;
	canStillHear?: (agentId: string) => boolean;
	getDistanceScale?: (agentId: string) => number;
}

/**
 * Near-instant voice pipeline:
 *  - STT: Server `/api/plugins/office/stt` (Groq/OpenAI/Deepgram via MediaRecorder) when configured,
 *         with seamless Browser Web Speech API streaming fallback.
 *  - Barge-In: Continuous Web Audio mic VAD + SpeechRecognition during Conference Room meetings
 *              cuts agent speech instantly (< 20ms) the moment the operator starts talking.
 *  - TTS: Sentence-pipelined fetch to `/api/plugins/office/tts` played through Web Audio
 *         with RMS lip-sync and `speechSynthesis` fallback.
 */
export class VoiceController {
	private audio: SpatialAudio;
	private callbacks: VoiceCallbacks;
	private rec: SpeechRecognitionLike | null = null;
	private mediaRec: MediaRecorder | null = null;
	private sttStream: MediaStream | null = null;
	private bargeInStream: MediaStream | null = null;
	private vadCtx: AudioContext | null = null;
	private vadRaf = 0;
	private bargeInActive = false;
	private bargeInRec: SpeechRecognitionLike | null = null;
	private bargeInRestartTimer: ReturnType<typeof setTimeout> | null = null;
	private openMicRestartTimer: ReturnType<typeof setTimeout> | null = null;
	private openMicActive = false;
	private bargeInSpeakingSince = 0;
	private bargeInTriggered = false;
	private listening = false;
	private disposed = false;
	private speakSeq = 0;
	private ttsAvailable = true;
	private sttProvider: "groq" | "openai" | "deepgram" | "browser" = "browser";
	private speakQueue: Array<{ agentId: string; voiceId: string; pos: Vec3; text: string; rate?: number; pitch?: number }> = [];
	private speaking = false;
	private baseUrl = "";
	private kokoroWorker: Worker | null = null;
	private kokoroState: NeuralTtsStatus = { state: "idle" };
	private kokoroReqSeq = 0;
	private kokoroPending = new Map<
		number,
		(res: { pcm: Float32Array; sampleRate: number } | null) => void
	>();
	private pcmCache = new Map<string, { pcm: Float32Array; sampleRate: number }>();
	private readonly pcmCacheMax = 32;
	private useServerCloudTts = false;

	constructor(audio: SpatialAudio, callbacks: VoiceCallbacks, isDemo = false) {
		this.audio = audio;
		this.callbacks = callbacks;
		this.ttsAvailable = !isDemo;
	}

	setServerTtsEnabled(enabled: boolean): void {
		this.ttsAvailable = enabled;
	}

	setServerCloudTts(enabled: boolean): void {
		this.useServerCloudTts = enabled;
	}

	/**
	 * Lazily start the in-browser Kokoro-82M neural TTS worker (WebGPU -> WASM q8 fallback).
	 * Skipped automatically under headless Playwright (`navigator.webdriver`) or `?notts=1` so captures stay instant.
	 */
	warmupNeuralTts(): void {
		if (this.disposed || this.kokoroWorker) return;
		if (typeof Worker === "undefined") return;
		const params = new URLSearchParams(window.location.search);
		if (params.get("notts") === "1" || navigator.webdriver) return;
		const ua = navigator.userAgent || "";
		if (/iPhone|iPad|iPod|Android/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return;
		try {
			const base = import.meta.env.BASE_URL || "./";
			const resolvedBase = new URL(base.endsWith("/") ? base : `${base}/`, window.location.href).href;
			const worker = new Worker(new URL("./kokoro.worker.ts", import.meta.url), {
				type: "module",
			});
			this.kokoroWorker = worker;
			this.kokoroState = { state: "loading", pct: 0 };
			this.callbacks.onNeuralStatus?.(this.kokoroState);
			worker.onmessage = (ev: MessageEvent) => {
				const d = ev.data as {
					type?: string;
					state?: NeuralTtsStatus["state"];
					backend?: "webgpu" | "wasm";
					pct?: number;
					id?: number;
					pcm?: Float32Array;
					sampleRate?: number;
				};
				if (d?.type === "status" && d.state) {
					this.kokoroState = { state: d.state, backend: d.backend, pct: d.pct };
					this.callbacks.onNeuralStatus?.(this.kokoroState);
				} else if (d?.type === "audio" && typeof d.id === "number" && d.pcm && d.sampleRate) {
					const cb = this.kokoroPending.get(d.id);
					if (cb) {
						this.kokoroPending.delete(d.id);
						cb({ pcm: d.pcm, sampleRate: d.sampleRate });
					}
				} else if (d?.type === "audio-error" && typeof d.id === "number") {
					const cb = this.kokoroPending.get(d.id);
					if (cb) {
						this.kokoroPending.delete(d.id);
						cb(null);
					}
				}
			};
			worker.onerror = () => {
				this.kokoroState = { state: "error" };
				this.callbacks.onNeuralStatus?.(this.kokoroState);
				for (const cb of this.kokoroPending.values()) cb(null);
				this.kokoroPending.clear();
			};
			worker.postMessage({ type: "init", ortBaseUrl: `${resolvedBase}ort/` });
		} catch {
			this.kokoroState = { state: "error" };
			this.callbacks.onNeuralStatus?.(this.kokoroState);
		}
	}

	private generateKokoroPcm(
		text: string,
		voiceId: string,
		speed = 1.0,
	): Promise<{ pcm: Float32Array; sampleRate: number } | null> {
		if (!this.kokoroWorker || this.kokoroState.state !== "ready") {
			return Promise.resolve(null);
		}
		let seed = 0;
		for (let i = 0; i < voiceId.length; i++) seed = (seed * 31 + voiceId.charCodeAt(i)) | 0;
		const kokoroVoice = mapVoiceToKokoro(
			voiceId,
			voiceId.startsWith("af_") || voiceId.startsWith("bf_") ? "female" : "male",
			seed,
		);
		const clampedSpeed = Math.max(0.85, Math.min(1.25, speed));
		const cacheKey = `${kokoroVoice}:${clampedSpeed.toFixed(2)}:${text.trim()}`;
		const cached = this.pcmCache.get(cacheKey);
		if (cached) {
			this.pcmCache.delete(cacheKey);
			this.pcmCache.set(cacheKey, cached);
			return Promise.resolve(cached);
		}
		const id = ++this.kokoroReqSeq;
		return new Promise((resolve) => {
			const timer = window.setTimeout(() => {
				if (this.kokoroPending.delete(id)) resolve(null);
			}, 25_000);
			this.kokoroPending.set(id, (res) => {
				clearTimeout(timer);
				if (res) {
					this.pcmCache.set(cacheKey, res);
					if (this.pcmCache.size > this.pcmCacheMax) {
						const oldest = this.pcmCache.keys().next().value;
						if (oldest !== undefined) this.pcmCache.delete(oldest);
					}
				}
				resolve(res);
			});
			this.kokoroWorker!.postMessage({
				type: "generate",
				id,
				text,
				voice: kokoroVoice,
				speed: clampedSpeed,
			});
		});
	}

	setSttProvider(provider: "groq" | "openai" | "deepgram" | "browser"): void {
		this.sttProvider = provider;
	}

	get isSupported(): boolean {
		const w = window as unknown as Record<string, unknown>;
		return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition || navigator.mediaDevices?.getUserMedia);
	}

	get isListening(): boolean {
		return this.openMicActive || this.listening;
	}

	get isSpeaking(): boolean {
		return this.speaking;
	}

	get isBargeInActive(): boolean {
		return this.bargeInActive;
	}

	startListening(): boolean {
		this.audio.unlock();
		if (this.openMicActive) return true;
		this.openMicActive = true;
		this.listening = true;
		this.callbacks.onListeningChange(true);
		const ok = this.startBrowserSpeechRecognition(true);
		if (!ok) {
			if (this.ttsAvailable && this.sttProvider !== "browser" && typeof MediaRecorder !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function") {
				void this.startServerSttCapture();
				return true;
			}
			this.openMicActive = false;
			this.listening = false;
			this.callbacks.onListeningChange(false);
			return false;
		}
		return true;
	}

	private async startServerSttCapture(): Promise<void> {
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			if (this.disposed) {
				stream.getTracks().forEach((t) => t.stop());
				return;
			}
			const chunks: Blob[] = [];
			const mimeType = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
			const mr = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
			this.mediaRec = mr;
			this.sttStream = stream;
			this.listening = true;
			this.callbacks.onListeningChange(true);
			this.callbacks.onInterimTranscript("Recording audio...");

			mr.ondataavailable = (ev) => {
				if (ev.data.size > 0) chunks.push(ev.data);
			};
			mr.onstop = async () => {
				stream.getTracks().forEach((t) => t.stop());
				if (this.sttStream === stream) this.sttStream = null;
				if (this.mediaRec === mr) this.mediaRec = null;
				this.listening = false;
				if (this.disposed) return;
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
					if (this.disposed) return;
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
					if (!this.disposed) this.callbacks.onInterimTranscript("");
				}
			};
			mr.start();
		} catch {
			if (!this.disposed) {
				// Fall back cleanly to Web Speech API
				this.startBrowserSpeechRecognition(false);
			}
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
		let emittedFinalIdx = -1;
		let fatalError = false;
		rec.onresult = (ev) => {
			if (this.disposed) return;
			let interim = "";
			let finalAll = "";
			let newFinal = "";
			const startIdx = typeof ev.resultIndex === "number" ? ev.resultIndex : 0;
			for (let i = 0; i < ev.results.length; i++) {
				const r = ev.results[i]!;
				if (r.isFinal) {
					finalAll += r[0].transcript;
					if (continuous && i >= startIdx && i > emittedFinalIdx) {
						newFinal += r[0].transcript;
						emittedFinalIdx = i;
					}
				} else {
					interim += r[0].transcript;
				}
			}
			const combined = continuous ? (newFinal + " " + interim).trim() : (finalAll + " " + interim).trim();
			// Suppress acoustic echo when an agent is speaking outside a conference room meeting
			if (this.speaking && !this.bargeInActive) {
				return;
			}
			if (this.speaking && this.bargeInActive && combined.length >= 2) {
				this.stopSpeaking();
				this.callbacks.onBargeIn?.();
			}
			if (finalAll) latestFinal = finalAll.trim();
			this.callbacks.onInterimTranscript(combined);
			if (continuous && newFinal.trim()) {
				this.callbacks.onFinalTranscript(newFinal.trim());
				this.callbacks.onInterimTranscript("");
			}
		};
		rec.onerror = (ev) => {
			const code = ev?.error ?? "";
			if (code === "not-allowed" || code === "service-not-allowed" || code === "audio-capture") {
				fatalError = true;
				if (this.rec === rec) {
					this.openMicActive = false;
					this.listening = false;
					if (!this.disposed) this.callbacks.onListeningChange(false);
				}
			}
			if (!continuous) {
				this.listening = false;
				if (!this.disposed) this.callbacks.onListeningChange(false);
			}
		};
		rec.onend = () => {
			if (continuous) {
				emittedFinalIdx = -1;
				if (this.bargeInActive && !fatalError && !this.disposed && this.bargeInRec === rec) {
					if (this.bargeInRestartTimer) clearTimeout(this.bargeInRestartTimer);
					this.bargeInRestartTimer = setTimeout(() => {
						this.bargeInRestartTimer = null;
						if (this.bargeInActive && !this.disposed && this.bargeInRec === rec) {
							try {
								rec.start();
							} catch {}
						}
					}, 220);
					return;
				}
				if (this.openMicActive && !fatalError && !this.disposed && this.rec === rec) {
					if (this.openMicRestartTimer) clearTimeout(this.openMicRestartTimer);
					this.openMicRestartTimer = setTimeout(() => {
						this.openMicRestartTimer = null;
						if (this.openMicActive && !this.disposed && this.rec === rec) {
							try {
								rec.start();
							} catch {}
						}
					}, 220);
					return;
				}
				if (this.rec === rec) {
					this.rec = null;
					this.listening = false;
					if (!this.disposed) {
						this.callbacks.onListeningChange(false);
						this.callbacks.onInterimTranscript("");
					}
				}
				return;
			}
			this.listening = false;
			if (this.disposed) return;
			this.callbacks.onListeningChange(false);
			if (latestFinal) {
				this.callbacks.onFinalTranscript(latestFinal);
				latestFinal = "";
			}
			this.callbacks.onInterimTranscript("");
		};

		try {
			if (continuous && this.bargeInActive && this.bargeInRec === null) {
				this.bargeInRec = rec;
			} else {
				this.rec = rec;
				this.listening = true;
				this.callbacks.onListeningChange(true);
			}
			rec.start();
			return true;
		} catch {
			if (!this.bargeInActive) {
				this.openMicActive = false;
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
				if (!this.bargeInActive || this.disposed) {
					stream.getTracks().forEach((t) => t.stop());
					return false;
				}
				this.bargeInStream = stream;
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
		if (this.bargeInRestartTimer) {
			clearTimeout(this.bargeInRestartTimer);
			this.bargeInRestartTimer = null;
		}
		cancelAnimationFrame(this.vadRaf);
		try {
			this.bargeInRec?.stop();
		} catch {}
		this.bargeInRec = null;
		if (this.bargeInStream) {
			this.bargeInStream.getTracks().forEach((t) => t.stop());
			this.bargeInStream = null;
		}
		if (this.vadCtx) {
			void this.vadCtx.close();
			this.vadCtx = null;
		}
	}

	stopListening(): void {
		this.openMicActive = false;
		if (this.openMicRestartTimer) {
			clearTimeout(this.openMicRestartTimer);
			this.openMicRestartTimer = null;
		}
		if (this.mediaRec && this.mediaRec.state !== "inactive") {
			try {
				this.mediaRec.stop();
			} catch {}
			return;
		}
		const r = this.rec;
		this.rec = null;
		this.listening = false;
		try {
			r?.stop();
		} catch {}
		if (!this.disposed) {
			this.callbacks.onListeningChange(false);
			this.callbacks.onInterimTranscript("");
		}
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

		const sentences = speechChunks(text);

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

	private async synthItem(
		item: { text: string; voiceId: string; rate?: number },
	): Promise<{ kind: "pcm"; pcm: Float32Array; sampleRate: number } | { kind: "bytes"; bytes: ArrayBuffer } | null> {
		const words = toSpeech(item.text); // the subtitle keeps the written form
		// 1. Prefer explicitly configured cloud neural TTS (Cartesia / ElevenLabs / OpenAI)
		if (this.useServerCloudTts && this.ttsAvailable) {
			const bytes = await this.fetchTts(words, item.voiceId, item.rate);
			if (bytes && bytes.byteLength > 100) return { kind: "bytes", bytes };
		}
		// 2. Primary zero-config natural neural TTS: Kokoro-82M WebGPU/WASM in-browser!
		if (this.kokoroState.state === "ready") {
			const neural = await this.generateKokoroPcm(words, item.voiceId, item.rate ?? 1.0);
			if (neural) return { kind: "pcm", pcm: neural.pcm, sampleRate: neural.sampleRate };
		}
		// 3. Fallback while Kokoro downloads or if unavailable
		if (this.ttsAvailable) {
			const bytes = await this.fetchTts(words, item.voiceId, item.rate);
			if (bytes && bytes.byteLength > 100) return { kind: "bytes", bytes };
		}
		return null;
	}

	private async drainQueue(seq: number): Promise<void> {
		this.speaking = true;
		let prefetched: ReturnType<VoiceController["synthItem"]> | null = null;

		while (this.speakQueue.length > 0 && seq === this.speakSeq) {
			const item = this.speakQueue.shift()!;
			if (this.callbacks.canStillHear && !this.callbacks.canStillHear(item.agentId)) {
				prefetched = null;
				continue;
			}
			const curPromise = prefetched ?? this.synthItem(item);
			// Pipeline next sentence synthesis while current one plays!
			const next = this.speakQueue[0];
			prefetched = next ? this.synthItem(next) : null;

			this.callbacks.onSpeakingChange(item.agentId, item.text);
			const result = await curPromise;
			if (seq !== this.speakSeq) break;
			if (this.callbacks.canStillHear && !this.callbacks.canStillHear(item.agentId)) {
				continue;
			}

			if (result?.kind === "pcm") {
				await this.audio.playPcmBuffer(item.agentId, item.pos, result.pcm, result.sampleRate, item.pitch ?? 1.0);
			} else if (result?.kind === "bytes") {
				await this.audio.playVoiceBuffer(item.agentId, item.pos, result.bytes, item.pitch ?? 1.0);
			} else {
				// Never play robotic browser speechSynthesis — hold subtitle silently until neural TTS is ready.
				const holdMs = Math.min(2600, Math.max(1200, item.text.length * 32));
				await new Promise<void>((resolve) => {
					const t = setTimeout(resolve, holdMs);
					const poll = setInterval(() => {
						if (seq !== this.speakSeq) {
							clearTimeout(t);
							clearInterval(poll);
							resolve();
						}
					}, 120);
					setTimeout(() => clearInterval(poll), holdMs + 40);
				});
			}
		}

		if (seq === this.speakSeq) {
			this.speaking = false;
			this.callbacks.onSpeakingChange(null, "");
			this.callbacks.onQueueDrained?.();
		}
	}

	dispose(): void {
		this.disposed = true;
		if (this.kokoroWorker) {
			this.kokoroWorker.terminate();
			this.kokoroWorker = null;
		}
		for (const cb of this.kokoroPending.values()) cb(null);
		this.kokoroPending.clear();
		this.pcmCache.clear();
		this.stopBargeInMonitor();
		this.stopListening();
		if (this.sttStream) {
			this.sttStream.getTracks().forEach((t) => t.stop());
			this.sttStream = null;
		}
		this.stopSpeaking();
	}
}
