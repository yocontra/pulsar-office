import { KOKORO_VOICES, pickUniqueKokoroVoice } from "../../../src/shared/voices.ts";
import type {
	BossFolderItem,
	ConferenceScreenContent,
	HandoffLink,
	MeetingState,
	OfficeAgent,
	OfficeMessageEvent,
	OfficeStateSnapshot,
	SpawnDeskRequest,
} from "../../../src/shared/types.ts";

const now = Date.now();

const INITIAL_AGENTS: OfficeAgent[] = [
	{
		id: "demo-mark",
		name: "Arthur-V",
		harness: "claude",
		status: "busy",
		cwd: "/Users/operator/Projects/ops-core",
		project: "OPS-CORE",
		branch: "feat/plugin-sdk",
		tags: ["backend", "kernel"],
		activity: "Refining EventBus plugin dispatch loop",
		lastSeen: now,
		needsYou: null,
		subagentsRunning: 2,
		subagents: [
			{ id: "sub-1", role: "Researcher", label: "Auditing plugin kernel hooks", status: "running" },
			{ id: "sub-2", role: "Benchmarker", label: "Running dispatch throughput tests", status: "running" },
		],
		avatarIndex: 0,
		voiceId: "am_michael",
		voiceRate: 1.01,
		voicePitch: 0.96,
		appearanceSeed: 101,
		workBoard: {
			agentId: "demo-mark",
			updatedAt: now,
			category: "perf",
			summary: "EventBus dispatch throughput +38% after zero-alloc refactor",
			metrics: [
				{ label: "throughput", value: "48k/s", delta: "+38%", status: "good" },
				{ label: "p99", value: "0.84ms", delta: "-42%", status: "good" },
				{ label: "tests", value: "14/14", status: "good" },
			],
			charts: [
				{
					id: "ev-tp",
					title: "EventBus Throughput",
					unit: "k/s",
					kind: "bar",
					target: 40,
					series: [
						{
							label: "events/s",
							color: "#5ef2c2",
							points: [
								{ x: "run1", y: 28 },
								{ x: "run2", y: 31 },
								{ x: "run3", y: 36 },
								{ x: "run4", y: 42 },
								{ x: "run5", y: 45 },
								{ x: "now", y: 48 },
							],
						},
					],
				},
			],
			media: [],
		},
	},
	{
		id: "demo-helly",
		name: "Clara-M",
		harness: "codex",
		status: "needs-you",
		cwd: "/Users/operator/Projects/ops-core",
		project: "OPS-CORE",
		branch: "fix/csp-headers",
		tags: ["security"],
		activity: "Waiting for approval on CSP diff",
		lastSeen: now,
		needsYou: {
			reason: "approval",
			since: now - 48_000,
			detail: "Approve relaxed worker-src blob: in plugin HTTP header?",
		},
		subagentsRunning: 0,
		avatarIndex: 1,
		voiceId: "af_heart",
		voiceRate: 1.05,
		voicePitch: 1.03,
		appearanceSeed: 202,
		workBoard: {
			agentId: "demo-helly",
			updatedAt: now,
			category: "assets",
			summary: "CSP audit passed — Draco WASM requires worker-src blob:",
			metrics: [
				{ label: "findings", value: "0", status: "good" },
				{ label: "status", value: "HOLD", status: "bad" },
			],
			charts: [],
			media: [
				{
					id: "csp-shot",
					title: "Security Audit View",
					kind: "image",
					url: "./textures/paintings/painting-coastal.jpg",
					caption: "Awaiting operator sign-off for blob: worker policy",
				},
			],
		},
	},
	{
		id: "demo-irving",
		name: "Devon-K",
		harness: "opencode",
		status: "busy",
		cwd: "/Users/operator/Projects/ops-core",
		project: "OPS-CORE",
		branch: "refactor/static-cache",
		tags: ["perf"],
		activity: "Profiling brotli static asset cache",
		lastSeen: now,
		needsYou: null,
		subagentsRunning: 1,
		avatarIndex: 2,
		voiceId: "bm_george",
		voiceRate: 0.95,
		voicePitch: 0.94,
		appearanceSeed: 303,
		workBoard: {
			agentId: "demo-irving",
			updatedAt: now,
			category: "perf",
			summary: "Static cache p99 latency dropped 1.92ms → 0.84ms",
			metrics: [
				{ label: "p99", value: "0.84ms", delta: "-56%", status: "good" },
				{ label: "hit rate", value: "99.4%", status: "good" },
				{ label: "ram", value: "18MB", status: "good" },
			],
			charts: [
				{
					id: "lat-p99",
					title: "Static Asset p99 Latency",
					unit: "ms",
					kind: "line",
					target: 1.2,
					series: [
						{
							label: "p99 ms",
							color: "#5ef2c2",
							points: [
								{ x: "t0", y: 1.92 },
								{ x: "t1", y: 1.68 },
								{ x: "t2", y: 1.34 },
								{ x: "t3", y: 1.12 },
								{ x: "t4", y: 0.96 },
								{ x: "t5", y: 0.84 },
							],
						},
						{
							label: "p50 ms",
							color: "#ffbe5c",
							points: [
								{ x: "t0", y: 0.62 },
								{ x: "t1", y: 0.54 },
								{ x: "t2", y: 0.41 },
								{ x: "t3", y: 0.30 },
								{ x: "t4", y: 0.22 },
								{ x: "t5", y: 0.19 },
							],
						},
					],
				},
			],
			media: [],
		},
	},
	{
		id: "demo-dylan",
		name: "Owen-T",
		harness: "claude",
		status: "busy",
		cwd: "/Users/operator/Projects/core-engine",
		project: "CORE-ENGINE",
		branch: "main",
		tags: ["gameplay"],
		activity: "Capturing 60 FPS corridor camera & lighting pass",
		lastSeen: now,
		needsYou: null,
		subagentsRunning: 0,
		avatarIndex: 4,
		voiceId: "am_fenrir",
		workBoard: {
			agentId: "demo-dylan",
			updatedAt: now,
			category: "gameplay",
			summary: "Live 2560×1440 walkthrough capture — 56 FPS Metal GPU",
			metrics: [
				{ label: "fps", value: "56", status: "good" },
				{ label: "dpr", value: "2.0x", status: "good" },
				{ label: "quota", value: "84%", status: "warn" },
			],
			charts: [],
			media: [
				{
					id: "vid-walk",
					title: "gameplay-preview.mp4",
					kind: "video",
					url: "./demo/gameplay-preview.mp4",
					caption: "Operations floor camera sweep — H.264 looping preview",
				},
			],
		},
	},
	{
		id: "demo-casey",
		name: "Nadia-R",
		harness: "pi",
		status: "idle",
		cwd: "/Users/operator/Projects/core-engine",
		project: "CORE-ENGINE",
		branch: "eval/quality",
		tags: ["qa"],
		activity: "Delivered QA folder to Boss's Office",
		lastSeen: now - 30_000,
		needsYou: null,
		subagentsRunning: 0,
		avatarIndex: 3,
		voiceId: "bf_emma",
		taskDoneAt: now - 25_000,
		workBoard: {
			agentId: "demo-casey",
			updatedAt: now - 25_000,
			category: "code",
			summary: "All 33 layout & plugin assertions green — folder delivered",
			metrics: [
				{ label: "passed", value: "10/10", status: "good" },
				{ label: "errors", value: "0", status: "good" },
			],
			charts: [],
			media: [
				{
					id: "qa-shot",
					title: "Gallery Wing Check",
					kind: "image",
					url: "./textures/paintings/painting-courtyard.jpg",
					caption: "Final sign-off dossier resting on Boss's walnut desk",
				},
			],
		},
	},
	{
		id: "demo-burt",
		name: "Elena-P",
		harness: "kiro",
		status: "busy",
		cwd: "/Users/operator/Projects/design-lab",
		project: "DESIGN-LAB",
		branch: "feat/gallery-lighting",
		tags: ["assets", "shaders"],
		activity: "Tuning HDRI exposure & mural PBR maps",
		lastSeen: now,
		needsYou: null,
		subagentsRunning: 1,
		avatarIndex: 5,
		voiceId: "af_bella",
		voiceRate: 0.98,
		workBoard: {
			agentId: "demo-burt",
			updatedAt: now,
			category: "assets",
			summary: "Gallery oil paintings + Dasher D2 Draco GLB ready for review",
			metrics: [
				{ label: "mesh", value: "88 KB", status: "good" },
				{ label: "ao", value: "N8AO", status: "good" },
			],
			charts: [],
			media: [
				{
					id: "art-ref",
					title: "painting-horizon.jpg",
					kind: "image",
					url: "./textures/paintings/painting-horizon.jpg",
					caption: "Mid-century abstract oil asset (16:9 gallery texture)",
				},
				{
					id: "glb-term",
					title: "dasher-terminal.glb",
					kind: "model",
					url: "./models/dasher-terminal.glb",
					caption: "Draco-compressed CRT workstation prop (88 KB)",
				},
			],
		},
	},
	{
		id: "demo-cobel",
		name: "Victor-H",
		harness: "claude",
		status: "needs-you",
		cwd: "/Users/operator/Projects/design-lab",
		project: "DESIGN-LAB",
		branch: "release/v4",
		tags: ["ops"],
		activity: "Question on deployment window",
		lastSeen: now,
		needsYou: {
			reason: "asked",
			since: now - 12_000,
			detail: "Should we push the hallway texture pack before the evening audit?",
		},
		subagentsRunning: 0,
		avatarIndex: 6,
		voiceId: "bm_lewis",
		voiceRate: 0.94,
		workBoard: {
			agentId: "demo-cobel",
			updatedAt: now,
			category: "perf",
			summary: "Release v4 asset bundle 13.5 MB compressed — awaiting green light",
			metrics: [
				{ label: "tarball", value: "13.5MB", status: "good" },
				{ label: "files", value: "45", status: "good" },
			],
			charts: [
				{
					id: "bundle-sz",
					title: "Package Size Trend",
					unit: "MB",
					kind: "line",
					target: 20,
					series: [
						{
							label: "tarball MB",
							color: "#ffbe5c",
							points: [
								{ x: "v0.1a", y: 68.4 },
								{ x: "v0.1b", y: 31.2 },
								{ x: "v0.1c", y: 18.0 },
								{ x: "now", y: 13.5 },
							],
						},
					],
				},
			],
			media: [],
		},
	},
];

