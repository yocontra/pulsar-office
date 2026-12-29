import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { definePlugin, WEB_EXTENSION } from "pulsar/plugin";
import type {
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
			ctx.pulsar.on("agent:turn", (ev) => {
				ctx.http.emit("turn", ev);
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
			ctx.pulsar.on("approval", (ev) => {
				ctx.http.emit("approval", ev);
			}),
		);
		unsubs.push(
			ctx.pulsar.on("subagents", (raw) => {
				const ev = raw as { agentId?: string; counts?: { running?: number } };
				if (ev?.agentId) {
					store.setSubagentCount(ev.agentId, ev.counts?.running ?? 0);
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
					const msg: OfficeMessageEvent = {
						id: m.id,
						fromId: m.from ?? "operator",
						fromName: m.fromName ?? (m.from === "operator" ? "Operator" : "Agent"),
						toIds: Array.isArray(ev.recipients) ? ev.recipients : [],
						toLabel: m.to ?? "",
						body: typeof m.body === "string" ? m.body.slice(0, 280) : "",
						priority: m.priority ?? "normal",
						at: m.at ?? m.createdAt ?? Date.now(),
						kind: m.from === "operator" ? "operator" : "agent",
					};
					store.pushMessage(msg);
					ctx.http.emit("office-message", msg);
				}
			}),
		);

		// Plugin REST API (`/api/plugins/office/*`).
		ctx.http.get("/state", async () => Response.json(await store.snapshot()));

		ctx.http.post("/artifacts", async (req) => {
			const body = (await req.json()) as { agentId?: string; board?: unknown } & Record<string, unknown>;
			const agentId = typeof body?.agentId === "string" ? body.agentId : "";
			if (!agentId) {
				return Response.json(
					{ error: { code: "bad_request", message: "agentId is required" } },
					{ status: 400 },
				);
			}
			const saved = artifacts.setPushed(agentId, body.board ?? body);
			if (!saved) {
				return Response.json(
					{ error: { code: "bad_request", message: "invalid artifact payload" } },
					{ status: 400 },
				);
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
			const body = (await req.json()) as OfficeLayoutData;
			const saved = await store.saveLayout(body);
			return Response.json(saved);
		});

		ctx.http.post("/talk", async (req) => {
			const body = (await req.json()) as TalkRequest;
			if (!body?.agentId || typeof body.body !== "string" || !body.body.trim()) {
				return Response.json(
					{ error: { code: "bad_request", message: "agentId and body are required" } },
					{ status: 400 },
				);
			}
			const res = await ctx.pulsar.send({
				to: `agent:${body.agentId}`,
				body: body.body.trim(),
				priority: body.priority ?? "normal",
				expectReply: true,
			});
			return Response.json(res);
		});

		ctx.http.post("/spawn", async (req) => {
			const body = (await req.json()) as SpawnDeskRequest;
			if (!body?.cwd || typeof body.cwd !== "string") {
				return Response.json(
					{ error: { code: "bad_request", message: "cwd is required" } },
					{ status: 400 },
				);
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
			const body = (await req.json()) as { agentId?: string };
			if (!body?.agentId) {
				return Response.json(
					{ error: { code: "bad_request", message: "agentId is required" } },
					{ status: 400 },
				);
			}
			const res = await ctx.pulsar.agents.stop(body.agentId);
			return Response.json(res);
		});

		ctx.http.post("/tts", async (req) => {
			const body = (await req.json()) as TtsRequest;
			if (!body?.text || typeof body.text !== "string") {
				return Response.json(
					{ error: { code: "bad_request", message: "text is required" } },
					{ status: 400 },
				);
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
				return Response.json(
					{ error: { code: "bad_request", message: "empty audio body" } },
					{ status: 400 },
				);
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
			immutablePrefixes: ["/assets/"],
			csp: {
				scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
				workerSrc: ["'self'", "blob:"],
				connectSrc: ["'self'", "blob:", "data:"],
				mediaSrc: ["'self'", "blob:", "data:"],
				imgSrc: ["'self'", "data:", "blob:"],
				frameSrc: ["'self'"],
				styleSrc: ["'self'", "'unsafe-inline'"],
				baseUri: "'self'",
			},
		});

		// Also contribute a view tab to the built-in Pulsar Web UI.
		ctx.contribute(WEB_EXTENSION, {
			views: [
				{
					id: "office",
					title: "3D Office",
					icon: "building",
					order: 25,
					iframeUrl: "/p/office/",
				},
			],
		});

		return () => {
			for (const off of unsubs) off();
		};
	},

	commands: [officeCommand],
});
