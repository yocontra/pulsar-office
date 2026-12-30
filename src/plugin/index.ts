import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { definePlugin, MESH_EXTENSION, MESH_SERVICE, WEB_EXTENSION, type MeshServiceApi } from "pulsar/plugin";
import type {
	OfficeHumanPeer,
	OfficeLayoutData,
	OfficeMessageEvent,
	OfficePluginConfig,
	SpawnDeskRequest,
	TalkRequest,
	TtsRequest,
} from "../shared/types.ts";
import { ArtifactStore, serveConfinedMedia } from "./artifacts.ts";
import { officeCommand } from "./cli.ts";
import { OfficeStateStore } from "./state.ts";
import { VoiceEngine } from "./voice.ts";

function findWebDir(): string {
	for (const rel of ["./web", "../web", "../../dist/web"]) {
		const dir = fileURLToPath(new URL(rel, import.meta.url));
		if (existsSync(`${dir}/index.html`)) return dir;
	}
	return fileURLToPath(new URL("./web", import.meta.url));
}

export default definePlugin<OfficePluginConfig>({
	id: "office",
	name: "Pulsar Office",
	version: "0.1.0",
	description:
		"Hyper-realistic Severance-inspired 3D office game for managing Pulsar agents with spatial audio, voice chat, and live CRT contexts.",

	async daemon(ctx) {
		const voice = new VoiceEngine(ctx.config);
		const artifacts = new ArtifactStore();
		const store = new OfficeStateStore(ctx, voice, artifacts);
		await store.loadLayout();

		// Forward core Pulsar events to `/api/plugins/office/events` SSE stream.
		const unsubs: Array<() => void> = [];
		let meshService: MeshServiceApi | null = null;
		unsubs.push(
			ctx.use(MESH_SERVICE, (impl) => {
				meshService = impl;
				return () => {
					if (meshService === impl) meshService = null;
				};
			}),
		);
		const lastReplyEmit = new Map<string, { text: string; at: number }>();
		const lastMeetingEmit = new Map<string, { text: string; at: number }>();
		const recentlyTalkedTo = new Map<string, number>();

		const emitAgentReply = (agentId: string, rawText: string, at: number) => {
			const concise = rawText.replace(/\s+/g, " ").trim().slice(0, 280);
			if (!concise) return;
			const prev = lastReplyEmit.get(agentId);
			if (prev && prev.text === concise && at - prev.at < 4000) return;
			lastReplyEmit.set(agentId, { text: concise, at });
			ctx.http.emit("agent-reply", { agentId, text: concise, at });
		};

		const recordMeetingTurn = (agentId: string, rawText: string, at: number) => {
			const mtg = store.getMeeting();
			if (!mtg?.active || !mtg.participantIds.includes(agentId)) return;
			const concise = rawText.replace(/\s+/g, " ").trim().slice(0, 280);
			if (!concise) return;
			const prev = lastMeetingEmit.get(agentId);
			if (prev && prev.text === concise && at - prev.at < 4000) return;
			lastMeetingEmit.set(agentId, { text: concise, at });
			const speaker = ctx.pulsar.agents.get(agentId);
			const updated = store.appendMeetingMessage({
				speakerId: agentId,
				speakerName: speaker?.name ?? agentId,
				body: concise,
			});
			// Relay back-and-forth to other meeting participants up to maxAutoRounds
			if (updated && updated.round < updated.maxAutoRounds && !updated.interruptedByOperator) {
				for (const pid of updated.participantIds) {
					if (pid === agentId) continue;
					recentlyTalkedTo.set(pid, at);
					void ctx.pulsar.send({
						to: `agent:${pid}`,
						body: `[CONFERENCE MEETING · ${updated.projectName}] ${speaker?.name ?? agentId} said: "${concise}". Respond briefly (1-2 sentences) if you have a point or follow-up.`,
						priority: "normal",
					}).catch(() => {});
				}
			}
		};

		unsubs.push(
			ctx.pulsar.on("agent", (ev) => {
				ctx.http.emit("agent", ev);
			}),
		);
		unsubs.push(
			ctx.pulsar.on("agent:status", (raw) => {
				const ev = raw as { agentId?: string; from?: string; to?: string; at?: number };
				if (ev?.agentId && ev.from && ev.to) {
					store.recordStatusTransition(ev.agentId, ev.from, ev.to, ev.at ?? Date.now());
				}
				ctx.http.emit("status", ev);
			}),
		);
		unsubs.push(
			ctx.pulsar.on("agent:turn", (raw) => {
				ctx.http.emit("turn", raw);
				// Emit concise spoken reply event when turn payload carries assistant text
				const ev = raw as {
					agentId?: string;
					text?: string;
					summary?: string | { text?: string; error?: string };
					message?: { text?: string; body?: string };
					at?: number;
				};
				const rawText = [
					typeof ev?.summary === "string" ? ev.summary : ev?.summary?.text,
					typeof ev?.summary === "object" && ev?.summary ? ev.summary.error : undefined,
					ev?.text,
					ev?.message?.text,
					ev?.message?.body,
				].find((v): v is string => typeof v === "string" && v.trim().length > 0);
				const text = (rawText ?? "").trim();
				if (ev?.agentId && text) {
					const concise = text.replace(/\s+/g, " ").slice(0, 280);
					const at = ev.at ?? Date.now();
					emitAgentReply(ev.agentId, concise, at);
					recordMeetingTurn(ev.agentId, concise, at);
				}
			}),
		);
		unsubs.push(
			ctx.pulsar.on("attention", (raw) => {
				const ev = raw as {
					agentId?: string;
					needsYou?: { reason: "approval" | "asked" | "terminal"; since: number; detail: string | null } | null;
				};
				if (ev?.agentId) {
					store.setAttention(ev.agentId, ev.needsYou ?? null);
				}
				ctx.http.emit("attention", ev);
			}),
		);
		unsubs.push(
			ctx.pulsar.on("approval", (raw) => {
				const ev = raw as {
					agentId?: string;
					requestId?: string;
					id?: string;
					tool?: string;
					resolved?: boolean;
					status?: string;
				};
				if (ev?.agentId) {
					const done = Boolean(ev.resolved || ev.status === "resolved" || ev.status === "decided");
					store.setApprovalMeta(ev.agentId, done ? null : (ev.requestId ?? ev.id ?? null), ev.tool);
				}
				ctx.http.emit("approval", raw);
			}),
		);
		unsubs.push(
			ctx.pulsar.on("subagents", (raw) => {
				const ev = raw as {
					agentId?: string;
					counts?: { running?: number };
					items?: Array<{ id?: string; role?: string; label?: string; description?: string; status?: string }>;
				};
				if (ev?.agentId) {
					const items = Array.isArray(ev.items)
						? ev.items
								.filter((it) => it && typeof it.id === "string")
								.map((it) => ({
									id: it.id!,
									role: (it.role || "subagent").slice(0, 32),
									label: (it.label || it.description || it.role || "Task").slice(0, 60),
									status: it.status === "done" ? ("done" as const) : it.status === "idle" ? ("idle" as const) : ("running" as const),
								}))
						: undefined;
					store.setSubagentCount(ev.agentId, ev.counts?.running ?? 0, items);
				}
				ctx.http.emit("subagents", ev);
			}),
		);
		unsubs.push(
			ctx.pulsar.on("launch", (ev) => {
				ctx.http.emit("launch", ev);
			}),
		);
		unsubs.push(
			ctx.pulsar.on("message", (raw) => {
				const ev = raw as {
					message?: {
						id?: string;
						from?: string;
						fromId?: string;
						fromName?: string;
						to?: string;
						body?: string;
						priority?: "urgent" | "normal" | "fyi";
						at?: number;
						createdAt?: number;
					};
					recipients?: string[];
				};
				const m = ev?.message;
				if (m?.id) {
					const fromId = (m.fromId ?? m.from ?? "operator").trim();
					const isOperator = fromId === "operator" || fromId.startsWith("user:");
					const msgAt = m.at ?? m.createdAt ?? Date.now();
					const msg: OfficeMessageEvent = {
						id: m.id,
						fromId,
						fromName: m.fromName ?? (isOperator ? "Operator" : ctx.pulsar.agents.get(fromId)?.name ?? fromId),
						toIds: Array.isArray(ev.recipients) ? ev.recipients : [],
						toLabel: m.to ?? "",
						body: typeof m.body === "string" ? m.body.slice(0, 280) : "",
						priority: m.priority ?? "normal",
						at: msgAt,
						kind: isOperator ? "operator" : "agent",
					};
					store.pushMessage(msg);
					ctx.http.emit("office-message", msg);
					if (!isOperator && typeof m.body === "string" && m.body.trim()) {
						const toStr = (m.to ?? "").toLowerCase();
						const recipients = Array.isArray(ev.recipients) ? ev.recipients : [];
						const talkedAt = recentlyTalkedTo.get(fromId) ?? 0;
						const activeMtg = store.getMeeting();
						const inMeeting = Boolean(activeMtg?.active && activeMtg.participantIds.includes(fromId));
						const toOperator =
							toStr.includes("operator") ||
							recipients.includes("operator") ||
							msgAt - talkedAt < 180_000 ||
							inMeeting;
						if (toOperator) {
							emitAgentReply(fromId, m.body, msgAt);
						}
						if (inMeeting) {
							recordMeetingTurn(fromId, m.body, msgAt);
						}
					}
				}
			}),
		);

		const safeJson = async <T>(req: Request): Promise<T | null> => {
			try {
				const parsed = await req.json();
				return parsed && typeof parsed === "object" ? (parsed as T) : null;
			} catch {
				return null;
			}
		};
		const badRequest = (message: string) =>
			Response.json({ error: { code: "bad_request", message } }, { status: 400 });

		// Plugin REST API (`/api/plugins/office/*`).
		ctx.http.get("/state", async () => Response.json(await store.snapshot()));

		ctx.http.post("/artifacts", async (req) => {
			const body = await safeJson<{ agentId?: string; board?: unknown } & Record<string, unknown>>(req);
			const agentId = typeof body?.agentId === "string" ? body.agentId : "";
			if (!body || !agentId) {
				return badRequest("agentId is required");
			}
			const saved = artifacts.setPushed(agentId, body.board ?? body);
			if (!saved) {
				return badRequest("invalid artifact payload");
			}
			ctx.http.emit("artifact", saved);
			return Response.json(saved);
		});

		ctx.http.get("/media", async (req) => {
			const u = new URL(req.url);
			const agentId = u.searchParams.get("agentId") ?? "";
			const relPath = u.searchParams.get("path") ?? "";
			const agent = ctx.pulsar.agents.get(agentId);
			if (!agent?.cwd) {
				return new Response("agent workspace not found", { status: 404 });
			}
			return serveConfinedMedia(req, agent.cwd, relPath);
		});

		// Allow any agent to publish live visual artifacts directly over Pulsar RPC
		unsubs.push(
			ctx.rpc.handle(
				"report_artifact",
				(params, rctx) => {
					const agentId =
						(typeof params.agentId === "string" && params.agentId) ||
						(rctx.principal.kind === "agent" ? rctx.principal.agentId : "");
					if (!agentId) throw new Error("agentId is required");
					const saved = artifacts.setPushed(agentId, params.board ?? params);
					if (!saved) throw new Error("invalid artifact payload");
					ctx.http.emit("artifact", saved);
					return saved;
				},
				{ access: "any" },
			),
		);

		ctx.http.get("/voices", () => Response.json(voice.capabilities()));

		ctx.http.post("/layout", async (req) => {
			const body = await safeJson<OfficeLayoutData>(req);
			if (!body) {
				return badRequest("invalid JSON body");
			}
			const saved = await store.saveLayout(body);
			return Response.json(saved);
		});

		ctx.http.post("/talk", async (req) => {
			const body = await safeJson<TalkRequest>(req);
			if (!body || typeof body.body !== "string" || !body.body.trim()) {
				return badRequest("body is required");
			}
			const scope = body.scope ?? "agent";
			if (scope === "all") {
				const res = await ctx.pulsar.send({
					to: "*",
					body: body.body.trim(),
					priority: body.priority ?? "normal",
				});
				return Response.json(res);
			}
			if (scope === "project" && body.project) {
				const target = body.project.trim();
				const matching = ctx.pulsar.agents
					.list("*", false)
					.filter((a) => (a.project || "").toLowerCase() === target.toLowerCase() || (a.cwd || "").toLowerCase().endsWith(`/${target.toLowerCase()}`));
				const results = await Promise.all(
					matching.map((a) =>
						ctx.pulsar.send({
							to: `agent:${a.id}`,
							body: body.body.trim(),
							priority: body.priority ?? "normal",
						}),
					),
				);
				return Response.json({ count: results.length, results });
			}
			if (!body.agentId) {
				return badRequest("agentId is required for agent scope");
			}
			recentlyTalkedTo.set(body.agentId, Date.now());
			const res = await ctx.pulsar.send({
				to: `agent:${body.agentId}`,
				body: body.body.trim(),
				priority: body.priority ?? "urgent",
				expectReply: true,
			});
			return Response.json(res);
		});

		ctx.http.post("/boss-folders/dismiss", async (req) => {
			const body = await safeJson<{ agentId?: string }>(req);
			if (!body?.agentId) {
				return badRequest("agentId is required");
			}
			return Response.json({ dismissed: store.dismissBossFolder(body.agentId) });
		});

		ctx.http.post("/meeting/start", async (req) => {
			const body = await safeJson<{ projectId?: string; projectName?: string; agenda?: string; participantIds?: string[] }>(req);
			if (!body) {
				return badRequest("invalid JSON body");
			}
			const projectId = (body.projectId ?? "").trim();
			const projectName = (body.projectName ?? projectId).trim() || "PROJECT";
			const rawParticipants = Array.isArray(body.participantIds)
				? body.participantIds.filter((s) => typeof s === "string" && s.length > 0)
				: ctx.pulsar.agents
						.list("*", false)
						.filter((a) => (a.project || "").toLowerCase().replace(/[^a-z0-9]+/g, "-") === projectId.toLowerCase())
						.map((a) => a.id);
			const participants = [...new Set(rawParticipants)];
			if (participants.length === 0) {
				return badRequest("no agents found for project");
			}
			const agenda = (body?.agenda ?? "").trim() || `Sync on ${projectName}`;
			const mtg = store.startMeeting(projectId, projectName, agenda, participants);
			const now = Date.now();
			const names = participants.map((id) => ctx.pulsar.agents.get(id)?.name ?? id).join(", ");
			await Promise.all(
				participants.map((id) => {
					recentlyTalkedTo.set(id, now);
					return ctx.pulsar.send({
						to: `agent:${id}`,
						body: `[CONFERENCE MEETING · ${projectName}] You were called to the Conference Room with ${names}. Agenda: "${agenda}". Reply concisely in 1-2 sentences so the team can discuss back and forth.`,
						priority: "urgent",
						expectReply: true,
					}).catch(() => {});
				}),
			);
			return Response.json(mtg);
		});

		ctx.http.post("/meeting/speak", async (req) => {
			const body = await safeJson<{ text?: string; interrupted?: boolean }>(req);
			const text = (body?.text ?? "").trim();
			if (!text) {
				return badRequest("text is required");
			}
			const updated = store.appendMeetingMessage(
				{ speakerId: "operator", speakerName: "Manager", body: text },
				{ interrupted: Boolean(body?.interrupted) },
			);
			if (!updated) {
				return Response.json({ error: { code: "not_found", message: "no active meeting" } }, { status: 404 });
			}
			const tag = body?.interrupted ? "OPERATOR INTERRUPTED" : "MANAGER";
			const now = Date.now();
			await Promise.all(
				updated.participantIds.map((id) => {
					recentlyTalkedTo.set(id, now);
					return ctx.pulsar.send({
						to: `agent:${id}`,
						body: `[CONFERENCE MEETING · ${updated.projectName} · ${tag}] "${text}". Respond briefly (1-2 sentences).`,
						priority: "urgent",
						expectReply: true,
					}).catch(() => {});
				}),
			);
			return Response.json(updated);
		});

		ctx.http.post("/conference-screen", async (req) => {
			const body = await safeJson<Record<string, unknown>>(req);
			if (!body) return badRequest("invalid JSON body");
			const saved = store.setConferenceScreen(body);
			if (!saved) return badRequest("roomKey and title are required");
			return Response.json(saved);
		});

		ctx.http.post("/presence", async (req, rctx) => {
			const body = await safeJson<Partial<OfficeHumanPeer>>(req);
			if (!body || typeof body.peerId !== "string" || !body.peerId.trim()) {
				return badRequest("peerId is required");
			}
			const humanName =
				rctx.principal.kind === "human"
					? rctx.principal.name || rctx.principal.login
					: undefined;
			const peer = store.upsertPeer({
				peerId: body.peerId,
				name: body.name || humanName || ctx.machine || "Operator",
				login: rctx.principal.kind === "human" ? rctx.principal.login : body.login,
				machine: ctx.machine,
				avatarIndex: typeof body.avatarIndex === "number" ? body.avatarIndex : 0,
				x: typeof body.x === "number" ? body.x : 0,
				y: typeof body.y === "number" ? body.y : 1.68,
				z: typeof body.z === "number" ? body.z : 0,
				yaw: typeof body.yaw === "number" ? body.yaw : 0,
				pitch: typeof body.pitch === "number" ? body.pitch : 0,
				speed: typeof body.speed === "number" ? body.speed : 0,
				weapon: body.weapon ?? null,
				speaking: Boolean(body.speaking),
				updatedAt: Date.now(),
			});
			ctx.http.emit("presence", { kind: "upsert", peer });
			if (meshService) {
				void meshService.broadcastPeer("office", "presence", { peer }).catch(() => {});
			}
			return Response.json({ ok: true, peers: store.listPeers() });
		});

		ctx.http.post("/presence/leave", async (req) => {
			const body = await safeJson<{ peerId?: string }>(req);
			if (!body?.peerId) return badRequest("peerId is required");
			store.removePeer(body.peerId);
			ctx.http.emit("presence", { kind: "leave", peerId: body.peerId });
			if (meshService) {
				void meshService.broadcastPeer("office", "leave", { peerId: body.peerId }).catch(() => {});
			}
			return Response.json({ ok: true });
		});

		// Real-time mesh relay so humans connected to peer daemons see each other immediately
		ctx.contribute(MESH_EXTENSION, {
			features: ["office-multiplayer"],
			actions: {
				presence: (params) => {
					const raw = (params as { peer?: OfficeHumanPeer })?.peer;
					if (!raw || typeof raw.peerId !== "string") return { ok: false };
					const peer = store.upsertPeer(raw);
					ctx.http.emit("presence", { kind: "upsert", peer });
					return { ok: true };
				},
				leave: (params) => {
					const peerId = (params as { peerId?: string })?.peerId;
					if (typeof peerId !== "string") return { ok: false };
					store.removePeer(peerId);
					ctx.http.emit("presence", { kind: "leave", peerId });
					return { ok: true };
				},
			},
		});

		ctx.http.post("/meeting/end", async () => {
			const ended = store.endMeeting();
			if (ended) {
				await Promise.all(
					ended.participantIds.map((id) =>
						ctx.pulsar.send({
							to: `agent:${id}`,
							body: `[CONFERENCE MEETING · ${ended.projectName}] Meeting adjourned. Return to your desk work.`,
							priority: "fyi",
						}).catch(() => {}),
					),
				);
			}
			return Response.json({ ok: true, ended });
		});

		ctx.http.post("/spawn", async (req) => {
			const body = await safeJson<SpawnDeskRequest>(req);
			if (!body?.cwd || typeof body.cwd !== "string") {
				return badRequest("cwd is required");
			}
			const res = await ctx.pulsar.agents.spawn({
				cwd: body.cwd,
				...(body.harness ? { harness: body.harness } : {}),
				...(body.name ? { name: body.name } : {}),
				...(body.branch ? { branch: body.branch } : {}),
				...(body.worktree !== undefined ? { worktree: body.worktree } : {}),
				...(body.prompt ? { prompt: body.prompt } : {}),
				...(body.model ? { model: body.model } : {}),
			});
			return Response.json(res);
		});

		ctx.http.post("/kill", async (req) => {
			const body = await safeJson<{ agentId?: string }>(req);
			if (!body?.agentId) {
				return badRequest("agentId is required");
			}
			const res = await ctx.pulsar.agents.stop(body.agentId);
			return Response.json(res);
		});

		ctx.http.post("/tts", async (req) => {
			const body = await safeJson<TtsRequest>(req);
			if (!body?.text || typeof body.text !== "string") {
				return badRequest("text is required");
			}
			const out = await voice.synthesize(body.text, body.voiceId, body.speed);
			if (!out.ok) {
				return Response.json(
					{ fallback: out.fallback, reason: out.reason },
					{ status: 501 },
				);
			}
			return new Response(out.audio.slice().buffer as ArrayBuffer, {
				status: 200,
				headers: {
					"Content-Type": out.contentType,
					"X-Pulsar-Voice-Provider": out.provider,
					"X-Pulsar-Voice-Cached": out.cached ? "1" : "0",
					"Cache-Control": "private, max-age=300",
				},
			});
		});

		ctx.http.post("/stt", async (req) => {
			const ct = req.headers.get("content-type") ?? "audio/webm";
			const bytes = new Uint8Array(await req.arrayBuffer());
			if (bytes.byteLength === 0) {
				return badRequest("empty audio body");
			}
			const out = await voice.transcribe(bytes, ct);
			if (out.fallback) {
				return Response.json(out, { status: 501 });
			}
			return Response.json(out);
		});

		// Standalone 3D UI mount at `/p/office/` (and eligible for `/` via `pulsar plugin ui office`).
		const webDir = findWebDir();
		ctx.http.ui({
			dir: webDir,
			spa: true,
			title: "Pulsar Office",
			rootCandidate: true,
			allowTeam: true,
			immutablePrefixes: ["/assets/"],
			csp: {
				scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
				workerSrc: ["'self'", "blob:"],
				connectSrc: [
					"'self'",
					"blob:",
					"data:",
					"https://huggingface.co",
					"https://*.huggingface.co",
					"https://*.hf.co",
				],
				mediaSrc: ["'self'", "blob:", "data:"],
				imgSrc: ["'self'", "data:", "blob:"],
				frameSrc: ["'self'"],
				styleSrc: ["'self'", "'unsafe-inline'"],
				baseUri: "'self'",
			},
		});

		// Also contribute a full-screen view entry to the built-in Pulsar Web UI (desktop & mobile).
		ctx.contribute(WEB_EXTENSION, {
			views: [
				{
					id: "office",
					title: "3D Office",
					icon: "building",
					order: 25,
					iframeUrl: "/p/office/",
					// Keep compatible with pulsar@2.9.1 types until peer SDK declarations bump.
					...({ fullscreen: true } as Record<string, boolean>),
				},
			],
		});

		return () => {
			for (const off of unsubs) off();
		};
	},

	commands: [officeCommand],
});
