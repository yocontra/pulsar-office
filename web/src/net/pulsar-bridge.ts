import { PulsarBrowserClient } from "pulsar/browser";
import type {
	ConferenceScreenContent,
	MeetingState,
	OfficeAgent,
	OfficeHumanPeer,
	OfficeMessageEvent,
	OfficeStateSnapshot,
	SpawnDeskRequest,
	TalkRequest,
	WorkMetric,
	AgentWorkBoard,
} from "../../../src/shared/types.ts";
import { DemoSimulator } from "./demo-sim.ts";
import { authHeaders, fetchPendingApprovals, type PendingApprovalMeta } from "./human-auth.ts";

export interface ApproveResult {
	ok: boolean;
	needsVerify?: boolean;
	error?: string;
}

/** Extract real observed KPI metrics and activity sparkline from live agent transcripts. */
function extractMetricsFromTranscript(agent: OfficeAgent, lines: string[]): AgentWorkBoard | null {
	if (lines.length === 0) return null;
	const text = lines.join(" ");
	const metrics: WorkMetric[] = [];
	const fps = /\b(\d{2,3}(?:\.\d+)?)\s*fps\b/i.exec(text);
	if (fps) metrics.push({ label: "FPS", value: `${fps[1]} FPS`, status: Number(fps[1]) >= 50 ? "good" : "warn" });
	const ms = /\b(\d+(?:\.\d+)?)\s*ms\b/i.exec(text);
	if (ms) metrics.push({ label: "LATENCY", value: `${ms[1]}ms`, status: "good" });
	const tests = /\b(\d+)\s*(?:pass|passed)\b/i.exec(text);
	if (tests) metrics.push({ label: "TESTS", value: `${tests[1]} pass`, status: "good" });
	const toolCount = lines.filter((l) => l.startsWith("[tool]")).length;
	if (toolCount > 0) metrics.push({ label: "TOOLS", value: `${toolCount} calls` });
	if (agent.branch && metrics.length < 4) metrics.push({ label: "BRANCH", value: agent.branch.slice(0, 12) });

	const charts: AgentWorkBoard["charts"] = [];
	if (lines.length >= 3) {
		const recent = lines.slice(-10);
		const msMatches = [...text.matchAll(/\b(\d+(?:\.\d+)?)\s*ms\b/gi)]
			.slice(-8)
			.map((m, i) => ({ x: i + 1, y: Number(m[1]) }))
			.filter((pt) => Number.isFinite(pt.y) && pt.y > 0 && pt.y < 10_000);
		if (msMatches.length >= 3) {
			charts.push({
				id: "latency-trend",
				title: "Observed Timing",
				unit: "ms",
				kind: "line",
				series: [{ label: "timing", color: "#5ef2c2", points: msMatches }],
			});
		} else {
			charts.push({
				id: "turn-activity",
				title: "Turn Activity",
				unit: "ch",
				kind: "bar",
				series: [
					{
						label: "output",
						color: "#5ef2c2",
						points: recent.map((l, i) => ({ x: i + 1, y: Math.max(8, Math.min(120, l.length)) })),
					},
				],
			});
		}
	}

	if (metrics.length === 0 && charts.length === 0) return null;
	return {
		agentId: agent.id,
		updatedAt: Date.now(),
		summary: agent.activity ?? lines[lines.length - 1]!.slice(0, 120),
		category: fps || ms ? "perf" : "code",
		metrics: metrics.slice(0, 4),
		charts,
		media: [],
	};
}

export interface OfficeBridgeCallbacks {
	onSnapshot: (snap: OfficeStateSnapshot) => void;
	onMessage: (msg: OfficeMessageEvent) => void;
	onTranscript: (agentId: string, lines: string[]) => void;
	onAgentReply: (agentId: string, text: string) => void;
	onMeetingUpdate: (meeting: MeetingState | null) => void;
	onConferenceScreenUpdate?: (content: ConferenceScreenContent) => void;
	onPeersUpdate?: (peers: OfficeHumanPeer[]) => void;
	onModeChange: (mode: "live" | "demo") => void;
}

