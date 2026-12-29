export type OfficeAgentStatus =
	| "needs-you"
	| "busy"
	| "idle"
	| "offline"
	| "unknown";

export interface OfficeAttention {
	reason: "approval" | "asked" | "terminal";
	since: number;
	detail: string | null;
}

export interface OfficeAgent {
	id: string;
	name: string;
	harness: string;
	status: OfficeAgentStatus;
	cwd: string | null;
	project: string;
	branch: string | null;
	tags: string[];
	activity: string | null;
	lastSeen: number;
	needsYou: OfficeAttention | null;
	subagentsRunning: number;
	avatarIndex: number;
	voiceId: string;
	/** Persisted desk override: "<roomId>:<deskIndex>" */
	deskKey?: string;
}

export interface OfficeMessageEvent {
	id: string;
	fromId: string;
	fromName: string;
	toIds: string[];
	toLabel: string;
	body: string;
	priority: "urgent" | "normal" | "fyi";
	at: number;
	kind: "agent" | "operator" | "room";
}

export interface OfficeLayoutData {
	desks: Record<string, string>; // agentId -> "<projectSlug>:<deskIndex>"
	roomOrder?: string[];
}

export interface VoiceOption {
	id: string;
	label: string;
	provider: "cartesia" | "elevenlabs" | "openai" | "macos" | "browser";
	gender?: "male" | "female";
}

export interface VoiceCapabilities {
	ttsProvider: "cartesia" | "elevenlabs" | "openai" | "macos" | "browser";
	sttProvider: "groq" | "openai" | "deepgram" | "browser";
	voices: VoiceOption[];
}

export interface OfficeStateSnapshot {
	machine: string;
	machineId: string;
	version: string;
	agents: OfficeAgent[];
	messages: OfficeMessageEvent[];
	layout: OfficeLayoutData;
	voice: VoiceCapabilities;
	updatedAt: number;
}

export interface SpawnDeskRequest {
	cwd: string;
	harness?: string;
	name?: string;
	branch?: string;
	worktree?: boolean;
	prompt?: string;
	model?: string;
	deskKey?: string;
}

export interface TalkRequest {
	agentId: string;
	body: string;
	priority?: "urgent" | "normal" | "fyi";
}

export interface TtsRequest {
	text: string;
	voiceId?: string;
	speed?: number;
}

export interface OfficePluginConfig {
	ttsProvider?: "auto" | "cartesia" | "elevenlabs" | "openai" | "macos" | "browser";
	cartesiaApiKey?: string;
	elevenLabsApiKey?: string;
	openaiApiKey?: string;
	groqApiKey?: string;
	deepgramApiKey?: string;
	maxVoiceLength?: number;
}
