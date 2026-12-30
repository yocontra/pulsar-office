import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import type {
	BossFolderItem,
	ConferenceScreenContent,
	MeetingState,
	WorkMediaItem,
} from "../../../src/shared/types.ts";
import type { WeaponKind } from "../../../src/shared/firing.ts";
import { cloneTextureRepeat, type OfficeAssets } from "./AssetLoader.ts";
import {
	CORRIDOR_CEILING_Y,
	type DoorSpec,
	type FloorLayout,
	ROOM_CEILING_Y,
	type RoomSpec,
	WALL_THICKNESS,
} from "./FloorLayout.ts";
import { COUNTER_TOP_Y } from "./props/PropPlan.ts";
import { tableGlass } from "./props/Glassware.ts";
import { lathe } from "./props/PropKit.ts";
import {
	SURFACE_ALBEDO,
	applySurface,
	ceilingGeometry,
	chamferBox,
	floorGeometry,
	type SurfaceAlbedoKind,
	wallGeometry,
} from "./materials/index.ts";
import { cabinet, doorFrame, leafTexture, pedestal, pictureFrame, plantStand, roundTop, rubberPlant } from "./materials/props.ts";
import { roomCeilingGrid } from "./materials/ceilingGrid.ts";
import { coveBase, returnGrille, trofferFrame } from "./materials/fixtures.ts";
import { buildFurniture } from "./props/Furniture.ts";
import type { Fixture } from "./props/Wrecks.ts";
import { buildLaptopKit, drawLaptopScreen, LAPTOP_SCREEN } from "./props/Laptop.ts";
import { LOBBY_BENCH, LOBBY_TABLE, planFurniture } from "./props/PropPlan.ts";
import { createWeaponMesh } from "./Weapons.ts";

/** Mesh node of each weapon GLB that the rack pegs carry, and the two hold points in that mesh's frame. */
const RACK_PEG_ANCHOR: Record<WeaponKind, string> = {
	bat: "WeaponBat_BatAsh",
	saw: "WeaponSaw_SawSteel",
	gun: "WeaponGun_GunFrame",
};
const RACK_PEGS: Record<WeaponKind, Array<[number, number, number]>> = {
	bat: [
		[0, 0.02, 0],
		[0, 0.48, 0],
	],
	saw: [
		[-0.2, 0, 0],
		[0.24, 0, 0],
	],
	// Under the dust cover, and in the corner between trigger guard and grip.
	gun: [
		[0, 0, -0.085],
		[0, 0, -0.004],
	],
};
const RACK_PEG_RADIUS = 0.008;

export interface DoorController {
	spec: DoorSpec;
	beaconBulb: THREE.MeshStandardMaterial;
	bladeMat: THREE.MeshStandardMaterial;
	bladeCanvas: HTMLCanvasElement;
	bladeCtx: CanvasRenderingContext2D;
	bladeTex: THREE.CanvasTexture;
	lastAlert: boolean;
	lastCount: number;
	lastAlertCount: number;
	lastBusyCount: number;
	isAlert: boolean;
}

export interface FleetBoardController {
	canvas: HTMLCanvasElement;
	ctx: CanvasRenderingContext2D;
	tex: THREE.CanvasTexture;
	update(layout: FloorLayout, totalAgents: number, totalMessages: number): void;
}

export interface OfficeArchitecture {
	group: THREE.Group;
	doors: DoorController[];
	fleetBoard: FleetBoardController;
	alertLights: THREE.PointLight[];
	updateBossFolders(folders: BossFolderItem[]): void;
	setWeaponRackVisible(kind: WeaponKind, visible: boolean): void;
	setCeilingsVisible(visible: boolean): void;
	updateConferenceBoard(meeting: MeetingState | null, roomIndex?: number): void;
	updateConferenceHuddle(
		leadName: string,
		project: string,
		subagents: Array<{ role: string; label: string }>,
		roomIndex?: number,
		custom?: ConferenceScreenContent | null,
	): void;
	updateConferenceScreen(content: ConferenceScreenContent, roomIndex?: number): void;
	triggerElevatorCycle(kind: "arrive" | "depart"): void;
	updateConferenceDoorSign(info: { subtitle: string; badge: string; active: boolean }, roomIndex?: number): void;
	updateConferenceLaptops(seats: Array<{ seatIndex: number; label: string; colorHex?: number }>, roomIndex?: number): void;
	setConferenceSpeakerState(mode: "idle" | "agent" | "operator", roomIndex?: number): void;
	updateRoomWallArt(projectMedia: Record<string, WorkMediaItem[]>): void;
	update(
		dt: number,
		elapsed: number,
		playerPos: THREE.Vector3,
		rooms: RoomSpec[],
	): void;
	dispose(): void;
}

type SignTone = "alert" | "active" | "idle" | "vacant" | "brass" | "amber";

const SIGN_PALETTE: Record<SignTone, { bg0: string; bg1: string; bg2: string; stroke: string; dot: string; text: string; sub: string }> = {
	// One sign system: the same plate everywhere, and only the dot tells the state. A person who waits gets a red plate.
	alert: { bg0: "#6b0f17", bg1: "#741119", bg2: "#640d14", stroke: "#a8545a", dot: "#ff3b48", text: "#fbf3ea", sub: "#e6c3bf" },
	active: { bg0: "#16302a", bg1: "#18342d", bg2: "#142c26", stroke: "#6f8d80", dot: "#4fe39a", text: "#f3f1e6", sub: "#b9c9bf" },
	idle: { bg0: "#16302a", bg1: "#18342d", bg2: "#142c26", stroke: "#6f8d80", dot: "#e9e4d2", text: "#f3f1e6", sub: "#b9c9bf" },
	vacant: { bg0: "#16302a", bg1: "#18342d", bg2: "#142c26", stroke: "#5b7268", dot: "#5b7268", text: "#d5d8cc", sub: "#94a69b" },
	brass: { bg0: "#16302a", bg1: "#18342d", bg2: "#142c26", stroke: "#a58f5c", dot: "#d9c07a", text: "#f3f1e6", sub: "#b9c9bf" },
	amber: { bg0: "#16302a", bg1: "#18342d", bg2: "#142c26", stroke: "#6f8d80", dot: "#e8a15c", text: "#f3f1e6", sub: "#b9c9bf" },
};

function roomSignTone(agentCount: number, busyCount: number, alertCount: number): SignTone {
	if (alertCount > 0) return "alert";
	if (busyCount > 0) return "active";
	if (agentCount > 0) return "idle";
	return "vacant";
}

function drawHallwayBlade(
	ctx: CanvasRenderingContext2D,
	w: number,
	h: number,
	title: string,
	tone: SignTone,
	statusLabel: string,
	subtitle?: string,
) {
	const pal = SIGN_PALETTE[tone];
	const grad = ctx.createLinearGradient(0, 0, 0, h);
	grad.addColorStop(0, pal.bg0);
	grad.addColorStop(0.5, pal.bg1);
	grad.addColorStop(1, pal.bg2);
	ctx.fillStyle = grad;
	ctx.fillRect(0, 0, w, h);

	ctx.strokeStyle = pal.stroke;
	ctx.lineWidth = 6;
	ctx.strokeRect(5, 5, w - 10, h - 10);

	// Bold full-height glowing status bar on left edge for instant hallway color read
	ctx.fillStyle = pal.dot;
	ctx.fillRect(6, 6, 18, h - 12);

	// Top status dot + badge
	ctx.fillStyle = pal.dot;
	ctx.beginPath();
	ctx.arc(46, 42, 10, 0, Math.PI * 2);
	ctx.fill();

	ctx.fillStyle = pal.dot;
	ctx.textAlign = "left";
	ctx.textBaseline = "middle";
	ctx.font = '700 22px "SF Mono", Menlo, monospace';
	ctx.fillText(statusLabel.toUpperCase().slice(0, 14), 68, 43);

	// Bold primary room name
	ctx.fillStyle = pal.text;
	const shortTitle = title.toUpperCase().slice(0, 16);
	ctx.font = `700 ${shortTitle.length > 12 ? 30 : 38}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
	ctx.fillText(shortTitle, 38, subtitle ? 104 : 118);

	// Compact bottom subtitle
	if (subtitle) {
		ctx.fillStyle = pal.sub;
		ctx.font = '600 18px "SF Mono", Menlo, monospace';
		ctx.fillText(subtitle.toUpperCase().slice(0, 24), 38, 152);
	}
}

function drawFleetBoard(
	ctx: CanvasRenderingContext2D,
	w: number,
	h: number,
	layout: FloorLayout,
	totalAgents: number,
	totalMessages: number,
) {
	ctx.fillStyle = "#081412";
	ctx.fillRect(0, 0, w, h);

	// Subtle architectural grid
	ctx.strokeStyle = "rgba(102, 214, 182, 0.08)";
	ctx.lineWidth = 1;
	for (let x = 0; x < w; x += 48) {
		ctx.beginPath();
		ctx.moveTo(x, 0);
		ctx.lineTo(x, h);
		ctx.stroke();
	}
	for (let y = 0; y < h; y += 48) {
		ctx.beginPath();
		ctx.moveTo(0, y);
		ctx.lineTo(w, y);
		ctx.stroke();
	}

	// Header bar
	ctx.fillStyle = "#0f2b25";
	ctx.fillRect(0, 0, w, 92);
	ctx.strokeStyle = "#3ba98a";
	ctx.lineWidth = 2;
	ctx.beginPath();
	ctx.moveTo(0, 92);
	ctx.lineTo(w, 92);
	ctx.stroke();

	ctx.fillStyle = "#d8f8ed";
	ctx.font = '600 32px "Helvetica Neue", Helvetica, Arial, sans-serif';
	ctx.textAlign = "left";
	ctx.textBaseline = "middle";
	ctx.fillText("OPERATIONS FLOOR · LIVE STATUS", 36, 46);

	const totalAlerts = layout.rooms.reduce((acc, r) => acc + r.alertCount, 0);
	ctx.textAlign = "right";
	ctx.font = '600 22px "SF Mono", Menlo, monospace';
	ctx.fillStyle = totalAlerts > 0 ? "#ff4e5e" : "#5ef2c2";
	ctx.fillText(
		`${layout.rooms.length} ${layout.rooms.length === 1 ? "WING" : "WINGS"} · ${totalAgents} ${totalAgents === 1 ? "AGENT" : "AGENTS"} · ${totalMessages} ${totalMessages === 1 ? "MEMO" : "MEMOS"} · ${totalAlerts} ${totalAlerts === 1 ? "ALERT" : "ALERTS"}`,
		w - 36,
		46,
	);

	// Room rows — automatically switch to 2-column (7..12) or 3-column (13..24) grid
	const topY = 116;
	const nRooms = layout.rooms.length;
	const cols = nRooms > 12 ? 3 : nRooms > 6 ? 2 : 1;
	const rows = cols === 3 ? 8 : 6;
	const maxVisible = cols * rows;
	const rowH = cols === 3 ? 52 : cols === 2 ? 64 : 68;
	const gapY = cols === 3 ? 9 : cols === 2 ? 12 : 14;
	const gapX = cols === 3 ? 14 : 20;
	const colW = (w - 72 - gapX * (cols - 1)) / cols;

	layout.rooms.slice(0, maxVisible).forEach((room, idx) => {
		const col = idx % cols;
		const row = Math.floor(idx / cols);
		const x = 36 + col * (colW + gapX);
		const y = topY + row * (rowH + gapY);

		ctx.fillStyle = room.hasAlert ? "rgba(180, 16, 34, 0.24)" : "rgba(22, 66, 56, 0.35)";
		ctx.fillRect(x, y, colW, rowH);
		ctx.strokeStyle = room.hasAlert ? "#ff3b4d" : "#2e7e68";
		ctx.lineWidth = 2;
		ctx.strokeRect(x, y, colW, rowH);

		ctx.fillStyle = room.hasAlert ? "#ff3b4d" : "#5ef2c2";
		ctx.beginPath();
		ctx.arc(x + (cols === 3 ? 20 : 28), y + rowH * 0.5, cols === 3 ? 6 : 8, 0, Math.PI * 2);
		ctx.fill();

		ctx.textAlign = "left";
		ctx.fillStyle = room.hasAlert ? "#ffe6e9" : "#d8f8ed";
		ctx.font = `600 ${cols === 3 ? 16 : cols === 2 ? 20 : 26}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
		ctx.fillText(room.displayName.slice(0, cols === 3 ? 12 : cols === 2 ? 14 : 22), x + (cols === 3 ? 34 : 48), y + rowH * 0.5);

		if (cols === 1) {
			ctx.font = '500 20px "SF Mono", Menlo, monospace';
			ctx.fillStyle = room.hasAlert ? "#ff9ba3" : "#7dc8b2";
			ctx.fillText(
				`${room.side.toUpperCase()} WING  ·  ${room.busyCount} TYPING  ·  ${room.agentCount}/${room.desks.length} DESKS`,
				x + colW * 0.38,
				y + rowH * 0.5,
			);
		} else if (cols === 2) {
			ctx.font = '500 15px "SF Mono", Menlo, monospace';
			ctx.fillStyle = room.hasAlert ? "#ff9ba3" : "#7dc8b2";
			ctx.fillText(`${room.busyCount} BUSY · ${room.agentCount}/${room.desks.length}`, x + colW * 0.48, y + rowH * 0.5);
		} else {
			ctx.font = '500 13px "SF Mono", Menlo, monospace';
			ctx.fillStyle = room.hasAlert ? "#ff9ba3" : "#7dc8b2";
			ctx.fillText(`${room.agentCount}/${room.desks.length}`, x + colW * 0.56, y + rowH * 0.5);
		}

		ctx.textAlign = "right";
		ctx.font = `700 ${cols === 3 ? 13 : cols === 2 ? 15 : 20}px "SF Mono", Menlo, monospace`;
		ctx.fillStyle = room.hasAlert ? "#ff4e5e" : "#5ef2c2";
		ctx.fillText(
			room.hasAlert ? `! ${room.alertCount}` : "OK",
			x + colW - (cols === 3 ? 14 : 22),
			y + rowH * 0.5,
		);
	});

	ctx.textAlign = "left";
	ctx.font = '500 15px "SF Mono", Menlo, monospace';
	ctx.fillStyle = "rgba(140, 200, 182, 0.72)";
	const overflowCount = Math.max(0, nRooms - maxVisible);
	const footerLeft = overflowCount > 0
		? `+${overflowCount} MORE WINGS NOT SHOWN`
		: "THIS BOARD IS CORRECT. PLEASE DO NOT CORRECT IT.";
	ctx.fillText(footerLeft, 36, h - 26);
}

const SIGN_SCALE = 2;

function createHiDpiCanvas(logicalW: number, logicalH: number, scale = SIGN_SCALE) {
	const canvas = document.createElement("canvas");
	canvas.width = logicalW * scale;
	canvas.height = logicalH * scale;
	const ctx = canvas.getContext("2d")!;
	ctx.setTransform(scale, 0, 0, scale, 0, 0);
	return { canvas, ctx, scale };
}

function configureCanvasTex(tex: THREE.CanvasTexture, maxAniso: number): THREE.CanvasTexture {
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.anisotropy = maxAniso;
	tex.minFilter = THREE.LinearMipmapLinearFilter;
	tex.magFilter = THREE.LinearFilter;
	tex.generateMipmaps = true;
	return tex;
}

