import { CHARACTER_CLIPS } from "./characterClips.generated.ts";
import type { OfficeAgent } from "../../../src/shared/types.ts";
import { WEAPON_LABELS, type WeaponKind } from "../../../src/shared/firing.ts";

export interface Vec3 {
	x: number;
	y: number;
	z: number;
}

export interface AABB {
	minX: number;
	maxX: number;
	minZ: number;
	maxZ: number;
	minY?: number;
	maxY?: number;
	label?: string;
}

export interface DeskSlot {
	key: string; // "<roomId>:<deskIndex>"
	roomId: string;
	deskIndex: number;
	clusterIndex: number;
	seatIndex: number; // 0..3 around diamond desk
	/** World position of the chair / seated agent center */
	seatPos: Vec3;
	/** World position of the Dasher terminal center on desk surface */
	terminalPos: Vec3;
	/** Yaw angle (radians) that the seated agent faces (towards desk center / CRT) */
	facingYaw: number;
	/** Safe standing point behind the chair for inspecting or talking */
	standPos: Vec3;
	/** World position directly above terminal for memo/alert badges */
	badgePos: Vec3;
	/** Ceiling pneumatic tube drop point for this desk cluster */
	tubeDropTop: Vec3;
	tubeDropBottom: Vec3;
	agentId: string | null;
}

export interface DoorSpec {
	roomId: string;
	project: string;
	/** Center of doorway in world coords (y = 0) */
	pos: Vec3;
	/** Facing normal pointing OUT into the corridor */
	normalX: number;
	normalZ: number;
	/** Rotation Y so door frame +Z points OUT into corridor */
	yaw: number;
	width: number;
	height: number;
	/** Center of backlit overhead sign (in corridor face) */
	signPos: Vec3;
	/** Corridor point facing the door sign (for teleport/camera framing) */
	approachPos: Vec3;
}

export interface RoomSpec {
	id: string;
	project: string;
	displayName: string;
	cwd: string | null;
	side: "west" | "east";
	/** Room interior bounds */
	minX: number;
	maxX: number;
	minZ: number;
	maxZ: number;
	ceilingY: number;
	center: Vec3;
	door: DoorSpec;
	clusterCenters: Vec3[];
	gridCols: number;
	gridRows: number;
	desks: DeskSlot[];
	/** Painting mount spots on interior walls */
	paintings: Array<{
		pos: Vec3;
		yaw: number;
		textureIndex: number;
		width: number;
		height: number;
	}>;
	/** Spawn / fast-travel vantage point inside the room */
	vantagePos: Vec3;
	vantageLookAt: Vec3;
	/** True when any agent in this room needs attention */
	hasAlert: boolean;
	alertCount: number;
	busyCount: number;
	agentCount: number;
}

export interface WallSegment {
	cx: number;
	cz: number;
	width: number;
	height: number;
	depth: number;
	baseY?: number;
	kind: "corridor" | "room" | "lobby" | "trim";
}

export interface WeaponPickupSpec {
	kind: WeaponKind;
	label: string;
	pos: Vec3;
}

export interface WeaponsRoomSpec {
	minX: number;
	maxX: number;
	minZ: number;
	maxZ: number;
	ceilingY: number;
	center: Vec3;
	door: DoorSpec;
	pickups: WeaponPickupSpec[];
	vantagePos: Vec3;
	vantageLookAt: Vec3;
}

export interface BossOfficeSpec {
	minX: number;
	maxX: number;
	minZ: number;
	maxZ: number;
	ceilingY: number;
	center: Vec3;
	door: DoorSpec;
	deskPos: Vec3;
	/** Executive leather chair position behind the walnut desk */
	chairPos: Vec3;
	/** Manager's Computer terminal on top of the walnut executive desk */
	managerPcPos: Vec3;
	/** Standing point directly in front of the Boss's desk where agents place/take folders */
	dropStandPos: Vec3;
	/** Dedicated spaced standing slots in front of the Boss's desk so visiting agents never overlap. */
	standSlots: Array<{ pos: Vec3; facingYaw: number }>;
	/** 6 physical work-folder drop slots resting on top of the walnut executive desk */
	folderSlots: Vec3[];
	vantagePos: Vec3;
	vantageLookAt: Vec3;
}

export interface ConferenceRoomSpec {
	id: string;
	label: string;
	side: "north" | "west" | "east";
	minX: number;
	maxX: number;
	minZ: number;
	maxZ: number;
	ceilingY: number;
	center: Vec3;
	door: DoorSpec;
	tablePos: Vec3;
	whiteboardPos: Vec3;
	managerSeatPos: Vec3;
	seatSlots: Array<{ pos: Vec3; facingYaw: number }>;
	vantagePos: Vec3;
	vantageLookAt: Vec3;
}

export interface CoffeeRoomSpec {
	minX: number;
	maxX: number;
	minZ: number;
	maxZ: number;
	ceilingY: number;
	center: Vec3;
	door: DoorSpec;
	counterPos: Vec3;
	tables: Vec3[];
	coolerPos: Vec3;
	socialSlots: Array<{ pos: Vec3; facingYaw: number; tableIndex: number }>;
	vantagePos: Vec3;
	vantageLookAt: Vec3;
}

export interface FloorLayout {
	lobby: {
		minX: number;
		maxX: number;
		minZ: number;
		maxZ: number;
		ceilingY: number;
		spawnPos: Vec3;
		spawnYaw: number;
		receptionDeskPos: Vec3;
		fleetBoardPos: Vec3;
		fleetBoardYaw: number;
	};
	bossOffice: BossOfficeSpec;
	weaponsRoom: WeaponsRoomSpec;
	conferenceRoom: ConferenceRoomSpec;
	conferenceRooms: ConferenceRoomSpec[];
	coffeeRoom: CoffeeRoomSpec;
	corridor: {
		minX: number;
		maxX: number;
		minZ: number;
		maxZ: number;
		ceilingY: number;
		width: number;
	};
	rooms: RoomSpec[];
	desksByKey: Map<string, DeskSlot>;
	desksByAgent: Map<string, DeskSlot>;
	colliders: AABB[];
	walls: WallSegment[];
	tubeManifoldY: number;
	/** World points forming the corridor ceiling pneumatic spine */
	tubeSpine: Vec3[];
	bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
}

export const PLAYER_EYE_HEIGHT = 1.68;
export const PLAYER_RADIUS = 0.36;
export const DESK_HEIGHT = 0.74;
export const CLUSTER_PITCH = 6.8;
export const CORRIDOR_WIDTH = 3.0;
export const CORRIDOR_CEILING_Y = 2.95;
export const ROOM_CEILING_Y = 3.25;
export const DOOR_WIDTH = 1.8;
export const DOOR_HEIGHT = 2.36;
export const WALL_THICKNESS = 0.22;
export const TUBE_Y = 2.83;
/** Terminal origin from the island centre, along the seat's facing axis. */
export const TERMINAL_FROM_CENTER = 0.9;
/** Chair origin from the island centre: the seated clips reach the keyboard from exactly this distance. */
export const SEAT_FROM_CENTER = TERMINAL_FROM_CENTER + CHARACTER_CLIPS.seatToTerminal;
/** Walnut slab top of the Boss's desk (boss-desk.glb). */
export const BOSS_DESK_TOP_Y = CHARACTER_CLIPS.bossDeskTopY;

export function slugifyProject(raw: string): string {
	const cleaned = raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return cleaned || "general";
}