export class OfficeBridge {
	readonly mode: "live" | "demo";
	readonly peerId: string;
	readonly peerName: string;
	readonly peerAvatarIndex: number;
	private readonly client = new PulsarBrowserClient();
	private readonly demo = new DemoSimulator();
	private readonly callbacks: OfficeBridgeCallbacks;
	private unsubs: Array<() => void> = [];
	private pollTimer: ReturnType<typeof setInterval> | null = null;
	private demoBc: BroadcastChannel | null = null;
	private peers = new Map<string, OfficeHumanPeer>();
	private lastPresenceSentAt = 0;
	private lastPresenceKey = "";
	private peerSweepTimer: ReturnType<typeof setInterval> | null = null;
	private pageHideHandler: (() => void) | null = null;
	private disposed = false;
	private activeMode: "live" | "demo" = "live";
	private lastSnapshot: OfficeStateSnapshot | null = null;
	private pendingApprovals = new Map<string, PendingApprovalMeta>();
	private replyWatchers = new Map<
		string,
		{ timer: ReturnType<typeof setInterval>; expiresAt: number; lastAssistantSig: string }
	>();
	private lastDeliveredReply = new Map<string, { sig: string; at: number }>();

	constructor(callbacks: OfficeBridgeCallbacks) {
		this.callbacks = callbacks;
		const params = new URLSearchParams(window.location.search);
		this.mode = params.get("demo") === "1" ? "demo" : "live";
		this.activeMode = this.mode;
		// Unique per-tab peer ID so two local tabs show up as separate humans in multiplayer
		const rand = Math.random().toString(36).slice(2, 8);
		this.peerId = `tab-${rand}`;
		const storedName = (() => {
			try {
				return sessionStorage.getItem("office.peerName") || params.get("name") || "";
			} catch {
				return params.get("name") || "";
			}
		})();
		this.peerName = storedName || `Human-${rand.slice(0, 3).toUpperCase()}`;
		let h = 0;
		for (let i = 0; i < this.peerId.length; i++) h = (h * 31 + this.peerId.charCodeAt(i)) >>> 0;
		this.peerAvatarIndex = h % 8;
	}

	get isDemo(): boolean {
		return this.activeMode === "demo";
	}

	async start(): Promise<void> {
		if (this.disposed) return;
		if (this.mode === "demo") {
			this.startDemo();
			return;
		}
		let snap: OfficeStateSnapshot;
		let pending: Map<string, PendingApprovalMeta>;
		const ac = new AbortController();
		const timer = window.setTimeout(() => ac.abort(), 8000);
		try {
			[snap, pending] = await Promise.all([
				this.client.pluginJson<OfficeStateSnapshot>("office", "/state", { signal: ac.signal }),
				fetchPendingApprovals(),
			]);
		} catch (err) {
			console.info("[office] live Pulsar plugin unavailable, switching to Severance demo mode:", err);
			this.startDemo();
			return;
		} finally {
			window.clearTimeout(timer);
		}
		if (this.disposed) return;
		this.pendingApprovals = pending;
		const merged = this.mergePendingApprovals(snap);
		this.activeMode = "live";
		this.callbacks.onModeChange("live");
		this.lastSnapshot = merged;
		this.callbacks.onSnapshot(merged);
		if (merged.peers) {
			this.peers.clear();
			for (const p of merged.peers) {
				if (p.peerId !== this.peerId) this.peers.set(p.peerId, p);
			}
			this.callbacks.onPeersUpdate?.([...this.peers.values()]);
		}
		if (merged.meeting) this.callbacks.onMeetingUpdate(merged.meeting);
		this.setupPresenceLifecycle();
		this.subscribeLive();
		void this.pollTranscripts(merged.agents);
		this.pollTimer = setInterval(() => {
			void this.refreshState();
		}, 4000);
	}

