import {
	BloomEffect,
	EdgeDetectionMode,
	EffectComposer,
	EffectPass,
	FXAAEffect,
	RenderPass,
	SMAAEffect,
	SMAAPreset,
	ToneMappingEffect,
	ToneMappingMode,
	VignetteEffect,
} from "postprocessing";
import { N8AOPostPass } from "n8ao";
import * as THREE from "three";
import type { BossFolderItem, HandoffLink, MeetingState, OfficeAgent, OfficeMessageEvent, WorkMediaItem } from "../../../src/shared/types.ts";
import type { WeaponKind } from "../../../src/shared/firing.ts";
import { buildAgentCharacters, type AgentCharacterSystem } from "./AgentCharacter.ts";
import { buildArchitecture, type OfficeArchitecture } from "./Architecture.ts";
import { loadOfficeAssets, type OfficeAssets } from "./AssetLoader.ts";
import {
	buildFloorLayout,
	findRoomContaining,
	floorSurfaceAt,
	isInsideBossOffice,
	isInsideCoffeeRoom,
	isInsideConferenceRoom,
	isInsideWeaponsRoom,
	isOccludedByWall,
	PLAYER_RADIUS,
	resolvePlayerCollision,
	slugifyProject,
	type FloorLayout,
	type Vec3,
} from "./FloorLayout.ts";
import { PlayerController, type FocusTarget } from "./PlayerController.ts";
import { buildPneumaticTubes, type PneumaticTubeSystem } from "./PneumaticTubes.ts";
import { SpatialAudio } from "./SpatialAudio.ts";
import { WeaponSystem } from "./Weapons.ts";
import { buildWorkstations, type WorkstationSystem } from "./Workstation.ts";

export interface EngineCallbacks {
	onLoadProgress: (pct: number, label: string) => void;
	onReady: () => void;
	onFocusChange: (target: FocusTarget) => void;
	onRoomChange: (roomLabel: string, hasAlert: boolean, roomId: string | null) => void;
	onPointerLockChange: (locked: boolean) => void;
	onCoffeeChatter?: (speakerId: string, line: string) => void;
	onTopologyChange?: (message: string) => void;
}

export interface EngineStats {
	fps: number;
	frameMs: number;
	dpr: number;
	cssWidth: number;
	cssHeight: number;
	bufferWidth: number;
	bufferHeight: number;
	drawCalls: number;
	triangles: number;
	rooms: number;
	agents: number;
}

export class OfficeEngine {
	readonly renderer: THREE.WebGLRenderer;
	readonly scene: THREE.Scene;
	readonly camera: THREE.PerspectiveCamera;
	readonly audio: SpatialAudio;
	readonly player: PlayerController;
	private composer: EffectComposer;
	private timer = new THREE.Timer();
	private assets: OfficeAssets | null = null;
	private layout: FloorLayout | null = null;
	private arch: OfficeArchitecture | null = null;
	private workstations: WorkstationSystem | null = null;
	private characters: AgentCharacterSystem | null = null;
	private tubes: PneumaticTubeSystem | null = null;
	private weapons: WeaponSystem;
	private dynamicKeyLights: THREE.DirectionalLight[] = [];
	private pooledFillLights: THREE.PointLight[] = [];
	private fillAnchors: Array<{
		x: number;
		y: number;
		z: number;
		color: number;
		intensity: number;
		distance: number;
		decay: number;
	}> = [];
	private agentsById = new Map<string, OfficeAgent>();
	private bossFolders: BossFolderItem[] = [];
	private handoffs: HandoffLink[] = [];
	private projectMedia: Record<string, WorkMediaItem[]> = {};
	private overviewActive = false;
	private meetingActive = false;
	private savedFirstPerson: { pos: THREE.Vector3; yaw: number; pitch: number } | null = null;
	private lastAgentStatus = new Map<string, string>();
	private deskOverrides: Record<string, string> = {};
	private knownRoomOrder: string[] = [];
	private hasLoadedWorld = false;
	private totalMessages = 0;
	private rafId = 0;
	private disposed = false;
	private started = false;
	private lastFocusKey = "";
	private lastRoomKey = "";
	private lastRoomStructureKey = "";
	private fpsSmooth = 60;
	private frameMsSmooth = 16.6;
	private frameCounter = 0;
	private lastDrawCalls = 0;
	private lastTriangles = 0;
	private readonly container: HTMLElement;
	private readonly callbacks: EngineCallbacks;
	private resizeObserver: ResizeObserver;
	private shadowUpdateTimer = 0;
	private bossDeskArrivedAt = new Map<string, number>();
	private coffeeBanterTimer = 6;
	private coffeeBanterIdx = 0;
	private coffeeReplyTimer = 0;
	private pendingCoffeeReply: { agentId: string; line: string } | null = null;
	private coffeeSocialTimer = 0;