export function buildFloorLayout(
	agents: OfficeAgent[],
	extraProjects: string[] = [],
	deskOverrides: Record<string, string> = {},
	roomOrder: string[] = [],
): FloorLayout {
	// Group agents by project
	const projectMap = new Map<string, { name: string; cwd: string | null; agents: OfficeAgent[] }>();
	for (const a of agents) {
		const name = a.project?.trim() || "GENERAL";
		const id = slugifyProject(name);
		let bucket = projectMap.get(id);
		if (!bucket) {
			bucket = { name, cwd: a.cwd, agents: [] };
			projectMap.set(id, bucket);
		}
		bucket.agents.push(a);
		if (!bucket.cwd && a.cwd) bucket.cwd = a.cwd;
	}
	for (const ep of extraProjects) {
		const id = slugifyProject(ep);
		if (!projectMap.has(id)) {
			projectMap.set(id, { name: ep, cwd: null, agents: [] });
		}
	}
	// Show 2 starter wings only when no real projects or agents exist yet
	if (projectMap.size === 0) {
		projectMap.set("engineering", { name: "ENGINEERING", cwd: null, agents: [] });
		projectMap.set("research", { name: "SYSTEMS", cwd: null, agents: [] });
	}

	const orderIndex = new Map(roomOrder.map((id, idx) => [id, idx]));
	const entries = [...projectMap.entries()].sort((a, b) => {
		const ia = orderIndex.get(a[0]);
		const ib = orderIndex.get(b[0]);
		if (ia !== undefined && ib !== undefined) return ia - ib;
		if (ia !== undefined) return -1;
		if (ib !== undefined) return 1;
		return a[0].localeCompare(b[0]);
	});

	// Central Reception Lobby at z in [-5, 5], x in [-5.2, 5.2]
	const lobbyHalfX = 5.2;
	const lobbyMinZ = -5.0;
	const lobbyMaxZ = 5.0;
	const corrHalfX = CORRIDOR_WIDTH * 0.5; // 1.5 m -> 3.0 m wide corridor
	const corrStartZ = lobbyMinZ; // Corridor runs north (-Z) from lobby

	// Coffee Room sits off East corridor north of Lobby (-5.8 .. -14.0)
	const coffeeMaxZ = corrStartZ - 0.8;
	const coffeeMinZ = coffeeMaxZ - 8.2;

	// Precompute each wing's balanced 2D cluster grid (1 agent -> compact 9.8m studio; 100 agents -> 6x5 hall)
	const entryMeta = entries.map(([id, bucket], i) => {
		const numClusters = Math.max(1, Math.ceil((bucket.agents.length + 1) / 4));
		const gridRows = numClusters <= 2 ? 1 : Math.max(2, Math.floor(Math.sqrt(numClusters)));
		const gridCols = Math.ceil(numClusters / gridRows);
		const roomDepthX =
			numClusters === 1
				? bucket.agents.length <= 1
					? 9.8
					: 11.4
				: 11.4 + (gridCols - 1) * CLUSTER_PITCH;
		const roomLengthZ =
			numClusters === 1
				? bucket.agents.length <= 1
					? 9.8
					: 11.4
				: 11.4 + (gridRows - 1) * CLUSTER_PITCH;
		const side: "west" | "east" = i % 2 === 0 ? "west" : "east";
		return { id, bucket, side, numClusters, gridCols, gridRows, roomDepthX, roomLengthZ };
	});

	const rowCentersZ = new Array<number>(entryMeta.length);
	let cursorMaxZ = coffeeMinZ - 1.4; // >= 0.96m outer air gap north of Coffee Room
	for (let r = 0; r < entryMeta.length; r += 2) {
		const west = entryMeta[r]!;
		const east = entryMeta[r + 1];
		const rowLenZ = Math.max(west.roomLengthZ, east?.roomLengthZ ?? 0);
		const rowCenterZ = cursorMaxZ - rowLenZ * 0.5;
		rowCentersZ[r] = rowCenterZ;
		if (east) rowCentersZ[r + 1] = rowCenterZ;
		cursorMaxZ -= rowLenZ + 1.4;
	}

	const rooms: RoomSpec[] = [];
	const desksByKey = new Map<string, DeskSlot>();
	const desksByAgent = new Map<string, DeskSlot>();
	const colliders: AABB[] = [];
	const walls: WallSegment[] = [];

	// Extra side Conference Rooms — keep Main Boardroom A ALWAYS reserved exclusively for Manager Meetings!
	const huddleTeamCount = agents.filter((a) => a.subagentsRunning > 0).length;
	const extraConfCount = huddleTeamCount;
	const extraConfPlacements: Array<{
		idx: number;
		id: string;
		label: string;
		side: "west" | "east";
		centerZ: number;
	}> = [];
	for (let k = 0; k < extraConfCount; k += 2) {
		const rowLenZ = 8.4;
		const rowCenterZ = cursorMaxZ - rowLenZ * 0.5;
		const sideA: "west" | "east" = "west";
		extraConfPlacements.push({
			idx: k + 1,
			id: `conference-room-${k + 2}`,
			label: `CONFERENCE ROOM ${String.fromCharCode(66 + k)}`,
			side: sideA,
			centerZ: rowCenterZ,
		});
		if (k + 1 < extraConfCount) {
			extraConfPlacements.push({
				idx: k + 2,
				id: `conference-room-${k + 3}`,
				label: `CONFERENCE ROOM ${String.fromCharCode(66 + k + 1)}`,
				side: "east",
				centerZ: rowCenterZ,
			});
		}
		cursorMaxZ -= rowLenZ + 1.4;
	}

	const corrEndZ = cursorMaxZ - 2.2;

	// Build each project room paired West / East along main clinical white corridor
	for (let i = 0; i < entryMeta.length; i++) {
		const { id, bucket, side, numClusters, gridCols, gridRows, roomDepthX, roomLengthZ } = entryMeta[i]!;
		const roomCenterZ = rowCentersZ[i]!;

		const doorX = side === "west" ? -corrHalfX : corrHalfX;
		const minX = side === "west" ? -corrHalfX - WALL_THICKNESS - roomDepthX : corrHalfX + WALL_THICKNESS;
		const maxX = side === "west" ? -corrHalfX - WALL_THICKNESS : corrHalfX + WALL_THICKNESS + roomDepthX;
		const minZ = roomCenterZ - roomLengthZ * 0.5;
		const maxZ = roomCenterZ + roomLengthZ * 0.5;
		const normalX = side === "west" ? 1 : -1;
		const doorYaw = side === "west" ? Math.PI / 2 : -Math.PI / 2;

		const door: DoorSpec = {
			roomId: id,
			project: bucket.name,
			pos: { x: doorX, y: 0, z: roomCenterZ },
			normalX,
			normalZ: 0,
			yaw: doorYaw,
			width: DOOR_WIDTH,
			height: DOOR_HEIGHT,
			signPos: {
				x: side === "west" ? -corrHalfX + 0.06 : corrHalfX - 0.06,
				y: 2.58,
				z: roomCenterZ,
			},
			approachPos: {
				x: side === "west" ? 0.55 : -0.55,
				y: 0,
				z: roomCenterZ + 1.8,
			},
		};

		// Place 4-desk diamond clusters on a balanced 2D grid, filling cells closest to the door first
		const colStart = (gridCols - 1) * 0.5;
		const rowStart = (gridRows - 1) * 0.5;
		const roomCenterX = (minX + maxX) * 0.5;
		const gridCells: Array<{ col: number; row: number; score: number }> = [];
		for (let col = 0; col < gridCols; col++) {
			for (let row = 0; row < gridRows; row++) {
				gridCells.push({ col, row, score: col * 1.25 + Math.abs(row - rowStart) });
			}
		}
		gridCells.sort((a, b) => a.score - b.score || a.row - b.row);

		const clusterCenters: Vec3[] = [];
		const desks: DeskSlot[] = [];
		for (let c = 0; c < numClusters; c++) {
			const cell = gridCells[c]!;
			const cx =
				numClusters === 1
					? roomCenterX
					: side === "west"
						? roomCenterX + (colStart - cell.col) * CLUSTER_PITCH
						: roomCenterX + (cell.col - colStart) * CLUSTER_PITCH;
			const cz = roomCenterZ + (cell.row - rowStart) * CLUSTER_PITCH;
			clusterCenters.push({ x: cx, y: 0, z: cz });

			// 4 seats facing inward toward diamond desk center
			const seatOffsets: Array<{ ox: number; oz: number; tx: number; tz: number; yaw: number }> = [
				// Seat 0: south side facing north (-Z)
				{ ox: 0.62, oz: SEAT_FROM_CENTER, tx: 0.62, tz: TERMINAL_FROM_CENTER, yaw: Math.PI },
				// Seat 1: north side facing south (+Z)
				{ ox: -0.62, oz: -SEAT_FROM_CENTER, tx: -0.62, tz: -TERMINAL_FROM_CENTER, yaw: 0 },
				// Seat 2: east side facing west (-X)
				{ ox: SEAT_FROM_CENTER, oz: -0.62, tx: TERMINAL_FROM_CENTER, tz: -0.62, yaw: -Math.PI / 2 },
				// Seat 3: west side facing east (+X)
				{ ox: -SEAT_FROM_CENTER, oz: 0.62, tx: -TERMINAL_FROM_CENTER, tz: 0.62, yaw: Math.PI / 2 },
			];

			for (let s = 0; s < 4; s++) {
				const off = seatOffsets[s]!;
				const deskIndex = c * 4 + s;
				const key = `${id}:${deskIndex}`;
				const seatPos = { x: cx + off.ox, y: 0, z: cz + off.oz };
				const terminalPos = { x: cx + off.tx, y: DESK_HEIGHT, z: cz + off.tz };
				const backX = -Math.sin(off.yaw) * 0.85;
				const backZ = -Math.cos(off.yaw) * 0.85;
				const standPos = { x: seatPos.x + backX, y: 0, z: seatPos.z + backZ };
				const slot: DeskSlot = {
					key,
					roomId: id,
					deskIndex,
					clusterIndex: c,
					seatIndex: s,
					seatPos,
					terminalPos,
					facingYaw: off.yaw,
					standPos,
					badgePos: { x: seatPos.x, y: 2.02, z: seatPos.z },
					tubeDropTop: { x: cx, y: TUBE_Y, z: cz },
					tubeDropBottom: { x: cx, y: DESK_HEIGHT + 0.56, z: cz },
					agentId: null,
				};
				desks.push(slot);
				desksByKey.set(key, slot);
			}

			// Desk cluster collider (leaves chair aisles clear!)
			colliders.push({
				minX: cx - 1.42,
				maxX: cx + 1.42,
				minZ: cz - 1.42,
				maxZ: cz + 1.42,
				label: `desk-${id}-${c}`,
			});
		}

		// Assign agents to desks (honoring desk overrides first)
		const unassigned: OfficeAgent[] = [];
		for (const agent of bucket.agents) {
			const overrideKey = deskOverrides[agent.id] ?? agent.deskKey;
			if (overrideKey) {
				const slot = desks.find((d) => d.key === overrideKey && !d.agentId);
				if (slot) {
					slot.agentId = agent.id;
					desksByAgent.set(agent.id, slot);
					continue;
				}
			}
			unassigned.push(agent);
		}
		for (const agent of unassigned) {
			const free = desks.find((d) => !d.agentId);
			if (free) {
				free.agentId = agent.id;
				desksByAgent.set(agent.id, free);
			}
		}

		const farWallX = side === "west" ? minX : maxX;
		const farYaw = side === "west" ? Math.PI / 2 : -Math.PI / 2;
		const paintings = [
			{
				pos: { x: farWallX + (side === "west" ? 0.055 : -0.055), y: 1.82, z: roomCenterZ },
				yaw: farYaw,
				textureIndex: i % 4,
				width: 2.2,
				height: 1.24,
			},
			{
				pos: { x: (minX + maxX) * 0.5, y: 1.82, z: minZ + 0.055 },
				yaw: 0,
				textureIndex: (i + 1) % 4,
				width: 1.85,
				height: 1.04,
			},
			{
				pos: { x: (minX + maxX) * 0.5, y: 1.82, z: maxZ - 0.055 },
				yaw: Math.PI,
				textureIndex: (i + 2) % 4,
				width: 1.85,
				height: 1.04,
			},
		];

		// Room walls (north, south, far, and corridor wall split around doorway)
		const wallH = ROOM_CEILING_Y;
		// Far wall
		addWall(walls, colliders, farWallX + (side === "west" ? -WALL_THICKNESS / 2 : WALL_THICKNESS / 2), roomCenterZ, WALL_THICKNESS, wallH, roomLengthZ + WALL_THICKNESS * 2, "room");
		// North wall
		addWall(walls, colliders, (minX + maxX) * 0.5, minZ - WALL_THICKNESS / 2, roomDepthX, wallH, WALL_THICKNESS, "room");
		// South wall
		addWall(walls, colliders, (minX + maxX) * 0.5, maxZ + WALL_THICKNESS / 2, roomDepthX, wallH, WALL_THICKNESS, "room");
		// Corridor-facing doorway wall (split left/right + lintel above door)
		const halfGap = DOOR_WIDTH * 0.5;
		const wallX = side === "west" ? -corrHalfX - WALL_THICKNESS / 2 : corrHalfX + WALL_THICKNESS / 2;
		const northSegLen = roomCenterZ - halfGap - minZ;
		if (northSegLen > 0.1) {
			addWall(walls, colliders, wallX, minZ + northSegLen * 0.5, WALL_THICKNESS, wallH, northSegLen, "room");
		}
		const southSegLen = maxZ - (roomCenterZ + halfGap);
		if (southSegLen > 0.1) {
			addWall(walls, colliders, wallX, roomCenterZ + halfGap + southSegLen * 0.5, WALL_THICKNESS, wallH, southSegLen, "room");
		}
		// Header lintel above door (no floor collider so player walks cleanly through!)
		walls.push({
			cx: wallX,
			cz: roomCenterZ,
			width: WALL_THICKNESS,
			height: wallH - DOOR_HEIGHT,
			depth: DOOR_WIDTH,
			baseY: DOOR_HEIGHT,
			kind: "room",
		});

		const alertCount = bucket.agents.filter((a) => a.status === "needs-you" || a.needsYou !== null).length;
		const busyCount = bucket.agents.filter((a) => a.status === "busy").length;

		const vantagePos = {
			x: side === "west" ? maxX - 1.65 : minX + 1.65,
			y: 0,
			z: Math.min(maxZ - 1.65, roomCenterZ + 2.4),
		};
		const vantageLookAt = {
			x: clusterCenters[0]!.x,
			y: 1.05,
			z: clusterCenters[0]!.z,
		};

		rooms.push({
			id,
			project: bucket.name,
			displayName: bucket.name.toUpperCase(),
			cwd: bucket.cwd,
			side,
			minX,
			maxX,
			minZ,
			maxZ,
			ceilingY: ROOM_CEILING_Y,
			center: { x: (minX + maxX) * 0.5, y: 0, z: roomCenterZ },
			door,
			clusterCenters,
			gridCols,
			gridRows,
			desks,
			paintings,
			vantagePos,
			vantageLookAt,
			hasAlert: alertCount > 0,
			alertCount,
			busyCount,
			agentCount: bucket.agents.length,
		});
	}

	// --- Severance Coffee Room / Break Lounge off East side of corridor north of Lobby ---
	const coffeeMinX = corrHalfX + WALL_THICKNESS;
	const coffeeMaxX = coffeeMinX + 8.6;
	const coffeeCenterZ = (coffeeMinZ + coffeeMaxZ) * 0.5;
	const coffeeCeilingY = 3.25;
	const coffeeDoorHalf = DOOR_WIDTH * 0.5;
	const coffeeWallX = corrHalfX + WALL_THICKNESS / 2;
	// Outer Coffee Room walls (East, North, South)
	addWall(walls, colliders, coffeeMaxX + WALL_THICKNESS / 2, coffeeCenterZ, WALL_THICKNESS, coffeeCeilingY, coffeeMaxZ - coffeeMinZ + WALL_THICKNESS * 2, "room");
	addWall(walls, colliders, (coffeeMinX + coffeeMaxX) * 0.5, coffeeMinZ - WALL_THICKNESS / 2, coffeeMaxX - coffeeMinX, coffeeCeilingY, WALL_THICKNESS, "room");
	addWall(walls, colliders, (coffeeMinX + coffeeMaxX) * 0.5, coffeeMaxZ + WALL_THICKNESS / 2, coffeeMaxX - coffeeMinX, coffeeCeilingY, WALL_THICKNESS, "room");
	// Corridor-facing West wall split around open 1.8m portal + lintel
	const coffeeNorthSeg = coffeeCenterZ - coffeeDoorHalf - coffeeMinZ;
	if (coffeeNorthSeg > 0.1) {
		addWall(walls, colliders, coffeeWallX, coffeeMinZ + coffeeNorthSeg * 0.5, WALL_THICKNESS, coffeeCeilingY, coffeeNorthSeg, "room");
	}
	const coffeeSouthSeg = coffeeMaxZ - (coffeeCenterZ + coffeeDoorHalf);
	if (coffeeSouthSeg > 0.1) {
		addWall(walls, colliders, coffeeWallX, coffeeCenterZ + coffeeDoorHalf + coffeeSouthSeg * 0.5, WALL_THICKNESS, coffeeCeilingY, coffeeSouthSeg, "room");
	}
	walls.push({
		cx: coffeeWallX,
		cz: coffeeCenterZ,
		width: WALL_THICKNESS,
		height: coffeeCeilingY - DOOR_HEIGHT,
		depth: DOOR_WIDTH,
		baseY: DOOR_HEIGHT,
		kind: "room",
	});
	// Counter, two bistro tables, and corner water cooler colliders
	const coffeeCounterPos = { x: coffeeMaxX - 0.58, y: 0, z: coffeeCenterZ };
	colliders.push({
		minX: coffeeMaxX - 1.05,
		maxX: coffeeMaxX - 0.1,
		minZ: coffeeCenterZ - 2.6,
		maxZ: coffeeCenterZ + 2.6,
		label: "coffee-counter",
	});
	const coffeeTableA = { x: coffeeMinX + 3.0, y: 0, z: coffeeCenterZ - 1.7 };
	const coffeeTableB = { x: coffeeMinX + 3.0, y: 0, z: coffeeCenterZ + 1.7 };
	for (const tbl of [coffeeTableA, coffeeTableB]) {
		colliders.push({
			minX: tbl.x - 0.56,
			maxX: tbl.x + 0.56,
			minZ: tbl.z - 0.56,
			maxZ: tbl.z + 0.56,
			label: "coffee-table",
		});
	}
	const coffeeCoolerPos = { x: coffeeMinX + 0.72, y: 0, z: coffeeMinZ + 0.72 };
	colliders.push({
		minX: coffeeCoolerPos.x - 0.38,
		maxX: coffeeCoolerPos.x + 0.38,
		minZ: coffeeCoolerPos.z - 0.38,
		maxZ: coffeeCoolerPos.z + 0.38,
		label: "water-cooler",
	});
	const slotRadius = 1.05;
	const mkSlot = (tbl: Vec3, tableIndex: number, ang: number) => ({
		pos: { x: tbl.x + Math.sin(ang) * slotRadius, y: 0, z: tbl.z + Math.cos(ang) * slotRadius },
		facingYaw: ang + Math.PI,
		tableIndex,
	});
	const coffeeSocialSlots = [
		mkSlot(coffeeTableA, 0, Math.PI * 0.25),
		mkSlot(coffeeTableA, 0, -Math.PI * 0.55),
		mkSlot(coffeeTableA, 0, Math.PI * 0.92),
		mkSlot(coffeeTableB, 1, Math.PI * 0.75),
		mkSlot(coffeeTableB, 1, -Math.PI * 0.45),
		mkSlot(coffeeTableB, 1, Math.PI * 0.08),
	];
	const coffeeRoom: CoffeeRoomSpec = {
		minX: coffeeMinX,
		maxX: coffeeMaxX,
		minZ: coffeeMinZ,
		maxZ: coffeeMaxZ,
		ceilingY: coffeeCeilingY,
		center: { x: (coffeeMinX + coffeeMaxX) * 0.5, y: 0, z: coffeeCenterZ },
		door: {
			roomId: "coffee-room",
			project: "COFFEE ROOM",
			pos: { x: corrHalfX, y: 0, z: coffeeCenterZ },
			normalX: -1,
			normalZ: 0,
			yaw: -Math.PI / 2,
			width: DOOR_WIDTH,
			height: DOOR_HEIGHT,
			signPos: { x: corrHalfX - 0.06, y: 2.58, z: coffeeCenterZ },
			approachPos: { x: corrHalfX - 1.4, y: 0, z: coffeeCenterZ },
		},
		counterPos: coffeeCounterPos,
		tables: [coffeeTableA, coffeeTableB],
		coolerPos: coffeeCoolerPos,
		socialSlots: coffeeSocialSlots,
		vantagePos: { x: coffeeMinX + 1.0, y: 0, z: coffeeMaxZ - 1.15 },
		vantageLookAt: { x: coffeeMaxX - 1.6, y: 1.05, z: coffeeCenterZ - 0.6 },
	};

	// --- Extra side Conference Rooms (West/East off corridor) for concurrent subagent teams ---
	const extraConfRooms: ConferenceRoomSpec[] = [];
	for (const ec of extraConfPlacements) {
		const depthX = 9.4;
		const lenZ = 8.4;
		const ecMinX = ec.side === "west" ? -corrHalfX - WALL_THICKNESS - depthX : corrHalfX + WALL_THICKNESS;
		const ecMaxX = ec.side === "west" ? -corrHalfX - WALL_THICKNESS : corrHalfX + WALL_THICKNESS + depthX;
		const ecMinZ = ec.centerZ - lenZ * 0.5;
		const ecMaxZ = ec.centerZ + lenZ * 0.5;
		const ecCx = (ecMinX + ecMaxX) * 0.5;
		const ecWallH = 3.25;
		const farX = ec.side === "west" ? ecMinX : ecMaxX;
		addWall(walls, colliders, farX + (ec.side === "west" ? -WALL_THICKNESS / 2 : WALL_THICKNESS / 2), ec.centerZ, WALL_THICKNESS, ecWallH, lenZ + WALL_THICKNESS * 2, "room");
		addWall(walls, colliders, ecCx, ecMinZ - WALL_THICKNESS / 2, depthX, ecWallH, WALL_THICKNESS, "room");
		addWall(walls, colliders, ecCx, ecMaxZ + WALL_THICKNESS / 2, depthX, ecWallH, WALL_THICKNESS, "room");
		const doorHalf = DOOR_WIDTH * 0.5;
		const dWallX = ec.side === "west" ? -corrHalfX - WALL_THICKNESS / 2 : corrHalfX + WALL_THICKNESS / 2;
		const nSeg = ec.centerZ - doorHalf - ecMinZ;
		if (nSeg > 0.1) addWall(walls, colliders, dWallX, ecMinZ + nSeg * 0.5, WALL_THICKNESS, ecWallH, nSeg, "room");
		const sSeg = ecMaxZ - (ec.centerZ + doorHalf);
		if (sSeg > 0.1) addWall(walls, colliders, dWallX, ec.centerZ + doorHalf + sSeg * 0.5, WALL_THICKNESS, ecWallH, sSeg, "room");
		walls.push({
			cx: dWallX,
			cz: ec.centerZ,
			width: WALL_THICKNESS,
			height: ecWallH - DOOR_HEIGHT,
			depth: DOOR_WIDTH,
			baseY: DOOR_HEIGHT,
			kind: "room",
		});
		// Table oriented along X-axis
		colliders.push({
			minX: ecCx - 2.26,
			maxX: ecCx + 2.26,
			minZ: ec.centerZ - 1.03,
			maxZ: ec.centerZ + 1.03,
			label: `conference-table-${ec.id}`,
		});
		const ecSeats: Array<{ pos: Vec3; facingYaw: number }> = [
			{ pos: { x: ecCx - 1.15, y: 0, z: ec.centerZ - 1.32 }, facingYaw: 0 },
			{ pos: { x: ecCx, y: 0, z: ec.centerZ - 1.32 }, facingYaw: 0 },
			{ pos: { x: ecCx + 1.15, y: 0, z: ec.centerZ - 1.32 }, facingYaw: 0 },
			{ pos: { x: ecCx - 1.15, y: 0, z: ec.centerZ + 1.32 }, facingYaw: Math.PI },
			{ pos: { x: ecCx, y: 0, z: ec.centerZ + 1.32 }, facingYaw: Math.PI },
			{ pos: { x: ecCx + 1.15, y: 0, z: ec.centerZ + 1.32 }, facingYaw: Math.PI },
			// Slot 6: lead head seat facing table from far end
			ec.side === "west"
				? { pos: { x: ecCx - 2.58, y: 0, z: ec.centerZ }, facingYaw: Math.PI / 2 }
				: { pos: { x: ecCx + 2.58, y: 0, z: ec.centerZ }, facingYaw: -Math.PI / 2 },
			// Slot 7: near end seat
			ec.side === "west"
				? { pos: { x: ecCx + 2.58, y: 0, z: ec.centerZ }, facingYaw: -Math.PI / 2 }
				: { pos: { x: ecCx - 2.58, y: 0, z: ec.centerZ }, facingYaw: Math.PI / 2 },
		];
		extraConfRooms.push({
			id: ec.id,
			label: ec.label,
			side: ec.side,
			minX: ecMinX,
			maxX: ecMaxX,
			minZ: ecMinZ,
			maxZ: ecMaxZ,
			ceilingY: ecWallH,
			center: { x: ecCx, y: 0, z: ec.centerZ },
			door: {
				roomId: ec.id,
				project: ec.label,
				pos: { x: ec.side === "west" ? -corrHalfX : corrHalfX, y: 0, z: ec.centerZ },
				normalX: ec.side === "west" ? 1 : -1,
				normalZ: 0,
				yaw: ec.side === "west" ? Math.PI / 2 : -Math.PI / 2,
				width: DOOR_WIDTH,
				height: DOOR_HEIGHT,
				signPos: { x: ec.side === "west" ? -corrHalfX + 0.06 : corrHalfX - 0.06, y: 2.58, z: ec.centerZ },
				approachPos: { x: ec.side === "west" ? 0.55 : -0.55, y: 0, z: ec.centerZ + 1.6 },
			},
			tablePos: { x: ecCx, y: 0, z: ec.centerZ },
			whiteboardPos: { x: ec.side === "west" ? ecMinX + 0.08 : ecMaxX - 0.08, y: 1.88, z: ec.centerZ },
			managerSeatPos: { x: ec.side === "west" ? ecMaxX - 1.2 : ecMinX + 1.2, y: 0, z: ec.centerZ },
			seatSlots: ecSeats,
			vantagePos: { x: ec.side === "west" ? ecMaxX - 1.25 : ecMinX + 1.25, y: 0, z: ecMaxZ - 1.25 },
			vantageLookAt: { x: ecCx, y: 1.05, z: ec.centerZ },
		});
	}

	// Build corridor continuous side-wall segments between room portals (including East Coffee Room & extra Conference Rooms)
	for (const side of ["west", "east"] as const) {
		const openings = [
			...rooms.filter((r) => r.side === side).map((r) => ({ minZ: r.minZ, maxZ: r.maxZ })),
			...extraConfRooms.filter((c) => c.side === side).map((c) => ({ minZ: c.minZ, maxZ: c.maxZ })),
		];
		if (side === "east") {
			openings.push({ minZ: coffeeMinZ, maxZ: coffeeMaxZ });
		}
		openings.sort((a, b) => b.maxZ - a.maxZ); // nearest lobby first (larger Z)
		const wx = side === "west" ? -corrHalfX - WALL_THICKNESS / 2 : corrHalfX + WALL_THICKNESS / 2;
		let cursorZ = corrStartZ - WALL_THICKNESS;
		for (const r of openings) {
			const gapLen = cursorZ - r.maxZ;
			if (gapLen > 0.05) {
				addWall(walls, colliders, wx, r.maxZ + gapLen * 0.5, WALL_THICKNESS, CORRIDOR_CEILING_Y, gapLen, "corridor");
			}
			cursorZ = r.minZ;
		}
		const tailLen = cursorZ - corrEndZ;
		if (tailLen > 0.05) {
			addWall(walls, colliders, wx, corrEndZ + tailLen * 0.5, WALL_THICKNESS, CORRIDOR_CEILING_Y, tailLen, "corridor");
		}
	}

	// Far North corridor wall split around double-wide Conference Room doorway (x in [-0.9, 0.9])
	const confDoorW = 1.8;
	const confShoulderW = (CORRIDOR_WIDTH + WALL_THICKNESS * 2 - confDoorW) * 0.5;
	addWall(walls, colliders, -(confDoorW * 0.5 + confShoulderW * 0.5), corrEndZ - WALL_THICKNESS / 2, confShoulderW, CORRIDOR_CEILING_Y, WALL_THICKNESS, "corridor");
	addWall(walls, colliders, confDoorW * 0.5 + confShoulderW * 0.5, corrEndZ - WALL_THICKNESS / 2, confShoulderW, CORRIDOR_CEILING_Y, WALL_THICKNESS, "corridor");
	walls.push({
		cx: 0,
		cz: corrEndZ - WALL_THICKNESS / 2,
		width: confDoorW,
		height: CORRIDOR_CEILING_Y - DOOR_HEIGHT,
		depth: WALL_THICKNESS,
		baseY: DOOR_HEIGHT,
		kind: "corridor",
	});

	// --- Severance Conference Room at North end of Severed Corridor ---
	const confMaxZ = corrEndZ - WALL_THICKNESS;
	const confMinZ = confMaxZ - 9.2;
	const confMinX = -5.6;
	const confMaxX = 5.6;
	const confCenterZ = (confMinZ + confMaxZ) * 0.5;
	const confCeilingY = 3.25;
	const confSideWingW = confMaxX - corrHalfX;
	addWall(walls, colliders, confMinX - WALL_THICKNESS / 2, confCenterZ, WALL_THICKNESS, confCeilingY, confMaxZ - confMinZ, "room");
	addWall(walls, colliders, confMaxX + WALL_THICKNESS / 2, confCenterZ, WALL_THICKNESS, confCeilingY, confMaxZ - confMinZ, "room");
	addWall(walls, colliders, 0, confMinZ - WALL_THICKNESS / 2, confMaxX - confMinX + WALL_THICKNESS * 2, confCeilingY, WALL_THICKNESS, "room");
	// South flanking shoulders inside Conference Room outside corridor width
	addWall(walls, colliders, -(corrHalfX + WALL_THICKNESS + confSideWingW * 0.5), confMaxZ + WALL_THICKNESS / 2, confSideWingW, confCeilingY, WALL_THICKNESS, "room");
	addWall(walls, colliders, corrHalfX + WALL_THICKNESS + confSideWingW * 0.5, confMaxZ + WALL_THICKNESS / 2, confSideWingW, confCeilingY, WALL_THICKNESS, "room");
	// Boardroom table collider
	colliders.push({
		minX: -1.03,
		maxX: 1.03,
		minZ: confCenterZ - 2.26,
		maxZ: confCenterZ + 2.26,
		label: "conference-table",
	});
	// 10 seated conference slots around the walnut boardroom table (supports up to 9 project leads!)
	const confSeatSlots: Array<{ pos: Vec3; facingYaw: number }> = [
		{ pos: { x: -1.32, y: 0, z: confCenterZ + 1.47 }, facingYaw: Math.PI / 2 },
		{ pos: { x: 1.32, y: 0, z: confCenterZ + 1.47 }, facingYaw: -Math.PI / 2 },
		{ pos: { x: -1.32, y: 0, z: confCenterZ + 0.49 }, facingYaw: Math.PI / 2 },
		{ pos: { x: 1.32, y: 0, z: confCenterZ + 0.49 }, facingYaw: -Math.PI / 2 },
		{ pos: { x: -1.32, y: 0, z: confCenterZ - 0.49 }, facingYaw: Math.PI / 2 },
		{ pos: { x: 1.32, y: 0, z: confCenterZ - 0.49 }, facingYaw: -Math.PI / 2 },
		{ pos: { x: 0, y: 0, z: confCenterZ - 2.58 }, facingYaw: 0 },
		{ pos: { x: -1.32, y: 0, z: confCenterZ - 1.47 }, facingYaw: Math.PI / 2 },
		{ pos: { x: 1.32, y: 0, z: confCenterZ - 1.47 }, facingYaw: -Math.PI / 2 },
		{ pos: { x: 0, y: 0, z: confCenterZ + 2.58 }, facingYaw: Math.PI },
	];
	const conferenceRoom: ConferenceRoomSpec = {
		id: "conference-room",
		label: extraConfRooms.length > 0 ? "CONFERENCE ROOM A" : "CONFERENCE ROOM",
		side: "north",
		minX: confMinX,
		maxX: confMaxX,
		minZ: confMinZ,
		maxZ: confMaxZ,
		ceilingY: confCeilingY,
		center: { x: 0, y: 0, z: confCenterZ },
		door: {
			roomId: "conference-room",
			project: extraConfRooms.length > 0 ? "CONFERENCE ROOM A" : "CONFERENCE ROOM",
			pos: { x: 0, y: 0, z: corrEndZ },
			normalX: 0,
			normalZ: 1,
			yaw: 0,
			width: confDoorW,
			height: DOOR_HEIGHT,
			signPos: { x: 0, y: 2.58, z: corrEndZ + 0.06 },
			approachPos: { x: 0, y: 0, z: corrEndZ + 2.2 },
		},
		tablePos: { x: 0, y: 0, z: confCenterZ },
		whiteboardPos: { x: 0, y: 1.88, z: confMinZ + 0.08 },
		managerSeatPos: { x: 0, y: 0, z: confCenterZ + 3.05 },
		seatSlots: confSeatSlots,
		vantagePos: { x: 0, y: 0, z: confMaxZ - 1.15 },
		vantageLookAt: { x: 0, y: 1.05, z: confCenterZ - 1.6 },
	};
	const conferenceRooms: ConferenceRoomSpec[] = [conferenceRoom, ...extraConfRooms];

	// Lobby walls (10.4m wide x 10m deep, opening north to corridor, west to Weapons Room & east to Boss's Office!)
	const lobbyWallH = 3.4;
	const lobbyDoorZ = 0;
	const lobbyDoorHalf = DOOR_WIDTH * 0.5;
	// West lobby wall split around the Weapons Room doorway (z in [-0.62, 0.62])
	const weaponsWestWallX = -lobbyHalfX - WALL_THICKNESS / 2;
	const weaponsNorthWallLen = lobbyDoorZ - lobbyDoorHalf - lobbyMinZ;
	addWall(walls, colliders, weaponsWestWallX, lobbyMinZ + weaponsNorthWallLen * 0.5, WALL_THICKNESS, lobbyWallH, weaponsNorthWallLen, "lobby");
	const weaponsSouthWallLen = lobbyMaxZ - (lobbyDoorZ + lobbyDoorHalf);
	addWall(walls, colliders, weaponsWestWallX, lobbyDoorZ + lobbyDoorHalf + weaponsSouthWallLen * 0.5, WALL_THICKNESS, lobbyWallH, weaponsSouthWallLen, "lobby");
	walls.push({
		cx: weaponsWestWallX,
		cz: lobbyDoorZ,
		width: WALL_THICKNESS,
		height: lobbyWallH - DOOR_HEIGHT,
		depth: DOOR_WIDTH,
		baseY: DOOR_HEIGHT,
		kind: "lobby",
	});

	// East lobby wall split around the Boss's Office doorway (z in [-0.62, 0.62])
	const bossDoorZ = 0;
	const bossDoorHalf = DOOR_WIDTH * 0.5;
	const bossEastWallX = lobbyHalfX + WALL_THICKNESS / 2;
	const bossNorthWallLen = bossDoorZ - bossDoorHalf - lobbyMinZ;
	addWall(walls, colliders, bossEastWallX, lobbyMinZ + bossNorthWallLen * 0.5, WALL_THICKNESS, lobbyWallH, bossNorthWallLen, "lobby");
	const bossSouthWallLen = lobbyMaxZ - (bossDoorZ + bossDoorHalf);
	addWall(walls, colliders, bossEastWallX, bossDoorZ + bossDoorHalf + bossSouthWallLen * 0.5, WALL_THICKNESS, lobbyWallH, bossSouthWallLen, "lobby");
	// Header lintel above Boss's Office door (no collider so players & agents walk right through!)
	walls.push({
		cx: bossEastWallX,
		cz: bossDoorZ,
		width: WALL_THICKNESS,
		height: lobbyWallH - DOOR_HEIGHT,
		depth: DOOR_WIDTH,
		baseY: DOOR_HEIGHT,
		kind: "lobby",
	});

	addWall(walls, colliders, 0, lobbyMaxZ + WALL_THICKNESS / 2, lobbyHalfX * 2 + WALL_THICKNESS * 2, lobbyWallH, WALL_THICKNESS, "lobby");
	// North lobby shoulders flanking corridor opening
	const shoulderW = lobbyHalfX + WALL_THICKNESS - corrHalfX;
	addWall(walls, colliders, -corrHalfX - shoulderW * 0.5, lobbyMinZ - WALL_THICKNESS / 2, shoulderW, lobbyWallH, WALL_THICKNESS, "lobby");
	addWall(walls, colliders, corrHalfX + shoulderW * 0.5, lobbyMinZ - WALL_THICKNESS / 2, shoulderW, lobbyWallH, WALL_THICKNESS, "lobby");
	// Lobby-to-Corridor soffit bulkhead (non-colliding; supports overhead sign cleanly above corridor ceiling)
	walls.push({
		cx: 0,
		cz: lobbyMinZ - WALL_THICKNESS / 2,
		width: CORRIDOR_WIDTH,
		height: lobbyWallH - CORRIDOR_CEILING_Y,
		depth: WALL_THICKNESS,
		baseY: CORRIDOR_CEILING_Y,
		kind: "lobby",
	});

	// --- Severance Armory / Weapons Room directly off West side of Reception Lobby ---
	const weaponsMaxX = -lobbyHalfX - WALL_THICKNESS;
	const weaponsMinX = weaponsMaxX - 7.2;
	const weaponsMinZ = -4.6;
	const weaponsMaxZ = 4.6;
	const weaponsCeilingY = 3.25;
	addWall(walls, colliders, weaponsMinX - WALL_THICKNESS / 2, 0, WALL_THICKNESS, weaponsCeilingY, weaponsMaxZ - weaponsMinZ + WALL_THICKNESS * 2, "room");
	addWall(walls, colliders, (weaponsMinX + weaponsMaxX) * 0.5, weaponsMinZ - WALL_THICKNESS / 2, weaponsMaxX - weaponsMinX, weaponsCeilingY, WALL_THICKNESS, "room");
	addWall(walls, colliders, (weaponsMinX + weaponsMaxX) * 0.5, weaponsMaxZ + WALL_THICKNESS / 2, weaponsMaxX - weaponsMinX, weaponsCeilingY, WALL_THICKNESS, "room");
	// Steel workbench collider along far west wall
	colliders.push({
		minX: weaponsMinX + 0.1,
		maxX: weaponsMinX + 1.05,
		minZ: -2.4,
		maxZ: 2.4,
		label: "weapons-bench",
	});
	const weaponsRoom: WeaponsRoomSpec = {
		minX: weaponsMinX,
		maxX: weaponsMaxX,
		minZ: weaponsMinZ,
		maxZ: weaponsMaxZ,
		ceilingY: weaponsCeilingY,
		center: { x: (weaponsMinX + weaponsMaxX) * 0.5, y: 0, z: 0 },
		door: {
			roomId: "weapons-room",
			project: "WEAPONS ROOM",
			pos: { x: -lobbyHalfX, y: 0, z: lobbyDoorZ },
			normalX: 1,
			normalZ: 0,
			yaw: Math.PI / 2,
			width: DOOR_WIDTH,
			height: DOOR_HEIGHT,
			signPos: { x: -lobbyHalfX + 0.06, y: 2.58, z: lobbyDoorZ },
			approachPos: { x: -lobbyHalfX + 1.8, y: 0, z: lobbyDoorZ },
		},
		pickups: [
			{ kind: "bat", label: WEAPON_LABELS.bat, pos: { x: weaponsMinX + 0.68, y: 1.08, z: -1.35 } },
			{ kind: "saw", label: WEAPON_LABELS.saw, pos: { x: weaponsMinX + 0.68, y: 1.08, z: 0.0 } },
			{ kind: "gun", label: WEAPON_LABELS.gun, pos: { x: weaponsMinX + 0.68, y: 1.08, z: 1.35 } },
		],
		vantagePos: { x: weaponsMaxX - 1.35, y: 0, z: 2.4 },
		vantageLookAt: { x: weaponsMinX + 0.7, y: 1.15, z: 0 },
	};

	// --- Executive Boss's Office directly off East side of Reception Lobby ---
	const bossMinX = lobbyHalfX + WALL_THICKNESS;
	const bossMaxX = bossMinX + 7.2;
	const bossMinZ = -4.6;
	const bossMaxZ = 4.6;
	const bossCeilingY = 3.25;
	const bossDeskPos = { x: bossMinX + 4.3, y: 0, z: 0 };
	const bossChairPos = { x: bossDeskPos.x + 0.95, y: 0, z: bossDeskPos.z };
	const managerPcPos = { x: bossDeskPos.x + 0.14, y: BOSS_DESK_TOP_Y, z: 0.62 };
	addWall(walls, colliders, bossMaxX + WALL_THICKNESS / 2, 0, WALL_THICKNESS, bossCeilingY, bossMaxZ - bossMinZ + WALL_THICKNESS * 2, "room");
	addWall(walls, colliders, (bossMinX + bossMaxX) * 0.5, bossMinZ - WALL_THICKNESS / 2, bossMaxX - bossMinX, bossCeilingY, WALL_THICKNESS, "room");
	addWall(walls, colliders, (bossMinX + bossMaxX) * 0.5, bossMaxZ + WALL_THICKNESS / 2, bossMaxX - bossMinX, bossCeilingY, WALL_THICKNESS, "room");
	colliders.push({
		minX: bossDeskPos.x - 0.58,
		maxX: bossDeskPos.x + 0.58,
		minZ: bossDeskPos.z - 1.32,
		maxZ: bossDeskPos.z + 1.32,
		label: "boss-desk",
	});
	// 6 neatly arranged manila work-folder drop slots across the west edge of the Boss's walnut desk (clear of Manager PC at z=+0.68)
	const folderSlots: Vec3[] = [
		{ x: bossDeskPos.x - 0.24, y: 0.785, z: -0.92 },
		{ x: bossDeskPos.x - 0.24, y: 0.785, z: -0.44 },
		{ x: bossDeskPos.x - 0.24, y: 0.785, z: 0.04 },
		{ x: bossDeskPos.x + 0.14, y: 0.785, z: -0.92 },
		{ x: bossDeskPos.x + 0.14, y: 0.785, z: -0.44 },
		{ x: bossDeskPos.x + 0.14, y: 0.785, z: 0.04 },
	];
	const bossSlot = (dx: number, z: number): { pos: Vec3; facingYaw: number } => {
		const pos = { x: bossDeskPos.x - dx, y: 0, z };
		return {
			pos,
			facingYaw: Math.atan2(bossDeskPos.x - pos.x, bossDeskPos.z - pos.z),
		};
	};
	const bossStandSlots: Array<{ pos: Vec3; facingYaw: number }> = [
		bossSlot(1.08, 0),
		bossSlot(1.12, -0.95),
		bossSlot(1.12, 0.95),
		bossSlot(2.08, -0.52),
		bossSlot(2.08, 0.52),
		bossSlot(2.08, 1.55),
		bossSlot(1.18, 1.95),
		bossSlot(2.08, -1.55),
		bossSlot(3.0, -1.45),
		bossSlot(3.0, -0.48),
		bossSlot(3.0, 0.48),
		bossSlot(3.0, 1.45),
	];
	const bossOffice: BossOfficeSpec = {
		minX: bossMinX,
		maxX: bossMaxX,
		minZ: bossMinZ,
		maxZ: bossMaxZ,
		ceilingY: bossCeilingY,
		center: { x: (bossMinX + bossMaxX) * 0.5, y: 0, z: 0 },
		door: {
			roomId: "boss-office",
			project: "BOSS'S OFFICE",
			pos: { x: lobbyHalfX, y: 0, z: bossDoorZ },
			normalX: -1,
			normalZ: 0,
			yaw: -Math.PI / 2,
			width: DOOR_WIDTH,
			height: DOOR_HEIGHT,
			signPos: { x: lobbyHalfX - 0.06, y: 2.58, z: bossDoorZ },
			approachPos: { x: lobbyHalfX - 1.8, y: 0, z: bossDoorZ },
		},
		deskPos: bossDeskPos,
		chairPos: bossChairPos,
		managerPcPos,
		dropStandPos: bossStandSlots[0]!.pos,
		standSlots: bossStandSlots,
		folderSlots,
		vantagePos: { x: bossMinX + 1.3, y: 0, z: 2.9 },
		vantageLookAt: { x: bossDeskPos.x, y: 0.95, z: 0 },
	};

	// Lobby focal furniture colliders
	const receptionDeskPos = { x: 0, y: 0, z: -0.6 };
	colliders.push({
		minX: -1.62,
		maxX: 1.62,
		minZ: receptionDeskPos.z - 0.52,
		maxZ: receptionDeskPos.z + 0.52,
		label: "reception-desk",
	});

	// Overall world bounds
	let minX = weaponsMinX;
	let maxX = Math.max(bossMaxX, coffeeMaxX);
	for (const r of rooms) {
		minX = Math.min(minX, r.minX);
		maxX = Math.max(maxX, r.maxX);
	}
	for (const c of conferenceRooms) {
		minX = Math.min(minX, c.minX);
		maxX = Math.max(maxX, c.maxX);
	}

	const tubeSpine: Vec3[] = [
		{ x: 0, y: TUBE_Y, z: lobbyMinZ + 0.8 },
		{ x: 0, y: TUBE_Y, z: corrEndZ + 1.2 },
	];

	return {
		lobby: {
			minX: -lobbyHalfX,
			maxX: lobbyHalfX,
			minZ: lobbyMinZ,
			maxZ: lobbyMaxZ,
			ceilingY: lobbyWallH,
			spawnPos: { x: 0, y: 0, z: 3.4 },
			spawnYaw: 0, // Facing -Z (reception desk -> main corridor)
			receptionDeskPos,
			fleetBoardPos: { x: -3.35, y: 1.82, z: lobbyMinZ + 0.08 },
			fleetBoardYaw: 0,
		},
		bossOffice,
		weaponsRoom,
		conferenceRoom,
		conferenceRooms,
		coffeeRoom,
		corridor: {
			minX: -corrHalfX,
			maxX: corrHalfX,
			minZ: corrEndZ,
			maxZ: corrStartZ,
			ceilingY: CORRIDOR_CEILING_Y,
			width: CORRIDOR_WIDTH,
		},
		rooms,
		desksByKey,
		desksByAgent,
		colliders,
		walls,
		tubeManifoldY: TUBE_Y,
		tubeSpine,
		bounds: { minX, maxX, minZ: confMinZ, maxZ: lobbyMaxZ },
	};
}