	private startDemo(): void {
		this.activeMode = "demo";
		this.callbacks.onModeChange("demo");
		this.demo.start();
		const snap = this.demo.snapshot();
		this.lastSnapshot = snap;
		this.callbacks.onSnapshot(snap);
		for (const a of snap.agents) {
			this.callbacks.onTranscript(a.id, this.demo.getTranscript(a.id));
		}
		this.unsubs.push(
			this.demo.onUpdate((s) => {
				this.lastSnapshot = s;
				this.callbacks.onSnapshot(s);
				for (const a of s.agents) {
					this.callbacks.onTranscript(a.id, this.demo.getTranscript(a.id));
				}
			}),
		);
		this.unsubs.push(this.demo.onMessage((m) => this.callbacks.onMessage(m)));
		this.unsubs.push(this.demo.onMeeting((m) => this.callbacks.onMeetingUpdate(m)));
		this.setupPresenceLifecycle();
		this.pollTimer = setInterval(() => {
			for (const a of this.demo.snapshot().agents) {
				this.callbacks.onTranscript(a.id, this.demo.getTranscript(a.id));
			}
		}, 1800);
	}

	private setupPresenceLifecycle(): void {
		if (typeof window === "undefined") return;
		if (this.activeMode === "demo" && typeof BroadcastChannel !== "undefined") {
			if (!this.demoBc) {
				this.demoBc = new BroadcastChannel("office-multiplayer-demo");
				this.demoBc.onmessage = (ev) => {
					const msg = ev.data as { kind?: string; peer?: OfficeHumanPeer; peerId?: string; screen?: ConferenceScreenContent };
					if (msg?.kind === "upsert" && msg.peer && msg.peer.peerId !== this.peerId) {
						this.peers.set(msg.peer.peerId, { ...msg.peer, updatedAt: Date.now() });
						this.callbacks.onPeersUpdate?.([...this.peers.values()]);
					} else if (msg?.kind === "leave" && msg.peerId) {
						if (this.peers.delete(msg.peerId)) {
							this.callbacks.onPeersUpdate?.([...this.peers.values()]);
						}
					} else if (msg?.kind === "conference-screen" && msg.screen) {
						this.callbacks.onConferenceScreenUpdate?.(msg.screen);
					}
				};
			}
		}
		if (!this.peerSweepTimer) {
			this.peerSweepTimer = setInterval(() => {
				const now = Date.now();
				let changed = false;
				for (const [id, p] of this.peers) {
					if (now - p.updatedAt > 10_000) {
						this.peers.delete(id);
						changed = true;
					}
				}
				if (changed) this.callbacks.onPeersUpdate?.([...this.peers.values()]);
			}, 3000);
		}
		if (!this.pageHideHandler) {
			this.pageHideHandler = () => {
				if (this.activeMode === "demo") {
					this.demoBc?.postMessage({ kind: "leave", peerId: this.peerId });
				} else if (navigator.sendBeacon) {
					navigator.sendBeacon(
						"/api/plugins/office/presence/leave",
						new Blob([JSON.stringify({ peerId: this.peerId })], { type: "application/json" }),
					);
				}
			};
			window.addEventListener("pagehide", this.pageHideHandler);
		}
	}

	publishPresence(p: {
		x: number;
		y: number;
		z: number;
		yaw: number;
		pitch: number;
		speed: number;
		weapon: "bat" | "saw" | "gun" | null;
		speaking: boolean;
	}): void {
		if (this.disposed) return;
		const now = Date.now();
		const key = `${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)},${p.yaw.toFixed(2)},${p.weapon ?? ""},${p.speaking ? 1 : 0}`;
		const minGap = key !== this.lastPresenceKey ? 66 : 2000;
		if (now - this.lastPresenceSentAt < minGap) return;
		this.lastPresenceSentAt = now;
		this.lastPresenceKey = key;
		const peer: OfficeHumanPeer = {
			peerId: this.peerId,
			name: this.peerName,
			avatarIndex: this.peerAvatarIndex,
			...p,
			updatedAt: now,
		};
		if (this.activeMode === "demo") {
			this.demoBc?.postMessage({ kind: "upsert", peer });
			return;
		}
		void this.pluginPost("/presence", peer).catch(() => {});
	}

