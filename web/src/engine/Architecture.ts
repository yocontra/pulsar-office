import * as THREE from "three";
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
import { createWeaponMesh } from "./Weapons.ts";

/** Mesh node of each weapon GLB that the rack pegs carry, and the two hold points in that mesh's frame. */
const RACK_PEG_ANCHOR: Record<WeaponKind, string> = {
	bat: "WeaponBat_BatWalnut",
	saw: "WeaponSaw_SawSteel",
	gun: "WeaponGun_GunSlate",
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
		[0, 0.03, -0.19],
		[0, 0.03, 0.004],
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
	alert: { bg0: "#7a0a16", bg1: "#b81224", bg2: "#630812", stroke: "#ff5c6c", dot: "#ff2a3c", text: "#ffffff", sub: "#ffd2d6" },
	active: { bg0: "#0d5936", bg1: "#168550", bg2: "#0a472a", stroke: "#5ef2b0", dot: "#36ff9f", text: "#f2fff8", sub: "#c2fce0" },
	idle: { bg0: "#4c555c", bg1: "#647078", bg2: "#3f474d", stroke: "#b8c4cc", dot: "#d4dde3", text: "#f5f8fa", sub: "#d0dae0" },
	vacant: { bg0: "#1e2326", bg1: "#282f33", bg2: "#171b1e", stroke: "#556066", dot: "#6b7880", text: "#b8c2c7", sub: "#859299" },
	brass: { bg0: "#1d1a10", bg1: "#2d2614", bg2: "#16130b", stroke: "#d4af62", dot: "#e5c372", text: "#fdf4dc", sub: "#d8bf84" },
	amber: { bg0: "#2f1206", bg1: "#4a1b08", bg2: "#210c04", stroke: "#ff9248", dot: "#ff7b3b", text: "#ffece0", sub: "#f5b084" },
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
		? `+${overflowCount} MORE WINGS · [⌘K] / [TAB] TO VIEW ALL`
		: "CMD+K QUICK-JUMP · [G] NEXT BLOCKER · [O] OVERVIEW · [V] VOICE · [F] CRT/PC · [TAB] MAP";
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
	const wallMat = new THREE.MeshStandardMaterial({
		color: 0xe3e7e3,
		roughness: 0.86,
		metalness: 0.02,
		normalMap: cloneTextureRepeat(assets.textures.plaster.normal, 1.5, 1.5),
		normalScale: new THREE.Vector2(0.24, 0.24),
		roughnessMap: cloneTextureRepeat(assets.textures.plaster.roughness, 1.5, 1.5),
	});
	// Clinical sage-white hallway floor carpet
	const corrCarpetMat = new THREE.MeshStandardMaterial({
		color: 0xaab7b0,
		roughness: 0.96,
		metalness: 0.0,
		envMapIntensity: 0.12,
		normalMap: cloneTextureRepeat(assets.textures.fabric.normal, 12, 32),
		normalScale: new THREE.Vector2(0.45, 0.45),
		roughnessMap: cloneTextureRepeat(assets.textures.fabric.roughness, 12, 32),
	});
	// Iconic Severance MDR Kelly-Emerald Turf Carpet!
	const roomCarpetMat = new THREE.MeshStandardMaterial({
		color: 0x114d2f,
		roughness: 0.96,
		metalness: 0.0,
		envMapIntensity: 0.12,
		normalMap: cloneTextureRepeat(assets.textures.fabric.normal, 22, 22),
		normalScale: new THREE.Vector2(0.65, 0.65),
		roughnessMap: cloneTextureRepeat(assets.textures.fabric.roughness, 22, 22),
	});
	// Lobby polished terrazzo / architectural stone floor
	const lobbyFloorMat = new THREE.MeshStandardMaterial({
		color: 0xcbd2ce,
		roughness: 0.20,
		metalness: 0.06,
		normalMap: cloneTextureRepeat(assets.textures.plaster.normal, 6, 6),
		normalScale: new THREE.Vector2(0.08, 0.08),
		envMapIntensity: 1.15,
	});
	const baseboardMat = new THREE.MeshStandardMaterial({
		color: 0x222726,
		roughness: 0.65,
		metalness: 0.12,
	});
	const alumTrimMat = new THREE.MeshStandardMaterial({
		color: 0xbec4c6,
		roughness: 0.26,
		metalness: 0.90,
		envMapIntensity: 1.30,
	});
	const brassFrameMat = new THREE.MeshStandardMaterial({
		color: 0xb89448,
		roughness: 0.22,
		metalness: 0.92,
		envMapIntensity: 1.30,
	});
	const ceilingTileMat = new THREE.MeshStandardMaterial({
		color: 0xe6ebe7,
		roughness: 0.86,
		metalness: 0.0,
	});
	// Emissive fluorescent diffuser panels — gentle luminance just past bloom threshold (no harsh glare)
	const lightPanelMat = new THREE.MeshStandardMaterial({
		color: 0xf4f8f6,
		emissive: 0xe6f3ee,
		emissiveIntensity: 1.18,
		roughness: 0.45,
	});
	const corridorLightMat = new THREE.MeshStandardMaterial({
		color: 0xf4f9fa,
		emissive: 0xe4f1f4,
		emissiveIntensity: 1.24,
		roughness: 0.44,
	});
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
		lobbyFloorMat,
		baseboardMat,
		alumTrimMat,
		brassFrameMat,
		ceilingTileMat,
		lightPanelMat,
		corridorLightMat,
		elevatorSteelMat,
		darkGapMat,
	);

	// --- Floors ---
	const lobbyW = layout.lobby.maxX - layout.lobby.minX;
	const lobbyD = layout.lobby.maxZ - layout.lobby.minZ;
	const lobbyFloor = new THREE.Mesh(new THREE.PlaneGeometry(lobbyW, lobbyD), lobbyFloorMat);
	lobbyFloor.rotation.x = -Math.PI / 2;
	lobbyFloor.position.set(0, 0, (layout.lobby.minZ + layout.lobby.maxZ) * 0.5);
	lobbyFloor.receiveShadow = true;
	group.add(lobbyFloor);

	const corrLen = layout.corridor.maxZ - layout.corridor.minZ;
	const corrFloor = new THREE.Mesh(new THREE.PlaneGeometry(layout.corridor.width, corrLen), corrCarpetMat);
	corrFloor.rotation.x = -Math.PI / 2;
	corrFloor.position.set(0, 0, (layout.corridor.minZ + layout.corridor.maxZ) * 0.5);
	corrFloor.receiveShadow = true;
	group.add(corrFloor);

	// Project room emerald turf carpets (UV-scaled so weave stays uniform from 9.8m to 45m+)
	for (const room of layout.rooms) {
		const rw = room.maxX - room.minX;
		const rd = room.maxZ - room.minZ;
		const floorGeo = new THREE.PlaneGeometry(rw, rd);
		const uv = floorGeo.attributes.uv as THREE.BufferAttribute;
		const su = rw / 11.4;
		const sv = rd / 11.4;
		for (let i = 0; i < uv.count; i++) {
			uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
		}
		uv.needsUpdate = true;
		disposables.push(floorGeo);
		const floor = new THREE.Mesh(floorGeo, roomCarpetMat);
		floor.rotation.x = -Math.PI / 2;
		floor.position.set(room.center.x, 0, room.center.z);
		floor.receiveShadow = true;
		group.add(floor);
	}

	// Boss's Office deep executive slate-emerald carpet
	const boss = layout.bossOffice;
	const bossCarpetMat = new THREE.MeshStandardMaterial({
		color: 0x0f3b2c,
		roughness: 0.94,
		metalness: 0.0,
		normalMap: cloneTextureRepeat(assets.textures.fabric.normal, 14, 16),
		normalScale: new THREE.Vector2(0.55, 0.55),
	});
	disposables.push(bossCarpetMat);
	const bossFloor = new THREE.Mesh(
		new THREE.PlaneGeometry(boss.maxX - boss.minX, boss.maxZ - boss.minZ),
		bossCarpetMat,
	);
	bossFloor.rotation.x = -Math.PI / 2;
	bossFloor.position.set(boss.center.x, 0, boss.center.z);
	bossFloor.receiveShadow = true;
	group.add(bossFloor);

	// Weapons Room dark industrial slate tile floor
	const weapons = layout.weaponsRoom;
	const weaponsFloorMat = new THREE.MeshStandardMaterial({
		color: 0x1b2122,
		roughness: 0.62,
		metalness: 0.15,
		normalMap: cloneTextureRepeat(assets.textures.metal.normal, 8, 10),
		normalScale: new THREE.Vector2(0.18, 0.18),
	});
	disposables.push(weaponsFloorMat);
	const weaponsFloor = new THREE.Mesh(
		new THREE.PlaneGeometry(weapons.maxX - weapons.minX, weapons.maxZ - weapons.minZ),
		weaponsFloorMat,
	);
	weaponsFloor.rotation.x = -Math.PI / 2;
	weaponsFloor.position.set(weapons.center.x, 0, weapons.center.z);
	weaponsFloor.receiveShadow = true;
	group.add(weaponsFloor);

	// --- Walls + Architectural Baseboards + Top Aluminum Shadow Gap (instanced trim) ---
	const boxGeo = new THREE.BoxGeometry(1, 1, 1);
	disposables.push(boxGeo);
	const trimDummy = new THREE.Object3D();
	const baseboardMatrices: THREE.Matrix4[] = [];
	const wallTrimMatrices: THREE.Matrix4[] = [];
	const pushTrimBox = (target: THREE.Matrix4[], x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
		trimDummy.position.set(x, y, z);
		trimDummy.rotation.set(0, 0, 0);
		trimDummy.scale.set(sx, sy, sz);
		trimDummy.updateMatrix();
		target.push(trimDummy.matrix.clone());
	};

	for (const w of layout.walls) {
		const baseY = w.baseY ?? 0;
		const isLintel = baseY > 0;
		const mesh = new THREE.Mesh(boxGeo, wallMat);
		mesh.scale.set(w.width, w.height, w.depth);
		mesh.position.set(w.cx, baseY + w.height * 0.5, w.cz);
		mesh.castShadow = true;
		mesh.receiveShadow = true;
		group.add(mesh);

		if (!isLintel) {
			const horizX = w.width >= w.depth;
			// Charcoal cove baseboard (instanced; inset length & staggered X/Z height so corners never Z-fight)
			if (horizX) {
				pushTrimBox(baseboardMatrices, w.cx, 0.056, w.cz, Math.max(0.05, w.width - 0.004), 0.112, w.depth + 0.026);
				pushTrimBox(wallTrimMatrices, w.cx, 2.38, w.cz, Math.max(0.05, w.width - 0.004), 0.018, w.depth + 0.018);
			} else {
				pushTrimBox(baseboardMatrices, w.cx, 0.054, w.cz, w.width + 0.026, 0.108, Math.max(0.05, w.depth - 0.004));
				pushTrimBox(wallTrimMatrices, w.cx, 2.38, w.cz, w.width + 0.014, 0.016, Math.max(0.05, w.depth - 0.004));
			}

			// Vertical brushed aluminum panel reveals every 1.6m along longer walls (recessed behind baseboard & rail)
			const span = horizX ? w.width : w.depth;
			if (span > 2.2) {
				const count = Math.floor(span / 1.6);
				for (let k = 1; k < count; k++) {
					const offset = -span * 0.5 + (k * span) / count;
					if (horizX) {
						pushTrimBox(wallTrimMatrices, w.cx + offset, w.height * 0.5 + 0.05, w.cz, 0.016, w.height - 0.12, w.depth + 0.008);
					} else {
						pushTrimBox(wallTrimMatrices, w.cx, w.height * 0.5 + 0.05, w.cz + offset, w.width + 0.008, w.height - 0.12, 0.016);
					}
				}
			}
		}
	}

	if (baseboardMatrices.length > 0) {
		const inst = new THREE.InstancedMesh(boxGeo, baseboardMat, baseboardMatrices.length);
		baseboardMatrices.forEach((m, i) => inst.setMatrixAt(i, m));
		inst.instanceMatrix.needsUpdate = true;
		group.add(inst);
	}
	if (wallTrimMatrices.length > 0) {
		const inst = new THREE.InstancedMesh(boxGeo, alumTrimMat, wallTrimMatrices.length);
		wallTrimMatrices.forEach((m, i) => inst.setMatrixAt(i, m));
		inst.instanceMatrix.needsUpdate = true;
		group.add(inst);
	}

	// --- Luminous Grid Ceilings (grouped so Overview Cutaway mode toggles them cleanly) ---
	const ceilingGroup = new THREE.Group();
	ceilingGroup.name = "LumonCeilings";
	group.add(ceilingGroup);
	const ceilingBarMatrices: THREE.Matrix4[] = [];

	const buildCeilingGrid = (
		minX: number,
		maxX: number,
		minZ: number,
		maxZ: number,
		cy: number,
		panelMat: THREE.Material,
		cellX: number,
		cellZ: number,
		lightEveryX: number,
		lightEveryZ: number,
	) => {
		const w = maxX - minX;
		const d = maxZ - minZ;
		const backing = new THREE.Mesh(new THREE.PlaneGeometry(w, d), ceilingTileMat);
		backing.rotation.x = Math.PI / 2;
		backing.position.set((minX + maxX) * 0.5, cy + 0.024, (minZ + maxZ) * 0.5);
		ceilingGroup.add(backing);

		const nx = Math.max(1, Math.round(w / cellX));
		const nz = Math.max(1, Math.round(d / cellZ));
		const sx = w / nx;
		const sz = d / nz;
		const panelGeo = new THREE.PlaneGeometry(sx * 0.86, sz * 0.86);
		disposables.push(panelGeo);

		const lightPositions: Array<[number, number]> = [];
		for (let ix = 0; ix < nx; ix++) {
			for (let iz = 0; iz < nz; iz++) {
				const px = minX + (ix + 0.5) * sx;
				const pz = minZ + (iz + 0.5) * sz;
				if (ix % lightEveryX === 0 && iz % lightEveryZ === 0) {
					lightPositions.push([px, pz]);
				}
			}
		}
		if (lightPositions.length > 0) {
			const inst = new THREE.InstancedMesh(panelGeo, panelMat, lightPositions.length);
			const dummy = new THREE.Object3D();
			lightPositions.forEach(([px, pz], idx) => {
				dummy.position.set(px, cy + 0.006, pz);
				dummy.rotation.set(Math.PI / 2, 0, 0);
				dummy.updateMatrix();
				inst.setMatrixAt(idx, dummy.matrix);
			});
			inst.instanceMatrix.needsUpdate = true;
			ceilingGroup.add(inst);
		}
		// Interior T-bar ribs
		for (let ix = 1; ix < nx; ix++) {
			const x = minX + ix * sx;
			pushTrimBox(ceilingBarMatrices, x, cy - 0.002, (minZ + maxZ) * 0.5, 0.046, 0.036, d - 0.04);
		}
		for (let iz = 1; iz < nz; iz++) {
			const z = minZ + iz * sz;
			pushTrimBox(ceilingBarMatrices, (minX + maxX) * 0.5, cy + 0.002, z, w - 0.04, 0.032, 0.042);
		}
		// Flush perimeter wall-angle molding so ceiling grids never look like floating rafts
		const pW = 0.05;
		const pH = 0.038;
		pushTrimBox(ceilingBarMatrices, minX + pW * 0.5, cy - 0.006, (minZ + maxZ) * 0.5, pW, pH, d - 0.01);
		pushTrimBox(ceilingBarMatrices, maxX - pW * 0.5, cy - 0.006, (minZ + maxZ) * 0.5, pW, pH, d - 0.01);
		pushTrimBox(ceilingBarMatrices, (minX + maxX) * 0.5, cy - 0.006, minZ + pW * 0.5, w - 0.01, pH, pW);
		pushTrimBox(ceilingBarMatrices, (minX + maxX) * 0.5, cy - 0.006, maxZ - pW * 0.5, w - 0.01, pH, pW);
	};

	// Lobby ceiling (grand coffered luminous panels)
	buildCeilingGrid(
		layout.lobby.minX,
		layout.lobby.maxX,
		layout.lobby.minZ,
		layout.lobby.maxZ,
		layout.lobby.ceilingY,
		lightPanelMat,
		1.6,
		1.6,
		2,
		2,
	);
	// Corridor continuous iconic Severance fluorescent light spine
	buildCeilingGrid(
		layout.corridor.minX,
		layout.corridor.maxX,
		layout.corridor.minZ,
		layout.corridor.maxZ,
		CORRIDOR_CEILING_Y,
		corridorLightMat,
		1.5,
		2.2,
		1,
		1,
	);
	// Project rooms MDR ceiling grid
	for (const room of layout.rooms) {
		buildCeilingGrid(
			room.minX,
			room.maxX,
			room.minZ,
			room.maxZ,
			ROOM_CEILING_Y,
			lightPanelMat,
			1.5,
			1.5,
			2,
			2,
		);
	}
	// Boss's Office coffered ceiling
	buildCeilingGrid(
		boss.minX,
		boss.maxX,
		boss.minZ,
		boss.maxZ,
		boss.ceilingY,
		lightPanelMat,
		1.5,
		1.5,
		2,
		2,
	);
	// Weapons Room ceiling grid
	buildCeilingGrid(
		weapons.minX,
		weapons.maxX,
		weapons.minZ,
		weapons.maxZ,
		weapons.ceilingY,
		lightPanelMat,
		1.5,
		1.5,
		2,
		2,
	);
	// Conference Room ceilings (all active conference rooms)
	const conf = layout.conferenceRoom;
	for (const cRoom of layout.conferenceRooms) {
		buildCeilingGrid(
			cRoom.minX,
			cRoom.maxX,
			cRoom.minZ,
			cRoom.maxZ,
			cRoom.ceilingY,
			lightPanelMat,
			1.6,
			1.6,
			2,
			2,
		);
	}
	// Coffee Room / Break Lounge ceiling (included before ceilingBarInst batch!)
	const coffee = layout.coffeeRoom;
	buildCeilingGrid(
		coffee.minX,
		coffee.maxX,
		coffee.minZ,
		coffee.maxZ,
		coffee.ceilingY,
		lightPanelMat,
		1.6,
		1.6,
		2,
		2,
	);
	// Ceiling HVAC return grilles (parented to ceilingGroup so [O] Overview hides them)
	const hvacGeo = new THREE.BoxGeometry(0.56, 0.018, 0.56);
	const hvacMat = new THREE.MeshStandardMaterial({ color: 0x3b4445, roughness: 0.62, metalness: 0.45 });
	disposables.push(hvacGeo, hvacMat);
	const hvacMatrices: THREE.Matrix4[] = [];
	const pushHvacGrid = (minX: number, maxX: number, minZ: number, maxZ: number, cy: number, spacing: number) => {
		for (let x = minX + 1.8; x < maxX - 1.2; x += spacing) {
			for (let z = minZ + 1.8; z < maxZ - 1.2; z += spacing) {
				trimDummy.position.set(x, cy - 0.012, z);
				trimDummy.rotation.set(0, 0, 0);
				trimDummy.scale.setScalar(1);
				trimDummy.updateMatrix();
				hvacMatrices.push(trimDummy.matrix.clone());
			}
		}
	};
	for (const room of layout.rooms) pushHvacGrid(room.minX, room.maxX, room.minZ, room.maxZ, ROOM_CEILING_Y, 4.8);
	pushHvacGrid(boss.minX, boss.maxX, boss.minZ, boss.maxZ, boss.ceilingY, 4.2);
	pushHvacGrid(coffee.minX, coffee.maxX, coffee.minZ, coffee.maxZ, coffee.ceilingY, 4.2);
	for (const cRoom of layout.conferenceRooms) pushHvacGrid(cRoom.minX, cRoom.maxX, cRoom.minZ, cRoom.maxZ, cRoom.ceilingY, 4.4);
	if (hvacMatrices.length > 0) {
		const hvacInst = new THREE.InstancedMesh(hvacGeo, hvacMat, hvacMatrices.length);
		hvacMatrices.forEach((m, i) => hvacInst.setMatrixAt(i, m));
		hvacInst.instanceMatrix.needsUpdate = true;
		ceilingGroup.add(hvacInst);
	}

	if (ceilingBarMatrices.length > 0) {
		const barInst = new THREE.InstancedMesh(boxGeo, alumTrimMat, ceilingBarMatrices.length);
		ceilingBarMatrices.forEach((m, i) => barInst.setMatrixAt(i, m));
		barInst.instanceMatrix.needsUpdate = true;
		ceilingGroup.add(barInst);
	}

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
	for (const cz of [layout.lobby.minZ + 0.03, layout.corridor.minZ + 0.03]) {
		trimDummy.position.set(layout.corridor.maxX - 0.35, 1.24, cz);
		trimDummy.rotation.set(0, 0, 0);
		trimDummy.scale.set(0.11, 0.14, 0.04);
		trimDummy.updateMatrix();
		pullMats.push(trimDummy.matrix.clone());
	}
	if (switchMats.length > 0) {
		const swInst = new THREE.InstancedMesh(boxGeo, switchMat, switchMats.length);
		switchMats.forEach((m, i) => swInst.setMatrixAt(i, m));
		swInst.instanceMatrix.needsUpdate = true;
		group.add(swInst);
	}
	if (intercomMats.length > 0) {
		const icInst = new THREE.InstancedMesh(boxGeo, alumTrimMat, intercomMats.length);
		intercomMats.forEach((m, i) => icInst.setMatrixAt(i, m));
		icInst.instanceMatrix.needsUpdate = true;
		group.add(icInst);
	}
	if (pullMats.length > 0) {
		const plInst = new THREE.InstancedMesh(boxGeo, pullRedMat, pullMats.length);
		pullMats.forEach((m, i) => plInst.setMatrixAt(i, m));
		plInst.instanceMatrix.needsUpdate = true;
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

	// 180 GPU-wrapped floating dust motes (procedural GLSL soft disc, zero texture leaks)
	const moteCount = 180;
	const moteOffsets = new Float32Array(moteCount * 3);
	const moteSeeds = new Float32Array(moteCount);
	for (let i = 0; i < moteCount; i++) {
		moteOffsets[i * 3] = (Math.random() - 0.5) * 18;
		moteOffsets[i * 3 + 1] = 0.5 + Math.random() * 2.4;
		moteOffsets[i * 3 + 2] = (Math.random() - 0.5) * 18;
		moteSeeds[i] = Math.random() * Math.PI * 2;
	}
	const moteGeo = new THREE.BufferGeometry();
	moteGeo.setAttribute("position", new THREE.BufferAttribute(moteOffsets, 3));
	moteGeo.setAttribute("aSeed", new THREE.BufferAttribute(moteSeeds, 1));
	const moteMat = new THREE.ShaderMaterial({
		transparent: true,
		depthWrite: false,
		uniforms: {
			uTime: { value: 0 },
			uPlayerPos: { value: new THREE.Vector3() },
		},
		vertexShader: /* glsl */ `
			attribute float aSeed;
			uniform float uTime;
			uniform vec3 uPlayerPos;
			varying float vAlpha;
			void main() {
				vec3 drift = vec3(
					sin(uTime * 0.22 + aSeed) * 0.45,
					sin(uTime * 0.16 + aSeed * 1.7) * 0.28,
					cos(uTime * 0.19 + aSeed * 1.3) * 0.45
				);
				vec3 local = mod(position + drift - uPlayerPos + vec3(9.0, 0.0, 9.0), vec3(18.0, 2.5, 18.0)) - vec3(9.0, 0.0, 9.0);
				vec3 worldPos = vec3(uPlayerPos.x + local.x, clamp(position.y + drift.y, 0.45, 2.75), uPlayerPos.z + local.z);
				vec4 mv = modelViewMatrix * vec4(worldPos, 1.0);
				float d = max(1.0, -mv.z);
				vAlpha = smoothstep(11.0, 2.5, d) * (0.22 + 0.14 * sin(uTime * 1.1 + aSeed));
				gl_PointSize = clamp(24.0 / d, 1.5, 5.5);
				gl_Position = projectionMatrix * mv;
			}
		`,
		fragmentShader: /* glsl */ `
			varying float vAlpha;
			void main() {
				float dist = length(gl_PointCoord - vec2(0.5));
				if (dist > 0.5) discard;
				float soft = smoothstep(0.5, 0.08, dist);
				gl_FragColor = vec4(0.92, 0.98, 0.95, soft * vAlpha);
			}
		`,
	});
	disposables.push(moteGeo, moteMat);
	const dustMotes = new THREE.Points(moteGeo, moteMat);
	dustMotes.frustumCulled = false;
	dustMotes.name = "AmbientDustMotes";
	group.add(dustMotes);

	// --- Soft Fresnel-attenuated volumetric light shafts (Lobby, Boss lamp, Armory, Conference) ---
	const makeLightShaft = (
		x: number,
		topY: number,
		z: number,
		height: number,
		topR: number,
		botR: number,
		colorHex: number,
		opacity: number,
	) => {
		const geo = new THREE.CylinderGeometry(topR, botR, height, 24, 1, true);
		const mat = new THREE.ShaderMaterial({
			transparent: true,
			depthWrite: false,
			side: THREE.DoubleSide,
			blending: THREE.AdditiveBlending,
			uniforms: {
				uColor: { value: new THREE.Color(colorHex) },
				uOpacity: { value: opacity },
			},
			vertexShader: /* glsl */ `
				varying vec2 vUv;
				varying vec3 vNormalV;
				varying vec3 vViewPos;
				void main() {
					vUv = uv;
					vec4 mv = modelViewMatrix * vec4(position, 1.0);
					vViewPos = -mv.xyz;
					vNormalV = normalize(normalMatrix * normal);
					gl_Position = projectionMatrix * mv;
				}
			`,
			fragmentShader: /* glsl */ `
				uniform vec3 uColor;
				uniform float uOpacity;
				varying vec2 vUv;
				varying vec3 vNormalV;
				varying vec3 vViewPos;
				void main() {
					float ndv = abs(dot(normalize(vNormalV), normalize(vViewPos)));
					float edge = pow(ndv, 1.85);
					float vert = smoothstep(0.0, 0.28, vUv.y) * smoothstep(1.0, 0.72, vUv.y);
					float fade = smoothstep(1.0, 0.12, 1.0 - vUv.y) * 0.65 + 0.35;
					gl_FragColor = vec4(uColor, edge * vert * fade * uOpacity);
				}
			`,
		});
		disposables.push(geo, mat);
		const cone = new THREE.Mesh(geo, mat);
		cone.position.set(x, topY - height * 0.5, z);
		cone.renderOrder = 2;
		cone.raycast = () => {};
		group.add(cone);
	};
	makeLightShaft(0, layout.lobby.ceilingY - 0.06, 0.45, layout.lobby.ceilingY - 0.12, 1.25, 2.75, 0xd8f3ec, 0.065);
	makeLightShaft(layout.bossOffice.deskPos.x + 0.22, 1.12, layout.bossOffice.deskPos.z - 1.0, 0.36, 0.08, 0.42, 0x5ef2b8, 0.10);
	makeLightShaft(layout.weaponsRoom.center.x, layout.weaponsRoom.ceilingY - 0.06, layout.weaponsRoom.center.z, layout.weaponsRoom.ceilingY - 0.15, 0.55, 2.15, 0xffd09c, 0.075);
	makeLightShaft(layout.conferenceRoom.center.x, layout.conferenceRoom.ceilingY - 0.06, layout.conferenceRoom.center.z, layout.conferenceRoom.ceilingY - 0.18, 0.85, 2.65, 0xdaf4ee, 0.06);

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
	pushContactShadow(layout.bossOffice.chairPos.x, layout.bossOffice.chairPos.z, 0.92, 0.92);
	pushContactShadow(layout.lobby.receptionDeskPos.x, layout.lobby.receptionDeskPos.z, 3.45, 1.25);
	for (const cr of layout.conferenceRooms) pushContactShadow(cr.center.x, cr.center.z, 2.85, 5.2);
	for (const t of layout.coffeeRoom.tables) pushContactShadow(t.x, t.z, 1.25, 1.25);
	pushContactShadow(layout.coffeeRoom.coolerPos.x, layout.coffeeRoom.coolerPos.z, 0.72, 0.72);
	pushContactShadow(layout.coffeeRoom.maxX - 0.55, layout.coffeeRoom.minZ + 0.65, 0.85, 0.85);
	pushContactShadow(layout.coffeeRoom.maxX - 0.55, layout.coffeeRoom.maxZ - 0.65, 0.85, 0.85);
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
	const coffeeFloorMat = new THREE.MeshStandardMaterial({
		color: 0xd8e2dc,
		roughness: 0.48,
		metalness: 0.04,
	});
	const coffeeCreamMat = new THREE.MeshStandardMaterial({
		color: 0xf1eee6,
		roughness: 0.28,
		metalness: 0.04,
	});
	const coffeeWalnutMat = new THREE.MeshStandardMaterial({
		map: cloneTextureRepeat(assets.textures.walnut.albedo, 2, 1),
		normalMap: cloneTextureRepeat(assets.textures.walnut.normal, 2, 1),
		roughnessMap: cloneTextureRepeat(assets.textures.walnut.roughness, 2, 1),
		roughness: 0.44,
		metalness: 0.04,
	});
	const coffeeChromeMat = new THREE.MeshStandardMaterial({
		color: 0xd8dde0,
		roughness: 0.14,
		metalness: 0.92,
	});
	const coffeeMugMat = new THREE.MeshStandardMaterial({
		color: 0x264c42,
		roughness: 0.34,
		metalness: 0.06,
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
		side: THREE.FrontSide,
		envMapIntensity: 2.2,
	});
	disposables.push(coffeeFloorMat, coffeeCreamMat, coffeeWalnutMat, coffeeChromeMat, coffeeMugMat, melonMat, coffeeLedMat, jugMat);

	const coffeeFloor = new THREE.Mesh(
		new THREE.PlaneGeometry(coffee.maxX - coffee.minX, coffee.maxZ - coffee.minZ),
		coffeeFloorMat,
	);
	coffeeFloor.rotation.x = -Math.PI / 2;
	coffeeFloor.position.set(coffee.center.x, 0, coffee.center.z);
	coffeeFloor.receiveShadow = true;
	group.add(coffeeFloor);

	// Espresso & Melon Bar counter along east wall
	const counterBase = new THREE.Mesh(boxGeo, coffeeWalnutMat);
	counterBase.scale.set(0.76, 0.9, 5.0);
	counterBase.position.set(coffee.counterPos.x, 0.45, coffee.counterPos.z);
	counterBase.castShadow = true;
	counterBase.receiveShadow = true;
	group.add(counterBase);
	const counterTop = new THREE.Mesh(boxGeo, coffeeCreamMat);
	counterTop.scale.set(0.86, 0.055, 5.14);
	counterTop.position.set(coffee.counterPos.x - 0.02, 0.927, coffee.counterPos.z);
	counterTop.castShadow = true;
	counterTop.receiveShadow = true;
	group.add(counterTop);

	// Vintage brushed-chrome espresso machine on counter (multi-part hero silhouette)
	const espZ = coffee.counterPos.z - 0.85;
	const espX = coffee.counterPos.x;
	const espTopMat = new THREE.MeshStandardMaterial({ color: 0x1c2221, roughness: 0.65, metalness: 0.35 });
	const tapRedMat = new THREE.MeshStandardMaterial({ color: 0xc92c38, roughness: 0.35 });
	const tapBlueMat = new THREE.MeshStandardMaterial({ color: 0x2674c4, roughness: 0.35 });
	const planterMat = new THREE.MeshStandardMaterial({ color: 0xe6e4dc, roughness: 0.72 });
	const foliageMat = new THREE.MeshStandardMaterial({ color: 0x215437, roughness: 0.62 });
	const soilMat = new THREE.MeshStandardMaterial({ color: 0x2c221b, roughness: 0.95 });
	disposables.push(espTopMat, tapRedMat, tapBlueMat, planterMat, foliageMat, soilMat);

	const espBody = new THREE.Mesh(boxGeo, coffeeChromeMat);
	espBody.scale.set(0.38, 0.38, 0.58);
	espBody.position.set(espX + 0.06, 1.155, espZ);
	espBody.castShadow = true;
	group.add(espBody);
	// Matte dark cup-warmer top tray + chrome rail
	const espCap = new THREE.Mesh(boxGeo, espTopMat);
	espCap.scale.set(0.40, 0.04, 0.60);
	espCap.position.set(espX + 0.06, 1.365, espZ);
	group.add(espCap);
	const espRail = new THREE.Mesh(boxGeo, coffeeChromeMat);
	espRail.scale.set(0.014, 0.04, 0.56);
	espRail.position.set(espX - 0.12, 1.40, espZ);
	group.add(espRail);
	// Front drip grate + twin group heads + angled portafilter handles + steam wand
	const espDrip = new THREE.Mesh(boxGeo, espTopMat);
	espDrip.scale.set(0.20, 0.045, 0.54);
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
	const shelf = new THREE.Mesh(boxGeo, coffeeWalnutMat);
	shelf.scale.set(0.24, 0.036, 3.6);
	shelf.position.set(coffee.maxX - 0.13, 1.72, coffee.counterPos.z);
	group.add(shelf);

	const mugGeo = new THREE.CylinderGeometry(0.042, 0.037, 0.095, 16);
	const mugHandleGeo = new THREE.TorusGeometry(0.025, 0.007, 8, 12, Math.PI * 1.15);
	disposables.push(mugGeo, mugHandleGeo);
	const mugMatrices: THREE.Matrix4[] = [];
	const mugHandleMatrices: THREE.Matrix4[] = [];
	const pushMug = (mx: number, my: number, mz: number, yaw = 0) => {
		mDummy.position.set(mx, my, mz);
		mDummy.rotation.set(0, yaw, 0);
		mDummy.scale.setScalar(1);
		mDummy.updateMatrix();
		mugMatrices.push(mDummy.matrix.clone());
		mDummy.position.set(mx + Math.cos(yaw) * 0.042, my + 0.002, mz - Math.sin(yaw) * 0.042);
		mDummy.rotation.set(0, yaw, -Math.PI * 0.5);
		mDummy.updateMatrix();
		mugHandleMatrices.push(mDummy.matrix.clone());
	};
	for (let i = 0; i < 6; i++) {
		pushMug(coffee.maxX - 0.15, 1.786, coffee.counterPos.z - 1.3 + i * 0.52, -Math.PI * 0.35 + i * 0.25);
	}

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
	crCtx.fillText("ESPRESSO · BREAK LOUNGE", 384, 134);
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

	// Two mid-century round walnut bistro tables with chrome pedestals, handled mugs, and 4 stools
	const bTopGeo = new THREE.CylinderGeometry(0.52, 0.50, 0.042, 28);
	const bPoleGeo = new THREE.CylinderGeometry(0.036, 0.042, 0.72, 16);
	const bBaseGeo = new THREE.CylinderGeometry(0.28, 0.31, 0.028, 22);
	const sSeatGeo = new THREE.CylinderGeometry(0.20, 0.19, 0.045, 20);
	const sLegGeo = new THREE.CylinderGeometry(0.015, 0.018, 0.45, 10);
	const sBaseGeo = new THREE.CylinderGeometry(0.17, 0.18, 0.018, 16);
	disposables.push(bTopGeo, bPoleGeo, bBaseGeo, sSeatGeo, sLegGeo, sBaseGeo);
	for (const tbl of coffee.tables) {
		const top = new THREE.Mesh(bTopGeo, coffeeWalnutMat);
		top.position.set(tbl.x, 0.76, tbl.z);
		top.castShadow = true;
		top.receiveShadow = true;
		group.add(top);
		const pole = new THREE.Mesh(bPoleGeo, coffeeChromeMat);
		pole.position.set(tbl.x, 0.38, tbl.z);
		group.add(pole);
		const base = new THREE.Mesh(bBaseGeo, coffeeChromeMat);
		base.position.set(tbl.x, 0.014, tbl.z);
		group.add(base);
		// Two sleek cafe stools per table
		for (const sideSign of [-1, 1]) {
			const sx = tbl.x + sideSign * 0.74;
			const seat = new THREE.Mesh(sSeatGeo, coffeeWalnutMat);
			seat.position.set(sx, 0.46, tbl.z);
			seat.castShadow = true;
			group.add(seat);
			const leg = new THREE.Mesh(sLegGeo, coffeeChromeMat);
			leg.position.set(sx, 0.23, tbl.z);
			group.add(leg);
			const sbase = new THREE.Mesh(sBaseGeo, coffeeChromeMat);
			sbase.position.set(sx, 0.009, tbl.z);
			group.add(sbase);
		}
		pushMug(tbl.x + 0.16, 0.828, tbl.z - 0.12, 0.4);
		pushMug(tbl.x - 0.18, 0.828, tbl.z + 0.14, 2.2);
	}
	if (mugMatrices.length > 0) {
		const mugInst = new THREE.InstancedMesh(mugGeo, coffeeMugMat, mugMatrices.length);
		const handleInst = new THREE.InstancedMesh(mugHandleGeo, coffeeMugMat, mugHandleMatrices.length);
		mugMatrices.forEach((m, i) => mugInst.setMatrixAt(i, m));
		mugHandleMatrices.forEach((m, i) => handleInst.setMatrixAt(i, m));
		mugInst.instanceMatrix.needsUpdate = true;
		handleInst.instanceMatrix.needsUpdate = true;
		group.add(mugInst, handleInst);
	}

	// Corner water cooler (sculpted cabinet + recess + twin spigots + drip tray + domed azure jug)
	const coolerBody = new THREE.Mesh(boxGeo, coffeeCreamMat);
	coolerBody.scale.set(0.38, 0.96, 0.38);
	coolerBody.position.set(coffee.coolerPos.x, 0.48, coffee.coolerPos.z);
	coolerBody.castShadow = true;
	group.add(coolerBody);
	const coolerRecess = new THREE.Mesh(boxGeo, espTopMat);
	coolerRecess.scale.set(0.28, 0.24, 0.06);
	coolerRecess.position.set(coffee.coolerPos.x, 0.72, coffee.coolerPos.z + 0.17);
	group.add(coolerRecess);
	const coolerTray = new THREE.Mesh(boxGeo, coffeeChromeMat);
	coolerTray.scale.set(0.30, 0.028, 0.14);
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

	// Shared architectural potted plant builder (fanned sculptural leaves instead of spheres)
	const potGeo = new THREE.CylinderGeometry(0.24, 0.18, 0.42, 18);
	const dirtGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.02, 16);
	const stemGeo = new THREE.CylinderGeometry(0.018, 0.028, 0.56, 8);
	const leafGeo = new THREE.SphereGeometry(0.14, 10, 8);
	const foliageMatLight = new THREE.MeshStandardMaterial({ color: 0x2e6b46, roughness: 0.56 });
	disposables.push(potGeo, dirtGeo, stemGeo, leafGeo, foliageMatLight);
	const addPottedPlant = (px: number, pz: number, scale = 1.0) => {
		const pg = new THREE.Group();
		pg.position.set(px, 0, pz);
		pg.scale.setScalar(scale);
		const pot = new THREE.Mesh(potGeo, planterMat);
		pot.position.y = 0.21;
		pot.castShadow = true;
		pot.receiveShadow = true;
		const dirt = new THREE.Mesh(dirtGeo, soilMat);
		dirt.position.y = 0.415;
		const stem = new THREE.Mesh(stemGeo, soilMat);
		stem.position.y = 0.68;
		pg.add(pot, dirt, stem);
		for (let i = 0; i < 11; i++) {
			const ang = i * 2.39996; // golden angle phyllotaxis
			const tier = i / 10;
			const leaf = new THREE.Mesh(leafGeo, i % 3 === 0 ? foliageMatLight : foliageMat);
			const r = 0.06 + (1 - tier) * 0.14;
			const y = 0.86 + tier * 0.48;
			leaf.position.set(Math.cos(ang) * r, y, Math.sin(ang) * r);
			leaf.rotation.set(0.55 - tier * 0.45, -ang + Math.PI * 0.5, 0);
			leaf.scale.set(0.68, 0.12, 1.85 - tier * 0.55);
			leaf.castShadow = true;
			pg.add(leaf);
		}
		group.add(pg);
	};
	addPottedPlant(coffee.maxX - 0.55, coffee.minZ + 0.65, 1.04);
	addPottedPlant(coffee.maxX - 0.55, coffee.maxZ - 0.65, 0.96);
	const confWalnutMat = new THREE.MeshStandardMaterial({
		map: cloneTextureRepeat(assets.textures.walnut.albedo, 3, 2),
		normalMap: cloneTextureRepeat(assets.textures.walnut.normal, 3, 2),
		roughnessMap: cloneTextureRepeat(assets.textures.walnut.roughness, 3, 2),
		roughness: 0.38,
		metalness: 0.04,
	});
	const laptopAlumMat = new THREE.MeshStandardMaterial({ color: 0xbac2c4, roughness: 0.28, metalness: 0.88 });
	const laptopKeyMat = new THREE.MeshStandardMaterial({ color: 0x1e2426, roughness: 0.72 });
	disposables.push(confWalnutMat, laptopAlumMat, laptopKeyMat);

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
				if (m.geometry && !seen.has(m.geometry)) {
					seen.add(m.geometry);
					m.geometry.dispose();
				}
				const mats = Array.isArray(m.material) ? m.material : [m.material];
				for (const mat of mats) {
					if (!mat || mat === laptopAlumMat || mat === laptopKeyMat || seen.has(mat)) continue;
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
					: "PRESS [M] OR [L] TO MEET",
			rightColor: accent ?? "#7cb8a6",
		});
		if (!meeting?.active) {
			h.wbCtx.fillStyle = "#8bc8b6";
			h.wbCtx.font = '500 28px "SF Mono", Menlo, monospace';
			h.wbCtx.fillText("Call any project wing [M] or all project leads [L].", 44, 190);
			h.wbCtx.fillText("Agents discuss back and forth in spatial audio.", 44, 240);
			h.wbCtx.fillText("Start speaking anytime to interrupt the room.", 44, 290);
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
		const confFloor = new THREE.Mesh(
			new THREE.PlaneGeometry(cRoom.maxX - cRoom.minX, cRoom.maxZ - cRoom.minZ),
			bossCarpetMat,
		);
		confFloor.rotation.x = -Math.PI / 2;
		confFloor.position.set(cRoom.center.x, 0, cRoom.center.z);
		confFloor.receiveShadow = true;
		group.add(confFloor);

		const confTableGroup = new THREE.Group();
		confTableGroup.position.set(cRoom.tablePos.x, 0, cRoom.tablePos.z);
		if (cRoom.side === "west" || cRoom.side === "east") {
			confTableGroup.rotation.y = Math.PI / 2;
		}
		const tTop = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.07, 4.5), confWalnutMat);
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
		// Executive carafe, tumblers & brass coasters along Conference table centerline (zero transmission)
		const carafeGeo = new THREE.CylinderGeometry(0.036, 0.068, 0.24, 16);
		const tumblerGeo = new THREE.CylinderGeometry(0.031, 0.026, 0.086, 12);
		const coasterGeo = new THREE.CylinderGeometry(0.048, 0.048, 0.008, 16);
		const glassLookMat = new THREE.MeshPhysicalMaterial({
			color: 0xdff2f0,
			transparent: true,
			opacity: 0.42,
			roughness: 0.08,
			metalness: 0.05,
			clearcoat: 1.0,
			clearcoatRoughness: 0.06,
			depthWrite: false,
		});
		const coasterMat = new THREE.MeshStandardMaterial({ color: 0x223630, roughness: 0.58, metalness: 0.12 });
		disposables.push(carafeGeo, tumblerGeo, coasterGeo, glassLookMat, coasterMat);
		for (const cz of [-0.95, 0.95]) {
			const carafe = new THREE.Mesh(carafeGeo, glassLookMat);
			carafe.position.set(0, 0.895, cz);
			confTableGroup.add(carafe);
			const carafeCoaster = new THREE.Mesh(coasterGeo, brassFrameMat);
			carafeCoaster.scale.set(1.5, 1, 1.5);
			carafeCoaster.position.set(0, 0.78, cz);
			confTableGroup.add(carafeCoaster);
		}
		for (const [tx, tz] of [[-0.58, -1.2], [0.58, -1.2], [-0.58, 0.0], [0.58, 0.0], [-0.58, 1.2], [0.58, 1.2]] as const) {
			const co = new THREE.Mesh(coasterGeo, coasterMat);
			co.position.set(tx, 0.779, tz);
			confTableGroup.add(co);
			const tu = new THREE.Mesh(tumblerGeo, glassLookMat);
			tu.position.set(tx, 0.826, tz);
			confTableGroup.add(tu);
		}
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
		const wbFrame = new THREE.Mesh(new THREE.BoxGeometry(5.2, 2.6, 0.08), brassFrameMat);
		wbFrame.position.set(cRoom.whiteboardPos.x, cRoom.whiteboardPos.y, cRoom.whiteboardPos.z);
		wbFrame.rotation.y = cRoom.side === "west" ? Math.PI / 2 : cRoom.side === "east" ? -Math.PI / 2 : 0;
		group.add(wbFrame);
		const wbScreen = new THREE.Mesh(
			new THREE.PlaneGeometry(5.0, 2.42),
			createEmissiveCanvasMat(wbTex, 0.9, 0.88),
		);
		wbScreen.position.z = 0.046;
		wbFrame.add(wbScreen);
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
		h.speakerRingMat.emissiveIntensity = mode === "idle" ? 0.6 : 2.8;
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

			const base = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.024, 0.25), laptopAlumMat);
			base.castShadow = true;
			lg.add(base);
			const kb = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.004, 0.12), laptopKeyMat);
			kb.position.set(0, 0.014, 0.03);
			lg.add(kb);
			const lidPivot = new THREE.Group();
			lidPivot.position.set(0, 0.012, -0.115);
			lidPivot.rotation.x = -0.34;
			const lid = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.23, 0.012), laptopAlumMat);
			lid.position.set(0, 0.115, 0);
			lid.castShadow = true;
			lidPivot.add(lid);

			const { canvas: lc, ctx: lctx } = createHiDpiCanvas(256, 160);
			lctx.fillStyle = "#04161a";
			lctx.fillRect(0, 0, 256, 160);
			const accent = `#${(item.colorHex ?? 0x5ce1e6).toString(16).padStart(6, "0")}`;
			lctx.fillStyle = accent;
			lctx.fillRect(0, 0, 256, 26);
			lctx.fillStyle = "#04161a";
			lctx.font = '700 13px "SF Mono", Menlo, monospace';
			lctx.fillText(item.label.toUpperCase().slice(0, 24), 8, 17);
			lctx.fillStyle = accent;
			lctx.font = '500 12px "SF Mono", Menlo, monospace';
			lctx.fillText("> running subtask...", 10, 52);
			lctx.fillText("+ analyzing module", 10, 76);
			lctx.fillText("✓ assertions green", 10, 100);
			lctx.fillText("▮ syncing to lead", 10, 128);
			const scrTex = configureCanvasTex(new THREE.CanvasTexture(lc), maxAniso);
			const scr = new THREE.Mesh(
				new THREE.PlaneGeometry(0.33, 0.20),
				new THREE.MeshStandardMaterial({
					map: scrTex,
					emissiveMap: scrTex,
					emissive: 0xffffff,
					emissiveIntensity: 1.1,
				}),
			);
			scr.position.set(0, 0.115, 0.008);
			lidPivot.add(scr);
			lg.add(lidPivot);
			lg.userData = { scrTex };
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
			map: cloneTextureRepeat(assets.textures.walnut.albedo, 2, 1),
			normalMap: cloneTextureRepeat(assets.textures.walnut.normal, 2, 1),
			roughnessMap: cloneTextureRepeat(assets.textures.walnut.roughness, 2, 1),
			roughness: 0.48,
			metalness: 0.02,
		});
		disposables.push(walnutMat);
		rd.traverse((obj) => {
			if ((obj as THREE.Mesh).isMesh) {
				const m = obj as THREE.Mesh;
				// The dark-brass ToeKick keeps its Blender material.
				if (m.name.includes("CounterTop")) {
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
			recCtx.fillText("[TAB] MAP · [⌘K] JUMP · [V] MIC", 32, 336);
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
		}
		const lampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.03, 24), brassFrameMat);
		lampBase.position.set(layout.lobby.receptionDeskPos.x + 1.05, 1.10, layout.lobby.receptionDeskPos.z);
		group.add(lampBase);
		const lampStem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.34, 12), brassFrameMat);
		lampStem.position.set(layout.lobby.receptionDeskPos.x + 1.05, 1.27, layout.lobby.receptionDeskPos.z);
		group.add(lampStem);
		const lampShade = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.11, 24, 1, false), brassFrameMat);
		lampShade.position.set(layout.lobby.receptionDeskPos.x + 1.05, 1.44, layout.lobby.receptionDeskPos.z);
		group.add(lampShade);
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

	// Reception Live Fleet Board (mounted on west lobby wall, 2× HiDPI supersampled)
	const FB_W = 1280;
	const FB_H = 720;
	const { canvas: fbCanvas, ctx: fbCtx } = createHiDpiCanvas(FB_W, FB_H);
	const fbTex = configureCanvasTex(new THREE.CanvasTexture(fbCanvas), maxAniso);
	drawFleetBoard(fbCtx, FB_W, FB_H, layout, 0, 0);
	const fbFrame = new THREE.Mesh(new THREE.BoxGeometry(3.05, 1.72, 0.09), brassFrameMat);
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
	fbScreen.position.set(0, 0, 0.052);
	fbFrame.add(fbScreen);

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
		const frame = new THREE.Mesh(new THREE.BoxGeometry(w + 0.14, h + 0.14, 0.07), brassFrameMat);
		frame.castShadow = true;
		pGroup.add(frame);
		const artMat = tex
			? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.58, metalness: 0.02 })
			: new THREE.MeshStandardMaterial({ color: 0x24423b, roughness: 0.65 });
		disposables.push(artMat);
		const art = new THREE.Mesh(new THREE.PlaneGeometry(w, h), artMat);
		art.position.z = 0.038;
		pGroup.add(art);
		// Classic brass gallery picture lamp bar above painting
		const lamp = new THREE.Mesh(new THREE.BoxGeometry(w * 0.45, 0.035, 0.16), brassFrameMat);
		lamp.position.set(0, h * 0.5 + 0.12, 0.10);
		pGroup.add(lamp);
		group.add(pGroup);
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

	// Room paintings + architectural dressing (potted plants + walnut credenza)
	for (const room of layout.rooms) {
		for (const p of room.paintings) {
			mountPainting(p.pos, p.yaw, p.textureIndex, p.width, p.height, room.id);
		}
		const farX = room.side === "west" ? room.minX + 0.65 : room.maxX - 0.65;
		addPottedPlant(farX, room.minZ + 0.65, 1.12);
		addPottedPlant(farX, room.maxZ - 0.65, 0.96);
		const cred = new THREE.Mesh(boxGeo, coffeeWalnutMat);
		cred.scale.set(0.46, 0.72, 2.2);
		cred.position.set(room.side === "west" ? room.minX + 0.25 : room.maxX - 0.25, 0.36, room.center.z);
		cred.castShadow = true;
		cred.receiveShadow = true;
		group.add(cred);
	}

	// --- Executive Boss's Office furnishings (Walnut Desk, Chair, Brass Lamp, Painting, Work Folders) ---
	const bossWalnutMat = new THREE.MeshStandardMaterial({
		map: cloneTextureRepeat(assets.textures.walnut.albedo, 2, 1),
		normalMap: cloneTextureRepeat(assets.textures.walnut.normal, 2, 1),
		roughnessMap: cloneTextureRepeat(assets.textures.walnut.roughness, 2, 1),
		color: 0xb08f78, // oiled executive walnut, a step darker than the reception counter
		roughness: 0.34,
		metalness: 0.04,
		envMapIntensity: 0.85,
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
	if (assets.models.officeChair) {
		const bChair = assets.models.officeChair.scene.clone(true);
		bChair.position.set(0.95, 0, 0);
		bChair.rotation.y = -Math.PI / 2;
		bChair.scale.setScalar(1.06);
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

	group.add(bossDeskGroup);

	// Hero painting behind Boss's desk + corner plants & walnut credenza
	mountPainting({ x: boss.maxX - 0.06, y: 1.85, z: 0 }, -Math.PI / 2, 1, 2.7, 1.52);
	addPottedPlant(boss.maxX - 0.65, boss.minZ + 0.68, 1.18);
	addPottedPlant(boss.maxX - 0.65, boss.maxZ - 0.68, 1.05);
	const bossCredenza = new THREE.Mesh(boxGeo, bossWalnutMat);
	bossCredenza.scale.set(0.48, 0.74, 2.4);
	bossCredenza.position.set(boss.maxX - 0.26, 0.37, 0);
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
	mctx.fillText("[F] SIT IN CHAIR · OPEN CONSOLE", 256, 335);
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
	}

	// --- Severance Armory / Weapons Room (Steel pegboard, workbench, gallery track light & 3 pickable weapons) ---
	const benchMat = new THREE.MeshStandardMaterial({
		color: 0x3a4245,
		roughness: 0.34,
		metalness: 0.86,
		normalMap: cloneTextureRepeat(assets.textures.metal.normal, 2, 1),
		normalScale: new THREE.Vector2(0.22, 0.22),
	});
	const pegMat = new THREE.MeshStandardMaterial({
		color: 0x202728,
		roughness: 0.68,
		metalness: 0.45,
	});
	const redAccentMat = new THREE.MeshStandardMaterial({
		color: 0xd93a49,
		emissive: 0xff2a3c,
		emissiveIntensity: 0.9,
		roughness: 0.25,
	});
	disposables.push(benchMat, pegMat, redAccentMat);

	const weaponsGroup = new THREE.Group();
	weaponsGroup.name = "WeaponsRoomRack";
	// Workbench along west wall (clear of steel pegboard at minX + 0.14)
	const wBenchTop = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.07, 4.8), benchMat);
	wBenchTop.position.set(weapons.minX + 0.64, 0.82, 0);
	wBenchTop.castShadow = true;
	wBenchTop.receiveShadow = true;
	weaponsGroup.add(wBenchTop);
	for (const lz of [-2.15, 0, 2.15]) {
		const leg = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.79, 0.10), pegMat);
		leg.position.set(weapons.minX + 0.64, 0.395, lz);
		leg.castShadow = true;
		weaponsGroup.add(leg);
	}
	// Vertical steel pegboard rack behind workbench
	const pegboard = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.58, 4.76), pegMat);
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
	armCtx.fillText("[E] EQUIP WEAPON  ·  [1/2/3] SWITCH  ·  [CLICK / X] TERMINATE AGENT", 384, 96);
	const armTex = configureCanvasTex(new THREE.CanvasTexture(armCanvas), maxAniso);
	disposables.push(armTex);
	const armSign = new THREE.Mesh(
		new THREE.PlaneGeometry(3.2, 0.54),
		createEmissiveCanvasMat(armTex, 0.68, 0.25),
	);
	armSign.position.set(weapons.minX + 0.19, 2.82, 0);
	armSign.rotation.y = Math.PI / 2;
	weaponsGroup.add(armSign);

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
		pctx.fillText(`[E] ${p.kind.toUpperCase()}`, 128, 34);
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
			wMesh.scale.setScalar(1.38);
		} else if (p.kind === "saw") {
			wMesh.position.set(-0.28, 0.36, 0);
			wMesh.rotation.set(0, Math.PI / 2, 0.06);
			wMesh.scale.setScalar(1.42);
		} else {
			// The Blender sidearm lies in profile along the board (its barrel is local -Z); the
			// procedural fallback keeps its authored quarter turn.
			wMesh.position.set(-0.26, 0.36, 0);
			wMesh.rotation.set(assets.models.weaponGun ? 0.1 : 0, assets.models.weaponGun ? 0 : Math.PI / 2, 0);
			wMesh.scale.setScalar(1.95);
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
		if (pm) pm.emissiveIntensity = visible ? 0.72 : 0.18;
	};

	// Physical 3D Work Folder container on the Boss's walnut desk
	const folderGroup = new THREE.Group();
	folderGroup.name = "BossDeskFolders";
	group.add(folderGroup);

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
		fg.userData = { folderAgentId: f.agentId, fTex };
		return fg;
	};

	const updateBossFolders = (folders: BossFolderItem[]) => {
		clearDisposedChildren(folderGroup);
		folders.forEach((f) => {
			if (f.pickedUp) return;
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

	const jambW = 0.048;
	const portalDepth = WALL_THICKNESS + 0.036;
	const portalJambGeo = new THREE.BoxGeometry(jambW, 2.36 - jambW - 0.006, portalDepth);
	disposables.push(portalJambGeo);

	const allDoors: Array<{ spec: DoorSpec; special?: "boss" | "weapons" | "conference" | "coffee" }> = [
		...layout.rooms.map((r) => ({ spec: r.door })),
		{ spec: boss.door, special: "boss" },
		{ spec: weapons.door, special: "weapons" },
		...layout.conferenceRooms.map((c) => ({ spec: c.door, special: "conference" as const })),
		{ spec: coffee.door, special: "coffee" },
	];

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

		// Minimal open brushed-aluminum portal frame strictly INSIDE doorway opening (zero wall/baseboard Z-fighting!)
		const halfW = d.width * 0.5;
		const frameZ = -WALL_THICKNESS * 0.5;
		const jambH = d.height - jambW - 0.006;
		const leftJamb = new THREE.Mesh(portalJambGeo, alumTrimMat);
		leftJamb.position.set(-(halfW - jambW * 0.5), 0.006 + jambH * 0.5, frameZ);
		doorGroup.add(leftJamb);
		const rightJamb = new THREE.Mesh(portalJambGeo, alumTrimMat);
		rightJamb.position.set(halfW - jambW * 0.5, 0.006 + jambH * 0.5, frameZ);
		doorGroup.add(rightJamb);
		const lintelGeo = new THREE.BoxGeometry(d.width - 0.004, jambW, portalDepth + 0.004);
		disposables.push(lintelGeo);
		const lintel = new THREE.Mesh(lintelGeo, alumTrimMat);
		lintel.position.set(0, d.height - jambW * 0.5, frameZ);
		doorGroup.add(lintel);

		// Flush brushed-aluminum threshold sill cleanly between left & right jambs
		const thresholdGeo = new THREE.BoxGeometry(d.width - jambW * 2 - 0.004, 0.004, WALL_THICKNESS);
		disposables.push(thresholdGeo);
		const threshold = new THREE.Mesh(thresholdGeo, alumTrimMat);
		threshold.position.set(0, 0.002, frameZ);
		doorGroup.add(threshold);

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
							? "[M] MEET · [L] LEADS"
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
			emissiveIntensity: hasAlert ? 3.0 : busyCount > 0 ? 0.5 : 0.15,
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
		// Update ambient dust motes & espresso steam wisps
		moteMat.uniforms.uTime!.value = elapsed;
		moteMat.uniforms.uPlayerPos!.value.copy(playerPos);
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
				dc.beaconBulb.emissiveIntensity = 1.8 + pulse * 3.6;
				dc.bladeMat.emissiveIntensity = 0.92 + pulse * 0.28;
				alerting.push({
					dc,
					dist: Math.hypot(playerPos.x - dc.spec.pos.x, playerPos.z - dc.spec.pos.z),
				});
			} else if (!isSpecial && busyCount === 0) {
				const vacant = agentCount === 0;
				dc.beaconBulb.color.setHex(vacant ? 0x3a4246 : 0x9aa6ad);
				dc.beaconBulb.emissive.setHex(vacant ? 0x161a1c : 0x5c676e);
				dc.beaconBulb.emissiveIntensity = vacant ? 0.1 : 0.45;
				dc.bladeMat.emissiveIntensity = vacant ? 0.40 : 0.62;
			} else if (!isSpecial) {
				dc.beaconBulb.color.setHex(0x26e88a);
				dc.beaconBulb.emissive.setHex(0x16b868);
				dc.beaconBulb.emissiveIntensity = 1.4;
				dc.bladeMat.emissiveIntensity = 0.85;
			} else {
				dc.beaconBulb.color.setHex(0xc9a65a);
				dc.beaconBulb.emissive.setHex(0x8a6d30);
				dc.beaconBulb.emissiveIntensity = 0.5;
				dc.bladeMat.emissiveIntensity = 0.72;
			}
		}

		alerting.sort((a, b) => a.dist - b.dist);
		for (let i = 0; i < alertLights.length; i++) {
			const light = alertLights[i]!;
			const target = alerting[i];
			if (target && target.dist < 28) {
				const d = target.dc.spec;
				light.position.set(d.pos.x + d.normalX * 0.85, 2.58, d.pos.z + d.normalZ * 0.85);
				light.intensity = 4.6 + pulse * 2.8;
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
		dc.bladeMat.emissiveIntensity = info.active ? 0.86 : 0.68;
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
