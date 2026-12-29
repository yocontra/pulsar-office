import { PulsarBrowserClient } from "pulsar/browser";
import type {
	AgentWorkBoard,
	OfficeAgent,
	OfficeMessageEvent,
	OfficeStateSnapshot,
	SpawnDeskRequest,
	WorkMetric,
} from "../../../src/shared/types.ts";
import { DemoSimulator } from "./demo-sim.ts";

/** Extract real observed KPI metrics from live agent transcripts when no artifacts.json exists yet. */
function extractMetricsFromTranscript(agent: OfficeAgent, lines: string[]): AgentWorkBoard | null {
	if (lines.length === 0) return null;
	const text = lines.join(" ");
	const metrics: WorkMetric[] = [];
	const fps = /\b(\d{2,3}(?:\.\d+)?)\s*fps\b/i.exec(text);
	if (fps) metrics.push({ label: "FPS", value: `${fps[1]} FPS`, status: Number(fps[1]) >= 50 ? "good" : "warn" });
	const ms = /\b(\d+(?:\.\d+)?)\s*ms\b/i.exec(text);
	if (ms) metrics.push({ label: "LATENCY", value: `${ms[1]}ms`, status: "good" });
	const mb = /\b(\d+(?:\.\d+)?)\s*MB\b/.exec(text);
	if (mb) metrics.push({ label: "SIZE", value: `${mb[1]}MB` });
	const tests = /\b(\d+)\s*(?:pass|passed)\b/i.exec(text);
	if (tests) metrics.push({ label: "TESTS", value: `${tests[1]} pass`, status: "good" });
	if (metrics.length === 0) return null;
	return {
		agentId: agent.id,
		updatedAt: Date.now(),
		summary: agent.activity ?? lines[lines.length - 1]!.slice(0, 120),
		category: fps || ms ? "perf" : "code",
		metrics: metrics.slice(0, 4),
		charts: [],
		media: [],
	};
}

export interface OfficeBridgeCallbacks {
	onSnapshot: (snap: OfficeStateSnapshot) => void;
	onMessage: (msg: OfficeMessageEvent) => void;
	onTranscript: (agentId: string, lines: string[]) => void;
	onAgentReply: (agentId: string, text: string) => void;
	onModeChange: (mode: "live" | "demo") => void;
}

export class OfficeBridge {
	readonly mode: "live" | "demo";
	private readonly client = new PulsarBrowserClient();
	private readonly demo = new DemoSimulator();
	private readonly callbacks: OfficeBridgeCallbacks;
	private unsubs: Array<() => void> = [];
	private pollTimer: ReturnType<typeof setInterval> | null = null;
	private disposed = false;
	private activeMode: "live" | "demo" = "live";
	private lastSnapshot: OfficeStateSnapshot | null = null;

	constructor(callbacks: OfficeBridgeCallbacks) {
		this.callbacks = callbacks;
		const params = new URLSearchParams(window.location.search);
		this.mode = params.get("demo") === "1" ? "demo" : "live";
		this.activeMode = this.mode;
	}

	get isDemo(): boolean {
		return this.activeMode === "demo";
	}

	async start(): Promise<void> {
		if (this.mode === "demo") {
			this.startDemo();
			return;
		}
		try {
			const snap = await this.client.pluginJson<OfficeStateSnapshot>("office", "/state");
			if (this.disposed) return;
			this.activeMode = "live";
			this.callbacks.onModeChange("live");
			this.lastSnapshot = snap;
			this.callbacks.onSnapshot(snap);
			this.subscribeLive();
			void this.pollTranscripts(snap.agents);
			this.pollTimer = setInterval(() => {
				void this.refreshState();
			}, 4000);
		} catch (err) {
			console.info("[office] live Pulsar plugin unavailable, switching to Severance demo mode:", err);
			this.startDemo();
		}
	}

	private startDemo(): void {
		this.activeMode = "demo";
		this.callbacks.onModeChange("demo");
		this.demo.start();
		const snap = this.demo.snapshot();
		this.callbacks.onSnapshot(snap);
		for (const a of snap.agents) {
			this.callbacks.onTranscript(a.id, this.demo.getTranscript(a.id));
		}
		this.unsubs.push(
			this.demo.onUpdate((s) => {
				this.callbacks.onSnapshot(s);
				for (const a of s.agents) {
					this.callbacks.onTranscript(a.id, this.demo.getTranscript(a.id));
				}
			}),
		);
		this.unsubs.push(this.demo.onMessage((m) => this.callbacks.onMessage(m)));
		this.pollTimer = setInterval(() => {
			for (const a of this.demo.snapshot().agents) {
				this.callbacks.onTranscript(a.id, this.demo.getTranscript(a.id));
			}
		}, 1800);
	}

