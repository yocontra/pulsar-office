import type { PluginAgentSummary, PluginContext } from "pulsar/plugin";
import type {
	BossFolderItem,
	ConferenceScreenContent,
	HandoffLink,
	MeetingMessage,
	MeetingState,
	OfficeAgent,
	OfficeAgentStatus,
	OfficeAttention,
	OfficeHumanPeer,
	OfficeLayoutData,
	OfficeMessageEvent,
	OfficePluginConfig,
	OfficeStateSnapshot,
	OfficeSubagentItem,
	WorkMediaItem,
} from "../shared/types.ts";
import { inferCategory, sanitizeConferenceScreen, scanConferenceScreenFile, type ArtifactStore } from "./artifacts.ts";
import type { VoiceEngine } from "./voice.ts";

const MAX_RECENT_MESSAGES = 60;
const MAX_BOSS_DESK_SLOTS = 6;
const MAX_BOSS_INBOX = 40;
const HANDOFF_TTL_MS = 5 * 60 * 1000;
const AVATAR_COUNT = 8;

export function hashString(s: string): number {
	let h = 2166136261;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

function normalizeStatus(raw: string): OfficeAgentStatus {
	if (raw === "needs-you" || raw === "waiting") return "needs-you";
	if (raw === "busy" || raw === "working" || raw === "running") return "busy";
	if (raw === "idle" || raw === "ready") return "idle";
	if (raw === "offline" || raw === "gone" || raw === "exited") return "offline";
	return "unknown";
}

function projectNameOf(a: PluginAgentSummary): string {
	if (a.project?.trim()) return a.project.trim();
	if (a.cwd) {
		const parts = a.cwd.replace(/\/+$/, "").split("/").filter(Boolean);
		const last = parts[parts.length - 1];
		if (last) return last;
	}
	return "GENERAL";
}

/** Deterministically assign unique non-colliding voice IDs + subtle rate/pitch per agent. */
export function assignAgentVoiceProfile(
	agentId: string,
	genderPool: Array<{ id: string }>,
	usedVoices: Set<string>,
): { voiceId: string; voiceRate: number; voicePitch: number; appearanceSeed: number } {
	const h = hashString(agentId);
	const len = Math.max(1, genderPool.length);
	let voiceId = genderPool[h % len]?.id ?? "Daniel";
	if (usedVoices.has(voiceId)) {
		for (let offset = 1; offset < len; offset++) {
			const candidate = genderPool[(h + offset) % len]?.id;
			if (candidate && !usedVoices.has(candidate)) {
				voiceId = candidate;
				break;
			}
		}
	}
	usedVoices.add(voiceId);
	// Subtle deterministic voice cadence variation (rate 0.93..1.09, pitch 0.93..1.07)
	const voiceRate = Number((0.93 + ((h >>> 5) % 17) * 0.01).toFixed(2));
	const voicePitch = Number((0.93 + ((h >>> 11) % 15) * 0.01).toFixed(2));
	return { voiceId, voiceRate, voicePitch, appearanceSeed: h };
}

export class OfficeStateStore {
	private readonly attention = new Map<string, OfficeAttention>();
	private readonly approvalMeta = new Map<string, { approvalId: string; tool?: string }>();
	private readonly subagents = new Map<string, number>();
	private readonly subagentDetails = new Map<string, OfficeSubagentItem[]>();
	private readonly messages: OfficeMessageEvent[] = [];
	private readonly taskDoneAt = new Map<string, number>();
	private readonly bossFolders = new Map<string, BossFolderItem>();
	private readonly handoffs = new Map<string, HandoffLink>();
	private meeting: MeetingState | null = null;
	private conferenceScreens = new Map<string, ConferenceScreenContent>();
	private humanPeers = new Map<string, OfficeHumanPeer>();
	private layout: OfficeLayoutData = { desks: {} };
	private readonly ctx: PluginContext<OfficePluginConfig>;
	private readonly voice: VoiceEngine;
	readonly artifacts: ArtifactStore;

	constructor(
		ctx: PluginContext<OfficePluginConfig>,
		voice: VoiceEngine,
		artifacts: ArtifactStore,
	) {
		this.ctx = ctx;
		this.voice = voice;
		this.artifacts = artifacts;
	}

	async loadLayout(): Promise<OfficeLayoutData> {
		this.layout = await this.ctx.storage.readJson<OfficeLayoutData>("layout.json", {
			desks: {},
		});
		if (!this.layout || typeof this.layout !== "object" || !this.layout.desks) {
			this.layout = { desks: {} };
		}
		// Restore persisted Boss's Office work-folder inbox across daemon restarts
		const savedFolders = await this.ctx.storage.readJson<BossFolderItem[]>("boss-folders.json", []);
		if (Array.isArray(savedFolders)) {
			this.bossFolders.clear();
			for (const f of savedFolders.slice(0, MAX_BOSS_INBOX)) {
				if (f && typeof f.agentId === "string") {
					this.bossFolders.set(f.agentId, f);
				}
			}
		}
		return this.layout;
	}

	private persistFolders(): void {
		const list = [...this.bossFolders.values()]
			.sort((a, b) => b.deliveredAt - a.deliveredAt)
			.slice(0, MAX_BOSS_INBOX);
		void this.ctx.storage.writeJson("boss-folders.json", list).catch(() => {});
	}

	dismissBossFolder(agentId: string): boolean {
		const removed = this.bossFolders.delete(agentId);
		if (removed) {
			this.persistFolders();
			this.ctx.http.emit("boss-folders", [...this.bossFolders.values()]);
		}
		return removed;
	}

	async saveLayout(next: OfficeLayoutData): Promise<OfficeLayoutData> {
		const src = next && typeof next === "object" ? next : { desks: {} };
		const clean: OfficeLayoutData = {
			desks: {},
			...(Array.isArray(src.roomOrder)
				? { roomOrder: src.roomOrder.filter((s) => typeof s === "string").slice(0, 64) }
				: {}),
		};
		if (src.desks && typeof src.desks === "object") {
			for (const [k, v] of Object.entries(src.desks)) {
				if (typeof k === "string" && typeof v === "string" && k.length <= 128 && v.length <= 128) {
					clean.desks[k] = v;
				}
			}
		}
		this.layout = clean;
		await this.ctx.storage.writeJson("layout.json", clean);
		this.ctx.http.emit("layout", clean);
		return clean;
	}

	setAttention(agentId: string, needsYou: OfficeAttention | null): void {
		if (needsYou) {
			const meta = this.approvalMeta.get(agentId);
			this.attention.set(agentId, {
				...needsYou,
				...(meta?.approvalId ? { approvalId: meta.approvalId } : {}),
				...(meta?.tool ? { tool: meta.tool } : {}),
			});
		} else {
			this.attention.delete(agentId);
			this.approvalMeta.delete(agentId);
		}
	}

	setApprovalMeta(agentId: string, approvalId: string | null, tool?: string): void {
		if (!approvalId) {
			this.approvalMeta.delete(agentId);
			const existing = this.attention.get(agentId);
			if (existing?.approvalId) {
				const { approvalId: _a, tool: _t, ...rest } = existing;
				this.attention.set(agentId, rest);
			}
			return;
		}
		this.approvalMeta.set(agentId, { approvalId, ...(tool ? { tool } : {}) });
		const existing = this.attention.get(agentId);
		if (existing) {
			this.attention.set(agentId, { ...existing, approvalId, ...(tool ? { tool } : {}) });
		}
	}

	setSubagentCount(agentId: string, running: number, items?: OfficeSubagentItem[]): void {
		if (running > 0) {
			this.subagents.set(agentId, running);
			if (Array.isArray(items)) {
				if (items.length > 0) this.subagentDetails.set(agentId, items.slice(0, 6));
				else this.subagentDetails.delete(agentId);
			}
		} else {
			this.subagents.delete(agentId);
			this.subagentDetails.delete(agentId);
		}
	}

	pushMessage(ev: OfficeMessageEvent): void {
		this.messages.push(ev);
		if (this.messages.length > MAX_RECENT_MESSAGES) {
			this.messages.splice(0, this.messages.length - MAX_RECENT_MESSAGES);
		}
		// Track active inter-agent handoff/wait links so tubes stay lit until reply or TTL
		if (ev.kind === "agent" && ev.fromId && ev.fromId !== "operator") {
			for (const tid of ev.toIds) {
				if (!tid || tid === ev.fromId) continue;
				// Clear opposite direction (reply arrived)
				this.handoffs.delete(`${tid}->${ev.fromId}`);
				this.handoffs.set(`${ev.fromId}->${tid}`, {
					fromId: ev.fromId,
					toId: tid,
					at: ev.at,
					reason: ev.body.slice(0, 72),
				});
			}
		}
	}

	getActiveHandoffs(now = Date.now()): HandoffLink[] {
		for (const [k, link] of this.handoffs) {
			if (now - link.at > HANDOFF_TTL_MS) this.handoffs.delete(k);
		}
		return [...this.handoffs.values()];
	}

	startMeeting(projectId: string, projectName: string, agenda: string, participantIds: string[]): MeetingState {
		const m: MeetingState = {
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
		this.meeting = m;
		this.ctx.http.emit("meeting", m);
		return m;
	}

	appendMeetingMessage(msg: Omit<MeetingMessage, "id" | "at">, opts?: { interrupted?: boolean; speakingAgentId?: string | null }): MeetingState | null {
		if (!this.meeting || !this.meeting.active) return null;
		const full: MeetingMessage = {
			...msg,
			id: `mtg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
			at: Date.now(),
			...(opts?.interrupted ? { interrupted: true } : {}),
		};
		this.meeting.messages.push(full);
		if (this.meeting.messages.length > 40) {
			this.meeting.messages.splice(0, this.meeting.messages.length - 40);
		}
		if (msg.speakerId === "operator") {
			this.meeting.interruptedByOperator = Boolean(opts?.interrupted);
			this.meeting.round = 0;
			this.meeting.speakingAgentId = null;
		} else {
			this.meeting.interruptedByOperator = false;
			this.meeting.round += 1;
			this.meeting.speakingAgentId = opts?.speakingAgentId ?? msg.speakerId;
		}
		this.ctx.http.emit("meeting", this.meeting);
		return this.meeting;
	}

	getMeeting(): MeetingState | null {
		return this.meeting;
	}

	setConferenceScreen(raw: unknown): ConferenceScreenContent | null {
		const clean = sanitizeConferenceScreen(raw);
		if (!clean) return null;
		this.conferenceScreens.set(clean.roomKey, clean);
		this.ctx.http.emit("conference-screen", clean);
		return clean;
	}

	getConferenceScreens(): Record<string, ConferenceScreenContent> {
		return Object.fromEntries(this.conferenceScreens.entries());
	}

	upsertPeer(raw: OfficeHumanPeer): OfficeHumanPeer {
		const peer: OfficeHumanPeer = {
			...raw,
			peerId: String(raw.peerId).slice(0, 64),
			name: String(raw.name || "Operator").slice(0, 48),
			avatarIndex: Number.isFinite(raw.avatarIndex) ? Math.abs(Math.floor(raw.avatarIndex)) % AVATAR_COUNT : 0,
			x: Number.isFinite(raw.x) ? raw.x : 0,
			y: Number.isFinite(raw.y) ? raw.y : 1.68,
			z: Number.isFinite(raw.z) ? raw.z : 0,
			yaw: Number.isFinite(raw.yaw) ? raw.yaw : 0,
			pitch: Number.isFinite(raw.pitch) ? raw.pitch : 0,
			speed: Number.isFinite(raw.speed) ? raw.speed : 0,
			weapon: raw.weapon === "bat" || raw.weapon === "saw" || raw.weapon === "gun" ? raw.weapon : null,
			speaking: Boolean(raw.speaking),
			updatedAt: Date.now(),
		};
		this.humanPeers.set(peer.peerId, peer);
		return peer;
	}

	removePeer(peerId: string): boolean {
		return this.humanPeers.delete(peerId);
	}

	listPeers(now = Date.now()): OfficeHumanPeer[] {
		for (const [id, p] of this.humanPeers) {
			if (now - p.updatedAt > 15_000) this.humanPeers.delete(id);
		}
		return [...this.humanPeers.values()];
	}

	endMeeting(): MeetingState | null {
		if (!this.meeting) return null;
		const ended: MeetingState = { ...this.meeting, active: false, speakingAgentId: null };
		this.meeting = null;
		this.ctx.http.emit("meeting", ended);
		return ended;
	}

	recordStatusTransition(agentId: string, from: string, to: string, at = Date.now()): void {
		if (agentId.includes("/sub:")) return;
		const normFrom = normalizeStatus(from);
		const normTo = normalizeStatus(to);
		const agent = this.ctx.pulsar.agents.get(agentId);
		if (normFrom === "busy" && normTo === "idle") {
			this.taskDoneAt.set(agentId, at);
			// Assign an unused desk slot 0..5 if free; otherwise place in inbox stack without overwriting older items
			const used = new Set([...this.bossFolders.values()].filter((f) => !f.pickedUp).map((f) => f.slotIndex));
			let slot = 0;
			while (used.has(slot) && slot < MAX_BOSS_DESK_SLOTS) slot++;
			if (slot >= MAX_BOSS_DESK_SLOTS) slot = this.bossFolders.size % MAX_BOSS_DESK_SLOTS;
			const board = this.artifacts.getPushed(agentId);
			this.bossFolders.set(agentId, {
				agentId,
				agentName: agent?.name ?? agentId,
				project: agent ? projectNameOf(agent) : "GENERAL",
				summary: board?.summary ?? agent?.activity ?? "Completed assigned task",
				category: board?.category ?? inferCategory(agent?.activity ?? ""),
				deliveredAt: at,
				slotIndex: slot,
				pickedUp: false,
			});
			this.persistFolders();
		} else if (normTo === "busy") {
			if (this.bossFolders.delete(agentId)) {
				this.persistFolders();
			}
		}
	}

	private mapAgent(a: PluginAgentSummary, usedVoices: Set<string>): OfficeAgent {
		const h = hashString(a.id || a.name);
		const voices = this.voice.capabilities().voices;
		const avatarIndex = h % AVATAR_COUNT;
		const wantFemale = avatarIndex % 2 === 1;
		const matchingVoices = voices.filter((v) =>
			wantFemale ? v.gender === "female" : v.gender === "male",
		);
		const pool = matchingVoices.length > 0 ? matchingVoices : voices;
		const voiceProfile = assignAgentVoiceProfile(a.id || a.name, pool, usedVoices);
		const att = this.attention.get(a.id) ?? null;
		const status: OfficeAgentStatus = att ? "needs-you" : normalizeStatus(a.status);
		const doneAt = this.taskDoneAt.get(a.id);
		const subItems = this.subagentDetails.get(a.id);
		return {
			id: a.id,
			name: a.name,
			harness: a.harness,
			status,
			cwd: a.cwd,
			project: projectNameOf(a),
			branch: a.branch,
			tags: a.tags,
			activity: a.activity,
			lastSeen: a.lastSeen,
			needsYou: att,
			subagentsRunning: this.subagents.get(a.id) ?? 0,
			...(subItems?.length ? { subagents: subItems } : {}),
			avatarIndex,
			...voiceProfile,
			...(this.layout.desks[a.id] ? { deskKey: this.layout.desks[a.id] } : {}),
			...(doneAt ? { taskDoneAt: doneAt } : {}),
		};
	}

	async snapshot(): Promise<OfficeStateSnapshot> {
		const rawList = this.ctx.pulsar.agents.list("*", false);
		const topLevel: PluginAgentSummary[] = [];
		const activeSubsByParent = new Map<string, OfficeSubagentItem[]>();
		for (const a of rawList) {
			const subIdx = a.id.indexOf("/sub:");
			if (subIdx !== -1) {
				const st = this.attention.has(a.id) ? "needs-you" : normalizeStatus(a.status);
				if (st !== "busy" && st !== "needs-you") continue;
				const parentId = a.id.slice(0, subIdx);
				let bucket = activeSubsByParent.get(parentId);
				if (!bucket) {
					bucket = [];
					activeSubsByParent.set(parentId, bucket);
				}
				bucket.push({
					id: a.id,
					role: a.name || "Subagent",
					label: a.activity || a.project || "Working",
					status: "running",
				});
				continue;
			}
			const norm = normalizeStatus(a.status);
			if (norm === "offline") continue;
			topLevel.push(a);
		}
		const usedVoices = new Set<string>();
		const agents = await Promise.all(
			topLevel.map(async (a) => {
				const mapped = this.mapAgent(a, usedVoices);
				const liveSubs = activeSubsByParent.get(a.id) ?? [];
				const eventSubs = mapped.subagents ?? [];
				if (liveSubs.length > 0 || eventSubs.length > 0) {
					const merged: OfficeSubagentItem[] = [];
					const seen = new Set<string>();
					for (const item of [...liveSubs, ...eventSubs]) {
						if (seen.has(item.id)) continue;
						seen.add(item.id);
						merged.push(item);
						if (merged.length >= 6) break;
					}
					mapped.subagentsRunning = Math.max(mapped.subagentsRunning, liveSubs.length, merged.length);
					mapped.subagents = merged;
				}
				const board = await this.artifacts.resolveForAgent(a.id, a.cwd, a.activity);
				if (board) mapped.workBoard = board;
				return mapped;
			}),
		);
		const projectMedia: Record<string, WorkMediaItem[]> = {};
		const seenByProject = new Map<string, Set<string>>();
		const pushUniqueMedia = (pid: string, img: WorkMediaItem) => {
			const existing = projectMedia[pid] ?? [];
			if (existing.length >= 6) return;
			const key = (img.caption || img.title || img.url).toLowerCase();
			let seen = seenByProject.get(pid);
			if (!seen) {
				seen = new Set<string>();
				seenByProject.set(pid, seen);
			}
			if (seen.has(key)) return;
			seen.add(key);
			existing.push(img);
			projectMedia[pid] = existing;
		};
		const projectKey = (name: string) =>
			name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "general";
		const artByProject = new Map<string, { cwd: string; agentId: string }>();
		for (const a of agents) {
			const pid = projectKey(a.project);
			if (a.cwd && !artByProject.has(pid)) artByProject.set(pid, { cwd: a.cwd, agentId: a.id });
			// Only include explicitly pushed workBoard images here (never unscored scanRecentMedia fallback)
			const pushedImgs = (this.artifacts.getPushed(a.id)?.media ?? []).filter((m) => m.kind === "image");
			for (const img of pushedImgs) pushUniqueMedia(pid, img);
		}
		await Promise.all(
			[...artByProject.entries()].map(async ([pid, info]) => {
				if ((projectMedia[pid]?.length ?? 0) >= 3) return;
				const scanned = await this.artifacts.resolveProjectArt(info.cwd, info.agentId);
				for (const img of scanned) pushUniqueMedia(pid, img);
			}),
		);
		const conferenceScreens: Record<string, ConferenceScreenContent> = Object.fromEntries(
			this.conferenceScreens.entries(),
		);
		await Promise.all(
			agents.map(async (a) => {
				if (!a.cwd || conferenceScreens[a.id]) return;
				const scanned = await scanConferenceScreenFile(a.cwd, a.id);
				if (scanned) conferenceScreens[a.id] = scanned;
			}),
		);
		return {
			machine: this.ctx.machine,
			machineId: this.ctx.machineId,
			version: this.ctx.version,
			agents,
			messages: [...this.messages],
			bossFolders: [...this.bossFolders.values()].sort((a, b) => b.deliveredAt - a.deliveredAt),
			handoffs: this.getActiveHandoffs(),
			projectMedia,
			conferenceScreens,
			peers: this.listPeers(),
			meeting: this.meeting,
			layout: this.layout,
			voice: this.voice.capabilities(),
			updatedAt: Date.now(),
		};
	}
}