function addWall(
	walls: WallSegment[],
	colliders: AABB[],
	cx: number,
	cz: number,
	width: number,
	height: number,
	depth: number,
	kind: WallSegment["kind"],
) {
	walls.push({ cx, cz, width, height, depth, kind });
	colliders.push({
		minX: cx - width * 0.5,
		maxX: cx + width * 0.5,
		minZ: cz - depth * 0.5,
		maxZ: cz + depth * 0.5,
		label: `wall-${kind}`,
	});
}

/**
 * Resolve horizontal sliding circle-vs-AABB collision so movement feels silky along walls.
 */
export function resolvePlayerCollision(
	pos: Vec3,
	radius: number,
	colliders: readonly AABB[],
): Vec3 {
	let x = pos.x;
	let z = pos.z;
	for (let iter = 0; iter < 3; iter++) {
		for (const box of colliders) {
			const nearestX = Math.max(box.minX, Math.min(x, box.maxX));
			const nearestZ = Math.max(box.minZ, Math.min(z, box.maxZ));
			const dx = x - nearestX;
			const dz = z - nearestZ;
			const distSq = dx * dx + dz * dz;
			if (distSq < radius * radius) {
				if (distSq > 1e-8) {
					const dist = Math.sqrt(distSq);
					const push = radius - dist;
					x += (dx / dist) * push;
					z += (dz / dist) * push;
				} else {
					// Inside box — push out along shallowest axis
					const penLeft = x - box.minX;
					const penRight = box.maxX - x;
					const penTop = z - box.minZ;
					const penBot = box.maxZ - z;
					const m = Math.min(penLeft, penRight, penTop, penBot);
					if (m === penLeft) x = box.minX - radius;
					else if (m === penRight) x = box.maxX + radius;
					else if (m === penTop) z = box.minZ - radius;
					else z = box.maxZ + radius;
				}
			}
		}
	}
	return { x, y: pos.y, z };
}