export function buildArchitecture(
	layout: FloorLayout,
	assets: OfficeAssets,
	maxAniso = 8,
): OfficeArchitecture {
	const group = new THREE.Group();
	/** Things that break in a way of their own. props/Wrecks.ts reads the list. */
	const fixtures: Fixture[] = (group.userData.fixtures = []);
	const terminalFixture = (term: THREE.Object3D, key: string): Fixture => ({ kind: "crt", key, material: "glass", colors: [0x1b211f, 0xaebcb8, 0xbcb5a4, 0x23272b], objects: [term], sparks: true });
	group.name = "LumonArchitecture";
	const disposables: Array<{ dispose: () => void }> = [];

	// Track shared asset resources so dispose() cleans every locally-created GPU resource safely
	const sharedAssetSet = new Set<object>();
	const registerSharedMat = (mat: THREE.Material | THREE.Material[]) => {
		const list = Array.isArray(mat) ? mat : [mat];
		for (const m of list) {
			sharedAssetSet.add(m);
			const rec = m as unknown as Record<string, unknown>;
			for (const k of ["map", "emissiveMap", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "alphaMap"]) {
				const tex = rec[k];
				if (tex && typeof tex === "object") sharedAssetSet.add(tex);
			}
		}
	};
	for (const model of Object.values(assets.models)) {
		if (!model) continue;
		const list = Array.isArray(model) ? model : [model];
		for (const g of list) {
			g?.scene?.traverse((obj) => {
				const mesh = obj as THREE.Mesh;
				if (mesh.geometry) sharedAssetSet.add(mesh.geometry);
				if (mesh.material) registerSharedMat(mesh.material);
			});
		}
	}
	for (const val of Object.values(assets.textures)) {
		if (!val) continue;
		if (Array.isArray(val)) {
			for (const t of val) if (t && typeof t === "object") sharedAssetSet.add(t);
		} else if (typeof val === "object") {
			if ((val as THREE.Texture).isTexture) sharedAssetSet.add(val);
			else {
				for (const t of Object.values(val)) if (t && typeof t === "object") sharedAssetSet.add(t);
			}
		}
	}

	// --- Shared Severance PBR Materials ---
	const surf = assets.textures.surfaces;
	const albedo = (kind: SurfaceAlbedoKind) => new THREE.Color().setRGB(...SURFACE_ALBEDO[kind], THREE.LinearSRGBColorSpace);
	const wallMat = applySurface(new THREE.MeshStandardMaterial({ color: albedo("wall"), roughness: 0.42 }), "wall", surf);
	const corrCarpetMat = applySurface(new THREE.MeshStandardMaterial({ color: albedo("corridorCarpet"), roughness: 0.97 }), "carpetTile", surf);
	const roomCarpetMat = applySurface(new THREE.MeshStandardMaterial({ color: albedo("roomCarpet"), roughness: 0.97 }), "carpetTile", surf);
	const terrazzoMat = applySurface(new THREE.MeshStandardMaterial({ color: albedo("terrazzo"), roughness: 0.2 }), "terrazzo", surf);
	const baseboardMat = new THREE.MeshStandardMaterial({ color: albedo("baseboard"), roughness: 0.42 });
	const alumTrimMat = applySurface(new THREE.MeshStandardMaterial({ color: albedo("aluminium"), roughness: 0.36, metalness: 0.9 }), "metal", surf);
	const brassFrameMat = applySurface(new THREE.MeshStandardMaterial({ color: albedo("brass"), roughness: 0.3, metalness: 0.95 }), "metal", surf);
	const ceilingTileMat = applySurface(new THREE.MeshStandardMaterial({ color: albedo("ceilingTile"), roughness: 0.94 }), "ceiling", surf);
	// White-enamelled steel: T-bars, wall angle, troffer frames, grilles.
	const ceilingGridMat = new THREE.MeshStandardMaterial({ color: albedo("ceilingGrid"), roughness: 0.38 });
	// Emissive prismatic acrylic lenses.
	const lightPanelMat = applySurface(
		new THREE.MeshStandardMaterial({ color: albedo("lightLens"), emissive: 0xffffff, emissiveIntensity: 1, roughness: 0.3 }),
		"diffuser",
		surf,
	);
	const corridorLightMat = applySurface(
		new THREE.MeshStandardMaterial({ color: albedo("lightLens"), emissive: 0xffffff, emissiveIntensity: 1, roughness: 0.3 }),
		"diffuser",
		surf,
	);
	// The traced radiance of each panel multiplies its emissive term.
	lightPanelMat.userData.giEmitter = corridorLightMat.userData.giEmitter = true;
	/** Emissive decor runs on mains power: `mainsGlow` holds its full brightness, and a blackout scales it. */
	let powerLevel = 1;
	const glow = (mat: THREE.MeshStandardMaterial, intensity: number) => {
		mat.userData.mainsGlow = intensity;
		mat.emissiveIntensity = intensity * powerLevel;
	};
	group.userData.setPowerLevel = (level: number) => {
		powerLevel = Math.max(0, level);
		group.traverse((o) => {
			const mats = (o as THREE.Mesh).material;
			for (const m of (Array.isArray(mats) ? mats : [mats]) as Array<THREE.MeshStandardMaterial | undefined>) {
				if (!m?.isMeshStandardMaterial || m.userData.giEmitter || o.name === "EmergencyLenses" || m.emissive.getHex() === 0) continue;
				glow(m, (m.userData.mainsGlow as number | undefined) ?? m.emissiveIntensity);
			}
		});
	};
	const elevatorSteelMat = new THREE.MeshStandardMaterial({
		color: 0x9aa2a4,
		roughness: 0.26,
		metalness: 0.92,
		normalMap: cloneTextureRepeat(assets.textures.metal.normal, 2, 2),
		normalScale: new THREE.Vector2(0.25, 0.25),
	});
	const darkGapMat = new THREE.MeshStandardMaterial({
		color: 0x0a0d0e,
		roughness: 0.8,
	});

	disposables.push(
		wallMat,
		corrCarpetMat,
		roomCarpetMat,
		terrazzoMat,
		baseboardMat,
		alumTrimMat,
		brassFrameMat,
		ceilingTileMat,
		ceilingGridMat,
		lightPanelMat,
		corridorLightMat,
		elevatorSteelMat,
		darkGapMat,
	);

	// --- Floors ---
	const lobbyW = layout.lobby.maxX - layout.lobby.minX;
	const lobbyD = layout.lobby.maxZ - layout.lobby.minZ;
	const addFloor = (
		w: number,
		d: number,
		cx: number,
		cz: number,
		mat: THREE.Material,
		wear?: readonly [number, number, number, number],
	) => {
		const floor = new THREE.Mesh(floorGeometry(w, d, wear), mat);
		floor.rotation.x = -Math.PI / 2;
		floor.position.set(cx, 0, cz);
		floor.receiveShadow = true;
		group.add(floor);
	};
	addFloor(lobbyW, lobbyD, 0, (layout.lobby.minZ + layout.lobby.maxZ) * 0.5, terrazzoMat);
	const corrLen = layout.corridor.maxZ - layout.corridor.minZ;
	addFloor(layout.corridor.width, corrLen, 0, (layout.corridor.minZ + layout.corridor.maxZ) * 0.5, corrCarpetMat, [0, 0, -1, 0]);

	// Project rooms: people walk from the door and round the desk block, so the pile is flat there.
	for (const room of layout.rooms) {
		const { x: cx, z: cz } = room.center;
		const reach = (axis: "x" | "z", c: number) => Math.max(0, ...room.clusterCenters.map((p) => Math.abs(p[axis] - c))) + 1.7;
		addFloor(room.maxX - room.minX, room.maxZ - room.minZ, cx, cz, roomCarpetMat, [
			room.door.pos.x - cx,
			cz - room.door.pos.z,
			reach("x", cx),
			reach("z", cz),
		]);
	}

	const boss = layout.bossOffice;
	const bossCarpetMat = applySurface(new THREE.MeshStandardMaterial({ color: albedo("bossCarpet"), roughness: 0.97 }), "carpet", surf);
	addFloor(boss.maxX - boss.minX, boss.maxZ - boss.minZ, boss.center.x, boss.center.z, bossCarpetMat, [
		boss.door.pos.x - boss.center.x,
		boss.center.z - boss.door.pos.z,
		1.1,
		1.6,
	]);

	const weapons = layout.weaponsRoom;
	const weaponsFloorMat = applySurface(new THREE.MeshStandardMaterial({ color: albedo("darkTerrazzo"), roughness: 0.34 }), "terrazzo", surf);
	disposables.push(bossCarpetMat, weaponsFloorMat);
	addFloor(weapons.maxX - weapons.minX, weapons.maxZ - weapons.minZ, weapons.center.x, weapons.center.z, weaponsFloorMat);

	// --- Walls + Architectural Baseboards + Top Aluminum Shadow Gap (instanced trim) ---
	const boxGeo = new THREE.BoxGeometry(1, 1, 1);
	disposables.push(boxGeo);
	const trimDummy = new THREE.Object3D();
	const baseboardMatrices: THREE.Matrix4[] = [];
	/** Box as an instance matrix. A turned box has its long axis on z. */
	const pushBox = (target: THREE.Matrix4[], x: number, y: number, z: number, sx: number, sy: number, sz: number, turned90 = false) => {
		trimDummy.position.set(x, y, z);
		trimDummy.rotation.set(0, turned90 ? Math.PI / 2 : 0, 0);
		trimDummy.scale.set(sx, sy, sz);
		trimDummy.updateMatrix();
		target.push(trimDummy.matrix.clone());
	};
	const addInstances = (geo: THREE.BufferGeometry, mat: THREE.Material, matrices: THREE.Matrix4[], parent: THREE.Object3D = group) => {
		if (matrices.length === 0) return null;
		const inst = new THREE.InstancedMesh(geo, mat, matrices.length);
		matrices.forEach((m, i) => inst.setMatrixAt(i, m));
		inst.instanceMatrix.needsUpdate = true;
		parent.add(inst);
		return inst;
	};

	layout.walls.forEach((w, wi) => {
		const baseY = w.baseY ?? 0;
		const mesh = new THREE.Mesh(wallGeometry(w.width, w.height, w.depth, baseY, wi), wallMat);
		mesh.position.set(w.cx, baseY + w.height * 0.5, w.cz);
		mesh.castShadow = true;
		mesh.receiveShadow = true;
		group.add(mesh);
		if (baseY > 0) return;
		// Vinyl cove base. The two directions differ by 4 mm in height so that corners do not z-fight.
		if (w.width >= w.depth) pushBox(baseboardMatrices, w.cx, 0.052, w.cz, Math.max(0.05, w.width - 0.004), 0.104, w.depth + 0.018);
		else pushBox(baseboardMatrices, w.cx, 0.05, w.cz, Math.max(0.05, w.depth - 0.004), 0.1, w.width + 0.018, true);
	});
	const baseGeo = coveBase();
	disposables.push(baseGeo);
	addInstances(baseGeo, baseboardMat, baseboardMatrices);

	// --- Suspended ceilings (grouped so Overview Cutaway mode toggles them cleanly) ---
	const ceilingGroup = new THREE.Group();
	ceilingGroup.name = "LumonCeilings";
	group.add(ceilingGroup);
	const frameMatrices: THREE.Matrix4[] = [];
	const grilleMatrices: THREE.Matrix4[] = [];
	const lensMatrices = { room: [] as THREE.Matrix4[], corridor: [] as THREE.Matrix4[] };
	/** Every luminous lens in world space, for light sampling. The lens faces down; w is along x and d along z. */
	const lightPanels: Array<{ x: number; y: number; z: number; w: number; d: number; kind: "room" | "corridor"; zoneId: string }> = [];
	group.userData.lightPanels = lightPanels;

	/**
	 * Lay-in ceiling on a 0.6 m module: mineral-fibre tiles and 24 mm T-bars (both in the ceiling shader) and troffers.
	 * Room lamps are 1.2 x 0.6 m, five modules apart along x and four along z: about a tenth of the ceiling, as in real offices. The corridor has one unbroken strip of light down its middle.
	 */
	const buildCeiling = (minX: number, maxX: number, minZ: number, maxZ: number, cy: number, zoneId: string, kind: "room" | "corridor", grilles = false) => {
		const w = maxX - minX, d = maxZ - minZ;
		const cx = (minX + maxX) * 0.5, cz = (minZ + maxZ) * 0.5;
		const even = (v: number) => Math.max(2, Math.round(v / 1.2) * 2);
		const grid = roomCeilingGrid(w, d);
		const nx = kind === "corridor" ? even(w) : grid.nx;
		const nz = kind === "corridor" ? even(d) : grid.nz;
		const sx = w / nx, sz = d / nz;
		const tiles = new THREE.Mesh(ceilingGeometry(w, d, nx, nz), ceilingTileMat);
		tiles.rotation.x = Math.PI / 2;
		tiles.position.set(cx, cy, cz);
		tiles.receiveShadow = true;
		ceilingGroup.add(tiles);

		const spanX = 2, spanZ = kind === "corridor" ? 2 : 1;
		// The unbroken light spine of the Severance corridors.
		const strip = (n: number) => Array.from({ length: n / 2 }, (_, i) => i * 2);
		const xs = kind === "corridor" ? [nx / 2 - 1] : grid.xs;
		const zs = kind === "corridor" ? strip(nz) : grid.zs;
		for (const ix of xs) {
			for (const iz of zs) {
				const x = minX + (ix + spanX / 2) * sx, z = minZ + (iz + spanZ / 2) * sz;
				const pw = sx * spanX - 0.024, pd = sz * spanZ - 0.024;
				pushBox(frameMatrices, x, cy - 0.012, z, pw, 1, pd);
				trimDummy.position.set(x, cy - 0.012, z);
				trimDummy.rotation.set(Math.PI / 2, 0, 0);
				trimDummy.scale.set(pw - 0.06, pd - 0.06, 1);
				trimDummy.updateMatrix();
				lensMatrices[kind].push(trimDummy.matrix.clone());
				lightPanels.push({ x, y: cy - 0.012, z, w: pw - 0.06, d: pd - 0.06, kind, zoneId });
			}
		}
		if (!grilles) return;
		// Return-air grilles take the place of single tiles between the troffers.
		for (const [ix, iz] of grid.grilles) pushBox(grilleMatrices, minX + (ix + 0.5) * sx, cy - 0.012, minZ + (iz + 0.5) * sz, sx - 0.024, 1, sz - 0.024);
	};

	const { lobby, corridor } = layout;
	const coffee = layout.coffeeRoom;
	buildCeiling(lobby.minX, lobby.maxX, lobby.minZ, lobby.maxZ, lobby.ceilingY, "lobby", "room");
	buildCeiling(corridor.minX, corridor.maxX, corridor.minZ, corridor.maxZ, CORRIDOR_CEILING_Y, "corridor", "corridor");
	for (const r of layout.rooms) buildCeiling(r.minX, r.maxX, r.minZ, r.maxZ, ROOM_CEILING_Y, r.id, "room", true);
	buildCeiling(boss.minX, boss.maxX, boss.minZ, boss.maxZ, boss.ceilingY, "boss", "room", true);
	buildCeiling(weapons.minX, weapons.maxX, weapons.minZ, weapons.maxZ, weapons.ceilingY, "weapons", "room");
	for (const [i, r] of layout.conferenceRooms.entries()) buildCeiling(r.minX, r.maxX, r.minZ, r.maxZ, r.ceilingY, `conf-${i}`, "room", true);
	buildCeiling(coffee.minX, coffee.maxX, coffee.minZ, coffee.maxZ, coffee.ceilingY, "coffee", "room", true);

	const lensGeo = new THREE.PlaneGeometry(1, 1);
	const frameGeo = trofferFrame();
	const grilleGeo = returnGrille();
	disposables.push(lensGeo, frameGeo, grilleGeo);
	const roomLenses = addInstances(lensGeo, lightPanelMat, lensMatrices.room, ceilingGroup);
	const corridorLenses = addInstances(lensGeo, corridorLightMat, lensMatrices.corridor, ceilingGroup);
	if (roomLenses) roomLenses.name = "LightLensesRoom";
	if (corridorLenses) corridorLenses.name = "LightLensesCorridor";
	addInstances(frameGeo, ceilingGridMat, frameMatrices, ceilingGroup);
	addInstances(grilleGeo, ceilingGridMat, grilleMatrices, ceilingGroup);

	const conf = layout.conferenceRoom;

	// Hallway micro-hardware (light switches, wall intercom boxes, red pull stations)
	const pullRedMat = new THREE.MeshStandardMaterial({ color: 0xc92634, roughness: 0.36, metalness: 0.15 });
	const switchMat = new THREE.MeshStandardMaterial({ color: 0xe6e8e3, roughness: 0.45 });
	disposables.push(pullRedMat, switchMat);
	const switchMats: THREE.Matrix4[] = [];
	const intercomMats: THREE.Matrix4[] = [];
	const pullMats: THREE.Matrix4[] = [];
	for (const room of layout.rooms) {
		const sideX = room.side === "west" ? layout.corridor.minX + 0.025 : layout.corridor.maxX - 0.025;
		const rotY = room.side === "west" ? Math.PI / 2 : -Math.PI / 2;
		trimDummy.position.set(sideX, 1.22, room.door.pos.z + 1.05);
		trimDummy.rotation.set(0, rotY, 0);
		trimDummy.scale.set(0.085, 0.125, 0.022);
		trimDummy.updateMatrix();
		switchMats.push(trimDummy.matrix.clone());
		trimDummy.position.set(sideX, 1.44, room.door.pos.z - 1.05);
		trimDummy.scale.set(0.14, 0.21, 0.032);
		trimDummy.updateMatrix();
		intercomMats.push(trimDummy.matrix.clone());
	}
	// On the lobby wall beside the corridor entrance, and on the end wall of the corridor.
	for (const [cx, cz] of [[layout.corridor.maxX + 0.32, layout.lobby.minZ + 0.03], [layout.corridor.maxX - 0.35, layout.corridor.minZ + 0.03]] as const) {
		trimDummy.position.set(cx, 1.24, cz);
		trimDummy.rotation.set(0, 0, 0);
		trimDummy.scale.set(0.11, 0.14, 0.04);
		trimDummy.updateMatrix();
		pullMats.push(trimDummy.matrix.clone());
		// White pull bar and the break rod below it.
		trimDummy.position.set(cx, 1.235, cz + 0.024);
		trimDummy.scale.set(0.074, 0.02, 0.016);
		trimDummy.updateMatrix();
		switchMats.push(trimDummy.matrix.clone());
		trimDummy.position.set(cx, 1.285, cz + 0.0205);
		trimDummy.scale.set(0.05, 0.012, 0.002);
		trimDummy.updateMatrix();
		switchMats.push(trimDummy.matrix.clone());
	}
	if (switchMats.length > 0) {
		const swInst = new THREE.InstancedMesh(boxGeo, switchMat, switchMats.length);
		switchMats.forEach((m, i) => swInst.setMatrixAt(i, m));
		swInst.instanceMatrix.needsUpdate = true;
		swInst.userData.fixture = { kind: "bits", material: "plastic" };
		group.add(swInst);
	}
	if (intercomMats.length > 0) {
		const icInst = new THREE.InstancedMesh(boxGeo, alumTrimMat, intercomMats.length);
		intercomMats.forEach((m, i) => icInst.setMatrixAt(i, m));
		icInst.instanceMatrix.needsUpdate = true;
		icInst.userData.fixture = { kind: "bits", material: "metal" };
		group.add(icInst);
	}
	if (pullMats.length > 0) {
		const plInst = new THREE.InstancedMesh(boxGeo, pullRedMat, pullMats.length);
		pullMats.forEach((m, i) => plInst.setMatrixAt(i, m));
		plInst.instanceMatrix.needsUpdate = true;
		plInst.userData.fixture = { kind: "bits", material: "plastic" };
		group.add(plInst);
	}

	// Real-time 1 Hz ticking architectural wall clocks (3 instanced draw calls total)
	const clockPlacements: Array<{ x: number; y: number; z: number; yaw: number }> = [
		{ x: -3.2, y: 2.38, z: layout.lobby.minZ + 0.055, yaw: 0 },
		{ x: boss.minX + 0.055, y: 2.28, z: boss.center.z - 2.1, yaw: Math.PI / 2 },
		{ x: coffee.maxX - 0.055, y: 2.28, z: coffee.counterPos.z - 2.2, yaw: -Math.PI / 2 },
		{ x: conf.maxX - 0.055, y: 2.36, z: conf.center.z + 2.4, yaw: -Math.PI / 2 },
	];
	const clockFrameGeo = new THREE.CylinderGeometry(0.195, 0.195, 0.042, 24);
	clockFrameGeo.rotateX(Math.PI / 2);
	const clockDialGeo = new THREE.CylinderGeometry(0.172, 0.172, 0.01, 24);
	clockDialGeo.rotateX(Math.PI / 2);
	const clockHandGeo = new THREE.BoxGeometry(0.012, 0.13, 0.008);
	clockHandGeo.translate(0, 0.055, 0);
	const clockDialMat = new THREE.MeshStandardMaterial({ color: 0xf4f4ec, roughness: 0.55 });
	const clockHandMat = new THREE.MeshStandardMaterial({ color: 0x1a2020, roughness: 0.45 });
	disposables.push(clockFrameGeo, clockDialGeo, clockHandGeo, clockDialMat, clockHandMat);
	const clockFrameInst = new THREE.InstancedMesh(clockFrameGeo, brassFrameMat, clockPlacements.length);
	const clockDialInst = new THREE.InstancedMesh(clockDialGeo, clockDialMat, clockPlacements.length);
	const clockHandInst = new THREE.InstancedMesh(clockHandGeo, clockHandMat, clockPlacements.length * 3);
	clockPlacements.forEach((cp, i) => {
		trimDummy.position.set(cp.x, cp.y, cp.z);
		trimDummy.rotation.set(0, cp.yaw, 0);
		trimDummy.scale.setScalar(1);
		trimDummy.updateMatrix();
		clockFrameInst.setMatrixAt(i, trimDummy.matrix);
		trimDummy.translateZ(0.02);
		trimDummy.updateMatrix();
		clockDialInst.setMatrixAt(i, trimDummy.matrix);
	});
	clockFrameInst.instanceMatrix.needsUpdate = true;
	clockDialInst.instanceMatrix.needsUpdate = true;
	group.add(clockFrameInst, clockDialInst, clockHandInst);
	const clockHandDummy = new THREE.Object3D();
	const clockBaseQ = new THREE.Quaternion();
	const clockSpinQ = new THREE.Quaternion();
	const zAxis = new THREE.Vector3(0, 0, 1);
	/** A clock that was shot off the wall has stopped: its hands move with it. */
	const stopped = new Map<number, THREE.Matrix4[]>();
	const clockParts: Array<[THREE.InstancedMesh, number[]]> = [];
	const updateClockHands = () => {
		const nowDate = new Date();
		const sec = nowDate.getSeconds();
		const min = nowDate.getMinutes() + sec / 60;
		const hr = (nowDate.getHours() % 12) + min / 60;
		const angs = [
			-(hr / 12) * Math.PI * 2,
			-(min / 60) * Math.PI * 2,
			-(sec / 60) * Math.PI * 2,
		];
		const scales: Array<[number, number, number]> = [
			[1.15, 0.72, 1.0],
			[0.95, 1.02, 1.0],
			[0.45, 1.12, 1.0],
		];
		clockPlacements.forEach((cp, ci) => {
			if (stopped.has(ci)) return;
			clockBaseQ.setFromAxisAngle(new THREE.Vector3(0, 1, 0), cp.yaw);
			const nX = Math.sin(cp.yaw) * 0.028;
			const nZ = Math.cos(cp.yaw) * 0.028;
			for (let hi = 0; hi < 3; hi++) {
				clockSpinQ.setFromAxisAngle(zAxis, angs[hi]!);
				clockHandDummy.position.set(cp.x + nX * (1 + hi * 0.08), cp.y, cp.z + nZ * (1 + hi * 0.08));
				clockHandDummy.quaternion.copy(clockBaseQ).multiply(clockSpinQ);
				clockHandDummy.scale.set(scales[hi]![0], scales[hi]![1], scales[hi]![2]);
				clockHandDummy.updateMatrix();
				clockHandInst.setMatrixAt(ci * 3 + hi, clockHandDummy.matrix);
			}
		});
		clockHandInst.instanceMatrix.needsUpdate = true;
	};
	updateClockHands();
	let lastClockSec = -1;
	clockPlacements.forEach((cp, ci) => {
		clockParts.push([clockFrameInst, [ci]], [clockDialInst, [ci]], [clockHandInst, [ci * 3, ci * 3 + 1, ci * 3 + 2]]);
		const mine = clockParts.slice(-3);
		fixtures.push({
			kind: "fall", key: `clock:${ci}`, material: "glass", colors: [0xf4f4ec, 0xcbaf76, 0x1a2020, 0xdfeae8], on: [[clockFrameInst, ci], [clockDialInst, ci], [clockHandInst, ci * 3], [clockHandInst, ci * 3 + 1], [clockHandInst, ci * 3 + 2]],
			box: new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(cp.x, cp.y, cp.z), new THREE.Vector3(0.39, 0.39, 0.39)), depth: 0.05, facing: cp.yaw, roll: 1.1 + ci,
			pose(m) {
				let rest = stopped.get(ci);
				if (!rest) { rest = mine.flatMap(([mesh, ids]) => ids.map((id) => { const q = new THREE.Matrix4(); mesh.getMatrixAt(id, q); return q; })); stopped.set(ci, rest); }
				let k = 0;
				for (const [mesh, ids] of mine) { for (const id of ids) mesh.setMatrixAt(id, new THREE.Matrix4().multiplyMatrices(m, rest[k++]!)); mesh.instanceMatrix.needsUpdate = true; }
			},
		});
	});

	// --- Instanced soft ground contact-shadow AO decals (1 draw call for the whole floor) ---
	const contactPlacements: Array<{ x: number; z: number; sx: number; sz: number }> = [];
	const pushContactShadow = (x: number, z: number, sx: number, sz: number) => {
		contactPlacements.push({ x, z, sx, sz });
	};
	for (const room of layout.rooms) {
		for (const cc of room.clusterCenters) pushContactShadow(cc.x, cc.z, 3.05, 3.05);
		for (const d of room.desks) pushContactShadow(d.seatPos.x, d.seatPos.z, 0.88, 0.88);
	}
	pushContactShadow(layout.bossOffice.deskPos.x, layout.bossOffice.deskPos.z, 1.75, 3.05);
	pushContactShadow(layout.bossOffice.chairPos.x + (assets.models.scanLoungeChair ? 0.19 : 0), layout.bossOffice.chairPos.z, 0.92, 0.92);
	pushContactShadow(layout.lobby.receptionDeskPos.x, layout.lobby.receptionDeskPos.z, 3.45, 1.25);
	for (const cr of layout.conferenceRooms) pushContactShadow(cr.center.x, cr.center.z, 2.85, 5.2);
	for (const t of layout.coffeeRoom.tables) pushContactShadow(t.x, t.z, 1.25, 1.25);
	pushContactShadow(layout.coffeeRoom.coolerPos.x, layout.coffeeRoom.coolerPos.z, 0.72, 0.72);
	pushContactShadow(layout.coffeeRoom.maxX - 0.55, layout.coffeeRoom.minZ + 0.65, 0.85, 0.85);
	pushContactShadow(layout.coffeeRoom.maxX - 0.55, layout.coffeeRoom.maxZ - 0.65, 0.85, 0.85);
	// Lobby bench and side table: a wide soft patch, and a small dark one at each foot
	pushContactShadow(LOBBY_BENCH.x, LOBBY_BENCH.z, 1.0, 2.3);
	pushContactShadow(LOBBY_TABLE.x, LOBBY_TABLE.z, 0.85, 0.85);
	for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
		pushContactShadow(LOBBY_BENCH.x + sx * 0.27, LOBBY_BENCH.z + sz * 0.8, 0.13, 0.13);
		pushContactShadow(LOBBY_TABLE.x + sx * 0.215, LOBBY_TABLE.z + sz * 0.215, 0.1, 0.1);
	}
	for (const p of planFurniture(layout)) {
		if (p.kind !== "sofa" && p.kind !== "archive" && p.kind !== "fridge" && p.kind !== "vending" && p.kind !== "coatStand") continue;
		const turned = Math.abs(Math.sin(p.yaw)) > 0.7, hx = turned ? p.hz : p.hx, hz = turned ? p.hx : p.hz;
		pushContactShadow(p.x, p.z, hx * 2 + 0.5, hz * 2 + 0.5);
	}
	if (contactPlacements.length > 0) {
		const aoCanvas = document.createElement("canvas");
		aoCanvas.width = 128;
		aoCanvas.height = 128;
		const aCtx = aoCanvas.getContext("2d")!;
		const grad = aCtx.createRadialGradient(64, 64, 6, 64, 64, 62);
		grad.addColorStop(0, "rgba(0, 0, 0, 0.36)");
		grad.addColorStop(0.55, "rgba(0, 0, 0, 0.16)");
		grad.addColorStop(1, "rgba(0, 0, 0, 0.0)");
		aCtx.fillStyle = grad;
		aCtx.fillRect(0, 0, 128, 128);
		const aoTex = new THREE.CanvasTexture(aoCanvas);
		const aoGeo = new THREE.PlaneGeometry(1, 1);
		aoGeo.rotateX(-Math.PI / 2);
		const aoMat = new THREE.MeshBasicMaterial({
			map: aoTex,
			transparent: true,
			depthWrite: false,
			polygonOffset: true,
			polygonOffsetFactor: -1,
			polygonOffsetUnits: -1,
		});
		disposables.push(aoTex, aoGeo, aoMat);
		const aoInst = new THREE.InstancedMesh(aoGeo, aoMat, contactPlacements.length);
		aoInst.name = "ContactShadowDecals";
		const dummy = new THREE.Object3D();
		contactPlacements.forEach((p, idx) => {
			dummy.position.set(p.x, 0.004, p.z);
			dummy.rotation.set(0, 0, 0);
			dummy.scale.set(p.sx, 1, p.sz);
			dummy.updateMatrix();
			aoInst.setMatrixAt(idx, dummy.matrix);
		});
		aoInst.instanceMatrix.needsUpdate = true;
		aoInst.computeBoundingSphere();
		aoInst.raycast = () => {};
		group.add(aoInst);
	}

	// --- Coffee Room / Break Lounge Architecture (terrazzo floor, espresso & melon bar, bistro tables, water cooler) ---
	const coffeeCreamMat = new THREE.MeshStandardMaterial({
		color: 0xf1eee6,
		roughness: 0.28,
		metalness: 0.04,
	});
	const coffeeWalnutMat = new THREE.MeshStandardMaterial({
		color: 0xbca68e,
		userData: { surface: "wood" },
		map: cloneTextureRepeat(assets.textures.walnut.albedo, 2, 1),
		normalMap: cloneTextureRepeat(assets.textures.walnut.normal, 2, 1),
		normalScale: new THREE.Vector2(0.2, 0.2),
		roughnessMap: cloneTextureRepeat(assets.textures.walnut.roughness, 2, 1),
		roughness: 0.5, // the map has a mean of 0.58, so the real value is 0.29
		metalness: 0,
	});
	const coffeeChromeMat = new THREE.MeshStandardMaterial({
		color: 0xd8dde0,
		roughness: 0.14,
		metalness: 0.92,
	});
	const melonMat = new THREE.MeshStandardMaterial({
		color: 0xc98a47,
		roughness: 0.56,
		metalness: 0.0,
	});
	const coffeeLedMat = new THREE.MeshStandardMaterial({
		color: 0x1bf2a8,
		emissive: 0x1bf2a8,
		emissiveIntensity: 2.2,
		roughness: 0.2,
	});
	const jugMat = new THREE.MeshPhysicalMaterial({
		color: 0x5eb8e8,
		roughness: 0.08,
		metalness: 0.06,
		clearcoat: 1.0,
		clearcoatRoughness: 0.05,
		transparent: true,
		opacity: 0.6,
		side: THREE.FrontSide,
		envMapIntensity: 2.2,
	});
	disposables.push(coffeeCreamMat, coffeeWalnutMat, coffeeChromeMat, melonMat, coffeeLedMat, jugMat);

	addFloor(coffee.maxX - coffee.minX, coffee.maxZ - coffee.minZ, coffee.center.x, coffee.center.z, terrazzoMat);

	// Espresso & Melon Bar counter along east wall
	const counterBase = new THREE.Mesh(cabinet(0.76, 0.9, 5.0, 8, false), coffeeWalnutMat);
	counterBase.position.set(coffee.counterPos.x, 0, coffee.counterPos.z);
	counterBase.castShadow = true;
	counterBase.receiveShadow = true;
	group.add(counterBase);
	const counterTop = new THREE.Mesh(chamferBox(0.86, 0.055, 5.14, 0.005), coffeeCreamMat);
	counterTop.position.set(coffee.counterPos.x - 0.02, 0.927, coffee.counterPos.z);
	counterTop.castShadow = true;
	counterTop.receiveShadow = true;
	group.add(counterTop);

	// Vintage brushed-chrome espresso machine on counter (multi-part hero silhouette)
	const espZ = coffee.counterPos.z - 1.6;
	const espX = coffee.counterPos.x;
	const espTopMat = new THREE.MeshStandardMaterial({ color: 0x1c2221, roughness: 0.65, metalness: 0.35 });
	const tapRedMat = new THREE.MeshStandardMaterial({ color: 0xc92c38, roughness: 0.35 });
	const tapBlueMat = new THREE.MeshStandardMaterial({ color: 0x2674c4, roughness: 0.35 });
	disposables.push(espTopMat, tapRedMat, tapBlueMat);

	const brewer = assets.models.scanCoffee?.scene.clone(true);
	if (brewer) {
		// Office drip brewer with glass pots and tins; its front faces the room.
		brewer.position.set(espX + 0.1, COUNTER_TOP_Y, espZ + 0.3);
		brewer.rotation.y = -Math.PI / 2;
		group.add(brewer);
	} else {
	const espBody = new THREE.Mesh(chamferBox(0.38, 0.38, 0.58, 0.016), coffeeChromeMat);
	espBody.position.set(espX + 0.06, 1.155, espZ);
	espBody.castShadow = true;
	group.add(espBody);
	// Matte dark cup-warmer top tray + chrome rail
	const espCap = new THREE.Mesh(chamferBox(0.4, 0.04, 0.6, 0.008), espTopMat);
	espCap.position.set(espX + 0.06, 1.365, espZ);
	group.add(espCap);
	const espRail = new THREE.Mesh(boxGeo, coffeeChromeMat);
	espRail.scale.set(0.014, 0.04, 0.56);
	espRail.position.set(espX - 0.12, 1.40, espZ);
	group.add(espRail);
	// Front drip grate + twin group heads + angled portafilter handles + steam wand
	const espDrip = new THREE.Mesh(chamferBox(0.2, 0.045, 0.54, 0.008), espTopMat);
	espDrip.position.set(espX - 0.18, 0.978, espZ);
	group.add(espDrip);
	const headGeo = new THREE.CylinderGeometry(0.045, 0.042, 0.065, 16);
	const pfHandleGeo = new THREE.CylinderGeometry(0.012, 0.016, 0.16, 10);
	const wandGeo = new THREE.CylinderGeometry(0.006, 0.005, 0.22, 8);
	disposables.push(headGeo, pfHandleGeo, wandGeo);
	for (const dz of [-0.14, 0.14]) {
		const head = new THREE.Mesh(headGeo, coffeeChromeMat);
		head.position.set(espX - 0.16, 1.19, espZ + dz);
		group.add(head);
		const handle = new THREE.Mesh(pfHandleGeo, espTopMat);
		handle.rotation.z = Math.PI * 0.42;
		handle.position.set(espX - 0.24, 1.155, espZ + dz);
		group.add(handle);
	}
	const wand = new THREE.Mesh(wandGeo, coffeeChromeMat);
	wand.rotation.z = 0.34;
	wand.position.set(espX - 0.18, 1.11, espZ - 0.26);
	group.add(wand);
	const espLed = new THREE.Mesh(boxGeo, coffeeLedMat);
	espLed.scale.set(0.02, 0.025, 0.05);
	espLed.position.set(espX - 0.135, 1.29, espZ - 0.18);
	group.add(espLed);
	}

	// 42 soft GPU rising steam wisps tightly clustered above espresso machine group heads (zero texture allocations)
	const steamCount = 42;
	const steamPos = new Float32Array(steamCount * 3);
	const steamSeed = new Float32Array(steamCount);
	for (let i = 0; i < steamCount; i++) {
		steamPos[i * 3] = espX - 0.14 + (Math.random() - 0.5) * 0.05;
		steamPos[i * 3 + 1] = 1.13;
		steamPos[i * 3 + 2] = espZ + (i % 2 === 0 ? -0.14 : 0.14) + (Math.random() - 0.5) * 0.04;
		steamSeed[i] = Math.random();
	}
	const steamGeo = new THREE.BufferGeometry();
	steamGeo.setAttribute("position", new THREE.BufferAttribute(steamPos, 3));
	steamGeo.setAttribute("aSeed", new THREE.BufferAttribute(steamSeed, 1));
	const steamMat = new THREE.ShaderMaterial({
		transparent: true,
		depthWrite: false,
		uniforms: { uTime: { value: 0 } },
		vertexShader: /* glsl */ `
			attribute float aSeed;
			uniform float uTime;
			varying float vAlpha;
			void main() {
				float cycle = fract(uTime * 0.28 + aSeed);
				vec3 p = position;
				p.y += cycle * 0.42;
				p.x += sin(cycle * 5.0 + aSeed * 18.0) * 0.045 * cycle;
				p.z += cos(cycle * 4.4 + aSeed * 12.0) * 0.045 * cycle;
				vec4 mv = modelViewMatrix * vec4(p, 1.0);
				float d = max(0.8, -mv.z);
				vAlpha = pow(sin(cycle * 3.14159), 1.4) * 0.075;
				gl_PointSize = clamp((92.0 + cycle * 115.0) / d, 12.0, 96.0);
				gl_Position = projectionMatrix * mv;
			}
		`,
		fragmentShader: /* glsl */ `
			varying float vAlpha;
			void main() {
				float r = length(gl_PointCoord - vec2(0.5));
				if (r > 0.5) discard;
				float soft = exp(-r * r * 14.0);
				gl_FragColor = vec4(0.95, 0.96, 0.95, soft * vAlpha);
			}
		`,
	});
	disposables.push(steamGeo, steamMat);
	const espressoSteam = new THREE.Points(steamGeo, steamMat);
	espressoSteam.name = "EspressoSteam";
	espressoSteam.frustumCulled = false;
	espressoSteam.visible = !brewer;
	group.add(espressoSteam);

	// Severance Melon Bar serving platter (dark walnut-rimmed plate seated cleanly above cream counter)
	const platterGeo = new THREE.CylinderGeometry(0.29, 0.25, 0.032, 28);
	const platterRimGeo = new THREE.TorusGeometry(0.275, 0.014, 8, 28);
	platterRimGeo.rotateX(Math.PI / 2);
	const cubeGeo = new THREE.BoxGeometry(0.054, 0.05, 0.054);
	disposables.push(platterGeo, platterRimGeo, cubeGeo);
	const platterBase = new THREE.Mesh(platterGeo, coffeeWalnutMat);
	platterBase.position.set(coffee.counterPos.x - 0.04, 0.972, coffee.counterPos.z + 1.15);
	platterBase.castShadow = true;
	platterBase.receiveShadow = true;
	group.add(platterBase);
	const platterRim = new THREE.Mesh(platterRimGeo, coffeeChromeMat);
	platterRim.position.set(coffee.counterPos.x - 0.04, 0.992, coffee.counterPos.z + 1.15);
	group.add(platterRim);
	fixtures.push({ kind: "shatter", key: "platter", material: "wood", colors: [0x6b4a30, 0xc98a47, 0xd8dde0], objects: [platterBase, platterRim], hideInstances: () => [melonInst] });
	const melonInst = new THREE.InstancedMesh(cubeGeo, melonMat, 9);
	const mDummy = new THREE.Object3D();
	for (let i = 0; i < 9; i++) {
		const ang = (i / 8) * Math.PI * 2;
		const rad = i === 8 ? 0 : 0.135;
		mDummy.position.set(
			coffee.counterPos.x - 0.04 + Math.cos(ang) * rad,
			1.015,
			coffee.counterPos.z + 1.15 + Math.sin(ang) * rad,
		);
		mDummy.rotation.set(0, ang, 0);
		mDummy.scale.setScalar(1);
		mDummy.updateMatrix();
		melonInst.setMatrixAt(i, mDummy.matrix);
	}
	melonInst.instanceMatrix.needsUpdate = true;
	group.add(melonInst);

	// Floating walnut wall shelf behind espresso counter + handled ceramic mugs (shelf + tables)
	const shelf = new THREE.Mesh(chamferBox(0.24, 0.036, 3.6, 0.004), coffeeWalnutMat);
	shelf.position.set(coffee.maxX - 0.13, 1.72, coffee.counterPos.z);
	group.add(shelf);

	// Framed wall sign above Coffee Room counter (2× HiDPI supersampled)
	const { canvas: crCanvas, ctx: crCtx } = createHiDpiCanvas(768, 192);
	crCtx.fillStyle = "#0a221d";
	crCtx.fillRect(0, 0, 768, 192);
	crCtx.strokeStyle = "#b89448";
	crCtx.lineWidth = 6;
	crCtx.strokeRect(10, 10, 748, 172);
	crCtx.fillStyle = "#f2f7f4";
	crCtx.font = '700 42px "SF Pro Display", Helvetica, Arial, sans-serif';
	crCtx.textAlign = "center";
	crCtx.fillText("COFFEE BAR", 384, 86);
	crCtx.fillStyle = "#9fe6cb";
	crCtx.font = '500 22px "SF Mono", Menlo, monospace';
	crCtx.fillText("FILTER COFFEE · BREAK LOUNGE", 384, 134);
	const crTex = configureCanvasTex(new THREE.CanvasTexture(crCanvas), maxAniso);
	disposables.push(crTex);
	const crMat = new THREE.MeshStandardMaterial({
		map: crTex,
		emissiveMap: crTex,
		emissive: 0xffffff,
		emissiveIntensity: 0.45,
		roughness: 0.4,
	});
	disposables.push(crMat);
	const crSign = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 0.65), crMat);
	crSign.position.set(coffee.maxX - 0.03, 2.28, coffee.counterPos.z);
	crSign.rotation.y = -Math.PI / 2;
	group.add(crSign);
	fixtures.push({ kind: "board", key: "board:coffee", material: "plastic", colors: [0x0a221d, 0xb89448], objects: [crSign] });

	// Two mid-century round walnut bistro tables with chrome pedestals, handled mugs, and 4 stools
	const bTopGeo = roundTop(0.52, 0.042);
	const bLegGeo = pedestal(0.31, 0.034, 0.74);
	disposables.push(bTopGeo, bLegGeo);
	for (const tbl of coffee.tables) {
		const top = new THREE.Mesh(bTopGeo, coffeeWalnutMat);
		top.position.set(tbl.x, 0.76, tbl.z);
		top.castShadow = true;
		top.receiveShadow = true;
		group.add(top);
		const leg = new THREE.Mesh(bLegGeo, coffeeChromeMat);
		leg.position.set(tbl.x, 0, tbl.z);
		leg.castShadow = true;
		group.add(leg);
		// Stools and mugs are physics props (props/PropPhysics.ts).
	}

	// Corner water cooler (sculpted cabinet + recess + twin spigots + drip tray + domed azure jug)
	const coolerBody = new THREE.Mesh(chamferBox(0.38, 0.96, 0.38, 0.018), coffeeCreamMat);
	coolerBody.position.set(coffee.coolerPos.x, 0.48, coffee.coolerPos.z);
	coolerBody.castShadow = true;
	group.add(coolerBody);
	const coolerRecess = new THREE.Mesh(boxGeo, espTopMat);
	coolerRecess.scale.set(0.28, 0.24, 0.06);
	coolerRecess.position.set(coffee.coolerPos.x, 0.72, coffee.coolerPos.z + 0.17);
	group.add(coolerRecess);
	const coolerTray = new THREE.Mesh(chamferBox(0.3, 0.028, 0.14, 0.005), coffeeChromeMat);
	coolerTray.position.set(coffee.coolerPos.x, 0.59, coffee.coolerPos.z + 0.20);
	group.add(coolerTray);
	const tapGeo = new THREE.BoxGeometry(0.026, 0.044, 0.036);
	const collarGeo = new THREE.CylinderGeometry(0.11, 0.14, 0.065, 20);
	const jugGeo = new THREE.CylinderGeometry(0.148, 0.148, 0.34, 24);
	const jugDomeGeo = new THREE.SphereGeometry(0.148, 22, 12, 0, Math.PI * 2, 0, Math.PI * 0.5);
	disposables.push(tapGeo, collarGeo, jugGeo, jugDomeGeo);
	const tapHot = new THREE.Mesh(tapGeo, tapRedMat);
	tapHot.position.set(coffee.coolerPos.x - 0.065, 0.80, coffee.coolerPos.z + 0.20);
	const tapCold = new THREE.Mesh(tapGeo, tapBlueMat);
	tapCold.position.set(coffee.coolerPos.x + 0.065, 0.80, coffee.coolerPos.z + 0.20);
	group.add(tapHot, tapCold);
	const collar = new THREE.Mesh(collarGeo, coffeeChromeMat);
	collar.position.set(coffee.coolerPos.x, 0.992, coffee.coolerPos.z);
	group.add(collar);
	const jug = new THREE.Mesh(jugGeo, jugMat);
	jug.position.set(coffee.coolerPos.x, 1.19, coffee.coolerPos.z);
	const jugDome = new THREE.Mesh(jugDomeGeo, jugMat);
	jugDome.position.set(coffee.coolerPos.x, 1.36, coffee.coolerPos.z);
	group.add(jug, jugDome);
	fixtures.push({ kind: "shatter", key: "cooler", material: "glass", colors: [0x9fd3ee, 0x5eb8e8, 0xd6eef8], objects: [jug, jugDome], spill: 5 });

	// Rubber plants: all of them share two instanced draw calls, added when every room has placed its own.
	const plantMatrices: THREE.Matrix4[] = [];
	const addPottedPlant = (px: number, pz: number, scale = 1.0) => {
		trimDummy.position.set(px, 0, pz);
		trimDummy.rotation.set(0, plantMatrices.length * 2.1 + px, 0);
		trimDummy.scale.setScalar(scale);
		trimDummy.updateMatrix();
		plantMatrices.push(trimDummy.matrix.clone());
	};
	addPottedPlant(coffee.maxX - 0.55, coffee.minZ + 0.65, 1.04);
	addPottedPlant(coffee.maxX - 0.55, coffee.maxZ - 0.65, 0.96);
	const confWalnutMat = new THREE.MeshStandardMaterial({
		color: 0xa8917a, // oil and age: darker and less pink than the fresh veneer of the scan
		userData: { surface: "wood" },
		map: cloneTextureRepeat(assets.textures.walnut.albedo, 3, 2),
		normalMap: cloneTextureRepeat(assets.textures.walnut.normal, 3, 2),
		normalScale: new THREE.Vector2(0.12, 0.12),
		roughnessMap: cloneTextureRepeat(assets.textures.walnut.roughness, 3, 2),
		roughness: 0.4, // satin lacquer, about 0.23 with the map: the ceiling lamps show in it
		metalness: 0,
	});
	const laptops = buildLaptopKit(surf, maxAniso);
	/** Seats whose laptop was hit. It stays a wreck when the people change. */
	const brokenLaptops: Set<string> = (group.userData.brokenLaptops = new Set<string>());
	group.userData.liveFixtures = () => [...confHandles.flatMap((h) => h.laptopGroup.children), ...folderGroup.children].map((o) => o.userData.fixture as Fixture | undefined).filter((f) => f !== undefined);
	const laptopKey = (roomId: string, seat: number) => `laptop:${roomId}:${seat}`;
	const shared = new Set<unknown>([laptops.material, laptops.whole, laptops.wreck, laptops.plane]);
	disposables.push(confWalnutMat, laptops);

	const createEmissiveCanvasMat = (
		tex: THREE.CanvasTexture,
		emissiveIntensity: number,
		roughness: number,
	): THREE.MeshStandardMaterial => {
		const mat = new THREE.MeshStandardMaterial({
			map: tex,
			emissiveMap: tex,
			emissive: 0xffffff,
			emissiveIntensity,
			roughness,
		});
		disposables.push(mat);
		return mat;
	};

	const disposeGroupMeshes = (obj: THREE.Object3D) => {
		const seen = new Set<{ dispose: () => void }>();
		obj.traverse((child) => {
			if ((child as THREE.Mesh).isMesh) {
				const m = child as THREE.Mesh;
				if (m.geometry && !shared.has(m.geometry) && !seen.has(m.geometry)) {
					seen.add(m.geometry);
					m.geometry.dispose();
				}
				const mats = Array.isArray(m.material) ? m.material : [m.material];
				for (const mat of mats) {
					if (!mat || shared.has(mat) || seen.has(mat)) continue;
					const map = (mat as THREE.MeshStandardMaterial).map;
					if (map && !seen.has(map)) {
						seen.add(map);
						map.dispose();
					}
					seen.add(mat);
					mat.dispose();
				}
			}
		});
	};

	const clearDisposedChildren = (container: THREE.Object3D) => {
		while (container.children.length > 0) {
			const c = container.children[0]!;
			container.remove(c);
			disposeGroupMeshes(c);
		}
	};

	interface ConfHandle {
		spec: (typeof layout.conferenceRooms)[number];
		speakerRingMat: THREE.MeshStandardMaterial;
		wbCtx: CanvasRenderingContext2D;
		wbTex: THREE.CanvasTexture;
		laptopGroup: THREE.Group;
		lastLaptopKey: string;
		lastDoorKey: string;
	}
	const WB_W = 1280;
	const WB_H = 640;
	const confHandles: ConfHandle[] = [];

	const drawHeaderOn = (
		ctx: CanvasRenderingContext2D,
		opts: {
			bg: string;
			border: string;
			headerBg: string;
			title: string;
			titleFont: string;
			titleColor: string;
			rightText: string;
			rightColor: string;
		},
	) => {
		ctx.setTransform(SIGN_SCALE, 0, 0, SIGN_SCALE, 0, 0);
		ctx.fillStyle = opts.bg;
		ctx.fillRect(0, 0, WB_W, WB_H);
		ctx.strokeStyle = opts.border;
		ctx.lineWidth = 6;
		ctx.strokeRect(10, 10, WB_W - 20, WB_H - 20);
		ctx.fillStyle = opts.headerBg;
		ctx.fillRect(14, 14, WB_W - 28, 92);
		ctx.fillStyle = opts.titleColor;
		ctx.font = opts.titleFont;
		ctx.textAlign = "left";
		ctx.textBaseline = "middle";
		ctx.fillText(opts.title, 40, 58);
		ctx.textAlign = "right";
		ctx.font = '600 22px "SF Mono", Menlo, monospace';
		ctx.fillStyle = opts.rightColor;
		ctx.fillText(opts.rightText, WB_W - 40, 58);
		ctx.textAlign = "left";
	};

	const renderConfBoard = (h: ConfHandle, meeting: MeetingState | null) => {
		const accent = meeting?.interruptedByOperator ? "#ffbe5c" : meeting?.active ? "#5ef2c2" : undefined;
		drawHeaderOn(h.wbCtx, {
			bg: "#081713",
			border: accent ?? "#2f7c66",
			headerBg: "#0e2d26",
			title: meeting?.active ? `MEETING · ${meeting.projectName.toUpperCase()}` : `${h.spec.label} · STANDBY`,
			titleFont: '700 38px "Helvetica Neue", Helvetica, Arial, sans-serif',
			titleColor: "#dffaf0",
			rightText: meeting?.interruptedByOperator
				? "OPERATOR INTERRUPTED"
				: meeting?.active
					? `ROUND ${meeting.round}/${meeting.maxAutoRounds}`
					: "RESERVED",
			rightColor: accent ?? "#7cb8a6",
		});
		if (!meeting?.active) {
			h.wbCtx.fillStyle = "#8bc8b6";
			h.wbCtx.font = '500 28px "SF Mono", Menlo, monospace';
			h.wbCtx.fillText("This room is reserved for a meeting.", 44, 190);
			h.wbCtx.fillText("You will be told when it is yours.", 44, 240);
			h.wbCtx.fillText("Please leave each chair as you found it.", 44, 290);
		} else {
			h.wbCtx.fillStyle = "#f2dca2";
			h.wbCtx.font = '600 22px "SF Mono", Menlo, monospace';
			h.wbCtx.fillText(`AGENDA: ${meeting.agenda.slice(0, 74)}`, 40, 144);
			let y = 205;
			for (const msg of meeting.messages.slice(-6)) {
				const isOp = msg.speakerId === "operator";
				h.wbCtx.fillStyle = isOp ? "#ffbe5c" : "#5ef2c2";
				h.wbCtx.font = '700 22px "SF Mono", Menlo, monospace';
				h.wbCtx.fillText(`${msg.speakerName.toUpperCase()}${msg.interrupted ? " (INTERRUPT)" : ""}:`, 40, y);
				h.wbCtx.fillStyle = "#e6faf2";
				h.wbCtx.font = '500 22px "Helvetica Neue", Arial, sans-serif';
				const maxLineW = 1024 - 285;
				let line = msg.body;
				if (h.wbCtx.measureText(line).width > maxLineW) {
					const words = msg.body.split(/\s+/);
					let fit = "";
					for (const word of words) {
						const cand = fit ? `${fit} ${word}` : word;
						if (h.wbCtx.measureText(`${cand}…`).width <= maxLineW) fit = cand;
						else break;
					}
					line = fit ? `${fit}…` : `${msg.body.slice(0, 58)}…`;
				}
				h.wbCtx.fillText(line, 265, y);
				y += 66;
			}
		}
		h.wbTex.needsUpdate = true;
	};

	for (const cRoom of layout.conferenceRooms) {
		addFloor(cRoom.maxX - cRoom.minX, cRoom.maxZ - cRoom.minZ, cRoom.center.x, cRoom.center.z, bossCarpetMat, [
			cRoom.door.pos.x - cRoom.center.x,
			cRoom.center.z - cRoom.door.pos.z,
			1.5,
			2.9,
		]);

		const confTableGroup = new THREE.Group();
		confTableGroup.position.set(cRoom.tablePos.x, 0, cRoom.tablePos.z);
		if (cRoom.side === "west" || cRoom.side === "east") {
			confTableGroup.rotation.y = Math.PI / 2;
		}
		const tTop = new THREE.Mesh(chamferBox(2.05, 0.07, 4.5, 0.007), confWalnutMat);
		tTop.position.y = 0.74;
		tTop.castShadow = true;
		tTop.receiveShadow = true;
		confTableGroup.add(tTop);
		const tTrim = new THREE.Mesh(new THREE.BoxGeometry(2.08, 0.018, 4.53), brassFrameMat);
		tTrim.position.y = 0.74;
		confTableGroup.add(tTrim);
		for (const lz of [-1.45, 1.45]) {
			const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, 0.70, 20), alumTrimMat);
			leg.position.set(0, 0.35, lz);
			leg.castShadow = true;
			confTableGroup.add(leg);
		}
		const puckBase = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.21, 0.045, 24), baseboardMat);
		puckBase.position.y = 0.798;
		confTableGroup.add(puckBase);
		const speakerRingMat = new THREE.MeshStandardMaterial({
			color: 0x5ef2c2,
			emissive: 0x5ef2c2,
			emissiveIntensity: 0.8,
			roughness: 0.2,
		});
		disposables.push(speakerRingMat);
		const puckRing = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.014, 10, 28), speakerRingMat);
		puckRing.rotation.x = Math.PI / 2;
		puckRing.position.y = 0.822;
		confTableGroup.add(puckRing);
		fixtures.push({ kind: "shatter", key: `puck:${cRoom.id}`, material: "plastic", colors: [0x333535, 0x1c1e1e, 0x5ef2c2], objects: [puckBase, puckRing], sparks: true });
		// Carafes and tumblers on coasters along the centreline
		const coasterGeo = lathe([[0, -0.004], [0.047, -0.004], [0.048, -0.003], [0.048, 0.003], [0.047, 0.004], [0, 0.004]], 32);
		const coasterMat = new THREE.MeshStandardMaterial({ color: 0x223630, roughness: 0.58, metalness: 0.12 });
		disposables.push(coasterGeo, coasterMat);
		const carafes: Array<[number, number]> = [[0, -0.95], [0, 0.95]];
		const tumblers: Array<[number, number]> = [[-0.58, -1.2], [0.58, -1.2], [-0.58, 0], [0.58, 0], [-0.58, 1.2], [0.58, 1.2]];
		for (const [list, m, s, y] of [[carafes, brassFrameMat, 1.5, 0.779], [tumblers, coasterMat, 1, 0.779]] as const) for (const [x, z] of list) {
			const co = new THREE.Mesh(coasterGeo, m);
			co.scale.set(s, 1, s);
			co.position.set(x, y, z);
			confTableGroup.add(co);
		}
		const glass = tableGlass(carafes, tumblers, 0.7832);
		confTableGroup.add(...glass.meshes);
		disposables.push(...glass.disposables);
		group.add(confTableGroup);

		if (assets.models.officeChair) {
			for (const slot of cRoom.seatSlots) {
				const c = assets.models.officeChair.scene.clone(true);
				c.position.set(slot.pos.x, 0, slot.pos.z);
				c.rotation.y = slot.facingYaw;
				group.add(c);
			}
		}

		const { canvas: wbCanvas, ctx: wbCtx } = createHiDpiCanvas(WB_W, WB_H);
		const wbTex = configureCanvasTex(new THREE.CanvasTexture(wbCanvas), maxAniso);
		disposables.push(wbTex);

		const laptopGroup = new THREE.Group();
		laptopGroup.name = `ConferenceLaptops_${cRoom.id}`;
		group.add(laptopGroup);

		const handle: ConfHandle = {
			spec: cRoom,
			speakerRingMat,
			wbCtx,
			wbTex,
			laptopGroup,
			lastLaptopKey: "",
			lastDoorKey: "",
		};
		renderConfBoard(handle, null);
		const wbFrame = new THREE.Mesh(pictureFrame(5.0, 2.42, 0.03), brassFrameMat);
		wbFrame.position.set(cRoom.whiteboardPos.x, cRoom.whiteboardPos.y, cRoom.whiteboardPos.z);
		wbFrame.rotation.y = cRoom.side === "west" ? Math.PI / 2 : cRoom.side === "east" ? -Math.PI / 2 : 0;
		group.add(wbFrame);
		const wbScreen = new THREE.Mesh(
			new THREE.PlaneGeometry(5.0, 2.42),
			createEmissiveCanvasMat(wbTex, 0.9, 0.88),
		);
		wbScreen.position.z = 0.03;
		wbFrame.add(wbScreen);
		fixtures.push({ kind: "board", key: `board:${cRoom.id}`, material: "glass", colors: [0x081713, 0x2a3a36, 0xaebcb8], objects: [wbScreen], sparks: true });
		confHandles.push(handle);
	}

	const getConfHandle = (roomIndex = 0) => confHandles[roomIndex] ?? confHandles[0]!;

	const drawConferenceBoard = (meeting: MeetingState | null, roomIndex = 0) => {
		const h = confHandles[roomIndex];
		if (!h) return;
		renderConfBoard(h, meeting);
	};

	const setConferenceSpeakerState = (mode: "idle" | "agent" | "operator", roomIndex = 0) => {
		const h = confHandles[roomIndex];
		if (!h) return;
		const hex = mode === "operator" ? 0xffbe5c : mode === "agent" ? 0x5ef2c2 : 0x2e806b;
		h.speakerRingMat.color.setHex(hex);
		h.speakerRingMat.emissive.setHex(hex);
		glow(h.speakerRingMat, mode === "idle" ? 0.6 : 2.8);
	};

	const renderDashboardOnBoard = (
		h: ConfHandle,
		data: ConferenceScreenContent,
		badgeOverride?: string,
	) => {
		const pct = typeof data.progressPct === "number" ? Math.max(0, Math.min(100, Math.round(data.progressPct))) : null;
		const statusLabel = (badgeOverride ?? data.statusText ?? (pct !== null ? `${pct}% COMPLETE` : "ACTIVE")).toUpperCase();
		drawHeaderOn(h.wbCtx, {
			bg: "#051412",
			border: "#5ef2c2",
			headerBg: "#0c2d26",
			title: data.title.toUpperCase().slice(0, 40),
			titleFont: '700 32px "Helvetica Neue", Helvetica, Arial, sans-serif',
			titleColor: "#e6fff5",
			rightText: statusLabel.slice(0, 22),
			rightColor: "#5ef2c2",
		});

		let yCursor = 128;
		if (data.subtitle) {
			h.wbCtx.fillStyle = "#9adcc5";
			h.wbCtx.font = '500 20px "SF Mono", Menlo, monospace';
			h.wbCtx.fillText(data.subtitle.slice(0, 72), 42, yCursor);
			yCursor += 30;
		}

		// Progress bar
		if (pct !== null) {
			const barX = 42;
			const barW = WB_W - 84;
			const barH = 26;
			h.wbCtx.fillStyle = "rgba(18, 56, 46, 0.85)";
			h.wbCtx.fillRect(barX, yCursor, barW, barH);
			h.wbCtx.strokeStyle = "rgba(94, 242, 194, 0.45)";
			h.wbCtx.lineWidth = 2;
			h.wbCtx.strokeRect(barX, yCursor, barW, barH);
			h.wbCtx.fillStyle = pct >= 90 ? "#4ade80" : pct >= 45 ? "#5ef2c2" : "#ffbe5c";
			h.wbCtx.fillRect(barX + 2, yCursor + 2, Math.max(4, (barW - 4) * (pct / 100)), barH - 4);
			h.wbCtx.fillStyle = "#041410";
			h.wbCtx.font = '700 15px "SF Mono", Menlo, monospace';
			h.wbCtx.textAlign = "right";
			h.wbCtx.fillText(`${pct}%`, barX + Math.max(54, barW * (pct / 100) - 8), yCursor + 18);
			h.wbCtx.textAlign = "left";
			yCursor += 44;
		}

		// Left column: task checklist
		const hasMetrics = Boolean(data.metrics && data.metrics.length > 0);
		const listW = hasMetrics ? 790 : WB_W - 84;
		const tasks = data.tasks ?? [];
		tasks.slice(0, 6).forEach((t) => {
			const col =
				t.status === "done"
					? "#4ade80"
					: t.status === "blocked"
						? "#ff5c6a"
						: t.status === "active"
							? "#5ef2c2"
							: "#8ab8a8";
			const badge =
				t.status === "done" ? "DONE" : t.status === "blocked" ? "BLKD" : t.status === "active" ? "WORK" : "TODO";
			h.wbCtx.fillStyle = "rgba(10, 34, 28, 0.85)";
			h.wbCtx.fillRect(42, yCursor, listW, 50);
			h.wbCtx.fillStyle = col;
			h.wbCtx.fillRect(42, yCursor, 8, 50);
			h.wbCtx.font = '700 16px "SF Mono", Menlo, monospace';
			h.wbCtx.fillText(badge, 62, yCursor + 31);
			h.wbCtx.fillStyle = "#e8fff6";
			h.wbCtx.font = '500 20px "Helvetica Neue", Arial, sans-serif';
			h.wbCtx.fillText(t.title.slice(0, hasMetrics ? 42 : 66), 132, yCursor + 31);
			if (t.owner) {
				h.wbCtx.textAlign = "right";
				h.wbCtx.fillStyle = "#8bc8b6";
				h.wbCtx.font = '500 15px "SF Mono", Menlo, monospace';
				h.wbCtx.fillText(t.owner.slice(0, 14), 42 + listW - 14, yCursor + 31);
				h.wbCtx.textAlign = "left";
			}
			yCursor += 58;
		});

		// Right column: KPI metric cards
		if (hasMetrics && data.metrics) {
			let my = 160 + (pct !== null ? 44 : 0);
			const mx = 864;
			const mw = WB_W - mx - 42;
			for (const m of data.metrics.slice(0, 4)) {
				const borderCol = m.status === "bad" ? "#ff5c6a" : m.status === "warn" ? "#ffbe5c" : "#3dc49c";
				h.wbCtx.fillStyle = "rgba(12, 42, 34, 0.88)";
				h.wbCtx.fillRect(mx, my, mw, 76);
				h.wbCtx.strokeStyle = borderCol;
				h.wbCtx.lineWidth = 2;
				h.wbCtx.strokeRect(mx, my, mw, 76);
				h.wbCtx.fillStyle = "#8fd4be";
				h.wbCtx.font = '600 15px "SF Mono", Menlo, monospace';
				h.wbCtx.fillText(m.label.toUpperCase().slice(0, 16), mx + 14, my + 24);
				h.wbCtx.fillStyle = "#eafff7";
				h.wbCtx.font = '700 28px "SF Mono", Menlo, monospace';
				h.wbCtx.fillText(m.value.slice(0, 12), mx + 14, my + 58);
				if (m.delta) {
					h.wbCtx.textAlign = "right";
					h.wbCtx.fillStyle = m.delta.startsWith("+") ? "#4ade80" : "#5ef2c2";
					h.wbCtx.font = '700 16px "SF Mono", Menlo, monospace';
					h.wbCtx.fillText(m.delta.slice(0, 8), mx + mw - 14, my + 56);
					h.wbCtx.textAlign = "left";
				}
				my += 90;
			}
		}

		// Footer notes
		h.wbCtx.fillStyle = "rgba(18, 44, 38, 0.9)";
		h.wbCtx.fillRect(14, WB_H - 64, WB_W - 28, 50);
		h.wbCtx.fillStyle = data.notes ? "#f2dca2" : "#7cb8a6";
		h.wbCtx.font = '500 18px "SF Mono", Menlo, monospace';
		h.wbCtx.fillText(
			(data.notes ?? `LEAD BOARD · UPDATED BY ${(data.updatedBy ?? "SYSTEM").toUpperCase()}`).slice(0, 86),
			42,
			WB_H - 33,
		);
		h.wbTex.needsUpdate = true;
	};

	const updateConferenceScreen = (content: ConferenceScreenContent, roomIndex = 0) => {
		const h = confHandles[roomIndex];
		if (!h) return;
		renderDashboardOnBoard(h, content);
	};

	const updateConferenceHuddle = (
		leadName: string,
		project: string,
		subagents: Array<{ role: string; label: string }>,
		roomIndex = 0,
		custom?: ConferenceScreenContent | null,
	) => {
		const h = confHandles[roomIndex];
		if (!h) return;
		if (custom) {
			renderDashboardOnBoard(h, custom, `${subagents.length + 1} IN ROOM`);
			return;
		}
		const synthesized: ConferenceScreenContent = {
			roomKey: h.spec.id,
			title: `${leadName} · ${project}`,
			subtitle: `${subagents.length} active subagent${subagents.length === 1 ? "" : "s"} collaborating`,
			progressPct: Math.min(88, 28 + subagents.length * 16),
			statusText: `${subagents.length + 1} IN ROOM`,
			tasks: subagents.slice(0, 6).map((s, idx) => ({
				id: `sub-${idx}`,
				title: s.label,
				status: idx === 0 ? "active" : "active",
				owner: s.role,
			})),
			updatedBy: leadName,
			updatedAt: Date.now(),
		};
		renderDashboardOnBoard(h, synthesized, `${subagents.length + 1} IN ROOM`);
	};

	const updateConferenceLaptops = (
		seats: Array<{ seatIndex: number; label: string; colorHex?: number }>,
		roomIndex = 0,
	) => {
		const h = getConfHandle(roomIndex);
		if (!h) return;
		const nextKey = seats.map((s) => `${s.seatIndex}:${s.label}`).join("|");
		if (nextKey === h.lastLaptopKey) return;
		h.lastLaptopKey = nextKey;
		clearDisposedChildren(h.laptopGroup);
		for (const item of seats) {
			const slot = h.spec.seatSlots[item.seatIndex];
			if (!slot) continue;
			const lg = new THREE.Group();
			const fx = Math.sin(slot.facingYaw);
			const fz = Math.cos(slot.facingYaw);
			const distTowardTable = 0.518;
			lg.position.set(slot.pos.x + fx * distTowardTable, 0.788, slot.pos.z + fz * distTowardTable);
			lg.rotation.y = slot.facingYaw + Math.PI;

			const key = laptopKey(h.spec.id, item.seatIndex);
			const state = brokenLaptops.has(key) ? "wreck" : "whole";
			const body = new THREE.Mesh(laptops[state], laptops.material);
			body.castShadow = body.receiveShadow = true;
			const lc = document.createElement("canvas");
			lc.width = LAPTOP_SCREEN.pxW; lc.height = LAPTOP_SCREEN.pxH;
			drawLaptopScreen(lc.getContext("2d")!, item.label, `#${(item.colorHex ?? 0x5ce1e6).toString(16).padStart(6, "0")}`, state === "wreck");
			const scrTex = configureCanvasTex(new THREE.CanvasTexture(lc), maxAniso);
			const scr = new THREE.Mesh(
				laptops.plane,
				new THREE.MeshStandardMaterial({ map: scrTex, emissiveMap: scrTex, emissive: 0xffffff, emissiveIntensity: 0.85, roughness: 0.32 }),
			);
			scr.matrixAutoUpdate = false;
			scr.matrix.copy(laptops.screen[state]);
			lg.add(body, scr);
			lg.userData = {
				fixture: {
					kind: "custom", key, material: "plastic", colors: [0xaaa89c, 0x4b4d4c, 0x3a3c3c, 0x101111], objects: [body, scr], sparks: true,
					onBreak() {
						brokenLaptops.add(key);
						body.geometry = laptops.wreck;
						drawLaptopScreen(lc.getContext("2d")!, item.label, "#000", true);
						scrTex.needsUpdate = true;
						scr.matrix.copy(laptops.screen.wreck);
						scr.matrixWorldNeedsUpdate = true;
					},
				} satisfies Fixture,
			};
			h.laptopGroup.add(lg);
		}
	};

	// --- Lobby Centerpieces: Elevator, Reception Desk, Live Fleet Board ---
	// Brushed stainless sliding elevator doors behind player spawn (+Z wall)
	const elevGroup = new THREE.Group();
	elevGroup.position.set(0, 0, layout.lobby.maxZ - 0.11);
	const elevFrame = new THREE.Mesh(new THREE.BoxGeometry(2.35, 2.55, 0.18), alumTrimMat);
	elevFrame.position.y = 1.275;
	elevGroup.add(elevFrame);
	// Warm interior cab backing behind sliding doors
	const elevCabMat = new THREE.MeshStandardMaterial({
		color: 0x3b352a,
		emissive: 0xd8a85c,
		emissiveIntensity: 0.24,
		roughness: 0.55,
	});
	disposables.push(elevCabMat);
	const elevCab = new THREE.Mesh(new THREE.BoxGeometry(2.04, 2.38, 0.04), elevCabMat);
	elevCab.position.set(0, 1.19, 0.02);
	elevGroup.add(elevCab);
	const elevDoorL = new THREE.Mesh(new THREE.BoxGeometry(1.0, 2.38, 0.06), elevatorSteelMat);
	elevDoorL.position.set(-0.505, 1.19, -0.065);
	const elevDoorR = new THREE.Mesh(new THREE.BoxGeometry(1.0, 2.38, 0.06), elevatorSteelMat);
	elevDoorR.position.set(0.505, 1.19, -0.065);
	elevGroup.add(elevDoorL, elevDoorR);
	elevDoorL.userData.moves = elevDoorR.userData.moves = true;
	// Elevator door state machine (slides open smoothly on arrive/depart)
	let elevOpenAmount = 0;
	let elevTargetOpen = 0;
	let elevHoldTimer = 0;
	const triggerElevatorCycle = (_kind: "arrive" | "depart") => {
		elevTargetOpen = 1;
		elevHoldTimer = 3.2;
	};
	// Floor indicator plaque above elevator
	const indBox = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.16, 0.08), darkGapMat);
	indBox.position.set(0, 2.74, -0.06);
	elevGroup.add(indBox);
	const { canvas: elIndC, ctx: elIndCtx } = createHiDpiCanvas(256, 64);
	elIndCtx.fillStyle = "#081412";
	elIndCtx.fillRect(0, 0, 256, 64);
	elIndCtx.fillStyle = "#5ef2c2";
	elIndCtx.font = '700 28px "SF Mono", Menlo, monospace';
	elIndCtx.textAlign = "center";
	elIndCtx.textBaseline = "middle";
	elIndCtx.fillText("▲ FLOOR 04", 128, 34);
	const elIndTex = configureCanvasTex(new THREE.CanvasTexture(elIndC), maxAniso);
	const indGlowMat = createEmissiveCanvasMat(elIndTex, 0.95, 0.25);
	disposables.push(elIndTex);
	const indGlow = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.13), indGlowMat);
	indGlow.position.set(0, 2.74, -0.106);
	indGlow.rotation.y = Math.PI;
	elevGroup.add(indGlow);
	group.add(elevGroup);

	// Reception desk (apply scanned walnut PBR texture + brass Lumon counter terminal)
	if (assets.models.receptionDesk) {
		const rd = assets.models.receptionDesk.scene.clone(true);
		const walnutMat = new THREE.MeshStandardMaterial({
			userData: { surface: "wood" },
			map: cloneTextureRepeat(assets.textures.walnut.albedo, 2, 1),
			normalMap: cloneTextureRepeat(assets.textures.walnut.normal, 2, 1),
			roughnessMap: cloneTextureRepeat(assets.textures.walnut.roughness, 2, 1),
			color: 0xc9a68c, // oiled walnut: the one warm thing in a cool room
			normalScale: new THREE.Vector2(0.3, 0.3),
			roughness: 0.7,
			metalness: 0,
		});
		disposables.push(walnutMat);
		rd.traverse((obj) => {
			if ((obj as THREE.Mesh).isMesh) {
				const m = obj as THREE.Mesh;
				// The dark-brass ToeKick keeps its Blender material.
				if (m.name.includes("CounterTop") || m.name.includes("RecWhite")) {
					m.material = walnutMat;
				}
			}
		});
		rd.position.set(
			layout.lobby.receptionDeskPos.x,
			0,
			layout.lobby.receptionDeskPos.z,
		);
		// The fluted public fascia (+Z in the GLB) faces the lobby entrance; the work return faces the droplet.
		rd.rotation.y = 0;
		group.add(rd);

		// Reception console terminal with live HiDPI CRT (flipY = false) + brass desk lamp
		const { canvas: recC, ctx: recCtx } = createHiDpiCanvas(512, 384);
		const recTex = configureCanvasTex(new THREE.CanvasTexture(recC), maxAniso);
		recTex.flipY = false;
		const recScreenMat = createEmissiveCanvasMat(recTex, 0.92, 0.18);
		disposables.push(recTex);
		const drawReceptionCrt = (roomsCount: number, agentsCount: number, alertsCount: number, memosCount: number) => {
			recCtx.setTransform(SIGN_SCALE, 0, 0, SIGN_SCALE, 0, 0);
			recCtx.fillStyle = "#041612";
			recCtx.fillRect(0, 0, 512, 384);
			recCtx.strokeStyle = alertsCount > 0 ? "#ff4e5e" : "#5ef2c2";
			recCtx.lineWidth = 4;
			recCtx.strokeRect(12, 12, 488, 360);
			recCtx.fillStyle = "#0c352c";
			recCtx.fillRect(14, 14, 484, 58);
			recCtx.fillStyle = "#d8ffee";
			recCtx.font = '700 22px "SF Mono", Menlo, monospace';
			recCtx.textAlign = "left";
			recCtx.fillText("RECEPTION · FLOOR 04", 32, 50);
			recCtx.fillStyle = alertsCount > 0 ? "#ff5c6a" : "#5ef2c2";
			recCtx.font = '700 42px "SF Mono", Menlo, monospace';
			recCtx.fillText(`${agentsCount} ACTIVE`, 32, 148);
			recCtx.fillStyle = "#9fe6cb";
			recCtx.font = '600 20px "SF Mono", Menlo, monospace';
			recCtx.fillText(`${roomsCount} WINGS · ${memosCount} MEMOS`, 32, 204);
			recCtx.fillStyle = alertsCount > 0 ? "#ff5c6a" : "#69d6b3";
			recCtx.fillText(alertsCount > 0 ? `! ${alertsCount} ALERT(S) PENDING` : "✓ ALL SYSTEMS NOMINAL", 32, 252);
			recCtx.fillStyle = "#7cb8a6";
			recCtx.font = '500 15px "SF Mono", Menlo, monospace';
			recCtx.fillText("VISITORS ARE EXPECTED. WAIT.", 32, 336);
			recTex.needsUpdate = true;
		};
		drawReceptionCrt(layout.rooms.length, 0, 0, 0);
		(group.userData as Record<string, unknown>).drawReceptionCrt = drawReceptionCrt;

		if (assets.models.dasherTerminal) {
			const term = assets.models.dasherTerminal.scene.clone(true);
			term.position.set(
				layout.lobby.receptionDeskPos.x - 0.85,
				1.085,
				layout.lobby.receptionDeskPos.z - 0.04,
			);
			term.rotation.y = Math.PI * 0.14;
			term.scale.setScalar(0.82);
			term.traverse((obj) => {
				if ((obj as THREE.Mesh).isMesh && obj.name.includes("CRT_Screen")) {
					(obj as THREE.Mesh).material = recScreenMat;
				}
			});
			group.add(term);
			fixtures.push(terminalFixture(term, "crt:reception"));
		}
		const lampAt = fixtures.length;
		const lampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.03, 24), brassFrameMat);
		lampBase.position.set(layout.lobby.receptionDeskPos.x + 1.05, 1.10, layout.lobby.receptionDeskPos.z);
		group.add(lampBase);
		const lampStem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.34, 12), brassFrameMat);
		lampStem.position.set(layout.lobby.receptionDeskPos.x + 1.05, 1.27, layout.lobby.receptionDeskPos.z);
		group.add(lampStem);
		const lampShade = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.11, 24, 1, false), brassFrameMat);
		lampShade.position.set(layout.lobby.receptionDeskPos.x + 1.05, 1.44, layout.lobby.receptionDeskPos.z);
		group.add(lampShade);
		fixtures.splice(lampAt, 0, { kind: "topple", key: "lamp:reception", material: "metal", colors: [0xfff0cf, 0xcbaf76, 0xe8e2cf], objects: [lampBase, lampStem, lampShade], sparks: true, axis: [-1, 0, 0] });
	}

	// Overhead lobby wall lettering sign above corridor arch (2× HiDPI supersampled, anti-bloom emissive)
	const { canvas: archCanvas, ctx: actx } = createHiDpiCanvas(1024, 192);
	actx.fillStyle = "#0a221d";
	actx.fillRect(0, 0, 1024, 192);
	actx.strokeStyle = "#b89448";
	actx.lineWidth = 5;
	actx.strokeRect(10, 10, 1004, 172);
	actx.fillStyle = "#e7faf3";
	actx.font = '600 68px "Helvetica Neue", Helvetica, Arial, sans-serif';
	actx.textAlign = "center";
	actx.textBaseline = "middle";
	actx.fillText("OPERATIONS FLOOR", 512, 82);
	actx.font = '500 22px "SF Mono", Menlo, monospace';
	actx.fillStyle = "#77d4b8";
	actx.fillText("SUITE 04 · AGENT WORKSPACE", 512, 144);
	const archTex = configureCanvasTex(new THREE.CanvasTexture(archCanvas), maxAniso);
	const archSignFrontMat = createEmissiveCanvasMat(archTex, 0.62, 0.25);
	const archSign = new THREE.Mesh(
		new THREE.BoxGeometry(2.85, 0.42, 0.06),
		[
			alumTrimMat,
			alumTrimMat,
			alumTrimMat,
			alumTrimMat,
			archSignFrontMat,
			alumTrimMat,
		],
	);
	// Mount cleanly on the lobby soffit bulkhead strictly above corridor ceiling (2.95m)
	archSign.position.set(0, 3.17, layout.lobby.minZ + 0.05);
	group.add(archSign);
	fixtures.push({ kind: "board", key: "board:arch", material: "plastic", colors: [0x0a221d, 0xcbcdcd], objects: [archSign], face: 4, sparks: true });

	// Reception Live Fleet Board (mounted on west lobby wall, 2× HiDPI supersampled)
	const FB_W = 1280;
	const FB_H = 720;
	const { canvas: fbCanvas, ctx: fbCtx } = createHiDpiCanvas(FB_W, FB_H);
	const fbTex = configureCanvasTex(new THREE.CanvasTexture(fbCanvas), maxAniso);
	drawFleetBoard(fbCtx, FB_W, FB_H, layout, 0, 0);
	const fbFrame = new THREE.Mesh(pictureFrame(2.88, 1.56, 0.03), brassFrameMat);
	fbFrame.position.set(
		layout.lobby.fleetBoardPos.x,
		layout.lobby.fleetBoardPos.y,
		layout.lobby.fleetBoardPos.z,
	);
	fbFrame.rotation.y = layout.lobby.fleetBoardYaw;
	group.add(fbFrame);
	const fbScreen = new THREE.Mesh(
		new THREE.PlaneGeometry(2.88, 1.56),
		createEmissiveCanvasMat(fbTex, 0.68, 0.16),
	);
	fbScreen.position.set(0, 0, 0.03);
	fbFrame.add(fbScreen);
	fixtures.push({ kind: "board", key: "board:fleet", material: "glass", colors: [0x081713, 0x2a3a36, 0xaebcb8], objects: [fbScreen], sparks: true });

	// Framed gallery art in rooms + lobby (project rooms swap in real workspace assets dynamically)
	interface RoomArtSlot {
		artMat: THREE.MeshStandardMaterial;
		frameW: number;
		frameH: number;
		defaultTexIndex: number;
		appliedUrl: string | null;
	}
	const PAINTING_FILES = [
		"painting-coastal",
		"painting-courtyard",
		"painting-horizon",
		"painting-still-life",
	];
	const roomArtSlots = new Map<string, RoomArtSlot[]>();
	const artLoader = new THREE.TextureLoader();
	artLoader.setCrossOrigin("anonymous");
	const loadedArtTextures = new Map<string, THREE.Texture>();
	const loadingArtUrls = new Set<string>();

	/** The brass lamps over the paintings. The light tracer reads them, so they light the canvas and the wall for real. */
	const pictureLamps: Array<{ x: number; y: number; z: number; halfX: number; halfZ: number }> = [];
	(group.userData as Record<string, unknown>).pictureLamps = pictureLamps;
	const mountPainting = (
		pos: { x: number; y: number; z: number },
		yaw: number,
		texIndex: number,
		w: number,
		h: number,
		roomId?: string,
	) => {
		const tex = assets.textures.paintings[texIndex % Math.max(1, assets.textures.paintings.length)];
		const pGroup = new THREE.Group();
		pGroup.position.set(pos.x, pos.y, pos.z);
		pGroup.rotation.y = yaw;
		const frame = new THREE.Mesh(pictureFrame(w, h, 0.028, true), brassFrameMat);
		frame.castShadow = true;
		pGroup.add(frame);
		const artMat = tex
			? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.58, metalness: 0.02 })
			: new THREE.MeshStandardMaterial({ color: 0x24423b, roughness: 0.65 });
		disposables.push(artMat);
		const art = new THREE.Mesh(new THREE.PlaneGeometry(w, h), artMat);
		art.position.z = 0.028;
		pGroup.add(art);
		group.add(pGroup);
		fixtures.push({ kind: "hang", key: `art:${pos.x.toFixed(1)},${pos.z.toFixed(1)}`, material: "glass", colors: [0xdfeae8, 0xc8d6d4, 0xcbaf76], objects: [pGroup], facing: yaw });
		const px = Math.sin(yaw), pz = Math.cos(yaw);
		pictureLamps.push({ x: pos.x + px * 0.17, y: pos.y + h / 2 + 0.12, z: pos.z + pz * 0.17, halfX: Math.abs(pz) * w * 0.28 + 0.015, halfZ: Math.abs(px) * w * 0.28 + 0.015 });
		if (roomId) {
			const list = roomArtSlots.get(roomId) ?? [];
			list.push({
				artMat,
				frameW: w,
				frameH: h,
				defaultTexIndex: texIndex % Math.max(1, assets.textures.paintings.length),
				appliedUrl: null,
			});
			roomArtSlots.set(roomId, list);
		}
	};

	const applyCoverTexture = (slot: RoomArtSlot, tex: THREE.Texture) => {
		const img = tex.image as { width?: number; height?: number } | undefined;
		const clone = tex.clone();
		clone.colorSpace = THREE.SRGBColorSpace;
		clone.anisotropy = maxAniso;
		clone.wrapS = THREE.ClampToEdgeWrapping;
		clone.wrapT = THREE.ClampToEdgeWrapping;
		if (img && img.width && img.height) {
			const imgAspect = img.width / img.height;
			const frameAspect = slot.frameW / slot.frameH;
			if (imgAspect > frameAspect) {
				const rx = frameAspect / imgAspect;
				clone.repeat.set(rx, 1);
				clone.offset.set((1 - rx) * 0.5, 0);
			} else {
				const ry = imgAspect / frameAspect;
				clone.repeat.set(1, ry);
				clone.offset.set(0, (1 - ry) * 0.5);
			}
		}
		clone.needsUpdate = true;
		disposables.push(clone);
		slot.artMat.map = clone;
		slot.artMat.needsUpdate = true;
	};

	const updateRoomWallArt = (projectMedia: Record<string, WorkMediaItem[]>) => {
		for (const [roomId, slots] of roomArtSlots) {
			const imgs = (projectMedia[roomId] ?? []).filter((m) => m.kind === "image" && m.url);
			if (imgs.length === 0) continue;
			slots.forEach((slot, idx) => {
				if (idx >= imgs.length) return;
				const item = imgs[idx]!;
				if (slot.appliedUrl === item.url) return;
				slot.appliedUrl = item.url;
				// If another default slot in this room displays the same built-in painting, swap it to an unused index
				const matchingBuiltIn = PAINTING_FILES.findIndex((slug) => item.url.includes(slug));
				if (matchingBuiltIn >= 0 && assets.textures.paintings.length > 1) {
					const used = new Set(slots.filter((s) => s !== slot).map((s) => s.defaultTexIndex));
					used.add(matchingBuiltIn);
					for (const other of slots) {
						if (other === slot || other.appliedUrl) continue;
						if (other.defaultTexIndex === matchingBuiltIn) {
							const alt = assets.textures.paintings.findIndex((_, ti) => !used.has(ti));
							const nextIdx = alt >= 0 ? alt : (matchingBuiltIn + 1) % assets.textures.paintings.length;
							other.defaultTexIndex = nextIdx;
							other.artMat.map = assets.textures.paintings[nextIdx] ?? null;
							other.artMat.needsUpdate = true;
							used.add(nextIdx);
						}
					}
				}
				const cached = loadedArtTextures.get(item.url);
				if (cached) {
					applyCoverTexture(slot, cached);
					return;
				}
				if (loadingArtUrls.has(item.url)) return;
				loadingArtUrls.add(item.url);
				const needsHeader = item.url.startsWith("/api/");
				const loadPromise = needsHeader
					? fetch(item.url, { headers: { "X-Pulsar": "1" } })
							.then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`HTTP ${r.status}`))))
							.then((blob) => {
								const objUrl = URL.createObjectURL(blob);
								return new Promise<THREE.Texture>((resolve, reject) => {
									artLoader.load(
										objUrl,
										(t) => {
											URL.revokeObjectURL(objUrl);
											resolve(t);
										},
										undefined,
										(err) => {
											URL.revokeObjectURL(objUrl);
											reject(err);
										},
									);
								});
							})
					: new Promise<THREE.Texture>((resolve, reject) => {
							artLoader.load(item.url, resolve, undefined, reject);
						});
				void loadPromise
					.then((tex) => {
						loadingArtUrls.delete(item.url);
						loadedArtTextures.set(item.url, tex);
						for (const list of roomArtSlots.values()) {
							for (const s of list) {
								if (s.appliedUrl === item.url) applyCoverTexture(s, tex);
							}
						}
					})
					.catch(() => {
						loadingArtUrls.delete(item.url);
					});
			});
		}
	};

	// Lobby hero painting on north-east lobby shoulder (clear of Boss's Office & Weapons Room doorways!)
	mountPainting({ x: 3.35, y: 1.82, z: layout.lobby.minZ + 0.08 }, 0, 0, 2.35, 1.32);

	const credenzaGeo = cabinet(0.46, 0.72, 2.2, 4);
	disposables.push(credenzaGeo);
	// Room paintings + architectural dressing (potted plants + walnut credenza)
	for (const room of layout.rooms) {
		for (const p of room.paintings) {
			mountPainting(p.pos, p.yaw, p.textureIndex, p.width, p.height, room.id);
		}
		const farX = room.side === "west" ? room.minX + 0.65 : room.maxX - 0.65;
		addPottedPlant(farX, room.minZ + 0.65, 1.12);
		addPottedPlant(farX, room.maxZ - 0.65, 0.96);
		const cred = new THREE.Mesh(credenzaGeo, coffeeWalnutMat);
		cred.position.set(room.side === "west" ? room.minX + 0.25 : room.maxX - 0.25, 0, room.center.z);
		cred.castShadow = true;
		cred.receiveShadow = true;
		group.add(cred);
	}

	// --- Executive Boss's Office furnishings (Walnut Desk, Chair, Brass Lamp, Painting, Work Folders) ---
	const bossWalnutMat = new THREE.MeshStandardMaterial({
		userData: { surface: "wood" },
		map: cloneTextureRepeat(assets.textures.walnut.albedo, 2, 1),
		normalMap: cloneTextureRepeat(assets.textures.walnut.normal, 2, 1),
		roughnessMap: cloneTextureRepeat(assets.textures.walnut.roughness, 2, 1),
		color: 0xb08f78, // oiled executive walnut, a step darker than the reception counter
		normalScale: new THREE.Vector2(0.3, 0.3),
		roughness: 0.7,
		metalness: 0,
	});
	disposables.push(bossWalnutMat);
	const bossDeskGroup = new THREE.Group();
	bossDeskGroup.position.set(boss.deskPos.x, 0, boss.deskPos.z);
	if (assets.models.bossDesk) {
		// Blender executive desk: walnut slab, fluted modesty panels, flush blotter and banker's lamp in one GLB.
		const deskModel = assets.models.bossDesk.scene.clone(true);
		deskModel.traverse((obj) => {
			if ((obj as THREE.Mesh).isMesh && obj.name.startsWith("WalnutBody")) {
				(obj as THREE.Mesh).material = bossWalnutMat;
			}
		});
		bossDeskGroup.add(deskModel);
		const lampGlass: THREE.Object3D[] = [];
		deskModel.traverse((o) => { if (o.name.startsWith("LampShade") || o.name.startsWith("LampGlow")) lampGlass.push(o); });
		if (lampGlass.length) fixtures.push({ kind: "shatter", key: "lamp:boss", material: "glass", colors: [0x0a5c38, 0x147a4c, 0xffefce], objects: lampGlass, sparks: true });
		// The bulb under the green shade of the desk lamp.
		pictureLamps.push({ x: boss.deskPos.x + 0.42, y: 1.09, z: boss.deskPos.z - 1.02, halfX: 0.03, halfZ: 0.1 });
	} else {
		// Executive walnut desk slab & sculpted side panels
		const bTop = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.065, 2.55), bossWalnutMat);
		bTop.position.set(0, 0.74, 0);
		bTop.castShadow = true;
		bTop.receiveShadow = true;
		bossDeskGroup.add(bTop);
		const bBase = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.71, 2.38), bossWalnutMat);
		bBase.position.set(0.05, 0.355, 0);
		bBase.castShadow = true;
		bBase.receiveShadow = true;
		bossDeskGroup.add(bBase);
		// Brass inlay strip along front edge facing doorway
		const bTrim = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.024, 2.56), brassFrameMat);
		bTrim.position.set(-0.562, 0.74, 0);
		bossDeskGroup.add(bTrim);
		// Leather desk blotter pad
		const blotter = new THREE.Mesh(
			new THREE.BoxGeometry(0.46, 0.008, 0.82),
			new THREE.MeshStandardMaterial({ color: 0x11241f, roughness: 0.65 }),
		);
		blotter.position.set(0.24, 0.777, 0);
		bossDeskGroup.add(blotter);
		// Executive brass banker lamp
		const bLampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.03, 24), brassFrameMat);
		bLampBase.position.set(0.26, 0.79, -1.0);
		bossDeskGroup.add(bLampBase);
		const bLampStem = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.36, 12), brassFrameMat);
		bLampStem.position.set(0.26, 0.97, -1.0);
		bossDeskGroup.add(bLampStem);
		const bLampShade = new THREE.Mesh(
			new THREE.BoxGeometry(0.14, 0.08, 0.24),
			new THREE.MeshStandardMaterial({ color: 0x1b7a53, emissive: 0x3ef0a8, emissiveIntensity: 0.45, roughness: 0.22 }),
		);
		bLampShade.position.set(0.22, 1.15, -1.0);
		bossDeskGroup.add(bLampShade);
	}
	// Boss chair behind desk
	const bossChair = assets.models.scanLoungeChair ?? assets.models.officeChair;
	if (bossChair) {
		const bChair = bossChair.scene.clone(true);
		bChair.position.set(assets.models.scanLoungeChair ? 1.14 : 0.95, 0, 0);
		bChair.rotation.y = -Math.PI / 2;
		if (!assets.models.scanLoungeChair) bChair.scale.setScalar(1.06);
		bossDeskGroup.add(bChair);
	}
	// Engraved brass Boss desk nameplate facing visitor doorway
	const npBlock = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.055, 0.34), bossWalnutMat);
	npBlock.position.set(-0.46, 0.805, -0.02);
	npBlock.rotation.y = 0.04;
	bossDeskGroup.add(npBlock);
	const { canvas: npC, ctx: npCtx } = createHiDpiCanvas(384, 96);
	npCtx.fillStyle = "#261d0f";
	npCtx.fillRect(0, 0, 384, 96);
	npCtx.strokeStyle = "#d9b766";
	npCtx.lineWidth = 4;
	npCtx.strokeRect(6, 6, 372, 84);
	npCtx.fillStyle = "#fcefc8";
	npCtx.font = '700 32px "Helvetica Neue", Helvetica, Arial, sans-serif';
	npCtx.textAlign = "center";
	npCtx.textBaseline = "middle";
	npCtx.fillText("DIRECTOR", 192, 38);
	npCtx.fillStyle = "#c9a65a";
	npCtx.font = '600 16px "SF Mono", Menlo, monospace';
	npCtx.fillText("OPERATIONS · SUITE 04", 192, 68);
	const npTex = configureCanvasTex(new THREE.CanvasTexture(npC), maxAniso);
	const npFaceMat = new THREE.MeshStandardMaterial({ map: npTex, roughness: 0.3, metalness: 0.65 });
	disposables.push(npTex, npFaceMat);
	const npFace = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.046), npFaceMat);
	npFace.position.set(-0.501, 0.806, -0.02);
	npFace.rotation.y = -Math.PI / 2 + 0.04;
	bossDeskGroup.add(npFace);
	fixtures.push({ kind: "shatter", key: "nameplate", material: "wood", colors: [0x7a553a, 0x5a3b26, 0xd9b766], objects: [npBlock, npFace] });

	group.add(bossDeskGroup);

	// Hero painting behind Boss's desk + corner plants & walnut credenza
	mountPainting({ x: boss.maxX - 0.06, y: 1.85, z: 0 }, -Math.PI / 2, 1, 2.7, 1.52);
	addPottedPlant(boss.maxX - 0.65, boss.minZ + 0.68, 1.18);
	addPottedPlant(boss.maxX - 0.65, boss.maxZ - 0.68, 1.05);
	const bossCredenza = new THREE.Mesh(cabinet(0.48, 0.74, 2.4, 4), bossWalnutMat);
	bossCredenza.position.set(boss.maxX - 0.26, 0, 0);
	bossCredenza.castShadow = true;
	bossCredenza.receiveShadow = true;
	group.add(bossCredenza);

	// --- Manager's Computer Terminal (Embedded Live Pulsar Web UI) on Boss's walnut desk (2× HiDPI) ---
	const { canvas: mgrCanvas, ctx: mctx } = createHiDpiCanvas(512, 384);
	mctx.fillStyle = "#041612";
	mctx.fillRect(0, 0, 512, 384);
	mctx.strokeStyle = "#5ef2c2";
	mctx.lineWidth = 4;
	mctx.strokeRect(12, 12, 488, 360);
	mctx.fillStyle = "#0f352b";
	mctx.fillRect(14, 14, 484, 58);
	mctx.fillStyle = "#d8f8ed";
	mctx.font = '700 24px "SF Mono", Menlo, monospace';
	mctx.fillText("COMMAND CENTER", 32, 50);
	mctx.fillStyle = "#5ef2c2";
	mctx.font = '600 18px "SF Mono", Menlo, monospace';
	mctx.fillText("● LIVE WEB UI READY", 32, 118);
	mctx.fillStyle = "#c9a65a";
	mctx.font = '600 20px "Helvetica Neue", Arial, sans-serif';
	mctx.fillText("EMBEDDED CONSOLE (/p/web/)", 32, 168);
	mctx.fillStyle = "rgba(216, 248, 237, 0.85)";
	mctx.font = '500 16px "SF Mono", Menlo, monospace';
	mctx.fillText("• FULL FLEET & INBOX CONTROL", 32, 214);
	mctx.fillText("• LIVE AGENT TRANSCRIPTS", 32, 244);
	mctx.fillText("• APPROVALS & PR TRACKING", 32, 274);
	mctx.fillStyle = "#165242";
	mctx.fillRect(32, 306, 448, 44);
	mctx.fillStyle = "#e8fff6";
	mctx.font = '700 20px "SF Mono", Menlo, monospace';
	mctx.textAlign = "center";
	mctx.fillText("PLEASE BE SEATED", 256, 335);
	const mgrTex = configureCanvasTex(new THREE.CanvasTexture(mgrCanvas), maxAniso);
	// dasher-terminal.glb CRT_Screen UVs map v=0 at top, so flipY must be false
	mgrTex.flipY = false;
	disposables.push(mgrTex);

	if (assets.models.dasherTerminal) {
		const mgrTerm = assets.models.dasherTerminal.scene.clone(true);
		mgrTerm.position.set(boss.managerPcPos.x, boss.managerPcPos.y, boss.managerPcPos.z);
		// Orient screen (+Z local face) directly toward the Boss's executive leather chair
		mgrTerm.rotation.y = Math.atan2(
			boss.chairPos.x - boss.managerPcPos.x,
			boss.chairPos.z - boss.managerPcPos.z,
		);
		mgrTerm.scale.setScalar(0.94);
		const mgrScreenMat = new THREE.MeshStandardMaterial({
			map: mgrTex,
			emissiveMap: mgrTex,
			emissive: 0xffffff,
			emissiveIntensity: 1.05,
			roughness: 0.14,
			metalness: 0.08,
		});
		disposables.push(mgrScreenMat);
		mgrTerm.traverse((obj) => {
			if ((obj as THREE.Mesh).isMesh && obj.name.includes("CRT_Screen")) {
				const m = obj as THREE.Mesh;
				m.material = mgrScreenMat;
			}
		});
		group.add(mgrTerm);
		fixtures.push(terminalFixture(mgrTerm, "crt:boss"));
	}

	// --- Severance Armory / Weapons Room (Steel pegboard, workbench, gallery track light & 3 pickable weapons) ---
	// Grey linoleum bench top, enamelled steel legs and stands, light perforated steel board behind the weapons.
	const benchMat = applySurface(new THREE.MeshStandardMaterial({ color: 0x6f7a74, roughness: 0.36 }), "enamel", surf);
	const pegMat = applySurface(new THREE.MeshStandardMaterial({ color: 0x59635e, roughness: 0.42 }), "enamel", surf);
	const pegBoardMat = applySurface(new THREE.MeshStandardMaterial({ color: 0xc6cbc3, roughness: 0.33 }), "perforated", surf);
	const redAccentMat = new THREE.MeshStandardMaterial({
		color: 0xd93a49,
		emissive: 0xff2a3c,
		emissiveIntensity: 0.9,
		roughness: 0.25,
	});
	disposables.push(benchMat, pegMat, pegBoardMat, redAccentMat);

	const weaponsGroup = new THREE.Group();
	weaponsGroup.name = "WeaponsRoomRack";
	// Workbench along west wall (clear of steel pegboard at minX + 0.14)
	const wBenchTop = new THREE.Mesh(new RoundedBoxGeometry(0.92, 0.036, 4.8, 3, 0.012), benchMat);
	wBenchTop.position.set(weapons.minX + 0.64, 0.837, 0);
	wBenchTop.castShadow = true;
	wBenchTop.receiveShadow = true;
	weaponsGroup.add(wBenchTop);
	// Legs, drawers and shelf: RoomStories.ts
	// Vertical steel pegboard rack behind workbench
	const pegboard = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.58, 4.76), pegBoardMat);
	pegboard.position.set(weapons.minX + 0.14, 1.66, 0);
	pegboard.receiveShadow = true;
	weaponsGroup.add(pegboard);
	const satinBrassMat = new THREE.MeshStandardMaterial({ color: 0xa08142, roughness: 0.56, metalness: 0.62 });
	disposables.push(satinBrassMat);
	const pegTrim = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.04, 4.82), satinBrassMat);
	pegTrim.position.set(weapons.minX + 0.15, 2.46, 0);
	weaponsGroup.add(pegTrim);
	// Overhead amber/warm armory track rail sign (2× HiDPI supersampled, anti-bloom emissive)
	const { canvas: armCanvas, ctx: armCtx } = createHiDpiCanvas(768, 128);
	armCtx.fillStyle = "#1d0c09";
	armCtx.fillRect(0, 0, 768, 128);
	armCtx.strokeStyle = "#ff8547";
	armCtx.lineWidth = 4;
	armCtx.strokeRect(8, 8, 752, 112);
	armCtx.fillStyle = "#ffece0";
	armCtx.font = '700 44px "Helvetica Neue", Helvetica, Arial, sans-serif';
	armCtx.textAlign = "center";
	armCtx.textBaseline = "middle";
	armCtx.fillText("SECURITY ARMORY", 384, 52);
	armCtx.fillStyle = "#ffb38a";
	armCtx.font = '600 18px "SF Mono", Menlo, monospace';
	armCtx.fillText("SIGN OUT EACH ITEM  ·  RETURN IT CLEAN  ·  DO NOT DISCUSS IT", 384, 96);
	const armTex = configureCanvasTex(new THREE.CanvasTexture(armCanvas), maxAniso);
	disposables.push(armTex);
	const armSign = new THREE.Mesh(
		new THREE.PlaneGeometry(3.2, 0.54),
		createEmissiveCanvasMat(armTex, 0.68, 0.25),
	);
	armSign.position.set(weapons.minX + 0.19, 2.82, 0);
	armSign.rotation.y = Math.PI / 2;
	weaponsGroup.add(armSign);
	fixtures.push({ kind: "board", key: "board:arms", material: "plastic", colors: [0x0a221d, 0xb89448], objects: [armSign], sparks: true });

	// Build rack cradles & crisp 3D pickable weapon props
	const weaponRackMeshes = new Map<WeaponKind, THREE.Group>();
	const weaponPlaqueMats = new Map<WeaponKind, THREE.MeshStandardMaterial>();
	for (const p of weapons.pickups) {
		const slot = new THREE.Group();
		slot.position.set(p.pos.x, p.pos.y, p.pos.z);

		// Cradle pedestals on workbench
		const stand = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.04, 0.62), pegMat);
		stand.position.set(-0.08, -0.21, 0);
		slot.add(stand);
		const strip = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.02, 0.58), redAccentMat);
		strip.position.set(0.088, -0.19, 0);
		slot.add(strip);

		// Small weapon name plaque facing east (2× HiDPI supersampled)
		const { canvas: pc, ctx: pctx } = createHiDpiCanvas(256, 64);
		pctx.fillStyle = "#161b1d";
		pctx.fillRect(0, 0, 256, 64);
		pctx.strokeStyle = "#ff8547";
		pctx.lineWidth = 3;
		pctx.strokeRect(4, 4, 248, 56);
		pctx.fillStyle = "#fff1e8";
		pctx.font = '700 22px "SF Mono", Menlo, monospace';
		pctx.textAlign = "center";
		pctx.textBaseline = "middle";
		pctx.fillText(p.kind.toUpperCase(), 128, 34);
		const pTex = configureCanvasTex(new THREE.CanvasTexture(pc), maxAniso);
		disposables.push(pTex);
		const pMat = new THREE.MeshStandardMaterial({
			map: pTex,
			emissiveMap: pTex,
			emissive: 0xffffff,
			emissiveIntensity: 0.65,
			roughness: 0.28,
		});
		disposables.push(pMat);
		weaponPlaqueMats.set(p.kind, pMat);
		const plaque = new THREE.Mesh(new THREE.PlaneGeometry(0.54, 0.135), pMat);
		plaque.position.set(0.09, -0.13, 0);
		plaque.rotation.y = Math.PI / 2;
		slot.add(plaque);

		// Actual 3D weapon prop floating slightly angled above cradle / pegboard
		const wMesh = createWeaponMesh(p.kind, assets);
		if (p.kind === "bat") {
			wMesh.position.set(-0.28, 0.36, 0);
			wMesh.rotation.set(Math.PI * 0.42, 0.08, -0.04);
			wMesh.scale.setScalar(1.12);
		} else if (p.kind === "saw") {
			wMesh.position.set(-0.28, 0.36, 0);
			wMesh.rotation.set(0, Math.PI / 2, 0.06);
			wMesh.scale.setScalar(1.2);
		} else {
			// The Blender sidearm lies in profile along the board (its barrel is local -Z); the
			// procedural fallback keeps its authored quarter turn.
			wMesh.position.set(-0.26, 0.36, 0);
			wMesh.rotation.set(assets.models.weaponGun ? 0.1 : 0, assets.models.weaponGun ? 0 : Math.PI / 2, 0);
			wMesh.scale.setScalar(1.25);
		}
		slot.add(wMesh);
		weaponRackMeshes.set(p.kind, wMesh);

		// Brass cradle pegs carry each Blender weapon off the pegboard, so nothing hangs in mid-air.
		// The hold points are in the GLB mesh frame; a ray from below finds the weapon's underside
		// there. The procedural fallback keeps its bare cradle.
		const carried = wMesh.getObjectByName(RACK_PEG_ANCHOR[p.kind]);
		if (carried) {
			slot.updateMatrixWorld(true);
			const boardX = slot.position.x - 0.5;
			const tipX = new THREE.Box3().setFromObject(wMesh).max.x + 0.014;
			const ray = new THREE.Raycaster();
			for (const local of RACK_PEGS[p.kind]) {
				const at = carried.localToWorld(new THREE.Vector3(...local));
				ray.set(new THREE.Vector3(at.x, at.y - 0.4, at.z), new THREE.Vector3(0, 1, 0));
				ray.far = 0.8;
				const hit = ray.intersectObject(wMesh, true)[0];
				if (!hit) continue;
				const len = tipX - boardX;
				const y = hit.point.y - RACK_PEG_RADIUS - slot.position.y;
				const z = at.z - slot.position.z;
				const peg = new THREE.Mesh(new THREE.CylinderGeometry(RACK_PEG_RADIUS, RACK_PEG_RADIUS, len, 12), brassFrameMat);
				peg.rotation.z = Math.PI / 2;
				peg.position.set(boardX + len / 2 - slot.position.x, y, z);
				const tip = new THREE.Mesh(new THREE.SphereGeometry(RACK_PEG_RADIUS * 1.45, 12, 8), brassFrameMat);
				tip.position.set(tipX - slot.position.x, y + RACK_PEG_RADIUS * 0.6, z);
				const rose = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.008, 20), brassFrameMat);
				rose.rotation.z = Math.PI / 2;
				rose.position.set(-0.496, y, z);
				peg.castShadow = true;
				slot.add(peg, tip, rose);
			}
		}
		weaponsGroup.add(slot);
	}
	group.add(weaponsGroup);

	const setWeaponRackVisible = (kind: WeaponKind, visible: boolean) => {
		const m = weaponRackMeshes.get(kind);
		if (m) m.visible = visible;
		const pm = weaponPlaqueMats.get(kind);
		if (pm) glow(pm, visible ? 0.72 : 0.18);
	};

	// Upholstery, sheet metal, cartons and the coat: props/Furniture.ts, one mesh per room
	const furniture = buildFurniture(layout, surf);
	disposables.push(furniture);
	group.add(furniture.group);

	// Physical 3D Work Folder container on the Boss's walnut desk
	const folderGroup = new THREE.Group();
	folderGroup.name = "BossDeskFolders";
	group.add(folderGroup);

	const tornFolders = new Set<string>();
	const makeFolderMesh = (f: BossFolderItem, slotPos: { x: number; y: number; z: number }) => {
		const fg = new THREE.Group();
		fg.position.set(slotPos.x, slotPos.y, slotPos.z);
		fg.rotation.y = -Math.PI / 2 + (f.slotIndex % 2 === 0 ? 0.06 : -0.05);
		const tabColor =
			f.category === "perf"
				? 0x2ec492
				: f.category === "gameplay"
					? 0xffbe5c
					: f.category === "assets"
						? 0x74b9ff
						: 0xd9c598;
		const cover = new THREE.Mesh(
			new THREE.BoxGeometry(0.32, 0.022, 0.24),
			new THREE.MeshStandardMaterial({ color: 0xe6d4ab, roughness: 0.72 }),
		);
		cover.castShadow = true;
		cover.receiveShadow = true;
		fg.add(cover);
		const papers = new THREE.Mesh(
			new THREE.BoxGeometry(0.30, 0.016, 0.22),
			new THREE.MeshStandardMaterial({ color: 0xf7f7f2, roughness: 0.85 }),
		);
		papers.position.y = 0.002;
		fg.add(papers);
		const stripe = new THREE.Mesh(
			new THREE.BoxGeometry(0.06, 0.025, 0.245),
			new THREE.MeshStandardMaterial({ color: tabColor, roughness: 0.5 }),
		);
		stripe.position.x = -0.13;
		fg.add(stripe);

		// Crisp 2× HiDPI CanvasTexture dossier label printed directly on folder cover
		const { canvas: fc, ctx: fctx } = createHiDpiCanvas(256, 192);
		fctx.fillStyle = "#efe0bc";
		fctx.fillRect(0, 0, 256, 192);
		fctx.fillStyle = "#0e3b30";
		fctx.fillRect(0, 0, 256, 38);
		fctx.fillStyle = "#d9fff0";
		fctx.font = '700 18px "SF Mono", Menlo, monospace';
		fctx.fillText(`REPORT · ${f.category.toUpperCase()}`, 12, 24);
		fctx.fillStyle = "#182420";
		fctx.font = '700 22px "Helvetica Neue", Arial, sans-serif';
		fctx.fillText(f.agentName.toUpperCase().slice(0, 14), 12, 74);
		fctx.font = '600 14px "SF Mono", Menlo, monospace';
		fctx.fillStyle = "#31544a";
		fctx.fillText(f.project.toUpperCase().slice(0, 22), 12, 102);
		fctx.font = '500 13px "Helvetica Neue", Arial, sans-serif';
		fctx.fillStyle = "#2b3330";
		fctx.fillText(f.summary.slice(0, 30), 12, 140);
		fctx.fillText(f.summary.slice(30, 60), 12, 160);
		const fTex = configureCanvasTex(new THREE.CanvasTexture(fc), maxAniso);
		const label = new THREE.Mesh(
			new THREE.PlaneGeometry(0.28, 0.21),
			new THREE.MeshStandardMaterial({ map: fTex, roughness: 0.78 }),
		);
		label.rotation.x = -Math.PI / 2;
		label.position.set(0.015, 0.014, 0);
		fg.add(label);
		fg.userData = { folderAgentId: f.agentId, fTex, fixture: { kind: "shatter", key: `folder:${f.agentId}:${f.slotIndex}`, material: "paper", colors: [0xe6d4ab, 0xf7f7f2, tabColor], objects: [fg], pages: 5, onBreak: () => { tornFolders.add(`${f.agentId}:${f.slotIndex}`); } } satisfies Fixture };
		return fg;
	};

	const updateBossFolders = (folders: BossFolderItem[]) => {
		clearDisposedChildren(folderGroup);
		folders.forEach((f) => {
			if (f.pickedUp || tornFolders.has(`${f.agentId}:${f.slotIndex}`)) return;
			const slot = boss.folderSlots[f.slotIndex % boss.folderSlots.length]!;
			folderGroup.add(makeFolderMesh(f, slot));
		});
	};

	// --- Open Walk-Through Portals + Backlit Red/Green Overhead Signs + Pooled Alert Beacons ---
	const doors: DoorController[] = [];
	// Two pooled crimson alert PointLights reused for the nearest alerting portals (tight radius so hallway stays crisp)
	const alertLights: THREE.PointLight[] = [
		new THREE.PointLight(0xff1026, 0, 8.8, 2.1),
		new THREE.PointLight(0xff1026, 0, 8.8, 2.1),
	];
	for (const l of alertLights) {
		l.visible = true;
		group.add(l);
	}

	const doorFrames = new Map<number, THREE.BufferGeometry>();
	const allDoors: Array<{ spec: DoorSpec; special?: "boss" | "weapons" | "conference" | "coffee" }> = [
		...layout.rooms.map((r) => ({ spec: r.door })),
		{ spec: boss.door, special: "boss" },
		{ spec: weapons.door, special: "weapons" },
		...layout.conferenceRooms.map((c) => ({ spec: c.door, special: "conference" as const })),
		{ spec: coffee.door, special: "coffee" },
	];

	const darkSigns = new Set<string>();
	const signFixture = (blade: THREE.Mesh, beacon: THREE.Mesh, id: string, across: boolean): Fixture => ({ kind: "fall", onBreak: () => { darkSigns.add(id); }, key: `sign:${id}`, material: "plastic", colors: [0xcbcdcd, 0x0a221d, 0xe8ecea], objects: [blade, beacon], sparks: true, dead: [blade, beacon], flat: true, depth: across ? 0.05 : 0.05 });
	for (const { spec: d, special } of allDoors) {
		const room = special ? undefined : layout.rooms.find((r) => r.id === d.roomId);
		const hasAlert = special ? false : Boolean(room?.hasAlert);
		const agentCount = room?.agentCount ?? 0;
		const busyCount = room?.busyCount ?? 0;
		const alertCount = room?.alertCount ?? 0;
		const initialTone: SignTone =
			special === "boss"
				? "brass"
				: special === "weapons" || special === "coffee"
					? "amber"
					: special === "conference"
						? "active"
						: roomSignTone(agentCount, busyCount, alertCount);
		const doorGroup = new THREE.Group();
		doorGroup.position.set(d.pos.x, 0, d.pos.z);
		doorGroup.rotation.y = d.yaw;

		// Pressed-steel frame; its casing laps the wall and the cove base.
		let frameGeoD = doorFrames.get(d.width);
		if (!frameGeoD) doorFrames.set(d.width, (frameGeoD = doorFrame(d.width, d.height, WALL_THICKNESS, 0.048)));
		const doorFrameMesh = new THREE.Mesh(frameGeoD, alumTrimMat);
		doorFrameMesh.receiveShadow = true;
		doorGroup.add(doorFrameMesh);

		// Protruding double-sided hallway blade sign ONLY (flat wall-mounted lightboxes removed)
		const BLADE_W = 384;
		const BLADE_H = 192;
		const { canvas: bladeCanvas, ctx: bladeCtx } = createHiDpiCanvas(BLADE_W, BLADE_H);
		const signTitle =
			special === "boss"
				? "BOSS'S OFFICE"
				: special === "weapons"
					? "WEAPONS ROOM"
					: special === "conference"
						? d.project
						: special === "coffee"
							? "COFFEE ROOM"
							: room!.displayName;
		const bladeStatus =
			special === "boss"
				? "MANAGER"
				: special === "weapons"
					? "ARMORY"
					: special === "coffee"
						? "LOUNGE"
						: special === "conference"
							? "OPEN"
							: alertCount > 0
								? "! ALERT"
								: busyCount > 0
									? `${busyCount} ACTIVE`
									: agentCount > 0
										? "IDLE"
										: "VACANT";
		const bladeSub =
			special === "boss"
				? "CONSOLE & REPORTS"
				: special === "weapons"
					? "BAT · SAW · SIDEARM"
					: special === "coffee"
						? "BREAK LOUNGE"
						: special === "conference"
							? "BY INVITATION"
							: room
								? `${agentCount}/${room.desks.length} DESKS`
								: undefined;
		drawHallwayBlade(bladeCtx, BLADE_W, BLADE_H, signTitle, initialTone, bladeStatus, bladeSub);
		const bladeTex = configureCanvasTex(new THREE.CanvasTexture(bladeCanvas), maxAniso);
		const bladeMat = new THREE.MeshStandardMaterial({
			map: bladeTex,
			emissiveMap: bladeTex,
			emissive: 0xffffff,
			emissiveIntensity: initialTone === "alert" ? 0.92 : initialTone === "vacant" ? 0.42 : initialTone === "idle" ? 0.58 : 0.72,
			roughness: 0.2,
		});
		disposables.push(bladeMat, bladeTex);

		const isNorthEndDoor = Math.abs(d.normalZ) > 0.5;
		const beaconBulb = new THREE.MeshStandardMaterial({
			color: hasAlert ? 0xff1e32 : busyCount > 0 ? 0x2c9c78 : 0x4b585e,
			emissive: hasAlert ? 0xff1e32 : busyCount > 0 ? 0x166a50 : 0x22292d,
			emissiveIntensity: hasAlert ? 1.4 : busyCount > 0 ? 0.5 : 0.15,
			roughness: 0.12,
		});

		if (isNorthEndDoor) {
			// North-end Boardroom: suspended protruding blade facing South directly down the corridor
			const rodGeo = new THREE.BoxGeometry(0.04, 0.04, 0.34);
			disposables.push(rodGeo);
			const rodL = new THREE.Mesh(rodGeo, alumTrimMat);
			rodL.position.set(-0.34, 2.58, 0.17);
			doorGroup.add(rodL);
			const rodR = new THREE.Mesh(rodGeo, alumTrimMat);
			rodR.position.set(0.34, 2.58, 0.17);
			doorGroup.add(rodR);

			const bladeGeo = new THREE.BoxGeometry(0.96, 0.46, 0.05);
			disposables.push(bladeGeo);
			const blade = new THREE.Mesh(bladeGeo, [
				alumTrimMat,
				alumTrimMat,
				alumTrimMat,
				alumTrimMat,
				bladeMat,
				bladeMat,
			]);
			blade.position.set(0, 2.56, 0.34);
			doorGroup.add(blade);

			const beaconGeo = new THREE.CylinderGeometry(0.042, 0.048, 0.08, 16);
			disposables.push(beaconGeo);
			const beacon = new THREE.Mesh(beaconGeo, beaconBulb);
			beacon.position.set(0, 2.83, 0.34);
			doorGroup.add(beacon);
			fixtures.push(signFixture(blade, beacon, d.roomId, isNorthEndDoor));
		} else {
			// Side corridor/lobby doors: perpendicular blade mounted cleanly below overhead pneumatic tubes (TUBE_Y=2.83)
			const bracketGeo = new THREE.BoxGeometry(0.09, 0.44, 0.06);
			disposables.push(bracketGeo);
			const bracket = new THREE.Mesh(bracketGeo, alumTrimMat);
			bracket.position.set(d.width * 0.5 + 0.14, 2.43, 0.03);
			doorGroup.add(bracket);

			const bladeGeo = new THREE.BoxGeometry(0.05, 0.38, 0.90);
			disposables.push(bladeGeo);
			const blade = new THREE.Mesh(bladeGeo, [
				bladeMat,
				bladeMat,
				alumTrimMat,
				alumTrimMat,
				alumTrimMat,
				alumTrimMat,
			]);
			blade.position.set(d.width * 0.5 + 0.14, 2.43, 0.49);
			doorGroup.add(blade);

			const beaconGeo = new THREE.CylinderGeometry(0.038, 0.044, 0.07, 16);
			disposables.push(beaconGeo);
			const beacon = new THREE.Mesh(beaconGeo, beaconBulb);
			beacon.position.set(d.width * 0.5 + 0.14, 2.66, 0.88);
			doorGroup.add(beacon);
			fixtures.push(signFixture(blade, beacon, d.roomId, isNorthEndDoor));
		}

		group.add(doorGroup);
		doors.push({
			spec: d,
			beaconBulb,
			bladeMat,
			bladeCanvas,
			bladeCtx,
			bladeTex,
			lastAlert: hasAlert,
			lastCount: agentCount,
			lastAlertCount: alertCount,
			lastBusyCount: busyCount,
			isAlert: hasAlert,
		});
	}

	const scanned = assets.models.scanPlant?.scene;
	if (scanned) {
		// The clay pot stands in a walnut ring on four legs.
		const STAND_H = 0.2;
		const standGeo = plantStand(STAND_H, 0.325);
		disposables.push(standGeo);
		const stands = addInstances(standGeo, coffeeWalnutMat, plantMatrices);
		if (stands) stands.castShadow = stands.receiveShadow = true;
		const grown: THREE.InstancedMesh[] = [];
		scanned.updateMatrixWorld(true);
		scanned.traverse((o) => {
			const m = o as THREE.Mesh;
			if (!m.isMesh) return;
			const grow = new THREE.Matrix4().makeScale(1.22, 1.22, 1.22).setPosition(0, STAND_H, 0).multiply(m.matrixWorld);
			const inst = addInstances(m.geometry, m.material as THREE.Material, plantMatrices.map((p) => p.clone().multiply(grow)));
			if (inst) { inst.castShadow = inst.receiveShadow = true; grown.push(inst); }
		});
		// The clay pot breaks; the plant falls out of its stand and lies on the floor.
		plantMatrices.forEach((at, i) => {
			const rest = grown.map((g) => { const m = new THREE.Matrix4(); g.getMatrixAt(i, m); return m; }), base = new THREE.Vector3().setFromMatrixPosition(at);
			fixtures.push({
				kind: "topple", key: `plant:${base.x.toFixed(1)},${base.z.toFixed(1)}`, material: "ceramic", colors: [0x9a5a3c, 0x8a4f35, 0x2c2018, 0x3a2a1f, 0x3f6a3a], on: grown.map((g) => [g, i]), many: true,
				box: grown.reduce((b, g) => { g.geometry.computeBoundingBox(); const m = new THREE.Matrix4(); g.getMatrixAt(i, m); return b.union(g.geometry.boundingBox!.clone().applyMatrix4(m)); }, new THREE.Box3()),
				ground: 0,
				pose(m) { grown.forEach((g, k) => { g.setMatrixAt(i, new THREE.Matrix4().multiplyMatrices(m, rest[k]!)); g.instanceMatrix.needsUpdate = true; }); },
			});
		});
	} else {
		const plant = rubberPlant();
		const leafTex = leafTexture();
		const potMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5 });
		const leafMat = new THREE.MeshStandardMaterial({ color: albedo("foliage").multiplyScalar(1.7), map: leafTex, vertexColors: true, roughness: 0.34, side: THREE.DoubleSide });
		disposables.push(plant.pot, plant.leaves, leafTex, potMat, leafMat);
		for (const inst of [addInstances(plant.pot, potMat, plantMatrices), addInstances(plant.leaves, leafMat, plantMatrices)]) {
			if (!inst) continue;
			inst.castShadow = true;
			inst.receiveShadow = true;
		}
	}

	const fleetBoard: FleetBoardController = {
		canvas: fbCanvas,
		ctx: fbCtx,
		tex: fbTex,
		update(nextLayout, totalAgents, totalMessages) {
			fbCtx.setTransform(SIGN_SCALE, 0, 0, SIGN_SCALE, 0, 0);
			drawFleetBoard(fbCtx, FB_W, FB_H, nextLayout, totalAgents, totalMessages);
			fbTex.needsUpdate = true;
			const drawRec = (group.userData as { drawReceptionCrt?: (r: number, a: number, al: number, m: number) => void }).drawReceptionCrt;
			if (drawRec) {
				const alertsCount = nextLayout.rooms.reduce((acc, r) => acc + r.alertCount, 0);
				drawRec(nextLayout.rooms.length, totalAgents, alertsCount, totalMessages);
			}
		},
	};

	const update = (
		dt: number,
		elapsed: number,
		playerPos: THREE.Vector3,
		rooms: RoomSpec[],
	) => {
		// Animate sliding lobby elevator doors
		if (elevHoldTimer > 0) {
			elevHoldTimer -= dt;
			if (elevHoldTimer <= 0) elevTargetOpen = 0;
		}
		if (Math.abs(elevTargetOpen - elevOpenAmount) > 0.001) {
			elevOpenAmount += (elevTargetOpen - elevOpenAmount) * Math.min(1, dt * 3.8);
			elevDoorL.position.x = -0.505 - elevOpenAmount * 0.92;
			elevDoorR.position.x = 0.505 + elevOpenAmount * 0.92;
		}
		// Tick real-time wall clocks at 1 Hz
		const nowSec = Math.floor(Date.now() / 1000);
		if (nowSec !== lastClockSec) {
			lastClockSec = nowSec;
			updateClockHands();
		}
		// Espresso steam wisps
		steamMat.uniforms.uTime!.value = elapsed;
		const roomMap = new Map(rooms.map((r) => [r.id, r]));
		const pulse = 0.5 + 0.5 * Math.sin(elapsed * 4.8);
		const alerting: Array<{ dc: DoorController; dist: number }> = [];

		for (const dc of doors) {
			const isSpecial =
				dc.spec.roomId === "boss-office" ||
				dc.spec.roomId === "weapons-room" ||
				dc.spec.roomId.startsWith("conference-room") ||
				dc.spec.roomId === "coffee-room";
			const room = isSpecial ? undefined : roomMap.get(dc.spec.roomId);
			const agentCount = room?.agentCount ?? 0;
			const busyCount = room?.busyCount ?? 0;
			const alertCount = room?.alertCount ?? 0;
			const isAlert = isSpecial ? false : alertCount > 0;
			dc.isAlert = isAlert;

			if (
				!isSpecial &&
				(dc.lastAlert !== isAlert ||
					dc.lastCount !== agentCount ||
					dc.lastAlertCount !== alertCount ||
					dc.lastBusyCount !== busyCount)
			) {
				const tone = roomSignTone(agentCount, busyCount, alertCount);
				const statusLabel =
					alertCount > 0 ? "! ALERT" : busyCount > 0 ? `${busyCount} ACTIVE` : agentCount > 0 ? "IDLE" : "VACANT";
				dc.bladeCtx.setTransform(SIGN_SCALE, 0, 0, SIGN_SCALE, 0, 0);
				drawHallwayBlade(
					dc.bladeCtx,
					384,
					192,
					dc.spec.project,
					tone,
					statusLabel,
					room ? `${agentCount}/${room.desks.length} DESKS` : undefined,
				);
				dc.bladeTex.needsUpdate = true;
				dc.lastAlert = isAlert;
				dc.lastCount = agentCount;
				dc.lastAlertCount = alertCount;
				dc.lastBusyCount = busyCount;
			}

			if (isAlert) {
				dc.beaconBulb.color.setHex(0xff1e32);
				dc.beaconBulb.emissive.setHex(0xff1e32);
				glow(dc.beaconBulb, 1.8 + pulse * 3.6);
				glow(dc.bladeMat, 0.92 + pulse * 0.28);
				// A sign that is down lights nothing.
				if (!darkSigns.has(dc.spec.roomId)) alerting.push({
					dc,
					dist: Math.hypot(playerPos.x - dc.spec.pos.x, playerPos.z - dc.spec.pos.z),
				});
			} else if (!isSpecial && busyCount === 0) {
				const vacant = agentCount === 0;
				dc.beaconBulb.color.setHex(vacant ? 0x3a4246 : 0x9aa6ad);
				dc.beaconBulb.emissive.setHex(vacant ? 0x161a1c : 0x5c676e);
				glow(dc.beaconBulb, vacant ? 0.1 : 0.45);
				glow(dc.bladeMat, vacant ? 0.40 : 0.62);
			} else if (!isSpecial) {
				dc.beaconBulb.color.setHex(0x26e88a);
				dc.beaconBulb.emissive.setHex(0x16b868);
				glow(dc.beaconBulb, 1.4);
				glow(dc.bladeMat, 0.85);
			} else {
				dc.beaconBulb.color.setHex(0xc9a65a);
				dc.beaconBulb.emissive.setHex(0x8a6d30);
				glow(dc.beaconBulb, 0.5);
				glow(dc.bladeMat, 0.72);
			}
		}

		alerting.sort((a, b) => a.dist - b.dist);
		for (let i = 0; i < alertLights.length; i++) {
			const light = alertLights[i]!;
			const target = alerting[i];
			if (target && target.dist < 28) {
				const d = target.dc.spec;
				light.position.set(d.pos.x + d.normalX * 0.85, 2.58, d.pos.z + d.normalZ * 0.85);
				light.intensity = 0.5 + pulse * 0.4; // a hint on the door frame, not a red corridor
			} else {
				light.intensity = 0;
			}
		}
	};

	const updateConferenceDoorSign = (
		info: { subtitle: string; badge: string; active: boolean },
		roomIndex = 0,
	) => {
		const h = confHandles[roomIndex];
		if (!h) return;
		const key = `${info.active ? 1 : 0}:${info.badge}:${info.subtitle}`;
		if (key === h.lastDoorKey) return;
		h.lastDoorKey = key;
		const dc = doors.find((d) => d.spec.roomId === h.spec.id);
		if (!dc) return;
		dc.bladeCtx.setTransform(SIGN_SCALE, 0, 0, SIGN_SCALE, 0, 0);
		drawHallwayBlade(
			dc.bladeCtx,
			384,
			192,
			h.spec.label,
			info.active ? "brass" : "active",
			info.badge.slice(0, 12),
			info.subtitle.slice(0, 26),
		);
		dc.bladeTex.needsUpdate = true;
		glow(dc.bladeMat, info.active ? 0.86 : 0.68);
	};

	const dispose = () => {
		for (const h of confHandles) clearDisposedChildren(h.laptopGroup);
		clearDisposedChildren(folderGroup);

		// Dispose every locally-created geometry, InstancedMesh, material & texture inside group (skip shared assets)
		const disposedObjs = new Set<object>();
		const safeDispose = (obj: { dispose?: () => void } | null | undefined) => {
			if (!obj || sharedAssetSet.has(obj) || disposedObjs.has(obj)) return;
			disposedObjs.add(obj);
			obj.dispose?.();
		};
		const texKeys = ["map", "emissiveMap", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "alphaMap"];
		group.traverse((obj) => {
			const mesh = obj as THREE.Mesh & { isInstancedMesh?: boolean; dispose?: () => void };
			if (mesh.geometry) safeDispose(mesh.geometry);
			if (mesh.material) {
				const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
				for (const m of mats) {
					if (sharedAssetSet.has(m)) continue;
					const rec = m as unknown as Record<string, unknown>;
					for (const k of texKeys) {
						const t = rec[k];
						if (t && typeof t === "object") safeDispose(t as { dispose?: () => void });
					}
					safeDispose(m);
				}
			}
			if (mesh.isInstancedMesh) safeDispose(mesh);
		});

		for (const t of loadedArtTextures.values()) safeDispose(t);
		loadedArtTextures.clear();
		for (const l of alertLights) safeDispose(l);
		for (const d of disposables) safeDispose(d);
		for (const dc of doors) {
			safeDispose(dc.bladeTex);
			safeDispose(dc.bladeMat);
			safeDispose(dc.beaconBulb);
		}
		for (const h of confHandles) safeDispose(h.wbTex);
		safeDispose(mgrTex);
		safeDispose(fbTex);
		safeDispose(archTex);
	};

	return {
		group,
		doors,
		fleetBoard,
		alertLights,
		updateBossFolders,
		setWeaponRackVisible,
		setCeilingsVisible: (v: boolean) => {
			ceilingGroup.visible = v;
		},
		updateConferenceBoard: drawConferenceBoard,
		updateConferenceHuddle,
		updateConferenceScreen,
		triggerElevatorCycle,
		updateConferenceDoorSign,
		updateConferenceLaptops,
		setConferenceSpeakerState,
		updateRoomWallArt,
		update,
		dispose,
	};
}