	constructor(container: HTMLElement, callbacks: EngineCallbacks) {
		this.container = container;
		this.callbacks = callbacks;

		// Full native physical resolution — NEVER clamp devicePixelRatio!
		// `antialias: false` on WebGLRenderer because EffectComposer applies SMAA at native resolution.
		this.renderer = new THREE.WebGLRenderer({
			antialias: false,
			powerPreference: "high-performance",
			preserveDrawingBuffer: false,
		});
		this.renderer.setPixelRatio(window.devicePixelRatio);
		this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
		this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
		this.renderer.toneMappingExposure = 0.80;
		this.renderer.outputColorSpace = THREE.SRGBColorSpace;
		this.renderer.shadowMap.enabled = true;
		this.renderer.shadowMap.autoUpdate = false;
		this.renderer.shadowMap.type = THREE.PCFShadowMap;
		this.renderer.info.autoReset = false;
		this.renderer.domElement.className = "office-canvas";
		container.appendChild(this.renderer.domElement);

		this.scene = new THREE.Scene();
		this.scene.background = new THREE.Color(0xd9e1dd);
		// Subtle clinical interior air depth haze
		this.scene.fog = new THREE.FogExp2(0xd8e0dc, 0.011);

		const w = container.clientWidth || window.innerWidth;
		const h = container.clientHeight || window.innerHeight;
		this.camera = new THREE.PerspectiveCamera(62, w / h, 0.15, 120);
		this.scene.add(this.camera);

		this.audio = new SpatialAudio();
		this.weapons = new WeaponSystem(this.scene, this.camera);
		this.player = new PlayerController(
			this.camera,
			this.renderer.domElement,
			this.audio,
			(locked) => callbacks.onPointerLockChange(locked),
		);

		// Post-processing pipeline: multisampling: 0 prevents N8AO MSAA depth-buffer stalls.
		this.composer = new EffectComposer(this.renderer, {
			frameBufferType: THREE.HalfFloatType,
			multisampling: 0,
		});
		this.composer.addPass(new RenderPass(this.scene, this.camera));

		try {
			const n8aoPass = new N8AOPostPass(this.scene, this.camera, w, h);
			n8aoPass.configuration.aoRadius = 1.45;
			n8aoPass.configuration.distanceFalloff = 0.9;
			n8aoPass.configuration.intensity = 3.0;
			n8aoPass.configuration.halfRes = true; // Allowed by bar.md for AO
			n8aoPass.configuration.aoSamples = 8;
			n8aoPass.configuration.denoiseSamples = 4;
			n8aoPass.configuration.gammaCorrection = false;
			this.composer.addPass(n8aoPass);
		} catch (err) {
			console.warn("[office] N8AO disabled:", err);
		}

		const bloom = new BloomEffect({
			luminanceThreshold: 1.15,
			luminanceSmoothing: 0.22,
			intensity: 0.28,
			mipmapBlur: true,
		});
		const tone = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
		const vignette = new VignetteEffect({ offset: 0.28, darkness: 0.32 });
		// Tone-map first so edge detection operates on final display-range contrast,
		// then run SMAA (HIGH, COLOR) followed by FXAA to catch 1px thin-bar shimmer.
		this.composer.addPass(new EffectPass(this.camera, bloom, tone, vignette));
		this.composer.addPass(
			new EffectPass(
				this.camera,
				new SMAAEffect({
					preset: SMAAPreset.HIGH,
					edgeDetectionMode: EdgeDetectionMode.COLOR,
				}),
			),
		);
		this.composer.addPass(new EffectPass(this.camera, new FXAAEffect()));

		// Calibrated Severance fluorescent hemisphere fill + crisp directional key light
		const hemi = new THREE.HemisphereLight(0xeef6f3, 0x2a4538, 0.52);
		this.scene.add(hemi);

		const key1 = new THREE.DirectionalLight(0xf6fcf9, 1.15);
		key1.position.set(4, 14, 6);
		key1.castShadow = true;
		key1.shadow.mapSize.set(2048, 2048);
		key1.shadow.camera.near = 1;
		key1.shadow.camera.far = 42;
		const d = 18;
		key1.shadow.camera.left = -d;
		key1.shadow.camera.right = d;
		key1.shadow.camera.top = d;
		key1.shadow.camera.bottom = -d;
		key1.shadow.bias = -0.0005;
		key1.shadow.normalBias = 0.025;
		this.scene.add(key1);
		this.scene.add(key1.target);
		this.dynamicKeyLights.push(key1);

		const rim = new THREE.DirectionalLight(0xd9eee8, 0.42);
		rim.position.set(-10, 8, -14);
		this.scene.add(rim);

		// Lobby hero point fill (highlights sapphire droplet & reception desk)
		const lobbyFill = new THREE.PointLight(0xeef9f6, 11.5, 16, 1.5);
		lobbyFill.position.set(0, 3.05, 0.5);
		this.scene.add(lobbyFill);

		// Fixed pool of 4 room/corridor fill lights (always visible to prevent shader recompiles!)
		for (let i = 0; i < 4; i++) {
			const p = new THREE.PointLight(0xf3faf7, 0, 16, 1.35);
			p.visible = true;
			this.scene.add(p);
			this.pooledFillLights.push(p);
		}

		this.resizeObserver = new ResizeObserver(() => this.handleResize());
		this.resizeObserver.observe(container);
		window.addEventListener("resize", this.handleResize);
	}

	private handleResize = () => {
		if (this.disposed) return;
		const w = this.container.clientWidth || window.innerWidth;
		const h = this.container.clientHeight || window.innerHeight;
		if (w === 0 || h === 0) return;
		this.camera.aspect = w / h;
		this.camera.updateProjectionMatrix();
		if (this.overviewActive) this.positionOverviewCamera();
		this.renderer.setPixelRatio(window.devicePixelRatio);
		this.renderer.setSize(w, h);
		this.composer.setSize(w, h);
	};

	async loadAssets(): Promise<void> {
		this.assets = await loadOfficeAssets(this.renderer, (pct, label) => {
			this.callbacks.onLoadProgress(pct, label);
		});
		if (this.disposed) return;
		if (this.assets.envMap) {
			this.scene.environment = this.assets.envMap;
			this.scene.environmentIntensity = 0.42;
		}
		this.weapons.useAssets(this.assets);
	}

	async init(initialAgents: OfficeAgent[]): Promise<void> {
		await this.loadAssets();
		if (this.disposed) return;
		this.rebuildWorld(initialAgents);
		this.ensureStarted();
	}

	private ensureStarted(): void {
		if (this.started || this.disposed) return;
		this.started = true;
		this.callbacks.onReady();
		this.timer.connect(document);
		this.loop();
	}

	getFloorLayout(): FloorLayout | null {
		return this.layout;
	}

	private refreshSubagentHuddle(layout: FloorLayout, agents: OfficeAgent[], immediate = false): void {
		if (this.meetingActive) return;
		const lead = agents.find((a) => a.subagentsRunning > 0) ?? null;
		const laptopSeats = this.characters?.syncSubagentHuddle(lead, layout, false, immediate) ?? [];
		this.arch?.updateConferenceLaptops(laptopSeats);
		if (lead) {
			const subs = lead.subagents?.length
				? lead.subagents
				: Array.from({ length: lead.subagentsRunning }, (_, i) => ({
						id: `sub-${i}`,
						role: `Subagent ${i + 1}`,
						label: lead.activity ?? "Working on subtask",
						status: "running" as const,
					}));
			this.arch?.updateConferenceHuddle(lead.name, lead.project, subs);
			const taskLabel = (lead.activity || lead.project || "Active work").slice(0, 42).toUpperCase();
			this.arch?.updateConferenceDoorSign({
				subtitle: `${lead.name.toUpperCase()} + ${subs.length} · ${taskLabel}`,
				badge: "IN USE",
				active: true,
			});
		} else {
			this.arch?.updateConferenceBoard(null);
			this.arch?.updateConferenceDoorSign({
				subtitle: "OPEN · PRESS [M] IN ANY WING TO MEET",
				badge: "OPEN",
				active: false,
			});
		}
	}

	private syncRoomOrder(agents: OfficeAgent[]): void {
		if (agents.length === 0) return;
		const activeIds = new Set<string>();
		const added: string[] = [];
		for (const a of agents) {
			const id = slugifyProject(a.project?.trim() || "GENERAL");
			if (!activeIds.has(id)) {
				activeIds.add(id);
				if (!this.knownRoomOrder.includes(id)) added.push(id);
			}
		}
		this.knownRoomOrder = this.knownRoomOrder.filter((id) => activeIds.has(id));
		added.sort((a, b) => a.localeCompare(b));
		this.knownRoomOrder.push(...added);
	}

	private roomStructureKey(layout: FloorLayout): string {
		return layout.rooms
			.map(
				(r) =>
					`${r.id}:${r.side}:${r.desks.length}:${r.minX.toFixed(1)},${r.maxX.toFixed(1)},${r.minZ.toFixed(1)},${r.maxZ.toFixed(1)}`,
			)
			.join("|");
	}

