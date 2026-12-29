import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
	OfficePluginConfig,
	VoiceCapabilities,
	VoiceOption,
} from "../shared/types.ts";
import { KOKORO_VOICES } from "../shared/voices.ts";

const execFileAsync = promisify(execFile);

const MACOS_VOICES: VoiceOption[] = [
	{ id: "Daniel", label: "Daniel (UK)", provider: "macos", gender: "male" },
	{ id: "Samantha", label: "Samantha (US)", provider: "macos", gender: "female" },
	{ id: "Karen", label: "Karen (AU)", provider: "macos", gender: "female" },
	{ id: "Moira", label: "Moira (IE)", provider: "macos", gender: "female" },
	{ id: "Rishi", label: "Rishi (IN)", provider: "macos", gender: "male" },
	{ id: "Tessa", label: "Tessa (ZA)", provider: "macos", gender: "female" },
	{ id: "Fred", label: "Fred (US)", provider: "macos", gender: "male" },
	{ id: "Eddy (English (US))", label: "Eddy (US)", provider: "macos", gender: "male" },
	{ id: "Reed (English (US))", label: "Reed (US)", provider: "macos", gender: "male" },
	{ id: "Rocko (English (US))", label: "Rocko (US)", provider: "macos", gender: "male" },
	{ id: "Arthur", label: "Arthur (UK)", provider: "macos", gender: "male" },
	{ id: "Ralph", label: "Ralph (US)", provider: "macos", gender: "male" },
	{ id: "Flo (English (US))", label: "Flo (US)", provider: "macos", gender: "female" },
	{ id: "Sandy (English (US))", label: "Sandy (US)", provider: "macos", gender: "female" },
	{ id: "Shelley (English (US))", label: "Shelley (US)", provider: "macos", gender: "female" },
	{ id: "Kathy", label: "Kathy (US)", provider: "macos", gender: "female" },
];

const ALLOWED_MACOS_VOICE_SET = new Set(MACOS_VOICES.map((v) => v.id));

const OPENAI_VOICES: VoiceOption[] = [
	{ id: "onyx", label: "Onyx", provider: "openai", gender: "male" },
	{ id: "nova", label: "Nova", provider: "openai", gender: "female" },
	{ id: "echo", label: "Echo", provider: "openai", gender: "male" },
	{ id: "shimmer", label: "Shimmer", provider: "openai", gender: "female" },
	{ id: "fable", label: "Fable", provider: "openai", gender: "male" },
	{ id: "alloy", label: "Alloy", provider: "openai", gender: "female" },
	{ id: "ash", label: "Ash", provider: "openai", gender: "male" },
	{ id: "sage", label: "Sage", provider: "openai", gender: "female" },
	{ id: "ballad", label: "Ballad", provider: "openai", gender: "male" },
	{ id: "coral", label: "Coral", provider: "openai", gender: "female" },
];

export const DEFAULT_MAX_VOICE_LEN = 420;
const LRU_MAX_ENTRIES = 64;

const SAY_PATH = "/usr/bin/say";
const hasMacSay = process.platform === "darwin" && existsSync(SAY_PATH);

