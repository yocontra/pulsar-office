import { describe, expect, it } from "bun:test";
import type { OfficeAgent } from "../src/shared/types.ts";
import {
	buildAgentWalkPath,
	buildFloorLayout,
	buildMessageTubeSpline,
	findRoomContaining,
	isInsideBossOffice,
	isInsideCoffeeRoom,
	isInsideConferenceRoom,
	isInsideWeaponsRoom,
	isOccludedByWall,
	PLAYER_RADIUS,
	resolvePlayerCollision,
} from "../web/src/engine/FloorLayout.ts";

function makeAgent(id: string, project: string, status: OfficeAgent["status"] = "busy"): OfficeAgent {
	return {
		id,
		name: id,
		harness: "claude",
		status,
		cwd: `/tmp/${project}`,
		project,
		branch: "main",
		tags: [],
		activity: null,
		lastSeen: Date.now(),
		needsYou: status === "needs-you" ? { reason: "approval", since: Date.now(), detail: "Approve?" } : null,
		subagentsRunning: 0,
		avatarIndex: 0,
		voiceId: "Daniel",
	};
}

describe("FloorLayout", () => {
	it("creates at least 2 project wings when no agents exist", () => {
		const layout = buildFloorLayout([]);
		expect(layout.rooms.length).toBeGreaterThanOrEqual(2);
		for (const r of layout.rooms) {
			expect(r.desks.length).toBe(4);
			expect(r.hasAlert).toBe(false);
		}
	});

	it("marks rooms with alert flags when any agent needs attention", () => {
		const layout = buildFloorLayout([
			makeAgent("a1", "PULSAR", "busy"),
			makeAgent("a2", "PULSAR", "needs-you"),
			makeAgent("a3", "APPARISH", "idle"),
		]);
		const pulsar = layout.rooms.find((r) => r.id === "pulsar");
		const apparish = layout.rooms.find((r) => r.id === "apparish");
		expect(pulsar?.hasAlert).toBe(true);
		expect(pulsar?.alertCount).toBe(1);
		expect(apparish?.hasAlert).toBe(false);
	});

	it("expands a room with additional diamond clusters when project has > 3 agents", () => {
		const agents = [1, 2, 3, 4, 5].map((i) => makeAgent(`a${i}`, "HUGE", "busy"));
		const layout = buildFloorLayout(agents);
		const huge = layout.rooms.find((r) => r.id === "huge")!;
		expect(huge.clusterCenters.length).toBe(2);
		expect(huge.desks.length).toBe(8);
		expect(layout.desksByAgent.size).toBe(5);
	});

	it("pushes player out of wall and desk AABBs smoothly", () => {
		const layout = buildFloorLayout([makeAgent("a1", "PULSAR")]);
		const room = layout.rooms[0]!;
		const cc = room.clusterCenters[0]!;
		// Try placing player directly inside diamond desk collider
		const resolved = resolvePlayerCollision({ x: cc.x, y: 1.68, z: cc.z }, PLAYER_RADIUS, layout.colliders);
		const dx = Math.abs(resolved.x - cc.x);
		const dz = Math.abs(resolved.z - cc.z);
		expect(Math.max(dx, dz)).toBeGreaterThanOrEqual(1.42 + PLAYER_RADIUS - 0.01);
	});

	it("finds containing room, builds message tube splines, and computes occlusion", () => {
		const layout = buildFloorLayout([
			makeAgent("a1", "PULSAR"),
			makeAgent("a2", "MACRODATA"),
		]);
		const r1 = layout.rooms[0]!;
		const r2 = layout.rooms[1]!;
		expect(findRoomContaining(layout, r1.center.x, r1.center.z)?.id).toBe(r1.id);
		expect(findRoomContaining(layout, 0, 0)).toBeNull();
		const spline = buildMessageTubeSpline(layout, r1.center, r2.center);
		expect(spline.length).toBeGreaterThanOrEqual(5);
		expect(isOccludedByWall(layout, r1.center.x, r1.center.z, r2.center.x, r2.center.z)).toBe(true);
		expect(isOccludedByWall(layout, r1.center.x, r1.center.z, r1.center.x + 1, r1.center.z)).toBe(false);
	});

	it("builds Boss's Office with Manager PC, folder slots, and wall-free walk paths", () => {
		const layout = buildFloorLayout([makeAgent("a1", "PULSAR", "busy")]);
		const b = layout.bossOffice;
		expect(b.folderSlots.length).toBe(6);
		expect(b.managerPcPos.z).toBeGreaterThan(0.4);
		expect(isInsideBossOffice(layout, b.deskPos.x, b.deskPos.z)).toBe(true);
		expect(isInsideBossOffice(layout, 0, 0)).toBe(false);
		const slot = layout.desksByAgent.get("a1")!;
		const toBoss = buildAgentWalkPath(layout, slot.standPos, b.dropStandPos);
		expect(toBoss.length).toBeGreaterThanOrEqual(4);
		expect(toBoss[toBoss.length - 1]!.x).toBeCloseTo(b.dropStandPos.x, 1);
		const back = buildAgentWalkPath(layout, b.dropStandPos, slot.standPos);
		expect(back.length).toBeGreaterThanOrEqual(4);
		expect(back[back.length - 1]!.x).toBeCloseTo(slot.standPos.x, 1);
	});

	it("builds Weapons Room off West side of Lobby with 3 weapon pickups", () => {
		const layout = buildFloorLayout([makeAgent("a1", "PULSAR", "busy")]);
		const w = layout.weaponsRoom;
		expect(w.maxX).toBeLessThan(layout.lobby.minX);
		expect(w.pickups.map((p) => p.kind)).toEqual(["bat", "saw", "gun"]);
		expect(isInsideWeaponsRoom(layout, w.center.x, w.center.z)).toBe(true);
		expect(isInsideWeaponsRoom(layout, 0, 0)).toBe(false);
		expect(layout.bounds.minX).toBeLessThanOrEqual(w.minX);
		expect(layout.lobby.fleetBoardYaw).toBe(0);
	});

	it("builds Conference Room at North end of corridor with 8 seat slots", () => {
		const layout = buildFloorLayout([makeAgent("a1", "PULSAR", "busy")]);
		const c = layout.conferenceRoom;
		expect(c.maxZ).toBeLessThan(layout.corridor.minZ);
		expect(c.seatSlots.length).toBe(8);
		expect(isInsideConferenceRoom(layout, c.center.x, c.center.z)).toBe(true);
		expect(isInsideConferenceRoom(layout, 0, 0)).toBe(false);
		expect(layout.bounds.minZ).toBeLessThanOrEqual(c.minZ);
	});

	it("builds Coffee Room off East corridor with 6 social slots, wall occlusion, and walk paths", () => {
		const layout = buildFloorLayout([makeAgent("a1", "PULSAR", "idle")]);
		const cf = layout.coffeeRoom;
		expect(cf.socialSlots.length).toBe(6);
		expect(cf.maxZ).toBeLessThan(layout.bossOffice.minZ);
		expect(cf.minZ).toBeGreaterThan(layout.rooms[0]!.maxZ);
		expect(isInsideCoffeeRoom(layout, cf.center.x, cf.center.z)).toBe(true);
		expect(isInsideCoffeeRoom(layout, 0, 0)).toBe(false);
		expect(isOccludedByWall(layout, cf.center.x, cf.center.z, 0, 0)).toBe(true);
		expect(isOccludedByWall(layout, cf.center.x, cf.center.z, cf.tables[0]!.x, cf.tables[0]!.z)).toBe(false);
		const desk = layout.desksByAgent.get("a1")!;
		const toCoffee = buildAgentWalkPath(layout, desk.standPos, cf.socialSlots[0]!.pos);
		expect(toCoffee.length).toBeGreaterThanOrEqual(4);
		expect(toCoffee[toCoffee.length - 1]!.x).toBeCloseTo(cf.socialSlots[0]!.pos.x, 1);
		const back = buildAgentWalkPath(layout, cf.socialSlots[0]!.pos, desk.standPos);
		expect(back.length).toBeGreaterThanOrEqual(4);
		expect(back[back.length - 1]!.x).toBeCloseTo(desk.standPos.x, 1);
	});
});