	async setConferenceScreen(content: ConferenceScreenContent): Promise<void> {
		if (this.activeMode === "demo") {
			this.demo.setConferenceScreen(content);
			this.demoBc?.postMessage({ kind: "conference-screen", screen: content });
			this.callbacks.onConferenceScreenUpdate?.(content);
			return;
		}
		await this.pluginPost("/conference-screen", content);
		this.callbacks.onConferenceScreenUpdate?.(content);
	}

	private mergePendingApprovals(snap: OfficeStateSnapshot): OfficeStateSnapshot {
		if (this.pendingApprovals.size === 0) return snap;
		const agents = snap.agents.map((a) => {
			const ap = this.pendingApprovals.get(a.id);
			if (!ap) return a;
			return {
				...a,
				status: "needs-you" as const,
				needsYou: {
					reason: a.needsYou?.reason ?? "approval",
					since: a.needsYou?.since ?? Date.now(),
					detail: a.needsYou?.detail ?? ap.detail ?? (ap.tool ? `Approve ${ap.tool}` : "Approval required"),
					approvalId: ap.requestId,
					...(ap.tool ? { tool: ap.tool } : {}),
				},
			};
		});
		return { ...snap, agents };
	}

	private async refreshState(): Promise<void> {
		if (this.disposed || this.activeMode !== "live") return;
		try {
			const [snap, pending] = await Promise.all([
				this.client.pluginJson<OfficeStateSnapshot>("office", "/state"),
				fetchPendingApprovals(),
			]);
			this.pendingApprovals = pending;
			const merged = this.mergePendingApprovals(snap);
			this.lastSnapshot = merged;
			this.callbacks.onSnapshot(merged);
			void this.pollTranscripts(merged.agents);
		} catch {}
	}

	/** Poll transcripts for ALL agents concurrently (limit 4 in-flight at a time). */
	private async pollTranscripts(agents: OfficeAgent[]): Promise<void> {
		const derivedBoards = new Map<string, AgentWorkBoard>();
		const queue = [...agents];
		const worker = async () => {
			while (queue.length > 0 && !this.disposed) {
				const a = queue.shift()!;
				try {
					const res = await this.client.json<{
						items?: Array<{ text?: string; title?: string; kind?: string; role?: string }>;
					}>(`/api/v1/agents/${encodeURIComponent(a.id)}/transcript?limit=16`);
					if (this.disposed) return;
					const lines = (res.items ?? [])
						.map((it) => {
							const prefix = it.role === "user" ? "> " : it.kind === "tool" ? "[tool] " : "";
							return `${prefix}${(it.title || it.text || "").replace(/\s+/g, " ").trim()}`.slice(0, 80);
						})
						.filter(Boolean);
					if (lines.length > 0) {
						this.callbacks.onTranscript(a.id, lines);
						if (!a.workBoard) {
							const derived = extractMetricsFromTranscript(a, lines);
							if (derived) derivedBoards.set(a.id, derived);
						}
					}
				} catch {}
			}
		};
		await Promise.all([worker(), worker(), worker(), worker()]);
		if (this.disposed || derivedBoards.size === 0 || !this.lastSnapshot) return;
		let enriched = false;
		const nextAgents = this.lastSnapshot.agents.map((agent) => {
			const derived = derivedBoards.get(agent.id);
			if (!derived || agent.workBoard) return agent;
			enriched = true;
			return { ...agent, workBoard: derived };
		});
		if (enriched) {
			this.lastSnapshot = { ...this.lastSnapshot, agents: nextAgents };
			this.callbacks.onSnapshot(this.lastSnapshot);
		}
	}

	private emitReplyDedup(agentId: string, text: string): void {
		const concise = text.replace(/\s+/g, " ").trim().slice(0, 280);
		if (!concise) return;
		const sig = concise.toLowerCase().slice(0, 120);
		const now = Date.now();
		const prev = this.lastDeliveredReply.get(agentId);
		if (prev && prev.sig === sig && now - prev.at < 10_000) return;
		this.lastDeliveredReply.set(agentId, { sig, at: now });
		this.callbacks.onAgentReply(agentId, concise);
	}

