import * as THREE from "three";
import { cloneTextureRepeat, type OfficeAssets } from "./AssetLoader.ts";
import {
	CORRIDOR_CEILING_Y,
	type DoorSpec,
	type FloorLayout,
	ROOM_CEILING_Y,
	type RoomSpec,
} from "./FloorLayout.ts";

export interface DoorController {
	spec: DoorSpec;
	pivot: THREE.Object3D;
	openAmount: number;
	targetOpen: number;
	signMesh: THREE.Mesh;
	signMat: THREE.MeshStandardMaterial;
	signCanvas: HTMLCanvasElement;
	signCtx: CanvasRenderingContext2D;
	signTex: THREE.CanvasTexture;
	beaconLight: THREE.PointLight;
	beaconBulb: THREE.MeshStandardMaterial;
	readerLed: THREE.MeshStandardMaterial;
	lastAlert: boolean;
	lastCount: number;
	lastAlertCount: number;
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
	update(dt: number, elapsed: number, playerPos: THREE.Vector3, rooms: RoomSpec[]): void;
	dispose(): void;
}

function drawDoorSign(
	ctx: CanvasRenderingContext2D,
	w: number,
	h: number,
	title: string,
	agentCount: number,
	alertCount: number,
) {
	ctx.clearRect(0, 0, w, h);
	// Backlit clinical acrylic background
	const bg = ctx.createLinearGradient(0, 0, 0, h);
	if (alertCount > 0) {
		bg.addColorStop(0, "#4a060e");
		bg.addColorStop(0.5, "#7d0b18");
		bg.addColorStop(1, "#3b050b");
	} else {
		bg.addColorStop(0, "#0b241f");
		bg.addColorStop(0.5, "#11362e");
		bg.addColorStop(1, "#091e1a");
	}
	ctx.fillStyle = bg;
	ctx.fillRect(0, 0, w, h);

	// Crisp border hairline
	ctx.strokeStyle = alertCount > 0 ? "#ff4d5c" : "#67c7ad";
	ctx.lineWidth = 4;
	ctx.strokeRect(8, 8, w - 16, h - 16);

	// Left status dot + Lumon drop emblem
	ctx.fillStyle = alertCount > 0 ? "#ff2a3c" : "#5ef2c2";
	ctx.beginPath();
	ctx.arc(46, h * 0.5, 13, 0, Math.PI * 2);
	ctx.fill();

	// Room name in crisp Severance grotesque caps
	ctx.fillStyle = alertCount > 0 ? "#ffe3e6" : "#e3fbf2";
	ctx.textBaseline = "middle";
	const display = title.toUpperCase().slice(0, 18);
	const fontSize = display.length > 12 ? 40 : 48;
	ctx.font = `600 ${fontSize}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
	ctx.textAlign = "left";
	ctx.fillText(display, 80, h * 0.44);

	// Subtle department sublabel
	ctx.font = `500 18px "SF Mono", Menlo, monospace`;
	ctx.fillStyle = alertCount > 0 ? "#ff9ba3" : "#80d4bc";
	const sub =
		alertCount > 0
			? `ACTION REQUIRED · ${alertCount} ALERT${alertCount === 1 ? "" : "S"} · ${agentCount} REFINER${agentCount === 1 ? "" : "S"}`
			: `MACRODATA WING · ${agentCount} ACTIVE REFINER${agentCount === 1 ? "" : "S"}`;
	ctx.fillText(sub, 82, h * 0.78);

	// Right department badge
	ctx.textAlign = "right";
	ctx.font = `700 22px "SF Mono", Menlo, monospace`;
	ctx.fillStyle = alertCount > 0 ? "#ff4f5e" : "#5ef2c2";
	ctx.fillText(alertCount > 0 ? "! ALERT" : "NOMINAL", w - 28, h * 0.48);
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
	ctx.fillText("PULSAR · SEVERED FLOOR", 36, 46);

	const totalAlerts = layout.rooms.reduce((acc, r) => acc + r.alertCount, 0);
	ctx.textAlign = "right";
	ctx.font = '600 22px "SF Mono", Menlo, monospace';
	ctx.fillStyle = totalAlerts > 0 ? "#ff4e5e" : "#5ef2c2";
	ctx.fillText(
		`${layout.rooms.length} WINGS  ·  ${totalAgents} AGENTS  ·  ${totalAlerts} ALERTS`,
		w - 36,
		46,
	);

	// Room rows
	const topY = 128;
	const rowH = 68;
	layout.rooms.slice(0, 6).forEach((room, idx) => {
		const y = topY + idx * (rowH + 14);
		ctx.fillStyle = room.hasAlert ? "rgba(180, 16, 34, 0.24)" : "rgba(22, 66, 56, 0.35)";
		ctx.fillRect(36, y, w - 72, rowH);
		ctx.strokeStyle = room.hasAlert ? "#ff3b4d" : "#2e7e68";
		ctx.lineWidth = 2;
		ctx.strokeRect(36, y, w - 72, rowH);

		ctx.fillStyle = room.hasAlert ? "#ff3b4d" : "#5ef2c2";
		ctx.beginPath();
		ctx.arc(68, y + rowH * 0.5, 9, 0, Math.PI * 2);
		ctx.fill();

		ctx.textAlign = "left";
		ctx.fillStyle = room.hasAlert ? "#ffe6e9" : "#d8f8ed";
		ctx.font = '600 26px "Helvetica Neue", Helvetica, Arial, sans-serif';
		ctx.fillText(room.displayName, 94, y + rowH * 0.5);

		ctx.font = '500 20px "SF Mono", Menlo, monospace';
		ctx.fillStyle = room.hasAlert ? "#ff9ba3" : "#7dc8b2";
		ctx.fillText(
			`${room.side.toUpperCase()} WING  ·  ${room.busyCount} TYPING  ·  ${room.agentCount}/${room.desks.length} DESKS`,
			w * 0.44,
			y + rowH * 0.5,
		);

		ctx.textAlign = "right";
		ctx.fillStyle = room.hasAlert ? "#ff4e5e" : "#5ef2c2";
		ctx.fillText(
			room.hasAlert ? `NEEDS OPERATOR (${room.alertCount})` : "OPERATIONAL",
			w - 60,
			y + rowH * 0.5,
		);
	});

	ctx.textAlign = "left";
	ctx.font = '500 16px "SF Mono", Menlo, monospace';
	ctx.fillStyle = "rgba(140, 200, 182, 0.72)";
	ctx.fillText("WASD WALK · MOUSE LOOK · [V] VOICE TALK · [F] INSPECT CRT · [E] HIRE AT EMPTY DESK · [TAB] FLOORPLAN", 36, h - 26);
}

export function buildArchitecture(
	layout: FloorLayout,
	assets: OfficeAssets,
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
	const lobbyFloor = new THREE.Mesh(new THREE.PlaneGeometry(lobbyW + 0.4, lobbyD + 0.4), lobbyFloorMat);
	lobbyFloor.rotation.x = -Math.PI / 2;
	lobbyFloor.position.set(0, 0, (layout.lobby.minZ + layout.lobby.maxZ) * 0.5);
	lobbyFloor.receiveShadow = true;
	group.add(lobbyFloor);

	// Subtle inlaid dark brass diamond rug line around lobby droplet
	const inlayRing = new THREE.Mesh(new THREE.RingGeometry(1.75, 1.82, 48), brassFrameMat);
	inlayRing.rotation.x = -Math.PI / 2;
	inlayRing.position.set(layout.lobby.dropletPos.x, 0.003, layout.lobby.dropletPos.z);
	group.add(inlayRing);

	const corrLen = layout.corridor.maxZ - layout.corridor.minZ;
	const corrFloor = new THREE.Mesh(new THREE.PlaneGeometry(layout.corridor.width + 0.5, corrLen + 0.5), corrCarpetMat);
	corrFloor.rotation.x = -Math.PI / 2;
	corrFloor.position.set(0, 0, (layout.corridor.minZ + layout.corridor.maxZ) * 0.5);
	corrFloor.receiveShadow = true;
	group.add(corrFloor);

	// Project room emerald turf carpets
	for (const room of layout.rooms) {
		const rw = room.maxX - room.minX;
		const rd = room.maxZ - room.minZ;
		const floor = new THREE.Mesh(new THREE.PlaneGeometry(rw + 0.3, rd + 0.3), roomCarpetMat);
		floor.rotation.x = -Math.PI / 2;
		floor.position.set(room.center.x, 0, room.center.z);
		floor.receiveShadow = true;
		group.add(floor);
	}

	// --- Walls + Architectural Baseboards + Top Aluminum Shadow Gap ---
	const boxGeo = new THREE.BoxGeometry(1, 1, 1);
	disposables.push(boxGeo);
	for (const w of layout.walls) {
		const isLintel = w.height < 1.5;
		const mesh = new THREE.Mesh(boxGeo, wallMat);
		mesh.scale.set(w.width, w.height, w.depth);
		mesh.position.set(
			w.cx,
			isLintel ? ROOM_CEILING_Y - w.height * 0.5 : w.height * 0.5,
			w.cz,
		);
		mesh.castShadow = true;
		mesh.receiveShadow = true;
		group.add(mesh);

		if (!isLintel) {
			// Charcoal cove baseboard
			const base = new THREE.Mesh(boxGeo, baseboardMat);
			base.scale.set(w.width + 0.025, 0.11, w.depth + 0.025);
			base.position.set(w.cx, 0.055, w.cz);
			group.add(base);

			// Recessed mid-wall chair rail / shadow seam for crisp Severance modular rhythm
			const seam = new THREE.Mesh(boxGeo, alumTrimMat);
			seam.scale.set(w.width + 0.014, 0.018, w.depth + 0.014);
			seam.position.set(w.cx, 2.38, w.cz);
			group.add(seam);

			// Vertical brushed aluminum panel reveals every 1.6m along longer walls
			const horizX = w.width > w.depth;
			const span = horizX ? w.width : w.depth;
			if (span > 2.2) {
				const count = Math.floor(span / 1.6);
				for (let k = 1; k < count; k++) {
					const offset = -span * 0.5 + (k * span) / count;
					const strip = new THREE.Mesh(boxGeo, alumTrimMat);
					if (horizX) {
						strip.scale.set(0.016, w.height - 0.12, w.depth + 0.012);
						strip.position.set(w.cx + offset, w.height * 0.5 + 0.05, w.cz);
					} else {
						strip.scale.set(w.width + 0.012, w.height - 0.12, 0.016);
						strip.position.set(w.cx, w.height * 0.5 + 0.05, w.cz + offset);
					}
					group.add(strip);
				}
			}
		}
	}

	// --- Luminous Grid Ceilings ---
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
		const backing = new THREE.Mesh(new THREE.PlaneGeometry(w + 0.5, d + 0.5), ceilingTileMat);
		backing.rotation.x = Math.PI / 2;
		backing.position.set((minX + maxX) * 0.5, cy + 0.02, (minZ + maxZ) * 0.5);
		group.add(backing);

		const nx = Math.max(1, Math.round(w / cellX));
		const nz = Math.max(1, Math.round(d / cellZ));
		const sx = w / nx;
		const sz = d / nz;
		const panelGeo = new THREE.PlaneGeometry(sx * 0.86, sz * 0.86);
		const frameGeo = new THREE.BoxGeometry(sx, 0.03, 0.045);
		const frameZGeo = new THREE.BoxGeometry(0.045, 0.03, sz);
		disposables.push(panelGeo, frameGeo, frameZGeo);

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
				dummy.position.set(px, cy - 0.008, pz);
				dummy.rotation.set(Math.PI / 2, 0, 0);
				dummy.updateMatrix();
				inst.setMatrixAt(idx, dummy.matrix);
			});
			inst.instanceMatrix.needsUpdate = true;
			group.add(inst);
		}
		// T-bar ribs along Z
		for (let ix = 0; ix <= nx; ix++) {
			const x = minX + ix * sx;
			const bar = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.04, d), alumTrimMat);
			bar.position.set(x, cy, (minZ + maxZ) * 0.5);
			group.add(bar);
		}
		// T-bar ribs along X
		for (let iz = 0; iz <= nz; iz++) {
			const z = minZ + iz * sz;
			const bar = new THREE.Mesh(new THREE.BoxGeometry(w, 0.04, 0.045), alumTrimMat);
			bar.position.set((minX + maxX) * 0.5, cy, z);
			group.add(bar);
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

	// --- Lobby Centerpieces: Lumon Elevator, Reception Desk, Sapphire Droplet, Live Fleet Board ---
	// Brushed stainless elevator doors behind player spawn (+Z wall)
	const elevGroup = new THREE.Group();
	elevGroup.position.set(0, 0, layout.lobby.maxZ - 0.08);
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
	const indGlow = new THREE.Mesh(
		new THREE.PlaneGeometry(0.28, 0.05),
		new THREE.MeshStandardMaterial({
			color: 0x5ef2c2,
			emissive: 0x5ef2c2,
			emissiveIntensity: 2.1,
		}),
	);
	indGlow.position.set(0, 2.74, -0.105);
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
				if (m.name.includes("CounterTop") || m.name.includes("ToeKick")) {
					m.material = walnutMat;
				}
			}
		});
		rd.position.set(
			layout.lobby.receptionDeskPos.x,
			0,
			layout.lobby.receptionDeskPos.z,
		);
		rd.rotation.y = Math.PI;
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

	// Lumon sapphire droplet sculpture on white plinth
	if (assets.models.lumonDrop) {
		const drop = assets.models.lumonDrop.scene.clone(true);
		drop.position.set(layout.lobby.dropletPos.x, 0, layout.lobby.dropletPos.z);
		group.add(drop);
	}

	// Brass "LUMON / PULSAR" wall lettering sign above corridor arch on lobby north wall
	const archCanvas = document.createElement("canvas");
	archCanvas.width = 1024;
	archCanvas.height = 192;
	const actx = archCanvas.getContext("2d")!;
	actx.fillStyle = "#0a221d";
	actx.fillRect(0, 0, 1024, 192);
	actx.strokeStyle = "#b89448";
	actx.lineWidth = 5;
	actx.strokeRect(10, 10, 1004, 172);
	actx.fillStyle = "#e7faf3";
	actx.font = '600 68px "Helvetica Neue", Helvetica, Arial, sans-serif';
	actx.textAlign = "center";
	actx.textBaseline = "middle";
	actx.fillText("MACRODATA REFINEMENT", 512, 82);
	actx.font = '500 22px "SF Mono", Menlo, monospace';
	actx.fillStyle = "#77d4b8";
	actx.fillText("PULSAR SEVERED FLOOR · DIVISION 04", 512, 144);
	const archTex = new THREE.CanvasTexture(archCanvas);
	archTex.colorSpace = THREE.SRGBColorSpace;
	const archSign = new THREE.Mesh(
		new THREE.BoxGeometry(3.2, 0.56, 0.08),
		[
			alumTrimMat,
			alumTrimMat,
			alumTrimMat,
			alumTrimMat,
			new THREE.MeshStandardMaterial({
				map: archTex,
				emissiveMap: archTex,
				emissive: 0xffffff,
				emissiveIntensity: 0.75,
				roughness: 0.25,
			}),
			alumTrimMat,
		],
	);
	// Position proud of north lobby wall & clear of wall seams/ceiling bars
	archSign.position.set(0, 3.02, layout.lobby.minZ + 0.16);
	group.add(archSign);

	// Reception Live Fleet Board (mounted on west lobby wall)
	const fbCanvas = document.createElement("canvas");
	fbCanvas.width = 1280;
	fbCanvas.height = 720;
	const fbCtx = fbCanvas.getContext("2d")!;
	const fbTex = new THREE.CanvasTexture(fbCanvas);
	fbTex.colorSpace = THREE.SRGBColorSpace;
	fbTex.anisotropy = 8;
	drawFleetBoard(fbCtx, fbCanvas.width, fbCanvas.height, layout, 0, 0);
	const fbFrame = new THREE.Mesh(new THREE.BoxGeometry(3.75, 2.15, 0.09), brassFrameMat);
	fbFrame.position.set(
		layout.lobby.fleetBoardPos.x,
		layout.lobby.fleetBoardPos.y,
		layout.lobby.fleetBoardPos.z,
	);
	fbFrame.rotation.y = layout.lobby.fleetBoardYaw;
	group.add(fbFrame);
	const fbScreen = new THREE.Mesh(
		new THREE.PlaneGeometry(3.55, 1.98),
		new THREE.MeshStandardMaterial({
			map: fbTex,
			emissiveMap: fbTex,
			emissive: 0xffffff,
			emissiveIntensity: 0.85,
			roughness: 0.16,
		}),
	);
	fbScreen.position.set(0, 0, 0.05);
	fbFrame.add(fbScreen);

	// Framed Severance paintings in rooms + 1 in lobby east wall
	const mountPainting = (
		pos: { x: number; y: number; z: number },
		yaw: number,
		texIndex: number,
		w: number,
		h: number,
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
		const art = new THREE.Mesh(new THREE.PlaneGeometry(w, h), artMat);
		art.position.z = 0.038;
		pGroup.add(art);
		// Classic brass gallery picture lamp bar above painting
		const lamp = new THREE.Mesh(new THREE.BoxGeometry(w * 0.45, 0.035, 0.16), brassFrameMat);
		lamp.position.set(0, h * 0.5 + 0.12, 0.10);
		pGroup.add(lamp);
		group.add(pGroup);
	};

	// Lobby hero painting on east wall opposite Fleet Board
	mountPainting({ x: layout.lobby.maxX - 0.06, y: 1.85, z: -0.2 }, -Math.PI / 2, 0, 2.8, 1.58);

	// Room paintings
	for (const room of layout.rooms) {
		for (const p of room.paintings) {
			mountPainting(p.pos, p.yaw, p.textureIndex, p.width, p.height);
		}
	}

	// --- Project Doors + Backlit Red/Green Overhead Door Signs + Corridor Alert Beacons ---
	const doors: DoorController[] = [];
	const alertLights: THREE.PointLight[] = [];

	for (const room of layout.rooms) {
		const d = room.door;
		const doorGroup = new THREE.Group();
		doorGroup.position.set(d.pos.x, 0, d.pos.z);
		doorGroup.rotation.y = d.yaw;

		const pivot = new THREE.Object3D();
		// Left hinge pivot offset inside frame
		pivot.position.set(-0.58, 0, 0);

		let readerLed = new THREE.MeshStandardMaterial({
			color: 0x1bf2a8,
			emissive: 0x1bf2a8,
			emissiveIntensity: 2.0,
		});

		if (assets.models.severanceDoor) {
			const cloned = assets.models.severanceDoor.scene.clone(true);
			// Separate door leaf onto pivot so it smoothly swings open into the room!
			const leafParts: THREE.Object3D[] = [];
			cloned.traverse((obj) => {
				if (
					obj.name.startsWith("DoorLeaf") ||
					obj.name.startsWith("Vision") ||
					obj.name.startsWith("Handle")
				) {
					leafParts.push(obj);
				}
				if (obj.name.startsWith("BadgeReaderLED") && (obj as THREE.Mesh).isMesh) {
					(obj as THREE.Mesh).material = readerLed;
				}
			});
			doorGroup.add(cloned);
			// Re-parent door leaf parts onto hinge pivot keeping local coords
			for (const part of leafParts) {
				part.position.x += 0.58;
				pivot.add(part);
			}
			doorGroup.add(pivot);
		}

		// Overhead backlit project lightbox sign mounted above doorway facing corridor
		const sCanvas = document.createElement("canvas");
		sCanvas.width = 768;
		sCanvas.height = 176;
		const sCtx = sCanvas.getContext("2d")!;
		drawDoorSign(sCtx, sCanvas.width, sCanvas.height, room.displayName, room.agentCount, room.alertCount);
		const sTex = new THREE.CanvasTexture(sCanvas);
		sTex.colorSpace = THREE.SRGBColorSpace;
		sTex.anisotropy = 8;

		const signMat = new THREE.MeshStandardMaterial({
			map: sTex,
			emissiveMap: sTex,
			emissive: 0xffffff,
			emissiveIntensity: room.hasAlert ? 1.75 : 0.95,
			roughness: 0.18,
		});
		const housing = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.42, 0.11), alumTrimMat);
		housing.position.set(0, 2.66, 0.08);
		doorGroup.add(housing);

		const signMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.66, 0.36), signMat);
		signMesh.position.set(0, 2.66, 0.14);
		doorGroup.add(signMesh);

		// Small cylindrical corridor warning beacon beside the door sign (glows crimson on alert!)
		const beaconBulb = new THREE.MeshStandardMaterial({
			color: room.hasAlert ? 0xff1e32 : 0x2c6b58,
			emissive: room.hasAlert ? 0xff1e32 : 0x164a3b,
			emissiveIntensity: room.hasAlert ? 3.2 : 0.3,
			roughness: 0.12,
		});
		const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.12, 16), beaconBulb);
		beacon.position.set(0, 2.91, 0.16);
		beacon.rotation.x = Math.PI / 2;
		doorGroup.add(beacon);

		// Real point light casting rich crimson bounce light onto the white corridor walls when alert is active!
		const beaconLight = new THREE.PointLight(0xff1026, room.hasAlert ? 14.0 : 0, 15.0, 1.6);
		beaconLight.visible = room.hasAlert;
		beaconLight.position.set(0, 2.65, 0.85);
		doorGroup.add(beaconLight);
		alertLights.push(beaconLight);

		group.add(doorGroup);
		doors.push({
			spec: d,
			pivot,
			openAmount: 0,
			targetOpen: 0,
			signMesh,
			signMat,
			signCanvas: sCanvas,
			signCtx: sCtx,
			signTex: sTex,
			beaconLight,
			beaconBulb,
			readerLed,
			lastAlert: room.hasAlert,
			lastCount: room.agentCount,
			lastAlertCount: room.alertCount,
			isAlert: room.hasAlert,
		});
	}

	const fleetBoard: FleetBoardController = {
		canvas: fbCanvas,
		ctx: fbCtx,
		tex: fbTex,
		update(nextLayout, totalAgents, totalMessages) {
			drawFleetBoard(fbCtx, fbCanvas.width, fbCanvas.height, nextLayout, totalAgents, totalMessages);
			fbTex.needsUpdate = true;
		},
	};

	const update = (
		dt: number,
		elapsed: number,
		playerPos: THREE.Vector3,
		rooms: RoomSpec[],
	) => {
		const roomMap = new Map(rooms.map((r) => [r.id, r]));
		const pulse = 0.5 + 0.5 * Math.sin(elapsed * 4.8);

		for (const dc of doors) {
			const room = roomMap.get(dc.spec.roomId);
			const agentCount = room?.agentCount ?? 0;
			const alertCount = room?.alertCount ?? 0;
			const isAlert = alertCount > 0;
			dc.isAlert = isAlert;

			if (
				dc.lastAlert !== isAlert ||
				dc.lastCount !== agentCount ||
				dc.lastAlertCount !== alertCount
			) {
				drawDoorSign(
					dc.signCtx,
					dc.signCanvas.width,
					dc.signCanvas.height,
					dc.spec.project,
					agentCount,
					alertCount,
				);
				dc.signTex.needsUpdate = true;
				dc.lastAlert = isAlert;
				dc.lastCount = agentCount;
				dc.lastAlertCount = alertCount;
			}

			if (isAlert) {
				dc.signMat.emissiveIntensity = 1.25 + pulse * 0.95;
				dc.beaconBulb.color.setHex(0xff1e32);
				dc.beaconBulb.emissive.setHex(0xff1e32);
				dc.beaconBulb.emissiveIntensity = 1.6 + pulse * 3.4;
				dc.beaconLight.intensity = 11.5 + pulse * 7.5;
				dc.beaconLight.visible = true;
				dc.readerLed.color.setHex(0xff2538);
				dc.readerLed.emissive.setHex(0xff2538);
				dc.readerLed.emissiveIntensity = 1.5 + pulse * 2.5;
			} else {
				dc.signMat.emissiveIntensity = 0.92;
				dc.beaconBulb.color.setHex(0x2c6b58);
				dc.beaconBulb.emissive.setHex(0x164a3b);
				dc.beaconBulb.emissiveIntensity = 0.35;
				dc.beaconLight.intensity = 0;
				dc.beaconLight.visible = false;
				dc.readerLed.color.setHex(0x1bf2a8);
				dc.readerLed.emissive.setHex(0x1bf2a8);
				dc.readerLed.emissiveIntensity = 1.8;
			}

			// Smooth automatic pneumatic door open when player approaches
			const dist = Math.hypot(playerPos.x - dc.spec.pos.x, playerPos.z - dc.spec.pos.z);
			dc.targetOpen = dist < 2.65 ? 1 : 0;
			dc.openAmount += (dc.targetOpen - dc.openAmount) * Math.min(1, dt * 6.5);
			// Swing inward into the project room
			dc.pivot.rotation.y = -dc.openAmount * 1.48;
		}
	};

	const dispose = () => {
		for (const d of disposables) d.dispose();
		for (const dc of doors) {
			dc.signTex.dispose();
			dc.signMat.dispose();
			dc.beaconBulb.dispose();
			dc.readerLed.dispose();
		}
		fbTex.dispose();
		archTex.dispose();
	};

	return { group, doors, fleetBoard, alertLights, update, dispose };
}