	private applyCameraRangeForLayout(): void {
		const layout = this.layout;
		if (!layout) return;
		const b = layout.bounds;
		const worldSpan = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
		if (this.overviewActive) {
			this.camera.near = 1.0;
			this.camera.far = Math.max(260, worldSpan * 2.8);
			if (this.scene.fog instanceof THREE.FogExp2) this.scene.fog.density = 0;
			this.camera.updateProjectionMatrix();
			this.positionOverviewCamera();
		} else {
			this.camera.near = 0.15;
			this.camera.far = Math.max(120, worldSpan * 1.45);
			if (this.scene.fog instanceof THREE.FogExp2) {
				this.scene.fog.density = worldSpan > 70 ? 0.0065 : 0.011;
			}
			this.camera.updateProjectionMatrix();
		}
	}

	updateAgents(
		agents: OfficeAgent[],
		bossFolders?: BossFolderItem[],
		handoffs?: HandoffLink[],
		projectMedia?: Record<string, WorkMediaItem[]>,
		snapSeated = false,
	): void {
		const prevStatus = new Map(this.lastAgentStatus);
		this.agentsById = new Map(agents.map((a) => [a.id, a]));
		for (const a of agents) this.lastAgentStatus.set(a.id, a.status);
		if (bossFolders) {
			this.bossFolders = bossFolders.map((f) => ({ ...f }));
			this.arch?.updateBossFolders(this.bossFolders);
		}
		if (handoffs) {
			this.handoffs = handoffs;
			if (this.layout) this.tubes?.setHandoffLinks(handoffs, this.layout.desksByAgent);
		}
		if (projectMedia) {
			this.projectMedia = projectMedia;
			this.arch?.updateRoomWallArt(this.projectMedia);
		}
		if (!this.assets) return;
		if (!this.layout) {
			this.rebuildWorld(agents, snapSeated);
			this.ensureStarted();
			return;
		}
		this.syncRoomOrder(agents);
		const nextLayout = buildFloorLayout(agents, [], this.deskOverrides, this.knownRoomOrder);
		for (const [id, slot] of nextLayout.desksByAgent) {
			this.deskOverrides[id] = slot.key;
		}
		const structureKey = this.roomStructureKey(nextLayout);
		if (structureKey !== this.lastRoomStructureKey) {
			this.rebuildWorld(agents, snapSeated);
			return;
		}
		// Fast live update without tearing down the 3D scene
		this.layout = nextLayout;
		this.workstations?.desks.forEach((di) => {
			const updated = nextLayout.desksByKey.get(di.slot.key);
			if (updated) di.slot = updated;
		});
		this.characters?.syncAgents(agents, nextLayout.desksByAgent, nextLayout, false);
		// Automatically gather lead agent + active subagents on laptops in Conference Room when no manual meeting is active!
		this.refreshSubagentHuddle(nextLayout, agents, false);
		// Sprint agents back from Coffee Room / Boss's Office whenever they become busy or need attention;
		// deliver folder when busy -> idle while seated.
		if (!this.meetingActive) {
			for (const a of agents) {
				const old = prevStatus.get(a.id);
				const actor = this.characters?.getActor(a.id);
				const needsReturn = a.status === "busy" || a.status === "needs-you" || a.needsYou !== null;
				const awayInBreakOrBoss =
					actor?.locomotion === "coffee-social" ||
					actor?.locomotion === "walking-to-coffee" ||
					actor?.locomotion === "at-boss-desk" ||
					actor?.locomotion === "walking-to-boss";
				if (needsReturn && awayInBreakOrBoss) {
					if (actor.locomotion === "at-boss-desk" || actor.locomotion === "walking-to-boss") {
						this.bossFolders = this.bossFolders.filter((f) => f.agentId !== a.id);
						this.arch?.updateBossFolders(this.bossFolders);
					}
					this.characters?.startSprintBackToDesk(a.id, nextLayout);
				} else if (old === "busy" && a.status === "idle" && actor?.locomotion === "seated") {
					const slotIdx = this.bossFolders.find((f) => f.agentId === a.id)?.slotIndex ?? this.bossFolders.length % 6;
					this.characters?.startDeliverToBoss(a.id, nextLayout, slotIdx);
				}
			}
		}
		this.arch?.fleetBoard.update(nextLayout, agents.length, this.totalMessages);
	}

	removeAgentImmediately(agentId: string): void {
		this.characters?.removeActorImmediately(agentId);
	}

	engageAgent(agentId: string, durationSec = 14): void {
		this.characters?.engageAgent(agentId, durationSec);
	}

	setWeaponAiming(on: boolean): void {
		this.weapons.setAiming(on);
	}