	private clearReplyWatcher(agentId: string): void {
		const existing = this.replyWatchers.get(agentId);
		if (existing) {
			clearInterval(existing.timer);
			this.replyWatchers.delete(agentId);
		}
	}

	private async readLatestAssistantItem(
		agentId: string,
	): Promise<{ sig: string; text: string; lines: string[] } | null> {
		try {
			const res = await this.client.json<{
				items?: Array<{ text?: string; title?: string; kind?: string; role?: string }>;
			}>(`/api/v1/agents/${encodeURIComponent(agentId)}/transcript?limit=12`);
			const items = res.items ?? [];
			const lines = items
				.map((it) => {
					const prefix = it.role === "user" ? "> " : it.kind === "tool" ? "[tool] " : "";
					return `${prefix}${(it.title || it.text || "").replace(/\s+/g, " ").trim()}`.slice(0, 80);
				})
				.filter(Boolean);
			for (let i = items.length - 1; i >= 0; i--) {
				const it = items[i]!;
				const isAssistant =
					it.role === "assistant" ||
					it.kind === "assistant" ||
					(it.kind === "text" && it.role !== "user");
				if (!isAssistant || it.kind === "tool") continue;
				const raw = (it.text || it.title || "").replace(/\s+/g, " ").trim();
				if (!raw) continue;
				return { sig: `${raw.length}:${raw.toLowerCase().slice(0, 120)}`, text: raw, lines };
			}
			return { sig: "", text: "", lines };
		} catch {
			return null;
		}
	}

	/** Fast targeted transcript-delta watcher so replies speak even without an explicit `respond` RPC call. */
	private watchAgentForReply(agentId: string, durationMs = 60_000): void {
		if (this.disposed || this.activeMode !== "live") return;
		this.clearReplyWatcher(agentId);
		const expiresAt = Date.now() + durationMs;
		const entry = {
			timer: null as unknown as ReturnType<typeof setInterval>,
			expiresAt,
			lastAssistantSig: "__pending__",
		};
		void this.readLatestAssistantItem(agentId).then((base) => {
			if (this.disposed || this.replyWatchers.get(agentId) !== entry) return;
			entry.lastAssistantSig = base?.sig ?? "";
		});
		entry.timer = setInterval(() => {
			if (this.disposed || Date.now() >= entry.expiresAt) {
				this.clearReplyWatcher(agentId);
				return;
			}
			if (entry.lastAssistantSig === "__pending__") return;
			void this.readLatestAssistantItem(agentId).then((cur) => {
				if (this.disposed || !cur || this.replyWatchers.get(agentId) !== entry) return;
				if (cur.lines.length > 0) this.callbacks.onTranscript(agentId, cur.lines);
				if (cur.sig && cur.text && cur.sig !== entry.lastAssistantSig) {
					this.clearReplyWatcher(agentId);
					this.emitReplyDedup(agentId, cur.text);
				}
			});
		}, 1200);
		this.replyWatchers.set(agentId, entry);
	}

	private subscribeLive(): void {
		const off = this.client.subscribePlugin("office", (ev, data) => {
			if (ev === "office-message" && data && typeof data === "object") {
				this.callbacks.onMessage(data as OfficeMessageEvent);
			} else if (ev === "agent-reply" && data && typeof data === "object") {
				const d = data as { agentId?: string; text?: string };
				if (d.agentId && d.text) {
					this.clearReplyWatcher(d.agentId);
					this.emitReplyDedup(d.agentId, d.text);
				}
			} else if (ev === "meeting") {
				this.callbacks.onMeetingUpdate((data as MeetingState) ?? null);
			} else if (ev === "conference-screen" && data && typeof data === "object") {
				this.callbacks.onConferenceScreenUpdate?.(data as ConferenceScreenContent);
			} else if (ev === "presence" && data && typeof data === "object") {
				const d = data as { kind?: string; peer?: OfficeHumanPeer; peerId?: string };
				if (d.kind === "upsert" && d.peer && d.peer.peerId !== this.peerId) {
					this.peers.set(d.peer.peerId, { ...d.peer, updatedAt: Date.now() });
					this.callbacks.onPeersUpdate?.([...this.peers.values()]);
				} else if (d.kind === "leave" && d.peerId) {
					if (this.peers.delete(d.peerId)) {
						this.callbacks.onPeersUpdate?.([...this.peers.values()]);
					}
				}
			} else if (
				ev === "agent" ||
				ev === "status" ||
				ev === "attention" ||
				ev === "subagents" ||
				ev === "artifact" ||
				ev === "boss-folders"
			) {
				void this.refreshState();
			}
		});
		this.unsubs.push(off);
	}

