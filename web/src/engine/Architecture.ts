import * as THREE from "three";
import type { BossFolderItem, MeetingState, WorkMediaItem } from "../../../src/shared/types.ts";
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
	signMesh: THREE.Mesh;
	signMat: THREE.MeshStandardMaterial;
	signCanvas: HTMLCanvasElement;
	signCtx: CanvasRenderingContext2D;
	signTex: THREE.CanvasTexture;
	beaconBulb: THREE.MeshStandardMaterial;
	bladeMat?: THREE.MeshStandardMaterial;
	bladeCanvas?: HTMLCanvasElement;
	bladeCtx?: CanvasRenderingContext2D;
	bladeTex?: THREE.CanvasTexture;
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
	updateConferenceBoard(meeting: MeetingState | null): void;
	updateConferenceHuddle(leadName: string, project: string, subagents: Array<{ role: string; label: string }>): void;
	updateConferenceDoorSign(info: { subtitle: string; badge: string; active: boolean }): void;
	updateConferenceLaptops(seats: Array<{ seatIndex: number; label: string; colorHex?: number }>): void;
	setConferenceSpeakerState(mode: "idle" | "agent" | "operator"): void;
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
	alert: { bg0: "#4a060e", bg1: "#7d0b18", bg2: "#3b050b", stroke: "#ff4d5c", dot: "#ff2a3c", text: "#ffe3e6", sub: "#ff9ba3" },
	active: { bg0: "#0b241f", bg1: "#11362e", bg2: "#091e1a", stroke: "#67c7ad", dot: "#5ef2c2", text: "#e3fbf2", sub: "#80d4bc" },
	idle: { bg0: "#1a2024", bg1: "#242c31", bg2: "#161b1f", stroke: "#7f929b", dot: "#9eb0b8", text: "#e4eaed", sub: "#96a6ae" },
	vacant: { bg0: "#14181a", bg1: "#1c2225", bg2: "#101416", stroke: "#4f595e", dot: "#5f6b70", text: "#b6c0c4", sub: "#758187" },
	brass: { bg0: "#1d1a10", bg1: "#2d2614", bg2: "#16130b", stroke: "#d4af62", dot: "#e5c372", text: "#fdf4dc", sub: "#d8bf84" },
	amber: { bg0: "#2f1206", bg1: "#4a1b08", bg2: "#210c04", stroke: "#ff9248", dot: "#ff7b3b", text: "#ffece0", sub: "#f5b084" },
};

function roomSignTone(agentCount: number, busyCount: number, alertCount: number): SignTone {
	if (alertCount > 0) return "alert";
	if (busyCount > 0) return "active";
	if (agentCount > 0) return "idle";
	return "vacant";
}

