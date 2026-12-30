import { describe, expect, it } from "bun:test";
import { QUALITY_STEPS, QualityGovernor, REFERENCE_STEP } from "../web/src/engine/QualityGovernor.ts";

/** Runs the governor against a machine: `cost` gives the GPU time of a step, the display rounds up to its refresh. */
function play(g: QualityGovernor, seconds: number, refresh: number, cost: (step: number) => number): number[] {
	const path = [g.step];
	for (let t = 0; t < seconds * 1000; ) {
		const ms = Math.max(1, Math.ceil(cost(g.step) / refresh - 0.02)) * refresh;
		t += ms;
		if (g.sample(ms) !== null) path.push(g.step);
	}
	return path;
}

describe("QualityGovernor", () => {
	it("goes to 4x multisampling on a fast machine and stays there", () => {
		const g = new QualityGovernor();
		expect(play(g, 60, 10, (s) => [8, 6, 5, 4, 3, 2][s]!)).toEqual([1, 0]);
	});

	it("returns to the reference when 4x misses the refresh, and tries less and less often", () => {
		const g = new QualityGovernor();
		const path = play(g, 120, 10, (s) => (s === 0 ? 12 : 9));
		expect(g.step).toBe(REFERENCE_STEP);
		expect(path.filter((s) => s === 0).length).toBeLessThanOrEqual(4);
	});

	it("drops effects one at a time on a weak machine until it holds 60 frames", () => {
		const g = new QualityGovernor();
		const path = play(g, 60, 1000 / 60, (s) => [45, 38, 30, 24, 15, 12][s]!);
		expect(path.slice(0, 4)).toEqual([1, 2, 3, 4]);
		expect(g.step).toBe(4);
	});

	it("keeps the look when the GPU is not the cause", () => {
		const g = new QualityGovernor();
		const path = play(g, 50, 1, () => 30);
		expect(path).toEqual([1, 2, 3, 4, 5, 1]);
	});

	it("sees a missed refresh in every third frame of a fast display", () => {
		const g = new QualityGovernor();
		for (let i = 0; i < 300; i++) g.sample(g.step >= 3 || i % 3 ? 10 : 20);
		expect(g.step).toBeGreaterThanOrEqual(3);
	});

	it("does not change the look while the player runs", () => {
		const g = new QualityGovernor(3);
		for (let i = 0; i < 12_000; i++) expect(g.sample(10, false)).toBeNull();
	});

	it("ignores the gap of a hidden tab", () => {
		const g = new QualityGovernor();
		for (let i = 0; i < 400; i++) expect(g.sample(1000)).toBeNull();
		expect(g.step).toBe(REFERENCE_STEP);
	});

	it("never offers a lower resolution", () => {
		const known = 8192 | 2 | 1 | 8 | 512;
		for (const bits of QUALITY_STEPS) expect(bits & ~known).toBe(0);
	});
});