	private async pluginPost<T = unknown>(path: string, body: unknown): Promise<T> {
		const res = await fetch(`/api/plugins/office${path}`, {
			method: "POST",
			headers: authHeaders({ "Content-Type": "application/json" }),
			body: JSON.stringify(body),
		});
		if (!res.ok) {
			const data = await res.json().catch(() => ({}));
			const err = new Error((data as { error?: { message?: string } })?.error?.message || `HTTP ${res.status}`) as Error & { status?: number; code?: string };
			err.status = res.status;
			err.code = (data as { error?: { code?: string } })?.error?.code;
			throw err;
		}
		return (await res.json().catch(() => ({}))) as T;
	}

	async talk(
		agentId: string,
		body: string,
		priority: "urgent" | "normal" | "fyi" = "urgent",
	): Promise<{ ok: boolean; delivery?: string; error?: string }> {
		if (this.activeMode === "demo") {
			const reply = this.demo.sendMessage(agentId, body);
			this.callbacks.onTranscript(agentId, this.demo.getTranscript(agentId));
			setTimeout(() => {
				if (!this.disposed) this.emitReplyDedup(agentId, reply);
			}, 320);
			return { ok: true, delivery: "delivered" };
		}
		try {
			const res = await this.pluginPost<{
				receipts?: Array<{ state?: string; channel?: string; detail?: string }>;
			}>("/talk", { agentId, body, priority, scope: "agent" });
			this.watchAgentForReply(agentId, 60_000);
			void this.refreshState();
			const first = res?.receipts?.[0];
			const delivery = first?.state ?? first?.channel;
			return { ok: true, ...(delivery ? { delivery } : {}) };
		} catch (err) {
			return { ok: false, error: err instanceof Error ? err.message : String(err) };
		}
	}

	async talkBroadcast(req: TalkRequest): Promise<void> {
		if (this.activeMode === "demo") {
			const targets =
				req.scope === "all"
					? this.demo.snapshot().agents
					: req.scope === "project" && req.project
						? this.demo.snapshot().agents.filter((a) => a.project.toLowerCase() === req.project!.toLowerCase())
						: req.agentId
							? this.demo.snapshot().agents.filter((a) => a.id === req.agentId)
							: [];
			for (const a of targets) {
				this.demo.sendMessage(a.id, req.body);
			}
			return;
		}
		await this.pluginPost("/talk", req);
		void this.refreshState();
	}

	/** Real verified-human approval decision via `/api/v1/approvals/:id/decide` with graceful chat fallback. */
	async approve(agentId: string, decision: boolean | "allow-once" | "allow-session" | "deny"): Promise<ApproveResult> {
		const mapped = typeof decision === "boolean" ? (decision ? "allow-once" : "deny") : decision;
		if (this.activeMode === "demo") {
			const reply = this.demo.approveAgent(agentId, mapped !== "deny");
			this.callbacks.onAgentReply(agentId, reply);
			return { ok: true };
		}
		let meta = this.pendingApprovals.get(agentId);
		if (!meta) {
			this.pendingApprovals = await fetchPendingApprovals();
			meta = this.pendingApprovals.get(agentId);
		}
		const agent = this.lastSnapshot?.agents.find((a) => a.id === agentId);
		const approvalId = meta?.requestId ?? agent?.needsYou?.approvalId;
		if (approvalId) {
			const payload: Record<string, unknown> = { decision: mapped };
			if (meta?.inputHash) payload.inputHash = meta.inputHash;
			if (mapped === "allow-session" && meta?.sessionRules !== undefined) {
				payload.sessionRules = meta.sessionRules;
			}
			const res = await fetch(`/api/v1/approvals/${encodeURIComponent(approvalId)}/decide`, {
				method: "POST",
				headers: authHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify(payload),
			});
			if (res.ok) {
				this.pendingApprovals.delete(agentId);
				void this.refreshState();
				return { ok: true };
			}
			const errBody = await res.json().catch(() => ({})) as { error?: { code?: string; message?: string } };
			const code = errBody.error?.code ?? "";
			const msg = errBody.error?.message ?? `HTTP ${res.status}`;
			if (res.status === 401 || res.status === 403 || code === "session_required" || code === "human_required" || /passkey|prove|human|verified/i.test(msg)) {
				return { ok: false, needsVerify: true, error: msg };
			}
			return { ok: false, error: msg };
		}
		// Fallback for free-form "asked" prompts when no structured approvalId exists
		await this.talk(agentId, mapped !== "deny" ? "Approved. Please proceed." : "Denied. Stop and wait.", "urgent");
		return { ok: true };
	}

