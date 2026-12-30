import { describe, expect, it } from "bun:test";
import { fitText, screenKey, wrapText, type ScreenState } from "../web/src/engine/ConferenceScreen.ts";

const mono = (t: string) => [...t].length * 10;

describe("conference screen text", () => {
	it("keeps text that fits and cleans its spaces", () => {
		expect(fitText("  Lock the\n manifest ", 200, mono)).toBe("Lock the manifest");
		expect(wrapText(undefined, 200, 2, mono)).toEqual([]);
	});
	it("shortens at a word, never inside it", () => {
		expect(fitText("Verify the archive index", 200, mono)).toBe("Verify the archive…");
		expect(fitText("Status, blockers & priorities", 200, mono)).toBe("Status, blockers…");
	});
	it("wraps at words and marks only the last line", () => {
		expect(wrapText("one two three four five six", 90, 2, mono)).toEqual(["one two", "three…"]);
		expect(wrapText("one two three", 90, 2, mono)).toEqual(["one two", "three"]);
	});
	it("breaks a path at its separators, and a solid word only when it must", () => {
		expect(wrapText("web/src/engine/materials", 110, 3, mono)).toEqual(["web/src/", "engine/", "materials"]);
		expect(wrapText("abcdefghijkl", 50, 3, mono)).toEqual(["abcde", "fghij", "kl"]);
	});
	it("never makes a line wider than its space", () => {
		const text = "Reconcile the quarterly src/engine/materials/ceiling_grid.ts ledger 日本語 supercalifragilistic";
		for (let max = 20; max < 600; max += 10)
			for (const lines of [1, 2, 5]) {
				const out = wrapText(text, max, lines, mono);
				expect(out.length).toBeLessThanOrEqual(lines);
				for (const l of out) expect(mono(l)).toBeLessThanOrEqual(max);
			}
	});
	it("does not redraw when only the time of the update is different", () => {
		const at = (updatedAt: number, title = "A"): ScreenState => ({ kind: "board", room: "B", content: { roomKey: "b", title, updatedAt } });
		expect(screenKey(at(1))).toBe(screenKey(at(2)));
		expect(screenKey(at(1))).not.toBe(screenKey(at(1, "C")));
	});
});