export function findRoomContaining(layout: FloorLayout, x: number, z: number): RoomSpec | null {
	for (const r of layout.rooms) {
		if (x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ) {
			return r;
		}
	}
	return null;
}

/**
 * Compute a smooth 3D spline from sender desk up to ceiling pneumatic manifold,
 * down the main corridor spine, and down into recipient desk cluster.
 */
export function buildMessageTubeSpline(
	layout: FloorLayout,
	fromPos: Vec3,
	toPos: Vec3,
): Vec3[] {
	const y = layout.tubeManifoldY;
	const fromRoom = findRoomContaining(layout, fromPos.x, fromPos.z);
	const toRoom = findRoomContaining(layout, toPos.x, toPos.z);
	const pts: Vec3[] = [
		{ x: fromPos.x, y: DESK_HEIGHT + 0.56, z: fromPos.z },
		{ x: fromPos.x, y, z: fromPos.z },
	];
	if (fromRoom) {
		if (Math.abs(fromPos.z - fromRoom.door.pos.z) > 0.2) {
			pts.push({ x: fromPos.x, y, z: fromRoom.door.pos.z });
		}
		pts.push({ x: fromRoom.door.pos.x * 0.4, y, z: fromRoom.door.pos.z });
	}
	const midFromZ = fromRoom ? fromRoom.door.pos.z : fromPos.z;
	const midToZ = toRoom ? toRoom.door.pos.z : toPos.z;
	pts.push({ x: 0, y, z: midFromZ });
	if (Math.abs(midToZ - midFromZ) > 0.8) {
		pts.push({ x: 0, y, z: midToZ });
	}
	if (toRoom) {
		pts.push({ x: toRoom.door.pos.x * 0.4, y, z: toRoom.door.pos.z });
		if (Math.abs(toPos.z - toRoom.door.pos.z) > 0.2) {
			pts.push({ x: toPos.x, y, z: toRoom.door.pos.z });
		}
	}
	pts.push({ x: toPos.x, y, z: toPos.z });
	pts.push({ x: toPos.x, y: DESK_HEIGHT + 0.56, z: toPos.z });
	return pts;
}

