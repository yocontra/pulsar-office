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
}

/**
 * Near-instant voice pipeline:
 *  - STT: Browser Web Speech API streaming interim transcript (0ms setup)
 *  - TTS: Sentence-pipelined fetch to `/api/plugins/office/tts` (macOS `say` / Cartesia / ElevenLabs / OpenAI)
 *         played through Web Audio HRTF SpatialAudio with RMS lip-sync, falling back cleanly to `speechSynthesis`.
 */
export class VoiceController {
	private audio: SpatialAudio;
	private callbacks: VoiceCallbacks;
	private rec: SpeechRecognitionLike | null = null;
	private listening = false;
	private speakSeq = 0;
	private ttsAvailable = true;
	private speakQueue: Array<{ agentId: string; voiceId: string; pos: Vec3; text: string }> = [];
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

	get isSupported(): boolean {
		const w = window as unknown as Record<string, unknown>;
		return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
	}

	get isListening(): boolean {
		return this.listening;
	}

	startListening(): boolean {
		this.audio.unlock();
		if (this.listening) return true;
		const w = window as unknown as {
			SpeechRecognition?: new () => SpeechRecognitionLike;
			webkitSpeechRecognition?: new () => SpeechRecognitionLike;
		};
		const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
		if (!Ctor) {
			return false;
		}
		const rec = new Ctor();
		rec.continuous = false;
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
			if (final) latestFinal = final.trim();
			this.callbacks.onInterimTranscript((final + " " + interim).trim());
		};
		rec.onerror = () => {
			this.listening = false;
			this.callbacks.onListeningChange(false);
		};
		rec.onend = () => {
			this.listening = false;
			this.callbacks.onListeningChange(false);
			if (latestFinal) {
				this.callbacks.onFinalTranscript(latestFinal);
				latestFinal = "";
			}
			this.callbacks.onInterimTranscript("");
		};

		try {
			this.rec = rec;
			rec.start();
			this.listening = true;
			this.callbacks.onListeningChange(true);
			return true;
		} catch {
			this.listening = false;
			this.callbacks.onListeningChange(false);
			return false;
		}
	}

	stopListening(): void {
		if (!this.listening) return;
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
		opts?: { interrupt?: boolean },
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
			this.speakQueue.push({ agentId, voiceId, pos, text: s });
		}
		if (!this.speaking) {
			void this.drainQueue(this.speakSeq);
		}
	}

	private async fetchTts(text: string, voiceId: string): Promise<ArrayBuffer | null> {
		if (!this.ttsAvailable) return null;
		try {
			const res = await fetch(`${this.baseUrl}/api/plugins/office/tts`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Pulsar": "1",
				},
				body: JSON.stringify({ text, voiceId }),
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

	private speakBrowserFallback(text: string, voiceId: string): Promise<void> {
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
			u.rate = 1.02;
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
			const curPromise = prefetched ?? this.fetchTts(item.text, item.voiceId);
			// Pipeline next sentence fetch while current one plays!
			const next = this.speakQueue[0];
			prefetched = next ? this.fetchTts(next.text, next.voiceId) : null;

			this.callbacks.onSpeakingChange(item.agentId, item.text);
			const buf = await curPromise;
			if (seq !== this.speakSeq) break;

			if (buf && buf.byteLength > 100) {
				await this.audio.playVoiceBuffer(item.agentId, item.pos, buf);
			} else {
				await this.speakBrowserFallback(item.text, item.voiceId);
			}
		}

		if (seq === this.speakSeq) {
			this.speaking = false;
			this.callbacks.onSpeakingChange(null, "");
		}
	}

	dispose(): void {
		this.stopListening();
		this.stopSpeaking();
	}
}