function drawDoorSign(
	ctx: CanvasRenderingContext2D,
	w: number,
	h: number,
	title: string,
	agentCount: number,
	alertCount: number,
	overrideSub?: string,
	overrideBadge?: string,
	accent?: "default" | "brass" | "amber" | "idle" | "vacant",
	busyCount = 0,
) {
	ctx.clearRect(0, 0, w, h);
	const tone: SignTone =
		alertCount > 0
			? "alert"
			: accent === "amber"
				? "amber"
				: accent === "brass"
					? "brass"
					: accent === "idle"
						? "idle"
						: accent === "vacant"
							? "vacant"
							: overrideSub
								? "active"
								: roomSignTone(agentCount, busyCount, alertCount);
	const pal = SIGN_PALETTE[tone];
	const bg = ctx.createLinearGradient(0, 0, 0, h);
	bg.addColorStop(0, pal.bg0);
	bg.addColorStop(0.5, pal.bg1);
	bg.addColorStop(1, pal.bg2);
	ctx.fillStyle = bg;
	ctx.fillRect(0, 0, w, h);

	ctx.strokeStyle = pal.stroke;
	ctx.lineWidth = 4;
	ctx.strokeRect(8, 8, w - 16, h - 16);

	ctx.fillStyle = pal.dot;
	ctx.beginPath();
	ctx.arc(46, h * 0.5, 13, 0, Math.PI * 2);
	ctx.fill();

	ctx.fillStyle = pal.text;
	ctx.textBaseline = "middle";
	const display = title.toUpperCase().slice(0, 18);
	const fontSize = display.length > 12 ? 40 : 48;
	ctx.font = `600 ${fontSize}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
	ctx.textAlign = "left";
	ctx.fillText(display, 80, h * 0.44);

	ctx.font = `500 18px "SF Mono", Menlo, monospace`;
	ctx.fillStyle = pal.sub;
	const sub =
		overrideSub ??
		(alertCount > 0
			? `ACTION REQUIRED · ${alertCount} ALERT${alertCount === 1 ? "" : "S"} · ${agentCount} AGENT${agentCount === 1 ? "" : "S"}`
			: busyCount > 0
				? `PROJECT WING · ${busyCount} WORKING · ${agentCount} AGENT${agentCount === 1 ? "" : "S"}`
				: agentCount > 0
					? `PROJECT WING · ${agentCount} IDLE AGENT${agentCount === 1 ? "" : "S"}`
					: "PROJECT WING · NO AGENTS");
	ctx.fillText(sub, 82, h * 0.78);

	ctx.textAlign = "right";
	ctx.font = `700 22px "SF Mono", Menlo, monospace`;
	ctx.fillStyle = pal.dot;
	const defaultBadge =
		alertCount > 0
			? "! ALERT"
			: busyCount > 0
				? `${busyCount} ACTIVE`
				: agentCount > 0
					? "IDLE"
					: "VACANT";
	ctx.fillText(overrideBadge ?? defaultBadge, w - 28, h * 0.48);
}

function drawHallwayBlade(
	ctx: CanvasRenderingContext2D,
	w: number,
	h: number,
	title: string,
	tone: SignTone,
	statusLabel: string,
) {
	const pal = SIGN_PALETTE[tone];
	ctx.fillStyle = pal.bg1;
	ctx.fillRect(0, 0, w, h);
	ctx.strokeStyle = pal.stroke;
	ctx.lineWidth = 6;
	ctx.strokeRect(6, 6, w - 12, h - 12);

	ctx.fillStyle = pal.dot;
	ctx.beginPath();
	ctx.arc(38, h * 0.36, 12, 0, Math.PI * 2);
	ctx.fill();

	ctx.fillStyle = pal.dot;
	ctx.textAlign = "left";
	ctx.textBaseline = "middle";
	ctx.font = '700 20px "SF Mono", Menlo, monospace';
	ctx.fillText(statusLabel.toUpperCase().slice(0, 12), 62, h * 0.36);

	ctx.fillStyle = pal.text;
	const shortTitle = title.toUpperCase().slice(0, 14);
	ctx.font = `700 ${shortTitle.length > 10 ? 30 : 36}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
	ctx.fillText(shortTitle, 24, h * 0.72);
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
		`${layout.rooms.length} WINGS · ${totalAgents} AGENTS · ${totalMessages} MEMOS · ${totalAlerts} ALERTS`,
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
		normalMap: cloneTextureRepeat(assets.textures.fabric.normal, 12, 32),
		normalScale: new THREE.Vector2(0.45, 0.45),
		roughnessMap: cloneTextureRepeat(assets.textures.fabric.roughness, 12, 32),
	});
	// Iconic Severance MDR Kelly-Emerald Turf Carpet!
	const roomCarpetMat = new THREE.MeshStandardMaterial({
		color: 0x114d2f,
		roughness: 0.96,
		metalness: 0.0,
		normalMap: cloneTextureRepeat(assets.textures.fabric.normal, 22, 22),
		normalScale: new THREE.Vector2(0.65, 0.65),
		roughnessMap: cloneTextureRepeat(assets.textures.fabric.roughness, 22, 22),
	});
	// Lobby polished terrazzo / architectural stone floor
	const lobbyFloorMat = new THREE.MeshStandardMaterial({
		color: 0xcbd2ce,
		roughness: 0.26,
		metalness: 0.05,
		normalMap: cloneTextureRepeat(assets.textures.plaster.normal, 6, 6),
		normalScale: new THREE.Vector2(0.10, 0.10),
		envMapIntensity: 0.72,
	});
	const baseboardMat = new THREE.MeshStandardMaterial({
		color: 0x222726,
		roughness: 0.65,
		metalness: 0.12,
	});
	const alumTrimMat = new THREE.MeshStandardMaterial({
		color: 0xbec4c6,
		roughness: 0.28,
		metalness: 0.88,
	});
	const brassFrameMat = new THREE.MeshStandardMaterial({
		color: 0xb89448,
		roughness: 0.24,
		metalness: 0.92,
	});
	const ceilingTileMat = new THREE.MeshStandardMaterial({
		color: 0xe6ebe7,
		roughness: 0.86,
		metalness: 0.0,
	});
	// Emissive fluorescent diffuser panels — slightly above 1.0 luminance for crisp selective bloom
	const lightPanelMat = new THREE.MeshStandardMaterial({
		color: 0xf7fbf9,
		emissive: 0xeefaf5,
		emissiveIntensity: 1.55,
		roughness: 0.25,
	});
	const corridorLightMat = new THREE.MeshStandardMaterial({
		color: 0xf6fbfc,
		emissive: 0xeaf6f8,
		emissiveIntensity: 1.75,
		roughness: 0.22,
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

	// Subtle inlaid dark brass diamond rug line around lobby droplet
	const inlayRing = new THREE.Mesh(new THREE.RingGeometry(1.75, 1.82, 48), brassFrameMat);
	inlayRing.rotation.x = -Math.PI / 2;
	inlayRing.position.set(layout.lobby.dropletPos.x, 0.008, layout.lobby.dropletPos.z);
	group.add(inlayRing);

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
		// Interior T-bar ribs only (skip perimeter so bars never penetrate or Z-fight with walls)
		for (let ix = 1; ix < nx; ix++) {
			const x = minX + ix * sx;
			pushTrimBox(ceilingBarMatrices, x, cy - 0.002, (minZ + maxZ) * 0.5, 0.046, 0.036, d - 0.04);
		}
		for (let iz = 1; iz < nz; iz++) {
			const z = minZ + iz * sz;
			pushTrimBox(ceilingBarMatrices, (minX + maxX) * 0.5, cy + 0.002, z, w - 0.04, 0.032, 0.042);
		}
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
	// Conference Room floor, boardroom table, chairs, speakerphone puck & live whiteboard
	const conf = layout.conferenceRoom;
	buildCeilingGrid(
		conf.minX,
		conf.maxX,
		conf.minZ,
		conf.maxZ,
		conf.ceilingY,
		lightPanelMat,
		1.6,
		1.6,
		2,
		2,
	);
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
	if (ceilingBarMatrices.length > 0) {
		const barInst = new THREE.InstancedMesh(boxGeo, alumTrimMat, ceilingBarMatrices.length);
		ceilingBarMatrices.forEach((m, i) => barInst.setMatrixAt(i, m));
		barInst.instanceMatrix.needsUpdate = true;
		ceilingGroup.add(barInst);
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
		color: 0xf2f7f4,
		roughness: 0.22,
		metalness: 0.02,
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

	// Vintage brushed-chrome espresso machine on counter
	const espZ = coffee.counterPos.z - 0.85;
	const espX = coffee.counterPos.x;
	const espBody = new THREE.Mesh(boxGeo, coffeeChromeMat);
	espBody.scale.set(0.38, 0.42, 0.56);
	espBody.position.set(espX + 0.06, 1.165, espZ);
	espBody.castShadow = true;
	group.add(espBody);
	const espDrip = new THREE.Mesh(boxGeo, baseboardMat);
	espDrip.scale.set(0.18, 0.04, 0.52);
	espDrip.position.set(espX - 0.14, 0.975, espZ);
	group.add(espDrip);
	const espLed = new THREE.Mesh(boxGeo, coffeeLedMat);
	espLed.scale.set(0.02, 0.025, 0.05);
	espLed.position.set(espX - 0.135, 1.29, espZ - 0.18);
	group.add(espLed);

	// Severance Melon Bar serving platter + instanced emerald melon cubes
	const platterGeo = new THREE.CylinderGeometry(0.28, 0.24, 0.025, 24);
	const cubeGeo = new THREE.BoxGeometry(0.052, 0.048, 0.052);
	disposables.push(platterGeo, cubeGeo);
	const platter = new THREE.Mesh(platterGeo, coffeeCreamMat);
	platter.position.set(coffee.counterPos.x - 0.04, 0.968, coffee.counterPos.z + 1.15);
	platter.receiveShadow = true;
	group.add(platter);
	const melonInst = new THREE.InstancedMesh(cubeGeo, melonMat, 9);
	const mDummy = new THREE.Object3D();
	for (let i = 0; i < 9; i++) {
		const ang = (i / 8) * Math.PI * 2;
		const rad = i === 8 ? 0 : 0.135;
		mDummy.position.set(
			coffee.counterPos.x - 0.04 + Math.cos(ang) * rad,
			1.005,
			coffee.counterPos.z + 1.15 + Math.sin(ang) * rad,
		);
		mDummy.rotation.set(0, ang, 0);
		mDummy.scale.setScalar(1);
		mDummy.updateMatrix();
		melonInst.setMatrixAt(i, mDummy.matrix);
	}
	melonInst.instanceMatrix.needsUpdate = true;
	group.add(melonInst);

	// Floating walnut wall shelf behind espresso counter + instanced ceramic mugs (shelf + tables)
	const shelf = new THREE.Mesh(boxGeo, coffeeWalnutMat);
	shelf.scale.set(0.24, 0.036, 3.6);
	shelf.position.set(coffee.maxX - 0.13, 1.72, coffee.counterPos.z);
	group.add(shelf);

	const mugGeo = new THREE.CylinderGeometry(0.042, 0.038, 0.095, 14);
	disposables.push(mugGeo);
	const mugMatrices: THREE.Matrix4[] = [];
	const pushMug = (mx: number, my: number, mz: number) => {
		mDummy.position.set(mx, my, mz);
		mDummy.rotation.set(0, 0, 0);
		mDummy.scale.setScalar(1);
		mDummy.updateMatrix();
		mugMatrices.push(mDummy.matrix.clone());
	};
	for (let i = 0; i < 6; i++) {
		pushMug(coffee.maxX - 0.15, 1.786, coffee.counterPos.z - 1.3 + i * 0.52);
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

	// Two mid-century round walnut bistro tables with chrome pedestals & ceramic mugs
	const bTopGeo = new THREE.CylinderGeometry(0.52, 0.50, 0.042, 28);
	const bPoleGeo = new THREE.CylinderGeometry(0.036, 0.042, 0.72, 16);
	const bBaseGeo = new THREE.CylinderGeometry(0.28, 0.31, 0.028, 22);
	disposables.push(bTopGeo, bPoleGeo, bBaseGeo);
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
		pushMug(tbl.x + 0.16, 0.828, tbl.z - 0.12);
		pushMug(tbl.x - 0.18, 0.828, tbl.z + 0.14);
	}
	if (mugMatrices.length > 0) {
		const mugInst = new THREE.InstancedMesh(mugGeo, coffeeMugMat, mugMatrices.length);
		mugMatrices.forEach((m, i) => mugInst.setMatrixAt(i, m));
		mugInst.instanceMatrix.needsUpdate = true;
		group.add(mugInst);
	}

	// Corner water cooler (white cabinet + glossy azure jug)
	const coolerBody = new THREE.Mesh(boxGeo, coffeeCreamMat);
	coolerBody.scale.set(0.36, 0.96, 0.36);
	coolerBody.position.set(coffee.coolerPos.x, 0.48, coffee.coolerPos.z);
	coolerBody.castShadow = true;
	group.add(coolerBody);
	const jugGeo = new THREE.CylinderGeometry(0.145, 0.145, 0.44, 18);
	disposables.push(jugGeo);
	const jug = new THREE.Mesh(jugGeo, jugMat);
	jug.position.set(coffee.coolerPos.x, 1.18, coffee.coolerPos.z);
	group.add(jug);
	const confFloor = new THREE.Mesh(
		new THREE.PlaneGeometry(conf.maxX - conf.minX, conf.maxZ - conf.minZ),
		bossCarpetMat,
	);
	confFloor.rotation.x = -Math.PI / 2;
	confFloor.position.set(conf.center.x, 0, conf.center.z);
	confFloor.receiveShadow = true;
	group.add(confFloor);

	const confWalnutMat = new THREE.MeshStandardMaterial({
		map: cloneTextureRepeat(assets.textures.walnut.albedo, 3, 2),
		normalMap: cloneTextureRepeat(assets.textures.walnut.normal, 3, 2),
		roughnessMap: cloneTextureRepeat(assets.textures.walnut.roughness, 3, 2),
		roughness: 0.38,
		metalness: 0.04,
	});
	disposables.push(confWalnutMat);

	const confTableGroup = new THREE.Group();
	confTableGroup.position.set(conf.tablePos.x, 0, conf.tablePos.z);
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
	// Center Lumon speakerphone puck with live status ring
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
	group.add(confTableGroup);

	// 8 conference chairs around table
	if (assets.models.officeChair) {
		for (const slot of conf.seatSlots) {
			const c = assets.models.officeChair.scene.clone(true);
			c.position.set(slot.pos.x, 0, slot.pos.z);
			c.rotation.y = slot.facingYaw;
			group.add(c);
		}
	}

	// Live Conference Room Whiteboard on North wall
	const WB_W = 1280;
	const WB_H = 640;
	const { canvas: wbCanvas, ctx: wbCtx } = createHiDpiCanvas(WB_W, WB_H);
	const wbTex = configureCanvasTex(new THREE.CanvasTexture(wbCanvas), maxAniso);
	disposables.push(wbTex);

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

	const drawConferenceHeader = (opts: {
		bg: string;
		border: string;
		headerBg: string;
		title: string;
		titleFont: string;
		titleColor: string;
		rightText: string;
		rightColor: string;
	}) => {
		wbCtx.setTransform(SIGN_SCALE, 0, 0, SIGN_SCALE, 0, 0);
		wbCtx.fillStyle = opts.bg;
		wbCtx.fillRect(0, 0, WB_W, WB_H);
		wbCtx.strokeStyle = opts.border;
		wbCtx.lineWidth = 6;
		wbCtx.strokeRect(10, 10, WB_W - 20, WB_H - 20);
		wbCtx.fillStyle = opts.headerBg;
		wbCtx.fillRect(14, 14, WB_W - 28, 92);
		wbCtx.fillStyle = opts.titleColor;
		wbCtx.font = opts.titleFont;
		wbCtx.textAlign = "left";
		wbCtx.textBaseline = "middle";
		wbCtx.fillText(opts.title, 40, 58);
		wbCtx.textAlign = "right";
		wbCtx.font = '600 22px "SF Mono", Menlo, monospace';
		wbCtx.fillStyle = opts.rightColor;
		wbCtx.fillText(opts.rightText, WB_W - 40, 58);
		wbCtx.textAlign = "left";
	};

	const drawConferenceBoard = (meeting: MeetingState | null) => {
		const accent = meeting?.interruptedByOperator ? "#ffbe5c" : meeting?.active ? "#5ef2c2" : undefined;
		drawConferenceHeader({
			bg: "#081713",
			border: accent ?? "#2f7c66",
			headerBg: "#0e2d26",
			title: meeting?.active ? `MEETING · ${meeting.projectName.toUpperCase()}` : "CONFERENCE ROOM · STANDBY",
			titleFont: '700 38px "Helvetica Neue", Helvetica, Arial, sans-serif',
			titleColor: "#dffaf0",
			rightText: meeting?.interruptedByOperator
				? "OPERATOR INTERRUPTED"
				: meeting?.active
					? `ROUND ${meeting.round}/${meeting.maxAutoRounds}`
					: "PRESS [M] IN ANY WING",
			rightColor: accent ?? "#7cb8a6",
		});

		if (!meeting?.active) {
			wbCtx.fillStyle = "#8bc8b6";
			wbCtx.font = '500 28px "SF Mono", Menlo, monospace';
			wbCtx.fillText("Call any project wing into the Conference Room.", 44, 190);
			wbCtx.fillText("Agents discuss back and forth in spatial audio.", 44, 240);
			wbCtx.fillText("Start speaking anytime to interrupt the room.", 44, 290);
		} else {
			wbCtx.fillStyle = "#f2dca2";
			wbCtx.font = '600 22px "SF Mono", Menlo, monospace';
			wbCtx.fillText(`AGENDA: ${meeting.agenda.slice(0, 74)}`, 40, 144);
			let y = 205;
			for (const msg of meeting.messages.slice(-6)) {
				const isOp = msg.speakerId === "operator";
				wbCtx.fillStyle = isOp ? "#ffbe5c" : "#5ef2c2";
				wbCtx.font = '700 22px "SF Mono", Menlo, monospace';
				wbCtx.fillText(`${msg.speakerName.toUpperCase()}${msg.interrupted ? " (INTERRUPT)" : ""}:`, 40, y);
				wbCtx.fillStyle = "#e6faf2";
				wbCtx.font = '500 22px "Helvetica Neue", Arial, sans-serif';
				wbCtx.fillText(msg.body.slice(0, 82), 265, y);
				y += 66;
			}
		}
		wbTex.needsUpdate = true;
	};
	drawConferenceBoard(null);
	const wbFrame = new THREE.Mesh(new THREE.BoxGeometry(5.2, 2.6, 0.08), brassFrameMat);
	wbFrame.position.set(conf.whiteboardPos.x, conf.whiteboardPos.y, conf.whiteboardPos.z);
	group.add(wbFrame);
	const wbScreen = new THREE.Mesh(
		new THREE.PlaneGeometry(5.0, 2.42),
		createEmissiveCanvasMat(wbTex, 0.9, 0.88),
	);
	wbScreen.position.z = 0.046;
	wbFrame.add(wbScreen);

	const setConferenceSpeakerState = (mode: "idle" | "agent" | "operator") => {
		const hex = mode === "operator" ? 0xffbe5c : mode === "agent" ? 0x5ef2c2 : 0x2e806b;
		speakerRingMat.color.setHex(hex);
		speakerRingMat.emissive.setHex(hex);
		speakerRingMat.emissiveIntensity = mode === "idle" ? 0.6 : 2.8;
	};

	const updateConferenceHuddle = (
		leadName: string,
		project: string,
		subagents: Array<{ role: string; label: string }>,
	) => {
		const total = subagents.length + 1;
		drawConferenceHeader({
			bg: "#061519",
			border: "#5ce1e6",
			headerBg: "#0d323a",
			title: `CONFERENCE ROOM · ${leadName.toUpperCase()} (${project.toUpperCase()})`,
			titleFont: '700 34px "Helvetica Neue", Helvetica, Arial, sans-serif',
			titleColor: "#dffcff",
			rightText: `${total} IN ROOM`,
			rightColor: "#5ce1e6",
		});

		let y = 175;
		subagents.slice(0, 5).forEach((s, idx) => {
			wbCtx.fillStyle = "#5ce1e6";
			wbCtx.font = '700 26px "SF Mono", Menlo, monospace';
			wbCtx.fillText(`[${idx + 1}] ${s.role.toUpperCase()}`, 48, y);
			wbCtx.fillStyle = "#e6faf8";
			wbCtx.font = '500 24px "Helvetica Neue", Arial, sans-serif';
			wbCtx.fillText(s.label.slice(0, 68), 320, y);
			y += 82;
		});
		wbTex.needsUpdate = true;
	};

	// Open Lumon clamshell laptops placed cleanly on the walnut Conference Room table for active meetings & subagent huddles
	const laptopGroup = new THREE.Group();
	laptopGroup.name = "ConferenceLaptops";
	group.add(laptopGroup);
	const laptopAlumMat = new THREE.MeshStandardMaterial({ color: 0xbac2c4, roughness: 0.28, metalness: 0.88 });
	const laptopKeyMat = new THREE.MeshStandardMaterial({ color: 0x1e2426, roughness: 0.72 });
	disposables.push(laptopAlumMat, laptopKeyMat);
	let lastLaptopKey = "";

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

	const updateConferenceLaptops = (seats: Array<{ seatIndex: number; label: string; colorHex?: number }>) => {
		const nextKey = seats.map((s) => `${s.seatIndex}:${s.label}`).join("|");
		if (nextKey === lastLaptopKey) return;
		lastLaptopKey = nextKey;
		clearDisposedChildren(laptopGroup);
		for (const item of seats) {
			const slot = conf.seatSlots[item.seatIndex];
			if (!slot) continue;
			const lg = new THREE.Group();
			// Place laptop so keyboard sits directly under seated typing hands (0.488m forward, ~0.802m high)
			const fx = Math.sin(slot.facingYaw);
			const fz = Math.cos(slot.facingYaw);
			const distTowardTable = 0.518;
			lg.position.set(slot.pos.x + fx * distTowardTable, 0.788, slot.pos.z + fz * distTowardTable);
			// Keyboard faces seated agent (+Z toward chair), glowing code screen faces seated agent's eyes!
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

			// Live glowing laptop code screen facing the seated subagent (2× HiDPI)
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
			// Subtle sapphire Lumon droplet logo on the rear aluminum lid (visible across the table!)
			const logoMat = new THREE.MeshStandardMaterial({
				color: 0x3b82f6,
				emissive: 0x2563eb,
				emissiveIntensity: 0.9,
				roughness: 0.25,
			});
			const logo = new THREE.Mesh(new THREE.CircleGeometry(0.022, 16), logoMat);
			logo.rotation.y = Math.PI;
			logo.position.set(0, 0.115, -0.0075);
			lidPivot.add(logo);
			lg.add(lidPivot);
			lg.userData = { scrTex };
			laptopGroup.add(lg);
		}
	};

	// --- Lobby Centerpieces: Lumon Elevator, Reception Desk, Sapphire Droplet, Live Fleet Board ---
	// Brushed stainless elevator doors behind player spawn (+Z wall)
	const elevGroup = new THREE.Group();
	elevGroup.position.set(0, 0, layout.lobby.maxZ - 0.11);
	const elevFrame = new THREE.Mesh(new THREE.BoxGeometry(2.35, 2.55, 0.18), alumTrimMat);
	elevFrame.position.y = 1.275;
	elevGroup.add(elevFrame);
	for (const sx of [-0.52, 0.52]) {
		const panel = new THREE.Mesh(new THREE.BoxGeometry(1.0, 2.38, 0.08), elevatorSteelMat);
		panel.position.set(sx, 1.19, -0.07);
		elevGroup.add(panel);
	}
	const seam = new THREE.Mesh(new THREE.BoxGeometry(0.025, 2.38, 0.10), darkGapMat);
	seam.position.set(0, 1.19, -0.07);
	elevGroup.add(seam);
	// Floor indicator arrow above elevator
	const indBox = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.14, 0.08), darkGapMat);
	indBox.position.set(0, 2.74, -0.06);
	elevGroup.add(indBox);
	const indGlowMat = new THREE.MeshStandardMaterial({
		color: 0x5ef2c2,
		emissive: 0x5ef2c2,
		emissiveIntensity: 2.1,
	});
	disposables.push(indGlowMat);
	const indGlow = new THREE.Mesh(
		new THREE.PlaneGeometry(0.28, 0.05),
		indGlowMat,
	);
	indGlow.position.set(0, 2.74, -0.108);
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

		// Reception console terminal + brass desk lamp for welcoming hero silhouette
		if (assets.models.dasherTerminal) {
			const term = assets.models.dasherTerminal.scene.clone(true);
			term.position.set(
				layout.lobby.receptionDeskPos.x - 0.85,
				1.085,
				layout.lobby.receptionDeskPos.z - 0.04,
			);
			term.rotation.y = Math.PI * 0.14;
			term.scale.setScalar(0.82);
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

	// Lumon sapphire droplet sculpture on white plinth (non-transmissive glass to avoid full-res scene re-render!)
	if (assets.models.lumonDrop) {
		const drop = assets.models.lumonDrop.scene.clone(true);
		drop.traverse((obj) => {
			if (!(obj as THREE.Mesh).isMesh) return;
			const mesh = obj as THREE.Mesh;
			const isArr = Array.isArray(mesh.material);
			const mats = isArr ? (mesh.material as THREE.Material[]) : [mesh.material as THREE.Material];
			const next = mats.map((mat) => {
				if (
					mat instanceof THREE.MeshPhysicalMaterial ||
					(mat as THREE.MeshPhysicalMaterial).transmission > 0
				) {
					const phys = (mat as THREE.MeshPhysicalMaterial).clone();
					phys.transmission = 0;
					phys.transparent = false;
					phys.side = THREE.FrontSide;
					phys.roughness = 0.04;
					phys.metalness = 0.24;
					phys.clearcoat = 1.0;
					phys.clearcoatRoughness = 0.03;
					phys.envMapIntensity = 2.8;
					disposables.push(phys);
					return phys;
				}
				return mat;
			});
			mesh.material = isArr ? next : next[0]!;
		});
		drop.position.set(layout.lobby.dropletPos.x, 0, layout.lobby.dropletPos.z);
		group.add(drop);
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
		appliedUrl: string | null;
	}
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
			list.push({ artMat, frameW: w, frameH: h, appliedUrl: null });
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
				const item = imgs[idx % imgs.length]!;
				if (slot.appliedUrl === item.url) return;
				slot.appliedUrl = item.url;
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

	// Room paintings (dynamically replaced with each project's real assets when available)
	for (const room of layout.rooms) {
		for (const p of room.paintings) {
			mountPainting(p.pos, p.yaw, p.textureIndex, p.width, p.height, room.id);
		}
	}

	// --- Executive Boss's Office furnishings (Walnut Desk, Chair, Brass Lamp, Painting, Work Folders) ---
	const bossWalnutMat = new THREE.MeshStandardMaterial({
		map: cloneTextureRepeat(assets.textures.walnut.albedo, 2, 1),
		normalMap: cloneTextureRepeat(assets.textures.walnut.normal, 2, 1),
		roughnessMap: cloneTextureRepeat(assets.textures.walnut.roughness, 2, 1),
		color: 0xb08f78, // oiled executive walnut, a step darker than the reception counter
		roughness: 0.42,
		metalness: 0.03,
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
	group.add(bossDeskGroup);

	// Hero painting behind Boss's desk
	mountPainting({ x: boss.maxX - 0.06, y: 1.85, z: 0 }, -Math.PI / 2, 1, 2.7, 1.52);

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
	mctx.fillText("[F] OPEN MANAGER WEB UI", 256, 335);
	const mgrTex = configureCanvasTex(new THREE.CanvasTexture(mgrCanvas), maxAniso);
	// dasher-terminal.glb CRT_Screen UVs map v=0 at top, so flipY must be false
	mgrTex.flipY = false;
	disposables.push(mgrTex);

	if (assets.models.dasherTerminal) {
		const mgrTerm = assets.models.dasherTerminal.scene.clone(true);
		mgrTerm.position.set(boss.managerPcPos.x, boss.managerPcPos.y, boss.managerPcPos.z);
		mgrTerm.rotation.y = -Math.PI * 0.62;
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
	const pegTrim = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.04, 4.82), brassFrameMat);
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
	// Two pooled crimson alert PointLights reused for the nearest alerting portals (no per-door shader spikes!)
	const alertLights: THREE.PointLight[] = [
		new THREE.PointLight(0xff1026, 0, 15.0, 1.6),
		new THREE.PointLight(0xff1026, 0, 15.0, 1.6),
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
		{ spec: conf.door, special: "conference" },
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

		// Overhead backlit project lightbox sign mounted above portal facing corridor/lobby (2× HiDPI, anti-bloom)
		const SIGN_W = 768;
		const SIGN_H = 176;
		const { canvas: sCanvas, ctx: sCtx } = createHiDpiCanvas(SIGN_W, SIGN_H);
		const signTitle =
			special === "boss"
				? "BOSS'S OFFICE"
				: special === "weapons"
					? "WEAPONS ROOM"
					: special === "conference"
						? "CONFERENCE ROOM"
						: special === "coffee"
							? "COFFEE ROOM"
							: room!.displayName;
		drawDoorSign(
			sCtx,
			SIGN_W,
			SIGN_H,
			signTitle,
			agentCount,
			alertCount,
			special === "boss"
				? "EXECUTIVE SUITE · MANAGER TERMINAL & REPORTS"
				: special === "weapons"
					? "SECURITY ARMORY · BAT · SAW · SIDEARM"
					: special === "conference"
						? "OPEN · PRESS [M] IN ANY WING TO MEET"
						: special === "coffee"
							? "BREAK LOUNGE · ESPRESSO & IDLE CHAT"
							: undefined,
			special === "boss" ? "MANAGER" : special === "weapons" ? "ARMORY" : special === "conference" ? "OPEN" : special === "coffee" ? "LOUNGE" : undefined,
			special === "boss" ? "brass" : special === "weapons" || special === "coffee" ? "amber" : undefined,
			busyCount,
		);
		const sTex = configureCanvasTex(new THREE.CanvasTexture(sCanvas), maxAniso);

		const signMat = new THREE.MeshStandardMaterial({
			map: sTex,
			emissiveMap: sTex,
			emissive: 0xffffff,
			emissiveIntensity: initialTone === "alert" ? 0.88 : initialTone === "vacant" ? 0.42 : initialTone === "idle" ? 0.56 : 0.68,
			roughness: 0.18,
		});
		const housing = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.42, 0.10), alumTrimMat);
		housing.position.set(0, 2.62, 0.08);
		doorGroup.add(housing);

		const signMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.66, 0.36), signMat);
		signMesh.position.set(0, 2.62, 0.135);
		doorGroup.add(signMesh);

		// Perpendicular double-sided TEXT blade sign readable when walking down the hallway!
		let bladeMat: THREE.MeshStandardMaterial | undefined;
		let bladeCanvas: HTMLCanvasElement | undefined;
		let bladeCtx: CanvasRenderingContext2D | undefined;
		let bladeTex: THREE.CanvasTexture | undefined;
		if (special !== "conference") {
			const BLADE_W = 256;
			const BLADE_H = 128;
			const created = createHiDpiCanvas(BLADE_W, BLADE_H);
			bladeCanvas = created.canvas;
			bladeCtx = created.ctx;
			const bladeStatus =
				special === "boss"
					? "MANAGER"
					: special === "weapons"
						? "ARMORY"
						: special === "coffee"
							? "LOUNGE"
							: alertCount > 0
								? "! ALERT"
								: busyCount > 0
									? `${busyCount} ACTIVE`
									: agentCount > 0
										? "IDLE"
										: "VACANT";
			drawHallwayBlade(bladeCtx, BLADE_W, BLADE_H, signTitle, initialTone, bladeStatus);
			bladeTex = configureCanvasTex(new THREE.CanvasTexture(bladeCanvas), maxAniso);
			bladeMat = new THREE.MeshStandardMaterial({
				map: bladeTex,
				emissiveMap: bladeTex,
				emissive: 0xffffff,
				emissiveIntensity: initialTone === "alert" ? 0.92 : initialTone === "vacant" ? 0.42 : 0.68,
				roughness: 0.22,
			});
			disposables.push(bladeMat, bladeTex);
			const blade = new THREE.Mesh(
				new THREE.BoxGeometry(0.04, 0.34, 0.68),
				[bladeMat, bladeMat, alumTrimMat, alumTrimMat, alumTrimMat, alumTrimMat],
			);
			blade.position.set(d.width * 0.5 + 0.14, 2.58, 0.36);
			doorGroup.add(blade);
		}

		// Small cylindrical corridor warning beacon above portal sign (strictly below 2.95m corridor ceiling)
		const beaconBulb = new THREE.MeshStandardMaterial({
			color: hasAlert ? 0xff1e32 : busyCount > 0 ? 0x2c9c78 : 0x4b585e,
			emissive: hasAlert ? 0xff1e32 : busyCount > 0 ? 0x166a50 : 0x22292d,
			emissiveIntensity: hasAlert ? 3.0 : busyCount > 0 ? 0.5 : 0.15,
			roughness: 0.12,
		});
		const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.056, 0.1, 16), beaconBulb);
		beacon.position.set(0, 2.88, 0.15);
		beacon.rotation.x = Math.PI / 2;
		doorGroup.add(beacon);

		group.add(doorGroup);
		doors.push({
			spec: d,
			signMesh,
			signMat,
			signCanvas: sCanvas,
			signCtx: sCtx,
			signTex: sTex,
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
		},
	};

	const update = (
		_dt: number,
		elapsed: number,
		playerPos: THREE.Vector3,
		rooms: RoomSpec[],
	) => {
		const roomMap = new Map(rooms.map((r) => [r.id, r]));
		const pulse = 0.5 + 0.5 * Math.sin(elapsed * 4.8);
		const alerting: Array<{ dc: DoorController; dist: number }> = [];

		for (const dc of doors) {
			const isSpecial =
				dc.spec.roomId === "boss-office" ||
				dc.spec.roomId === "weapons-room" ||
				dc.spec.roomId === "conference-room" ||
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
				dc.signCtx.setTransform(SIGN_SCALE, 0, 0, SIGN_SCALE, 0, 0);
				drawDoorSign(
					dc.signCtx,
					768,
					176,
					dc.spec.project,
					agentCount,
					alertCount,
					undefined,
					undefined,
					undefined,
					busyCount,
				);
				dc.signTex.needsUpdate = true;
				if (dc.bladeCtx && dc.bladeTex) {
					const statusLabel =
						alertCount > 0 ? "! ALERT" : busyCount > 0 ? `${busyCount} ACTIVE` : agentCount > 0 ? "IDLE" : "VACANT";
					dc.bladeCtx.setTransform(SIGN_SCALE, 0, 0, SIGN_SCALE, 0, 0);
					drawHallwayBlade(dc.bladeCtx, 256, 128, dc.spec.project, tone, statusLabel);
					dc.bladeTex.needsUpdate = true;
				}
				dc.lastAlert = isAlert;
				dc.lastCount = agentCount;
				dc.lastAlertCount = alertCount;
				dc.lastBusyCount = busyCount;
			}

			if (isAlert) {
				dc.signMat.emissiveIntensity = 0.78 + pulse * 0.24;
				dc.beaconBulb.color.setHex(0xff1e32);
				dc.beaconBulb.emissive.setHex(0xff1e32);
				dc.beaconBulb.emissiveIntensity = 1.6 + pulse * 3.4;
				if (dc.bladeMat) dc.bladeMat.emissiveIntensity = 0.78 + pulse * 0.26;
				alerting.push({
					dc,
					dist: Math.hypot(playerPos.x - dc.spec.pos.x, playerPos.z - dc.spec.pos.z),
				});
			} else if (!isSpecial && busyCount === 0) {
				const vacant = agentCount === 0;
				dc.signMat.emissiveIntensity = vacant ? 0.42 : 0.56;
				dc.beaconBulb.color.setHex(vacant ? 0x3a4246 : 0x5d6e75);
				dc.beaconBulb.emissive.setHex(vacant ? 0x161a1c : 0x262f33);
				dc.beaconBulb.emissiveIntensity = vacant ? 0.1 : 0.2;
				if (dc.bladeMat) dc.bladeMat.emissiveIntensity = vacant ? 0.42 : 0.58;
			} else {
				dc.signMat.emissiveIntensity = 0.68;
				dc.beaconBulb.color.setHex(0x2c6b58);
				dc.beaconBulb.emissive.setHex(0x164a3b);
				dc.beaconBulb.emissiveIntensity = 0.35;
				if (dc.bladeMat) dc.bladeMat.emissiveIntensity = 0.68;
			}
		}

		alerting.sort((a, b) => a.dist - b.dist);
		for (let i = 0; i < alertLights.length; i++) {
			const light = alertLights[i]!;
			const target = alerting[i];
			if (target && target.dist < 28) {
				const d = target.dc.spec;
				light.position.set(d.pos.x + d.normalX * 0.85, 2.65, d.pos.z + d.normalZ * 0.85);
				light.intensity = 11.5 + pulse * 7.5;
			} else {
				light.intensity = 0;
			}
		}
	};

	let lastConfDoorKey = "";
	const updateConferenceDoorSign = (info: { subtitle: string; badge: string; active: boolean }) => {
		const key = `${info.active ? 1 : 0}:${info.badge}:${info.subtitle}`;
		if (key === lastConfDoorKey) return;
		lastConfDoorKey = key;
		const dc = doors.find((d) => d.spec.roomId === "conference-room");
		if (!dc) return;
		dc.signCtx.setTransform(SIGN_SCALE, 0, 0, SIGN_SCALE, 0, 0);
		drawDoorSign(
			dc.signCtx,
			768,
			176,
			"CONFERENCE ROOM",
			0,
			0,
			info.subtitle.slice(0, 62),
			info.badge.slice(0, 10),
			info.active ? "brass" : "default",
		);
		dc.signTex.needsUpdate = true;
		dc.signMat.emissiveIntensity = info.active ? 0.82 : 0.65;
	};

	const dispose = () => {
		clearDisposedChildren(laptopGroup);
		clearDisposedChildren(folderGroup);
		for (const t of loadedArtTextures.values()) t.dispose();
		loadedArtTextures.clear();
		for (const l of alertLights) l.dispose();
		for (const d of disposables) d.dispose();
		for (const dc of doors) {
			dc.signTex.dispose();
			dc.signMat.dispose();
			dc.beaconBulb.dispose();
		}
		fbTex.dispose();
		archTex.dispose();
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
		updateConferenceDoorSign,
		updateConferenceLaptops,
		setConferenceSpeakerState,
		updateRoomWallArt,
		update,
		dispose,
	};
}