	private rebuildWorld(agents: OfficeAgent[], snapSeated = false): void {
		if (!this.assets) return;
		const prevLayout = this.layout;
		const prevRoom = prevLayout ? findRoomContaining(prevLayout, this.player.pos.x, this.player.pos.z) : null;
		const prevInConf = prevLayout ? isInsideConferenceRoom(prevLayout, this.player.pos.x, this.player.pos.z) : false;
		const prevRoomDesks = prevLayout ? new Map(prevLayout.rooms.map((r) => [r.id, r.desks.length])) : null;
		const prevRoomNames = prevLayout ? new Map(prevLayout.rooms.map((r) => [r.id, r.displayName])) : null;
		const prevSnapshots = this.hasLoadedWorld && !snapSeated ? (this.characters?.exportSnapshots() ?? []) : [];
		if (this.arch) {
			this.scene.remove(this.arch.group);
			this.arch.dispose();
		}
		if (this.workstations) {
			this.scene.remove(this.workstations.group);
			this.workstations.dispose();
		}
		if (this.characters) {
			this.scene.remove(this.characters.group);
			this.characters.dispose();
		}
		if (this.tubes) {
			this.scene.remove(this.tubes.group);
			this.tubes.dispose();
		}

		this.agentsById = new Map(agents.map((a) => [a.id, a]));
		this.syncRoomOrder(agents);
		const layout = buildFloorLayout(agents, [], this.deskOverrides, this.knownRoomOrder);
		for (const [id, slot] of layout.desksByAgent) {
			this.deskOverrides[id] = slot.key;
		}
		this.layout = layout;
		this.lastRoomStructureKey = this.roomStructureKey(layout);

		const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
		this.arch = buildArchitecture(layout, this.assets, maxAniso);
		if (this.overviewActive) {
			this.arch.setCeilingsVisible(false);
		}
		this.scene.add(this.arch.group);

		// Record per-cluster room fill anchors and drive them through the 4 pooled PointLights
		this.fillAnchors = [];
		for (const room of layout.rooms) {
			const stride = room.clusterCenters.length > 9 ? 2 : 1;
			for (let ci = 0; ci < room.clusterCenters.length; ci += stride) {
				const cc = room.clusterCenters[ci]!;
				this.fillAnchors.push({
					x: cc.x,
					y: room.ceilingY - 0.35,
					z: cc.z,
					color: 0xf3faf7,
					intensity: room.clusterCenters.length > 1 ? 15.0 : 13.5,
					distance: room.clusterCenters.length > 1 ? 19.0 : 16.5,
					decay: 1.32,
				});
			}
		}
		this.fillAnchors.push({
			x: layout.bossOffice.center.x,
			y: layout.bossOffice.ceilingY - 0.35,
			z: layout.bossOffice.center.z,
			color: 0xfff4df,
			intensity: 12.5,
			distance: 14,
			decay: 1.35,
		});
		this.fillAnchors.push({
			x: layout.weaponsRoom.center.x,
			y: layout.weaponsRoom.ceilingY - 0.35,
			z: layout.weaponsRoom.center.z,
			color: 0xffe6cc,
			intensity: 13.5,
			distance: 14,
			decay: 1.35,
		});
		this.fillAnchors.push({
			x: layout.conferenceRoom.center.x,
			y: layout.conferenceRoom.ceilingY - 0.3,
			z: layout.conferenceRoom.center.z,
			color: 0xf3faf6,
			intensity: 15.0,
			distance: 18,
			decay: 1.25,
		});
		this.fillAnchors.push({
			x: layout.coffeeRoom.center.x,
			y: layout.coffeeRoom.ceilingY - 0.3,
			z: layout.coffeeRoom.center.z,
			color: 0xfff8ea,
			intensity: 13.5,
			distance: 15,
			decay: 1.3,
		});
		const corrLen = layout.corridor.maxZ - layout.corridor.minZ;
		const corrLights = Math.max(2, Math.ceil(corrLen / 6.5));
		for (let i = 0; i < corrLights; i++) {
			const cz = layout.corridor.maxZ - 2.8 - i * (corrLen / corrLights);
			this.fillAnchors.push({
				x: 0,
				y: layout.corridor.ceilingY - 0.25,
				z: cz,
				color: 0xf2f8fa,
				intensity: 5.4,
				distance: 10.5,
				decay: 1.6,
			});
		}
		this.assignPooledFillLights();
		this.renderer.shadowMap.needsUpdate = true;

		this.workstations = buildWorkstations(layout, this.assets, maxAniso);
		this.scene.add(this.workstations.group);

		this.characters = buildAgentCharacters(this.assets, maxAniso);
		this.characters.syncAgents(agents, layout.desksByAgent, layout, snapSeated || !this.hasLoadedWorld);
		this.scene.add(this.characters.group);

		if (prevSnapshots.length > 0) {
			this.characters.restoreSnapshots(prevSnapshots, layout);
		}

		// Populate initial subagent laptop huddle if any agent has active subagents
		this.refreshSubagentHuddle(layout, agents, !this.hasLoadedWorld);

		// Place any pre-existing delivered folders on the Boss's desk and position those idle agents there on initial load
		this.arch.updateBossFolders(this.bossFolders);
		if (!this.hasLoadedWorld) {
			for (const f of this.bossFolders) {
				if (!f.pickedUp) {
					this.characters.snapAtBossDesk(f.agentId, layout, f.slotIndex);
				}
			}
		}
		this.hasLoadedWorld = true;

		this.tubes = buildPneumaticTubes(layout, maxAniso);
		this.scene.add(this.tubes.group);
		if (this.handoffs.length > 0) {
			this.tubes.setHandoffLinks(this.handoffs, layout.desksByAgent);
		}

		// Preserve rack visibility for already picked-up weapons across layout rebuilds
		for (const k of this.weapons.getInventory()) {
			this.arch.setWeaponRackVisible(k, false);
		}

		if (Object.keys(this.projectMedia).length > 0) {
			this.arch.updateRoomWallArt(this.projectMedia);
		}

		this.arch.fleetBoard.update(layout, agents.length, this.totalMessages);
		this.applyCameraRangeForLayout();

		// Preserve safe player position across live topology changes & emit concise toast
		if (prevLayout && prevRoomDesks && prevRoomNames && this.callbacks.onTopologyChange) {
			const opened = layout.rooms.find((r) => !prevRoomDesks.has(r.id));
			const grown = layout.rooms.find((r) => {
				const oldN = prevRoomDesks.get(r.id);
				return oldN !== undefined && r.desks.length > oldN;
			});
			const closedId = [...prevRoomDesks.keys()].find((id) => !layout.rooms.some((r) => r.id === id));
			if (opened) {
				this.callbacks.onTopologyChange(`NEW WING OPENED: ${opened.displayName}`);
			} else if (grown) {
				this.callbacks.onTopologyChange(`${grown.displayName} WING EXPANDED TO ${grown.desks.length} DESKS`);
			} else if (closedId) {
				this.callbacks.onTopologyChange(`${prevRoomNames.get(closedId) ?? closedId.toUpperCase()} WING CLOSED`);
			}
		}

		if (prevLayout && !this.overviewActive) {
			if (prevRoom) {
				const nextRoom = layout.rooms.find((r) => r.id === prevRoom.id);
				if (nextRoom) {
					const dx = this.player.pos.x - prevRoom.door.pos.x;
					const dz = this.player.pos.z - prevRoom.door.pos.z;
					const clampedX = Math.max(nextRoom.minX + 0.65, Math.min(nextRoom.maxX - 0.65, nextRoom.door.pos.x + dx));
					const clampedZ = Math.max(nextRoom.minZ + 0.65, Math.min(nextRoom.maxZ - 0.65, nextRoom.door.pos.z + dz));
					const safe = resolvePlayerCollision({ x: clampedX, y: this.player.pos.y, z: clampedZ }, PLAYER_RADIUS, layout.colliders);
					this.player.pos.set(safe.x, safe.y, safe.z);
				} else {
					this.player.teleport(layout.lobby.spawnPos.x, layout.lobby.spawnPos.z, layout.lobby.spawnYaw, -0.04);
				}
			} else if (prevInConf) {
				const shiftZ = layout.conferenceRoom.center.z - prevLayout.conferenceRoom.center.z;
				const safe = resolvePlayerCollision(
					{ x: this.player.pos.x, y: this.player.pos.y, z: this.player.pos.z + shiftZ },
					PLAYER_RADIUS,
					layout.colliders,
				);
				this.player.pos.set(safe.x, safe.y, safe.z);
			} else {
				const safe = resolvePlayerCollision(this.player.pos, PLAYER_RADIUS, layout.colliders);
				this.player.pos.set(safe.x, safe.y, safe.z);
			}
		} else if (!prevLayout && this.player.pos.lengthSq() < 15 && this.player.pos.z === 3.4) {
			// On first spawn, put player in Reception facing droplet & main corridor
			this.player.teleport(layout.lobby.spawnPos.x, layout.lobby.spawnPos.z, layout.lobby.spawnYaw, -0.04);
		}
	}

	setTranscriptLines(agentId: string, lines: string[]): void {
		this.workstations?.setTranscriptLines(agentId, lines);
	}

