import type {
	OfficeAgent,
	OfficeMessageEvent,
	OfficeStateSnapshot,
	SpawnDeskRequest,
} from "../../../src/shared/types.ts";

const INITIAL_AGENTS: OfficeAgent[] = [
	{
		id: "demo-mark",
		name: "Mark-S",
		harness: "claude",
		status: "busy",
		cwd: "/Users/operator/Projects/pulsar",
		project: "PULSAR",
		branch: "feat/plugin-sdk",
		tags: ["backend", "kernel"],
		activity: "Refining EventBus plugin dispatch loop",
		lastSeen: Date.now(),
		needsYou: null,
		subagentsRunning: 2,
		avatarIndex: 0,
		voiceId: "Daniel",
	},
	{
		id: "demo-helly",
		name: "Helly-R",
		harness: "codex",
		status: "needs-you",
		cwd: "/Users/operator/Projects/pulsar",
		project: "PULSAR",
		branch: "fix/csp-headers",
		tags: ["security"],
		activity: "Waiting for approval on CSP diff",
		lastSeen: Date.now(),
		needsYou: {
			reason: "approval",
			since: Date.now() - 48_000,
			detail: "Approve relaxed worker-src blob: in plugin HTTP header?",
		},
		subagentsRunning: 0,
		avatarIndex: 1,
		voiceId: "Samantha",
	},
	{
		id: "demo-irving",
		name: "Irving-B",
		harness: "opencode",
		status: "busy",
		cwd: "/Users/operator/Projects/pulsar",
		project: "PULSAR",
		branch: "refactor/static-cache",
		tags: ["perf"],
		activity: "Profiling brotli static asset cache",
		lastSeen: Date.now(),
		needsYou: null,
		subagentsRunning: 1,
		avatarIndex: 2,
		voiceId: "Rishi",
	},
	{
		id: "demo-dylan",
		name: "Dylan-G",
		harness: "claude",
		status: "busy",
		cwd: "/Users/operator/Projects/macrodata",
		project: "MACRODATA",
		branch: "main",
		tags: ["pipeline"],
		activity: "Sorting Cold Harbor telemetry clusters",
		lastSeen: Date.now(),
		needsYou: null,
		subagentsRunning: 0,
		avatarIndex: 0,
		voiceId: "Fred",
	},
	{
		id: "demo-casey",
		name: "Ms-Casey",
		harness: "pi",
		status: "idle",
		cwd: "/Users/operator/Projects/macrodata",
		project: "MACRODATA",
		branch: "eval/wellness",
		tags: ["qa"],
		activity: "Awaiting next refinement directive",
		lastSeen: Date.now() - 30_000,
		needsYou: null,
		subagentsRunning: 0,
		avatarIndex: 3,
		voiceId: "Moira",
	},
	{
		id: "demo-burt",
		name: "Burt-G",
		harness: "kiro",
		status: "busy",
		cwd: "/Users/operator/Projects/optics",
		project: "OPTICS-DESIGN",
		branch: "feat/gallery-lighting",
		tags: ["shaders"],
		activity: "Tuning HDRI exposure for hallway sconces",
		lastSeen: Date.now(),
		needsYou: null,
		subagentsRunning: 1,
		avatarIndex: 2,
		voiceId: "Daniel",
	},
	{
		id: "demo-cobel",
		name: "Cobel-H",
		harness: "claude",
		status: "needs-you",
		cwd: "/Users/operator/Projects/optics",
		project: "OPTICS-DESIGN",
		branch: "release/v4",
		tags: ["ops"],
		activity: "Question on deployment window",
		lastSeen: Date.now(),
		needsYou: {
			reason: "asked",
			since: Date.now() - 12_000,
			detail: "Should we push the hallway texture pack before the evening audit?",
		},
		subagentsRunning: 0,
		avatarIndex: 1,
		voiceId: "Karen",
	},
];

const TRANSCRIPT_SNIPPETS: Record<string, string[]> = {
	"demo-mark": [
		"> bun test src/plugins/kernel.test.ts",
		"✓ extension point registration (1.2ms)",
		"✓ reactive observe cleanup on disable (0.8ms)",
		"[tool] edit_file src/plugins/http-registry.ts",
		"+ if (policy?.workerSrc?.length) dirs.push(...)",
		"+ return directives.join('; ');",
		"→ dispatching message to agent:Helly-R",
		"Refining EventBus SSE keepalive interval...",
		"✓ 14/14 unit assertions green",
	],
	"demo-helly": [
		"> git diff src/plugins/http-registry.ts",
		"- worker-src 'self'",
		"+ worker-src 'self' blob:",
		"Reason: Draco WASM worker spawns via blob URL",
		"[tool] request_approval",
		"! Waiting for operator approval:",
		"! Allow worker-src blob: for plugin UI CSP?",
		"> Standing by at desk #1...",
	],
	"demo-irving": [
		"$ bun scripts/bench-static.ts",
		"cache hit ratio: 99.4% (512 entries / 18.2 MB)",
		"p50 serveStatic: 0.19ms  p99: 0.84ms",
		"[tool] read_file src/transport/static.ts",
		"Comparing brotli quality 1 vs 3 latency...",
		"✓ zero regression across 10k concurrent fetches",
	],
	"demo-dylan": [
		"> refine --file=ColdHarbor --bin=04",
		"Scanning sector 0x4F2A... cluster scary (0.88)",
		"WO: 42%  FC: 61%  DR: 19%  MA: 54%",
		"[tool] bash bin/sort-bins.sh --verify",
		"+ bin 04 updated (+128 records)",
		"Target quota 84% complete — waffle party eligible",
	],
	"demo-casey": [
		"> wellness check completed.",
		"All agents report equal appreciation for each task.",
		"Session idle · awaiting manager instruction.",
		"Type [V] to speak or [F] to assign a directive.",
	],
	"demo-burt": [
		"[tool] edit_file web/src/engine/Architecture.ts",
		"+ beaconLight.intensity = 4.2 + pulse * 5.8;",
		"Adjusting ceiling fluorescent emissive: 1.55",
		"Calibrating ACESFilmic exposure at 1.05",
		"Checking corridor baseboard contact shadows...",
	],
	"demo-cobel": [
		"[tool] inspect_release_queue",
		"OPTICS-DESIGN v4.0.0 assets staged (18.4 MB)",
		"All shader lint checks passed.",
		"! Question for operator:",
		"! Push hallway texture pack before evening audit?",
	],
};