const INITIAL_FOLDERS: BossFolderItem[] = [
	{
		agentId: "demo-casey",
		agentName: "Nadia-R",
		project: "CORE-ENGINE",
		summary: "All 33 layout & plugin assertions green — ready for sign-off",
		category: "code",
		deliveredAt: now - 25_000,
		slotIndex: 0,
		pickedUp: false,
	},
];

const TRANSCRIPT_SNIPPETS: Record<string, string[]> = {
	"demo-mark": [
		"> bun test src/plugins/kernel.test.ts",
		"✓ extension point registration (1.2ms)",
		"✓ reactive observe cleanup on disable (0.8ms)",
		"[tool] edit_file src/plugins/http-registry.ts",
		"+ if (policy?.workerSrc?.length) dirs.push(...)",
		"✓ 14/14 unit assertions green",
	],
	"demo-helly": [
		"> git diff src/plugins/http-registry.ts",
		"- worker-src 'self'",
		"+ worker-src 'self' blob:",
		"! Waiting for operator approval:",
		"! Allow worker-src blob: for plugin UI CSP?",
	],
	"demo-irving": [
		"$ bun scripts/bench-static.ts",
		"cache hit ratio: 99.4% (512 entries / 18.2 MB)",
		"p50 serveStatic: 0.19ms  p99: 0.84ms",
		"✓ zero regression across 10k concurrent fetches",
	],
	"demo-dylan": [
		"> record --fps=24 --res=2560x1440",
		"✓ encoded gameplay-preview.mp4 (147 KB H.264)",
		"Target quota 84% complete — ready for final capture",
	],
	"demo-casey": [
		"> QA check completed.",
		"✓ delivered completed report folder to Boss's Office.",
		"Standing by at Boss's walnut desk for next task.",
	],
	"demo-burt": [
		"[tool] build_props.py -> dasher-terminal.glb (88 KB)",
		"Calibrating ACESFilmic exposure at 0.80",
		"Checking corridor baseboard contact shadows...",
	],
	"demo-cobel": [
		"[tool] npm pack --dry-run",
		"DESIGN-LAB v4.0.0 staged (13.5 MB)",
		"! Question for operator: push before evening audit?",
	],
};