/** Check whether the line segment (x1,z1)->(x2,z2) crosses any room/corridor wall (for audio occlusion). */
export function isOccludedByWall(
	layout: FloorLayout,
	x1: number,
	z1: number,
	x2: number,
	z2: number,
): boolean {
	const zoneOf = (x: number, z: number): { id: string; door: DoorSpec } | null => {
		const r = findRoomContaining(layout, x, z);
		if (r) return { id: r.id, door: r.door };
		if (isInsideCoffeeRoom(layout, x, z)) return { id: "coffee-room", door: layout.coffeeRoom.door };
		if (isInsideBossOffice(layout, x, z)) return { id: "boss-office", door: layout.bossOffice.door };
		if (isInsideWeaponsRoom(layout, x, z)) return { id: "weapons-room", door: layout.weaponsRoom.door };
		const conf = findConferenceRoomContaining(layout, x, z);
		if (conf) return { id: conf.id, door: conf.door };
		return null;
	};
	const zA = zoneOf(x1, z1);
	const zB = zoneOf(x2, z2);
	if (zA && zB) return zA.id !== zB.id;
	// If both are in corridor/lobby, unobstructed
	if (!zA && !zB) return false;
	// One is inside a room and the other is in the corridor/lobby: check doorway alignment
	const zone = zA ?? zB;
	if (!zone) return false;
	const otherX = zA ? x2 : x1;
	const otherZ = zA ? z2 : z1;
	const distToDoor = Math.hypot(otherX - zone.door.pos.x, otherZ - zone.door.pos.z);
	return distToDoor > 2.4;
}

