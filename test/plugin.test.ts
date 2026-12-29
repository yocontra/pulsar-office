import { describe, expect, it } from "bun:test";
import plugin from "../src/plugin/index.ts";
import { hashString } from "../src/plugin/state.ts";
import {
	detectVoiceCapabilities,
	sanitizeForSpeech,
	VoiceEngine,
} from "../src/plugin/voice.ts";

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
});
