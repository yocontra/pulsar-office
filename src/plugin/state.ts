import type { PluginAgentSummary, PluginContext } from "pulsar/plugin";
import type {
	OfficeAgent,
	OfficeAgentStatus,
	OfficeAttention,
	OfficeLayoutData,
	OfficeMessageEvent,
	OfficePluginConfig,
	OfficeStateSnapshot,
} from "../shared/types.ts";
import type { VoiceEngine } from "./voice.ts";

const MAX_RECENT_MESSAGES = 60;
const AVATAR_COUNT = 4;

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

export class OfficeStateStore {
	private readonly attention = new Map<string, OfficeAttention>();
	private readonly subagents = new Map<string, number>();
	private readonly messages: OfficeMessageEvent[] = [];
	private layout: OfficeLayoutData = { desks: {} };
	private readonly ctx: PluginContext<OfficePluginConfig>;
	private readonly voice: VoiceEngine;

	constructor(ctx: PluginContext<OfficePluginConfig>, voice: VoiceEngine) {
		this.ctx = ctx;
		this.voice = voice;
	}

	async loadLayout(): Promise<OfficeLayoutData> {
		this.layout = await this.ctx.storage.readJson<OfficeLayoutData>("layout.json", {
			desks: {},
		});
		if (!this.layout || typeof this.layout !== "object" || !this.layout.desks) {
			this.layout = { desks: {} };
		}
		return this.layout;
	}

	async saveLayout(next: OfficeLayoutData): Promise<OfficeLayoutData> {
		const clean: OfficeLayoutData = {
			desks: {},
			...(Array.isArray(next.roomOrder)
				? { roomOrder: next.roomOrder.filter((s) => typeof s === "string").slice(0, 64) }
				: {}),
		};
		if (next.desks && typeof next.desks === "object") {
			for (const [k, v] of Object.entries(next.desks)) {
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
		if (needsYou) this.attention.set(agentId, needsYou);
		else this.attention.delete(agentId);
	}

	setSubagentCount(agentId: string, running: number): void {
		if (running > 0) this.subagents.set(agentId, running);
		else this.subagents.delete(agentId);
	}

	pushMessage(ev: OfficeMessageEvent): void {
		this.messages.push(ev);
		if (this.messages.length > MAX_RECENT_MESSAGES) {
			this.messages.splice(0, this.messages.length - MAX_RECENT_MESSAGES);
		}
	}

	private mapAgent(a: PluginAgentSummary): OfficeAgent {
		const h = hashString(a.id || a.name);
		const voices = this.voice.capabilities().voices;
		const avatarIndex = h % AVATAR_COUNT;
		// Match voice gender roughly to avatar index (0/2 male, 1/3 female)
		const wantFemale = avatarIndex % 2 === 1;
		const matchingVoices = voices.filter((v) =>
			wantFemale ? v.gender === "female" : v.gender === "male",
		);
		const pool = matchingVoices.length > 0 ? matchingVoices : voices;
		const voiceId = pool[h % Math.max(1, pool.length)]?.id ?? "Daniel";
		const att = this.attention.get(a.id) ?? null;
		const status: OfficeAgentStatus = att ? "needs-you" : normalizeStatus(a.status);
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
			avatarIndex,
			voiceId,
			...(this.layout.desks[a.id] ? { deskKey: this.layout.desks[a.id] } : {}),
		};
	}

	snapshot(): OfficeStateSnapshot {
		const list = this.ctx.pulsar.agents.list("*", false);
		return {
			machine: this.ctx.machine,
			machineId: this.ctx.machineId,
			version: this.ctx.version,
			agents: list.map((a) => this.mapAgent(a)),
			messages: [...this.messages],
			layout: this.layout,
			voice: this.voice.capabilities(),
			updatedAt: Date.now(),
		};
	}
}
