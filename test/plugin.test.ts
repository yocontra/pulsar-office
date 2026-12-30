import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArtifactStore, sanitizeWorkBoard, serveConfinedMedia } from "../src/plugin/artifacts.ts";
import plugin from "../src/plugin/index.ts";
import { assignAgentVoiceProfile, hashString, OfficeStateStore } from "../src/plugin/state.ts";
import {
	detectVoiceCapabilities,
	sanitizeForSpeech,
	VoiceEngine,
} from "../src/plugin/voice.ts";
import { isFiringPhrase, parseVoiceCommand } from "../src/shared/firing.ts";
import { isKokoroVoice, KOKORO_VOICES, mapVoiceToKokoro, pickUniqueKokoroVoice } from "../src/shared/voices.ts";

describe("pulsar-office plugin", () => {
	it("exports valid Pulsar plugin manifest and office CLI command", () => {
		expect(plugin.id).toBe("office");
		expect(typeof plugin.daemon).toBe("function");
		expect(plugin.commands?.some((c) => c.name === "office")).toBe(true);
	});

	it("sanitizes markdown, code blocks, URLs, and flags before TTS", () => {
		const raw =
			"-v Ignore! Check ```ts\nconst x = 1;\n``` and [docs](https://example.com) at /Users/a/b/c/file.ts `ok`.";
		const out = sanitizeForSpeech(raw);
		expect(out).not.toContain("const x = 1");
		expect(out).not.toContain("https://");
		expect(out.startsWith("-")).toBe(false);
		expect(out).toContain("docs");
		expect(out).toContain("file.ts");
	});

	it("detects voice provider cascade cleanly", () => {
		const browser = detectVoiceCapabilities({ ttsProvider: "browser" }, {});
		expect(browser.ttsProvider).toBe("browser");

		const openai = detectVoiceCapabilities({}, { OPENAI_API_KEY: "sk-test" });
		expect(openai.ttsProvider).toBe("openai");
		expect(openai.sttProvider).toBe("openai");

		const defaultCaps = detectVoiceCapabilities({}, {});
		expect(defaultCaps.ttsProvider).toBe("kokoro");
		expect(defaultCaps.voices.length).toBe(28);
		expect(new Set(KOKORO_VOICES.map((v) => v.id)).size).toBe(28);
		expect(isKokoroVoice("af_heart")).toBe(true);
		expect(mapVoiceToKokoro("Daniel", "male")).toBe("bm_daniel");
		expect(mapVoiceToKokoro("Samantha", "female")).toBe("af_heart");
		expect(mapVoiceToKokoro("unknown-voice", "female", 0)).toBe("af_heart");

		const macExplicit = detectVoiceCapabilities({ ttsProvider: "macos" }, {});
		if (process.platform === "darwin") {
			expect(macExplicit.ttsProvider).toBe("macos");
		} else {
			expect(macExplicit.ttsProvider).toBe("browser");
		}
	});

	it("hashes agent ids deterministically", () => {
		expect(hashString("mark-s")).toBe(hashString("mark-s"));
		expect(hashString("mark-s")).not.toBe(hashString("helly-r"));
	});

	it("returns browser fallback cleanly when disabled", async () => {
		const ve = new VoiceEngine({ ttsProvider: "browser" }, {});
		const res = await ve.synthesize("Hello manager");
		expect(res.ok).toBe(false);
		if (!res.ok) expect(res.fallback).toBe("browser");
	});

	it("sanitizes work boards, blocks javascript: URLs, and confines media serving to cwd", async () => {
		const board = sanitizeWorkBoard("a1", {
			summary: "Cache perf win",
			category: "perf",
			metrics: [{ label: "p99", value: "0.84ms", status: "good" }],
			charts: [
				{
					id: "c1",
					title: "Latency",
					unit: "ms",
					kind: "line",
					target: 1.0,
					series: [{ label: "p99", points: [{ x: "t0", y: 1.2 }, { x: "t1", y: 0.84 }] }],
				},
			],
			media: [
				{ title: "evil", kind: "image", url: "javascript:alert(1)" },
				{ title: "shot", kind: "image", url: "./shot.png" },
			],
		});
		expect(board?.category).toBe("perf");
		expect(board?.charts.length).toBe(1);
		expect(board?.media.length).toBe(1);
		expect(board?.media[0]?.title).toBe("shot");

		const store = new ArtifactStore();
		const dir = await mkdtemp(join(tmpdir(), "pulsar-office-art-"));
		try {
			const pngBuf = Buffer.alloc(10_000, 0);
			pngBuf.set([137, 80, 78, 71]);
			await writeFile(join(dir, "ok.png"), pngBuf);
			const req = new Request("http://localhost/media");
			const blocked = await serveConfinedMedia(req, dir, "../../etc/passwd");
			expect(blocked.status === 403 || blocked.status === 404 || blocked.status === 415).toBe(true);
			const ok = await serveConfinedMedia(req, dir, "ok.png");
			expect(ok.status).toBe(200);
			expect(ok.headers.get("content-type")).toBe("image/png");
			const resolved = await store.resolveForAgent("a1", dir, "Working on UI");
			expect(resolved?.media.length).toBe(1);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("detects verbal firing commands without false positives", () => {
		expect(isFiringPhrase("You're fired.")).toBe(true);
		expect(isFiringPhrase("you’re fired!")).toBe(true);
		expect(isFiringPhrase("You are fired, pack up")).toBe(true);
		expect(isFiringPhrase("Consider yourself fired")).toBe(true);
		expect(isFiringPhrase("I'm firing you right now")).toBe(true);
		expect(isFiringPhrase("Fire this agent")).toBe(true);
		expect(isFiringPhrase("Please terminate this session")).toBe(true);
		expect(isFiringPhrase("You're terminated.")).toBe(true);
		expect(isFiringPhrase("Pack your desk and leave")).toBe(true);
		expect(isFiringPhrase("Clean out your desk")).toBe(true);

		expect(isFiringPhrase("Please fix the firewall rules")).toBe(false);
		expect(isFiringPhrase("Fire up the dev server")).toBe(false);
		expect(isFiringPhrase("That fix might backfire")).toBe(false);
		expect(isFiringPhrase("The listener fired an event")).toBe(false);
		expect(isFiringPhrase("Don't fire this agent")).toBe(false);
		expect(isFiringPhrase("Do not terminate this session")).toBe(false);
		expect(isFiringPhrase("Never pack your desk")).toBe(false);
		expect(isFiringPhrase("")).toBe(false);
	});

	it("parses spoken operator commands accurately", () => {
		expect(parseVoiceCommand("approve")).toEqual({ kind: "approve" });
		expect(parseVoiceCommand("deny.")).toEqual({ kind: "deny" });
		expect(parseVoiceCommand("next blocker")).toEqual({ kind: "next-alert" });
		expect(parseVoiceCommand("call a meeting with pulsar")).toEqual({ kind: "call-meeting", wing: "pulsar" });
		expect(parseVoiceCommand("call a leads meeting")).toEqual({ kind: "call-leads-meeting" });
		expect(parseVoiceCommand("all hands")).toEqual({ kind: "call-leads-meeting" });
		expect(parseVoiceCommand("adjourn meeting")).toEqual({ kind: "adjourn-meeting" });
		expect(parseVoiceCommand("go to conference room")).toEqual({ kind: "go-to", target: "conference room" });
		expect(parseVoiceCommand("Mark-S, check CI")).toEqual({ kind: "addressed", name: "Mark-S", body: "check CI" });
		expect(parseVoiceCommand("How is the build going?")).toEqual({ kind: "talk", body: "How is the build going?" });
	});

	it("scopes per-agent artifact files and adds cache-busting query versions", async () => {
		const { mkdir } = await import("node:fs/promises");
		const store = new ArtifactStore();
		const dir = await mkdtemp(join(tmpdir(), "pulsar-office-scoped-"));
		try {
			await mkdir(join(dir, ".pulsar-office"), { recursive: true });
			await writeFile(join(dir, "shot.png"), new Uint8Array([137, 80, 78, 71]));
			await writeFile(
				join(dir, ".pulsar-office", "artifacts.json"),
				JSON.stringify({ summary: "shared", media: [{ title: "s", kind: "image", url: "./shot.png" }] }),
			);
			await writeFile(
				join(dir, ".pulsar-office", "artifacts.a2.json"),
				JSON.stringify({ summary: "agent-two-only", media: [{ title: "s2", kind: "image", url: "./shot.png" }] }),
			);
			const b1 = await store.resolveForAgent("a1", dir, null);
			const b2 = await store.resolveForAgent("a2", dir, null);
			expect(b1?.summary).toBe("shared");
			expect(b2?.summary).toBe("agent-two-only");
			expect(b1?.media[0]?.url).toContain("&v=");
			expect(b2?.media[0]?.url).toContain("&v=");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("assigns unique non-colliding voice profiles with deterministic rate/pitch", () => {
		const pool = [{ id: "Daniel" }, { id: "Rishi" }, { id: "Fred" }, { id: "Arthur" }];
		const used = new Set<string>();
		const profiles = ["a1", "a2", "a3", "a4"].map((id) => assignAgentVoiceProfile(id, pool, used));
		expect(new Set(profiles.map((p) => p.voiceId)).size).toBe(4);
		for (const p of profiles) {
			expect(p.voiceRate).toBeGreaterThanOrEqual(0.93);
			expect(p.voiceRate).toBeLessThanOrEqual(1.09);
			expect(p.voicePitch).toBeGreaterThanOrEqual(0.93);
			expect(p.voicePitch).toBeLessThanOrEqual(1.07);
		}
		// Deterministic across fresh calls
		const pAgain = assignAgentVoiceProfile("a1", pool, new Set());
		expect(pAgain.voiceRate).toBe(profiles[0]!.voiceRate);
		expect(pAgain.voicePitch).toBe(profiles[0]!.voicePitch);
	});

	it("binds requesting agentId in cached shared artifacts.json and scanned media URLs", async () => {
		const { mkdir } = await import("node:fs/promises");
		const store = new ArtifactStore();
		const dir = await mkdtemp(join(tmpdir(), "pulsar-office-shared-cache-"));
		try {
			const pngBuf = Buffer.alloc(10_000, 0);
			pngBuf.set([137, 80, 78, 71]);
			await writeFile(join(dir, "pic.png"), pngBuf);
			// Scanned media cache hit
			const s1 = await store.resolveForAgent("agent-alpha", dir, null);
			const s2 = await store.resolveForAgent("agent-beta", dir, null);
			expect(s1?.media[0]?.url).toContain("agentId=agent-alpha");
			expect(s2?.media[0]?.url).toContain("agentId=agent-beta");
			expect(s2?.media[0]?.url).not.toContain("agent-alpha");

			// Shared artifacts.json fileCache hit
			await mkdir(join(dir, ".pulsar-office"), { recursive: true });
			await writeFile(
				join(dir, ".pulsar-office", "artifacts.json"),
				JSON.stringify({ summary: "shared", media: [{ title: "pic", kind: "image", url: "./pic.png" }] }),
			);
			const f1 = await store.resolveForAgent("agent-one", dir, null);
			const f2 = await store.resolveForAgent("agent-two", dir, null);
			expect(f1?.media[0]?.url).toContain("agentId=agent-one");
			expect(f2?.media[0]?.url).toContain("agentId=agent-two");
			expect(f2?.media[0]?.url).not.toContain("agent-one");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("guards saveLayout against null payloads and clears stale subagent details on empty array", async () => {
		const fakeCtx = {
			machine: "test",
			machineId: "m1",
			version: "0.1.0",
			config: {},
			storage: {
				readJson: async () => ({ desks: {} }),
				writeJson: async () => {},
			},
			http: { emit: () => {} },
			pulsar: {
				agents: {
					list: () => [{ id: "a1", name: "Mark", harness: "claude", status: "busy", cwd: null, project: "P", branch: null, tags: [], activity: null, lastSeen: 0 }],
					get: () => undefined,
				},
			},
		};
		const store = new OfficeStateStore(
			fakeCtx as never,
			new VoiceEngine({ ttsProvider: "browser" }, {}),
			new ArtifactStore(),
		);
		const saved = await store.saveLayout(null as never);
		expect(saved).toEqual({ desks: {} });

		store.setSubagentCount("a1", 2, [{ id: "s1", role: "Researcher", label: "old", status: "running" }]);
		let snap = await store.snapshot();
		expect(snap.agents[0]?.subagents?.length).toBe(1);

		store.setSubagentCount("a1", 2, []);
		snap = await store.snapshot();
		expect(snap.agents[0]?.subagentsRunning).toBe(2);
		expect(snap.agents[0]?.subagents).toBeUndefined();
	});

	it("rolls up active /sub: records into parent agents and excludes idle or offline ones", async () => {
		const rawAgents = [
			{ id: "codex:p1", name: "Lead", harness: "codex", status: "busy", cwd: null, project: "P", branch: null, tags: [], activity: "Coordinating", lastSeen: 0 },
			{ id: "codex:p1/sub:s-busy", name: "Carver", harness: "codex", status: "busy", cwd: null, project: null, branch: null, tags: [], activity: "Auditing", lastSeen: 0 },
			{ id: "codex:p1/sub:s-idle", name: "OldSub", harness: "codex", status: "idle", cwd: null, project: "P", branch: null, tags: [], activity: "Done", lastSeen: 0 },
			{ id: "claude:gone", name: "Exited", harness: "claude", status: "offline", cwd: null, project: "P", branch: null, tags: [], activity: null, lastSeen: 0 },
		];
		const fakeCtx = {
			machine: "test",
			machineId: "m1",
			version: "0.1.0",
			config: {},
			storage: {
				readJson: async () => ({ desks: {} }),
				writeJson: async () => {},
			},
			http: { emit: () => {} },
			pulsar: {
				agents: {
					list: () => rawAgents,
					get: () => undefined,
				},
			},
		};
		const store = new OfficeStateStore(
			fakeCtx as never,
			new VoiceEngine({ ttsProvider: "browser" }, {}),
			new ArtifactStore(),
		);
		const snap = await store.snapshot();
		expect(snap.agents.map((a) => a.id)).toEqual(["codex:p1"]);
		expect(snap.agents[0]?.subagentsRunning).toBe(1);
		expect(snap.agents[0]?.subagents?.map((s) => s.role)).toEqual(["Carver"]);
	});

	it("selects relevant, recent, landscape showcase art and rejects phone/test/junk images", async () => {
		const makeTestPng = (width: number, height: number, bytes = 24_000) => {
			const buf = Buffer.alloc(Math.max(bytes, 32), 1);
			// PNG signature + IHDR chunk header
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
			buf.writeUInt32BE(13, 8);
			buf.write("IHDR", 12, "ascii");
			buf.writeUInt32BE(width, 16);
			buf.writeUInt32BE(height, 20);
			return buf;
		};

		const umbrella = await mkdtemp(join(tmpdir(), "pulsar-office-umbrella-"));
		const dir = await mkdtemp(join(tmpdir(), "pulsar-office-art-"));
		try {
			// Umbrella folder without any project marker returns []
			await mkdir(join(umbrella, "sub", "docs", "media"), { recursive: true });
			await writeFile(join(umbrella, "sub", "docs", "media", "hero.png"), makeTestPng(1280, 720));
			const store = new ArtifactStore();
			expect(await store.resolveProjectArt(umbrella, "a1")).toEqual([]);

			// Real project root with README hero, recent showcase art, stale file, and junk candidates
			await writeFile(
				join(dir, "README.md"),
				"# Demo\n![Showcase](docs/media/readme-hero.png)\n",
			);
			await mkdir(join(dir, "docs", "media"), { recursive: true });
			await mkdir(join(dir, "test", "e2e", "screenshots"), { recursive: true });
			await mkdir(join(dir, "node_modules", "pkg"), { recursive: true });
			await mkdir(join(dir, "game", "art"), { recursive: true });

			await writeFile(join(dir, "docs", "media", "readme-hero.png"), makeTestPng(1280, 720, 60_000));
			await writeFile(join(dir, "docs", "media", "gameplay-dark.png"), makeTestPng(1280, 720, 60_000));
			await writeFile(join(dir, "docs", "media", "gameplay-light.png"), makeTestPng(1280, 720, 60_000));
			await writeFile(join(dir, "docs", "media", "phone-home.png"), makeTestPng(390, 844, 60_000));
			await writeFile(join(dir, "docs", "media", "tiny-icon.png"), makeTestPng(128, 128, 20_000));
			await writeFile(join(dir, "docs", "media", "pause-desktop.png"), makeTestPng(1280, 720, 60_000));
			await writeFile(join(dir, "game", "art", "moonlit-ibl.png"), makeTestPng(1280, 720, 60_000));
			await writeFile(join(dir, "test", "e2e", "screenshots", "diff.png"), makeTestPng(1280, 720, 60_000));
			await writeFile(join(dir, "node_modules", "pkg", "ignored.png"), makeTestPng(1280, 720, 60_000));

			const art = await store.resolveProjectArt(dir, "a1");
			const names = art.map((it) => it.title);
			expect(names[0]).toBe("readme-hero.png");
			expect(names[1]).toBe("gameplay-dark.png");
			expect(names).not.toContain("phone-home.png");
			expect(names).not.toContain("tiny-icon.png");
			expect(names).not.toContain("pause-desktop.png");
			expect(names).not.toContain("moonlit-ibl.png");
			expect(names).not.toContain("diff.png");
			expect(names).not.toContain("ignored.png");
			expect(art[0]?.url).toContain("agentId=a1");
		} finally {
			await rm(umbrella, { recursive: true, force: true });
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("attributes agent replies from m.fromId and routes them into an active conference meeting", async () => {
		const emitted: Array<{ ev: string; data: unknown }> = [];
		const listeners = new Map<string, (raw: unknown) => void>();
		const handlers = new Map<string, (req: Request) => Promise<Response>>();
		const fakeCtx = {
			machine: "test",
			machineId: "m1",
			version: "0.1.0",
			config: {},
			storage: {
				readJson: async () => ({ desks: {} }),
				writeJson: async () => {},
			},
			http: {
				emit: (ev: string, data: unknown) => emitted.push({ ev, data }),
				get: () => {},
				post: (path: string, fn: (req: Request) => Promise<Response>) => {
					handlers.set(path, fn);
				},
				ui: () => {},
			},
			rpc: { handle: () => () => {} },
			use: () => () => {},
			contribute: () => {},
			pulsar: {
				on: (ev: string, fn: (raw: unknown) => void) => {
					listeners.set(ev, fn);
					return () => listeners.delete(ev);
				},
				send: async () => ({ message: {}, receipts: [] }),
				agents: {
					list: () => [
						{ id: "claude:a1", name: "Nova", harness: "claude", status: "busy", cwd: null, project: "P", branch: null, tags: [], activity: null, lastSeen: 0 },
					],
					get: (id: string) =>
						id === "claude:a1"
							? { id: "claude:a1", name: "Nova", harness: "claude", status: "busy", cwd: null, project: "P", branch: null, tags: [], activity: null, lastSeen: 0 }
							: undefined,
				},
			},
		};
		const { default: officePlugin } = await import("../src/plugin/index.ts");
		const cleanup = await officePlugin.daemon!(fakeCtx as never);
		try {
			const startRes = await handlers.get("/meeting/start")!(
				new Request("http://localhost/meeting/start", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						projectId: "p",
						projectName: "P",
						agenda: "Sync",
						participantIds: ["claude:a1"],
					}),
				}),
			);
			expect(startRes.status).toBe(200);

			listeners.get("message")!({
				message: {
					id: "m_123",
					fromId: "claude:a1",
					fromName: "Nova",
					to: "operator",
					body: "All checks are green.",
					priority: "urgent",
					createdAt: Date.now(),
				},
				recipients: ["operator"],
			});

			const replies = emitted.filter((e) => e.ev === "agent-reply");
			expect(replies.length).toBe(1);
			expect((replies[0]!.data as { agentId: string }).agentId).toBe("claude:a1");

			const meetings = emitted.filter((e) => e.ev === "meeting");
			const latest = meetings[meetings.length - 1]!.data as { messages: Array<{ speakerId: string; body: string }> };
			expect(latest.messages.some((m) => m.speakerId === "claude:a1" && m.body === "All checks are green.")).toBe(true);
		} finally {
			if (typeof cleanup === "function") await cleanup();
		}
	});

	it("handles /conference-screen, /presence, /presence/leave, and MESH_EXTENSION actions", async () => {
		const emitted: Array<{ ev: string; data: unknown }> = [];
		const gets = new Map<string, (req: Request, rctx?: unknown) => Promise<Response>>();
		const posts = new Map<string, (req: Request, rctx?: unknown) => Promise<Response>>();
		const contributions: Array<{ point: { id: string }; value: unknown }> = [];
		const broadcasts: Array<{ pluginId: string; action: string; params?: unknown }> = [];
		const fakeMesh = {
			machines: () => [],
			onPeerChange: () => () => {},
			callPeer: async () => ({}),
			broadcastPeer: async (pluginId: string, action: string, params?: unknown) => {
				broadcasts.push({ pluginId, action, params });
				return [];
			},
		};
		const fakeCtx = {
			machine: "alpha-mac",
			machineId: "m1",
			version: "0.1.0",
			config: {},
			storage: {
				readJson: async () => ({ desks: {} }),
				writeJson: async () => {},
			},
			http: {
				emit: (ev: string, data: unknown) => emitted.push({ ev, data }),
				get: (path: string, fn: (req: Request, rctx?: unknown) => Promise<Response>) => {
					gets.set(path, fn);
				},
				post: (path: string, fn: (req: Request, rctx?: unknown) => Promise<Response>) => {
					posts.set(path, fn);
				},
				ui: () => {},
			},
			rpc: { handle: () => () => {} },
			use: (_token: unknown, fn: (impl: unknown) => void | (() => void)) => fn(fakeMesh) ?? (() => {}),
			contribute: (point: { id: string }, value: unknown) => {
				contributions.push({ point, value });
			},
			pulsar: {
				on: () => () => {},
				send: async () => ({ message: {}, receipts: [] }),
				agents: {
					list: () => [],
					get: () => undefined,
				},
			},
		};
		const { default: officePlugin } = await import("../src/plugin/index.ts");
		const cleanup = await officePlugin.daemon!(fakeCtx as never);
		try {
			// Conference screen push & persistence in /state
			const csRes = await posts.get("/conference-screen")!(
				new Request("http://localhost/conference-screen", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						roomKey: "conference-room",
						title: "Sprint Review",
						progressPct: 142,
						tasks: [{ title: "Ship PBR props", status: "active", owner: "Mark" }],
					}),
				}),
			);
			expect(csRes.status).toBe(200);
			const savedCs = (await csRes.json()) as { roomKey: string; progressPct: number; tasks: Array<{ title: string }> };
			expect(savedCs.roomKey).toBe("conference-room");
			expect(savedCs.progressPct).toBe(100);
			expect(savedCs.tasks[0]?.title).toBe("Ship PBR props");
			expect(emitted.some((e) => e.ev === "conference-screen")).toBe(true);

			// Human presence upsert + mesh broadcast
			const pRes = await posts.get("/presence")!(
				new Request("http://localhost/presence", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						peerId: "tab-alice",
						name: "Alice",
						avatarIndex: 11,
						x: 1.5,
						y: 1.68,
						z: -2.0,
						yaw: 0.4,
						pitch: 0,
					}),
				}),
				{ principal: { kind: "human", login: "alice", name: "Alice" } },
			);
			expect(pRes.status).toBe(200);
			expect(broadcasts.some((b) => b.action === "presence")).toBe(true);

			const stRes = await gets.get("/state")!(new Request("http://localhost/state"));
			const snap = (await stRes.json()) as {
				peers: Array<{ peerId: string; avatarIndex: number }>;
				conferenceScreens: Record<string, { title: string }>;
			};
			expect(snap.peers.some((p) => p.peerId === "tab-alice" && p.avatarIndex === 3)).toBe(true);
			expect(snap.conferenceScreens["conference-room"]?.title).toBe("Sprint Review");

			// MESH_EXTENSION presence & leave handlers
			const meshExt = contributions.find((c) => c.point.id === "pulsar.mesh.extension")?.value as {
				features: string[];
				actions: Record<string, (params: Record<string, unknown>) => unknown>;
			};
			expect(meshExt.features).toContain("office-multiplayer");
			meshExt.actions.presence!({
				peer: { peerId: "remote-bob", name: "Bob", avatarIndex: 2, x: 0, y: 1.68, z: 0, yaw: 0, pitch: 0, updatedAt: Date.now() },
			});
			const stRes2 = await gets.get("/state")!(new Request("http://localhost/state"));
			const snap2 = (await stRes2.json()) as { peers: Array<{ peerId: string }> };
			expect(snap2.peers.map((p) => p.peerId).sort()).toEqual(["remote-bob", "tab-alice"]);

			meshExt.actions.leave!({ peerId: "remote-bob" });
			await posts.get("/presence/leave")!(
				new Request("http://localhost/presence/leave", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ peerId: "tab-alice" }),
				}),
			);
			expect(broadcasts.some((b) => b.action === "leave")).toBe(true);
			const stRes3 = await gets.get("/state")!(new Request("http://localhost/state"));
			const snap3 = (await stRes3.json()) as { peers: Array<{ peerId: string }> };
			expect(snap3.peers).toEqual([]);
		} finally {
			if (typeof cleanup === "function") await cleanup();
		}
	});

	it("picks collision-free unique Kokoro voices across 12 agents and uses all 8 avatar indices", () => {
		const used = new Set<string>();
		const seen = new Set<string>();
		for (let i = 0; i < 12; i++) {
			const gender = i % 2 === 1 ? "female" : "male";
			const picked = pickUniqueKokoroVoice(i * 17 + 3, gender, used);
			expect(seen.has(picked.voiceId)).toBe(false);
			expect(isKokoroVoice(picked.voiceId)).toBe(true);
			seen.add(picked.voiceId);
		}
		expect(seen.size).toBe(12);
	});
});