	handleMessageEvent(msg: OfficeMessageEvent): void {
		this.totalMessages++;
		if (!this.layout || !this.tubes) return;
		const fromDesk = this.layout.desksByAgent.get(msg.fromId);
		const fromPos = fromDesk
			? fromDesk.tubeDropTop
			: { x: this.layout.lobby.receptionDeskPos.x, y: 1.15, z: this.layout.lobby.receptionDeskPos.z };
		const targets = msg.toIds.length > 0 ? msg.toIds : [...this.layout.desksByAgent.keys()].slice(0, 1);
		for (const tid of targets) {
			const toDesk = this.layout.desksByAgent.get(tid);
			if (!toDesk) continue;
			this.tubes.launchMessage({
				fromPos,
				toPos: toDesk.tubeDropTop,
				fromName: msg.fromName,
				toLabel: msg.toLabel || tid,
				body: msg.body,
				priority: msg.priority,
			});
			this.audio.playTubeWhoosh(fromPos);
		}
		this.arch?.fleetBoard.update(this.layout, this.agentsById.size, this.totalMessages);
	}

	teleportToLobby(): void {
		if (!this.layout) return;
		this.setOverviewMode(false);
		this.player.teleport(
			this.layout.lobby.spawnPos.x,
			this.layout.lobby.spawnPos.z,
			this.layout.lobby.spawnYaw,
			-0.04,
		);
	}

	teleportToRoom(roomId: string): void {
		const room = this.layout?.rooms.find((r) => r.id === roomId);
		if (!room) return;
		this.setOverviewMode(false);
		const yaw = Math.atan2(
			room.vantagePos.x - room.vantageLookAt.x,
			room.vantagePos.z - room.vantageLookAt.z,
		);
		this.player.teleport(room.vantagePos.x, room.vantagePos.z, yaw, -0.14);
	}

	teleportToAgent(agentId: string): void {
		const layout = this.layout;
		if (!layout) return;
		this.setOverviewMode(false);
		const actor = this.characters?.getActor(agentId);
		const slot = layout.desksByAgent.get(agentId);
		if (actor && actor.locomotion !== "seated") {
			const ax = actor.root.position.x;
			const az = actor.root.position.z;
			const px = ax + Math.sin(actor.currentYaw) * 1.65;
			const pz = az + Math.cos(actor.currentYaw) * 1.65;
			const lookYaw = Math.atan2(px - ax, pz - az);
			this.player.teleport(px, pz, lookYaw, -0.14);
			this.engageAgent(agentId, 18);
			return;
		}
		if (!slot) return;
		const standYaw = slot.facingYaw;
		this.player.teleport(slot.standPos.x, slot.standPos.z, standYaw, -0.18);
		this.engageAgent(agentId, 18);
	}

	teleportToBossOffice(): void {
		if (!this.layout) return;
		this.setOverviewMode(false);
		const b = this.layout.bossOffice;
		const yaw = Math.atan2(b.vantagePos.x - b.vantageLookAt.x, b.vantagePos.z - b.vantageLookAt.z);
		this.player.teleport(b.vantagePos.x, b.vantagePos.z, yaw, -0.14);
	}

	teleportToWeaponsRoom(): void {
		if (!this.layout) return;
		this.setOverviewMode(false);
		const wr = this.layout.weaponsRoom;
		const yaw = Math.atan2(wr.vantagePos.x - wr.vantageLookAt.x, wr.vantagePos.z - wr.vantageLookAt.z);
		this.player.teleport(wr.vantagePos.x, wr.vantagePos.z, yaw, -0.08);
	}

	teleportToConferenceRoom(): void {
		if (!this.layout) return;
		this.setOverviewMode(false);
		const c = this.layout.conferenceRoom;
		this.player.setExactCamera(
			new THREE.Vector3(c.vantagePos.x, 1.68, c.vantagePos.z),
			new THREE.Vector3(c.vantageLookAt.x, c.vantageLookAt.y, c.vantageLookAt.z),
		);
	}

	teleportToCoffeeRoom(): void {
		if (!this.layout) return;
		this.setOverviewMode(false);
		const cf = this.layout.coffeeRoom;
		this.player.setExactCamera(
			new THREE.Vector3(cf.vantagePos.x, 1.68, cf.vantagePos.z),
			new THREE.Vector3(cf.vantageLookAt.x, cf.vantageLookAt.y, cf.vantageLookAt.z),
		);
	}

	setCoffeeSpeaker(speakerId: string | null): void {
		this.characters?.setCoffeeSpeaker(speakerId);
	}

	/** Exact live 3D earshot calculation against the agent's current head position and walls. */
	getAgentEarshot(agentId: string): { dist: number; occluded: boolean; pos: Vec3 | null } {
		const pos = this.getAgentHeadPos(agentId);
		if (!pos || !this.layout) return { dist: Infinity, occluded: true, pos: null };
		const dist = Math.hypot(
			pos.x - this.player.pos.x,
			pos.y - this.player.pos.y,
			pos.z - this.player.pos.z,
		);
		const occluded = isOccludedByWall(this.layout, this.player.pos.x, this.player.pos.z, pos.x, pos.z);
		return { dist, occluded, pos };
	}

	private assignIdleAgentsToCoffee(): void {
		if (!this.layout || !this.characters || this.meetingActive) return;
		const usedSlots = new Set<number>();
		for (const a of this.agentsById.values()) {
			const actor = this.characters.getActor(a.id);
			if (actor && (actor.locomotion === "walking-to-coffee" || actor.locomotion === "coffee-social")) {
				if (actor.coffeeSlotIndex >= 0) usedSlots.add(actor.coffeeSlotIndex);
			}
		}
		const now = performance.now();
		for (const a of this.agentsById.values()) {
			if (a.status !== "idle" || a.subagentsRunning > 0 || a.needsYou !== null) {
				this.bossDeskArrivedAt.delete(a.id);
				continue;
			}
			const actor = this.characters.getActor(a.id);
			if (!actor) continue;
			if (
				actor.locomotion === "walking-to-coffee" ||
				actor.locomotion === "coffee-social" ||
				actor.locomotion === "walking-to-conference" ||
				actor.locomotion === "in-meeting" ||
				actor.locomotion === "walking-to-huddle" ||
				actor.locomotion === "subagent-huddle" ||
				actor.locomotion === "walking-to-boss" ||
				actor.locomotion === "leaving-to-elevator"
			) continue;
			if (actor.locomotion === "at-boss-desk") {
				const arrived = this.bossDeskArrivedAt.get(a.id) ?? now;
				if (!this.bossDeskArrivedAt.has(a.id)) this.bossDeskArrivedAt.set(a.id, arrived);
				if (now - arrived < 8000) continue;
			}
			if (usedSlots.size >= this.layout.coffeeRoom.socialSlots.length) break;
			let slotIdx = 0;
			while (usedSlots.has(slotIdx) && slotIdx < this.layout.coffeeRoom.socialSlots.length) slotIdx++;
			if (slotIdx < this.layout.coffeeRoom.socialSlots.length) {
				usedSlots.add(slotIdx);
				this.bossDeskArrivedAt.delete(a.id);
				this.characters.startGoToCoffee(a.id, this.layout, slotIdx);
			}
		}
	}

