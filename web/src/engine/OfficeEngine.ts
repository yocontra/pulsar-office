import {
	BloomEffect,
	EdgeDetectionMode,
	EffectComposer,
	EffectPass,
	RenderPass,
	SMAAEffect,
	SMAAPreset,
	ToneMappingEffect,
	ToneMappingMode,
	VignetteEffect,
} from "postprocessing";
import type { RagdollHitZone } from "./RagdollPhysics.ts";
import { N8AOPostPass } from "n8ao";
import * as THREE from "three";
import type {
	BossFolderItem,
	ConferenceScreenContent,
	HandoffLink,
	MeetingState,
	OfficeAgent,
	OfficeHumanPeer,
	OfficeMessageEvent,
	WorkMediaItem,
} from "../../../src/shared/types.ts";
import type { WeaponKind } from "../../../src/shared/firing.ts";
import { buildAgentCharacters, type AgentCharacterSystem } from "./AgentCharacter.ts";
import { buildArchitecture, type OfficeArchitecture } from "./Architecture.ts";
import { loadOfficeAssets, type OfficeAssets } from "./AssetLoader.ts";
import { LoadTracker } from "./LoadProgress.ts";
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
	type Vec3, type AABB, PLAYER_EYE_HEIGHT } from "./FloorLayout.ts";
import { buildGiScene, type LightLens, type GiScene } from "./gi/GiScene.ts";
import { GlobalIllumination, installGiMaterials, type OccluderBox } from "./gi/GlobalIllumination.ts";
import { type PropImpact, type PropPhysics, buildPropPhysics } from "./props/PropPhysics.ts";
import { type SetDressing, buildSetDressing } from "./props/SetDressing.ts";
import { LOBBY_BENCH } from "./props/PropPlan.ts";
import { FilmContrastEffect } from "./FilmContrastEffect.ts";
import { breakerPosition, buildMainBreaker, outageRemark, readOutages, TRIP_AFTER, writeOutages, type MainBreaker, type OutageRow } from "./MainBreaker.ts";
import { QUALITY_STEPS, QualityGovernor, START_STEP } from "./QualityGovernor.ts";
import { RoomCulling } from "./RoomCulling.ts";
import { Rubble } from "./props/Rubble.ts";
import { WALL_DUST, WallBreaker } from "./WallBreaker.ts";
import type { Breach, Wall } from "./WallDamage.ts";
import type { WallParts } from "./WallView.ts";
import { PowerGrid, type PowerEvent } from "./gi/PowerGrid.ts";
import { MultiplayerPeerSystem } from "./MultiplayerPeers.ts";
import { PlayerController, type FocusTarget } from "./PlayerController.ts";
import { Breakables, type BreakPart, instanceParts } from "./props/Breakables.ts";
import { buildSolidWorld, type SolidWorld } from "./SolidMap.ts";
import { Ceilings } from "./props/Ceilings.ts";
import { Heavies } from "./props/Heavies.ts";
import { HeavyLedger } from "./props/HeavyRules.ts";
import { Wrecks } from "./props/Wrecks.ts";
import { buildPneumaticTubes, type PneumaticTubeSystem } from "./PneumaticTubes.ts";
import { SpatialAudio, type AudioZone } from "./SpatialAudio.ts";
import { WeaponOverlayPass } from "./WeaponOverlayPass.ts";
import { WeaponSystem } from "./Weapons.ts";
import { buildWorkstations, type WorkstationSystem } from "./Workstation.ts";

export interface EngineCallbacks {
	onLoadProgress: (pct: number, label: string, detail?: string) => void;
	onReady: () => void;
	onFocusChange: (target: FocusTarget) => void;
	onRoomChange: (roomLabel: string, hasAlert: boolean, roomId: string | null) => void;
	onPointerLockChange: (locked: boolean) => void;
	onCoffeeChatter?: (speakerId: string, line: string) => void;
	onHuddleChatter?: (info: {
		speakerId: string;
		speakerName: string;
		voiceId: string;
		voiceRate: number;
		voicePitch: number;
		pos: Vec3;
		line: string;
	}) => void;
	onTopologyChange?: (message: string) => void;
	onPowerEvent?: (kind: PowerEvent["type"]) => void;
	/** The old wiring gave up: too many lamps were shot out. */
	onBreakerTrip?: () => void;
	onOutageLogged?: (row: OutageRow) => void;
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
	geometries: number;
	textures: number;
	programs: number;
	rooms: number;
	agents: number;
}

const PROP_SOUND: Partial<Record<PropImpact["kind"], "ceramic" | "paper" | "metal">> = {
	mug: "ceramic", shard: "ceramic", paper: "paper", leaf: "paper", bin: "metal", stool: "metal", stapler: "metal", casing: "metal",
};
const propSound = (e: PropImpact) => e.sound ?? PROP_SOUND[e.kind] ?? "plastic";

/** Incident light (see `GlobalIllumination.meter`) that needs no correction: the corridor. */
const METER_REFERENCE = 1.8;
/** Exposure for the traced lighting with every panel lit. */
const BASE_EXPOSURE = 1.18;

type DrawItem = { id: number; z: number; groupOrder: number; renderOrder: number; geometry: THREE.BufferGeometry; object: THREE.Object3D };

/** Walls, floors and ceilings: their centre says little about their distance, and nearly everything stands in front of them. */
function isShell(o: DrawItem): boolean {
	const sphere = (o.object as THREE.InstancedMesh).boundingSphere ?? o.geometry.boundingSphere;
	return sphere !== null && sphere !== undefined && sphere.radius > 4;
}

/**
 * Draw order by distance. The default order groups by material first, so rooms behind a wall were shaded in full before
 * the wall covered them. One pixel costs far more here than a change of material.
 */
function nearFirst(a: DrawItem, b: DrawItem): number {
	return a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || Number(isShell(a)) - Number(isShell(b)) || a.z - b.z || a.id - b.id;
}

