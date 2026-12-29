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

export type WorkCategory = "perf" | "gameplay" | "assets" | "code" | "general";

export interface WorkMetric {
	label: string;
	value: string;
	delta?: string;
	status?: "good" | "warn" | "bad";
}

export interface WorkChartPoint {
	x: string | number;
	y: number;
}

export interface WorkChartSeries {
	label: string;
	color?: string;
	points: WorkChartPoint[];
}

export interface WorkChart {
	id: string;
	title: string;
	unit: string;
	kind: "line" | "bar";
	target?: number;
	series: WorkChartSeries[];
}

export interface WorkMediaItem {
	id: string;
	title: string;
	kind: "image" | "video" | "model";
	url: string;
	caption?: string;
	updatedAt?: number;
}

export interface AgentWorkBoard {
	agentId: string;
	updatedAt: number;
	summary: string;
	category: WorkCategory;
	metrics: WorkMetric[];
	charts: WorkChart[];
	media: WorkMediaItem[];
}

export interface BossFolderItem {
	agentId: string;
	agentName: string;
	project: string;
	summary: string;
	category: WorkCategory;
	deliveredAt: number;
	slotIndex: number;
	pickedUp: boolean;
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
	deskKey?: string;
	workBoard?: AgentWorkBoard;
	taskDoneAt?: number;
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
	desks: Record<string, string>;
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
	bossFolders: BossFolderItem[];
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