	setConferenceMeeting(meeting: MeetingState | null, prevParticipantIds: string[] = []): void {
		if (!this.layout) return;
		this.meetingActive = Boolean(meeting?.active);
		if (meeting?.active) {
			// Clear subagent huddle during formal project meeting and place laptops for participants
			this.characters?.syncSubagentHuddle(null, this.layout, true);
			this.arch?.updateConferenceBoard(meeting);
			this.arch?.updateConferenceLaptops(
				meeting.participantIds.slice(0, 6).map((id, i) => ({
					seatIndex: i,
					label: this.agentsById.get(id)?.name ?? id,
					colorHex: 0x5ef2c2,
				})),
			);
			this.characters?.moveToConferenceSeats(meeting.participantIds, this.layout);
			this.characters?.setMeetingSpeaker(
				meeting.speakingAgentId,
				meeting.interruptedByOperator,
			);
			this.arch?.setConferenceSpeakerState(
				meeting.interruptedByOperator ? "operator" : meeting.speakingAgentId ? "agent" : "idle",
			);
			this.arch?.updateConferenceDoorSign({
				subtitle: `${meeting.projectName.toUpperCase()} (${meeting.participantIds.length}) · ${meeting.agenda.slice(0, 30).toUpperCase()}`,
				badge: "MEETING",
				active: true,
			});
		} else {
			this.characters?.returnFromConference(prevParticipantIds, this.layout);
			this.arch?.setConferenceSpeakerState("idle");
			// Restore subagent huddle (laptops + whiteboard) if any agent has active subagents!
			this.refreshSubagentHuddle(this.layout, [...this.agentsById.values()], false);
		}
	}

	setMeetingSpeaker(speakerId: string | null, lookAtPlayer: boolean): void {
		this.characters?.setMeetingSpeaker(speakerId, lookAtPlayer);
		this.arch?.setConferenceSpeakerState(lookAtPlayer ? "operator" : speakerId ? "agent" : "idle");
	}

	private positionOverviewCamera(): void {
		if (!this.layout) return;
		const b = this.layout.bounds;
		const cx = (b.minX + b.maxX) * 0.5;
		const cz = (b.minZ + b.maxZ) * 0.5;
		const spanX = Math.max(12, b.maxX - b.minX);
		const spanZ = Math.max(18, b.maxZ - b.minZ);
		const vFov = THREE.MathUtils.degToRad(this.camera.fov);
		const aspect = Math.max(1.0, this.camera.aspect);
		const hFov = 2 * Math.atan(Math.tan(vFov * 0.5) * aspect);
		// Align long Z corridor across the wide horizontal viewport axis for minimal wasted space
		const dHoriz = (spanZ * 0.53) / Math.tan(hFov * 0.5);
		const dVert = (spanX * 0.58) / Math.tan(vFov * 0.5);
		const dist = Math.max(18, dHoriz, dVert);
		this.player.setExactCamera(
			new THREE.Vector3(cx + dist * 0.42, dist * 0.9, cz + dist * 0.08),
			new THREE.Vector3(cx, 0.5, cz),
		);
	}

	setOverviewMode(on: boolean): void {
		if (!this.layout || on === this.overviewActive) return;
		this.overviewActive = on;
		if (on) {
			this.savedFirstPerson = {
				pos: this.player.pos.clone(),
				yaw: this.player.yaw,
				pitch: this.player.pitch,
			};
			this.arch?.setCeilingsVisible(false);
			this.player.setEnabled(false);
			if (this.scene.background instanceof THREE.Color) this.scene.background.setHex(0x111d1b);
			this.camera.fov = 44;
			this.applyCameraRangeForLayout();
		} else {
			this.arch?.setCeilingsVisible(true);
			this.player.setEnabled(true);
			if (this.scene.background instanceof THREE.Color) this.scene.background.setHex(0xd9e1dd);
			this.camera.fov = 62;
			this.applyCameraRangeForLayout();
			if (this.savedFirstPerson) {
				this.player.teleport(
					this.savedFirstPerson.pos.x,
					this.savedFirstPerson.pos.z,
					this.savedFirstPerson.yaw,
					this.savedFirstPerson.pitch,
				);
				this.savedFirstPerson = null;
			}
		}
	}

	isOverviewMode(): boolean {
		return this.overviewActive;
	}

	pickupWeapon(kind: WeaponKind): void {
		this.audio.unlock();
		this.weapons.pickup(kind);
		this.arch?.setWeaponRackVisible(kind, false);
		this.audio.playWeaponPickup();
	}

	equipWeapon(kind: WeaponKind | null): void {
		this.weapons.equip(kind);
		if (kind) this.arch?.setWeaponRackVisible(kind, false);
	}

	getWeaponState(): { equipped: WeaponKind | null; inventory: WeaponKind[] } {
		return {
			equipped: this.weapons.getEquipped(),
			inventory: this.weapons.getInventory(),
		};
	}

	playSeveranceEffect(agentId: string): void {
		const head = this.getAgentHeadPos(agentId);
		if (!head) return;
		this.weapons.spawnSeveranceBurst(new THREE.Vector3(head.x, head.y, head.z));
		this.audio.playSeveranceChime(head);
	}