const DEMO_CHAT: Array<[string, string, string, "urgent" | "normal" | "fyi"]> = [
	["demo-mark", "demo-helly", "Your security patch looks good to me. Can you check the worker rule once more?", "normal"],
	["demo-irving", "demo-mark", "The cache is a lot faster since your change. Under a millisecond now.", "fyi"],
	["demo-dylan", "demo-casey", "I recorded that preview. It's playing on my screen if you want to see it.", "normal"],
	["demo-burt", "demo-cobel", "I fixed the red light by the door. It looks right on the white walls now.", "fyi"],
	["demo-helly", "demo-mark", "Mine is ready to merge. We're only waiting for the sign-off.", "urgent"],
];

export class DemoSimulator {
	private agents: OfficeAgent[] = structuredClone(INITIAL_AGENTS);
	private bossFolders: BossFolderItem[] = structuredClone(INITIAL_FOLDERS);
	private handoffs: HandoffLink[] = [
		{ fromId: "demo-mark", toId: "demo-helly", at: now - 15_000, reason: "Waiting on CSP approval" },
	];
	private meeting: MeetingState | null = null;
	private conferenceScreens: Record<string, ConferenceScreenContent> = {
		"demo-mark": {
			roomKey: "demo-mark",
			title: "PLUGIN SDK · DISPATCH REFACTOR",
			subtitle: "Zero-alloc EventBus hot path & extension hooks",
			progressPct: 72,
			statusText: "IN PROGRESS",
			tasks: [
				{ id: "t1", title: "Audit extension hook registry", status: "done", owner: "Researcher" },
				{ id: "t2", title: "Eliminate per-emit closure allocs", status: "done", owner: "Arthur-V" },
				{ id: "t3", title: "Run 100k msg/s throughput soak", status: "active", owner: "Benchmarker" },
				{ id: "t4", title: "Verify CSP worker-src policy", status: "blocked", owner: "Clara-M" },
			],
			metrics: [
				{ label: "THROUGHPUT", value: "48k/s", delta: "+38%", status: "good", trend: [35, 34, 36, 39, 38, 43, 45, 48] },
				{ label: "P99 LAT", value: "0.84ms", delta: "-42%", status: "good", trend: [1.45, 1.42, 1.3, 1.31, 1.1, 0.96, 0.9, 0.84] },
			],
			decision: "Merge feat/plugin-sdk now, or hold it for the CSP sign-off",
			notes: "Waiting on Clara-M CSP sign-off before merging feat/plugin-sdk.",
			updatedBy: "Arthur-V",
			updatedAt: now,
		},
		"demo-irving": {
			roomKey: "demo-irving",
			title: "STATIC CACHE · BROTLI PIPELINE",
			subtitle: "Zero-copy asset serving & ETag tuning",
			progressPct: 86,
			statusText: "VERIFYING",
			tasks: [
				{ id: "c1", title: "Precompress GLB & WASM assets", status: "done", owner: "Devon-K" },
				{ id: "c2", title: "Profile p99 cache miss path", status: "done", owner: "Subagent 1" },
				{ id: "c3", title: "Run 10k concurrent fetch check", status: "active", owner: "Devon-K" },
			],
			metrics: [
				{ label: "HIT RATE", value: "99.4%", status: "good", trend: [96.1, 97.0, 96.8, 98.2, 98.9, 99.1, 99.4] },
				{ label: "RAM", value: "18MB", status: "good" },
			],
			notes: "p99 latency dropped from 1.92ms to 0.84ms across 512 entries.",
			updatedBy: "Devon-K",
			updatedAt: now,
		},
		"demo-burt": {
			roomKey: "demo-burt",
			title: "GALLERY LIGHTING & PBR PASS",
			subtitle: "HDRI exposure calibration & asset QA",
			progressPct: 58,
			statusText: "ACTIVE",
			tasks: [
				{ id: "g1", title: "Bake 4 original oil paintings", status: "done", owner: "Elena-P" },
				{ id: "g2", title: "Tune Dasher D2 CRT roughness", status: "active", owner: "Subagent 1" },
				{ id: "g3", title: "Audit hallway blade sign contrast", status: "todo", owner: "Victor-H" },
			],
			metrics: [
				{ label: "MESH", value: "88 KB", status: "good" },
				{ label: "AO", value: "N8AO", status: "good" },
			],
			updatedBy: "Elena-P",
			updatedAt: now,
		},
	};
	private meetingTimer: ReturnType<typeof setTimeout> | null = null;
	private meetingListeners = new Set<(m: MeetingState | null) => void>();
	private messages: OfficeMessageEvent[] = [];
	private transcripts = new Map<string, string[]>(
		Object.entries(TRANSCRIPT_SNIPPETS).map(([k, v]) => [k, [...v]]),
	);
	private listeners = new Set<(snap: OfficeStateSnapshot) => void>();
	private msgListeners = new Set<(msg: OfficeMessageEvent) => void>();
	private timer: ReturnType<typeof setInterval> | null = null;
	private tick = 0;

