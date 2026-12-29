import { describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArtifactStore, sanitizeWorkBoard, serveConfinedMedia } from "../src/plugin/artifacts.ts";
import plugin from "../src/plugin/index.ts";
import { assignAgentVoiceProfile, hashString } from "../src/plugin/state.ts";
import {
	detectVoiceCapabilities,
	sanitizeForSpeech,
	VoiceEngine,
} from "../src/plugin/voice.ts";
import { isFiringPhrase, parseVoiceCommand } from "../src/shared/firing.ts";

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

		const macOrBrowser = detectVoiceCapabilities({}, {});
		if (process.platform === "darwin") {
			expect(macOrBrowser.ttsProvider).toBe("macos");
		} else {
			expect(macOrBrowser.ttsProvider).toBe("browser");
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
			await writeFile(join(dir, "ok.png"), new Uint8Array([137, 80, 78, 71]));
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
});