export function bossStandSlotAt(
	boss: BossOfficeSpec,
	slotIndex: number,
): { pos: Vec3; facingYaw: number } {
	const safe = Math.max(0, Math.floor(slotIndex));
	const base = boss.standSlots[safe];
	if (base) return base;
	const extra = safe - boss.standSlots.length;
	const cols = 3;
	const col = extra % cols;
	const row = Math.floor(extra / cols);
	const minX = boss.minX + 0.85;
	const maxX = boss.deskPos.x - 1.05;
	const xStep = cols > 1 ? (maxX - minX) / (cols - 1) : 0;
	const x = minX + col * xStep;
	const z = Math.min(boss.maxZ - 0.95, 2.55 + row * 0.9);
	return {
		pos: { x, y: 0, z },
		facingYaw: Math.atan2(boss.deskPos.x - x, boss.deskPos.z - z),
	};
}

export function isInsideBossOffice(layout: FloorLayout, x: number, z: number): boolean {
	const b = layout.bossOffice;
	return x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ;
}

export function isInsideWeaponsRoom(layout: FloorLayout, x: number, z: number): boolean {
	const w = layout.weaponsRoom;
	return x >= w.minX && x <= w.maxX && z >= w.minZ && z <= w.maxZ;
}

export function findConferenceRoomContaining(layout: FloorLayout, x: number, z: number): ConferenceRoomSpec | null {
	for (const c of layout.conferenceRooms) {
		if (x >= c.minX && x <= c.maxX && z >= c.minZ && z <= c.maxZ) {
			return c;
		}
	}
	return null;
}

