import { describe, expect, it } from "bun:test";
import { plainText, speechChunks, toSpeech } from "../web/src/engine/speech.ts";

describe("speech", () => {
	it("says numbers, units and paths as words", () => {
		expect(toSpeech("Static cache p99 dropped to 0.84ms after refactor")).toBe("Static cache P 99 dropped to 0 point 8 4 milliseconds after refactor.");
		expect(toSpeech("See `web/src/net/demo-sim.ts` — 95% done")).toBe("See demo sim, 95 percent done.");
		expect(toSpeech("Fixed in 4983dc8, see #12")).toBe("Fixed in that commit, see number 12.");
	});
	it("drops markup and code", () => {
		expect(toSpeech("## Done\n- **All** tests pass\n```ts\nfoo()\n```")).toBe("Done. All tests pass.");
	});

	it("never cuts inside a number, and joins short sentences", () => {
		expect(speechChunks("Sure. It went from 1.2 to 0.9. That is good.")).toEqual(["Sure. It went from 1.2 to 0.9. That is good."]);
	});
	it("keeps the subtitle as written", () => expect(plainText("**p99** is 0.84ms in `demo-sim.ts`")).toBe("p99 is 0.84ms in demo-sim.ts"));
	it("stops at a sentence when the text is long", () => {
		const c = speechChunks("This is one plain sentence about work. ".repeat(40));
		expect(c.join(" ").length).toBeLessThan(430);
		expect(c.every((s) => s.endsWith("."))).toBe(true);
	});
});