function isMobileDevice(): boolean {
	if (typeof navigator === "undefined") return false;
	const ua = navigator.userAgent || "";
	return /iPhone|iPad|iPod|Android/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function isWebKitBrowser(): boolean {
	if (typeof navigator === "undefined") return false;
	const ua = navigator.userAgent || "";
	return /AppleWebKit/.test(ua) && !/Chrome|Chromium/.test(ua);
}

export class OfficeEngine {
	readonly renderer: THREE.WebGLRenderer;
	readonly scene: THREE.Scene;
	readonly camera: THREE.PerspectiveCamera;
	readonly audio: SpatialAudio;
	readonly player: PlayerController;
	private readonly mobile = isMobileDevice();
	private readonly webKit = isWebKitBrowser();
	private contextLost = false;
	private composer: EffectComposer;
	private timer = new THREE.Timer();
	private assets: OfficeAssets | null = null;
	private layout: FloorLayout | null = null;
	private arch: OfficeArchitecture | null = null;
	private workstations: WorkstationSystem | null = null;
	private characters: AgentCharacterSystem | null = null;
	private tubes: PneumaticTubeSystem | null = null;
	private peerSystem: MultiplayerPeerSystem | null = null;
	private weapons: WeaponSystem;
	/** Path-traced lighting. Null on GPUs without float render targets, which keep the simple light rig. */
	private gi: GlobalIllumination | null = null;
	private giWarmup = 0;
	private readyBy: number | null = null;
	private readonly look = { exposure: BASE_EXPOSURE };
	private contrastEffect: FilmContrastEffect | null = null;
	private power: PowerGrid | null = null;
	private dressing: SetDressing | null = null;
	private culling: RoomCulling | null = null;
	private cullingOff = false;
	private weaponPass: WeaponOverlayPass | null = null;
	private smaaPass: EffectPass | null = null;
	private emergencyLenses: THREE.InstancedMesh | null = null;
	private emergencyMat: THREE.MeshStandardMaterial | null = null;
	private emergencyIds: string[] = [];
	/** Belongs to the built world. A live update of the plan must not lose it. */
	private solids: SolidWorld | null = null;
	private breakables: Breakables | null = null;
	private wrecks: Wrecks | null = null;
	/** What the player broke stays broken when the floor is rebuilt. */
	private readonly smashed = new Set<string>();
	/** Large broken pieces, and what is left of the walls. Both outlive a rebuild of the floor. */
	private readonly rubble = new Rubble();
	private readonly walls = new WallBreaker(this.rubble, {
		changed: (walls, colliders, openings) => this.wallsChanged(walls, colliders, openings),
		bare: (lost, dir) => this.wrecks?.wallGone(lost, dir),
		clearMarks: (box) => this.props?.clearDecals(box),
		chips: (at, n, count, speed) => this.rubble.scatter(at, n, [0xd9d6cb, 0xc4c0b4, 0xe8e6de, 0xd9d6cb, 0x8f8371], count, speed, count > 20 ? 0.6 : 0.25),
		dust: (at, dir, big) => this.weapons.debrisFx.dust(at, dir, WALL_DUST, big),
		sound: (at, size, fell) => this.audio.playWallBreak(at, size, fell),
	});
	/** Places where the light must be traced again, and the time since the last time that was done. */
	private wallLight: Array<{ x: number; z: number }> = [];
	private wallLightWait = 0;
	/** Furniture and ceiling tiles that are damaged. Like `smashed` it outlives each build of the floor. */
	private readonly ledger = new HeavyLedger();
	private heavies: Heavies | null = null;
	private ceilings: Ceilings | null = null;
	private props: PropPhysics | null = null;
	private readonly lastPropPlayerPos = new THREE.Vector3();
	private hemiLight: THREE.HemisphereLight | null = null;
	private readonly tmpSkyColor = new THREE.Color();
	private keyLight: THREE.DirectionalLight | null = null;
	private breaker: MainBreaker | null = null;
	/** Lamps shot out since the breaker was last closed, and the delay before it opens. */
	private lampsShot = 0;
	private tripIn: number | null = null;
	private restGlow = 0;
	/** Light in the middle of each room; null until the traced light is ready. */
	private metered: Map<string, number> | null = null;
	private meterFresh = false;
	private readonly eyeAt = new THREE.Vector2();
	private bossLampLight: THREE.PointLight | null = null;
	private lastPlayerYaw = 0;
	private lastPlayerPitch = 0;
	private agentsById = new Map<string, OfficeAgent>();
	private bossFolders: BossFolderItem[] = [];
	private handoffs: HandoffLink[] = [];
	private projectMedia: Record<string, WorkMediaItem[]> = {};
	private conferenceScreens: Record<string, ConferenceScreenContent> = {};
	private humanPeers: OfficeHumanPeer[] = [];
	private localPeerId: string | null = null;
	private lastAudioZone: AudioZone | null = null;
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
	private readonly loader: LoadTracker;
	private pendingInitialAgents: { agents: OfficeAgent[]; snapSeated: boolean } | null = null;
	private initialBuildPromise: Promise<void> | null = null;
	private queuedLiveUpdate: { agents: OfficeAgent[]; snapSeated: boolean } | null = null;
	private warmupStage: "idle" | "painted" | "done" = "idle";
	private resizeObserver: ResizeObserver;
	private bossDeskArrivedAt = new Map<string, number>();
	private coffeeBanterTimer = 6;
	private coffeeBanterIdx = 0;
	private coffeeReplyTimer = 0;
	private pendingCoffeeReply: { agentId: string; line: string } | null = null;
	private coffeeSocialTimer = 0;
	private huddleBanterTimer = 2.0;
	private huddleBanterIdx = 0;
	private huddleReplyTimer = 0;
	private pendingHuddleReply: {
		roomIndex: number;
		speakerId: string;
		speakerName: string;
		voiceId: string;
		voiceRate: number;
		voicePitch: number;
		pos: Vec3;
		line: string;
	} | null = null;
	private wasNearHuddleRoom: number | null = null;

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
		this.renderer.toneMappingExposure = 0.80; // fallback rig; the traced lighting sets its own below
		this.renderer.outputColorSpace = THREE.SRGBColorSpace;
		this.renderer.shadowMap.enabled = true;
		this.renderer.shadowMap.autoUpdate = false;
		this.renderer.shadowMap.type = THREE.PCFShadowMap;
		this.renderer.info.autoReset = false;
		this.renderer.domElement.className = "office-canvas";
		this.renderer.domElement.addEventListener("webglcontextlost", this.onContextLost);
		this.renderer.domElement.addEventListener("webglcontextrestored", this.onContextRestored);
		container.appendChild(this.renderer.domElement);

		if (!this.mobile && GlobalIllumination.supported(this.renderer)) {
			installGiMaterials();
			this.gi = new GlobalIllumination(this.renderer);
			this.renderer.toneMappingExposure = BASE_EXPOSURE;
			const gi = this.gi;
			this.power = new PowerGrid(
				(id, level) => gi.setLight(id, level),
				(e) => this.onPowerEvent(e),
			);
		}
		this.loader = new LoadTracker(this.gi !== null, (ev) => {
			callbacks.onLoadProgress(ev.pct, ev.label, ev.detail);
		});
		this.loader.setPhase("boot", 0.4, "Opening the floor");

		this.scene = new THREE.Scene();
		// Nothing outside the building emits light, so a hairline gap must stay black.
		this.scene.background = new THREE.Color(this.gi ? 0x000000 : 0xd9e1dd);
		// Subtle clinical interior air depth haze
		this.scene.fog = new THREE.FogExp2(0xd8e0dc, this.gi ? 0 : 0.011);

		const w = container.clientWidth || window.innerWidth;
		const h = container.clientHeight || window.innerHeight;
		this.camera = new THREE.PerspectiveCamera(62, w / h, 0.15, 120);
		this.scene.add(this.camera);

		this.scene.add(this.rubble.group);
		this.audio = new SpatialAudio();
		this.weapons = new WeaponSystem(this.scene, this.camera);
		this.weapons.setTracedLighting(this.gi !== null);
		this.weapons.setShellSpawner((pos, vel) => {
			this.props?.spawnCasing(pos, vel);
			return this.props !== null;
		});
		// Each surface answers a bullet or a bat with its own sound.
		const struck = { carpet: "paper", stone: "ceramic", tile: "ceramic", plaster: "wood", ceiling: "paper", wood: "wood", metal: "metal" } as const;
		this.weapons.onSurfaceHit = (p, _n, surface) => this.audio.playImpact({ x: p.x, y: p.y, z: p.z }, 5, struck[surface]);
		this.weapons.lamps.onLand = (p) => this.audio.playImpact(p, 1.4, "glass");
		this.weapons.setShellBounceHandler((pos) => {
			this.audio.playShellCasing({ x: pos.x, y: pos.y, z: pos.z });
		});
		this.player = new PlayerController(
			this.camera,
			this.renderer.domElement,
			this.audio,
			(locked) => callbacks.onPointerLockChange(locked),
		);

		// Only the buffer that the scene is drawn into is multisampled (setMsaa); the later full-screen passes have no edges.
		this.composer = new EffectComposer(this.renderer, {
			frameBufferType: THREE.HalfFloatType,
			multisampling: 0,
		});
		this.composer.addPass(new RenderPass(this.scene, this.camera));
		this.setMsaa(2);
		this.renderer.setOpaqueSort(nearFirst);

		try {
			const n8aoPass = new N8AOPostPass(this.scene, this.camera, w, h);
			n8aoPass.configuration.aoRadius = this.gi ? 0.55 : 1.45;
			n8aoPass.configuration.distanceFalloff = 0.9;
			n8aoPass.configuration.intensity = this.gi ? 1.1 : 3.35;
			n8aoPass.configuration.halfRes = true; // Allowed by bar.md for AO
			n8aoPass.configuration.aoSamples = 8;
			n8aoPass.configuration.denoiseSamples = 4;
			n8aoPass.configuration.gammaCorrection = false;
			// By default the pass finds glass in the scene, and then walks the scene three times and draws all glass twice more per frame.
			(n8aoPass.configuration as unknown as { transparencyAware: boolean }).transparencyAware = false;
			this.composer.addPass(n8aoPass);
		} catch (err) {
			console.warn("[office] N8AO disabled:", err);
		}

		this.weaponPass = new WeaponOverlayPass(this.weapons);
		this.composer.addPass(this.weaponPass);

		const bloom = new BloomEffect({
			luminanceThreshold: 1.32,
			luminanceSmoothing: 0.24,
			intensity: 0.16,
			mipmapBlur: true,
		});
		const tone = new ToneMappingEffect({ mode: this.gi ? ToneMappingMode.AGX : ToneMappingMode.ACES_FILMIC });
		const contrast = new FilmContrastEffect(this.gi ? 0.52 : 0);
		this.contrastEffect = contrast;
		const vignette = new VignetteEffect({ offset: 0.28, darkness: this.gi ? 0.16 : 0.32 });
		// Tone-map first so edge detection operates on final display-range contrast,
		// then SMAA smooths what multisampling cannot: the borders of lamps and patterns inside a surface.
		this.composer.addPass(new EffectPass(this.camera, bloom, tone, contrast, vignette));
		this.smaaPass = new EffectPass(this.camera, new SMAAEffect({ preset: SMAAPreset.HIGH, edgeDetectionMode: EdgeDetectionMode.COLOR }));
		this.composer.addPass(this.smaaPass);
		if (this.governor) this.applyQuality(QUALITY_STEPS[this.governor.step]!);

		if (!this.gi) this.addFallbackLights();

		this.resizeObserver = new ResizeObserver(() => this.handleResize());
		this.resizeObserver.observe(container);
		window.addEventListener("resize", this.handleResize);
	}

	/** Hemisphere, directional and point light rig for devices that cannot run the path tracer. */
	private addFallbackLights(): void {
		// Static architectural lighting — no overhead lights chasing the player!
		const hemi = new THREE.HemisphereLight(0xeef6f3, 0x1e382e, 0.72);
		this.hemiLight = hemi;
		this.scene.add(hemi);

		const key1 = new THREE.DirectionalLight(0xf6fcf9, 1.25);
		key1.position.set(12, 22, 16);
		key1.castShadow = true;
		const shadowRes = this.mobile ? 1024 : 2048;
		key1.shadow.mapSize.set(shadowRes, shadowRes);
		key1.shadow.camera.near = 2;
		key1.shadow.camera.far = 75;
		const d = 28;
		key1.shadow.camera.left = -d;
		key1.shadow.camera.right = d;
		key1.shadow.camera.top = d;
		key1.shadow.camera.bottom = -d;
		key1.shadow.bias = -0.00045;
		key1.shadow.normalBias = 0.025;
		this.scene.add(key1);
		this.scene.add(key1.target);
		this.keyLight = key1;

		const fill = new THREE.DirectionalLight(0xdcf0ea, 0.50);
		fill.position.set(-10, 10, -14);
		this.scene.add(fill);

		// Fixed Lobby reception hero light
		const lobbyFill = new THREE.PointLight(0xeef9f6, 12.0, 18, 1.45);
		lobbyFill.position.set(0, 3.05, 0.5);
		this.scene.add(lobbyFill);

		// Fixed Boss's Office warm banker's lamp accent
		const bossLamp = new THREE.PointLight(0xffe9c2, 10.5, 13, 1.45);
		bossLamp.position.set(0, 2.2, 0);
		this.scene.add(bossLamp);
		this.bossLampLight = bossLamp;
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
		this.loader.setPhase("boot", 1, "Opening the floor");
		this.assets = await loadOfficeAssets(
			this.renderer,
			(pct, label, detail) => {
				this.loader.setPhase("assets", pct / 100, label, detail);
			},
			{ skipEnvMap: this.gi !== null },
		);
		if (this.disposed) return;
		if (this.assets.envMap && !this.gi) {
			this.scene.environment = this.assets.envMap;
			this.scene.environmentIntensity = 0.56;
		}
		this.weapons.useAssets(this.assets);
		if (this.pendingInitialAgents && !this.layout && !this.initialBuildPromise) {
			const init = this.pendingInitialAgents;
			this.pendingInitialAgents = null;
			await this.buildInitialWorld(init.agents, init.snapSeated);
			this.ensureStarted();
		} else if (!this.layout && !this.initialBuildPromise) {
			this.loader.setPhase("world", 0.02, "Connecting to the floor");
		}
	}

	async init(initialAgents: OfficeAgent[]): Promise<void> {
		await this.loadAssets();
		if (this.disposed) return;
		if (!this.layout && !this.initialBuildPromise) {
			await this.buildInitialWorld(initialAgents);
			this.ensureStarted();
		}
	}

	private onContextLost = (e: Event) => {
		e.preventDefault();
		this.contextLost = true;
		console.warn("[office] WebGL context lost");
	};

	private onContextRestored = () => {
		this.contextLost = false;
		console.info("[office] WebGL context restored");
		this.renderer.shadowMap.needsUpdate = true;
		if (this.gi && this.layout && this.arch) {
			const traced = buildGiScene(this.layout, this.arch.group.userData.lightPanels as LightLens[], this.arch.group.userData.pictureLamps);
			this.gi.setScene(traced);
			this.giWarmup = 40;
		}
	};

	private ensureStarted(): void {
		if (this.started || this.disposed) return;
		this.started = true;
		// The loading screen stays until the rooms have light, but never longer than this.
		this.readyBy = performance.now() + 8000;
		this.timer.connect(document);
		this.rafId = requestAnimationFrame(this.loop);
	}

	getFloorLayout(): FloorLayout | null {
		return this.layout;
	}

	private refreshSubagentHuddles(layout: FloorLayout, agents: OfficeAgent[], immediate = false): void {
		const huddleLeads = agents.filter((a) => a.subagentsRunning > 0);
		// Reserve Main Boardroom (index 0) ALWAYS for Manager Meetings; subagent teams use side rooms 1..N
		const startRoomIdx = 1;
		const assignments: Array<{ roomIndex: number; lead: OfficeAgent }> = [];
		for (let i = 0; i < huddleLeads.length; i++) {
			const roomIndex = startRoomIdx + i;
			if (roomIndex >= layout.conferenceRooms.length) break;
			assignments.push({ roomIndex, lead: huddleLeads[i]! });
		}
		const laptopMap = this.characters?.syncSubagentHuddles(assignments, layout, immediate) ?? new Map();
		const assignedByRoom = new Map(assignments.map((a) => [a.roomIndex, a.lead]));

		if (!this.meetingActive) {
			const mainCustom =
				this.conferenceScreens["conference-room"] ??
				this.conferenceScreens["main"] ??
				null;
			this.arch?.updateConferenceLaptops([], 0);
			if (mainCustom) {
				this.arch?.updateConferenceScreen(mainCustom, 0);
			} else {
				this.arch?.updateConferenceBoard(null, 0);
			}
			this.arch?.updateConferenceDoorSign(
				{
					subtitle: mainCustom
						? mainCustom.title.slice(0, 26).toUpperCase()
						: "BY INVITATION",
					badge: mainCustom ? `${mainCustom.progressPct ?? 0}%` : "OPEN",
					active: Boolean(mainCustom),
				},
				0,
			);
		}

		for (let rIdx = startRoomIdx; rIdx < layout.conferenceRooms.length; rIdx++) {
			const lead = assignedByRoom.get(rIdx);
			this.arch?.updateConferenceLaptops(laptopMap.get(rIdx) ?? [], rIdx);
			this.heavies?.hideLaptops();
			if (lead) {
				const subs = lead.subagents?.length
					? lead.subagents
					: Array.from({ length: lead.subagentsRunning }, (_, i) => ({
							id: `sub-${i}`,
							role: `Subagent ${i + 1}`,
							label: lead.activity ?? "Working on subtask",
							status: "running" as const,
						}));
				const custom =
					this.conferenceScreens[lead.id] ??
					this.conferenceScreens[slugifyProject(lead.project)] ??
					this.conferenceScreens[layout.conferenceRooms[rIdx]?.id ?? ""] ??
					null;
				this.arch?.updateConferenceHuddle(lead.name, lead.project, subs, rIdx, custom);
				const taskLabel = (custom?.title || lead.activity || lead.project || "Active work").slice(0, 42).toUpperCase();
				this.arch?.updateConferenceDoorSign(
					{
						subtitle: `${lead.name.toUpperCase()} + ${subs.length} · ${taskLabel}`,
						badge: custom?.progressPct !== undefined ? `${custom.progressPct}%` : "IN USE",
						active: true,
					},
					rIdx,
				);
			} else {
				const roomCustom = this.conferenceScreens[layout.conferenceRooms[rIdx]?.id ?? ""] ?? null;
				if (roomCustom) {
					this.arch?.updateConferenceScreen(roomCustom, rIdx);
				} else {
					this.arch?.updateConferenceBoard(null, rIdx);
				}
				this.arch?.updateConferenceDoorSign(
					{
						subtitle: roomCustom ? roomCustom.title.slice(0, 26).toUpperCase() : "OPEN · SUBAGENT TEAM ROOM",
						badge: roomCustom ? `${roomCustom.progressPct ?? 0}%` : "OPEN",
						active: Boolean(roomCustom),
					},
					rIdx,
				);
			}
		}
	}

	setConferenceScreens(screens: Record<string, ConferenceScreenContent>): void {
		this.conferenceScreens = { ...screens };
		if (this.layout) {
			this.refreshSubagentHuddles(this.layout, [...this.agentsById.values()], false);
		}
	}

	upsertConferenceScreen(content: ConferenceScreenContent): void {
		this.conferenceScreens[content.roomKey] = content;
		if (this.layout) {
			this.refreshSubagentHuddles(this.layout, [...this.agentsById.values()], false);
		}
	}

	updateHumanPeers(peers: OfficeHumanPeer[], localPeerId: string | null): void {
		this.humanPeers = peers;
		this.localPeerId = localPeerId;
		this.peerSystem?.syncPeers(peers, localPeerId);
	}

	getLocalPresence(): {
		x: number;
		y: number;
		z: number;
		yaw: number;
		pitch: number;
		speed: number;
		weapon: WeaponKind | null;
	} {
		return {
			x: this.player.pos.x,
			y: this.player.pos.y,
			z: this.player.pos.z,
			yaw: this.player.yaw,
			pitch: this.player.pitch,
			speed: this.player.getSpeed(),
			weapon: this.weapons.getEquipped(),
		};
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
		const roomKey = layout.rooms
			.map(
				(r) =>
					`${r.id}:${r.side}:${r.desks.length}:${r.minX.toFixed(1)},${r.maxX.toFixed(1)},${r.minZ.toFixed(1)},${r.maxZ.toFixed(1)}`,
			)
			.join("|");
		return `${roomKey}|conf:${layout.conferenceRooms.length}`;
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
				this.scene.fog.density = this.gi ? 0 : worldSpan > 70 ? 0.0065 : 0.011;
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
		if (!this.assets) {
			this.pendingInitialAgents = { agents, snapSeated };
			return;
		}
		if (this.initialBuildPromise) {
			this.queuedLiveUpdate = { agents, snapSeated };
			return;
		}
		if (!this.layout) {
			void this.buildInitialWorld(agents, snapSeated).then(() => this.ensureStarted());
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
		// The same boxes as after a full build, or light and falling people would lose the furniture.
		if (this.dressing) nextLayout.colliders.push(...this.dressing.colliders);
		this.walls.adopt(nextLayout);
		this.layout = nextLayout;
		this.workstations?.desks.forEach((di) => {
			const updated = nextLayout.desksByKey.get(di.slot.key);
			if (updated) di.slot = updated;
		});
		this.characters?.syncAgents(agents, nextLayout.desksByAgent, nextLayout, false);
		// Automatically gather lead agent + active subagents on laptops in Conference Room when no manual meeting is active!
		this.refreshSubagentHuddles(nextLayout, agents, false);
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
					this.bossDeskArrivedAt.delete(a.id);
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

	private dropHeavies(): void {
		if (!this.heavies) return;
		this.scene.remove(this.heavies.group);
		// The ceiling goes first: it reads the poses of its pieces from the rubble.
		this.ceilings?.dispose(); this.heavies.dispose();
		this.ceilings = this.heavies = null;
	}

	private prepareWorldBuild(agents: OfficeAgent[], snapSeated: boolean) {
		const prevLayout = this.layout;
		const prevRoom = prevLayout ? findRoomContaining(prevLayout, this.player.pos.x, this.player.pos.z) : null;
		const prevInConf = prevLayout ? isInsideConferenceRoom(prevLayout, this.player.pos.x, this.player.pos.z) : false;
		const prevRoomDesks = prevLayout ? new Map(prevLayout.rooms.map((r) => [r.id, r.desks.length])) : null;
		const prevRoomNames = prevLayout ? new Map(prevLayout.rooms.map((r) => [r.id, r.displayName])) : null;
		const prevSnapshots = this.hasLoadedWorld && !snapSeated ? (this.characters?.exportSnapshots() ?? []) : [];
		this.dropHeavies();
		if (this.arch) {
			this.scene.remove(this.arch.group);
			this.breaker?.dispose();
			this.breaker = null;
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
		const propState = this.props?.exportState();
		for (const part of [this.dressing, this.props]) {
			if (!part) continue;
			this.scene.remove(part.group);
			part.dispose();
		}
		if (this.peerSystem) {
			this.scene.remove(this.peerSystem.group);
			this.peerSystem.dispose();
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
		return { prevLayout, prevRoom, prevInConf, prevRoomDesks, prevRoomNames, prevSnapshots, propState, layout, maxAniso };
	}

	private buildWorldShell(layout: FloorLayout, maxAniso: number): void {
		this.arch = buildArchitecture(layout, this.assets!, maxAniso);
		this.scene.add(this.arch.group);
	}

	private buildWorldFixtures(
		layout: FloorLayout,
		agents: OfficeAgent[],
		maxAniso: number,
		propState: ReturnType<PropPhysics["exportState"]> | undefined,
	): void {
		this.dressing = buildSetDressing(layout, this.assets!, maxAniso, new Map(agents.map((a) => [a.id, a.name])));
		layout.colliders.push(...this.dressing.colliders);
		this.props = buildPropPhysics(layout, this.assets!, this.dressing.atlas, this.dressing.plan);
		// Everything above is placed by the whole plan. From here on the plan has the holes.
		this.walls.build(layout, this.arch!.group.userData.wallParts as WallParts, (m) => this.wrecks?.refresh(m));
		this.props.setWalls(layout.walls);
		if (propState) this.props.restoreState(propState);
		this.props.onImpact = (e) => this.audio.playImpact(e.pos, e.speed, propSound(e));
		this.scene.add(this.dressing.group, this.props.group);
		const glasses: BreakPart[] = [];
		this.arch!.group.updateMatrixWorld(true);
		this.arch!.group.traverse((o) => {
			const m = o as THREE.InstancedMesh;
			if (m.isInstancedMesh && m.userData.breaks) glasses.push(...instanceParts(m, "glass", 0xdfeae8));
		});
		this.breakables = new Breakables([...this.dressing.breakParts(), ...glasses], this.smashed);
		for (const o of this.breakables.objects) if (o.broken) this.props.clearContact(o.box);
		if (this.overviewActive) {
			this.arch!.setCeilingsVisible(false);
			this.dressing.ceiling.visible = false;
		}
	}

	private buildWorldLighting(layout: FloorLayout): void {
		// Fit static key light shadow frustum once around the whole architectural floor
		if (this.keyLight) {
			const b = layout.bounds;
			const cx = (b.minX + b.maxX) * 0.5;
			const cz = (b.minZ + b.maxZ) * 0.5;
			const halfSpan = Math.max(20, Math.min(44, Math.max(b.maxX - b.minX, b.maxZ - b.minZ) * 0.56));
			this.keyLight.target.position.set(cx, 0, cz);
			this.keyLight.position.set(cx + 12, 22, cz + 16);
			this.keyLight.shadow.camera.left = -halfSpan;
			this.keyLight.shadow.camera.right = halfSpan;
			this.keyLight.shadow.camera.top = halfSpan;
			this.keyLight.shadow.camera.bottom = -halfSpan;
			this.keyLight.shadow.camera.updateProjectionMatrix();
		}
		if (this.bossLampLight) {
			this.bossLampLight.position.set(
				layout.bossOffice.deskPos.x,
				layout.bossOffice.ceilingY - 0.55,
				layout.bossOffice.deskPos.z,
			);
		}
		this.renderer.shadowMap.needsUpdate = true;
		if (this.gi) {
			// The visible ceiling panels take their brightness from the traced lights.
			this.arch!.group.getObjectByName("LumonCeilings")?.traverse((o) => {
				const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
				// A dark lens body: what the eye sees is the light, which the shader adds.
				if (m?.userData?.giEmitter) m.color.setHex(0x222222);
			});
			this.metered = null;
			const traced = buildGiScene(layout, this.arch!.group.userData.lightPanels as LightLens[], this.arch!.group.userData.pictureLamps);
			this.gi.setScene(traced);
			this.power?.setScene(traced);
			this.weapons.lamps.setCeiling(this.arch!.group, traced.panels);
			this.buildEmergencyLenses(traced);
			if (this.power && !this.power.isPowered) this.setSignPower(0);
			this.giWarmup = 40;
		}
	}

	private buildWorldWorkstations(layout: FloorLayout, maxAniso: number): void {
		this.workstations = buildWorkstations(layout, this.assets!, maxAniso);
		this.scene.add(this.workstations.group);
		// A pushed terminal, and the notes on it. Terminals that moved before a rebuild are placed again here.
		this.props?.drive(this.workstations);
		if (this.dressing) this.props?.drive(this.dressing);
		this.wrecks?.dispose();
		this.wrecks = new Wrecks(this.arch!.group, this.dressing!.group, this.workstations, this.breakables!, this.props!, this.smashed, this.weapons.debrisFx);
		this.wrecks.crumbs = this.rubble;
		this.heavies = new Heavies({
			arch: this.arch!.group, dressing: this.dressing!.group, ceiling: this.dressing!.ceiling, work: this.workstations, layout, wrecks: this.wrecks, breakables: this.breakables!, props: this.props!, ledger: this.ledger, fx: this.weapons.debrisFx,
			crumbs: this.rubble, onSolids: () => { if (this.solids) this.rubble.setSolids(this.solids.boxes); },
			people: () => this.characters?.getAllPositions() ?? [],
			onSeatGone: (key) => this.characters?.loseSeat(key),
			onTableGone: (box) => this.characters?.loseTable(box),
			startle: (x, z) => this.characters?.startle(false, x, z),
		});
		this.scene.add(this.heavies.group);
		this.ceilings = new Ceilings(this.arch!.group.getObjectByName("LumonCeilings")!, this.dressing!.ceiling, this.heavies.group, this.wrecks, this.props!, this.heavies.rubble, this.rubble, this.ledger, this.weapons.debrisFx);
		this.wrecks.heavy.push(this.ceilings, this.heavies);
	}

	private buildWorldPeople(
		layout: FloorLayout,
		agents: OfficeAgent[],
		maxAniso: number,
		snapSeated: boolean,
		prevSnapshots: ReturnType<AgentCharacterSystem["exportSnapshots"]>,
	): void {
		this.characters = buildAgentCharacters(this.assets!, maxAniso);
		// The painted disc below each person is only for the fallback without traced light.
		if (this.gi) (this.characters.group.userData.paintedShadow as THREE.Material).visible = false;
		this.characters.syncAgents(agents, layout.desksByAgent, layout, snapSeated || !this.hasLoadedWorld);
		this.scene.add(this.characters.group);

		if (prevSnapshots.length > 0) {
			this.characters.restoreSnapshots(prevSnapshots, layout);
		}
		for (const key of this.heavies!.seatsGone) this.characters.loseSeat(key, true);
		for (const box of this.heavies!.tablesGone) this.characters.loseTable(box);
		this.heavies!.hideLaptops();

		// Populate initial subagent laptop huddle if any agent has active subagents
		this.refreshSubagentHuddles(layout, agents, !this.hasLoadedWorld);

		// Place any pre-existing delivered folders on the Boss's desk and position those idle agents there on initial load
		this.arch!.updateBossFolders(this.bossFolders);
		if (!this.hasLoadedWorld) {
			for (const f of this.bossFolders) {
				if (!f.pickedUp) {
					this.characters.snapAtBossDesk(f.agentId, layout, f.slotIndex);
				}
			}
		}
	}

	private buildWorldFinal(
		layout: FloorLayout,
		agents: OfficeAgent[],
		maxAniso: number,
		ctx: ReturnType<OfficeEngine["prepareWorldBuild"]>,
	): void {
		if (!this.hasLoadedWorld) {
			this.weapons.prewarm(this.renderer, this.scene, this.camera, false);
		}
		this.hasLoadedWorld = true;
		this.culling = new RoomCulling(layout);
		for (const part of [this.arch, this.dressing, this.workstations]) if (part) this.culling.addStatic(part.group);
		const people = this.characters!.group;
		this.culling.setMovers([people, ...people.children.filter((o) => o.name === "ConferenceSubagents")]);

		this.tubes = buildPneumaticTubes(layout, maxAniso);
		if (this.gi) {
			this.breaker = buildMainBreaker(layout, maxAniso);
			this.arch!.group.add(this.breaker.group);
		}
		// What you can see, you cannot walk through.
		const doors = [layout.coffeeRoom.door, layout.bossOffice.door, layout.weaponsRoom.door, ...layout.rooms.map((r) => r.door), ...layout.conferenceRooms.map((r) => r.door)];
		const open = doors.map(({ pos, normalX, width }) => {
			const alongZ = Math.abs(normalX) > 0.5, hx = alongZ ? 0.7 : width / 2 - 0.04, hz = alongZ ? width / 2 - 0.04 : 0.7;
			return { minX: pos.x - hx, maxX: pos.x + hx, minZ: pos.z - hz, maxZ: pos.z + hz };
		});
		this.solids = buildSolidWorld([this.arch!.group, this.dressing!.group, ...(this.workstations ? [this.workstations.group] : [])], layout.bounds, open, layout.colliders);
		this.player.solids = this.solids;
		this.culling.graph.setBreaches(this.walls.damage.openings());
		const gone = ({ box: { min, max } }: { box: THREE.Box3 }) => this.solids?.remove(min.x, max.x, min.z, max.z, min.y);
		if (this.breakables) {
			for (const o of this.breakables.objects) if (o.broken) gone(o);
			for (const box of this.breakables.cleared) gone({ box });
			this.breakables.onGone = (o) => { gone(o); if (this.solids) this.rubble.setSolids(this.solids.boxes); };
		}
		this.heavies!.attach(this.solids);
		this.rubble.setSolids(this.solids.boxes);
		this.rubble.support = (x, z, y) => this.solids?.support(x, z, y) ?? 0;
		this.scene.add(this.tubes.group);
		if (this.handoffs.length > 0) {
			this.tubes.setHandoffLinks(this.handoffs, layout.desksByAgent);
		}
		this.peerSystem = new MultiplayerPeerSystem(this.assets!, maxAniso);
		this.scene.add(this.peerSystem.group);
		if (this.humanPeers.length > 0) {
			this.peerSystem.syncPeers(this.humanPeers, this.localPeerId);
		}

		// Preserve rack visibility for already picked-up weapons across layout rebuilds
		for (const k of this.weapons.getInventory()) {
			this.arch!.setWeaponRackVisible(k, false);
		}

		if (Object.keys(this.projectMedia).length > 0) {
			this.arch!.updateRoomWallArt(this.projectMedia);
		}

		this.arch!.fleetBoard.update(layout, agents.length, this.totalMessages);
		this.applyCameraRangeForLayout();

		const { prevLayout, prevRoom, prevInConf, prevRoomDesks, prevRoomNames } = ctx;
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
					const safe = resolvePlayerCollision({ x: clampedX, y: this.player.pos.y, z: clampedZ }, PLAYER_RADIUS, this.solids?.boxes ?? layout.colliders);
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
				const safe = resolvePlayerCollision(this.player.pos, PLAYER_RADIUS, this.solids?.boxes ?? layout.colliders);
				this.player.pos.set(safe.x, safe.y, safe.z);
			}
		} else if (!prevLayout && this.player.pos.lengthSq() < 15 && this.player.pos.z === 3.4) {
			// On first spawn, put player in Reception facing main corridor
			this.player.teleport(layout.lobby.spawnPos.x, layout.lobby.spawnPos.z, layout.lobby.spawnYaw, -0.04);
		}
	}

	private async buildInitialWorld(agents: OfficeAgent[], snapSeated = false): Promise<void> {
		if (!this.assets || this.disposed) return;
		if (this.initialBuildPromise) return this.initialBuildPromise;
		const yieldFrame = () => new Promise<void>((r) => setTimeout(r, 0));
		const task = (async () => {
			this.loader.setPhase("world", 0.05, "Planning floor layout", "Step 1 / 6");
			await yieldFrame();
			if (this.disposed) return;
			const ctx = this.prepareWorldBuild(agents, snapSeated);
			this.buildWorldShell(ctx.layout, ctx.maxAniso);

			this.loader.setPhase("world", 1 / 6, "Furnishing rooms & props", "Step 2 / 6");
			await yieldFrame();
			if (this.disposed) return;
			this.buildWorldFixtures(ctx.layout, agents, ctx.maxAniso, ctx.propState);

			this.loader.setPhase("world", 2 / 6, "Setting up workstations", "Step 3 / 6");
			await yieldFrame();
			if (this.disposed) return;
			this.buildWorldWorkstations(ctx.layout, ctx.maxAniso);

			this.loader.setPhase("world", 3 / 6, "Preparing room lighting", "Step 4 / 6");
			await yieldFrame();
			if (this.disposed) return;
			this.buildWorldLighting(ctx.layout);

			this.loader.setPhase("world", 4 / 6, "Assigning staff to desks", "Step 5 / 6");
			await yieldFrame();
			if (this.disposed) return;
			this.buildWorldPeople(ctx.layout, agents, ctx.maxAniso, snapSeated, ctx.prevSnapshots);

			this.loader.setPhase("world", 5 / 6, "Wiring tubes & physics", "Step 6 / 6");
			await yieldFrame();
			if (this.disposed) return;
			this.buildWorldFinal(ctx.layout, agents, ctx.maxAniso, ctx);
			this.loader.setPhase("world", 1, this.gi ? "Preparing room lighting" : "Preparing first frame");
		})();
		this.initialBuildPromise = task;
		try {
			await task;
		} finally {
			this.initialBuildPromise = null;
		}
		if (!this.disposed && this.queuedLiveUpdate) {
			const next = this.queuedLiveUpdate;
			this.queuedLiveUpdate = null;
			this.updateAgents(next.agents, undefined, undefined, undefined, next.snapSeated);
		}
	}

	private rebuildWorld(agents: OfficeAgent[], snapSeated = false): void {
		if (!this.assets) return;
		const ctx = this.prepareWorldBuild(agents, snapSeated);
		this.buildWorldShell(ctx.layout, ctx.maxAniso);
		this.buildWorldFixtures(ctx.layout, agents, ctx.maxAniso, ctx.propState);
		this.buildWorldLighting(ctx.layout);
		this.buildWorldWorkstations(ctx.layout, ctx.maxAniso);
		this.buildWorldPeople(ctx.layout, agents, ctx.maxAniso, snapSeated, ctx.prevSnapshots);
		this.buildWorldFinal(ctx.layout, agents, ctx.maxAniso, ctx);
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
				toDesk,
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
		const standYaw = Math.atan2(slot.standPos.x - slot.seatPos.x, slot.standPos.z - slot.seatPos.z);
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

	teleportToConferenceRoom(roomIndex = 0): void {
		if (!this.layout) return;
		this.setOverviewMode(false);
		const c = this.layout.conferenceRooms[roomIndex] ?? this.layout.conferenceRoom;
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

	sitAtManagerDesk(): void {
		if (!this.layout) return;
		const bo = this.layout.bossOffice;
		this.player.sitInBossChair(
			new THREE.Vector3(bo.chairPos.x, 0, bo.chairPos.z),
			new THREE.Vector3(bo.managerPcPos.x, bo.managerPcPos.y + 0.28, bo.managerPcPos.z),
		);
	}

	setCoffeeSpeaker(speakerId: string | null): void {
		this.characters?.setCoffeeSpeaker(speakerId);
	}

	setHuddleSpeaker(speakerId: string | null): void {
		this.characters?.setHuddleSpeaker(speakerId);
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
				actor.locomotion === "sprinting-back" ||
				actor.locomotion === "leaving-to-elevator" ||
				actor.locomotion === "dying"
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
			// Reserve Main Boardroom (index 0) for formal meeting; keep extra subagent huddles in rooms 1..N
			this.refreshSubagentHuddles(this.layout, [...this.agentsById.values()], false);
			this.arch?.updateConferenceBoard(meeting, 0, meeting.participantIds.map((id) => this.agentsById.get(id)?.name ?? id));
			this.arch?.updateConferenceLaptops(
				meeting.participantIds.slice(0, 9).map((id, i) => ({
					seatIndex: i,
					label: this.agentsById.get(id)?.name ?? id,
					colorHex: 0x5ef2c2,
				})),
				0,
			);
			this.heavies?.hideLaptops();
			this.characters?.moveToConferenceSeats(meeting.participantIds, this.layout, true);
			this.characters?.setMeetingSpeaker(
				meeting.speakingAgentId,
				meeting.interruptedByOperator,
			);
			this.arch?.setConferenceSpeakerState(
				meeting.interruptedByOperator ? "operator" : meeting.speakingAgentId ? "agent" : "idle",
				0,
			);
			this.arch?.updateConferenceDoorSign(
				{
					subtitle: `${meeting.projectName.toUpperCase()} (${meeting.participantIds.length}) · ${meeting.agenda.slice(0, 30).toUpperCase()}`,
					badge: "MEETING",
					active: true,
				},
				0,
			);
		} else {
			this.characters?.returnFromConference(prevParticipantIds, this.layout);
			this.arch?.setConferenceSpeakerState("idle", 0);
			this.refreshSubagentHuddles(this.layout, [...this.agentsById.values()], false);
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
		const dHoriz = (spanZ * 0.66) / Math.tan(hFov * 0.5);
		const dVert = (spanX * 0.72) / Math.tan(vFov * 0.5);
		const dist = Math.max(24, dHoriz, dVert);
		this.player.setExactCamera(
			new THREE.Vector3(cx + dist * 0.34, dist * 0.94, cz + dist * 0.04),
			new THREE.Vector3(cx, 0.4, cz),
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
			if (this.dressing) this.dressing.ceiling.visible = false;
			this.player.setEnabled(false);
			if (this.scene.background instanceof THREE.Color) this.scene.background.setHex(0x111d1b);
			this.camera.fov = 44;
			this.applyCameraRangeForLayout();
		} else {
			this.arch?.setCeilingsVisible(true);
			if (this.dressing) this.dressing.ceiling.visible = true;
			this.player.setEnabled(true);
			if (this.scene.background instanceof THREE.Color) this.scene.background.setHex(this.gi ? 0x000000 : 0xd9e1dd);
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
		this.audio.playWeaponPickup(kind);
	}

	equipWeapon(kind: WeaponKind | null): void {
		const prev = this.weapons.getEquipped();
		this.weapons.equip(kind);
		if (kind) {
			this.arch?.setWeaponRackVisible(kind, false);
			if (kind !== prev) {
				this.audio.unlock();
				this.audio.playEquipWeapon(kind);
			}
		}
	}

	getWeaponState(): { equipped: WeaponKind | null; inventory: WeaponKind[] } {
		return {
			equipped: this.weapons.getEquipped(),
			inventory: this.weapons.getInventory(),
		};
	}

	getWeaponAmmo(): { ammo: number; magSize: number; reloading: boolean } {
		return this.weapons.getAmmoState();
	}

	getWeaponSpread(): number {
		return this.weapons.getSpread();
	}

	getBatChargeRatio(): number {
		return this.weapons.getChargeRatio();
	}

	startBatCharge(): void {
		this.weapons.startCharge();
	}

	isBatCharging(): boolean {
		return this.weapons.isCharging();
	}

	releaseBatCharge(
		onCombatHit?: (ev: {
			agentId: string;
			weapon: WeaponKind;
			hp: number;
			knockedDown: boolean;
			headshot: boolean;
			hitZone?: RagdollHitZone;
			ko: boolean;
			heavy?: boolean;
		}) => void,
	): boolean {
		const res = this.weapons.releaseCharge();
		if (!res.fired) return false;
		return this.resolveWeaponAttack("bat", res.heavy, onCombatHit);
	}

	triggerInteractGesture(): void {
		this.weapons.triggerInteractGesture();
	}

	reloadWeapon(): boolean {
		const ok = this.weapons.reload();
		if (ok) {
			this.audio.unlock();
			this.audio.playReloadSound();
		}
		return ok;
	}

	reviveAgent(agentId: string): void {
		if (!this.layout) return;
		this.characters?.reviveAgent(agentId, this.layout);
	}

	playSeveranceEffect(agentId: string): void {
		const head = this.getAgentHeadPos(agentId);
		if (!head) return;
		this.weapons.spawnSeveranceBurst(new THREE.Vector3(head.x, head.y, head.z));
		this.props?.scatterPages(head, 5);
		this.audio.playSeveranceChime(head);
	}

	useWeapon(
		onCombatHit?: (ev: {
			agentId: string;
			weapon: WeaponKind;
			hp: number;
			knockedDown: boolean;
			headshot: boolean;
			hitZone?: RagdollHitZone;
			ko: boolean;
			heavy?: boolean;
		}) => void,
		heavy = false,
	): boolean {
		const eq = this.weapons.getEquipped();
		if (!eq || !this.layout) return false;
		const ammoBefore = eq === "gun" ? this.weapons.getAmmoState() : null;
		if (!this.weapons.triggerAttack(heavy)) {
			if (eq === "gun" && ammoBefore && !ammoBefore.reloading && ammoBefore.ammo <= 0) {
				this.audio.unlock();
				this.audio.playDryFire();
				this.audio.playReloadSound();
			}
			return false;
		}
		return this.resolveWeaponAttack(eq, heavy, onCombatHit);
	}

	private resolveWeaponAttack(
		eq: WeaponKind,
		heavy: boolean,
		onCombatHit?: (ev: {
			agentId: string;
			weapon: WeaponKind;
			hp: number;
			knockedDown: boolean;
			headshot: boolean;
			hitZone?: RagdollHitZone;
			ko: boolean;
			heavy?: boolean;
		}) => void,
	): boolean {
		if (!this.layout) return false;
		this.audio.unlock();
		this.audio.playWeaponSwing(eq, heavy);
		if (eq === "gun" && this.weapons.getAmmoState().reloading) {
			window.setTimeout(() => this.audio.playReloadSound(), 140);
		}

		// Punchy FPS recoil kick per weapon
		if (eq === "gun") this.player.addCameraKick(0.052, (Math.random() - 0.5) * 0.024);
		else if (eq === "bat") this.player.addCameraKick(heavy ? 0.048 : 0.028, heavy ? -0.088 : -0.055);
		else this.player.addCameraKick(0.022, (Math.random() - 0.5) * 0.026);

		// A bat or saw hits when it gets there, not on the click.
		const land = () => this.landHit(eq, heavy, onCombatHit);
		if (!this.weapons.whenContact(land)) land();
		return true;
	}

	/** Finds what the shot or stroke meets at this moment, and makes the world react. */
	private landHit(
		eq: WeaponKind,
		heavy: boolean,
		onCombatHit?: (ev: {
			agentId: string;
			weapon: WeaponKind;
			hp: number;
			knockedDown: boolean;
			headshot: boolean;
			hitZone?: RagdollHitZone;
			ko: boolean;
			heavy?: boolean;
		}) => void,
	): void {
		if (!this.layout) return;
		// Full-body vertical capsule ray hit detection (works standing, seated, or knocked down!)
		// A step, an arm and the weapon.
		const maxDist = eq === "gun" ? 24.0 : eq === "bat" ? (heavy ? 2.6 : 2.4) : 2.1;
		const rayRadius = eq === "gun" ? (this.weapons.isAiming() ? 0.34 : 0.42) : eq === "bat" ? (heavy ? 0.78 : 0.68) : 0.58;
		const minDot = eq === "bat" ? 0.52 : eq === "saw" ? 0.62 : 0.90;
		const origin = this.camera.position;
		const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
		let bestId: string | null = null;
		let bestDist = Infinity;
		let bestHeadshot = false;
		let bestHitPos: THREE.Vector3 | null = null;

		for (const ap of this.getAgentPositions()) {
			if (ap.locomotion === "dying") continue;
			const actor = this.characters?.getActor(ap.agentId);
			if (actor?.combatState === "ko") continue;
			const isDown = actor?.combatState === "knocked-down";
			const capMinY = isDown ? 0.08 : 0.35;
			const capMaxY = isDown ? 0.58 : 1.62;
			const toX = ap.x - origin.x;
			const toZ = ap.z - origin.z;
			const horizDist = Math.hypot(toX, toZ);
			if (horizDist > maxDist + 0.6) continue;

			// Project ray to nearest point along agent's vertical centerline
			const fwdH = fwd.x * fwd.x + fwd.z * fwd.z;
			const tRay = fwdH > 1e-4 ? Math.max(0, (toX * fwd.x + toZ * fwd.z) / fwdH) : 0;
			if (tRay > maxDist) continue;
			const rx = origin.x + fwd.x * tRay;
			const ry = origin.y + fwd.y * tRay;
			const rz = origin.z + fwd.z * tRay;
			const clampedY = Math.max(capMinY, Math.min(capMaxY, ry));
			const rayToCap = Math.hypot(rx - ap.x, ry - clampedY, rz - ap.z);

			const head = this.getAgentHeadPos(ap.agentId) ?? { x: ap.x, y: 1.28, z: ap.z };
			const delta = new THREE.Vector3(head.x - origin.x, head.y - origin.y, head.z - origin.z);
			const centerDist = delta.length();
			const dot = centerDist > 0.001 ? fwd.dot(delta.divideScalar(centerDist)) : 1;

			const hit = rayToCap <= rayRadius || (eq !== "gun" && centerDist <= maxDist && dot >= minDot);
			if (!hit) continue;
			if (eq === "gun" && !isDown) {
				// A bullet must meet the head, the trunk or a limb. The wide capsule above only finds the candidates.
				const z = this.characters?.raycastAgentHitZone(ap.agentId, origin, fwd, maxDist, 1);
				if (z && z.dist < bestDist) {
					bestDist = z.dist;
					bestId = ap.agentId;
					bestHeadshot = z.headshot;
					bestHitPos = new THREE.Vector3(z.hitPos.x, z.hitPos.y, z.hitPos.z);
				}
				continue;
			}
			if (tRay < bestDist) {
				bestDist = tRay;
				bestId = ap.agentId;
				bestHeadshot = !isDown && clampedY >= 1.15;
				bestHitPos = new THREE.Vector3(ap.x, clampedY, ap.z);
			}
		}

		// Walls stop bullets, bats and saws. A stroke starts at the shoulder, so give it a little room.
		if (bestHitPos && this.distanceToWall(origin, fwd, maxDist) < bestDist - 0.45) {
			bestId = null;
			bestHitPos = null;
		}

		// Impulse in N s: an 8 g bullet at 350 m/s, a 0.9 kg bat at 12 m/s, a saw stroke.
		const reach = bestHitPos ? bestDist : eq === "gun" ? 40 : eq === "bat" ? 1.7 : 1.3;
		const clear = Math.min(reach, this.distanceToWall(origin, fwd, reach) + 0.12);
		// The first skin on the way: a bullet does not pass through a desk or a board.
		const skin = this.wrecks?.raycast(origin, fwd, reach) ?? null;
		const thing = eq === "gun" ? this.breakables?.raycast(origin, fwd, Math.min(clear, bestHitPos || !skin ? clear : skin.dist + 0.012)) : null;
		const first = this.props?.applyImpulseRay(origin, fwd, thing ? thing.dist : eq === "gun" && skin && !bestHitPos ? skin.dist + 0.03 : reach, eq === "gun" ? 2.8 : eq === "bat" ? (heavy ? 11 : 7) : 2, eq === "gun" ? 0.02 : 0.2);
		// A bullet breaks the first thing it meets; a swing clears what stands in its way.
		const targets = eq === "gun" ? (thing && !(first && first.dist < thing.dist - 0.06) ? [thing.object] : []) : (this.breakables?.sweep(origin, fwd, clear, eq === "bat" ? 0.24 : 0.14).slice(0, heavy ? 6 : 3) ?? []);
		if (eq !== "gun") this.wrecks?.stroke(origin, fwd, reach, skin, heavy, eq === "saw", targets.length > 0 || bestHitPos !== null);
		const shotAt = eq === "gun" && skin && !bestHitPos && !targets.length && !(first?.prop && first.prop !== "terminal" && first.dist < skin.dist) ? this.wrecks!.shot(skin, origin, fwd, this.weapons.lastShot) : null;
		for (const o of targets) {
			this.wrecks!.breakObject(o, fwd);
			if (eq === "gun") { bestId = null; bestHitPos = null; }
		}
		if (eq === "bat") {
			const wall = this.distanceToWall(origin, fwd, reach);
			const d = bestHitPos ? bestDist : targets[0] ? targets[0].box.distanceToPoint(origin) : (first?.dist ?? (wall < reach ? wall : null));
			if (d !== null) { const p = origin.clone().addScaledVector(fwd, d); this.audio.playBatCrack({ x: p.x, y: p.y, z: p.z }, heavy); }
		}
		let shotLamp = false;
		if (eq === "gun" && !bestHitPos && !targets.length) {
			const lamp = this.power?.shoot(origin.x, origin.y, origin.z, fwd.x, fwd.y, fwd.z, this.distanceToWall(origin, fwd, maxDist));
			if (lamp) this.weapons.breakLamp(lamp, origin, fwd);
			shotLamp = Boolean(lamp);
			if (lamp && this.power?.isPowered && ++this.lampsShot >= TRIP_AFTER && this.tripIn === null) this.tripIn = 0.7;
		}
		// The building itself. What stands in front of a wall takes the blow instead.
		if (!bestHitPos && !shotLamp) {
			const tool = eq === "gun" ? "gun" : eq === "saw" ? "saw" : heavy ? "heavy" : "bat", wall = this.walls.aim(origin, fwd, eq === "gun" ? 40 : reach, tool);
			const before = skin && skin.dist < (wall?.dist ?? 0) - 0.04;
			if (wall && !before && !(eq === "gun" && (targets.length || (first && first.dist < wall.dist)))) this.walls.strike(wall, fwd, tool);
			this.rubble.push(wall?.point ?? origin.clone().addScaledVector(fwd, 1.2), fwd, 0.5, eq === "gun" ? 0.6 : heavy ? 2.4 : 1.3);
		}
		if (eq === "gun") {
			const muzzleWorld = this.weapons.getMuzzleWorldPos();
			const endWorld = bestHitPos ?? shotAt ?? (targets.length || first ? skin?.pos : null) ?? muzzleWorld.clone().addScaledVector(fwd, 18);
			this.weapons.spawnShotTracer(muzzleWorld, endWorld, !bestHitPos && skin !== null);
		}

		// The exact place of the hit. A wide bat stroke may miss every zone: then the capsule height decides.
		let hitZone: RagdollHitZone | undefined;
		if (bestId) {
			const z = this.characters?.raycastAgentHitZone(bestId, origin, fwd, maxDist, eq === "gun" ? 1 : 1.5);
			if (z) {
				hitZone = z.zone;
				bestHeadshot = z.headshot;
				bestHitPos = new THREE.Vector3(z.hitPos.x, z.hitPos.y, z.hitPos.z);
			}
		}

		if (bestId && bestHitPos) {
			this.weapons.spawnImpactSparks(bestHitPos, heavy || bestHeadshot);
			this.audio.playWeaponHit(eq, { x: bestHitPos.x, y: bestHitPos.y, z: bestHitPos.z }, heavy, bestHeadshot);
			const face = this.getAgentHeadPos(bestId) ?? bestHitPos;
			this.audio.playHurt(bestId, this.agentsById.get(bestId)?.voiceId ?? "", { x: face.x, y: face.y, z: face.z }, heavy || eq === "gun");
			// A struck person shakes what stands near them.
			this.props?.applyRadialImpulse(bestHitPos, eq === "bat" ? (heavy ? 3 : 2) : 0.8, 1.2);
			const res = this.characters?.applyWeaponHit(bestId, eq, this.player.pos, bestHeadshot, this.layout, heavy, hitZone);
			if (res) {
				if (eq === "bat" || res.knockedDown || res.ko) {
					this.props?.scatterPages(bestHitPos, heavy ? 7 : eq === "bat" ? 5 : 3);
					this.player.addCameraKick(heavy ? 0.055 : 0.036, (Math.random() - 0.5) * (heavy ? 0.06 : 0.04));
				}
				onCombatHit?.({
					agentId: bestId,
					weapon: eq,
					hp: res.hp,
					knockedDown: res.knockedDown,
					headshot: bestHeadshot,
					hitZone: res.hitZone,
					ko: res.ko,
					heavy,
				});
			}
		}
	}

	triggerDeliverFolder(agentId: string, snapMidway?: number): void {
		if (!this.layout) return;
		this.bossDeskArrivedAt.delete(agentId);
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
		const subHead = this.characters?.getHuddleMemberHeadPos(agentId);
		if (subHead) return subHead;
		const slot = this.layout?.desksByAgent.get(agentId);
		return slot ? { x: slot.seatPos.x, y: 1.32, z: slot.seatPos.z } : null;
	}

	private readonly legsOf = new WeakMap<object, THREE.Object3D[]>();
	/** Both toe bones, then both knees, so that each leg has its own contact shadow. Null without a rig. */
	private agentLegs(agentId: string): THREE.Object3D[] | null {
		const actor = this.characters?.getActor(agentId);
		if (!actor) return null;
		let legs = this.legsOf.get(actor);
		if (!legs) {
			legs = [];
			for (const part of ["Toe0", "Calf"]) actor.root.traverse((o) => { if (new RegExp(`^Bip01[ _][LR][ _]${part}$`).test(o.name)) legs!.push(o); });
			this.legsOf.set(actor, legs);
		}
		return legs.length === 4 ? legs : null;
	}

	/** The housings of the battery lamps: dull red plastic by day, lit when the mains fail. */
	private buildEmergencyLenses(scene: GiScene): void {
		this.emergencyLenses?.removeFromParent();
		this.emergencyLenses?.geometry.dispose();
		const lamps = scene.boxes.filter((b) => b.lightId?.startsWith("emergency/"));
		if (!this.emergencyMat) {
			this.emergencyMat = new THREE.MeshStandardMaterial({ color: 0xcfd1cb, roughness: 0.4, emissive: 0xff1206, emissiveIntensity: 0 });
			// The instance colour carries the charge of each lamp, so only its glow changes and not its white housing.
			this.emergencyMat.onBeforeCompile = (shader) => {
				shader.fragmentShader = shader.fragmentShader
					.replace("#include <color_fragment>", "")
					.replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vColor.r;");
			};
			this.emergencyMat.customProgramCacheKey = () => "emergency-lens";
		}
		const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), this.emergencyMat, lamps.length);
		this.emergencyIds = lamps.map((b) => b.lightId!);
		const m = new THREE.Matrix4();
		lamps.forEach(({ min: lo, max: hi, facing, lightId }, i) => {
			// The light source hangs clear of the wall for the tracer. The visible housing reaches back to the wall.
			const min = [...lo], max = [...hi], back = /emergency\/(c\d|breaker|l-?1)/.test(lightId ?? "") ? 0 : 0.125;
			if (facing === "-x") max[0]! += back;
			else if (facing === "+x") min[0]! -= back;
			else if (facing === "-z") max[2]! += back;
			else if (facing === "+z") min[2]! -= back;
			m.makeScale(max[0] - min[0], max[1] - min[1], max[2] - min[2]).setPosition((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
			mesh.setMatrixAt(i, m);
			mesh.setColorAt(i, new THREE.Color().setScalar(this.power?.isFlat(this.emergencyIds[i]!) ? 0 : 1));
		});
		mesh.name = "EmergencyLenses";
		this.emergencyLenses = mesh;
		this.arch?.group.add(mesh);
	}

	/** People and desk chairs near the player stop them too. Everything else is in `solids` since the build. */
	private refreshPeopleColliders(): void {
		const list = this.player.people;
		list.length = 0;
		const { x, z } = this.player.pos;
		for (const p of this.getAgentPositions()) {
			const d = Math.hypot(p.x - x, p.z - z);
			// Somebody who already stands inside the player (a teleport, a narrow door) does not push.
			if (d > 2.5 || d < 0.34 || p.locomotion === "dying") continue;
			list.push({ minX: p.x - 0.12, maxX: p.x + 0.12, minZ: p.z - 0.12, maxZ: p.z + 0.12, label: "person" });
		}
		for (const d of this.layout?.desksByKey.values() ?? []) {
			const c = this.workstations?.chairAt(d.key);
			if (!c || Math.abs(c.x - x) > 2 || Math.abs(c.z - z) > 2 || Math.hypot(c.x - x, c.z - z) < 0.4) continue;
			list.push({ minX: c.x - 0.16, maxX: c.x + 0.16, minZ: c.z - 0.16, maxZ: c.z + 0.16, maxY: 0.95, label: "chair" });
		}
	}

	private dimEmergencyLens(id: string): void {
		const i = this.emergencyIds.indexOf(id);
		if (i < 0 || !this.emergencyLenses?.instanceColor) return;
		this.emergencyLenses.setColorAt(i, new THREE.Color(0, 0, 0));
		this.emergencyLenses.instanceColor.needsUpdate = true;
	}

	/** The mains are back: the length of the outage goes on the card beside the breaker. */
	private logOutage(): void {
		if (!this.power) return;
		const rows = readOutages(), seconds = this.power.outage;
		const record = rows.length > 0 && rows.every((r) => r.seconds > seconds);
		const row = { no: (rows.at(-1)?.no ?? 0) + 1, seconds, remark: outageRemark(seconds, this.power.batteries, record) };
		rows.push(row);
		writeOutages(rows);
		this.breaker?.setLog(rows);
		this.callbacks.onOutageLogged?.(row);
	}

	private setSignPower(level: number): void {
		if (level === 0 && this.emergencyLenses?.instanceColor) {
			for (let i = 0; i < this.emergencyIds.length; i++) this.emergencyLenses.setColorAt(i, new THREE.Color(1, 1, 1));
			this.emergencyLenses.instanceColor.needsUpdate = true;
		}
		if (this.emergencyMat) this.emergencyMat.emissiveIntensity = level > 0 ? 0 : 0.3;
		(this.arch?.group.userData.setPowerLevel as ((level: number) => void) | undefined)?.(level);
		// The traced light of each door sign goes out with the sign itself.
		for (const r of this.layout?.rooms ?? []) this.gi?.setLight(`sign/${r.id}`, level);
		const pictures = (this.arch?.group.userData.pictureLamps ?? []) as unknown[];
		pictures.forEach((_, i) => this.gi?.setLight(`sign/picture-${i}`, level));
	}

	private onPowerEvent(e: PowerEvent): void {
		if (e.type === "tube-fail") this.audio.playLightFail(e);
		else if (e.type === "relay") {
			this.audio.playRelayClunk(e);
			this.characters?.startle(!e.on, e.x, e.z);
		}
		else if (e.type === "battery-fail") {
			this.audio.playRelayClunk(e);
			this.dimEmergencyLens(e.lightId);
		} else if (e.type === "power-down") this.audio.playPowerDown();
		else this.audio.playPowerUp();
		// Signs, beacons and picture lamps hang on the same mains.
		if (e.type === "power-down" || e.type === "power-up") {
			this.gi?.beginSwitch(e.type === "power-up");
			this.restGlow = e.type === "power-up" ? 1.6 : 0;
			this.setSignPower(e.type === "power-up" ? 1 : 0);
		}
		this.callbacks.onPowerEvent?.(e.type);
	}

	private wallsChanged(walls: readonly Wall[], colliders: AABB[], openings: Breach[]): void {
		if (!this.layout || !this.solids) return;
		this.solids.setWalls(colliders, WallBreaker.sills(walls));
		this.rubble.setSolids(this.solids.boxes);
		this.props?.setWalls(this.layout.walls);
		this.heavies?.wallsChanged(this.layout.walls, walls);
		this.culling?.graph.setBreaches(openings);
		if (!this.gi) { this.renderer.shadowMap.needsUpdate = true; return; }
		for (const w of walls) {
			const open = [...w.open.keys()].filter((k) => w.open[k]).map((k) => k % w.nu), a = Math.min(...open), b = Math.max(...open);
			for (let i = a; i <= b + 3; i += 16) { const u = w.u0 + Math.min(i, b) * w.su; this.wallLight.push(w.alongX ? { x: u, z: w.mid } : { x: w.mid, z: u }); }
		}
	}

	/** Light goes through a new hole. Several blows in a row are one change. */
	private retraceWalls(): void {
		this.wallLightWait++;
		if (!this.wallLight.length || this.wallLightWait < 24 || !this.gi || !this.layout || !this.arch) return;
		this.wallLightWait = 0;
		this.gi.updateWalls(buildGiScene(this.layout, this.arch.group.userData.lightPanels as LightLens[], this.arch.group.userData.pictureLamps), this.wallLight);
		this.wallLight = [];
	}

	/** Distance along a ray to the first wall, so that nobody shoots a lamp in the next room. */
	private distanceToWall(o: THREE.Vector3, d: THREE.Vector3, maxDist: number): number {
		let best = maxDist;
		for (const w of this.layout?.walls ?? []) {
			const y0 = w.baseY ?? 0;
			let near = 0;
			let far = best;
			const lo = [w.cx - w.width / 2, y0, w.cz - w.depth / 2];
			const hi = [w.cx + w.width / 2, y0 + w.height, w.cz + w.depth / 2];
			const op = [o.x, o.y, o.z];
			const dp = [d.x, d.y, d.z];
			for (let i = 0; i < 3; i++) {
				const inv = 1 / (Math.abs(dp[i]!) < 1e-6 ? 1e-6 : dp[i]!);
				const a = (lo[i]! - op[i]!) * inv;
				const b = (hi[i]! - op[i]!) * inv;
				near = Math.max(near, Math.min(a, b));
				far = Math.min(far, Math.max(a, b));
			}
			if (near < far) best = Math.min(best, near);
		}
		return best;
	}

	/** People, chairs and loose things near the player, as boxes that take light away from what they stand on. */
	private collectOccluders(): OccluderBox[] {
		const out: OccluderBox[] = [];
		const px = this.camera.position.x;
		const pz = this.camera.position.z;
		const near = <T>(list: Iterable<T>, at: (t: T) => { x: number; z: number }, reach: number, max: number): T[] => {
			const found: Array<{ t: T; d: number }> = [];
			for (const t of list) {
				const p = at(t);
				const d = Math.hypot(p.x - px, p.z - pz);
				if (d < reach) found.push({ t, d });
			}
			return found.sort((l, r) => l.d - r.d).slice(0, max).map((e) => e.t);
		};
		for (const a of near(this.getAgentPositions(), (p) => p, 14, 5)) {
			const head = this.getAgentHeadPos(a.agentId);
			if (!head) continue;
			// A person on the floor is flat. A box that reaches into the carpet would leave a bright square on it.
			const lying = head.y < 0.7;
			const part = (k: number, r: number, hy = r) => {
				const h = lying ? Math.min(hy, 0.09) : hy, y = lying ? Math.max(head.y * k, h + 0.03) : head.y * k;
				out.push([a.x + (head.x - a.x) * k, y, a.z + (head.z - a.z) * k, r, h, r]);
			};
			part(1, 0.105);
			part(0.76, 0.18, 0.24);
			part(0.55, 0.17);
			const legs = this.agentLegs(a.agentId);
			if (!legs) { part(0.3, 0.125); part(0.1, 0.105); continue; }
			for (const [i, bone] of legs.entries()) {
				const e = bone.matrixWorld.elements;
				if (i < 2) out.push([e[12]!, e[13]! + 0.03, e[14]!, 0.11, 0.045, 0.11]);
				else out.push(lying && e[13]! < 0.25 ? [e[12]!, Math.max(e[13]!, 0.1), e[14]!, 0.12, 0.07, 0.12] : [e[12]!, e[13]!, e[14]!, 0.075, 0.2, 0.075]);
			}
		}
		// Office chair: seat, and the five-star base close to the carpet.
		for (const d of near(this.layout?.desksByKey.values() ?? [], (s) => s.seatPos, 9, 5)) {
			const { x, z } = this.workstations?.chairAt(d.key) ?? d.seatPos;
			out.push([x, 0.46, z, 0.23, 0.04, 0.23], [x, 0.07, z, 0.2, 0.03, 0.2]);
		}
		// Meeting chairs, and the round tables of the coffee room: top and foot plate.
		for (const { x, z } of near(this.layout?.conferenceRooms.flatMap((c) => c.seatSlots.map((s) => s.pos)) ?? [], (p) => p, 6, 6)) {
			out.push([x, 0.46, z, 0.23, 0.04, 0.23], [x, 0.07, z, 0.2, 0.03, 0.2]);
		}
		for (const { x, z } of near(this.layout?.coffeeRoom.tables ?? [], (p) => p, 8, 2)) {
			out.push([x, 0.74, z, 0.46, 0.03, 0.46], [x, 0.02, z, 0.27, 0.018, 0.27]);
		}
		out.push([LOBBY_BENCH.x, LOBBY_BENCH.seatY - 0.06, LOBBY_BENCH.z, LOBBY_BENCH.halfX, 0.06, LOBBY_BENCH.halfZ]);
		for (const b of near(this.props?.occluders() ?? [], (p) => ({ x: p[0], z: p[2] }), 6, 64 - out.length)) out.push(b);
		return out;
	}

	/** Eyes and cameras lift a dimmer room. A quarter of the difference stays, so a dim room still looks dimmer. */
	private roomExposure(lit: number): number {
		if (!this.metered && this.gi && this.power?.isPowered && !this.power.switching && lit > 0.98 && !this.gi.busy) {
			this.metered = new Map();
			void this.gi.meter().then((m) => { if (this.metered) { this.metered = m; this.meterFresh = true; } });
		}
		const { x, z } = this.player.pos, layout = this.layout;
		if (!layout || !this.metered?.size) return 1;
		const zone = this.gi?.zoneAt(x, z) ?? "", e = (zone.startsWith("gap-") ? null : this.metered.get(zone)) ?? METER_REFERENCE;
		return Math.max(0.85, Math.min(1.6, (METER_REFERENCE / Math.max(e, 1e-3)) ** 0.75));
	}

	/** Cuts or restores the power of the whole floor. Returns the new state, or null without traced lighting. */
	isPowered(): boolean {
		return this.power?.isPowered ?? true;
	}

	togglePower(): boolean | null {
		if (!this.power) return null;
		this.lampsShot = 0;
		this.tripIn = null;
		this.power.setPower(!this.power.isPowered, this.player.pos.x, this.player.pos.z);
		if (this.power.isPowered) this.logOutage();
		if (this.layout) this.audio.playRelayClunk(breakerPosition(this.layout));
		return this.power.isPowered;
	}

	/** Test hooks for comparing looks and for waiting until the light is final. */
	setLook(exposure: number, contrast: number): void {
		this.look.exposure = exposure;
		this.renderer.toneMappingExposure = exposure;
		if (this.contrastEffect) this.contrastEffect.contrast = contrast;
	}

	/**
	 * Compiles every shader and uploads every mesh and texture behind the loading screen. Without this the first look into
	 * each room stops the picture for up to 0.1 s, which a sprint through the corridor shows as a stutter.
	 */
	private drawEverythingOnce(): void {
		if (this.mobile || this.contextLost) return;
		const undo: Array<() => void> = [];
		if (this.weaponPass) this.weaponPass.enabled = true;
		this.scene.traverse((o) => {
			const { mask } = o.layers, { frustumCulled } = o;
			o.layers.mask = 1;
			o.frustumCulled = false;
			undo.push(() => { o.layers.mask = mask; o.frustumCulled = frustumCulled; });
		});
		try {
			// Full scene + weapons with muzzleLight on (1 full render instead of 2)
			const hideOn = this.weapons.showAll(true);
			try {
				this.composer.render(0);
			} finally {
				hideOn();
			}
			// muzzleLight only lives in Weapons.viewScene, so warm the unlit overlay pass into its HalfFloat target
			const hideOff = this.weapons.showAll(false);
			try {
				if (this.weaponPass) {
					this.weaponPass.render(this.renderer, this.composer.inputBuffer);
					this.renderer.setRenderTarget(null);
				}
			} finally {
				hideOff();
			}
		} finally {
			for (const f of undo) f();
		}
	}

	private setMsaa(samples: number): void {
		const target = this.composer.inputBuffer;
		const n = Math.min(samples, this.renderer.capabilities.maxSamples);
		this.weaponPass?.setSamples(n === 0 ? 0 : Math.min(4, this.renderer.capabilities.maxSamples));
		if (target.samples === n) return;
		target.samples = n;
		target.dispose();
	}

	/** Test hook: 512 no multisampling, 1024 full-resolution ambient occlusion, 1 contact occlusion, 2 reflections, 8 ambient occlusion pass, 16 set dressing, 32 people, 64 architecture, 128 workstations, 256 room culling. */
	setDisabled(bits: number): void {
		this.governor = null; // a test fixes the look
		this.applyQuality(bits);
		this.cullingOff = Boolean(bits & 256);
		this.renderer.setOpaqueSort(bits & 2048 ? (null as never) : nearFirst);
		if (this.dressing) this.dressing.group.visible = !(bits & 16);
		if (this.characters) this.characters.group.visible = !(bits & 32);
		if (this.arch) this.arch.group.visible = !(bits & 64);
		if (this.workstations) this.workstations.group.visible = !(bits & 128);
	}

	/** Automated runs measure and compare, so they keep the reference look. */
	private governor: QualityGovernor | null = navigator.webdriver ? null : new QualityGovernor(START_STEP);
	private applyQuality(bits: number): void {
		this.gi?.setDisabled(bits);
		this.setMsaa(bits & 512 ? 0 : bits & 8192 ? 4 : 2);
		for (const p of this.composer.passes) {
			if (!(p instanceof N8AOPostPass)) continue;
			p.enabled = !(bits & 8);
			p.configuration.halfRes = !(bits & 1024);
			Object.assign(p.configuration, { denoiseIterations: bits & 16384 ? 1 : 2, transparencyAware: Boolean(bits & 32768) });
		}
	}

	get giBusy(): boolean {
		return Boolean(this.gi && (this.gi.busy || (this.metered !== null && !this.metered.size)));
	}

	/** Test hook: raw GPU cost of the light baker. */
	benchmarkGi() {
		return this.gi?.benchmark() ?? null;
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
			geometries: this.renderer.info.memory.geometries,
			textures: this.renderer.info.memory.textures,
			programs: this.renderer.info.programs?.length ?? 0,
			rooms: this.layout?.rooms.length ?? 0,
			agents: this.agentsById.size,
		};
	}

	private loop = () => {
		if (this.disposed) return;
		this.rafId = requestAnimationFrame(this.loop);
		if (this.contextLost) {
			if (this.readyBy !== null && performance.now() > this.readyBy) {
				this.readyBy = null;
				this.loader.complete();
				this.callbacks.onReady();
			}
			return;
		}
		this.timer.update();
		const rawDt = this.timer.getDelta();
		// Loading and the first light pass are slow for other reasons.
		if (this.governor && this.giWarmup === 0 && this.readyBy === null) {
			const bits = this.governor.sample(rawDt * 1000, this.player.getSpeed() < 0.2);
			if (bits !== null) this.applyQuality(bits);
		}
		const fullDt = Math.min(0.05, Math.max(0.001, rawDt));
		const elapsed = this.timer.getElapsed();
		// Only the weapon stops on contact (Weapons.weaponHold). The struck person and the room go on.
		const dt = fullDt;

		if (rawDt > 0.0001) {
			const instMs = rawDt * 1000;
			this.frameMsSmooth += (instMs - this.frameMsSmooth) * 0.08;
			this.fpsSmooth += (1000 / instMs - this.fpsSmooth) * 0.08;
		}

		if (this.layout) {
			if (!this.overviewActive) {
				this.refreshPeopleColliders();
				this.player.update(fullDt, this.layout);
				const isAimingGun = this.weapons.isAiming() && this.weapons.getEquipped() === "gun";
				const targetFov = isAimingGun ? 50 : this.player.isSprinting ? 66 : 62;
				if (Math.abs(this.camera.fov - targetFov) > 0.05) {
					this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-fullDt * 10));
					this.camera.updateProjectionMatrix();
				}
			}
			const yawDelta = this.overviewActive ? 0 : Math.atan2(Math.sin(this.player.yaw - this.lastPlayerYaw), Math.cos(this.player.yaw - this.lastPlayerYaw));
			const pitchDelta = this.overviewActive ? 0 : this.player.pitch - this.lastPlayerPitch;
			this.lastPlayerYaw = this.player.yaw;
			this.lastPlayerPitch = this.player.pitch;
			this.weapons.update(fullDt, elapsed, this.overviewActive ? 0 : this.player.getSpeed(), this.player.bobPhase, {
				yawDelta,
				pitchDelta,
				strafeInput: this.overviewActive ? 0 : this.player.getStrafeInput(),
				verticalVel: this.overviewActive ? 0 : this.player.getVerticalVel(),
				isSprinting: !this.overviewActive && this.player.isSprinting,
			});
			this.dressing?.update(dt);
			this.walls.update(dt);
			this.rubble.update(dt, { x: this.player.pos.x, y: this.player.pos.y - PLAYER_EYE_HEIGHT, z: this.player.pos.z });
			if (this.props && dt > 0) {
				const p = this.player.pos;
				const v = this.lastPropPlayerPos.sub(p).multiplyScalar(-1 / dt);
				// A jump of the camera (teleport) is not a push.
				if (v.lengthSq() > 100) v.set(0, 0, 0);
				this.props.update(dt, p, v);
				if (this.heavies) { this.heavies.player = p; this.heavies.update(dt, this.readyBy === null); this.ceilings?.update(this.readyBy === null); }
				this.lastPropPlayerPos.copy(p);
			}
			const allAgentPos = this.characters?.getAllPositions() ?? [];
			this.arch?.update(dt, elapsed, this.player.pos, this.layout.rooms);
			this.workstations?.update(dt, elapsed, this.agentsById, this.player.pos);
			this.peerSystem?.update(dt, elapsed);
			this.characters?.update(
				dt,
				elapsed,
				this.player.pos,
				this.agentsById,
				(id) => this.audio.getSpeakingAmplitude(id),
				(id, pos, dist, kind) => this.audio.playKeystroke(id, pos, dist, kind),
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
				(id, pos, dist) => this.audio.playChairSwivel(id, pos, dist),
				(kind) => {
					if (this.layout) {
						this.audio.playElevator(kind, { x: 0, y: 1.4, z: this.layout.lobby.maxZ - 0.5 });
						this.arch?.triggerElevatorCycle(kind);
					}
				},
				(pos, impactSpeed) => this.audio.playBodyThud(pos, impactSpeed),
				(pos) => this.audio.playChairKick(pos),
			);
			if (this.characters) {
				this.workstations?.syncChairs(this.characters.getChairPoses());
			}
			this.tubes?.update(dt);
			if (this.power) {
				const wasSwitching = this.power.switching;
				this.power.update(dt, this.player.pos.x, this.player.pos.z);
				if (wasSwitching) {
					// The battery lamps go out just after the mains return.
					this.restGlow = Math.max(0, this.restGlow - dt * 4);
					this.gi?.showSwitch(this.power.lamps, this.restGlow);
					if (!this.power.switching) this.gi?.endSwitch();
				}
				if (this.tripIn !== null && (this.tripIn -= dt) <= 0) {
					this.tripIn = null;
					if (this.power.isPowered && this.layout) {
						this.power.setPower(false, this.player.pos.x, this.player.pos.z);
						this.audio.playRelayClunk(breakerPosition(this.layout));
						this.callbacks.onBreakerTrip?.();
					}
				}
				this.breaker?.update(dt, this.power.isPowered);
				// Eyes: about three seconds to open in the dark, well under one second to close in the light.
				const lit = this.overviewActive ? 1 : this.power.lightLevelAt(this.player.pos.x, this.player.pos.z);
				const target = (this.look.exposure * (this.overviewActive ? 1 : this.roomExposure(lit))) / (0.13 + 0.87 * lit);
				const now = this.renderer.toneMappingExposure;
				const rate = target > now ? 1.2 : 5;
				// After a jump to another place the eye has no time to adapt, so it starts adapted.
				const jumped = Math.hypot(this.player.pos.x - this.eyeAt.x, this.player.pos.z - this.eyeAt.y) > 2 || this.meterFresh;
				this.meterFresh = false;
				this.eyeAt.set(this.player.pos.x, this.player.pos.z);
				const next = jumped && lit > 0.5 ? target : now * (target / now) ** (1 - Math.exp(-dt * rate));
				this.renderer.toneMappingExposure = next;
				this.gi?.setUnlitLevel((this.look.exposure / next) * (0.3 + 0.7 * lit));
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
						this.coffeeBanterTimer = 22 + Math.random() * 25;
						if (nearCoffee) {
							const social = this.characters?.getCoffeeSocialAgents() ?? [];
							if (social.length >= 2) {
								const pairs: Array<[string, string]> = [
									["Is this the good coffee, or the other one?", "It's the other one. It's always the other one."],
									["I heard the tube go again. Was that for you?", "No, thank God. Not before lunch."],
									["So, how's it going over there?", "Oh, you know. It's going."],
									["Did they change the lights in here?", "I think that's just what we look like."],
									["Have you ever walked all the way to the end of that hall?", "Once. There was a meeting room."],
									["Somebody ate my lunch again.", "Did it have your name on it?"],
									["My tests passed on the first try this morning.", "Really? I'd run them again."],
									["You look tired.", "I look like this at home, too."],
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

			// Proximity-gated Conference Room subagent huddle coordination audio
			const huddleTeams = this.characters?.getHuddleTeams() ?? [];
			if (huddleTeams.length > 0 && this.callbacks.onHuddleChatter) {
				let nearTeam: (typeof huddleTeams)[number] | null = null;
				for (const team of huddleTeams) {
					const cRoom = this.layout.conferenceRooms[team.roomIndex];
					if (!cRoom) continue;
					const insideRoom =
						this.player.pos.x >= cRoom.minX &&
						this.player.pos.x <= cRoom.maxX &&
						this.player.pos.z >= cRoom.minZ &&
						this.player.pos.z <= cRoom.maxZ;
					const dCenter = Math.hypot(this.player.pos.x - cRoom.center.x, this.player.pos.z - cRoom.center.z);
					const occluded = !insideRoom && isOccludedByWall(this.layout, this.player.pos.x, this.player.pos.z, cRoom.center.x, cRoom.center.z);
					if (insideRoom || (dCenter <= 7.0 && !occluded)) {
						nearTeam = team;
						// Keep live 3D audio positions updated for every subagent in this room
						for (const m of team.members) {
							this.audio.updateAgentPosition(m.id, m.headPos);
							this.audio.setOcclusion(m.id, occluded);
						}
						break;
					}
				}
				if (nearTeam) {
					if (this.wasNearHuddleRoom !== nearTeam.roomIndex) {
						this.wasNearHuddleRoom = nearTeam.roomIndex;
						this.huddleBanterTimer = Math.min(this.huddleBanterTimer, 1.4);
						this.pendingHuddleReply = null;
					}
					if (this.pendingHuddleReply && this.pendingHuddleReply.roomIndex === nearTeam.roomIndex) {
						this.huddleReplyTimer -= dt;
						if (this.huddleReplyTimer <= 0) {
							const rep = this.pendingHuddleReply;
							this.pendingHuddleReply = null;
							this.callbacks.onHuddleChatter(rep);
						}
					} else {
						this.huddleBanterTimer -= dt;
						if (this.huddleBanterTimer <= 0) {
							this.huddleBanterTimer = 5.5 + Math.random() * 3.5;
							const subVoices = ["af_bella", "am_adam", "af_sarah", "am_michael", "bf_emma", "bm_george"];
							const member = nearTeam.members[this.huddleBanterIdx % nearTeam.members.length]!;
							const leadAgent = this.agentsById.get(nearTeam.leadAgentId);
							const shortTask = (member.label || nearTeam.leadActivity || nearTeam.project)
								.replace(/\s+/g, " ")
								.trim()
								.slice(0, 42);
							const shortLead = (nearTeam.leadActivity || nearTeam.project)
								.replace(/\s+/g, " ")
								.trim()
								.slice(0, 40);
							const exchanges: Array<[string, string]> = [
								["Okay, where are we with this?", "Nearly there. I just want to check one more thing."],
								["Does this look right to you?", "Mostly, yeah. Scroll down a bit. There, that part."],
								["I'm done with my half, I think.", "Great. Send it over and I'll put them together."],
								["Are the tests still running?", "They are. Give it another minute."],
								["Wait, why did we do it this way?", "Good question. I think it was my idea, actually."],
								["Do you want me to take the next one?", "Please. I'm still stuck on this."],
							];
							const [lineA, lineB] = exchanges[this.huddleBanterIdx % exchanges.length]!;
							const leadFirst = this.huddleBanterIdx % 2 === 0;
							this.huddleBanterIdx++;
							const leadInfo = {
								roomIndex: nearTeam.roomIndex,
								speakerId: nearTeam.leadAgentId,
								speakerName: nearTeam.leadName,
								voiceId: leadAgent?.voiceId ?? "am_michael",
								voiceRate: leadAgent?.voiceRate ?? 1.0,
								voicePitch: leadAgent?.voicePitch ?? 1.0,
								pos: nearTeam.leadHeadPos,
							};
							const subInfo = {
								roomIndex: nearTeam.roomIndex,
								speakerId: member.id,
								speakerName: `${member.role.toUpperCase()} (SUBAGENT)`,
								voiceId: subVoices[member.voiceIndex % subVoices.length]!,
								voiceRate: 0.96 + (member.voiceIndex % 3) * 0.05,
								voicePitch: 0.95 + (member.voiceIndex % 4) * 0.03,
								pos: member.headPos,
							};
							const first = leadFirst ? { ...leadInfo, line: lineA } : { ...subInfo, line: lineA };
							const second = leadFirst ? { ...subInfo, line: lineB } : { ...leadInfo, line: lineB };
							this.callbacks.onHuddleChatter(first);
							this.pendingHuddleReply = second;
							this.huddleReplyTimer = 2.6;
						}
					}
				} else {
					this.wasNearHuddleRoom = null;
					this.pendingHuddleReply = null;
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
			const zoneKey = inBoss
				? "boss"
				: inWeapons
					? "weapons"
					: inConf
						? "conf"
						: inCoffee
							? "coffee"
							: room?.id ?? (this.player.pos.z > this.layout.lobby.minZ ? "lobby" : "hall");
			const audioZone: AudioZone = inBoss
				? "boss"
				: inWeapons
					? "weapons"
					: inConf
						? "conf"
						: inCoffee
							? "coffee"
							: room
								? "wing"
								: this.player.pos.z > this.layout.lobby.minZ
									? "lobby"
									: "hall";
			if (audioZone !== this.lastAudioZone) {
				this.lastAudioZone = audioZone;
				this.audio.setZone(audioZone);
			}
			// Subtle smooth per-zone ambient color-temperature grading
			if (this.hemiLight && !this.overviewActive) {
				const targetSky =
					audioZone === "boss"
						? 0xfff0d6
						: audioZone === "coffee"
							? 0xfff5e2
							: audioZone === "weapons"
								? 0xffdfd0
								: audioZone === "conf"
									? 0xe8f6f2
									: 0xeef6f3;
				this.tmpSkyColor.setHex(targetSky);
				this.hemiLight.color.lerp(this.tmpSkyColor, Math.min(1, dt * 1.8));
			}
			const rKey = `${this.overviewActive ? "ov" : zoneKey}:${room?.hasAlert ? 1 : 0}`;
			if (rKey !== this.lastRoomKey) {
				this.lastRoomKey = rKey;
				this.callbacks.onRoomChange(label, Boolean(room?.hasAlert), room?.id ?? null);
			}
		}

		// Throttle shadow-map rendering to 20 Hz and measure accurate full-frame draw stats
		this.frameCounter++;
		if (this.frameCounter % 3 === 0) {
			this.renderer.shadowMap.needsUpdate = true;
		}
		this.renderer.info.reset();
		this.camera.updateMatrixWorld();
		this.culling?.update(this.camera, this.overviewActive || this.cullingOff);
		if (this.gi) {
			// Spend heavily for the first frames after a (re)build, then only when a light changes.
			this.retraceWalls();
			this.gi.setOccluders(this.collectOccluders(), this.camera.position.x, this.camera.position.z);
			this.gi.update(this.camera, this.giWarmup > 0 ? (this.webKit ? 12e6 : 40e6) : 2e6);
			if (this.giWarmup > 0) this.giWarmup--;
		}
		if (this.readyBy !== null && this.gi && !this.gi.lit) {
			const gp = this.gi.initialProgress;
			this.loader.setPhase(
				"gi",
				gp.fraction,
				`Tracing room lighting · pass ${gp.pass} of ${gp.totalPasses}`,
				`${gp.tilesDone} / ${gp.totalTiles} tiles`,
			);
			if (performance.now() <= this.readyBy) return;
		}
		if (this.readyBy !== null && (!this.gi || this.gi.lit || performance.now() > this.readyBy)) {
			if (this.warmupStage === "idle") {
				this.warmupStage = "painted";
				this.loader.setPhase("warmup", 0.35, "Compiling shaders", "Preparing first frame");
				return;
			}
			this.warmupStage = "done";
			this.readyBy = null;
			try {
				if (this.governor) this.applyQuality(QUALITY_STEPS[this.governor.step]!);
				this.drawEverythingOnce();
			} catch (err) {
				console.warn("[office] startup warmup failed:", err);
			} finally {
				this.loader.complete();
				this.callbacks.onReady();
			}
			this.renderer.info.reset();
		}
		if (this.weaponPass) this.weaponPass.enabled = !this.overviewActive && this.weapons.inView;
		this.composer.render(dt);
		this.lastDrawCalls = this.renderer.info.render.calls;
		this.lastTriangles = this.renderer.info.render.triangles;
	};

	dispose(): void {
		this.disposed = true;
		this.emergencyLenses?.geometry.dispose();
		this.emergencyMat?.dispose();
		cancelAnimationFrame(this.rafId);
		window.removeEventListener("resize", this.handleResize);
		this.resizeObserver.disconnect();
		this.timer.dispose();
		this.player.dispose();
		this.audio.dispose();
		this.walls.dispose();
		this.dropHeavies();
		this.rubble.dispose();
		this.arch?.dispose();
		this.workstations?.dispose();
		this.characters?.dispose();
		this.tubes?.dispose();
		this.dressing?.dispose();
		this.props?.dispose();
		this.peerSystem?.dispose();
		this.weapons.dispose();
		this.gi?.dispose();
		this.composer.dispose();
		this.renderer.domElement.removeEventListener("webglcontextlost", this.onContextLost);
		this.renderer.domElement.removeEventListener("webglcontextrestored", this.onContextRestored);
		this.renderer.dispose();
		this.renderer.domElement.remove();
	}
}