export function isInsideConferenceRoom(layout: FloorLayout, x: number, z: number): boolean {
	return findConferenceRoomContaining(layout, x, z) !== null;
}

export function isInsideCoffeeRoom(layout: FloorLayout, x: number, z: number): boolean {
	const c = layout.coffeeRoom;
	return x >= c.minX && x <= c.maxX && z >= c.minZ && z <= c.maxZ;
}

export function floorSurfaceAt(layout: FloorLayout, x: number, z: number): "carpet" | "stone" | "tile" {
	if (isInsideCoffeeRoom(layout, x, z) || isInsideWeaponsRoom(layout, x, z)) return "tile";
	if (
		x >= layout.lobby.minX &&
		x <= layout.lobby.maxX &&
		z >= layout.lobby.minZ &&
		z <= layout.lobby.maxZ
	) {
		return "stone";
	}
	return "carpet";
}

function nearestRoomHorizontalAisleZ(room: RoomSpec, z: number): number {
	if (room.gridRows <= 1) {
		return z >= room.center.z ? room.maxZ - 1.3 : room.minZ + 1.3;
	}
	const candidates = [room.minZ + 1.3, room.maxZ - 1.3];
	const rowStart = (room.gridRows - 1) * 0.5;
	for (let r = 0; r < room.gridRows - 1; r++) {
		candidates.push(room.center.z + (r + 0.5 - rowStart) * CLUSTER_PITCH);
	}
	let best = candidates[0]!;
	let bestDist = Math.abs(best - z);
	for (let i = 1; i < candidates.length; i++) {
		const c = candidates[i]!;
		const d = Math.abs(c - z);
		if (d < bestDist) {
			best = c;
			bestDist = d;
		}
	}
	return best;
}