	private async refreshState(): Promise<void> {
		if (this.disposed || this.activeMode !== "live") return;
		try {
			const snap = await this.client.pluginJson<OfficeStateSnapshot>("office", "/state");
			this.lastSnapshot = snap;
			this.callbacks.onSnapshot(snap);
			void this.pollTranscripts(snap.agents);
		} catch {}
	}

	private async pollTranscripts(agents: OfficeAgent[]): Promise<void> {
		let enriched = false;
		for (const a of agents.slice(0, 12)) {
			try {
				const res = await this.client.json<{
					items?: Array<{ text?: string; title?: string; kind?: string; role?: string }>;
				}>(`/api/v1/agents/${encodeURIComponent(a.id)}/transcript?limit=16`);
				const lines = (res.items ?? []).map((it) => {
					const prefix = it.role === "user" ? "> " : it.kind === "tool" ? "[tool] " : "";
					return `${prefix}${(it.title || it.text || "").replace(/\s+/g, " ").trim()}`.slice(0, 80);
				}).filter(Boolean);
				if (lines.length > 0) {
					this.callbacks.onTranscript(a.id, lines);
					if (!a.workBoard && this.lastSnapshot) {
						const derived = extractMetricsFromTranscript(a, lines);
						if (derived) {
							a.workBoard = derived;
							enriched = true;
						}
					}
				}
			} catch {}
		}
		if (enriched && this.lastSnapshot) {
			this.callbacks.onSnapshot({ ...this.lastSnapshot, agents: [...this.lastSnapshot.agents] });
		}
	}

	private subscribeLive(): void {
		const off = this.client.subscribePlugin("office", (ev, data) => {
			if (ev === "office-message" && data && typeof data === "object") {
				this.callbacks.onMessage(data as OfficeMessageEvent);
			} else if (
				ev === "agent" ||
				ev === "status" ||
				ev === "attention" ||
				ev === "subagents" ||
				ev === "artifact"
			) {
				void this.refreshState();
			}
		});
		this.unsubs.push(off);
	}

	async talk(agentId: string, body: string): Promise<void> {
		if (this.activeMode === "demo") {
			const reply = this.demo.sendMessage(agentId, body);
			this.callbacks.onTranscript(agentId, this.demo.getTranscript(agentId));
			setTimeout(() => {
				if (!this.disposed) this.callbacks.onAgentReply(agentId, reply);
			}, 320);
			return;
		}
		await this.client.pluginJson("office", "/talk", {
			method: "POST",
			body: JSON.stringify({ agentId, body }),
		});
		void this.refreshState();
	}

	async approve(agentId: string, approved: boolean): Promise<void> {
		if (this.activeMode === "demo") {
			const reply = this.demo.approveAgent(agentId, approved);
			this.callbacks.onAgentReply(agentId, reply);
			return;
		}
		await this.talk(agentId, approved ? "Approved. Please proceed." : "Denied. Stop and wait.");
	}

	async spawn(req: SpawnDeskRequest): Promise<void> {
		if (this.activeMode === "demo") {
			this.demo.spawnAgent(req);
			return;
		}
		await this.client.pluginJson("office", "/spawn", {
			method: "POST",
			body: JSON.stringify(req),
		});
		setTimeout(() => void this.refreshState(), 800);
	}

	async kill(agentId: string): Promise<void> {
		if (this.activeMode === "demo") {
			this.demo.killAgent(agentId);
			return;
		}
		await this.client.pluginJson("office", "/kill", {
			method: "POST",
			body: JSON.stringify({ agentId }),
		});
		setTimeout(() => void this.refreshState(), 500);
	}

	triggerDemoAlert(): OfficeAgent | null {
		return this.activeMode === "demo" ? this.demo.triggerAlert() : null;
	}

	triggerDemoMessage(): OfficeMessageEvent | null {
		return this.activeMode === "demo" ? this.demo.triggerRandomMessage() : null;
	}

	dispose(): void {
		this.disposed = true;
		this.demo.stop();
		if (this.pollTimer) clearInterval(this.pollTimer);
		for (const u of this.unsubs) u();
		this.client.close();
	}
}
