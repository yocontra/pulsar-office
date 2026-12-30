import { describe, expect, it } from "bun:test";
import { PowerGrid, type PowerEvent } from "../web/src/engine/gi/PowerGrid.ts";

const panel = (zoneId: string, x: number, z: number) => ({ lightId: `${zoneId}/${x}-${z}`, zoneId, x, y: 3, z, halfX: 0.3, halfZ: 0.6, radiance: [1, 1, 1] });
function grid() {
	const levels = new Map<string, number>(), events: PowerEvent["type"][] = [];
	const g = new PowerGrid((id, l) => levels.set(id, l), (e) => events.push(e.type));
	g.setScene({ boxes: [{ lightId: "emergency/a" }], panels: [panel("lobby", 0, 0), panel("room", 10, 0), panel("corridor", 5, 0)] } as any);
	const run = (s: number) => { for (let t = 0; t < s; t += 1 / 60) g.update(1 / 60, 0, 0); };
	return { g, levels, events, run };
}

describe("PowerGrid", () => {
	it("goes dark from the far end, then lights the battery lamps, and reports the end of the sweep", () => {
		const { g, levels, run } = grid();
		g.setPower(false, 0, 0);
		expect(g.switching).toBe(true);
		run(0.5);
		expect(levels.get("room/10-0")).toBe(0);
		expect(levels.get("lobby/0-0")).toBe(1);
		run(4);
		expect(levels.get("lobby/0-0")).toBe(0);
		expect(levels.get("emergency/a")).toBe(1);
		expect(g.switching).toBe(false);
	});

	it("keeps a lamp dead after the power returns", () => {
		const { g, levels, run } = grid();
		expect(g.shoot(0, 1.7, 0, 0, 1, 0, 10)?.zoneId).toBe("lobby");
		run(1);
		g.setPower(false); run(5);
		g.setPower(true); run(6);
		expect(levels.get("lobby/0-0")).toBe(0);
		expect(levels.get("room/10-0")).toBe(1);
		expect(levels.get("emergency/a")).toBe(0);
	});

	it("counts a lamp that breaks in the dark, because the stored light still contains it", () => {
		const { g, run } = grid();
		run(1);
		expect(g.lamps.length).toBe(3);
		g.setPower(false); run(5);
		g.shoot(0, 1.7, 0, 0, 1, 0, 10);
		expect(g.lamps.find((l) => l.zoneId === "lobby")?.level).toBe(0);
		// The next blackout stores the light without it.
		g.setPower(true); run(6); g.setPower(false);
		expect(g.lamps.some((l) => l.zoneId === "lobby")).toBe(false);
	});
});