/**
 * Pure deterministic waypoint pathfinder between project desks, Boss's Office, Coffee Room,
 * Conference Room, and the Lobby elevator. Routes cleanly around diamond desk clusters,
 * reception desk, and boardroom table through open portals.
 */
export function buildAgentWalkPath(
	layout: FloorLayout,
	fromPos: Vec3,
	toPos: Vec3,
): Vec3[] {
	const pts: Vec3[] = [];
	const push = (x: number, z: number) => {
		const prev = pts[pts.length - 1];
		if (!prev || Math.hypot(prev.x - x, prev.z - z) > 0.18) {
			pts.push({ x, y: 0, z });
		}
	};

	const fromRoom = findRoomContaining(layout, fromPos.x, fromPos.z);
	const toRoom = findRoomContaining(layout, toPos.x, toPos.z);
	const fromBoss = isInsideBossOffice(layout, fromPos.x, fromPos.z);
	const toBoss = isInsideBossOffice(layout, toPos.x, toPos.z);
	const fromCoffee = isInsideCoffeeRoom(layout, fromPos.x, fromPos.z);
	const toCoffee = isInsideCoffeeRoom(layout, toPos.x, toPos.z);
	const fromConf = findConferenceRoomContaining(layout, fromPos.x, fromPos.z);
	const toConf = findConferenceRoomContaining(layout, toPos.x, toPos.z);
	const fromLobby = !fromRoom && !fromCoffee && !fromBoss && !fromConf && fromPos.z > layout.lobby.minZ;
	const toLobby = !toRoom && !toCoffee && !toBoss && !toConf && toPos.z > layout.lobby.minZ;
	const coffeeEntryX = layout.coffeeRoom.minX + 0.85;
	const coffeeDoorZ = layout.coffeeRoom.door.pos.z;

	push(fromPos.x, fromPos.z);

	if (fromRoom && toRoom && fromRoom.id === toRoom.id) {
		const inDoorX = fromRoom.side === "west" ? fromRoom.maxX - 0.65 : fromRoom.minX + 0.65;
		const fromAisleZ = nearestRoomHorizontalAisleZ(fromRoom, fromPos.z);
		const toAisleZ = nearestRoomHorizontalAisleZ(toRoom, toPos.z);
		if (Math.abs(fromAisleZ - toAisleZ) < 0.25) {
			push(fromPos.x, fromAisleZ);
			push(toPos.x, toAisleZ);
		} else {
			push(fromPos.x, fromAisleZ);
			push(inDoorX, fromAisleZ);
			push(inDoorX, toAisleZ);
			push(toPos.x, toAisleZ);
		}
		push(toPos.x, toPos.z);
		return pts;
	}

	if (fromRoom) {
		const inDoorX = fromRoom.side === "west" ? fromRoom.maxX - 0.65 : fromRoom.minX + 0.65;
		// Walk around desk cluster(s) along the nearest clear horizontal aisle
		if (Math.abs(fromPos.x - inDoorX) > 1.8) {
			const aisleZ = nearestRoomHorizontalAisleZ(fromRoom, fromPos.z);
			push(fromPos.x, aisleZ);
			push(inDoorX, aisleZ);
		}
		push(inDoorX, fromRoom.door.pos.z);
		push(0, fromRoom.door.pos.z);
	} else if (fromCoffee) {
		push(coffeeEntryX, coffeeDoorZ);
		push(0, coffeeDoorZ);
	} else if (fromConf) {
		if (fromConf.side === "north") {
			if (fromPos.z < fromConf.maxZ - 1.4) {
				const sideX = fromPos.x >= 0 ? 2.1 : -2.1;
				push(sideX, fromPos.z);
				push(sideX, fromConf.maxZ - 0.85);
			}
			push(0, fromConf.maxZ - 0.65);
			push(0, layout.corridor.minZ + 0.65);
		} else {
			const inDoorX = fromConf.side === "west" ? fromConf.maxX - 0.75 : fromConf.minX + 0.75;
			const aisleZ = fromPos.z >= fromConf.center.z ? fromConf.maxZ - 1.25 : fromConf.minZ + 1.25;
			if (Math.abs(fromPos.x - inDoorX) > 1.8) {
				push(fromPos.x, aisleZ);
				push(inDoorX, aisleZ);
			}
			push(inDoorX, fromConf.door.pos.z);
			push(0, fromConf.door.pos.z);
		}
	} else if (fromBoss) {
		push(layout.bossOffice.door.pos.x + 0.85, 0);
		push(2.85, 0);
		if (!toLobby && !toBoss) {
			push(2.35, layout.lobby.minZ + 0.65);
			push(0, layout.lobby.minZ + 0.45);
		}
	} else if (fromLobby) {
		if (toBoss) {
			push(2.35, 2.2);
			push(2.85, 0);
		} else if (!toLobby) {
			push(2.35, Math.min(fromPos.z, 3.2));
			push(2.35, 0);
			push(2.35, layout.lobby.minZ + 0.65);
			push(0, layout.lobby.minZ + 0.45);
		}
	}

	if (toBoss) {
		if (!fromLobby && !fromBoss) {
			push(0, layout.lobby.minZ + 0.45);
			push(2.35, layout.lobby.minZ + 0.65);
			push(2.85, 0);
		}
		push(layout.bossOffice.door.pos.x - 0.8, 0);
		push(layout.bossOffice.door.pos.x + 0.85, 0);
	} else if (toLobby) {
		if (fromBoss) {
			push(2.85, 0);
			push(2.35, 3.2);
		} else if (!fromLobby) {
			push(0, layout.lobby.minZ + 0.45);
			push(2.35, layout.lobby.minZ + 0.65);
			push(2.35, 0);
			push(2.35, 3.2);
		}
	} else if (toCoffee) {
		push(0, coffeeDoorZ);
		push(coffeeEntryX, coffeeDoorZ);
	} else if (toConf) {
		if (toConf.side === "north") {
			push(0, layout.corridor.minZ + 0.65);
			push(0, toConf.maxZ - 0.65);
			if (toPos.z < toConf.maxZ - 1.4) {
				const sideX = toPos.x >= 0 ? 2.1 : -2.1;
				push(sideX, toConf.maxZ - 0.85);
				push(sideX, toPos.z);
			}
		} else {
			push(0, toConf.door.pos.z);
			const inDoorX = toConf.side === "west" ? toConf.maxX - 0.75 : toConf.minX + 0.75;
			push(inDoorX, toConf.door.pos.z);
			if (Math.abs(toPos.x - inDoorX) > 1.8) {
				const aisleZ = toPos.z >= toConf.center.z ? toConf.maxZ - 1.25 : toConf.minZ + 1.25;
				push(inDoorX, aisleZ);
				push(toPos.x, aisleZ);
			}
		}
	} else if (toRoom) {
		push(0, toRoom.door.pos.z);
		const inDoorX = toRoom.side === "west" ? toRoom.maxX - 0.65 : toRoom.minX + 0.65;
		push(inDoorX, toRoom.door.pos.z);
		if (Math.abs(toPos.x - inDoorX) > 1.8) {
			const aisleZ = nearestRoomHorizontalAisleZ(toRoom, toPos.z);
			push(inDoorX, aisleZ);
			push(toPos.x, aisleZ);
		}
	}

	push(toPos.x, toPos.z);
	return pts;
}
