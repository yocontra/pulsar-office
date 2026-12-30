import type { VoiceOption } from "./types.ts";

export const KOKORO_VOICES: VoiceOption[] = [
	// Interleaved US/UK voices so early agents sound maximally distinct in accent & timbre
	// Female (15)
	{ id: "af_heart", label: "Heart (US)", provider: "kokoro", gender: "female" },
	{ id: "bf_emma", label: "Emma (UK)", provider: "kokoro", gender: "female" },
	{ id: "af_bella", label: "Bella (US)", provider: "kokoro", gender: "female" },
	{ id: "bf_isabella", label: "Isabella (UK)", provider: "kokoro", gender: "female" },
	{ id: "af_nova", label: "Nova (US)", provider: "kokoro", gender: "female" },
	{ id: "bf_alice", label: "Alice (UK)", provider: "kokoro", gender: "female" },
	{ id: "af_sarah", label: "Sarah (US)", provider: "kokoro", gender: "female" },
	{ id: "bf_lily", label: "Lily (UK)", provider: "kokoro", gender: "female" },
	{ id: "af_nicole", label: "Nicole (US)", provider: "kokoro", gender: "female" },
	{ id: "af_sky", label: "Sky (US)", provider: "kokoro", gender: "female" },
	{ id: "af_alloy", label: "Alloy (US)", provider: "kokoro", gender: "female" },
	{ id: "af_aoede", label: "Aoede (US)", provider: "kokoro", gender: "female" },
	{ id: "af_jessica", label: "Jessica (US)", provider: "kokoro", gender: "female" },
	{ id: "af_kore", label: "Kore (US)", provider: "kokoro", gender: "female" },
	{ id: "af_river", label: "River (US)", provider: "kokoro", gender: "female" },
	// Male (13)
	{ id: "am_michael", label: "Michael (US)", provider: "kokoro", gender: "male" },
	{ id: "bm_george", label: "George (UK)", provider: "kokoro", gender: "male" },
	{ id: "am_fenrir", label: "Fenrir (US)", provider: "kokoro", gender: "male" },
	{ id: "bm_lewis", label: "Lewis (UK)", provider: "kokoro", gender: "male" },
	{ id: "am_onyx", label: "Onyx (US)", provider: "kokoro", gender: "male" },
	{ id: "bm_daniel", label: "Daniel (UK)", provider: "kokoro", gender: "male" },
	{ id: "am_puck", label: "Puck (US)", provider: "kokoro", gender: "male" },
	{ id: "bm_fable", label: "Fable (UK)", provider: "kokoro", gender: "male" },
	{ id: "am_adam", label: "Adam (US)", provider: "kokoro", gender: "male" },
	{ id: "am_echo", label: "Echo (US)", provider: "kokoro", gender: "male" },
	{ id: "am_eric", label: "Eric (US)", provider: "kokoro", gender: "male" },
	{ id: "am_liam", label: "Liam (US)", provider: "kokoro", gender: "male" },
	{ id: "am_santa", label: "Santa (US)", provider: "kokoro", gender: "male" },
];

export function pickUniqueKokoroVoice(
	seed: number,
	gender: "male" | "female",
	usedVoices: Set<string>,
): { voiceId: string; voiceRate: number } {
	const pool = KOKORO_VOICES.filter((v) => v.gender === gender);
	const available = pool.filter((v) => !usedVoices.has(v.id));
	const chosen = (available.length > 0 ? available[Math.abs(seed) % available.length] : pool[Math.abs(seed) % pool.length])!;
	usedVoices.add(chosen.id);
	const voiceRate = Number((0.93 + (Math.abs(seed >> 4) % 17) * 0.01).toFixed(2));
	return { voiceId: chosen.id, voiceRate };
}

export type KokoroVoiceId = (typeof KOKORO_VOICES)[number]["id"];

const KOKORO_SET = new Set(KOKORO_VOICES.map((v) => v.id));

const LEGACY_VOICE_MAP: Record<string, string> = {
	daniel: "bm_daniel",
	samantha: "af_heart",
	karen: "bf_isabella",
	moira: "bf_alice",
	rishi: "am_adam",
	tessa: "af_sarah",
	fred: "am_michael",
	arthur: "bm_george",
	ralph: "bm_lewis",
	flo: "af_bella",
	sandy: "af_sky",
	shelley: "af_nova",
	kathy: "bf_emma",
	reed: "am_liam",
	rocko: "am_fenrir",
	eddy: "am_echo",
	onyx: "am_onyx",
	nova: "af_nova",
	echo: "am_echo",
	fable: "bm_fable",
	alloy: "af_alloy",
	shimmer: "af_bella",
};

export function isKokoroVoice(id: string): boolean {
	return KOKORO_SET.has(id);
}

/** Resolve any voice id (Kokoro, legacy macOS `say`, OpenAI, or fallback) to a valid Kokoro voice id. */
export function mapVoiceToKokoro(
	voiceId: string | undefined,
	gender: "male" | "female" = "male",
	seed = 0,
): string {
	const raw = (voiceId ?? "").trim();
	if (isKokoroVoice(raw)) return raw;
	const base = raw.toLowerCase().split(/[\s(]/)[0] ?? "";
	if (base && LEGACY_VOICE_MAP[base]) return LEGACY_VOICE_MAP[base]!;
	const pool = KOKORO_VOICES.filter((v) => v.gender === gender);
	return pool[Math.abs(seed) % pool.length]?.id ?? "af_heart";
}