export function sanitizeForSpeech(raw: string, maxLen = DEFAULT_MAX_VOICE_LEN): string {
	let s = raw
		// Strip fenced code blocks
		.replace(/```[\s\S]*?```/g, " code block omitted. ")
		// Inline code backticks
		.replace(/`([^`]+)`/g, "$1")
		// Markdown links [label](url) -> label
		.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
		// Bare URLs
		.replace(/https?:\/\/\S+/g, "link")
		// File paths longer than 2 segments -> basename
		.replace(/(?:\/[\w.-]+){3,}/g, (m) => m.split("/").pop() ?? "file")
		// Markdown formatting chars
		.replace(/[*_~#>|]/g, " ")
		// Collapse whitespace
		.replace(/\s+/g, " ")
		.trim();
	// Strip leading dash or flag sequences so `say` never parses text as an option
	s = s.replace(/^-+/, "").trim();
	if (s.length > maxLen) {
		const cut = s.slice(0, maxLen);
		const lastPunct = Math.max(
			cut.lastIndexOf(". "),
			cut.lastIndexOf("! "),
			cut.lastIndexOf("? "),
		);
		s = lastPunct > maxLen * 0.4 ? cut.slice(0, lastPunct + 1) : `${cut.trimEnd()}...`;
	}
	return s;
}

export function detectVoiceCapabilities(
	config: Readonly<OfficePluginConfig> = {},
	env: NodeJS.ProcessEnv = process.env,
): VoiceCapabilities {
	const pref = config.ttsProvider ?? "auto";
	const cartesiaKey = config.cartesiaApiKey || env.CARTESIA_API_KEY;
	const elevenKey = config.elevenLabsApiKey || env.ELEVENLABS_API_KEY;
	const openaiKey = config.openaiApiKey || env.OPENAI_API_KEY;
	const groqKey = config.groqApiKey || env.GROQ_API_KEY;
	const deepgramKey = config.deepgramApiKey || env.DEEPGRAM_API_KEY;

	let ttsProvider: VoiceCapabilities["ttsProvider"] = "kokoro";
	if (pref === "browser") {
		ttsProvider = "browser";
	} else if (pref === "macos" && hasMacSay) {
		ttsProvider = "macos";
	} else if ((pref === "auto" || pref === "cartesia") && cartesiaKey) {
		ttsProvider = "cartesia";
	} else if ((pref === "auto" || pref === "elevenlabs") && elevenKey) {
		ttsProvider = "elevenlabs";
	} else if ((pref === "auto" || pref === "openai") && openaiKey) {
		ttsProvider = "openai";
	} else if (pref === "auto" || pref === "kokoro") {
		ttsProvider = "kokoro";
	} else if (hasMacSay) {
		ttsProvider = "macos";
	} else {
		ttsProvider = "browser";
	}

	let sttProvider: VoiceCapabilities["sttProvider"] = "browser";
	if (groqKey) sttProvider = "groq";
	else if (openaiKey) sttProvider = "openai";
	else if (deepgramKey) sttProvider = "deepgram";

	const voices: VoiceOption[] =
		ttsProvider === "kokoro"
			? KOKORO_VOICES
			: ttsProvider === "macos"
				? MACOS_VOICES
				: ttsProvider === "openai"
					? OPENAI_VOICES
					: [
							{ id: "default-m", label: "Executive Male", provider: ttsProvider, gender: "male" },
							{ id: "default-f", label: "Executive Female", provider: ttsProvider, gender: "female" },
						];

	return { ttsProvider, sttProvider, voices };
}

export interface SynthResult {
	ok: true;
	audio: Uint8Array;
	contentType: string;
	provider: VoiceCapabilities["ttsProvider"];
	cached: boolean;
}

export interface SynthFallback {
	ok: false;
	fallback: "browser";
	reason: string;
}

export class VoiceEngine {
	private readonly cache = new Map<string, { audio: Uint8Array; contentType: string; provider: VoiceCapabilities["ttsProvider"] }>();
	private readonly config: Readonly<OfficePluginConfig>;
	private readonly env: NodeJS.ProcessEnv;

	constructor(config: Readonly<OfficePluginConfig> = {}, env: NodeJS.ProcessEnv = process.env) {
		this.config = config;
		this.env = env;
	}

	capabilities(): VoiceCapabilities {
		return detectVoiceCapabilities(this.config, this.env);
	}

	private cacheGet(key: string) {
		const hit = this.cache.get(key);
		if (!hit) return null;
		this.cache.delete(key);
		this.cache.set(key, hit);
		return hit;
	}

	private cacheSet(key: string, val: { audio: Uint8Array; contentType: string; provider: VoiceCapabilities["ttsProvider"] }) {
		if (this.cache.size >= LRU_MAX_ENTRIES) {
			const oldest = this.cache.keys().next().value;
			if (oldest !== undefined) this.cache.delete(oldest);
		}
		this.cache.set(key, val);
	}

	async synthesize(
		rawText: string,
		voiceId?: string,
		speed?: number,
	): Promise<SynthResult | SynthFallback> {
		const maxLen = this.config.maxVoiceLength ?? DEFAULT_MAX_VOICE_LEN;
		const text = sanitizeForSpeech(rawText, maxLen);
		if (!text) {
			return { ok: false, fallback: "browser", reason: "empty_text" };
		}

		const caps = this.capabilities();
		if (caps.ttsProvider === "browser" || caps.ttsProvider === "kokoro") {
			// Kokoro runs in-browser on WebGPU/WASM; only serve macOS `say` as instant warm-up fallback when explicitly requested or available
			if (caps.ttsProvider === "kokoro" && hasMacSay) {
				// Let client fall through only when Kokoro is not ready yet
				return { ok: false, fallback: "browser", reason: "kokoro_client_side" };
			}
			return { ok: false, fallback: "browser", reason: "no_server_tts" };
		}

		const resolvedVoice = voiceId?.trim() || caps.voices[0]?.id || "Daniel";
		const clampedSpeed = Math.max(0.75, Math.min(1.35, speed ?? 1.0));
		const cacheKey = `${caps.ttsProvider}:${resolvedVoice}:${clampedSpeed.toFixed(2)}:${text}`;
		const cached = this.cacheGet(cacheKey);
		if (cached) {
			return { ok: true, ...cached, cached: true };
		}

		try {
			if (caps.ttsProvider === "openai") {
				const key = this.config.openaiApiKey || this.env.OPENAI_API_KEY!;
				const res = await fetch("https://api.openai.com/v1/audio/speech", {
					method: "POST",
					headers: {
						Authorization: `Bearer ${key}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						model: "tts-1",
						voice: OPENAI_VOICES.some((v) => v.id === resolvedVoice)
							? resolvedVoice
							: "onyx",
						input: text,
						response_format: "mp3",
						speed: clampedSpeed,
					}),
				});
				if (!res.ok) throw new Error(`OpenAI TTS HTTP ${res.status}`);
				const audio = new Uint8Array(await res.arrayBuffer());
				const val = { audio, contentType: "audio/mpeg", provider: "openai" as const };
				this.cacheSet(cacheKey, val);
				return { ok: true, ...val, cached: false };
			}

			if (caps.ttsProvider === "cartesia") {
				const key = this.config.cartesiaApiKey || this.env.CARTESIA_API_KEY!;
				const res = await fetch("https://api.cartesia.ai/tts/bytes", {
					method: "POST",
					headers: {
						"X-API-Key": key,
						"Cartesia-Version": "2024-06-10",
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						model_id: "sonic-english",
						transcript: text,
						voice: {
							mode: "id",
							id: resolvedVoice.length > 20 ? resolvedVoice : "a0e99841-438c-4a64-b679-ae501e7d6091",
						},
						output_format: {
							container: "wav",
							encoding: "pcm_s16le",
							sample_rate: 22050,
						},
					}),
				});
				if (!res.ok) throw new Error(`Cartesia TTS HTTP ${res.status}`);
				const audio = new Uint8Array(await res.arrayBuffer());
				const val = { audio, contentType: "audio/wav", provider: "cartesia" as const };
				this.cacheSet(cacheKey, val);
				return { ok: true, ...val, cached: false };
			}

			if (caps.ttsProvider === "elevenlabs") {
				const key = this.config.elevenLabsApiKey || this.env.ELEVENLABS_API_KEY!;
				const vid = resolvedVoice.length > 10 ? resolvedVoice : "pNInz6obpgDQGcFmaJgB";
				const res = await fetch(
					`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(vid)}/stream`,
					{
						method: "POST",
						headers: {
							"xi-api-key": key,
							"Content-Type": "application/json",
							Accept: "audio/mpeg",
						},
						body: JSON.stringify({
							text,
							model_id: "eleven_flash_v2_5",
							voice_settings: { stability: 0.5, similarity_boost: 0.75 },
						}),
					},
				);
				if (!res.ok) throw new Error(`ElevenLabs TTS HTTP ${res.status}`);
				const audio = new Uint8Array(await res.arrayBuffer());
				const val = { audio, contentType: "audio/mpeg", provider: "elevenlabs" as const };
				this.cacheSet(cacheKey, val);
				return { ok: true, ...val, cached: false };
			}

			if (caps.ttsProvider === "macos") {
				const voice = ALLOWED_MACOS_VOICE_SET.has(resolvedVoice)
					? resolvedVoice
					: "Daniel";
				const wpm = Math.round(182 * clampedSpeed);
				const outFile = join(
					tmpdir(),
					`pulsar-office-tts-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`,
				);
				try {
					await execFileAsync(
						SAY_PATH,
						[
							"-v",
							voice,
							"-r",
							String(wpm),
							"--data-format=LEI16@22050",
							"--file-format=WAVE",
							"-o",
							outFile,
							"--",
							text,
						],
						{ timeout: 10_000 },
					);
					const buf = await readFile(outFile);
					const audio = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
					const val = { audio, contentType: "audio/wav", provider: "macos" as const };
					this.cacheSet(cacheKey, val);
					return { ok: true, ...val, cached: false };
				} finally {
					await unlink(outFile).catch(() => {});
				}
			}
		} catch (err) {
			return {
				ok: false,
				fallback: "browser",
				reason: err instanceof Error ? err.message : String(err),
			};
		}

		return { ok: false, fallback: "browser", reason: "unsupported_provider" };
	}

	async transcribe(audioBytes: Uint8Array, mimeType = "audio/webm"): Promise<{ text?: string; fallback?: "browser"; reason?: string }> {
		const caps = this.capabilities();
		if (caps.sttProvider === "browser") {
			return { fallback: "browser", reason: "no_server_stt" };
		}
		try {
			const ext = mimeType.includes("wav") ? "wav" : mimeType.includes("mp4") ? "mp4" : "webm";
			if (caps.sttProvider === "groq" || caps.sttProvider === "openai") {
				const isGroq = caps.sttProvider === "groq";
				const key = isGroq
					? this.config.groqApiKey || this.env.GROQ_API_KEY!
					: this.config.openaiApiKey || this.env.OPENAI_API_KEY!;
				const endpoint = isGroq
					? "https://api.groq.com/openai/v1/audio/transcriptions"
					: "https://api.openai.com/v1/audio/transcriptions";
				const model = isGroq ? "whisper-large-v3-turbo" : "whisper-1";
				const form = new FormData();
				const safeBuf = audioBytes.slice().buffer as ArrayBuffer;
				form.append("file", new Blob([safeBuf], { type: mimeType }), `speech.${ext}`);
				form.append("model", model);
				const res = await fetch(endpoint, {
					method: "POST",
					headers: { Authorization: `Bearer ${key}` },
					body: form,
				});
				if (!res.ok) throw new Error(`STT HTTP ${res.status}`);
				const data = (await res.json()) as { text?: string };
				return { text: (data.text ?? "").trim() };
			}
			if (caps.sttProvider === "deepgram") {
				const key = this.config.deepgramApiKey || this.env.DEEPGRAM_API_KEY!;
				const res = await fetch(
					"https://api.deepgram.com/v1/listen?model=nova-2&smart_format=true",
					{
						method: "POST",
						headers: {
							Authorization: `Token ${key}`,
							"Content-Type": mimeType,
						},
						body: audioBytes.slice().buffer as ArrayBuffer,
					},
				);
				if (!res.ok) throw new Error(`Deepgram HTTP ${res.status}`);
				const data = (await res.json()) as {
					results?: { channels?: Array<{ alternatives?: Array<{ transcript?: string }> }> };
				};
				return { text: data.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() ?? "" };
			}
		} catch (err) {
			return { fallback: "browser", reason: err instanceof Error ? err.message : String(err) };
		}
		return { fallback: "browser", reason: "unsupported" };
	}
}