const DEMO_CHAT: Array<[string, string, string, "urgent" | "normal" | "fyi"]> = [
	["demo-mark", "demo-helly", "CSP patch looks tight — check worker-src blob: for Draco.", "normal"],
	["demo-irving", "demo-mark", "Static cache p99 dropped to 0.84ms after refactor.", "fyi"],
	["demo-dylan", "demo-casey", "Cold Harbor bin 04 hit 84%. Logging telemetry.", "normal"],
	["demo-burt", "demo-cobel", "Crimson door beacon bounce calibrated for white plaster.", "fyi"],
	["demo-helly", "demo-mark", "Ready to merge as soon as operator signs off.", "urgent"],
	["demo-cobel", "demo-dylan", "Reminder: quotas are due before the 5 PM chime.", "normal"],
];

export class DemoSimulator {
	private agents: OfficeAgent[] = INITIAL_AGENTS.map((a) => ({ ...a }));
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
			const busyAgents = this.agents.filter((a) => a.status === "busy");
			if (busyAgents.length > 0) {
				const a = busyAgents[this.tick % busyAgents.length]!;
				const lines = this.transcripts.get(a.id) ?? [];
				const extra = [
					`[${new Date().toLocaleTimeString()}] processing chunk #${this.tick}...`,
					`✓ assertion pass (${(Math.random() * 4 + 0.4).toFixed(1)}ms)`,
					`→ writing delta to local workspace`,
					`+ updated module graph (${12 + (this.tick % 9)} nodes)`,
				];
				lines.push(extra[this.tick % extra.length]!);
				if (lines.length > 28) lines.shift();
				this.transcripts.set(a.id, lines);
			}
			// Dispatch periodic inter-agent pneumatic tube message
			if (this.tick % 5 === 1) {
				const sample = DEMO_CHAT[Math.floor(this.tick / 5) % DEMO_CHAT.length]!;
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
		}, 1800);
	}

	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}

	snapshot(): OfficeStateSnapshot {
		return {
			machine: "LUMON-SEVERED-04",
			machineId: "demo-local",
			version: "demo",
			agents: this.agents.map((a) => ({ ...a })),
			messages: [...this.messages],
			layout: { desks: {} },
			voice: {
				ttsProvider: "browser",
				sttProvider: "browser",
				voices: [
					{ id: "Daniel", label: "Daniel", provider: "browser", gender: "male" },
					{ id: "Samantha", label: "Samantha", provider: "browser", gender: "female" },
				],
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

	private emitSnapshot(): void {
		const s = this.snapshot();
		for (const fn of this.listeners) fn(s);
	}

	sendMessage(agentId: string, body: string): string {
		const agent = this.agents.find((a) => a.id === agentId);
		if (!agent) return "Agent not found.";
		const lines = this.transcripts.get(agentId) ?? [];
		lines.push(`> [Operator] ${body}`);
		let reply = "";
		if (agent.needsYou) {
			agent.needsYou = null;
			agent.status = "busy";
			agent.activity = `Proceeding on operator reply: ${body.slice(0, 40)}`;
			reply = `Understood, manager. I've logged your decision and resumed work on ${agent.branch ?? agent.project}.`;
		} else {
			agent.status = "busy";
			reply = `Copy that. Working on "${body.slice(0, 60)}" right now in ${agent.project}. I'll ping the wing door red if I need approval.`;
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
			? `Approval received. Applying change in ${agent.project} now.`
			: `Understood. Reverting the proposed change and awaiting new instructions.`;
		lines.push(approved ? "✓ [Operator] APPROVED" : "✕ [Operator] DENIED");
		lines.push(`← ${agent.name}: ${reply}`);
		agent.needsYou = null;
		agent.status = approved ? "busy" : "idle";
		agent.activity = approved ? "Applying approved patch" : "Reverted pending change";
		this.transcripts.set(agentId, lines);
		this.emitSnapshot();
		return reply;
	}

	spawnAgent(req: SpawnDeskRequest): OfficeAgent {
		const proj = req.cwd.split("/").filter(Boolean).pop()?.toUpperCase() || "PULSAR";
		const id = `demo-${Date.now().toString(36)}`;
		const name = req.name?.trim() || `Refiner-${String(this.agents.length + 1).padStart(2, "0")}`;
		const avatarIndex = this.agents.length % 4;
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
			voiceId: avatarIndex % 2 === 1 ? "Samantha" : "Daniel",
			deskKey: req.deskKey,
		};
		this.agents.push(agent);
		this.transcripts.set(id, [
			`> Lumon orientation initialized for ${name}`,
			`> harness: ${agent.harness} · project: ${proj}`,
			req.prompt ? `> task: ${req.prompt}` : "> awaiting first assignment...",
		]);
		this.emitSnapshot();
		return agent;
	}

	killAgent(agentId: string): void {
		this.agents = this.agents.filter((a) => a.id !== agentId);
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
