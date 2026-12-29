import { env } from "@huggingface/transformers";
import { KokoroTTS } from "kokoro-js";

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

let tts: KokoroTTS | null = null;
let initPromise: Promise<void> | null = null;
let activeBackend: "webgpu" | "wasm" = "wasm";

type WorkerIn =
	| { type: "init"; ortBaseUrl: string }
	| { type: "generate"; id: number; text: string; voice: string; speed?: number };

async function hasWebGpu(): Promise<{ ok: boolean; f16: boolean }> {
	try {
		const nav = self.navigator as unknown as {
			gpu?: { requestAdapter?: () => Promise<{ features?: { has?: (name: string) => boolean } } | null> };
		};
		if (!nav?.gpu?.requestAdapter) return { ok: false, f16: false };
		const adapter = await nav.gpu.requestAdapter();
		if (!adapter) return { ok: false, f16: false };
		const f16 = Boolean(adapter.features?.has?.("shader-f16"));
		return { ok: true, f16 };
	} catch {
		return { ok: false, f16: false };
	}
}

async function initModel(ortBaseUrl: string): Promise<void> {
	if (tts) return;
	env.allowLocalModels = false;
	env.useBrowserCache = true;
	const wasmCfg = env.backends?.onnx?.wasm;
	if (wasmCfg) {
		wasmCfg.wasmPaths = ortBaseUrl.endsWith("/") ? ortBaseUrl : `${ortBaseUrl}/`;
		wasmCfg.numThreads = Math.min(4, Math.max(1, (self.navigator?.hardwareConcurrency ?? 2) - 1));
	}

	const onProgress = (info: { status?: string; progress?: number; file?: string }) => {
		if (typeof info.progress === "number") {
			self.postMessage({
				type: "status",
				state: "loading",
				backend: activeBackend,
				pct: Math.round(info.progress),
				label: info.file ? `Loading ${info.file}` : "Downloading Kokoro-82M...",
			});
		}
	};

	const tryLoad = async (device: "webgpu" | "wasm", dtype: "fp32" | "fp16" | "q8" | "q4f16") => {
		activeBackend = device;
		self.postMessage({
			type: "status",
			state: "loading",
			backend: device,
			pct: 0,
			label: `Starting Kokoro-82M (${device.toUpperCase()} ${dtype})...`,
		});
		return await KokoroTTS.from_pretrained(MODEL_ID, {
			dtype,
			device,
			progress_callback: onProgress as never,
		});
	};

	try {
		const gpu = await hasWebGpu();
		if (gpu.ok) {
			// Skip fp16 on WebGPU (corrupts ISTFT vocoder on Apple Silicon and causes choppy/low-bitrate audio).
			try {
				tts = await tryLoad("webgpu", "fp32");
			} catch {
				tts = await tryLoad("wasm", "q8");
			}
		} else {
			tts = await tryLoad("wasm", "q8");
		}
		self.postMessage({
			type: "status",
			state: "ready",
			backend: activeBackend,
			pct: 100,
			label: `Kokoro-82M ready (${activeBackend.toUpperCase()})`,
		});
	} catch (err) {
		tts = null;
		initPromise = null;
		self.postMessage({
			type: "status",
			state: "error",
			backend: activeBackend,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

self.onmessage = async (ev: MessageEvent<WorkerIn>) => {
	const msg = ev.data;
	if (!msg) return;

	if (msg.type === "init") {
		if (!initPromise) initPromise = initModel(msg.ortBaseUrl);
		await initPromise;
		return;
	}

	if (msg.type === "generate") {
		if (!tts) {
			self.postMessage({ type: "audio-error", id: msg.id, error: "model_not_ready" });
			return;
		}
		try {
			const out = await tts.generate(msg.text, {
				voice: msg.voice as never,
				speed: msg.speed ?? 1.0,
			});
			const pcm = new Float32Array(out.audio.length);
			for (let i = 0; i < out.audio.length; i++) {
				const s = out.audio[i]!;
				pcm[i] = Number.isFinite(s) ? Math.max(-0.98, Math.min(0.98, s)) : 0;
			}
			(self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(
				{
					type: "audio",
					id: msg.id,
					pcm,
					sampleRate: out.sampling_rate,
				},
				[pcm.buffer],
			);
		} catch (err) {
			self.postMessage({
				type: "audio-error",
				id: msg.id,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}
};