	async dismissBossFolder(agentId: string): Promise<void> {
		if (this.activeMode === "demo") {
			this.demo.dismissFolder(agentId);
			return;
		}
		await this.pluginPost("/boss-folders/dismiss", { agentId });
		void this.refreshState();
	}

	async startMeeting(
		projectId: string,
		projectName: string,
		agenda: string,
		participantIds: string[],
	): Promise<MeetingState | null> {
		if (this.activeMode === "demo") {
			const mtg = this.demo.startMeeting(projectId, projectName, agenda, participantIds);
			this.callbacks.onMeetingUpdate(mtg);
			return mtg;
		}
		const mtg = await this.pluginPost<MeetingState>("/meeting/start", {
			projectId,
			projectName,
			agenda,
			participantIds,
		});
		if (mtg?.active) {
			this.callbacks.onMeetingUpdate(mtg);
			for (const pid of mtg.participantIds) this.watchAgentForReply(pid, 60_000);
		}
		return mtg;
	}

	async sendMeetingSpeech(text: string, interrupted = false): Promise<MeetingState | null> {
		if (this.activeMode === "demo") {
			const mtg = this.demo.interruptMeeting(text, interrupted);
			this.callbacks.onMeetingUpdate(mtg);
			return mtg;
		}
		const updated = await this.pluginPost<MeetingState>("/meeting/speak", { text, interrupted });
		if (updated?.active) {
			this.callbacks.onMeetingUpdate(updated);
			for (const pid of updated.participantIds) this.watchAgentForReply(pid, 60_000);
		}
		return updated;
	}

	async advanceDemoMeeting(): Promise<void> {
		if (this.activeMode === "demo") {
			this.demo.advanceMeetingTurn();
		}
	}

	async endMeeting(): Promise<void> {
		if (this.activeMode === "demo") {
			this.demo.endMeeting();
			this.callbacks.onMeetingUpdate(null);
			return;
		}
		await this.pluginPost("/meeting/end", {});
		this.callbacks.onMeetingUpdate(null);
	}

	async spawn(req: SpawnDeskRequest): Promise<void> {
		if (this.activeMode === "demo") {
			this.demo.spawnAgent(req);
			return;
		}
		await this.pluginPost("/spawn", req);
		setTimeout(() => void this.refreshState(), 800);
	}

	async kill(agentId: string): Promise<void> {
		if (this.activeMode === "demo") {
			this.demo.killAgent(agentId);
			return;
		}
		await this.pluginPost("/kill", { agentId });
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
		if (this.peerSweepTimer) clearInterval(this.peerSweepTimer);
		if (this.pageHideHandler) {
			window.removeEventListener("pagehide", this.pageHideHandler);
			this.pageHideHandler = null;
		}
		if (this.demoBc) {
			this.demoBc.postMessage({ kind: "leave", peerId: this.peerId });
			this.demoBc.close();
			this.demoBc = null;
		}
		for (const w of this.replyWatchers.values()) clearInterval(w.timer);
		this.replyWatchers.clear();
		for (const u of this.unsubs) u();
		this.client.close();
	}
}
