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
	approvalId?: string;
	tool?: string;
}

export interface HandoffLink {
	fromId: string;
	toId: string;
	at: number;
	reason: string;
}

export interface MeetingMessage {
	id: string;
	speakerId: string; // agentId or "operator"
	speakerName: string;
	body: string;
	at: number;
	interrupted?: boolean;
}

export interface MeetingState {
	active: boolean;
	projectId: string;
	projectName: string;
	agenda: string;
	participantIds: string[];
	speakingAgentId: string | null;
	interruptedByOperator: boolean;
	messages: MeetingMessage[];
	round: number;
	maxAutoRounds: number;
}

export type WorkCategory = "perf" | "gameplay" | "assets" | "code" | "general";

export interface WorkMetric {
	label: string;
	value: string;
	delta?: string;
	status?: "good" | "warn" | "bad";
	trend?: number[]; // recent values, oldest first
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

export interface OfficeSubagentItem {
	id: string;
	role: string;
	label: string;
	status: "running" | "idle" | "done";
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
	subagents?: OfficeSubagentItem[];
	avatarIndex: number;
	voiceId: string;
	voiceRate?: number;
	voicePitch?: number;
	appearanceSeed?: number;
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
	provider: "kokoro" | "cartesia" | "elevenlabs" | "openai" | "macos" | "browser";
	gender?: "male" | "female";
}

export interface VoiceCapabilities {
	ttsProvider: "kokoro" | "cartesia" | "elevenlabs" | "openai" | "macos" | "browser";
	sttProvider: "groq" | "openai" | "deepgram" | "browser";
	voices: VoiceOption[];
}

export interface ConferenceScreenTask {
	id: string;
	title: string;
	status: "done" | "active" | "blocked" | "todo";
	owner?: string;
}

export interface ConferenceScreenContent {
	roomKey: string; // e.g. "conference-room", project id, or lead agentId
	title: string;
	subtitle?: string;
	progressPct?: number; // 0..100
	statusText?: string;
	tasks?: ConferenceScreenTask[];
	metrics?: WorkMetric[];
	decision?: string; // what the room must decide; shown in place of the notes
	notes?: string;
	updatedBy?: string;
	updatedAt: number;
}

export interface OfficeHumanPeer {
	peerId: string;
	name: string;
	login?: string;
	machine?: string;
	avatarIndex: number;
	x: number;
	y: number;
	z: number;
	yaw: number;
	pitch: number;
	speed?: number;
	weapon?: "bat" | "saw" | "gun" | null;
	speaking?: boolean;
	updatedAt: number;
}

export interface OfficeStateSnapshot {
	machine: string;
	machineId: string;
	version: string;
	agents: OfficeAgent[];
	messages: OfficeMessageEvent[];
	bossFolders: BossFolderItem[];
	handoffs: HandoffLink[];
	projectMedia?: Record<string, WorkMediaItem[]>;
	conferenceScreens?: Record<string, ConferenceScreenContent>;
	peers?: OfficeHumanPeer[];
	meeting: MeetingState | null;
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
	agentId?: string;
	body: string;
	priority?: "urgent" | "normal" | "fyi";
	scope?: "agent" | "project" | "all";
	project?: string;
}

export interface TtsRequest {
	text: string;
	voiceId?: string;
	speed?: number;
}

export interface OfficePluginConfig {
	ttsProvider?: "auto" | "kokoro" | "cartesia" | "elevenlabs" | "openai" | "macos" | "browser";
	cartesiaApiKey?: string;
	elevenLabsApiKey?: string;
	openaiApiKey?: string;
	groqApiKey?: string;
	deepgramApiKey?: string;
	maxVoiceLength?: number;
}
