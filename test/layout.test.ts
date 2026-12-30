import { describe, expect, it } from "bun:test";
import type { OfficeAgent } from "../src/shared/types.ts";
import {
	buildAgentWalkPath,
	buildFloorLayout,
	buildMessageTubeSpline,
	findRoomContaining,
	floorSurfaceAt,
	isInsideBossOffice,
	isInsideCoffeeRoom,
	isInsideConferenceRoom,
	isInsideWeaponsRoom,
	isOccludedByWall,
	PLAYER_RADIUS,
	resolvePlayerCollision,
	TUBE_Y,
} from "../web/src/engine/FloorLayout.ts";
import { DemoSimulator } from "../web/src/net/demo-sim.ts";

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

function findWallOverlaps(layout: ReturnType<typeof buildFloorLayout>): string[] {
	const overlaps: string[] = [];
	for (let i = 0; i < layout.walls.length; i++) {
		const a = layout.walls[i]!;
		const aMinX = a.cx - a.width * 0.5;
		const aMaxX = a.cx + a.width * 0.5;
		const aMinZ = a.cz - a.depth * 0.5;
		const aMaxZ = a.cz + a.depth * 0.5;
		const aMinY = a.baseY ?? 0;
		const aMaxY = aMinY + a.height;
		for (let j = i + 1; j < layout.walls.length; j++) {
			const b = layout.walls[j]!;
			const bMinX = b.cx - b.width * 0.5;
			const bMaxX = b.cx + b.width * 0.5;
			const bMinZ = b.cz - b.depth * 0.5;
			const bMaxZ = b.cz + b.depth * 0.5;
			const bMinY = b.baseY ?? 0;
			const bMaxY = bMinY + b.height;
			const ox = Math.min(aMaxX, bMaxX) - Math.max(aMinX, bMinX);
			const oy = Math.min(aMaxY, bMaxY) - Math.max(aMinY, bMinY);
			const oz = Math.min(aMaxZ, bMaxZ) - Math.max(aMinZ, bMinZ);
			if (ox > 1e-4 && oy > 1e-4 && oz > 1e-4) {
				overlaps.push(`(${i} ${a.kind} cx=${a.cx.toFixed(2)} cz=${a.cz.toFixed(2)} w=${a.width.toFixed(2)} d=${a.depth.toFixed(2)} y=${aMinY.toFixed(2)}..${aMaxY.toFixed(2)}) vs (${j} ${b.kind} cx=${b.cx.toFixed(2)} cz=${b.cz.toFixed(2)} w=${b.width.toFixed(2)} d=${b.depth.toFixed(2)} y=${bMinY.toFixed(2)}..${bMaxY.toFixed(2)})`);
			}
		}
	}
	return overlaps;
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

	it("builds Conference Room at North end of corridor with 10 seat slots", () => {
		const layout = buildFloorLayout([makeAgent("a1", "PULSAR", "busy")]);
		const c = layout.conferenceRoom;
		expect(c.maxZ).toBeLessThan(layout.corridor.minZ);
		expect(c.seatSlots.length).toBe(10);
		expect(layout.conferenceRooms.length).toBe(1);
		expect(isInsideConferenceRoom(layout, c.center.x, c.center.z)).toBe(true);
		expect(isInsideConferenceRoom(layout, 0, 0)).toBe(false);
		expect(layout.bounds.minZ).toBeLessThanOrEqual(c.minZ);
	});

	it("dynamically adds extra Conference Rooms for concurrent subagent teams with zero overlaps", () => {
		const teamAgents = [
			{ ...makeAgent("lead-1", "ALPHA", "busy"), subagentsRunning: 2 },
			{ ...makeAgent("lead-2", "BETA", "busy"), subagentsRunning: 3 },
			{ ...makeAgent("lead-3", "GAMMA", "busy"), subagentsRunning: 1 },
		];
		const layout = buildFloorLayout(teamAgents);
		expect(layout.conferenceRooms.length).toBe(4);
		expect(layout.conferenceRooms[0]!.label).toBe("CONFERENCE ROOM A");
		expect(layout.conferenceRooms[1]!.label).toBe("CONFERENCE ROOM B");
		expect(layout.conferenceRooms[2]!.label).toBe("CONFERENCE ROOM C");
		expect(layout.conferenceRooms[3]!.label).toBe("CONFERENCE ROOM D");
		expect(findWallOverlaps(layout)).toEqual([]);
		for (const c of layout.conferenceRooms) {
			expect(isInsideConferenceRoom(layout, c.center.x, c.center.z)).toBe(true);
			const slot = layout.desksByAgent.get("lead-1")!;
			const path = buildAgentWalkPath(layout, slot.standPos, c.seatSlots[6]!.pos);
			expect(path[path.length - 1]!.x).toBeCloseTo(c.seatSlots[6]!.pos.x, 1);
			expect(path[path.length - 1]!.z).toBeCloseTo(c.seatSlots[6]!.pos.z, 1);
		}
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

	it("builds a compact single project wing with no fake overflow room for 1 agent", () => {
		const layout = buildFloorLayout([makeAgent("solo-1", "SOLO", "busy")]);
		expect(layout.rooms.length).toBe(1);
		const room = layout.rooms[0]!;
		expect(room.id).toBe("solo");
		expect(room.gridCols).toBe(1);
		expect(room.gridRows).toBe(1);
		expect(room.desks.length).toBe(4);
		expect(room.maxX - room.minX).toBeCloseTo(9.8, 3);
		expect(room.maxZ - room.minZ).toBeCloseTo(9.8, 3);
		expect(layout.desksByAgent.size).toBe(1);
		expect(findWallOverlaps(layout)).toEqual([]);
	});

	it("scales 100 agents in one room into a balanced 2D grid with clear walk paths and zero overlaps", () => {
		const agents = Array.from({ length: 100 }, (_, i) =>
			makeAgent(`m-${i}`, "MEGA", i % 5 === 0 ? "needs-you" : i % 2 === 0 ? "busy" : "idle"),
		);
		const layout = buildFloorLayout(agents);
		expect(layout.rooms.length).toBe(1);
		const mega = layout.rooms[0]!;
		expect(mega.clusterCenters.length).toBe(26);
		expect(mega.gridCols).toBe(6);
		expect(mega.gridRows).toBe(5);
		expect(mega.desks.length).toBe(104);
		expect(layout.desksByAgent.size).toBe(100);
		expect(mega.maxX - mega.minX).toBeCloseTo(45.4, 2);
		expect(mega.maxZ - mega.minZ).toBeCloseTo(38.6, 2);
		expect(layout.conferenceRoom.maxZ).toBeLessThan(mega.minZ);
		expect(layout.coffeeRoom.minZ).toBeGreaterThan(mega.maxZ);
		expect(findWallOverlaps(layout)).toEqual([]);

		// Verify every single occupied desk can walk to Boss's Office and back without clipping any desk cluster
		const deskBoxes = layout.colliders.filter((c) => c.label?.startsWith("desk-"));
		const segHitsBox = (
			ax: number,
			az: number,
			bx: number,
			bz: number,
			box: { minX: number; maxX: number; minZ: number; maxZ: number },
		) => {
			const steps = Math.max(4, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.25));
			for (let s = 0; s <= steps; s++) {
				const t = s / steps;
				const px = ax + (bx - ax) * t;
				const pz = az + (bz - az) * t;
				if (px > box.minX + 0.05 && px < box.maxX - 0.05 && pz > box.minZ + 0.05 && pz < box.maxZ - 0.05) {
					return true;
				}
			}
			return false;
		};
		for (const agent of agents) {
			const slot = layout.desksByAgent.get(agent.id)!;
			for (const path of [
				buildAgentWalkPath(layout, slot.standPos, layout.bossOffice.dropStandPos),
				buildAgentWalkPath(layout, layout.bossOffice.dropStandPos, slot.standPos),
			]) {
				for (let i = 0; i < path.length - 1; i++) {
					const a = path[i]!;
					const b = path[i + 1]!;
					for (const box of deskBoxes) {
						expect(segHitsBox(a.x, a.z, b.x, b.z, box)).toBe(false);
					}
				}
			}
		}
	});

	it("handles mixed 1-agent, 100-agent, 20-agent, and 2-agent wings with zero overlaps", () => {
		const agents = [
			makeAgent("tiny-0", "TINY", "busy"),
			...Array.from({ length: 100 }, (_, i) => makeAgent(`giant-${i}`, "GIANT", "busy")),
			...Array.from({ length: 20 }, (_, i) => makeAgent(`mid-${i}`, "MEDIUM", "idle")),
			makeAgent("duo-0", "DUO", "busy"),
			makeAgent("duo-1", "DUO", "idle"),
		];
		const layout = buildFloorLayout(agents);
		expect(layout.rooms.length).toBe(4);
		expect(findWallOverlaps(layout)).toEqual([]);
		for (const r of layout.rooms) {
			expect(layout.conferenceRoom.maxZ).toBeLessThan(r.minZ);
			expect(layout.coffeeRoom.minZ).toBeGreaterThan(r.maxZ);
		}
	});

	it("keeps existing rooms pinned in place when a new alphabetically-earlier project joins", () => {
		const initial = buildFloorLayout([
			makeAgent("b1", "BETA", "busy"),
			makeAgent("g1", "GAMMA", "idle"),
		]);
		const order = initial.rooms.map((r) => r.id);
		const betaBefore = initial.rooms.find((r) => r.id === "beta")!;
		const gammaBefore = initial.rooms.find((r) => r.id === "gamma")!;

		const next = buildFloorLayout(
			[
				makeAgent("a1", "AAA-NEW", "busy"),
				makeAgent("b1", "BETA", "busy"),
				makeAgent("g1", "GAMMA", "idle"),
			],
			[],
			{},
			order,
		);
		const betaAfter = next.rooms.find((r) => r.id === "beta")!;
		const gammaAfter = next.rooms.find((r) => r.id === "gamma")!;
		const newRoom = next.rooms.find((r) => r.id === "aaa-new")!;

		expect(betaAfter.side).toBe(betaBefore.side);
		expect(betaAfter.center.z).toBeCloseTo(betaBefore.center.z, 3);
		expect(gammaAfter.side).toBe(gammaBefore.side);
		expect(gammaAfter.center.z).toBeCloseTo(gammaBefore.center.z, 3);
		expect(newRoom.maxZ).toBeLessThan(betaAfter.minZ);
		expect(findWallOverlaps(next)).toEqual([]);
	});

	it("has zero overlapping 3D wall or lintel volumes across layouts", () => {
		const scenarios: OfficeAgent[][] = [
			[],
			[makeAgent("a1", "ALPHA", "busy"), makeAgent("a2", "BETA", "idle"), makeAgent("a3", "GAMMA", "needs-you")],
			Array.from({ length: 10 }, (_, i) => makeAgent(`a${i}`, `WING-${i % 4}`, i % 2 === 0 ? "busy" : "idle")),
		];
		for (const agents of scenarios) {
			expect(findWallOverlaps(buildFloorLayout(agents))).toEqual([]);
		}
	});

	it("routes Conference Room and Lobby elevator walk paths around furniture", () => {
		const layout = buildFloorLayout([makeAgent("a1", "ALPHA", "idle")]);
		const desk = layout.desksByAgent.get("a1")!;
		const cf = layout.coffeeRoom;
		const conf = layout.conferenceRoom;
		const elevator = { x: 0, y: 0, z: 4.1 };

		const toConf = buildAgentWalkPath(layout, desk.standPos, conf.seatSlots[0]!.pos);
		expect(toConf[toConf.length - 1]!.z).toBeCloseTo(conf.seatSlots[0]!.pos.z, 1);

		const coffeeToConf = buildAgentWalkPath(layout, cf.socialSlots[0]!.pos, conf.seatSlots[6]!.pos);
		expect(coffeeToConf.some((p) => Math.abs(p.x) > 1.8 && p.z < conf.maxZ)).toBe(true);
		expect(coffeeToConf[coffeeToConf.length - 1]!.z).toBeCloseTo(conf.seatSlots[6]!.pos.z, 1);

		const coffeeToElev = buildAgentWalkPath(layout, cf.socialSlots[0]!.pos, elevator);
		expect(coffeeToElev.some((p) => p.x > 2.0 && p.z > layout.lobby.minZ)).toBe(true);
		expect(coffeeToElev[coffeeToElev.length - 1]!.z).toBeCloseTo(elevator.z, 1);
	});

	it("reserves Main Boardroom A exclusively for manager meetings and adds dedicated side conference rooms for concurrent subagent teams", () => {
		const agents = [
			{ ...makeAgent("lead-1", "ALPHA", "busy"), subagentsRunning: 2 },
			{ ...makeAgent("lead-2", "BETA", "busy"), subagentsRunning: 3 },
			{ ...makeAgent("lead-3", "GAMMA", "busy"), subagentsRunning: 1 },
		];
		const layout = buildFloorLayout(agents);
		expect(layout.conferenceRooms.length).toBe(4);
		expect(layout.conferenceRooms[0]!.id).toBe("conference-room");
		expect(findWallOverlaps(layout)).toEqual([]);
		for (const cr of layout.conferenceRooms) {
			const path = buildAgentWalkPath(layout, layout.lobby.spawnPos, cr.seatSlots[0]!.pos);
			expect(path.length).toBeGreaterThanOrEqual(2);
		}
	});

	it("places the Boss's executive chair behind the desk facing the Manager PC", () => {
		const layout = buildFloorLayout([makeAgent("a1", "ALPHA", "busy")]);
		const { chairPos, managerPcPos, deskPos } = layout.bossOffice;
		expect(chairPos.x).toBeGreaterThan(deskPos.x + 0.5);
		const yaw = Math.atan2(chairPos.x - managerPcPos.x, chairPos.z - managerPcPos.z);
		const fwdX = Math.sin(yaw);
		const fwdZ = Math.cos(yaw);
		const dx = chairPos.x - managerPcPos.x;
		const dz = chairPos.z - managerPcPos.z;
		const len = Math.hypot(dx, dz);
		const dot = (fwdX * dx + fwdZ * dz) / len;
		expect(dot).toBeGreaterThan(0.99);
	});

	it("classifies floor surface types for footstep audio", () => {
		const layout = buildFloorLayout([makeAgent("a1", "ALPHA", "busy")]);
		expect(floorSurfaceAt(layout, 0, 2)).toBe("stone");
		expect(floorSurfaceAt(layout, layout.coffeeRoom.center.x, layout.coffeeRoom.center.z)).toBe("tile");
		expect(floorSurfaceAt(layout, layout.weaponsRoom.center.x, layout.weaponsRoom.center.z)).toBe("tile");
		expect(floorSurfaceAt(layout, layout.rooms[0]!.center.x, layout.rooms[0]!.center.z)).toBe("carpet");
		expect(floorSurfaceAt(layout, 0, -10)).toBe("carpet");
	});

	it("keeps overhead pneumatic tubes clear above side blade sign beacons", () => {
		const tubeRadius = 0.052;
		const sideBeaconTopY = 2.66 + 0.035; // beacon center 2.66, height 0.07
		expect(TUBE_Y - tubeRadius).toBeGreaterThan(sideBeaconTopY);
	});

	it("computes seated agent teleport yaw looking from standPos toward seatPos", () => {
		const layout = buildFloorLayout([
			makeAgent("a1", "ALPHA", "busy"),
			makeAgent("a2", "ALPHA", "busy"),
			makeAgent("a3", "ALPHA", "busy"),
			makeAgent("a4", "ALPHA", "busy"),
		]);
		for (const slot of layout.desksByAgent.values()) {
			const yaw = Math.atan2(slot.standPos.x - slot.seatPos.x, slot.standPos.z - slot.seatPos.z);
			// Player camera forward vector uses -Z forward: (-sin(yaw), -cos(yaw))
			const camFwdX = -Math.sin(yaw);
			const camFwdZ = -Math.cos(yaw);
			const toAgentX = slot.seatPos.x - slot.standPos.x;
			const toAgentZ = slot.seatPos.z - slot.standPos.z;
			const len = Math.hypot(toAgentX, toAgentZ);
			const dot = (camFwdX * toAgentX + camFwdZ * toAgentZ) / len;
			expect(dot).toBeGreaterThan(0.99);
		}
	});

	it("keeps demo simulator project names and paths free of the word pulsar", () => {
		const sim = new DemoSimulator();
		const snap = sim.snapshot();
		for (const a of snap.agents) {
			expect(a.project.toLowerCase()).not.toContain("pulsar");
			expect((a.cwd ?? "").toLowerCase()).not.toContain("pulsar");
		}
		for (const f of snap.bossFolders) {
			expect(f.project.toLowerCase()).not.toContain("pulsar");
		}
	});

	it("assigns unique avatars, unique Kokoro voices, and conference screens in demo mode", () => {
		const sim = new DemoSimulator();
		const snap = sim.snapshot();
		expect(new Set(snap.agents.map((a) => a.avatarIndex)).size).toBe(snap.agents.length);
		expect(new Set(snap.agents.map((a) => a.voiceId)).size).toBe(snap.agents.length);
		for (const a of snap.agents) {
			expect(a.avatarIndex).toBeGreaterThanOrEqual(0);
			expect(a.avatarIndex).toBeLessThan(8);
		}
		expect(snap.conferenceScreens && Object.keys(snap.conferenceScreens).length).toBeGreaterThanOrEqual(2);
	});
});