	useWeapon(
		onHitAgent: (agentId: string, weapon: WeaponKind) => void,
		onConfirmHit?: (agentId: string, weapon: WeaponKind) => void,
	): boolean {
		const eq = this.weapons.getEquipped();
		if (!eq) return false;
		if (!this.weapons.triggerAttack()) return false;
		this.audio.unlock();
		this.audio.playWeaponSwing(eq);

		// Visceral camera recoil kick per weapon
		if (eq === "gun") this.player.addCameraKick(0.055, (Math.random() - 0.5) * 0.025);
		else if (eq === "bat") this.player.addCameraKick(0.022, -0.045);
		else this.player.addCameraKick(0.018, (Math.random() - 0.5) * 0.022);

		// Hit check against nearest aimed agent (short melee arc for bat/saw, tight ADS ray cone for gun)
		const maxDist = eq === "gun" ? 16.0 : 3.0;
		const minDot = eq === "gun" ? (this.weapons.isAiming() ? 0.965 : 0.93) : 0.72;
		const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
		let bestId: string | null = null;
		let bestDist = Infinity;

		for (const ap of this.getAgentPositions()) {
			if (ap.locomotion === "dying") continue;
			const head = this.getAgentHeadPos(ap.agentId) ?? { x: ap.x, y: 1.3, z: ap.z };
			const delta = new THREE.Vector3(
				head.x - this.player.pos.x,
				head.y - this.player.pos.y,
				head.z - this.player.pos.z,
			);
			const dist = delta.length();
			if (dist > maxDist) continue;
			const dot = fwd.dot(delta.normalize());
			if (dot < minDot) continue;
			if (dist < bestDist) {
				bestDist = dist;
				bestId = ap.agentId;
			}
		}

		if (eq === "gun") {
			const muzzleWorld = this.weapons.getMuzzleWorldPos();
			const endWorld = bestId
				? (() => {
						const h = this.getAgentHeadPos(bestId);
						return h ? new THREE.Vector3(h.x, h.y, h.z) : muzzleWorld.clone().addScaledVector(fwd, 12);
					})()
				: muzzleWorld.clone().addScaledVector(fwd, 14);
			this.weapons.spawnShotTracer(muzzleWorld, endWorld);
		}

		if (bestId) {
			const hitPos = this.getAgentHeadPos(bestId) ?? { x: this.player.pos.x, y: 1.3, z: this.player.pos.z };
			this.weapons.spawnImpactSparks(new THREE.Vector3(hitPos.x, hitPos.y - 0.15, hitPos.z));
			this.audio.playWeaponHit(eq, hitPos);
			onConfirmHit?.(bestId, eq);
			const started = this.characters?.triggerHitReaction(bestId, eq, this.player.pos, () => {
				this.playSeveranceEffect(bestId!);
				this.removeAgentImmediately(bestId!);
				onHitAgent(bestId!, eq);
			});
			if (!started) {
				this.playSeveranceEffect(bestId);
				this.removeAgentImmediately(bestId);
				onHitAgent(bestId, eq);
			}
		}
		return true;
	}

	triggerDeliverFolder(agentId: string, snapMidway?: number): void {
		if (!this.layout) return;
		const slotIdx = this.bossFolders.length % this.layout.bossOffice.folderSlots.length;
		if (snapMidway !== undefined) {
			this.characters?.snapToBossWalkMidway(agentId, this.layout, snapMidway, "walking-to-boss");
		} else {
			this.characters?.startDeliverToBoss(agentId, this.layout, slotIdx);
		}
	}

	triggerSprintBack(agentId: string, snapMidway?: number): void {
		if (!this.layout) return;
		this.bossFolders = this.bossFolders.filter((f) => f.agentId !== agentId);
		this.arch?.updateBossFolders(this.bossFolders);
		if (snapMidway !== undefined) {
			this.characters?.snapToBossWalkMidway(agentId, this.layout, snapMidway, "sprinting-back");
		} else {
			this.characters?.startSprintBackToDesk(agentId, this.layout);
		}
	}

	getAgentPositions(): Array<{ agentId: string; x: number; z: number; locomotion: string }> {
		return this.characters?.getAllPositions() ?? [];
	}

	getAgentHeadPos(agentId: string): { x: number; y: number; z: number } | null {
		const actor = this.characters?.getActor(agentId);
		if (actor) return { x: actor.headPos.x, y: actor.headPos.y, z: actor.headPos.z };
		const slot = this.layout?.desksByAgent.get(agentId);
		return slot ? { x: slot.seatPos.x, y: 1.32, z: slot.seatPos.z } : null;
	}

	private assignPooledFillLights(): void {
		const nearest = this.fillAnchors
			.map((a) => ({
				a,
				d: Math.hypot(a.x - this.player.pos.x, a.z - this.player.pos.z),
			}))
			.sort((x, y) => x.d - y.d);
		for (let i = 0; i < this.pooledFillLights.length; i++) {
			const light = this.pooledFillLights[i]!;
			const item = nearest[i];
			if (item && item.d < 26) {
				light.position.set(item.a.x, item.a.y, item.a.z);
				light.color.setHex(item.a.color);
				light.intensity = item.a.intensity;
				light.distance = item.a.distance;
				light.decay = item.a.decay;
			} else {
				light.intensity = 0;
			}
		}
	}

	getStats(): EngineStats {
		const canvas = this.renderer.domElement;
		return {
			fps: Math.round(this.fpsSmooth),
			frameMs: Number(this.frameMsSmooth.toFixed(2)),
			dpr: this.renderer.getPixelRatio(),
			cssWidth: canvas.clientWidth,
			cssHeight: canvas.clientHeight,
			bufferWidth: canvas.width,
			bufferHeight: canvas.height,
			drawCalls: this.lastDrawCalls,
			triangles: this.lastTriangles,
			rooms: this.layout?.rooms.length ?? 0,
			agents: this.agentsById.size,
		};
	}