	start(): void {
		if (this.timer) return;
		this.timer = setInterval(() => {
			this.tick++;
			// Dynamically update Irving-B's live perf chart with realistic jitter!
			const irving = this.agents.find((a) => a.id === "demo-irving");
			if (irving?.workBoard?.charts[0]) {
				const s0 = irving.workBoard.charts[0].series[0]!;
				const s1 = irving.workBoard.charts[0].series[1]!;
				const nextP99 = Number((0.76 + Math.random() * 0.22).toFixed(2));
				const nextP50 = Number((0.16 + Math.random() * 0.08).toFixed(2));
				s0.points.push({ x: `t${5 + this.tick}`, y: nextP99 });
				s1.points.push({ x: `t${5 + this.tick}`, y: nextP50 });
				if (s0.points.length > 8) s0.points.shift();
				if (s1.points.length > 8) s1.points.shift();
				irving.workBoard.metrics[0] = { label: "p99", value: `${nextP99}ms`, delta: "-56%", status: nextP99 < 1.0 ? "good" : "warn" };
				irving.workBoard.updatedAt = Date.now();
			}

			const busyAgents = this.agents.filter((a) => a.status === "busy");
			if (busyAgents.length > 0) {
				const a = busyAgents[this.tick % busyAgents.length]!;
				const lines = this.transcripts.get(a.id) ?? [];
				const extra = [
					`[${new Date().toLocaleTimeString()}] processing chunk #${this.tick}...`,
					`✓ assertion pass (${(Math.random() * 4 + 0.4).toFixed(1)}ms)`,
					`→ writing artifact telemetry`,
				];
				lines.push(extra[this.tick % extra.length]!);
				if (lines.length > 24) lines.shift();
				this.transcripts.set(a.id, lines);
			}
			if (this.tick % 7 === 1) {
				const sample = DEMO_CHAT[Math.floor(this.tick / 7) % DEMO_CHAT.length]!;
				const from = this.agents.find((a) => a.id === sample[0]);
				const to = this.agents.find((a) => a.id === sample[1]);
				if (from && to) {
					const ev: OfficeMessageEvent = {
						id: `demo-m-${Date.now()}`,
						fromId: from.id,
						fromName: from.name,
						toIds: [to.id],
						toLabel: to.name,
						body: sample[2],
						priority: sample[3],
						at: Date.now(),
						kind: "agent",
					};
					this.messages.push(ev);
					if (this.messages.length > 40) this.messages.shift();
					for (const fn of this.msgListeners) fn(ev);
				}
			}
			this.emitSnapshot();
		}, 2200);
	}

	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
		if (this.meetingTimer) {
			clearTimeout(this.meetingTimer);
			this.meetingTimer = null;
		}
	}

	snapshot(): OfficeStateSnapshot {
		const projectMedia: Record<string, NonNullable<OfficeStateSnapshot["projectMedia"]>[string]> = {};
		for (const a of this.agents) {
			const pid = a.project.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") || "general";
			const imgs = (a.workBoard?.media ?? []).filter((m) => m.kind === "image");
			if (imgs.length > 0) {
				projectMedia[pid] = [...(projectMedia[pid] ?? []), ...imgs].slice(0, 6);
			}
		}
		return {
			machine: "OPS-FLOOR-04",
			machineId: "demo-local",
			version: "demo",
			agents: structuredClone(this.agents),
			messages: [...this.messages],
			bossFolders: structuredClone(this.bossFolders),
			handoffs: [...this.handoffs],
			projectMedia,
			conferenceScreens: structuredClone(this.conferenceScreens),
			meeting: this.meeting,
			layout: { desks: {} },
			voice: {
				ttsProvider: "kokoro",
				sttProvider: "browser",
				voices: KOKORO_VOICES,
			},
			updatedAt: Date.now(),
		};
	}

	getTranscript(agentId: string): string[] {
		return [...(this.transcripts.get(agentId) ?? [])];
	}

	onUpdate(fn: (snap: OfficeStateSnapshot) => void): () => void {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	onMessage(fn: (msg: OfficeMessageEvent) => void): () => void {
		this.msgListeners.add(fn);
		return () => this.msgListeners.delete(fn);
	}

	onMeeting(fn: (m: MeetingState | null) => void): () => void {
		this.meetingListeners.add(fn);
		return () => this.meetingListeners.delete(fn);
	}

	private emitMeeting(): void {
		const copy = this.meeting ? { ...this.meeting, messages: [...this.meeting.messages] } : null;
		for (const fn of this.meetingListeners) fn(copy);
	}

	dismissFolder(agentId: string): void {
		this.bossFolders = this.bossFolders.filter((f) => f.agentId !== agentId);
		this.emitSnapshot();
	}

	startMeeting(projectId: string, projectName: string, agenda: string, participantIds: string[]): MeetingState {
		if (this.meetingTimer) clearTimeout(this.meetingTimer);
		this.meeting = {
			active: true,
			projectId,
			projectName,
			agenda: agenda.trim() || `Sync on ${projectName}`,
			participantIds,
			speakingAgentId: null,
			interruptedByOperator: false,
			messages: [],
			round: 0,
			maxAutoRounds: 6,
		};
		this.emitMeeting();
		this.meetingTimer = setTimeout(() => this.advanceMeetingTurn(), 600);
		return this.meeting;
	}

	advanceMeetingTurn(): void {
		if (!this.meeting || !this.meeting.active) return;
		if (this.meeting.round >= this.meeting.maxAutoRounds) return;
		const ids = this.meeting.participantIds;
		if (ids.length === 0) return;
		const speakerId = ids[this.meeting.round % ids.length]!;
		const speaker = this.agents.find((a) => a.id === speakerId);
		if (!speaker) return;
		const prev = this.meeting.messages[this.meeting.messages.length - 1];
		const line = prev
			? prev.speakerId === "operator"
				? this.vary(["Okay, that makes sense. I'll change it on my side.", "Sure. I can have that done today.", "Good point. I'll look at it right after this."])
				: this.vary(["Right. Mine is close, too. I'm just checking the last few things.", `I agree with ${prev.speakerName}. And I don't think it needs much more.`, "Nothing is blocking me. I should be done this afternoon.", "I'd like one more pair of eyes on mine before it goes out."])
			: this.vary(["Okay, let's keep this short. Who wants to go first?", "Thanks for coming, everyone. Where are we?"]);
		this.meeting.messages.push({
			id: `dmtg-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
			speakerId: speaker.id,
			speakerName: speaker.name,
			body: line,
			at: Date.now(),
		});
		this.meeting.speakingAgentId = speaker.id;
		this.meeting.interruptedByOperator = false;
		this.meeting.round += 1;
		this.emitMeeting();
	}

	interruptMeeting(text: string, interrupted: boolean): MeetingState | null {
		if (!this.meeting || !this.meeting.active) return null;
		if (this.meetingTimer) clearTimeout(this.meetingTimer);
		this.meeting.messages.push({
			id: `dmtg-op-${Date.now()}`,
			speakerId: "operator",
			speakerName: "Manager",
			body: text,
			at: Date.now(),
			...(interrupted ? { interrupted: true } : {}),
		});
		this.meeting.speakingAgentId = null;
		this.meeting.interruptedByOperator = interrupted;
		this.meeting.round = 0;
		this.emitMeeting();
		this.meetingTimer = setTimeout(() => this.advanceMeetingTurn(), 650);
		return this.meeting;
	}

	endMeeting(): void {
		if (this.meetingTimer) clearTimeout(this.meetingTimer);
		if (!this.meeting) return;
		const ended = { ...this.meeting, active: false, speakingAgentId: null };
		this.meeting = null;
		for (const fn of this.meetingListeners) fn(ended);
	}

	private emitSnapshot(): void {
		const s = this.snapshot();
		for (const fn of this.listeners) fn(s);
	}

	private said = 0;
	private vary(lines: readonly string[]): string {
		return lines[this.said++ % lines.length]!;
	}

	sendMessage(agentId: string, body: string): string {
		const agent = this.agents.find((a) => a.id === agentId);
		if (!agent) return "Agent not found.";
		const lines = this.transcripts.get(agentId) ?? [];
		lines.push(`> [Operator] ${body}`);
		const wasIdle = agent.status === "idle";
		if (wasIdle) {
			this.bossFolders = this.bossFolders.filter((f) => f.agentId !== agentId);
		}
		let reply = "";
		if (agent.needsYou) {
			agent.needsYou = null;
			agent.status = "busy";
			agent.activity = `Proceeding on operator reply: ${body.slice(0, 40)}`;
			reply = this.vary(["Okay, thanks. That's all I needed. I'll carry on.", "Great, that helps. Back to it, then.", "Got it. I'll finish this now and let you know."]);
		} else {
			agent.status = "busy";
			reply = wasIdle
				? this.vary(["Sure, I can do that. Let me get back to my desk.", "Oh, good, something to do. I'll start right away.", "Okay. Give me a minute to sit down, and I'll get going."])
				: this.vary(["Sure. I'll do that next.", "Okay, I'm on it.", "Yeah, no problem. I'll come find you when it's done."]);
		}
		lines.push(`← ${agent.name}: ${reply}`);
		this.transcripts.set(agentId, lines);

		const opEv: OfficeMessageEvent = {
			id: `op-${Date.now()}`,
			fromId: "operator",
			fromName: "Operator",
			toIds: [agent.id],
			toLabel: agent.name,
			body,
			priority: "normal",
			at: Date.now(),
			kind: "operator",
		};
		this.messages.push(opEv);
		for (const fn of this.msgListeners) fn(opEv);
		this.emitSnapshot();
		return reply;
	}

	approveAgent(agentId: string, approved: boolean): string {
		const agent = this.agents.find((a) => a.id === agentId);
		if (!agent) return "Agent not found.";
		const lines = this.transcripts.get(agentId) ?? [];
		const reply = approved
			? this.vary(["Thank you. I'll put it in now.", "Great, thanks. It won't take long.", "Okay, good. Going ahead with it."])
			: this.vary(["Okay, fair enough. I'll take it back out.", "All right. I'll undo it. What would you like instead?", "No problem. I'll leave it the way it was."]);
		lines.push(approved ? "✓ [Operator] APPROVED" : "✕ [Operator] DENIED");
		lines.push(`← ${agent.name}: ${reply}`);
		agent.needsYou = null;
		agent.status = approved ? "busy" : "idle";
		agent.activity = approved ? "Applying approved patch" : "Reverted pending change";
		this.transcripts.set(agentId, lines);
		this.emitSnapshot();
		return reply;
	}

	setConferenceScreen(content: ConferenceScreenContent): void {
		this.conferenceScreens[content.roomKey] = { ...content, updatedAt: Date.now() };
		this.emitSnapshot();
	}

	spawnAgent(req: SpawnDeskRequest): OfficeAgent {
		const proj = req.cwd.split("/").filter(Boolean).pop()?.toUpperCase() || "GENERAL";
		const id = `demo-${Date.now().toString(36)}`;
		const name = req.name?.trim() || `Agent-${String(this.agents.length + 1).padStart(2, "0")}`;
		const avatarIndex = this.agents.length % 8;
		const usedVoices = new Set(this.agents.map((a) => a.voiceId));
		const gender = avatarIndex % 2 === 1 ? "female" : "male";
		const picked = pickUniqueKokoroVoice(this.agents.length * 13 + id.length, gender, usedVoices);
		const agent: OfficeAgent = {
			id,
			name,
			harness: req.harness || "claude",
			status: "busy",
			cwd: req.cwd,
			project: proj,
			branch: req.branch || "main",
			tags: ["hired"],
			activity: req.prompt?.slice(0, 60) || "Onboarding at terminal",
			lastSeen: Date.now(),
			needsYou: null,
			subagentsRunning: 0,
			avatarIndex,
			voiceId: picked.voiceId,
			voiceRate: picked.voiceRate,
			deskKey: req.deskKey,
		};
		this.agents.push(agent);
		this.transcripts.set(id, [
			`> Operations onboarding initialized for ${name}`,
			`> harness: ${agent.harness} · project: ${proj}`,
			req.prompt ? `> task: ${req.prompt}` : "> awaiting first assignment...",
		]);
		this.emitSnapshot();
		return agent;
	}

	killAgent(agentId: string): void {
		this.agents = this.agents.filter((a) => a.id !== agentId);
		this.bossFolders = this.bossFolders.filter((f) => f.agentId !== agentId);
		this.transcripts.delete(agentId);
		this.emitSnapshot();
	}

	triggerAlert(agentId?: string): OfficeAgent | null {
		const target = agentId
			? this.agents.find((a) => a.id === agentId)
			: this.agents.find((a) => !a.needsYou) ?? this.agents[0];
		if (!target) return null;
		target.status = "needs-you";
		target.needsYou = {
			reason: "approval",
			since: Date.now(),
			detail: "Confirm merge to main branch?",
		};
		this.emitSnapshot();
		return target;
	}

	triggerRandomMessage(): OfficeMessageEvent | null {
		if (this.agents.length < 2) return null;
		const from = this.agents[Math.floor(Math.random() * this.agents.length)]!;
		const others = this.agents.filter((a) => a.id !== from.id);
		const to = others[Math.floor(Math.random() * others.length)]!;
		const ev: OfficeMessageEvent = {
			id: `demo-m-${Date.now()}`,
			fromId: from.id,
			fromName: from.name,
			toIds: [to.id],
			toLabel: to.name,
			body: "Verified test shard — sending updated metrics via tube.",
			priority: "urgent",
			at: Date.now(),
			kind: "agent",
		};
		this.messages.push(ev);
		for (const fn of this.msgListeners) fn(ev);
		return ev;
	}
}
