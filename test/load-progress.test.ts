import { describe, expect, test } from "bun:test";
import { buildAssetManifest } from "../web/src/engine/AssetLoader.ts";
import {
	AssetProgressTracker,
	LoadTracker,
	phaseRanges,
	type LoadProgressEvent,
} from "../web/src/engine/LoadProgress.ts";

describe("LoadTracker", () => {
	test("maps phases monotonically across GI ranges and throttles tiny updates", () => {
		const events: LoadProgressEvent[] = [];
		const tracker = new LoadTracker(true, (ev) => events.push(ev));

		tracker.setPhase("boot", 0.5, "Opening the floor");
		tracker.setPhase("assets", 0, "Loading assets");
		tracker.setPhase("assets", 0.001, "Loading assets"); // < 0.2% delta, suppressed
		tracker.setPhase("assets", 0.5, "Loading department staff", "10 / 40 items");
		tracker.setPhase("assets", 0.2, "Loading department staff", "10 / 40 items"); // regressive, clamped
		tracker.setPhase("world", 0.5, "Setting up workstations", "Step 3 / 6");
		tracker.setPhase("gi", 0.5, "Tracing room lighting · pass 2 of 3", "100 / 200 tiles");
		tracker.setPhase("warmup", 0.35, "Compiling shaders", "Preparing first frame");
		tracker.complete();

		expect(events.length).toBeGreaterThanOrEqual(7);
		for (let i = 1; i < events.length; i++) {
			expect(events[i]!.pct).toBeGreaterThanOrEqual(events[i - 1]!.pct);
		}
		expect(events[0]!.pct).toBe(2);
		expect(events.at(-1)).toEqual({ pct: 100, label: "Ready", detail: "", phase: "warmup" });

		const giRanges = phaseRanges(true);
		const worldEvent = events.find((e) => e.phase === "world")!;
		expect(worldEvent.pct).toBeGreaterThanOrEqual(giRanges.world[0]);
		expect(worldEvent.pct).toBeLessThanOrEqual(giRanges.world[1]);

		const giEvent = events.find((e) => e.phase === "gi")!;
		expect(giEvent.pct).toBeGreaterThanOrEqual(giRanges.gi[0]);
		expect(giEvent.pct).toBeLessThanOrEqual(giRanges.gi[1]);
	});

	test("uses non-GI fallback ranges that skip GI", () => {
		const events: LoadProgressEvent[] = [];
		const tracker = new LoadTracker(false, (ev) => events.push(ev));
		const ranges = phaseRanges(false);
		expect(ranges.gi[0]).toBe(ranges.gi[1]);

		tracker.setPhase("assets", 1, "Loading assets");
		expect(events.at(-1)?.pct).toBe(ranges.assets[1]);
		tracker.setPhase("world", 1, "Preparing first frame");
		expect(events.at(-1)?.pct).toBe(ranges.world[1]);
		tracker.complete();
		expect(events.at(-1)?.pct).toBe(100);
	});
});

describe("AssetProgressTracker", () => {
	test("tracks weighted KB progress, streaming updates, and completion counts", () => {
		const snapshots: Array<{
			fraction: number;
			label: string;
			detail: string;
			completed: number;
			total: number;
		}> = [];
		const tracker = new AssetProgressTracker(
			[
				{ id: "a", weightKb: 1000, label: "Loading A" },
				{ id: "b", weightKb: 1000, label: "Loading B" },
			],
			(s) => snapshots.push(s),
		);

		tracker.progress("a", 0.5);
		expect(snapshots.at(-1)?.fraction).toBeCloseTo(0.25, 3);
		expect(snapshots.at(-1)?.completed).toBe(0);
		expect(snapshots.at(-1)?.total).toBe(2);

		// Clamps streaming progress below 1.0 until done()
		tracker.progress("a", 1.0);
		expect(snapshots.at(-1)?.completed).toBe(0);
		expect(snapshots.at(-1)?.fraction).toBeLessThan(0.5);

		// Ignores regression
		const before = snapshots.at(-1)!.fraction;
		tracker.progress("a", 0.2);
		expect(snapshots.at(-1)!.fraction).toBe(before);

		tracker.done("a");
		expect(snapshots.at(-1)?.completed).toBe(1);
		expect(snapshots.at(-1)?.fraction).toBeCloseTo(0.5, 3);
		expect(snapshots.at(-1)?.detail).toContain("1 / 2 items");

		tracker.done("b");
		expect(snapshots.at(-1)?.completed).toBe(2);
		expect(snapshots.at(-1)?.fraction).toBeCloseTo(1, 5);
		expect(snapshots.at(-1)?.detail).toContain("2 / 2 items");
	});

	test("buildAssetManifest skips HDRI env map when GI is active", () => {
		const withEnv = buildAssetManifest(false);
		const withoutEnv = buildAssetManifest(true);
		expect(withEnv.some((i) => i.id === "env")).toBe(true);
		expect(withoutEnv.some((i) => i.id === "env")).toBe(false);
		expect(withEnv.length).toBe(withoutEnv.length + 1);
		expect(withoutEnv.some((i) => i.id === "motion")).toBe(true);
		expect(withoutEnv.filter((i) => i.id.startsWith("smooth-")).length).toBe(8);
	});
});