	private loop = () => {
		if (this.disposed) return;
		this.rafId = requestAnimationFrame(this.loop);
		this.timer.update();
		const rawDt = this.timer.getDelta();
		const dt = Math.min(0.05, Math.max(0.001, rawDt));
		const elapsed = this.timer.getElapsed();

		if (rawDt > 0.0001) {
			const instMs = rawDt * 1000;
			this.frameMsSmooth += (instMs - this.frameMsSmooth) * 0.08;
			this.fpsSmooth += (1000 / instMs - this.fpsSmooth) * 0.08;
		}

		if (this.layout) {
			if (!this.overviewActive) {
				this.player.update(dt, this.layout);
				const targetFov = this.weapons.isAiming() && this.weapons.getEquipped() === "gun" ? 50 : 62;
				if (Math.abs(this.camera.fov - targetFov) > 0.05) {
					this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 12);
					this.camera.updateProjectionMatrix();
				}
			}
			this.weapons.update(dt, elapsed, this.overviewActive ? 0 : this.player.getSpeed());
			const allAgentPos = this.characters?.getAllPositions() ?? [];
			this.arch?.update(dt, elapsed, this.player.pos, this.layout.rooms);
			this.workstations?.update(dt, elapsed, this.agentsById, this.player.pos);
			this.characters?.update(
				dt,
				elapsed,
				this.player.pos,
				this.agentsById,
				(id) => this.audio.getSpeakingAmplitude(id),
				(id, pos, dist) => this.audio.playKeystroke(id, pos, dist),
				(agentId, slotIndex) => {
					const agent = this.agentsById.get(agentId);
					if (agent && this.layout) {
						this.bossDeskArrivedAt.set(agentId, performance.now());
						this.bossFolders = this.bossFolders.filter((f) => f.agentId !== agentId);
						this.bossFolders.push({
							agentId,
							agentName: agent.name,
							project: agent.project,
							summary: agent.workBoard?.summary ?? agent.activity ?? "Completed task",
							category: agent.workBoard?.category ?? "general",
							deliveredAt: Date.now(),
							slotIndex,
							pickedUp: false,
						});
						this.arch?.updateBossFolders(this.bossFolders);
						this.audio.playFolderDrop(this.layout.bossOffice.deskPos);
					}
				},
				() => {
					// Returned to desk & sat back down
				},
				(id, pos, sprinting, dist) => {
					if (this.layout) {
						this.audio.playAgentFootstep(id, pos, floorSurfaceAt(this.layout, pos.x, pos.z), sprinting, dist);
					}
				},
				this.overviewActive,
			);
			if (this.characters) {
				this.workstations?.syncChairYaws(this.characters.getSeatedChairYaws());
			}
			this.tubes?.update(dt);

			// Update shadow-casting key light target and reassign the 4 pooled fill lights
			this.shadowUpdateTimer += dt;
			if (this.shadowUpdateTimer > 0.25) {
				this.shadowUpdateTimer = 0;
				if (this.dynamicKeyLights[0]) {
					const k = this.dynamicKeyLights[0];
					const sx = Math.round(this.player.pos.x / 2) * 2;
					const sz = Math.round(this.player.pos.z / 2) * 2;
					k.target.position.set(sx, 0, sz);
					k.position.set(sx + 4, 14, sz + 6);
				}
				this.assignPooledFillLights();
			}

			// Periodically route idle agents to the Coffee Room & schedule proximity-only banter
			this.coffeeSocialTimer += dt;
			if (this.coffeeSocialTimer > 2.0) {
				this.coffeeSocialTimer = 0;
				this.assignIdleAgentsToCoffee();
			}
			if (!this.meetingActive && this.callbacks.onCoffeeChatter) {
				const cf = this.layout.coffeeRoom;
				const playerDistCoffee = Math.hypot(this.player.pos.x - cf.center.x, this.player.pos.z - cf.center.z);
				const nearCoffee = isInsideCoffeeRoom(this.layout, this.player.pos.x, this.player.pos.z) || playerDistCoffee <= 6.5;
				if (this.pendingCoffeeReply) {
					this.coffeeReplyTimer -= dt;
					if (this.coffeeReplyTimer <= 0) {
						const rep = this.pendingCoffeeReply;
						this.pendingCoffeeReply = null;
						if (nearCoffee) this.callbacks.onCoffeeChatter(rep.agentId, rep.line);
					}
				} else {
					this.coffeeBanterTimer -= dt;
					if (this.coffeeBanterTimer <= 0) {
						this.coffeeBanterTimer = 9 + Math.random() * 5;
						if (nearCoffee) {
							const social = this.characters?.getCoffeeSocialAgents() ?? [];
							if (social.length >= 2) {
								const pairs: Array<[string, string]> = [
									["Espresso's strong today. Almost masks the latency spike.", "At least the linter finally stopped complaining."],
									["Did you hear the pneumatic tube? Another handoff.", "Better than a three-hour merge conflict."],
									["My typecheck passed on the first try today.", "Quiet. You'll jinx the CI runner."],
									["That hallway feels longer every sprint.", "At least they took all the doors off."],
								];
								const speaker = social[this.coffeeBanterIdx % social.length]!;
								const peer = social.find((s) => s.agentId !== speaker.agentId && s.tableIndex === speaker.tableIndex)
									?? social.find((s) => s.agentId !== speaker.agentId);
								const [line1, line2] = pairs[this.coffeeBanterIdx % pairs.length]!;
								this.coffeeBanterIdx++;
								this.callbacks.onCoffeeChatter(speaker.agentId, line1);
								if (peer) {
									this.pendingCoffeeReply = { agentId: peer.agentId, line: line2 };
									this.coffeeReplyTimer = 2.6;
								}
							}
						}
					}
				}
			}

			// Update per-agent LIVE 3D audio position and wall occlusion only within earshot (<=24m)
			for (const id of this.agentsById.keys()) {
				const head = this.getAgentHeadPos(id);
				if (!head) continue;
				const dAudio = Math.hypot(head.x - this.player.pos.x, head.z - this.player.pos.z);
				if (dAudio > 24 && this.audio.getSpeakingAmplitude(id) <= 0.02) continue;
				this.audio.updateAgentPosition(id, head);
				const occ = isOccludedByWall(
					this.layout,
					this.player.pos.x,
					this.player.pos.z,
					head.x,
					head.z,
				);
				this.audio.setOcclusion(id, occ);
			}

			// Contextual focus reticle target (agents, empty desks, folders, weapon pickups & manager PC!)
			const focus = this.player.findFocusTarget(this.layout, this.bossFolders, allAgentPos);
			const fKey = `${focus.kind}:${focus.deskKey}:${focus.agentId}:${focus.weaponKind ?? ""}`;
			if (fKey !== this.lastFocusKey) {
				this.lastFocusKey = fKey;
				this.workstations?.setHoveredDesk(focus.deskKey);
				this.callbacks.onFocusChange(focus);
			}

			// Room label badge
			const inBoss = isInsideBossOffice(this.layout, this.player.pos.x, this.player.pos.z);
			const inWeapons = isInsideWeaponsRoom(this.layout, this.player.pos.x, this.player.pos.z);
			const inConf = isInsideConferenceRoom(this.layout, this.player.pos.x, this.player.pos.z);
			const inCoffee = isInsideCoffeeRoom(this.layout, this.player.pos.x, this.player.pos.z);
			const room = findRoomContaining(this.layout, this.player.pos.x, this.player.pos.z);
			const label = this.overviewActive
				? "FLOOR OVERVIEW (CUTAWAY)"
				: inBoss
					? "BOSS'S OFFICE"
					: inWeapons
						? "WEAPONS ROOM"
						: inConf
							? "CONFERENCE ROOM"
							: inCoffee
								? "COFFEE ROOM"
								: room
									? `${room.displayName} WING`
									: this.player.pos.z > this.layout.lobby.minZ
										? "RECEPTION LOBBY"
										: "MAIN CORRIDOR";
			const rKey = `${this.overviewActive ? "ov" : inBoss ? "boss" : inWeapons ? "weapons" : inConf ? "conf" : inCoffee ? "coffee" : room?.id ?? "hall"}:${room?.hasAlert ? 1 : 0}`;
			if (rKey !== this.lastRoomKey) {
				this.lastRoomKey = rKey;
				this.callbacks.onRoomChange(label, Boolean(room?.hasAlert), room?.id ?? null);
			}
		}

		// Throttle shadow-map rendering to 30 Hz and measure accurate full-frame draw stats
		this.frameCounter++;
		if ((this.frameCounter & 1) === 0) {
			this.renderer.shadowMap.needsUpdate = true;
		}
		this.renderer.info.reset();
		this.composer.render(dt);
		this.lastDrawCalls = this.renderer.info.render.calls;
		this.lastTriangles = this.renderer.info.render.triangles;
	};

	dispose(): void {
		this.disposed = true;
		cancelAnimationFrame(this.rafId);
		window.removeEventListener("resize", this.handleResize);
		this.resizeObserver.disconnect();
		this.timer.dispose();
		this.player.dispose();
		this.audio.dispose();
		this.arch?.dispose();
		this.workstations?.dispose();
		this.characters?.dispose();
		this.tubes?.dispose();
		this.weapons.dispose();
		this.composer.dispose();
		this.renderer.dispose();
		this.renderer.domElement.remove();
	}
}
