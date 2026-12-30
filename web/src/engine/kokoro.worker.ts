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

	const tryLoad = async (dtype: "q8" | "fp32") => {
		// Always run on multi-threaded SIMD WASM — onnxruntime-web WebGPU ConvTranspose/ISTFT
		// triggers metallic/robotic phase distortion on Apple Silicon and desktop GPUs.
		activeBackend = "wasm";
		self.postMessage({
			type: "status",
			state: "loading",
			backend: "wasm",
			pct: 0,
			label: `Starting Kokoro-82M (WASM ${dtype})...`,
		});
		return await KokoroTTS.from_pretrained(MODEL_ID, {
			dtype,
			device: "wasm",
			progress_callback: onProgress as never,
		});
	};

	try {
		try {
			tts = await tryLoad("q8");
		} catch {
			tts = await tryLoad("fp32");
		}
		self.postMessage({
			type: "status",
			state: "ready",
			backend: activeBackend,
			pct: 100,
			label: "Kokoro-82M ready (WASM)",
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
			const raw = out.audio;
			const sr = out.sampling_rate;
			const padSamples = Math.floor(sr * 0.015);
			let start = 0;
			let end = raw.length - 1;
			while (start < raw.length && Math.abs(raw[start] ?? 0) < 0.004) start++;
			while (end > start && Math.abs(raw[end] ?? 0) < 0.004) end--;
			start = Math.max(0, start - padSamples);
			end = Math.min(raw.length - 1, end + padSamples);
			const outLen = Math.max(1, end - start + 1);
			const pcm = new Float32Array(outLen);
			const fade = Math.min(Math.floor(sr * 0.006), Math.floor(outLen * 0.5));
			for (let i = 0; i < outLen; i++) {
				const s = raw[start + i]!;
				let v = Number.isFinite(s) ? Math.max(-0.98, Math.min(0.98, s)) : 0;
				if (fade > 0) {
					if (i < fade) v *= 0.5 * (1 - Math.cos((Math.PI * i) / fade));
					else if (i >= outLen - fade) v *= 0.5 * (1 - Math.cos((Math.PI * (outLen - 1 - i)) / fade));
				}
				pcm[i] = v;
			}
			(self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(
				{
					type: "audio",
					id: msg.id,
					pcm,
					sampleRate: sr,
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
