import { rayCapsule } from "./rayCapsule.ts";
import * as THREE from "three";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import type { OfficeAgent } from "../../../src/shared/types.ts";
import type { WeaponKind } from "../../../src/shared/firing.ts";
import type { OfficeAssets } from "./AssetLoader.ts";
import { CHARACTER_CLIPS, type CharacterClipName } from "./characterClips.generated.ts";
import {
	bossStandSlotAt,
	buildAgentWalkPath,
	resolvePlayerCollision,
	type DeskSlot,
	type FloorLayout,
	type Vec3,
} from "./FloorLayout.ts";
import { BodyRig, withSteadyFingers, type BodyInput } from "./characters/BodyRig.ts";
import {
	AGENT_RADIUS,
	resolveAgentOverlaps,
	steerAroundAgents,
	type CrowdAgent,
} from "./characters/CrowdAvoidance.ts";
import { growStrands, strandMap } from "./characters/HairStrands.ts";
import { buildMotions, loadMotion, type MotionLibrary, type MotionName, type Pace } from "./characters/MotionClips.ts";
import { FaceRig } from "./characters/FaceRig.ts";
import { classifyMaterial, enhanceCharacterMaterial, measureFaceFrame } from "./characters/CharacterMaterials.ts";
import {
	applyRagdollImpulse,
	applyRagdollToSkeleton,
	createRagdollFromActor,
	loadRagdollPhysics,
	STEP as RAGDOLL_STEP,
	stepRagdoll,
	type RagdollHitZone,
	type RagdollInstance,
} from "./RagdollPhysics.ts";
import { chairMoves, makeChair, pushChair, rollChair, type ChairBody } from "./ChairBody.ts";

export type ActorLocomotion =
	| "seated"
	| "walking-to-boss"
	| "at-boss-desk"
	| "sprinting-back"
	| "walking-to-conference"
	| "in-meeting"
	| "walking-to-huddle"
	| "subagent-huddle"
	| "walking-to-coffee"
	| "coffee-social"
	| "leaving-to-elevator"
	| "dying";

export type ActorCombatState = "none" | "flinch" | "knocked-down" | "getting-up" | "ko";

export interface ActorSnapshot {
	agentId: string;
	x: number;
	z: number;
	yaw: number;
	locomotion: ActorLocomotion;
	coffeeSlotIndex: number;
	coffeeTableIndex: number;
	coffeeFacingYaw: number;
	folderSlotIndex: number;
	bossStandSlotIndex?: number;
	carryFolder: boolean;
	conferenceTargetYaw: number;
	conferenceSlotIndex: number;
	conferenceRoomIndex: number;
}

const CLIP_NAMES = Object.keys(CHARACTER_CLIPS.clips) as CharacterClipName[];
/** Crossfade length (seconds) into each clip. */
const CLIP_FADE: Record<MotionName, number> = {
	WalkFree: 0.3,
	SprintFree: 0.3,
	SeatedTyping: 0.5,
	SeatedIdle: 0.45,
	SeatedAlertWave: 0.28,
	SeatedTalking: 0.28,
	WalkCarryFolder: 0.28,
	SprintCarryFolder: 0.22,
	StandAtBossDesk: 0.32,
	StandTalking: 0.28,
	StandCoffeeHold: 0.35,
};
/** Seat offset of the procedural fallback pose (the baked seated clips lower the hips themselves). */
const FALLBACK_SEAT_OFFSET = new THREE.Vector3(0, -0.37, 0.04);
/** Time to slide from the stand position onto the chair when a sprint ends. */
const SEATLESS_STEP = 0.62;
const SIT_SLIDE_SECONDS = 0.6;
const WOUND_BONE: Record<RagdollHitZone, string> = {
	head: "Bip01 Head", chest: "Bip01 Spine2", stomach: "Bip01 Spine1", lShoulder: "Bip01 L UpperArm", rShoulder: "Bip01 R UpperArm", lLeg: "Bip01 L Thigh", rLeg: "Bip01 R Thigh",
};
/** Height of the fingertips on a meeting laptop (Architecture.updateConferenceLaptops). */
const LAPTOP_TIP_Y = 0.808;
/** Time from the chair to the feet before the first step. */
const RISE_SECONDS = 0.65;

interface BoneRef {
	bone: THREE.Bone;
	restQuat: THREE.Quaternion;
	restPos: THREE.Vector3;
	/** Rest direction toward primary child bone in model root space (+Z forward, +Y up) */
	restDirModel: THREE.Vector3 | null;
}

interface AgentActor {
	agentId: string;
	deskKey: string;
	root: THREE.Group;
	modelRoot: THREE.Object3D;
	slot: DeskSlot;
	bones: Map<string, BoneRef>;
	badgeSprite: THREE.Sprite;
	badgeCanvas: HTMLCanvasElement;
	badgeCtx: CanvasRenderingContext2D;
	badgeTex: THREE.CanvasTexture;
	badgeScale: number;
	actorIndex: number;
	castingShadow: boolean;
	folderMesh: THREE.Group;
	mugMesh: THREE.Group;
	lastBadgeKey: string;
	phase: number;
	currentYaw: number;
	spawnAnim: number;
	lastTypingTrigger: number;
	/** World-space position of head for spatial audio voice/chimes */
	headPos: THREE.Vector3;
	locomotion: ActorLocomotion;
	path: Vec3[];
	pathIdx: number;
	stridePhase: number;
	folderSlotIndex: number;
	bossStandSlotIndex: number;
	coffeeSlotIndex: number;
	coffeeTableIndex: number;
	coffeeFacingYaw: number;
	carryFolder: boolean;
	conferenceTargetYaw: number;
	conferenceSlotIndex: number;
	conferenceRoomIndex: number;
	lastStepCount: number;
	hp: number;
	maxHp: number;
	lastHitAt: number;
	combatState: ActorCombatState;
	combatTimer: number;
	knockVel: THREE.Vector3;
	knockY: number;
	knockVelY: number;
	knockTilt: number;
	dyingTimer: number;
	dyingDuration: number;
	dyingHitDir: THREE.Vector3;
	dyingStartPos: THREE.Vector3;
	ragdoll: RagdollInstance | null;
	getUpFromQuats: Map<string, THREE.Quaternion> | null;
	getUpFromPos: THREE.Vector3;
	contactShadow: THREE.Mesh;
	/** 1 just after a hit, 0 when the pain is gone: hunched, a hand on the wound, slower. */
	hurt: number;
	woundZone: RagdollHitZone;
	onDeathComplete: (() => void) | null;
	lastAgent: OfficeAgent;
	/** Baked-clip playback; null when the GLB has no usable clips (procedural fallback). */
	mixer: THREE.AnimationMixer | null;
	actions: Partial<Record<MotionName, THREE.AnimationAction>>;
	currentClip: MotionName | null;
	/** Ground speed and length of the walk and run loops of this body, at scale 1. */
	pace: Pace;
	/** Legs run instead of walk. */
	running: boolean;
	/** Eyes, lids, brows and mouth; null when the rig lacks the bones. */
	face: FaceRig | null;
	/** Planted feet, hands on keys, free arms, posture; null when the rig lacks the bones. */
	body: BodyRig | null;
	/** What the eyes rest on now, and for how long. */
	gaze: "work" | "keys" | "player" | "peer" | "away" | "ahead";
	gazeTimer: number;
	gazeAway: THREE.Vector3;
	/** Seconds until the person looks up at the lamps, and how long they stay with it. */
	startleIn: number;
	startleFor: number;
	/** Real ground speed in m/s: ramps up, slows for corners, brakes before the goal. */
	groundSpeed: number;
	velX: number;
	velZ: number;
	breathPhase: number;
	lookYawVel: number;
	lookPitchVel: number;
	lastYaw: number;
	leanPitch: number;
	leanRoll: number;
	keyGap: number;
	lastKeyHand?: number;
	/** Damped spring that carries the push of a hit through chest and head. */
	hitPitch: number;
	hitPitchVel: number;
	hitRoll: number;
	hitRollVel: number;
	hitYaw: number;
	hitYawVel: number;
	/** Tag opacity, 0..1. */
	tagFade: number;
	/** Smoothed additive look-at (radians, model space) layered on top of the clip. */
	lookYaw: number;
	lookPitch: number;
	/** Chest bone rest rotation relative to the actor root: the folder rides on its delta. */
	chestRestInv: THREE.Quaternion | null;
	/** Neck + head + upper spine: `clean` holds the clip pose without additive layers. */
	lookBones: Array<{ bone: THREE.Bone; clean: THREE.Quaternion; share: number }>;
	spine1Clean: { bone: THREE.Bone; clean: THREE.Quaternion } | null;
	spine2Clean: { bone: THREE.Bone; clean: THREE.Quaternion } | null;
	/** Smooth spring-damper seated chair swivel state (prevents snap/clipping!). */
	chairYawVel: number;
	lastTurnSide: number;
	lastSwivelSoundAt: number;
	/** Human micro-behavior states. */
	breathRate: number;
	greetTimer: number;
	greetCooldown: number;
	wasInGreetRange: boolean;
	deskMode: "burst" | "pause" | "think";
	deskModeTimer: number;
	thinkBlend: number;
	neighborId: string | null;
	peerLookTimer: number;
	peerLookCooldown: number;
	sipTimer: number;
	sipCooldown: number;
	handoffTimer: number;
	handoffFolderCommitted: boolean;
	/** Hands on the folder in the last walking pose, in the frame of the person. */
	folderHold: [THREE.Vector3, THREE.Vector3];
	folderTurn: [THREE.Quaternion, THREE.Quaternion];
	elevatorWaitTimer: number;
	/** Seconds left of standing up from the chair. */
	rise: number;
	/** Hysteresis latch for the alert wave. */
	waving: boolean;
	/** Remaining slide from the stand position onto the chair (0 = seated). */
	sitSlide: number;
	sitFrom: THREE.Vector3;
	meetingYaw?: number;
	/** Unique stature scale computed by applyUniqueAppearance; preserved across spawnAnim. */
	baseScale: THREE.Vector3;
	/** Deterministic low-poly seated LOD colors matching unique suit/skin/hair appearance. */
	suitColor: THREE.Color;
	skinColor: THREE.Color;
	hairColor: THREE.Color;
	/** Actor-owned GPU resources (cloned materials, lanyard, folder, fallback meshes) safe to dispose on release. */
	disposables: Array<{ dispose: () => void }>;
}

export interface AgentCharacterSystem {
	group: THREE.Group;
	getActor(agentId: string): AgentActor | undefined;
	getAllPositions(): Array<{ agentId: string; x: number; z: number; locomotion: ActorLocomotion }>;
	exportSnapshots(): ActorSnapshot[];
	restoreSnapshots(snapshots: ActorSnapshot[], layout: FloorLayout): void;
	removeActorImmediately(agentId: string): void;
	syncAgents(
		agents: OfficeAgent[],
		desksByAgent: Map<string, DeskSlot>,
		layout: FloorLayout,
		isInitialLoad: boolean,
	): void;
	startDeliverToBoss(agentId: string, layout: FloorLayout, slotIndex: number): void;
	startSprintBackToDesk(agentId: string, layout: FloorLayout, opts?: { carryFolder?: boolean; force?: boolean }): void;
	startGoToCoffee(agentId: string, layout: FloorLayout, slotIndex: number): void;
	getCoffeeSocialAgents(): Array<{ agentId: string; tableIndex: number }>;
	setCoffeeSpeaker(speakerId: string | null): void;
	engageAgent(agentId: string, durationSec?: number): void;
	/** Chairs that are not in their home pose: turned by the person on them, or rolled away. */
	getChairPoses(): Map<string, { x: number; z: number; yaw: number }>;
	triggerHitReaction(agentId: string, weapon: WeaponKind, hitFromPos: Vec3, onDeathComplete: () => void): boolean;
	raycastAgentHitZone(
		agentId: string,
		rayOrigin: Vec3,
		rayDir: Vec3,
		maxDist: number,
		radiusScale?: number,
	): { zone: RagdollHitZone; hitPos: Vec3; dist: number; headshot: boolean } | null;
	applyWeaponHit(
		agentId: string,
		weapon: WeaponKind,
		hitFromPos: Vec3,
		headshot: boolean,
		layout: FloorLayout,
		heavy?: boolean,
		hitZone?: RagdollHitZone,
	): { hp: number; knockedDown: boolean; ko: boolean; hitZone: RagdollHitZone } | null;
	reviveAgent(agentId: string, layout: FloorLayout): void;
	snapToBossWalkMidway(agentId: string, layout: FloorLayout, frac: number, mode: "walking-to-boss" | "sprinting-back"): void;
	snapAtBossDesk(agentId: string, layout: FloorLayout, slotIndex: number): void;
	moveToConferenceSeats(agentIds: string[], layout: FloorLayout, immediate?: boolean): void;
	returnFromConference(agentIds: string[], layout: FloorLayout): void;
	setMeetingSpeaker(speakerId: string | null, lookAtPlayer: boolean): void;
	/** The lamps of one circuit changed: people stop typing and look up at the lamps, each after their own delay. */
	startle(dark: boolean, x: number, z: number): void;
	/** The desk or the chair of this place is a wreck: who works there stands beside it from now on. */
	loseSeat(deskKey: string, atOnce?: boolean): void;
	/** A meeting table is a wreck. Who sits at it has nothing to type on. */
	loseTable(box: { minX: number; maxX: number; minZ: number; maxZ: number }): void;
	syncSubagentHuddles(
		assignments: Array<{ roomIndex: number; lead: OfficeAgent }>,
		layout: FloorLayout,
		immediate?: boolean,
	): Map<number, Array<{ seatIndex: number; label: string; colorHex?: number }>>;
	getHuddleTeams(): Array<{
		roomIndex: number;
		leadAgentId: string;
		leadName: string;
		project: string;
		leadActivity: string | null;
		leadHeadPos: Vec3;
		members: Array<{ id: string; role: string; label: string; headPos: Vec3; voiceIndex: number }>;
	}>;
	getHuddleMemberHeadPos(memberId: string): Vec3 | null;
	setHuddleSpeaker(memberId: string | null): void;
	update(
		dt: number,
		elapsed: number,
		playerPos: THREE.Vector3,
		agentsById: Map<string, OfficeAgent>,
		getSpeakingAmp: (agentId: string) => number,
		onKeystroke: (agentId: string, pos: THREE.Vector3, dist: number, kind?: "key" | "space" | "return") => void,
		onFolderDropped: (agentId: string, slotIndex: number) => void,
		onReturnedToDesk: (agentId: string) => void,
		onFootstep?: (agentId: string, pos: THREE.Vector3, sprinting: boolean, dist: number) => void,
		overviewMode?: boolean,
		onChairSwivel?: (agentId: string, pos: THREE.Vector3, dist: number) => void,
		onElevatorMotion?: (kind: "arrive" | "depart", agentId: string) => void,
		onBodyImpact?: (pos: Vec3, impactSpeed: number) => void,
		onChairKick?: (pos: Vec3) => void,
	): void;
	dispose(): void;
}

function normBone(name: string): string {
	return name.replace(/[\s_]+/g, "_").toLowerCase();
}

function getBone(bones: Map<string, BoneRef>, name: string): BoneRef | undefined {
	return bones.get(normBone(name));
}

function normalizeAngle(angle: number): number {
	let a = angle;
	while (a > Math.PI) a -= Math.PI * 2;
	while (a < -Math.PI) a += Math.PI * 2;
	return a;
}

/**
 * Apply a yaw/pitch/roll offset expressed in MODEL space (+Z forward, +Y up, +X left)
 * cleanly onto any bone regardless of FBX/Bip01 local axis orientation!
 */
function applyModelSpaceEulerOffset(
	boneRef: BoneRef | undefined,
	modelRoot: THREE.Object3D,
	pitch: number,
	yaw: number,
	roll = 0,
) {
	if (!boneRef) return;
	const b = boneRef.bone;
	const parent = b.parent;
	if (!parent) return;
	parent.updateWorldMatrix(true, false);
	modelRoot.updateWorldMatrix(true, false);

	const modelQuat = new THREE.Quaternion();
	modelRoot.getWorldQuaternion(modelQuat);
	const parentWorldQuat = new THREE.Quaternion();
	parent.getWorldQuaternion(parentWorldQuat);

	const offsetModel = new THREE.Quaternion().setFromEuler(
		new THREE.Euler(pitch, yaw, roll, "YXZ"),
	);
	const offsetWorld = modelQuat
		.clone()
		.multiply(offsetModel)
		.multiply(modelQuat.clone().invert());
	const desiredLocal = parentWorldQuat
		.clone()
		.invert()
		.multiply(offsetWorld)
		.multiply(parentWorldQuat)
		.multiply(boneRef.restQuat.clone());
	b.quaternion.copy(desiredLocal);
	b.updateWorldMatrix(true, true);
}

/**
 * Rotate a bone so its ACTUAL measured rest direction (`restDirModel`, derived from
 * real child bone world position at bind pose) aims along `targetDirModel` in model space.
 * Zero guesswork on FBX/Bip01 local axis conventions!
 */
function aimBoneInModelSpace(
	boneRef: BoneRef | undefined,
	modelRoot: THREE.Object3D,
	targetDirModel: THREE.Vector3,
	weight = 1.0,
) {
	if (!boneRef || !boneRef.restDirModel) return;
	const b = boneRef.bone;
	const parent = b.parent;
	if (!parent) return;

	// Current direction of bone in world space if we had its rest quat inside current parent world matrix
	parent.updateWorldMatrix(true, false);
	modelRoot.updateWorldMatrix(true, false);

	const modelQuat = new THREE.Quaternion();
	modelRoot.getWorldQuaternion(modelQuat);
	const parentWorldQuat = new THREE.Quaternion();
	parent.getWorldQuaternion(parentWorldQuat);

	// Convert desired model-space direction into world space
	const targetWorldDir = targetDirModel.clone().normalize().applyQuaternion(modelQuat);
	// Rest child vector in world space given CURRENT parent world transform:
	// First compute rest local child direction relative to parent rest:
	// We stored restDirModel in model rest space when root was unrotated -> map via modelQuat.
	const currentRestWorldDir = boneRef.restDirModel.clone().normalize().applyQuaternion(modelQuat);
	// Better: use actual live vector to first child when we know parent's rotation delta
	const childBone = b.children.find((c) => (c as THREE.Bone).isBone);
	let liveFromWorldDir = currentRestWorldDir;
	if (childBone) {
		b.quaternion.copy(boneRef.restQuat);
		b.updateWorldMatrix(true, true);
		const bp = new THREE.Vector3();
		const cp = new THREE.Vector3();
		b.getWorldPosition(bp);
		childBone.getWorldPosition(cp);
		const v = cp.sub(bp);
		if (v.lengthSq() > 1e-6) liveFromWorldDir = v.normalize();
	}

	const worldDelta = new THREE.Quaternion().setFromUnitVectors(liveFromWorldDir, targetWorldDir);
	const invParent = parentWorldQuat.clone().invert();
	const desiredLocal = invParent.multiply(worldDelta).multiply(parentWorldQuat).multiply(boneRef.restQuat.clone());
	b.quaternion.copy(boneRef.restQuat).slerp(desiredLocal, weight);
	b.updateWorldMatrix(true, true);
}

/**
 * Layer a model-space rotation ON TOP of a bone's current (clip-driven) pose.
 * Unlike applyModelSpaceEulerOffset it keeps the animated quaternion as its base.
 */
function addModelSpaceOffset(bone: THREE.Bone, modelQuat: THREE.Quaternion, offsetModel: THREE.Quaternion) {
	const parent = bone.parent;
	if (!parent) return;
	parent.getWorldQuaternion(_tmpParentQuat);
	_tmpOffset.copy(modelQuat).multiply(offsetModel).multiply(_tmpInv.copy(modelQuat).invert());
	_tmpLocal.copy(_tmpParentQuat).invert().multiply(_tmpOffset).multiply(_tmpParentQuat);
	// The stature scale is not uniform, so world quaternions are not exactly unit length.
	bone.quaternion.premultiply(_tmpLocal).normalize();
	bone.updateWorldMatrix(false, true);
}
const _tmpParentQuat = new THREE.Quaternion();
const _tmpOffset = new THREE.Quaternion();
const _tmpInv = new THREE.Quaternion();
const _tmpLocal = new THREE.Quaternion();

function drawStatusBadge(
	ctx: CanvasRenderingContext2D,
	w: number,
	h: number,
	agent: OfficeAgent,
	pulse: number,
	hpFrac = 1,
	isKo = false,
) {
	ctx.clearRect(0, 0, w, h);
	if (isKo) {
		ctx.fillStyle = "rgba(128, 12, 24, 0.96)";
		ctx.fillRect(32, 16, w - 64, h - 32);
		ctx.strokeStyle = "#ffbe5c";
		ctx.lineWidth = 5;
		ctx.strokeRect(32, 16, w - 64, h - 32);
		ctx.fillStyle = "#ffe5e8";
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.font = '700 28px "SF Mono", Menlo, monospace';
		ctx.fillText("KO · TERMINATE?", w * 0.5, h * 0.5 - 8);
		ctx.font = '500 18px "Helvetica Neue", Arial, sans-serif';
		ctx.fillStyle = "#ffd8a8";
		ctx.fillText(agent.name.slice(0, 22), w * 0.5, h * 0.5 + 24);
		return;
	}
	const isAlert = agent.status === "needs-you" || agent.needsYou !== null;
	const isBusy = agent.status === "busy";

	const drawHpBar = (x: number, y: number, bw: number) => {
		if (hpFrac >= 0.999) return;
		ctx.fillStyle = "rgba(0,0,0,0.72)";
		ctx.fillRect(x, y, bw, 8);
		const pct = Math.max(0, Math.min(1, hpFrac));
		ctx.fillStyle = pct > 0.5 ? "#5ef2c2" : pct > 0.25 ? "#ffbe5c" : "#ff3b4d";
		ctx.fillRect(x + 1, y + 1, Math.max(0, (bw - 2) * pct), 6);
	};

	if (isAlert) {
		ctx.fillStyle = pulse > 0.5 ? "rgba(182, 14, 34, 0.96)" : "rgba(128, 10, 26, 0.95)";
		ctx.fillRect(8, 8, w - 16, h - 16);
		ctx.strokeStyle = "#ff7884";
		ctx.lineWidth = 5;
		ctx.strokeRect(8, 8, w - 16, h - 16);

		ctx.fillStyle = "#ffffff";
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.font = '700 28px "SF Mono", Menlo, monospace';
		const reason =
			agent.needsYou?.reason === "approval"
				? "! APPROVAL NEEDED"
				: agent.needsYou?.reason === "asked"
					? "? QUESTION FOR YOU"
					: "! NEEDS OPERATOR";
		ctx.fillText(reason, w * 0.5, 44);
		ctx.fillStyle = "#ffd6da";
		ctx.font = '500 20px "Helvetica Neue", Helvetica, Arial, sans-serif';
		const rawSub = agent.needsYou?.detail ?? agent.name;
		let sub = rawSub;
		const maxW = w - 56;
		if (ctx.measureText(sub).width > maxW) {
			const words = rawSub.split(/\s+/);
			let fit = "";
			for (const word of words) {
				const candidate = fit ? `${fit} ${word}` : word;
				if (ctx.measureText(`${candidate}…`).width <= maxW) fit = candidate;
				else break;
			}
			sub = fit ? `${fit}…` : `${rawSub.slice(0, 28)}…`;
		}
		ctx.fillText(sub, w * 0.5, 86);
		drawHpBar(28, h - 20, w - 56);
		return;
	}

	// Compact subtle name & status pill above agent
	ctx.fillStyle = "rgba(8, 28, 23, 0.82)";
	ctx.fillRect(64, 24, w - 128, h - 48);
	ctx.strokeStyle = hpFrac < 0.999 ? "#ff6e7b" : isBusy ? "#5ef2c2" : "rgba(158, 200, 186, 0.55)";
	ctx.lineWidth = 3;
	ctx.strokeRect(64, 24, w - 128, h - 48);

	ctx.fillStyle = isBusy ? "#5ef2c2" : "#9ec8ba";
	ctx.beginPath();
	ctx.arc(96, h * 0.5, 10, 0, Math.PI * 2);
	ctx.fill();

	ctx.textAlign = "left";
	ctx.textBaseline = "middle";
	ctx.fillStyle = "#e4faf2";
	ctx.font = '600 24px "Helvetica Neue", Helvetica, Arial, sans-serif';
	ctx.fillText(agent.name.slice(0, 16), 120, h * 0.5 - 2);

	ctx.textAlign = "right";
	ctx.fillStyle = isBusy ? "#66ffd0" : "#9ec8ba";
	ctx.font = '600 18px "SF Mono", Menlo, monospace';
	ctx.fillText(agent.harness.toUpperCase(), w - 84, h * 0.5);
	drawHpBar(78, h - 34, w - 156);
}

/**
 * Fallback procedural humanoid (only used if a GLB fails to load).
 */
function buildFallbackActor(disposables: Array<{ dispose: () => void }>): THREE.Group {
	const g = new THREE.Group();
	const suit = new THREE.MeshStandardMaterial({ color: 0x1f282a, roughness: 0.85 });
	const shirt = new THREE.MeshStandardMaterial({ color: 0xdfe4e2, roughness: 0.8 });
	const skin = new THREE.MeshStandardMaterial({ color: 0xd4a98c, roughness: 0.65 });
	const torsoGeo = new THREE.BoxGeometry(0.36, 0.52, 0.22);
	const headGeo = new THREE.SphereGeometry(0.11, 20, 16);
	const legsGeo = new THREE.BoxGeometry(0.32, 0.16, 0.44);
	disposables.push(suit, shirt, skin, torsoGeo, headGeo, legsGeo);
	const torso = new THREE.Mesh(torsoGeo, shirt);
	torso.position.set(0, 0.78, 0);
	torso.castShadow = true;
	g.add(torso);
	const head = new THREE.Mesh(headGeo, skin);
	head.position.set(0, 1.18, 0);
	head.castShadow = true;
	g.add(head);
	const legs = new THREE.Mesh(legsGeo, suit);
	legs.position.set(0, 0.48, 0.18);
	g.add(legs);
	return g;
}

const SUIT_PALETTES = [
	0x3f474d, // Charcoal
	0x2c3c54, // Midnight navy
	0x592c34, // Burgundy wool
	0x2b4538, // Forest tweed
	0x4d3c2e, // Espresso brown
	0x24464c, // Petrol teal
	0x43354b, // Plum slate
	0x6e5f4b, // Warm camel
	0x464a4f, // Graphite
	0x2f3352, // Deep indigo
];
const SKIN_PALETTES = [0xd8b094, 0xc7997a, 0x8f6248, 0xe2c2aa];
const HAIR_PALETTES = [0x1b1614, 0x3b2a1e, 0x6b4c32, 0x252228];

const LANYARD_COLORS = [0x5ef2c2, 0x74b9ff, 0xffbe5c, 0xff6b81, 0xa29bfe, 0x55efc4];

function seededHash(s: string): number {
	let h = 2166136261;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

/**
 * Give every agent a unique executive look:
 *  - Cloned materials (never mutates shared GLTF mats) with skin, hair, eye and wool shading; the suit is dyed with one of 10 palettes
 *  - Subtle stature variation (height 0.96..1.04)
 *  - Deterministic brass/tortoise eyeglasses (~45% of agents) attached to Bip01 Head
 *  - Project-coded Lumon lanyard & white ID badge attached to Bip01 Spine2
 */
function applyUniqueAppearance(
	modelRoot: THREE.Object3D,
	bones: Map<string, BoneRef>,
	seed: number,
	projectSeed: number,
	disposables: Array<{ dispose: () => void }>,
	isSubagent = false,
): void {
	const suitTint = new THREE.Color(isSubagent ? 0x224a52 : SUIT_PALETTES[seed % SUIT_PALETTES.length]!);
	const lanyardHex = isSubagent ? 0x5ce1e6 : LANYARD_COLORS[projectSeed % LANYARD_COLORS.length]!;

	const face = measureFaceFrame(modelRoot);
	// Before the materials are replaced: the strands read the maps of the model.
	const headParts: THREE.SkinnedMesh[] = [];
	modelRoot.traverse((o) => {
		const name = (o as THREE.SkinnedMesh).isSkinnedMesh && !Array.isArray((o as THREE.Mesh).material) ? ((o as THREE.Mesh).material as THREE.Material).name : "";
		if (/head|scalp|opacity/i.test(name)) headParts.push(o as THREE.SkinnedMesh);
	});
	const headMesh = headParts.find((m) => /head/i.test((m.material as THREE.Material).name));
	const strands = face && headMesh ? growStrands(headMesh, headParts.filter((m) => m !== headMesh), face) : null;
	if (face && strands) {
		face.hairColor.copy(strands.color);
		const lum = 0.2126 * strands.color.r + 0.7152 * strands.color.g + 0.0722 * strands.color.b;
		face.hairGain = Math.max(1.15, Math.min(3, 0.06 / Math.max(lum, 0.005)));
	}
	const hairSource = headParts.find((m) => /opacity/i.test((m.material as THREE.Material).name))?.material as THREE.MeshStandardMaterial | undefined;

	modelRoot.traverse((obj) => {
		if (!(obj as THREE.Mesh).isMesh) return;
		const m = obj as THREE.Mesh;
		const isArray = Array.isArray(m.material);
		const origMats = isArray ? (m.material as THREE.Material[]) : [m.material as THREE.Material];
		const clonedMats = origMats.map((mat) => {
			if (!(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) return mat;
			const std = (mat as THREE.MeshStandardMaterial).clone();
			disposables.push(std);
			const ml = std.name.toLowerCase();
			if (ml.includes("opacity")) {
				// Alpha-cutout hair cards export cleanly with depthWrite so stacked strands never show translucent seams
				std.alphaTest = 0.45;
				std.alphaToCoverage = true;
				std.transparent = false;
				std.depthWrite = true;
				std.side = THREE.DoubleSide;
			} else if (ml.includes("glasses")) {
				std.transparent = true;
				std.depthWrite = false;
			}
			const kind = classifyMaterial(std.name);
			if (kind === null) std.color.lerp(suitTint, isSubagent ? 0.52 : 0.36);
			else if (kind !== "glasses" && kind !== "shoes") enhanceCharacterMaterial(std, kind, face, suitTint, isSubagent ? 0.9 : 0.72);
			return std;
		});
		m.material = isArray ? clonedMats : clonedMats[0]!;
	});

	const skull = headMesh?.skeleton.bones.findIndex((b) => normBone(b.name) === "bip01_head") ?? -1;
	if (strands && face && headMesh && hairSource && skull >= 0) {
		const mat = hairSource.clone();
		disposables.push(mat);
		mat.name = "hair_strands";
		mat.map = strandMap();
		mat.normalMap = mat.roughnessMap = mat.metalnessMap = mat.alphaMap = null;
		mat.color.copy(strands.color);
		mat.vertexColors = true;
		mat.transparent = false;
		mat.depthWrite = true;
		// Real coverage per sample; the shader drops empty texels for targets without multisampling.
		mat.alphaTest = 0;
		mat.alphaToCoverage = true;
		mat.side = THREE.DoubleSide;
		enhanceCharacterMaterial(mat, "hair", { ...face, hairColor: new THREE.Color(0, 0, 0) }, suitTint, 0);
		const mesh = new THREE.Mesh(strands.geometry, mat);
		mesh.name = "HairStrands";
		mesh.castShadow = false;
		mesh.receiveShadow = true;
		// Rigid with the skull: from the bind space of the head mesh to the bone.
		mesh.matrixAutoUpdate = false;
		mesh.matrix.copy(headMesh.skeleton.boneInverses[skull]!).multiply(headMesh.bindMatrix);
		headMesh.skeleton.bones[skull]!.add(mesh);
	}

	// Color-coded Lumon ID badge & lanyard attached to Bip01 Spine2 in upright model-space meters.
	// Note: Rocketbox Bip01 Spine2 carries a 0.01 centimeter scale and rotated local axes
	// (+X up, +Y forward, +Z left), so we transform from unscaled model space into bone local space
	// BEFORE applying stature scaling on modelRoot.
	const spine2 = getBone(bones, "Bip01 Spine2") ?? getBone(bones, "Bip01 Spine1");
	if (spine2) {
		modelRoot.updateMatrixWorld(true);
		const spinePosInModel = new THREE.Vector3().setFromMatrixPosition(spine2.bone.matrixWorld);
		modelRoot.worldToLocal(spinePosInModel);
		const modelToBone = new THREE.Matrix4()
			.copy(spine2.bone.matrixWorld)
			.invert()
			.multiply(modelRoot.matrixWorld);
		const offsetMat = new THREE.Matrix4().makeTranslation(
			spinePosInModel.x + 0.08,
			spinePosInModel.y + 0.01,
			spinePosInModel.z + 0.088,
		);

		const lanyard = new THREE.Group();
		lanyard.name = "LumonLanyard";
		const strapMat = new THREE.MeshStandardMaterial({ color: lanyardHex, roughness: 0.6 });
		const badgeMat = new THREE.MeshStandardMaterial({ color: 0xf4f7f5, roughness: 0.42 });
		const badgeGeo = new THREE.BoxGeometry(0.050, 0.068, 0.006);
		const stripGeo = new THREE.BoxGeometry(0.051, 0.015, 0.007);
		disposables.push(strapMat, badgeMat, badgeGeo, stripGeo);
		const badge = new THREE.Mesh(badgeGeo, badgeMat);
		const strip = new THREE.Mesh(stripGeo, strapMat);
		strip.position.set(0, 0.027, 0.002);
		lanyard.add(badge, strip);
		lanyard.applyMatrix4(modelToBone.multiply(offsetMat));
		spine2.bone.add(lanyard);
	}

	// Subtle stature differentiation
	const hScale = isSubagent ? 0.96 : 0.96 + ((seed >>> 3) % 9) * 0.01;
	const wScale = isSubagent ? 0.96 : 0.97 + ((seed >>> 7) % 7) * 0.01;
	modelRoot.scale.set(wScale, hScale, wScale);
}

/** Extra bend while a person pushes up from the floor (model space pitch, radians). */
const GET_UP_CROUCH: ReadonlyArray<readonly [string, number]> = [
	["Bip01 Spine1", 0.42], ["Bip01 Head", -0.25], ["Bip01 L Thigh", -0.52], ["Bip01 R Thigh", -0.42], ["Bip01 L Calf", 0.68], ["Bip01 R Calf", 0.58],
];
/** Bones that may touch the carpet, with the flesh and shoe below the joint in metres. */
const FLOOR_POINTS: ReadonlyArray<readonly [string, number]> = [
	["Bip01 L Foot", 0.095], ["Bip01 R Foot", 0.095], ["Bip01 L Toe0", 0.005], ["Bip01 R Toe0", 0.005], ["Bip01 L Calf", 0.06], ["Bip01 R Calf", 0.06],
	["Bip01 L Hand", 0.03], ["Bip01 R Hand", 0.03], ["Bip01 Pelvis", 0.1],
];
/** How a push spreads up the body. */
const ZONE_BONE: Record<RagdollHitZone, string> = {
	head: "Bip01 Head", chest: "Bip01 Spine2", stomach: "Bip01 Spine1",
	lShoulder: "Bip01 L UpperArm", rShoulder: "Bip01 R UpperArm", lLeg: "Bip01 L Calf", rLeg: "Bip01 R Calf",
};
/** Clips that only some models have, with the clip to use in their place. */
const CLIP_STAND_IN: Partial<Record<MotionName, MotionName>> = {
	WalkFree: "WalkCarryFolder", SprintFree: "SprintCarryFolder",
	SeatedTalking: "SeatedIdle", StandTalking: "StandAtBossDesk", StandCoffeeHold: "StandAtBossDesk",
};

const HIT_CHAIN: ReadonlyArray<readonly [string, number]> = [["Bip01 Spine1", 0.6], ["Bip01 Spine2", 0.4], ["Bip01 Head", 0.8]];

export function buildAgentCharacters(assets: OfficeAssets, maxAniso = 8): AgentCharacterSystem {
	const group = new THREE.Group();
	group.name = "LumonAgents";
	const actors = new Map<string, AgentActor>();
	let nextActorIndex = 0;
	let mixerFrame = 0;
	let motion: MotionLibrary | null = null;
	const motionCache = new Map<number, ReturnType<typeof buildMotions>>();
	const motionWaiting = new Set<AgentActor>();
	void loadRagdollPhysics();
	void loadMotion().then((lib) => {
		if (!lib) return;
		motion = lib;
		for (const actor of actors.values()) motionWaiting.add(actor);
	});
	/** View of the player, taken from the camera that draws the people. */
	const viewFrom = new THREE.Vector3();
	const viewDir = new THREE.Vector3(0, 0, -1);
	const tagEye = new THREE.Vector3();
	/** A name appears over a head only when the player looks at that person from up to 5 m. */
	const stepTag = (actor: Pick<AgentActor, "headPos" | "tagFade" | "badgeSprite" | "root">, dt: number, dist: number, down = false) => {
		// A person on the floor is a person, not an entry in a list.
		if (down) {
			actor.tagFade = 0;
			actor.badgeSprite.visible = false;
			return;
		}
		tagEye.copy(actor.headPos).sub(viewFrom);
		// Aim at the head or at the chest: use the nearest point of the body axis.
		const along = Math.hypot(tagEye.x, tagEye.z);
		const slope = Math.max(tagEye.y - 0.55, Math.min(tagEye.y + 0.2, (viewDir.y / Math.max(0.2, Math.hypot(viewDir.x, viewDir.z))) * along));
		tagEye.y = slope;
		const looked = dist > 0.9 && dist < 5 && tagEye.normalize().dot(viewDir) > Math.cos(Math.atan2(0.3, dist) + 0.02);
		actor.tagFade += ((looked ? 1 : 0) - actor.tagFade) * (1 - Math.exp(-dt * (looked ? 9 : 5)));
		actor.badgeSprite.visible = actor.tagFade > 0.03;
		if (!actor.badgeSprite.visible) return;
		actor.badgeSprite.material.opacity = actor.tagFade;
		// Over the crown, with constant size on the screen from 2 m on.
		actor.badgeSprite.position.set(actor.headPos.x, actor.headPos.y + 0.29, actor.headPos.z);
		actor.root.worldToLocal(actor.badgeSprite.position);
		const size = 0.15 + 0.045 * Math.min(5, dist);
		actor.badgeSprite.scale.set(size, size * 0.25, 1);
	};
	let coffeeSpeakerId: string | null = null;
	let liveLayoutRef: FloorLayout | null = null;
	/** Chairs that left their home pose, by desk key. */
	const chairs = new Map<string, ChairBody>();
	const chairKicks: Vec3[] = [];

	// Reusable temp math objects (zero per-frame GC allocations!)
	const tmpVec = new THREE.Vector3();
	const tmpDir = new THREE.Vector3();

	// Shared instanced seated LOD proxies for distant (>18m) or mega-overview actors
	const MAX_LOD = 256;
	const lodDisposables: Array<{ dispose: () => void }> = [];
	// Shared soft radial contact shadow disc grounded under every character's feet/pelvis
	const shadowCanvas = document.createElement("canvas");
	shadowCanvas.width = 128;
	shadowCanvas.height = 128;
	const sCtx = shadowCanvas.getContext("2d")!;
	const sGrad = sCtx.createRadialGradient(64, 64, 4, 64, 64, 60);
	sGrad.addColorStop(0, "rgba(0,0,0,0.52)");
	sGrad.addColorStop(0.55, "rgba(0,0,0,0.22)");
	sGrad.addColorStop(1, "rgba(0,0,0,0)");
	sCtx.fillStyle = sGrad;
	sCtx.fillRect(0, 0, 128, 128);
	const shadowTex = new THREE.CanvasTexture(shadowCanvas);
	const contactShadowGeo = new THREE.PlaneGeometry(0.92, 0.92);
	contactShadowGeo.rotateX(-Math.PI / 2);
	const contactShadowMat = new THREE.MeshBasicMaterial({
		map: shadowTex,
		transparent: true,
		depthWrite: false,
		polygonOffset: true,
		polygonOffsetFactor: -1,
	});
	lodDisposables.push(shadowTex, contactShadowGeo, contactShadowMat);
	group.userData.paintedShadow = contactShadowMat; // hidden when the light is traced
	const lodSuitMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86 });
	const lodSkinMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.62 });
	const lodHairMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78 });
	const lodTorsoGeo = new THREE.CylinderGeometry(0.165, 0.145, 0.48, 10);
	const lodLegsGeo = new THREE.BoxGeometry(0.32, 0.16, 0.36);
	const lodArmsGeo = new THREE.BoxGeometry(0.38, 0.11, 0.34);
	const lodHeadGeo = new THREE.SphereGeometry(0.105, 10, 8);
	const lodHairGeo = new THREE.SphereGeometry(0.113, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.62);
	lodDisposables.push(lodSuitMat, lodSkinMat, lodHairMat, lodTorsoGeo, lodLegsGeo, lodArmsGeo, lodHeadGeo, lodHairGeo);
	const mkLod = (geo: THREE.BufferGeometry, mat: THREE.Material, name: string, pos: [number, number, number], rotX = 0) => {
		const mesh = new THREE.InstancedMesh(geo, mat, MAX_LOD);
		mesh.name = name;
		mesh.count = 0;
		mesh.visible = false;
		mesh.frustumCulled = false;
		mesh.castShadow = false;
		mesh.receiveShadow = true;
		mesh.setColorAt(0, new THREE.Color(0xffffff));
		group.add(mesh);
		lodDisposables.push(mesh);
		const local = new THREE.Matrix4().compose(
			new THREE.Vector3(pos[0], pos[1], pos[2]),
			new THREE.Quaternion().setFromEuler(new THREE.Euler(rotX, 0, 0)),
			new THREE.Vector3(1, 1, 1),
		);
		return { mesh, local };
	};
	const lodTorso = mkLod(lodTorsoGeo, lodSuitMat, "LodSeatedTorso", [0, 0.76, -0.02], 0.12);
	const lodLegs = mkLod(lodLegsGeo, lodSuitMat, "LodSeatedLegs", [0, 0.49, 0.14]);
	const lodArms = mkLod(lodArmsGeo, lodSuitMat, "LodSeatedArms", [0, 0.77, 0.22]);
	const lodHead = mkLod(lodHeadGeo, lodSkinMat, "LodSeatedHead", [0, 1.20, 0.03]);
	const lodHair = mkLod(lodHairGeo, lodHairMat, "LodSeatedHair", [0, 1.22, 0.01]);
	const lodRootMat = new THREE.Matrix4();
	const lodPartMat = new THREE.Matrix4();
	const lodYAxis = new THREE.Vector3(0, 1, 0);
	const lodQuat = new THREE.Quaternion();

	const CHILD_HINT: Record<string, string> = {
		"Bip01 L Thigh": "Bip01 L Calf",
		"Bip01 R Thigh": "Bip01 R Calf",
		"Bip01 L Calf": "Bip01 L Foot",
		"Bip01 R Calf": "Bip01 R Foot",
		"Bip01 L UpperArm": "Bip01 L Forearm",
		"Bip01 R UpperArm": "Bip01 R Forearm",
		"Bip01 L Forearm": "Bip01 L Hand",
		"Bip01 R Forearm": "Bip01 R Hand",
	};

	const measureRestBoneDirs = (modelRoot: THREE.Object3D, bones: Map<string, BoneRef>): void => {
		modelRoot.updateMatrixWorld(true);
		const bp = new THREE.Vector3();
		const cp = new THREE.Vector3();
		for (const [bName, cName] of Object.entries(CHILD_HINT)) {
			const bRef = getBone(bones, bName);
			const cRef = getBone(bones, cName);
			if (bRef && cRef) {
				bRef.bone.getWorldPosition(bp);
				cRef.bone.getWorldPosition(cp);
				const dir = cp.sub(bp);
				if (dir.lengthSq() > 1e-6) bRef.restDirModel = dir.normalize();
			}
		}
	};

	const createActor = (agent: OfficeAgent, slot: DeskSlot, badgeScale: number): AgentActor => {
		const root = new THREE.Group();
		root.name = `Agent_${agent.id}`;
		root.position.set(slot.seatPos.x, 0, slot.seatPos.z);
		root.rotation.y = slot.facingYaw;

		const refinerGltf =
			assets.models.refiners[agent.avatarIndex % Math.max(1, assets.models.refiners.length)] ??
			assets.models.refiners.find((g) => g !== null) ??
			null;

		let modelRoot: THREE.Object3D;
		const bones = new Map<string, BoneRef>();
		const disposables: Array<{ dispose: () => void }> = [];

		if (refinerGltf) {
			modelRoot = SkeletonUtils.clone(refinerGltf.scene);
			// Ensure realistic materials (avoid shiny plastic hair/skin under bright fluorescents)
			modelRoot.traverse((obj) => {
				if ((obj as THREE.Mesh).isMesh) {
					const m = obj as THREE.Mesh;
					m.castShadow = true;
					m.receiveShadow = true;
					// Prevent frustum-culling disappearance on skinned characters when seated
					m.frustumCulled = false;
				}
				if ((obj as THREE.Bone).isBone) {
					bones.set(normBone(obj.name), {
						bone: obj as THREE.Bone,
						restQuat: obj.quaternion.clone(),
						restPos: obj.position.clone(),
						restDirModel: null,
					});
				}
			});
			applyUniqueAppearance(
				modelRoot,
				bones,
				agent.appearanceSeed ?? seededHash(agent.id),
				seededHash(agent.project),
				disposables,
				false,
			);
			// Measure exact rest-pose limb directions directly from live skeleton hierarchy
			measureRestBoneDirs(modelRoot, bones);
		} else {
			modelRoot = buildFallbackActor(disposables);
		}
		const baseScale = modelRoot.scale.clone();

		root.add(modelRoot);

		// Baked NLA clips (SeatedTyping, WalkCarryFolder, …) play through one mixer per actor.
		let mixer: THREE.AnimationMixer | null = null;
		let face: FaceRig | null = null;
		let body: BodyRig | null = null;
		const actions: AgentActor["actions"] = {};
		const lookBones: AgentActor["lookBones"] = [];
		let spine1Clean: AgentActor["spine1Clean"] = null;
		let spine2Clean: AgentActor["spine2Clean"] = null;
		let chestRestInv: THREE.Quaternion | null = null;
		if (refinerGltf && refinerGltf.animations.length > 0) {
			mixer = new THREE.AnimationMixer(modelRoot);
			for (const name of CLIP_NAMES) {
				const clip = THREE.AnimationClip.findByName(refinerGltf.animations, name);
				if (!clip) continue;
				const action = mixer.clipAction(name === "SeatedTyping" ? withSteadyFingers(clip) : clip);
				action.setLoop(THREE.LoopRepeat, Infinity);
				actions[name] = action;
			}
			root.updateMatrixWorld(true);
			const rigSeed = seededHash(`${agent.id}:rig`);
			face = FaceRig.create(modelRoot, bones, rigSeed);
			body = BodyRig.create(modelRoot, bones, actions.SeatedTyping?.getClip() ?? null, rigSeed);
			const chest = getBone(bones, "Bip01 Spine2");
			if (chest) {
				const rootQ = root.getWorldQuaternion(new THREE.Quaternion());
				chestRestInv = rootQ.invert().multiply(chest.bone.getWorldQuaternion(new THREE.Quaternion())).invert();
				spine2Clean = { bone: chest.bone, clean: chest.bone.quaternion.clone() };
			}
			const sp1 = getBone(bones, "Bip01 Spine1");
			if (sp1) spine1Clean = { bone: sp1.bone, clean: sp1.bone.quaternion.clone() };
			for (const [boneName, share] of [["Bip01 Neck", 0.36], ["Bip01 Head", 0.64]] as const) {
				const ref = getBone(bones, boneName);
				if (ref) lookBones.push({ bone: ref.bone, clean: ref.bone.quaternion.clone(), share });
			}
		}

		// Diegetic overhead status badge sprite — respects wall occlusion, adaptive resolution for large fleets
		const badgeCanvas = document.createElement("canvas");
		badgeCanvas.width = 512 * badgeScale;
		badgeCanvas.height = 128 * badgeScale;
		const badgeCtx = badgeCanvas.getContext("2d")!;
		badgeCtx.setTransform(badgeScale, 0, 0, badgeScale, 0, 0);
		drawStatusBadge(badgeCtx, 512, 128, agent, 1);
		const badgeTex = new THREE.CanvasTexture(badgeCanvas);
		badgeTex.colorSpace = THREE.SRGBColorSpace;
		badgeTex.anisotropy = maxAniso;
		const badgeSprite = new THREE.Sprite(
			new THREE.SpriteMaterial({ map: badgeTex, transparent: true, depthTest: true, depthWrite: false }),
		);
		badgeSprite.scale.set(0.34, 0.085, 1);
		badgeSprite.position.set(0, 1.9, 0);
		badgeSprite.visible = false;
		modelRoot.traverse((o) => {
			if (!(o as THREE.SkinnedMesh).isSkinnedMesh) return;
			o.onBeforeRender = (_r, _s, cam) => {
				// Only the player's own camera counts, not a mirror or a probe.
				if ((cam as THREE.PerspectiveCamera).isPerspectiveCamera && viewFrom.distanceToSquared(tagEye.setFromMatrixPosition(cam.matrixWorld)) < 0.5) cam.getWorldDirection(viewDir);
			};
		});
		root.add(badgeSprite);

		// Physical 3D Lumon Manila Work Folder carried by the agent to/from the Boss's Office!
		const folderMesh = new THREE.Group();
		const fCoverGeo = new THREE.BoxGeometry(0.28, 0.028, 0.22);
		const fCoverMat = new THREE.MeshStandardMaterial({ color: 0xebd7aa, roughness: 0.68 });
		const fPaperGeo = new THREE.BoxGeometry(0.26, 0.018, 0.20);
		const fPaperMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 });
		const fStripeGeo = new THREE.BoxGeometry(0.055, 0.032, 0.225);
		const fStripeMat = new THREE.MeshStandardMaterial({
			color: agent.workBoard?.category === "perf" ? 0x2ec492 : agent.workBoard?.category === "gameplay" ? 0xffbe5c : 0x4ea8de,
			roughness: 0.45,
		});
		disposables.push(fCoverGeo, fCoverMat, fPaperGeo, fPaperMat, fStripeGeo, fStripeMat);
		const fCover = new THREE.Mesh(fCoverGeo, fCoverMat);
		const fPaper = new THREE.Mesh(fPaperGeo, fPaperMat);
		const fStripe = new THREE.Mesh(fStripeGeo, fStripeMat);
		fStripe.position.x = -0.11;
		folderMesh.add(fCover, fPaper, fStripe);
		folderMesh.position.set(0.20, 1.02, 0.26);
		folderMesh.rotation.set(0.35, 0.2, 0.12);
		folderMesh.visible = false;
		root.add(folderMesh);

		// Ceramic coffee mug (body + espresso top + torus handle) parented directly to Bip01 R Hand so it never floats!
		const mugMesh = new THREE.Group();
		mugMesh.name = "CoffeeMug";
		const mugBodyGeo = new THREE.CylinderGeometry(0.039, 0.035, 0.096, 16);
		const mugMat = new THREE.MeshStandardMaterial({ color: 0xf0f5f2, roughness: 0.22, metalness: 0.04 });
		const mugHandleGeo = new THREE.TorusGeometry(0.024, 0.006, 8, 16, Math.PI * 1.15);
		const mugCoffeeGeo = new THREE.CylinderGeometry(0.034, 0.034, 0.004, 14);
		const mugCoffeeMat = new THREE.MeshStandardMaterial({ color: 0x24150d, roughness: 0.14, metalness: 0.04 });
		const mugBandGeo = new THREE.CylinderGeometry(0.0396, 0.0388, 0.012, 16);
		const mugBandMat = new THREE.MeshStandardMaterial({ color: 0x2f5f55, roughness: 0.35, metalness: 0.08 });
		disposables.push(mugBodyGeo, mugMat, mugHandleGeo, mugCoffeeGeo, mugCoffeeMat, mugBandGeo, mugBandMat);
		const mugBody = new THREE.Mesh(mugBodyGeo, mugMat);
		const mugBand = new THREE.Mesh(mugBandGeo, mugBandMat);
		mugBand.position.y = 0.028;
		const mugCoffee = new THREE.Mesh(mugCoffeeGeo, mugCoffeeMat);
		mugCoffee.position.y = 0.043;
		const mugHandle = new THREE.Mesh(mugHandleGeo, mugMat);
		mugHandle.position.set(0.036, 0.0, 0);
		mugHandle.rotation.z = -Math.PI * 0.57;
		mugMesh.add(mugBody, mugBand, mugCoffee, mugHandle);
		mugMesh.visible = false;
		const rHandBone = getBone(bones, "Bip01 R Hand");
		if (rHandBone && body?.gripCup(mugMesh, 0.038)) {
			// The rig keeps the mug in the palm and the fingers around it.
		} else {
			mugMesh.position.set(0.22, 1.04, 0.28);
			root.add(mugMesh);
		}

		const contactShadow = new THREE.Mesh(contactShadowGeo, contactShadowMat);
		contactShadow.position.set(0, 0.008, 0);
		contactShadow.renderOrder = 1;
		root.add(contactShadow);

		group.add(root);

		return {
			agentId: agent.id,
			deskKey: slot.key,
			root,
			modelRoot,
			slot,
			bones,
			badgeSprite,
			badgeCanvas,
			badgeCtx,
			badgeTex,
			badgeScale,
			actorIndex: nextActorIndex++,
			castingShadow: true,
			folderMesh,
			mugMesh,
			lastBadgeKey: "",
			phase: Math.random() * Math.PI * 2,
			currentYaw: slot.facingYaw,
			spawnAnim: 0.01,
			lastTypingTrigger: 0,
			headPos: new THREE.Vector3(slot.seatPos.x, 1.32, slot.seatPos.z),
			locomotion: "seated",
			path: [],
			pathIdx: 0,
			stridePhase: 0,
			folderSlotIndex: 0,
			bossStandSlotIndex: -1,
			coffeeSlotIndex: -1,
			coffeeTableIndex: -1,
			coffeeFacingYaw: 0,
			carryFolder: false,
			conferenceTargetYaw: 0,
			conferenceSlotIndex: 6,
			conferenceRoomIndex: 0,
			lastStepCount: 0,
			hp: 100,
			maxHp: 100,
			lastHitAt: 0,
			combatState: "none",
			combatTimer: 0,
			knockVel: new THREE.Vector3(),
			knockY: 0,
			knockVelY: 0,
			knockTilt: 0,
			dyingTimer: 0,
			dyingDuration: 1.35,
			dyingHitDir: new THREE.Vector3(0, 0, 1),
			dyingStartPos: new THREE.Vector3(),
			ragdoll: null,
			getUpFromQuats: null,
			getUpFromPos: new THREE.Vector3(),
			contactShadow,
			hurt: 0,
			woundZone: "chest",
			onDeathComplete: null,
			lastAgent: agent,
			mixer,
			actions,
			currentClip: null,
			pace: { walk: CHARACTER_CLIPS.walkSpeed, walkLoop: CHARACTER_CLIPS.clips.WalkCarryFolder.duration, run: CHARACTER_CLIPS.sprintSpeed, runLoop: CHARACTER_CLIPS.clips.SprintCarryFolder.duration },
			running: false,
			face,
			body,
			gaze: "work",
			gazeTimer: (seededHash(agent.id) % 20) * 0.1,
			gazeAway: new THREE.Vector3(),
			startleIn: 0,
			startleFor: 0,
			groundSpeed: 0,
			velX: 0,
			velZ: 0,
			breathPhase: (seededHash(agent.id) % 628) / 100,
			lookYawVel: 0,
			lookPitchVel: 0,
			lastYaw: slot.facingYaw,
			leanPitch: 0,
			leanRoll: 0,
			keyGap: 0.1,
			hitPitch: 0,
			hitPitchVel: 0,
			hitRoll: 0,
			hitRollVel: 0,
			hitYaw: 0,
			hitYawVel: 0,
			tagFade: 0,
			lookYaw: 0,
			lookPitch: 0,
			chestRestInv,
			lookBones,
			spine1Clean,
			spine2Clean,
			chairYawVel: 0,
			lastTurnSide: 1,
			lastSwivelSoundAt: -10,
			breathRate: 1.15 + ((seededHash(agent.id) >>> 5) % 9) * 0.06,
			greetTimer: 0,
			greetCooldown: 0,
			wasInGreetRange: false,
			deskMode: "burst",
			deskModeTimer: 2.0 + (seededHash(agent.id) % 35) * 0.1,
			thinkBlend: 0,
			neighborId: null,
			peerLookTimer: 0,
			peerLookCooldown: 6 + (seededHash(agent.id) % 8),
			sipTimer: 0,
			sipCooldown: 3.5 + (seededHash(agent.id) % 6),
			handoffTimer: 0,
			handoffFolderCommitted: false,
			folderHold: [new THREE.Vector3(0.2, 1.05, 0.25), new THREE.Vector3(-0.2, 1.05, 0.25)],
			folderTurn: [new THREE.Quaternion(), new THREE.Quaternion()],
			elevatorWaitTimer: 0,
			rise: 0,
			waving: false,
			sitSlide: 0,
			sitFrom: new THREE.Vector3(),
			baseScale,
			suitColor: new THREE.Color(SUIT_PALETTES[(agent.appearanceSeed ?? seededHash(agent.id)) % SUIT_PALETTES.length]!),
			skinColor: new THREE.Color(SKIN_PALETTES[Math.abs(agent.avatarIndex) % SKIN_PALETTES.length]!),
			hairColor: new THREE.Color(HAIR_PALETTES[Math.abs(agent.avatarIndex) % HAIR_PALETTES.length]!),
			disposables,
		};
	};

	/**
	 * Make `name` the active clip. `fade` = 0 switches instantly (snaps and first frame).
	 * Returns false when the GLB does not contain the clip (the caller then poses procedurally).
	 */
	const playClip = (actor: AgentActor, name: MotionName, fade: number): boolean => {
		const next = actor.actions[name] ?? actor.actions[(name = CLIP_STAND_IN[name] ?? name)];
		if (!actor.mixer || !next) return false;
		if (actor.currentClip === name) return true;
		const prev = actor.currentClip ? actor.actions[actor.currentClip] : undefined;
		const strides = (n: MotionName | null) => n === "WalkCarryFolder" || n === "SprintCarryFolder" || n === "WalkFree" || n === "SprintFree";
		const locomotionClip = strides(name);
		if (!next.isRunning()) {
			next.reset();
			// Seated / standing loops start out of phase so a pod of four never moves in unison
			// Between two gaits the same foot stays in front. From a stand the walk begins as the right foot leaves the floor.
			next.time = locomotionClip ? (prev && strides(actor.currentClip) ? (prev.time / prev.getClip().duration) * next.getClip().duration : next.getClip().duration * 0.14) : (actor.phase / (Math.PI * 2)) * next.getClip().duration;
		}
		next.enabled = true;
		next.setEffectiveTimeScale(1);
		next.setEffectiveWeight(1);
		next.play();
		if (prev && fade > 0) {
			prev.crossFadeTo(next, fade, false);
		} else {
			for (const other of Object.values(actor.actions)) {
				if (other && other !== next) other.stop();
			}
			next.stopFading();
			next.setEffectiveWeight(1);
		}
		actor.currentClip = name;
		return true;
	};

	/** Replace the base poses by motion capture. Safe at any moment: the next frame starts the wanted clip again. */
	/** The captured clips fitted to one of the models. */
	const motionFor = (slot: number, lib: MotionLibrary): ReturnType<typeof buildMotions> => {
		const gltf = assets.models.refiners[slot];
		if (!gltf) return null;
		const known = motionCache.get(slot);
		if (known !== undefined) return known;
		// Measured on the untouched scene of the model, so the pose of the actor does not matter.
		gltf.scene.updateMatrixWorld(true);
		const source = new Map<string, { bone: THREE.Bone; restQuat: THREE.Quaternion; restPos: THREE.Vector3 }>();
		gltf.scene.traverse((o) => {
			if ((o as THREE.Bone).isBone) source.set(normBone(o.name), { bone: o as THREE.Bone, restQuat: o.quaternion, restPos: o.position });
		});
		const own = gltf.animations.map((c) => (c.name === "SeatedTyping" ? withSteadyFingers(c) : c));
		// Odd models are the women of the library (scripts/blender/build_characters.py).
		const built = buildMotions(lib, slot % 2 === 1, gltf.scene, source, own);
		motionCache.set(slot, built);
		return built;
	};

	const installMotion = (actor: AgentActor, lib: MotionLibrary) => {
		if (!actor.mixer || actor.combatState !== "none") return;
		const built = motionFor(actor.lastAgent.avatarIndex % Math.max(1, assets.models.refiners.length), lib);
		if (!built) return;
		actor.body?.restore();
		actor.mixer.stopAllAction();
		for (const [name, clip] of Object.entries(built.clips) as Array<[MotionName, THREE.AnimationClip]>) {
			const action = actor.mixer.clipAction(clip);
			action.setLoop(THREE.LoopRepeat, Infinity);
			actor.actions[name] = action;
		}
		actor.pace = built.pace;
		actor.currentClip = null;
	};

	const stopClips = (actor: AgentActor) => {
		if (!actor.mixer || actor.currentClip === null) return;
		actor.mixer.stopAllAction();
		actor.currentClip = null;
	};

	const disposeSkeletonsIn = (root: THREE.Object3D) => {
		const seen = new Set<THREE.Skeleton>();
		root.traverse((obj) => {
			if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
				const sk = (obj as THREE.SkinnedMesh).skeleton;
				if (sk && !seen.has(sk)) {
					seen.add(sk);
					sk.dispose();
				}
			}
		});
	};

	const releaseActor = (actor: AgentActor) => {
		group.remove(actor.root);
		if (actor.mixer) {
			actor.mixer.stopAllAction();
			actor.mixer.uncacheRoot(actor.modelRoot);
		}
		disposeSkeletonsIn(actor.modelRoot);
		actor.badgeTex.dispose();
		actor.badgeSprite.material.dispose();
		for (const d of actor.disposables) d.dispose();
		actor.disposables.length = 0;
	};

	const ELEVATOR_POS: Vec3 = { x: 0, y: 0, z: 4.1 };
	const engagedUntil = new Map<string, number>();

	const engageAgent: AgentCharacterSystem["engageAgent"] = (agentId, durationSec = 14) => {
		engagedUntil.set(agentId, performance.now() + durationSec * 1000);
	};

	const lostSeats = new Set<string>();
	const lostTables: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }> = [];
	const tableGone = (x: number, z: number) => lostTables.some((b) => x > b.minX - 1 && x < b.maxX + 1 && z > b.minZ - 1 && z < b.maxZ + 1);
	const onChair = (actor: AgentActor) => actor.locomotion === "seated" && (actor.combatState === "none" || actor.combatState === "flinch");
	const getChairPoses: AgentCharacterSystem["getChairPoses"] = () => {
		const map = new Map<string, { x: number; z: number; yaw: number }>();
		for (const [key, c] of chairs) if (!key.startsWith("meeting")) map.set(key, c);
		for (const actor of actors.values()) if (onChair(actor) && !chairs.has(actor.deskKey)) map.set(actor.deskKey, { x: actor.slot.seatPos.x, z: actor.slot.seatPos.z, yaw: actor.currentYaw });
		return map;
	};

	/** The chairs that a falling body can reach. A chair with a person on it, or at a meeting table, stands firm. */
	const chairsNear = (actor: AgentActor): ChairBody[] => {
		const l = liveLayoutRef, at = actor.root.position;
		if (!l) return [];
		const near = (p: { x: number; z: number }) => Math.hypot(p.x - at.x, p.z - at.z) < 2.6;
		const taken = new Map<string, AgentActor>();
		for (const a of actors.values()) if (a !== actor && onChair(a)) taken.set(a.deskKey, a);
		const out: ChairBody[] = [];
		for (const slot of l.desksByKey.values()) {
			const c = chairs.get(slot.key);
			if (!near(c ?? slot.seatPos)) continue;
			const sitter = taken.get(slot.key);
			if (sitter) out.push(makeChair(slot.key, slot.seatPos.x, slot.seatPos.z, sitter.currentYaw, true));
			else if (c) out.push(c);
			else {
				const made = makeChair(slot.key, slot.seatPos.x, slot.seatPos.z, slot.key === actor.deskKey && actor.locomotion === "seated" ? actor.currentYaw : slot.facingYaw);
				chairs.set(slot.key, made);
				out.push(made);
			}
		}
		for (const room of l.conferenceRooms) for (const [i, s] of room.seatSlots.entries()) if (near(s.pos)) out.push(makeChair(`meeting-${room.id}-${i}`, s.pos.x, s.pos.z, s.facingYaw, true));
		return out;
	};
	const startRagdoll = (actor: AgentActor): RagdollInstance => {
		const rd = createRagdollFromActor(actor.root, actor.bones, bodyVelocity(actor));
		rd.chairs = chairsNear(actor);
		return rd;
	};

	/** Cloth dust at the place of the hit: a few soft puffs, no colour on the person. */
	const dust: Array<{ sprite: THREE.Sprite; vel: THREE.Vector3; age: number }> = [];
	const dustCanvas = document.createElement("canvas");
	dustCanvas.width = dustCanvas.height = 64;
	const dustCtx = dustCanvas.getContext("2d");
	if (dustCtx) {
		const g = dustCtx.createRadialGradient(32, 32, 2, 32, 32, 31);
		g.addColorStop(0, "rgba(255,255,255,0.5)");
		g.addColorStop(0.45, "rgba(255,255,255,0.2)");
		g.addColorStop(1, "rgba(255,255,255,0)");
		dustCtx.fillStyle = g;
		dustCtx.fillRect(0, 0, 64, 64);
	}
	const dustTex = new THREE.CanvasTexture(dustCanvas);
	const spawnDust = (at: THREE.Vector3, dir: THREE.Vector3, count: number) => {
		for (let i = 0; i < count; i++) {
			let d = dust.find((x) => x.age >= 1);
			if (!d) {
				if (dust.length >= 12) return;
				const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: dustTex, color: 0x9a948a, transparent: true, depthWrite: false }));
				group.add(sprite);
				d = { sprite, vel: new THREE.Vector3(), age: 1 };
				dust.push(d);
			}
			d.age = 0;
			d.sprite.visible = true;
			d.sprite.position.copy(at).addScaledVector(dir, -0.1);
			d.sprite.material.rotation = Math.random() * 6.28;
			d.vel.set((Math.random() - 0.5) * 0.7 - dir.x * 0.35, Math.random() * 0.35, (Math.random() - 0.5) * 0.7 - dir.z * 0.35);
		}
	};
	const stepDust = (dt: number) => {
		for (const d of dust) {
			if (d.age >= 1) continue;
			d.age = Math.min(1, d.age + dt / 0.7);
			d.vel.multiplyScalar(Math.exp(-dt * 5));
			d.sprite.position.addScaledVector(d.vel, dt);
			d.sprite.scale.setScalar(0.06 + 0.2 * Math.sqrt(d.age));
			d.sprite.material.opacity = 0.3 * (1 - d.age) ** 2;
			d.sprite.visible = d.age < 1;
		}
	};

	const restoreActorOpacity = (actor: AgentActor) => {
		actor.modelRoot.traverse((obj) => {
			if (!(obj as THREE.Mesh).isMesh) return;
			const mats = Array.isArray((obj as THREE.Mesh).material)
				? ((obj as THREE.Mesh).material as THREE.Material[])
				: [(obj as THREE.Mesh).material as THREE.Material];
			for (const mat of mats) {
				const std = mat as THREE.MeshStandardMaterial;
				if (!std.isMeshStandardMaterial || std.name.toLowerCase().includes("opacity") || std.name.toLowerCase().includes("glasses")) continue;
				std.opacity = 1;
				std.transparent = false;
			}
		});
	};

	const snapshotActorBones = (actor: AgentActor): Map<string, THREE.Quaternion> => {
		const m = new Map<string, THREE.Quaternion>();
		for (const [k, ref] of actor.bones) m.set(k, ref.bone.quaternion.clone());
		return m;
	};

	/** A running body keeps its speed when it falls. */
	const bodyVelocity = (actor: AgentActor) => new THREE.Vector3(Math.sin(actor.currentYaw), 0, Math.cos(actor.currentYaw)).multiplyScalar(actor.groundSpeed);

	const triggerHitReaction: AgentCharacterSystem["triggerHitReaction"] = (agentId, weapon, hitFromPos, onDeathComplete) => {
		const actor = actors.get(agentId);
		if (!actor || actor.locomotion === "dying") return false;
		actor.locomotion = "dying";
		actor.dyingTimer = 0;
		actor.dyingDuration = 1.65;
		actor.dyingStartPos.copy(actor.root.position);
		const dx = actor.root.position.x - hitFromPos.x;
		const dz = actor.root.position.z - hitFromPos.z;
		const len = Math.max(0.01, Math.hypot(dx, dz));
		actor.dyingHitDir.set(dx / len, 0, dz / len);
		actor.onDeathComplete = onDeathComplete;
		actor.carryFolder = false;
		actor.folderMesh.visible = false;
		actor.mugMesh.visible = false;
		if (!actor.ragdoll) {
			actor.ragdoll = startRagdoll(actor);
		}
		stopClips(actor);
		applyRagdollImpulse(actor.ragdoll, actor.dyingHitDir, weapon === "bat" ? "bat-heavy" : weapon === "saw" ? "saw" : "headshot");
		// Immediate crimson HIT badge
		actor.badgeCtx.setTransform(actor.badgeScale, 0, 0, actor.badgeScale, 0, 0);
		actor.badgeCtx.clearRect(0, 0, 512, 128);
		actor.badgeCtx.fillStyle = "rgba(120, 8, 22, 0.94)";
		actor.badgeCtx.fillRect(16, 12, 480, 104);
		actor.badgeCtx.strokeStyle = "#ff4e5e";
		actor.badgeCtx.lineWidth = 6;
		actor.badgeCtx.strokeRect(16, 12, 480, 104);
		actor.badgeCtx.fillStyle = "#ffe5e8";
		actor.badgeCtx.font = '700 42px "SF Mono", Menlo, monospace';
		actor.badgeCtx.textAlign = "center";
		actor.badgeCtx.textBaseline = "middle";
		actor.badgeCtx.fillText("! TERMINATED", 256, 64);
		actor.badgeTex.needsUpdate = true;
		return true;
	};

		const raycastAgentHitZone: AgentCharacterSystem["raycastAgentHitZone"] = (
			agentId,
			rayOrigin,
			rayDir,
			maxDist,
			radiusScale = 1.0,
		) => {
			const actor = actors.get(agentId);
			if (!actor || actor.locomotion === "dying" || actor.combatState === "ko") return null;
			const tmpB = new THREE.Vector3();
			const bonePos = (name: string, fallbackY: number): Vec3 => {
				const b = getBone(actor.bones, name);
				if (b) {
					b.bone.getWorldPosition(tmpB);
					return { x: tmpB.x, y: tmpB.y, z: tmpB.z };
				}
				return { x: actor.root.position.x, y: actor.root.position.y + fallbackY, z: actor.root.position.z };
			};
			// The body as capsules between joints, so there is no hole between two zones and nothing outside the clothes.
			const headAt = bonePos("Bip01 Head", 1.54), neck = bonePos("Bip01 Neck", 1.46), pelvis = bonePos("Bip01 Pelvis", 0.96);
			const up = { x: headAt.x - neck.x, y: headAt.y - neck.y, z: headAt.z - neck.z }, ul = Math.hypot(up.x, up.y, up.z) || 1;
			const skull = (d: number): Vec3 => ({ x: headAt.x + (up.x / ul) * d, y: headAt.y + (up.y / ul) * d, z: headAt.z + (up.z / ul) * d });
			const limb = (zone: RagdollHitZone, side: "L" | "R", from: string, to: string, fy: number, ty: number, r: number) =>
				({ zone, a: bonePos(`Bip01 ${side} ${from}`, fy), b: bonePos(`Bip01 ${side} ${to}`, ty), r });
			const chest = bonePos("Bip01 Spine2", 1.24);
			const zones: Array<{ zone: RagdollHitZone; a: Vec3; b: Vec3; r: number }> = [
				{ zone: "head", a: skull(0.03), b: skull(0.11), r: 0.105 },
				{ zone: "chest", a: neck, b: chest, r: 0.15 },
				{ zone: "stomach", a: chest, b: pelvis, r: 0.155 },
				limb("lShoulder", "L", "UpperArm", "Forearm", 1.34, 1.1, 0.07),
				limb("rShoulder", "R", "UpperArm", "Forearm", 1.34, 1.1, 0.07),
				limb("lShoulder", "L", "Forearm", "Hand", 1.1, 0.9, 0.055),
				limb("rShoulder", "R", "Forearm", "Hand", 1.1, 0.9, 0.055),
				limb("lLeg", "L", "Thigh", "Calf", 0.9, 0.5, 0.095),
				limb("rLeg", "R", "Thigh", "Calf", 0.9, 0.5, 0.095),
				limb("lLeg", "L", "Calf", "Foot", 0.5, 0.08, 0.075),
				limb("rLeg", "R", "Calf", "Foot", 0.5, 0.08, 0.075),
			];
			let best: { zone: RagdollHitZone; hitPos: Vec3; dist: number; headshot: boolean } | null = null;
			for (const z of zones) {
				const h = rayCapsule(rayOrigin, rayDir, z.a, z.b, z.r * radiusScale);
				if (!h || h.t > maxDist || (best && h.t >= best.dist)) continue;
				best = { zone: z.zone, hitPos: h.at, dist: h.t, headshot: z.zone === "head" };
			}
			return best;
		};

		const applyWeaponHit: AgentCharacterSystem["applyWeaponHit"] = (
			agentId,
			weapon,
			hitFromPos,
			headshot,
			layout,
			heavy = false,
			hitZone,
		) => {
			liveLayoutRef = layout;
			const actor = actors.get(agentId);
			if (!actor || actor.locomotion === "dying" || actor.combatState === "ko") return null;

			const zone: RagdollHitZone = hitZone ?? (headshot ? "head" : "chest");
			const isHead = zone === "head" || headshot;
			const isLeg = zone === "lLeg" || zone === "rLeg";
			const dmg =
				weapon === "bat"
					? heavy ? 54 : 34
					: weapon === "saw"
						? 24
						: isHead
							? 22
							: isLeg
								? 14
								: 11;
			const wasSeated = actor.locomotion === "seated" && (actor.combatState === "none" || actor.combatState === "flinch");
			const rising = actor.combatState === "getting-up";
			actor.hurt = 1;
			actor.woundZone = zone;
			actor.hp = Math.max(0, actor.hp - dmg);
			actor.lastHitAt = performance.now();
			actor.modelRoot.visible = true;
			actor.carryFolder = false;
			actor.folderMesh.visible = false;
			actor.mugMesh.visible = false;
			actor.sitSlide = 0;

			const dx = actor.root.position.x - hitFromPos.x;
			const dz = actor.root.position.z - hitFromPos.z;
			const len = Math.max(0.01, Math.hypot(dx, dz));
			const hitDir = new THREE.Vector3(dx / len, 0, dz / len);
			// A bat comes round from the right hand to the left: the blow goes across as much as away.
			if (weapon === "bat") hitDir.multiplyScalar(0.68).add(tmpVec.set((dz / len) * 0.73, 0, (-dx / len) * 0.73));

			if (wasSeated) liveLayoutRef = layout;

			const blow = isHead && weapon === "gun" ? "headshot" : weapon === "bat" ? (heavy || actor.hp <= 0 ? "bat-heavy" : "bat-light") : weapon === "saw" ? "saw" : "gun";
			const pushSpring = (push: number) => {
				const front = hitDir.x * Math.sin(actor.currentYaw) + hitDir.z * Math.cos(actor.currentYaw);
				const left = hitDir.x * Math.cos(actor.currentYaw) - hitDir.z * Math.sin(actor.currentYaw);
				// Each place answers in its own way: a shoulder turns the chest, a leg gives way, a belly hit folds the body.
				const side = zone === "lShoulder" || zone === "lLeg" ? 1 : zone === "rShoulder" || zone === "rLeg" ? -1 : 0;
				const fold = zone === "stomach" ? 1.6 : isLeg ? 0.7 : 0;
				actor.hitPitchVel += front * push * (isHead ? -5.2 : 4.2) * (side ? 0.45 : 1) + fold * push * 2.4;
				actor.hitRollVel -= left * push * 3.4 - side * push * 2.6;
				actor.hitYawVel += side * front * push * 5.5;
			};
			/** The struck part moves on the frame of the contact, not one update later. The spring gives chest and head the jolt; the fall stays with the ragdoll. */
			const strikeBody = (rd: RagdollInstance) => {
				applyRagdollImpulse(rd, hitDir, blow, zone);
				stepRagdoll(rd, 1 / 60, layout);
				applyRagdollToSkeleton(rd, actor.root, actor.bones);
				actor.hitPitch = actor.hitRoll = actor.hitYaw = actor.hitPitchVel = actor.hitRollVel = actor.hitYawVel = 0;
				pushSpring(weapon === "bat" ? (heavy ? 3 : 2.3) : weapon === "saw" ? 1.9 : 1.3);
				stepHitSpring(actor, 1 / 60);
				joltBones(actor);
			};
			if (actor.ragdoll && actor.combatState === "knocked-down") {
				// Already falling or on the floor: one more push on the same body, never a new pose.
				const down = getBone(actor.bones, ZONE_BONE[zone]);
				if (down) spawnDust(down.bone.getWorldPosition(new THREE.Vector3()), hitDir, weapon === "bat" ? 5 : 3);
				const dead = actor.hp <= 0;
				actor.combatState = dead ? "ko" : "knocked-down";
				actor.combatTimer = dead ? 0 : Math.max(actor.combatTimer, heavy ? 3.2 : 2.4);
				actor.ragdoll.elapsed = Math.min(actor.ragdoll.elapsed, 0.5);
				strikeBody(actor.ragdoll);
				actor.lastBadgeKey = "";
				return { hp: actor.hp, knockedDown: true, ko: dead, hitZone: zone };
			}

			// A distant person is only a proxy and has no pose yet: take one now, or the fall starts in the bind pose.
			if (actor.currentClip === null && playClip(actor, actor.locomotion === "seated" ? "SeatedIdle" : "StandAtBossDesk", 0)) {
				actor.mixer?.update(0);
				actor.body?.save();
				actor.root.updateMatrixWorld(true);
			}
			const struck = getBone(actor.bones, ZONE_BONE[zone]);
			if (struck) spawnDust(struck.bone.getWorldPosition(new THREE.Vector3()), hitDir, weapon === "bat" ? 5 : 3);

			const ko = actor.hp <= 0;
			let knockedDown = false;
			/** The blow and the legs shove the chair away, so the body slides off it to the floor. */
			const leaveSeat = (rd: RagdollInstance) => {
				const own = wasSeated ? rd.chairs.find((c) => c.key === actor.deskKey) : undefined;
				if (!own) return;
				pushChair(own, hitDir, actor.slot.facingYaw, Math.random() > 0.5 ? 1 : -1, weapon === "bat");
				chairKicks.push(actor.slot.seatPos);
			};
			if (ko) {
				actor.combatState = "ko";
				actor.combatTimer = 0;
				actor.ragdoll = startRagdoll(actor);
				// After the ragdoll has read the pose: a stopped mixer puts every bone back in the bind pose.
				stopClips(actor);
				leaveSeat(actor.ragdoll);
				strikeBody(actor.ragdoll);
				knockedDown = true;
			} else if (weapon === "bat" || rising || (weapon === "saw" && actor.hp <= 65) || (weapon === "gun" && (isLeg || isHead || actor.hp <= 50))) {
				actor.combatState = "knocked-down";
				actor.combatTimer = heavy ? 3.2 : isLeg ? 2.8 : 2.4;
				actor.ragdoll = startRagdoll(actor);
				stopClips(actor);
				leaveSeat(actor.ragdoll);
				strikeBody(actor.ragdoll);
				knockedDown = true;
			} else {
				actor.combatState = "flinch";
				actor.combatTimer = 0.32;
				// The victim keeps an eye on the attacker.
				engagedUntil.set(agentId, performance.now() + 5000);
				// The body stays in its pose; the push travels through a spring in chest and head, and a standing person gives way a little.
				const push = weapon === "saw" ? 2.4 : 1.5;
				if (wasSeated) actor.knockVel.set(0, 0, 0);
				else actor.knockVel.set(hitDir.x * push, 0, hitDir.z * push);
				pushSpring(push);
			}

			if (knockedDown) stepTag(actor, 0, 0, true);
			// Immediately force badge refresh with updated HP / KO state
			actor.lastBadgeKey = "";
			return { hp: actor.hp, knockedDown, ko, hitZone: zone };
		};

		const reviveAgent: AgentCharacterSystem["reviveAgent"] = (agentId, layout) => {
			liveLayoutRef = layout;
			const actor = actors.get(agentId);
			if (!actor) return;
			actor.hp = actor.maxHp;
			actor.getUpFromQuats = snapshotActorBones(actor);
			actor.getUpFromPos.copy(getBone(actor.bones, "Bip01 Pelvis")?.bone.position ?? actor.root.position);
			actor.ragdoll = null;
			actor.combatState = "getting-up";
			actor.combatTimer = 1.35;
			actor.knockVel.set(0, 0, 0);
			restoreActorOpacity(actor);
			actor.lastBadgeKey = "";
		};

		const removeActorImmediately: AgentCharacterSystem["removeActorImmediately"] = (agentId) => {
		const actor = actors.get(agentId);
		if (!actor) return;
		releaseActor(actor);
		actors.delete(agentId);
	};

	const startSprintBackToDesk: AgentCharacterSystem["startSprintBackToDesk"] = (agentId, layout, opts) => {
		const actor = actors.get(agentId);
		if (!actor) return;
		if (!opts?.force && (actor.locomotion === "seated" || actor.locomotion === "sprinting-back")) {
			return;
		}
		const carry = opts?.carryFolder ?? (actor.locomotion === "at-boss-desk" || actor.locomotion === "walking-to-boss");
		actor.path = buildAgentWalkPath(
			layout,
			{ x: actor.root.position.x, y: 0, z: actor.root.position.z },
			actor.slot.standPos,
		);
		actor.pathIdx = 1;
		actor.locomotion = "sprinting-back";
		actor.carryFolder = carry;
		actor.folderMesh.visible = carry;
		actor.mugMesh.visible = false;
		actor.bossStandSlotIndex = -1;
		actor.coffeeSlotIndex = -1;
		actor.coffeeTableIndex = -1;
		actor.meetingYaw = undefined;
		actor.sitSlide = 0;
		actor.handoffTimer = 0;
		actor.handoffFolderCommitted = false;
	};

	const pendingElevatorEvents: Array<{ kind: "arrive" | "depart"; agentId: string }> = [];

	const startLeaveToElevator = (actor: AgentActor, layout: FloorLayout) => {
		actor.path = buildAgentWalkPath(
			layout,
			{ x: actor.root.position.x, y: 0, z: actor.root.position.z },
			ELEVATOR_POS,
		);
		actor.pathIdx = 1;
		actor.locomotion = "leaving-to-elevator";
		actor.carryFolder = false;
		actor.folderMesh.visible = false;
		actor.mugMesh.visible = false;
		actor.bossStandSlotIndex = -1;
		actor.coffeeSlotIndex = -1;
		actor.coffeeTableIndex = -1;
		actor.meetingYaw = undefined;
		actor.sitSlide = 0;
		actor.handoffTimer = 0;
	};

	const syncAgents: AgentCharacterSystem["syncAgents"] = (agents, desksByAgent, layout, isInitialLoad) => {
		liveLayoutRef = layout;
		const liveIds = new Set(agents.map((a) => a.id));
		// Agents no longer listed walk out to the Lobby elevator instead of vanishing
		for (const actor of actors.values()) {
			if (actor.locomotion === "dying") continue;
			if (!liveIds.has(actor.agentId) || !desksByAgent.has(actor.agentId)) {
				if (actor.locomotion !== "leaving-to-elevator") {
					startLeaveToElevator(actor, layout);
				}
			}
		}
		const badgeScale = desksByAgent.size > 30 ? 1 : 2;
		// Keep existing actors alive in place; walk newly-arrived actors from the elevator
		for (const a of agents) {
			const slot = desksByAgent.get(a.id);
			if (!slot) continue;
			const existing = actors.get(a.id);
			if (existing) {
				existing.lastAgent = a;
				existing.slot = slot;
				existing.deskKey = slot.key;
				if (existing.locomotion === "dying") continue;
				if (existing.locomotion === "leaving-to-elevator") {
					startSprintBackToDesk(a.id, layout, { carryFolder: false });
				} else if (
					existing.locomotion === "seated" &&
					Math.hypot(existing.root.position.x - slot.seatPos.x, existing.root.position.z - slot.seatPos.z) > 0.35
				) {
					startSprintBackToDesk(a.id, layout, { carryFolder: false, force: true });
				}
				continue;
			}
			const created = createActor(a, slot, badgeScale);
			if (motion) installMotion(created, motion);
			actors.set(a.id, created);
			if (!isInitialLoad) {
				created.root.position.set(ELEVATOR_POS.x, 0, ELEVATOR_POS.z + 0.55);
				created.currentYaw = Math.PI;
				created.root.rotation.y = created.currentYaw;
				created.spawnAnim = 1;
				created.elevatorWaitTimer = 0.55;
				pendingElevatorEvents.push({ kind: "arrive", agentId: a.id });
				startSprintBackToDesk(a.id, layout, { carryFolder: false, force: true });
			}
		}

		// Cache O(1) pod neighbor per seated actor so glancing never scans O(N²) per frame
		const allActors = [...actors.values()];
		for (const actor of allActors) {
			let bestId: string | null = null;
			let bestD = 3.9;
			for (const other of allActors) {
				if (other === actor || other.slot.roomId !== actor.slot.roomId) continue;
				const d = Math.hypot(other.slot.seatPos.x - actor.slot.seatPos.x, other.slot.seatPos.z - actor.slot.seatPos.z);
				if (d < bestD) {
					bestD = d;
					bestId = other.agentId;
				}
			}
			actor.neighborId = bestId;
		}
	};

	const exportSnapshots: AgentCharacterSystem["exportSnapshots"] = () =>
		[...actors.values()].map((a) => ({
			agentId: a.agentId,
			x: a.root.position.x,
			z: a.root.position.z,
			yaw: a.currentYaw,
			locomotion: a.locomotion,
			coffeeSlotIndex: a.coffeeSlotIndex,
			coffeeTableIndex: a.coffeeTableIndex,
			coffeeFacingYaw: a.coffeeFacingYaw,
			folderSlotIndex: a.folderSlotIndex,
			bossStandSlotIndex: a.bossStandSlotIndex,
			carryFolder: a.carryFolder,
			conferenceTargetYaw: a.conferenceTargetYaw,
			conferenceSlotIndex: a.conferenceSlotIndex,
			conferenceRoomIndex: a.conferenceRoomIndex,
		}));

	const pickFreeBossStandSlot = (
		excludeAgentId: string,
		preferred?: number,
		reserved?: Set<number>,
	): number => {
		const used = new Set<number>(reserved);
		for (const other of actors.values()) {
			if (other.agentId === excludeAgentId || other.locomotion === "dying") continue;
			if (
				(other.locomotion === "walking-to-boss" || other.locomotion === "at-boss-desk") &&
				other.bossStandSlotIndex >= 0
			) {
				used.add(other.bossStandSlotIndex);
			}
		}
		if (preferred !== undefined && preferred >= 0 && !used.has(preferred)) return preferred;
		let i = 0;
		while (used.has(i)) i++;
		return i;
	};

	const restoreSnapshots: AgentCharacterSystem["restoreSnapshots"] = (snapshots, layout) => {
		const usedConfSeats = new Set<string>();
		const usedBossSlots = new Set<number>();
		const usedCoffeeSlots = new Set<number>();
		for (const snap of snapshots) {
			const actor = actors.get(snap.agentId);
			if (!actor) continue;
			actor.spawnAnim = 1;
			actor.folderSlotIndex = snap.folderSlotIndex;
			actor.bossStandSlotIndex = -1;
			actor.coffeeSlotIndex = snap.coffeeSlotIndex;
			actor.coffeeTableIndex = snap.coffeeTableIndex;
			actor.coffeeFacingYaw = snap.coffeeFacingYaw;
			actor.carryFolder = snap.carryFolder;
			actor.conferenceTargetYaw = snap.conferenceTargetYaw;
			actor.conferenceSlotIndex = snap.conferenceSlotIndex;
			actor.conferenceRoomIndex = snap.conferenceRoomIndex ?? 0;
			actor.locomotion = snap.locomotion;
			actor.sitSlide = 0;

			if (snap.locomotion === "seated") {
				actor.root.position.set(actor.slot.seatPos.x, 0, actor.slot.seatPos.z);
				actor.currentYaw = actor.slot.facingYaw;
				actor.root.rotation.y = actor.slot.facingYaw;
				applySeatedPlacement(actor);
				continue;
			}
			if (snap.locomotion === "at-boss-desk") {
				const slotIdx = pickFreeBossStandSlot(
					actor.agentId,
					snap.bossStandSlotIndex !== undefined && snap.bossStandSlotIndex >= 0
						? snap.bossStandSlotIndex
						: snap.folderSlotIndex,
					usedBossSlots,
				);
				usedBossSlots.add(slotIdx);
				actor.bossStandSlotIndex = slotIdx;
				const slot = bossStandSlotAt(layout.bossOffice, slotIdx);
				actor.root.position.set(slot.pos.x, 0, slot.pos.z);
				actor.currentYaw = slot.facingYaw;
				actor.root.rotation.y = slot.facingYaw;
				actor.folderMesh.visible = false;
				actor.mugMesh.visible = false;
				continue;
			}
			if (snap.locomotion === "coffee-social") {
				const slotCount = layout.coffeeRoom.socialSlots.length;
				let sIdx = Math.max(0, snap.coffeeSlotIndex) % slotCount;
				if (usedCoffeeSlots.has(sIdx)) {
					const free = layout.coffeeRoom.socialSlots.findIndex((_, i) => !usedCoffeeSlots.has(i));
					if (free >= 0) sIdx = free;
				}
				usedCoffeeSlots.add(sIdx);
				actor.coffeeSlotIndex = sIdx;
				const slot = layout.coffeeRoom.socialSlots[sIdx];
				if (slot) {
					actor.coffeeTableIndex = slot.tableIndex;
					actor.coffeeFacingYaw = slot.facingYaw;
					actor.root.position.set(slot.pos.x, 0, slot.pos.z);
					actor.currentYaw = slot.facingYaw;
					actor.root.rotation.y = slot.facingYaw;
				}
				actor.folderMesh.visible = false;
				actor.mugMesh.visible = true;
				continue;
			}
			if (snap.locomotion === "in-meeting" || snap.locomotion === "subagent-huddle") {
				const roomIdx = snap.conferenceRoomIndex ?? 0;
				const cRoom = layout.conferenceRooms[roomIdx] ?? layout.conferenceRoom;
				let sIdx = snap.conferenceSlotIndex ?? 6;
				let seatKey = `${roomIdx}:${sIdx}`;
				if (usedConfSeats.has(seatKey)) {
					const free = cRoom.seatSlots.findIndex((_, i) => !usedConfSeats.has(`${roomIdx}:${i}`));
					if (free === -1) {
						actor.locomotion = "seated";
						actor.root.position.set(actor.slot.seatPos.x, 0, actor.slot.seatPos.z);
						actor.currentYaw = actor.slot.facingYaw;
						actor.root.rotation.y = actor.slot.facingYaw;
						applySeatedPlacement(actor);
						continue;
					}
					sIdx = free;
					seatKey = `${roomIdx}:${sIdx}`;
				}
				usedConfSeats.add(seatKey);
				actor.conferenceRoomIndex = roomIdx;
				actor.conferenceSlotIndex = sIdx;
				const slot = cRoom.seatSlots[sIdx];
				if (slot) {
					actor.root.position.set(slot.pos.x, 0, slot.pos.z);
					actor.currentYaw = slot.facingYaw;
					actor.root.rotation.y = slot.facingYaw;
					actor.meetingYaw = slot.facingYaw;
					actor.conferenceTargetYaw = slot.facingYaw;
				}
				actor.folderMesh.visible = false;
				actor.mugMesh.visible = false;
				applySeatedPlacement(actor);
				continue;
			}

			// Moving states: clamp out of any resized/newly placed walls or desks before rebuilding path
			const safe = resolvePlayerCollision({ x: snap.x, y: 0, z: snap.z }, 0.42, layout.colliders);
			actor.root.position.set(safe.x, 0, safe.z);
			actor.currentYaw = snap.yaw;
			actor.root.rotation.y = snap.yaw;
			if (snap.locomotion === "walking-to-boss") {
				const slotIdx = pickFreeBossStandSlot(
					actor.agentId,
					snap.bossStandSlotIndex !== undefined && snap.bossStandSlotIndex >= 0
						? snap.bossStandSlotIndex
						: snap.folderSlotIndex,
					usedBossSlots,
				);
				usedBossSlots.add(slotIdx);
				actor.bossStandSlotIndex = slotIdx;
				actor.path = buildAgentWalkPath(
					layout,
					safe,
					bossStandSlotAt(layout.bossOffice, slotIdx).pos,
				);
				actor.pathIdx = 1;
				actor.folderMesh.visible = true;
				actor.mugMesh.visible = false;
			} else if (snap.locomotion === "walking-to-coffee") {
				const slotCount = layout.coffeeRoom.socialSlots.length;
				let sIdx = Math.max(0, snap.coffeeSlotIndex) % slotCount;
				if (usedCoffeeSlots.has(sIdx)) {
					const free = layout.coffeeRoom.socialSlots.findIndex((_, i) => !usedCoffeeSlots.has(i));
					if (free >= 0) sIdx = free;
				}
				usedCoffeeSlots.add(sIdx);
				actor.coffeeSlotIndex = sIdx;
				const slot = layout.coffeeRoom.socialSlots[sIdx];
				if (slot) {
					actor.coffeeTableIndex = slot.tableIndex;
					actor.coffeeFacingYaw = slot.facingYaw;
					actor.path = buildAgentWalkPath(layout, safe, slot.pos);
					actor.pathIdx = 1;
				}
				actor.folderMesh.visible = false;
				actor.mugMesh.visible = true;
			} else if (snap.locomotion === "sprinting-back") {
				actor.path = buildAgentWalkPath(layout, safe, actor.slot.standPos);
				actor.pathIdx = 1;
				actor.folderMesh.visible = snap.carryFolder;
				actor.mugMesh.visible = false;
			} else if (snap.locomotion === "walking-to-conference" || snap.locomotion === "walking-to-huddle") {
				const cRoom = layout.conferenceRooms[snap.conferenceRoomIndex ?? 0] ?? layout.conferenceRoom;
				const sIdx = snap.conferenceSlotIndex ?? 6;
				const slot = cRoom.seatSlots[sIdx % cRoom.seatSlots.length];
				actor.path = buildAgentWalkPath(layout, safe, slot?.pos ?? cRoom.center);
				actor.pathIdx = 1;
				actor.folderMesh.visible = false;
				actor.mugMesh.visible = false;
			} else if (snap.locomotion === "leaving-to-elevator") {
				startLeaveToElevator(actor, layout);
			}
		}
	};

	const startDeliverToBoss: AgentCharacterSystem["startDeliverToBoss"] = (agentId, layout, slotIndex) => {
		const actor = actors.get(agentId);
		if (!actor) return;
		if (
			actor.locomotion === "walking-to-boss" ||
			actor.locomotion === "at-boss-desk" ||
			actor.locomotion === "walking-to-conference" ||
			actor.locomotion === "in-meeting" ||
			actor.locomotion === "walking-to-huddle" ||
			actor.locomotion === "subagent-huddle" ||
			actor.locomotion === "leaving-to-elevator"
		) return;
		actor.folderSlotIndex = slotIndex;
		actor.bossStandSlotIndex = pickFreeBossStandSlot(agentId, slotIndex);
		actor.path = buildAgentWalkPath(
			layout,
			{ x: actor.root.position.x, y: 0, z: actor.root.position.z },
			bossStandSlotAt(layout.bossOffice, actor.bossStandSlotIndex).pos,
		);
		actor.pathIdx = 1;
		actor.locomotion = "walking-to-boss";
		actor.carryFolder = true;
		actor.folderMesh.visible = true;
		actor.mugMesh.visible = false;
		actor.coffeeSlotIndex = -1;
		actor.coffeeTableIndex = -1;
		actor.sitSlide = 0;
	};

	const startGoToCoffee: AgentCharacterSystem["startGoToCoffee"] = (agentId, layout, slotIndex) => {
		const actor = actors.get(agentId);
		if (!actor) return;
		if (
			actor.locomotion === "walking-to-coffee" ||
			actor.locomotion === "coffee-social" ||
			actor.locomotion === "walking-to-boss" ||
			actor.locomotion === "sprinting-back" ||
			actor.locomotion === "walking-to-conference" ||
			actor.locomotion === "in-meeting" ||
			actor.locomotion === "walking-to-huddle" ||
			actor.locomotion === "subagent-huddle" ||
			actor.locomotion === "leaving-to-elevator" ||
			actor.locomotion === "dying"
		) return;
		const slot = layout.coffeeRoom.socialSlots[slotIndex % layout.coffeeRoom.socialSlots.length];
		if (!slot) return;
		actor.coffeeSlotIndex = slotIndex;
		actor.coffeeTableIndex = slot.tableIndex;
		actor.coffeeFacingYaw = slot.facingYaw;
		actor.path = buildAgentWalkPath(
			layout,
			{ x: actor.root.position.x, y: 0, z: actor.root.position.z },
			slot.pos,
		);
		actor.pathIdx = 1;
		actor.locomotion = "walking-to-coffee";
		actor.carryFolder = false;
		actor.folderMesh.visible = false;
		actor.mugMesh.visible = true;
		actor.bossStandSlotIndex = -1;
		actor.sitSlide = 0;
	};

	const snapToBossWalkMidway: AgentCharacterSystem["snapToBossWalkMidway"] = (agentId, layout, frac, mode) => {
		const actor = actors.get(agentId);
		if (!actor) return;
		const slotIdx =
			mode === "walking-to-boss"
				? pickFreeBossStandSlot(agentId, actor.folderSlotIndex)
				: Math.max(0, actor.bossStandSlotIndex);
		if (mode === "walking-to-boss") actor.bossStandSlotIndex = slotIdx;
		else actor.bossStandSlotIndex = -1;
		const bossPos = bossStandSlotAt(layout.bossOffice, slotIdx).pos;
		const path =
			mode === "walking-to-boss"
				? buildAgentWalkPath(layout, actor.slot.standPos, bossPos)
				: buildAgentWalkPath(layout, bossPos, actor.slot.standPos);
		const clamped = Math.max(0.05, Math.min(0.95, frac));
		const segF = clamped * (path.length - 1);
		const i = Math.min(path.length - 2, Math.floor(segF));
		const local = segF - i;
		const a = path[i]!;
		const b = path[i + 1]!;
		actor.root.position.set(a.x + (b.x - a.x) * local, 0, a.z + (b.z - a.z) * local);
		actor.currentYaw = Math.atan2(b.x - a.x, b.z - a.z);
		actor.root.rotation.y = actor.currentYaw;
		actor.path = path;
		actor.pathIdx = i + 1;
		actor.locomotion = mode;
		actor.carryFolder = true;
		actor.folderMesh.visible = true;
		actor.mugMesh.visible = false;
		actor.sitSlide = 0;
		// A snap is a cut, not a blend: the stride must already be in full swing on the next frame
		actor.running = mode !== "walking-to-boss";
		actor.groundSpeed = actor.running ? Math.min(SPRINT_SPEED, actor.pace.run * 1.2) : actor.pace.walk;
		playClip(actor, actor.running ? "SprintCarryFolder" : "WalkCarryFolder", 0);
	};

	const snapAtBossDesk: AgentCharacterSystem["snapAtBossDesk"] = (agentId, layout, slotIndex) => {
		const actor = actors.get(agentId);
		if (!actor) return;
		actor.folderSlotIndex = slotIndex;
		actor.bossStandSlotIndex = pickFreeBossStandSlot(agentId, slotIndex);
		const slot = bossStandSlotAt(layout.bossOffice, actor.bossStandSlotIndex);
		actor.root.position.set(slot.pos.x, 0, slot.pos.z);
		actor.currentYaw = slot.facingYaw;
		actor.root.rotation.y = actor.currentYaw;
		actor.locomotion = "at-boss-desk";
		actor.carryFolder = false;
		actor.folderMesh.visible = false;
		actor.mugMesh.visible = false;
		actor.sitSlide = 0;
		playClip(actor, "StandAtBossDesk", 0);
	};

	const WALK_SPEED = CHARACTER_CLIPS.walkSpeed;
	const SPRINT_SPEED = CHARACTER_CLIPS.sprintSpeed;
	const tmpQuat = new THREE.Quaternion();
	const tmpQuatB = new THREE.Quaternion();
	const tmpEuler = new THREE.Euler(0, 0, 0, "YXZ");
	const tmpHandL = new THREE.Vector3();
	const tmpHandR = new THREE.Vector3();

	/** Fallback only: procedural body pose for actors whose GLB lacks the baked clip. */
	const applyProceduralBodyPose = (
		actor: AgentActor,
		elapsed: number,
		isMoving: boolean,
		isAtBoss: boolean,
		isBusy: boolean,
		waving: boolean,
	) => {
		for (const bRef of actor.bones.values()) {
			bRef.bone.quaternion.copy(bRef.restQuat);
			bRef.bone.position.copy(bRef.restPos);
		}
		actor.root.updateMatrixWorld(true);

		const lThigh = getBone(actor.bones, "Bip01 L Thigh");
		const rThigh = getBone(actor.bones, "Bip01 R Thigh");
		const lCalf = getBone(actor.bones, "Bip01 L Calf");
		const rCalf = getBone(actor.bones, "Bip01 R Calf");
		const lFoot = getBone(actor.bones, "Bip01 L Foot");
		const rFoot = getBone(actor.bones, "Bip01 R Foot");
		const spine1 = getBone(actor.bones, "Bip01 Spine1");
		const lUpper = getBone(actor.bones, "Bip01 L UpperArm");
		const rUpper = getBone(actor.bones, "Bip01 R UpperArm");
		const lFore = getBone(actor.bones, "Bip01 L Forearm");
		const rFore = getBone(actor.bones, "Bip01 R Forearm");

		if (isMoving) {
			const sprinting = actor.locomotion === "sprinting-back";
			const sw = Math.sin(actor.stridePhase);
			const amp = sprinting ? 0.68 : 0.38;
			const bend = sprinting ? 0.55 : 0.22;

			// Alternating walk / sprint stride
			if (lThigh) {
				tmpDir.set(0.04, -0.95, sw * amp).normalize();
				aimBoneInModelSpace(lThigh, actor.modelRoot, tmpDir, 1.0);
			}
			if (rThigh) {
				tmpDir.set(-0.04, -0.95, -sw * amp).normalize();
				aimBoneInModelSpace(rThigh, actor.modelRoot, tmpDir, 1.0);
			}
			if (lCalf) {
				tmpDir.set(0.02, -0.92, -Math.max(0, -sw) * bend - (sprinting ? 0.2 : 0.04)).normalize();
				aimBoneInModelSpace(lCalf, actor.modelRoot, tmpDir, 1.0);
			}
			if (rCalf) {
				tmpDir.set(-0.02, -0.92, -Math.max(0, sw) * bend - (sprinting ? 0.2 : 0.04)).normalize();
				aimBoneInModelSpace(rCalf, actor.modelRoot, tmpDir, 1.0);
			}
			// Forward sprint torso lean
			applyModelSpaceEulerOffset(spine1, actor.modelRoot, sprinting ? 0.24 : 0.05, 0, 0);
			// Left arm pumps naturally; right arm clutches the Lumon Work Folder against torso!
			if (lUpper) {
				tmpDir.set(0.18, -0.82, -sw * (sprinting ? 0.65 : 0.32)).normalize();
				aimBoneInModelSpace(lUpper, actor.modelRoot, tmpDir, 1.0);
			}
			if (lFore) {
				tmpDir.set(-0.10, -0.35, sprinting ? 0.90 : 0.45).normalize();
				aimBoneInModelSpace(lFore, actor.modelRoot, tmpDir, 1.0);
			}
			if (rUpper) {
				tmpDir.set(-0.16, -0.78, 0.54).normalize();
				aimBoneInModelSpace(rUpper, actor.modelRoot, tmpDir, 1.0);
			}
			if (rFore) {
				tmpDir.set(0.32, 0.14, 0.92).normalize();
				aimBoneInModelSpace(rFore, actor.modelRoot, tmpDir, 1.0);
			}
		} else if (isAtBoss) {
			// Standing politely at Boss's walnut desk awaiting next directive
			const breath = Math.sin(elapsed * 1.8 + actor.phase) * 0.012;
			applyModelSpaceEulerOffset(spine1, actor.modelRoot, 0.02 + breath, 0, 0);
			if (lUpper) {
				tmpDir.set(0.14, -0.96, 0.18).normalize();
				aimBoneInModelSpace(lUpper, actor.modelRoot, tmpDir, 1.0);
			}
			if (rUpper) {
				tmpDir.set(-0.14, -0.96, 0.18).normalize();
				aimBoneInModelSpace(rUpper, actor.modelRoot, tmpDir, 1.0);
			}
			if (lFore) {
				tmpDir.set(-0.26, -0.65, 0.72).normalize();
				aimBoneInModelSpace(lFore, actor.modelRoot, tmpDir, 1.0);
			}
			if (rFore) {
				tmpDir.set(0.26, -0.65, 0.72).normalize();
				aimBoneInModelSpace(rFore, actor.modelRoot, tmpDir, 1.0);
			}
		} else {
			// Seated typing / alert waving pose at desk
			if (lThigh) {
				tmpDir.set(0.06, 0.02, 0.99).normalize();
				aimBoneInModelSpace(lThigh, actor.modelRoot, tmpDir, 1.0);
			}
			if (rThigh) {
				tmpDir.set(-0.06, 0.02, 0.99).normalize();
				aimBoneInModelSpace(rThigh, actor.modelRoot, tmpDir, 1.0);
			}
			if (lCalf) {
				tmpDir.set(0.02, -0.99, 0.08).normalize();
				aimBoneInModelSpace(lCalf, actor.modelRoot, tmpDir, 1.0);
			}
			if (rCalf) {
				tmpDir.set(-0.02, -0.99, 0.08).normalize();
				aimBoneInModelSpace(rCalf, actor.modelRoot, tmpDir, 1.0);
			}
			if (lFoot) lFoot.bone.quaternion.copy(lFoot.restQuat);
			if (rFoot) rFoot.bone.quaternion.copy(rFoot.restQuat);

			const breath = Math.sin(elapsed * 1.9 + actor.phase) * 0.014;
			applyModelSpaceEulerOffset(spine1, actor.modelRoot, 0.05 + breath, 0, 0);

			const typeSpeed = 9.5 + (actor.phase % 3.5);
			const lTap = isBusy ? Math.sin(elapsed * typeSpeed + actor.phase) * 0.055 : 0;
			const rTap = isBusy ? Math.sin(elapsed * typeSpeed * 1.13 + actor.phase + 2.1) * 0.055 : 0;

			if (lUpper) {
				tmpDir.set(0.20, -0.82, 0.54).normalize();
				aimBoneInModelSpace(lUpper, actor.modelRoot, tmpDir, 1.0);
			}
			if (rUpper) {
				if (waving) {
					const wave = Math.sin(elapsed * 5.2 + actor.phase) * 0.12;
					tmpDir.set(-0.56 - wave * 0.5, 0.28, 0.56).normalize();
				} else {
					tmpDir.set(-0.20, -0.82, 0.54).normalize();
				}
				aimBoneInModelSpace(rUpper, actor.modelRoot, tmpDir, 1.0);
			}
			if (lFore) {
				tmpDir.set(-0.24, -0.22 + lTap, 0.94).normalize();
				aimBoneInModelSpace(lFore, actor.modelRoot, tmpDir, 1.0);
			}
			if (rFore) {
				if (waving) {
					const wave = Math.sin(elapsed * 5.2 + actor.phase) * 0.30;
					tmpDir.set(-0.18 + wave, 0.92, 0.24).normalize();
				} else {
					tmpDir.set(0.24, -0.22 + rTap, 0.94).normalize();
				}
				aimBoneInModelSpace(rFore, actor.modelRoot, tmpDir, 1.0);
			}
		}
	};

	/** Seat the carried folder in the hands, riding the chest rotation of the playing clip. */
	const tiltAxis = new THREE.Vector3(1, 0, 0);
	const tmpHoldTurn = new THREE.Quaternion();
	const tmpHandTurn = new THREE.Quaternion();
	let folderTilt = 0;
	const placeFolderFromBones = (actor: AgentActor, clip: "WalkCarryFolder" | "SprintCarryFolder", tilt = 0) => {
		const chest = getBone(actor.bones, "Bip01 Spine2");
		const lHand = getBone(actor.bones, "Bip01 L Hand");
		const rHand = getBone(actor.bones, "Bip01 R Hand");
		if (!chest || !lHand || !rHand || !actor.chestRestInv) return false;
		const spec = CHARACTER_CLIPS.folder[clip];
		// Chest delta from rest, expressed in the actor root frame
		actor.root.getWorldQuaternion(tmpQuat).invert();
		chest.bone.getWorldQuaternion(tmpQuatB);
		tmpQuat.multiply(tmpQuatB).multiply(actor.chestRestInv);
		tmpQuatB.set(spec.quaternion[0], spec.quaternion[1], spec.quaternion[2], spec.quaternion[3]);
		actor.folderMesh.quaternion.copy(tmpQuat).multiply(tmpQuatB);
		if (tilt) actor.folderMesh.quaternion.premultiply(tmpQuat.setFromAxisAngle(tiltAxis, tilt));

		actor.root.worldToLocal(rHand.bone.getWorldPosition(tmpHandR));
		if (spec.mode === "hands") {
			actor.root.worldToLocal(lHand.bone.getWorldPosition(tmpHandL));
			tmpHandR.add(tmpHandL).multiplyScalar(0.5);
			tmpVec.set(0, spec.handLocal[1], spec.handLocal[2]);
		} else {
			tmpVec.set(spec.handLocal[0], spec.handLocal[1], spec.handLocal[2]);
		}
		tmpVec.applyQuaternion(actor.folderMesh.quaternion);
		actor.folderMesh.position.copy(tmpHandR).sub(tmpVec);
		return true;
	};

	const bodyInput: BodyInput = { dt: 0, seated: false, moving: false, sprinting: false, carrying: false, breath: 0, holdHands: false, typing: false, near: false, swing: false, cup: false, sip: 0 };
	const subInput: BodyInput = { dt: 0, seated: true, moving: false, sprinting: false, carrying: false, breath: 0, holdHands: true, typing: true, near: true, swing: false, cup: false, sip: 0 };
	const gazeInput = { dt: 0, headQuat: new THREE.Quaternion(), eyePos: new THREE.Vector3(), target: new THREE.Vector3(), shifted: false, talk: 0, alert: 0, reading: false };
	const tmpScale = new THREE.Vector3();

	const aimFace = (face: FaceRig, head: THREE.Bone, target: THREE.Vector3, dt: number, shifted: boolean, talk: number, alert: number, reading: boolean) => {
		gazeInput.target.copy(target);
		head.matrixWorld.decompose(gazeInput.eyePos, gazeInput.headQuat, tmpScale);
		gazeInput.eyePos.copy(face.eyeLocal).applyMatrix4(head.matrixWorld);
		gazeInput.dt = dt;
		gazeInput.shifted = shifted;
		gazeInput.talk = talk;
		gazeInput.alert = alert;
		gazeInput.reading = reading;
		face.update(gazeInput);
	};

	/** Pick the next thing to look at. Returns true when the eyes jump to something else. */
	const chooseGaze = (
		actor: AgentActor,
		dt: number,
		c: { talking: boolean; peer: boolean; moving: boolean; work: boolean; busy: boolean; dist: number; bearing: number },
	): boolean => {
		actor.gazeTimer -= dt;
		const was = actor.gaze;
		// A voice or a coworker takes the eyes at once; everything else waits until the current look is over.
		const urgent = (c.talking && was !== "player" && was !== "away") || (c.peer && was !== "peer" && was !== "away" && !c.talking);
		if (actor.gazeTimer > 0 && !urgent && (was !== "peer" || c.peer)) return false;
		const x = Math.random();
		const set = (g: AgentActor["gaze"], min: number, span: number) => {
			actor.gaze = g;
			actor.gazeTimer = min + Math.random() * span;
			if (g === "away") actor.gazeAway.set((Math.random() - 0.5) * 2.2, -0.45 + Math.random() * 0.5, 2);
		};
		const canSee = c.dist < 5.5 && c.bearing < 1.75;
		if (c.talking) was === "player" && x < 0.8 ? set("away", 0.45, 0.8) : set("player", 1.8, 2.8);
		else if (c.peer) was === "peer" && x < 0.5 ? set("away", 0.5, 1) : set("peer", 1.2, 2);
		else if (c.moving) canSee && was !== "player" && x < 0.4 ? set("player", 0.6, 0.9) : set("ahead", 1.2, 2.6);
		// Someone stands close: a short look, back to work, and a longer time before the next one.
		else if (canSee && was !== "player" && x < 0.38) set("player", 0.8, 1.5);
		else if (c.work) x > 0.9 ? set("away", 0.7, c.busy ? 0.9 : 2.4) : x > 0.76 ? set("keys", 0.35, 0.6) : set("work", 1.8, c.busy ? 4.5 : 3);
		else canSee && x < 0.6 ? set("player", 1.4, 1.8) : set("away", 1, 2.2);
		return was !== actor.gaze;
	};

	/** The hit spring on top of a ragdoll pose. */
	const joltBones = (actor: AgentActor) => {
		if (Math.abs(actor.hitPitch) + Math.abs(actor.hitRoll) + Math.abs(actor.hitYaw) < 0.004) return;
		actor.modelRoot.getWorldQuaternion(tmpQuat);
		for (const [bone, share] of HIT_CHAIN) {
			const ref = getBone(actor.bones, bone);
			if (ref) addModelSpaceOffset(ref.bone, tmpQuat, tmpQuatB.setFromEuler(tmpEuler.set(actor.hitPitch * share, actor.hitYaw * share, actor.hitRoll * share, "YXZ")));
		}
	};

	const stepHitSpring = (actor: AgentActor, h: number) => {
		actor.hitPitchVel += (-actor.hitPitch * 210 - actor.hitPitchVel * 17) * h;
		actor.hitRollVel += (-actor.hitRoll * 210 - actor.hitRollVel * 17) * h;
		actor.hitYawVel += (-actor.hitYaw * 190 - actor.hitYawVel * 17) * h;
		actor.hitYaw += actor.hitYawVel * h;
		actor.hitPitch += actor.hitPitchVel * h;
		actor.hitRoll += actor.hitRollVel * h;
	};

	const update: AgentCharacterSystem["update"] = (
		dt,
		elapsed,
		playerPos,
		agentsById,
		getSpeakingAmp,
		onKeystroke,
		onFolderDropped,
		onReturnedToDesk,
		onFootstep,
		overviewMode = false,
		onChairSwivel,
		onElevatorMotion,
		onBodyImpact,
		onChairKick,
	) => {
		if (pendingElevatorEvents.length > 0 && onElevatorMotion) {
			for (const ev of pendingElevatorEvents) onElevatorMotion(ev.kind, ev.agentId);
			pendingElevatorEvents.length = 0;
		}
		viewFrom.set(playerPos.x, playerPos.y > 0.6 ? playerPos.y : 1.62, playerPos.z);
		const pulse = 0.5 + 0.5 * Math.sin(elapsed * 5.2);
		const nowMs = performance.now();
		mixerFrame++;

		const toRemove: string[] = [];
		let lodCount = 0;
		stepDust(dt);

		const isMovingLocomotion = (loc: ActorLocomotion) =>
			loc === "walking-to-boss" ||
			loc === "walking-to-coffee" ||
			loc === "sprinting-back" ||
			loc === "walking-to-conference" ||
			loc === "walking-to-huddle" ||
			loc === "leaving-to-elevator";
		const crowdWeightOf = (a: AgentActor): number => {
			if (isMovingLocomotion(a.locomotion)) return 1.0;
			if (
				a.locomotion === "at-boss-desk" ||
				a.locomotion === "coffee-social" ||
				(a.locomotion === "seated" && lostSeats.has(a.deskKey))
			)
				return 0.35;
			return 0;
		};
		const crowdSnapshot: CrowdAgent[] = [];
		for (const a of actors.values()) {
			if (a.locomotion === "dying" || a.combatState === "ko") continue;
			crowdSnapshot.push({
				id: a.agentId,
				x: a.root.position.x,
				z: a.root.position.z,
				vx: a.velX,
				vz: a.velZ,
				weight: crowdWeightOf(a),
			});
		}

		for (const p of chairKicks) onChairKick?.(p);
		chairKicks.length = 0;
		// A chair that no ragdoll moves rolls on by itself.
		for (const c of chairs.values()) {
			if (!c.driver && chairMoves(c)) rollChair(c, dt, liveLayoutRef?.colliders ?? null, chairs.values());
			c.driver = null;
		}
		for (const actor of actors.values()) {
			const agent = agentsById.get(actor.agentId) ?? actor.lastAgent;
			actor.lastAgent = agent;
			if (motion && motionWaiting.size > 0 && actor.combatState === "none" && motionWaiting.delete(actor)) installMotion(actor, motion);

			actor.hurt = Math.max(0, actor.hurt - dt / 14);
			const chair = chairs.get(actor.deskKey);
			if (chair && actor.locomotion === "seated" && actor.combatState === "none") {
				// Pulled back to the desk by the person who sits down.
				const away = Math.hypot(actor.slot.seatPos.x - chair.x, actor.slot.seatPos.z - chair.z);
				const k = Math.min(1 - Math.exp(-dt * 6), (2 * dt) / Math.max(1e-3, away));
				chair.vx = chair.vz = chair.spin = 0;
				chair.x += (actor.slot.seatPos.x - chair.x) * k;
				chair.z += (actor.slot.seatPos.z - chair.z) * k;
				const turn = normalizeAngle(actor.currentYaw - chair.yaw);
				chair.yaw += turn * k;
				if (Math.hypot(actor.slot.seatPos.x - chair.x, actor.slot.seatPos.z - chair.z) < 0.004 && Math.abs(turn) < 0.02) chairs.delete(actor.deskKey);
			}

			// Ragdoll collapse + severance dissolve before removal!
			if (actor.locomotion === "dying") {
				actor.dyingTimer += dt;
				const t = Math.min(1, actor.dyingTimer / actor.dyingDuration);
				const distD = Math.hypot(playerPos.x - actor.root.position.x, playerPos.z - actor.root.position.z);
				if (actor.ragdoll) {
					stepRagdoll(actor.ragdoll, dt, liveLayoutRef, onBodyImpact);
					applyRagdollToSkeleton(actor.ragdoll, actor.root, actor.bones);
					if (!actor.ragdoll.settled) {
						stepHitSpring(actor, Math.min(dt, 0.033));
						joltBones(actor);
					}
					actor.body?.keepHandsUp(actor.root);
				}
				// Phase 2: clean upward severance dissolve fade (NO ugly shrinking scale!)
				if (t > 0.62) {
					const fade = Math.max(0, 1 - (t - 0.62) / 0.38);
					actor.modelRoot.traverse((obj) => {
						if (!(obj as THREE.Mesh).isMesh) return;
						const mats = Array.isArray((obj as THREE.Mesh).material)
							? ((obj as THREE.Mesh).material as THREE.Material[])
							: [(obj as THREE.Mesh).material as THREE.Material];
						for (const mat of mats) {
							const std = mat as THREE.MeshStandardMaterial;
							if (!std.isMeshStandardMaterial || std.name.toLowerCase().includes("opacity") || std.name.toLowerCase().includes("glasses")) continue;
							std.transparent = true;
							std.opacity = fade;
							std.emissive.setHex(0x5ef2c2);
							std.emissiveIntensity = (1 - fade) * 1.35;
						}
					});
					actor.contactShadow.visible = fade > 0.15;
				}
				const headBone = getBone(actor.bones, "Bip01 Head");
				if (headBone) headBone.bone.getWorldPosition(actor.headPos);
				stepTag(actor, dt, distD, true);
				if (t >= 1) {
					const cb = actor.onDeathComplete;
					actor.onDeathComplete = null;
					actor.ragdoll = null;
					if (cb) cb();
					else toRemove.push(actor.agentId);
				}
				continue;
			}

			const isAlert = agent.status === "needs-you" || agent.needsYou !== null;
			const isBusy = agent.status === "busy";
			const talkAmp = getSpeakingAmp(agent.id);

			// Regenerate HP after 8s out of combat
			if (actor.combatState === "none" && actor.hp < actor.maxHp && nowMs - actor.lastHitAt > 8000) {
				actor.hp = actor.maxHp;
				actor.lastBadgeKey = "";
			}

			// Real FPS combat physics: ragdoll knockdowns/KO, bone-blended get-up, flinch
			if (actor.combatState === "flinch") {
				// A flinch is a layer on the pose the person has: the same clip, gaze and chair go on, the spring moves the body.
				if (actor.knockVel.lengthSq() > 0.001) {
					const nx = actor.root.position.x + actor.knockVel.x * dt;
					const nz = actor.root.position.z + actor.knockVel.z * dt;
					if (liveLayoutRef) {
						const safe = resolvePlayerCollision({ x: nx, y: 0, z: nz }, 0.42, liveLayoutRef.colliders);
						actor.root.position.x = safe.x;
						actor.root.position.z = safe.z;
					} else {
						actor.root.position.x = nx;
						actor.root.position.z = nz;
					}
					actor.knockVel.multiplyScalar(Math.exp(-dt * 6.5));
				}
				actor.combatTimer -= dt;
				if (actor.combatTimer <= 0) {
					actor.combatState = "none";
					if (actor.locomotion === "seated" && liveLayoutRef && Math.hypot(actor.root.position.x - actor.slot.seatPos.x, actor.root.position.z - actor.slot.seatPos.z) > 0.6)
						startSprintBackToDesk(actor.agentId, liveLayoutRef, { carryFolder: false, force: true });
				}
			} else if (actor.combatState !== "none") {
				actor.modelRoot.visible = true;
				actor.folderMesh.visible = false;
				actor.mugMesh.visible = false;
				actor.contactShadow.visible = true;

				if (actor.combatState === "knocked-down" || actor.combatState === "ko") {
					if (!actor.ragdoll) {
						actor.ragdoll = startRagdoll(actor);
					}
					stepRagdoll(actor.ragdoll, dt, liveLayoutRef, onBodyImpact);
					applyRagdollToSkeleton(actor.ragdoll, actor.root, actor.bones);
					if (!actor.ragdoll.settled) {
						stepHitSpring(actor, Math.min(dt, 0.033));
						joltBones(actor);
					}
					actor.body?.keepHandsUp(actor.root);
				} else if (actor.combatState === "getting-up") {
					const riseFrac = Math.max(0, Math.min(1, 1 - actor.combatTimer / 1.35));
					const smooth = riseFrac * riseFrac * (3 - 2 * riseFrac);
					actor.root.position.y = 0;
					actor.root.rotation.x = 0;
					actor.modelRoot.position.set(0, 0, 0);
					actor.modelRoot.rotation.set(0, 0, 0);
					const crouch = Math.sin(riseFrac * Math.PI);
					// Blend toward the live standing clip, so the end of the recovery already is the next pose.
					const live = playClip(actor, "StandAtBossDesk", 0) && actor.mixer && actor.body;
					if (live) {
						actor.body!.restore();
						actor.mixer!.update(dt);
						actor.body!.save();
					}
					const bPelvis = getBone(actor.bones, "Bip01 Pelvis");
					if (bPelvis) {
						if (!live) bPelvis.bone.position.copy(bPelvis.restPos);
						// First gather the legs, then lift the hips.
						bPelvis.bone.position.lerpVectors(actor.getUpFromPos, bPelvis.bone.position, smooth);
					}
					for (const [k, bRef] of actor.bones) {
						const startQ = actor.getUpFromQuats?.get(k);
						const goal = live ? bRef.bone.quaternion : bRef.restQuat;
						if (startQ) bRef.bone.quaternion.slerpQuaternions(startQ, tmpQuat.copy(goal), smooth);
						else bRef.bone.quaternion.copy(goal);
					}
					actor.root.updateMatrixWorld(true);
					if (crouch > 0.05) {
						actor.modelRoot.getWorldQuaternion(tmpQuat);
						for (const [bone, angle] of GET_UP_CROUCH) {
							const ref = getBone(actor.bones, bone);
							if (ref) addModelSpaceOffset(ref.bone, tmpQuat, tmpQuatB.setFromEuler(tmpEuler.set(angle * crouch, 0, 0, "YXZ")));
						}
					}
					// Nothing goes through the carpet on the way up.
					let low = 0;
					for (const [bone, pad] of FLOOR_POINTS) {
						const ref = getBone(actor.bones, bone);
						if (ref) low = Math.min(low, tmpVec.setFromMatrixPosition(ref.bone.matrixWorld).y - pad);
					}
					if (low < 0) actor.modelRoot.position.y = -low;
				}

				const headBoneC = getBone(actor.bones, "Bip01 Head");
				if (headBoneC) headBoneC.bone.getWorldPosition(actor.headPos);
				else actor.headPos.set(actor.root.position.x, 0.8, actor.root.position.z);

				const badgeKeyC = `${agent.name}:combat:${Math.round(actor.hp)}:${actor.combatState}`;
				if (badgeKeyC !== actor.lastBadgeKey) {
					actor.lastBadgeKey = badgeKeyC;
					actor.badgeCtx.setTransform(actor.badgeScale, 0, 0, actor.badgeScale, 0, 0);
					drawStatusBadge(actor.badgeCtx, 512, 128, agent, pulse, actor.hp / actor.maxHp, actor.combatState === "ko");
					actor.badgeTex.needsUpdate = true;
				}
				const cDist = Math.hypot(playerPos.x - actor.root.position.x, playerPos.z - actor.root.position.z);
				stepTag(actor, dt, cDist, true);

				if (actor.combatState !== "ko") {
					actor.combatTimer -= dt;
					if (actor.combatTimer <= 0) {
						if (actor.combatState === "knocked-down") {
							actor.getUpFromQuats = snapshotActorBones(actor);
							actor.getUpFromPos.copy(getBone(actor.bones, "Bip01 Pelvis")?.bone.position ?? actor.root.position);
							actor.ragdoll = null;
							actor.combatState = "getting-up";
							actor.combatTimer = 1.35;
						} else if (actor.combatState === "getting-up") {
							actor.combatState = "none";
							actor.getUpFromQuats = null;
							actor.ragdoll = null;
							actor.knockTilt = 0;
							actor.root.rotation.x = 0;
							actor.root.position.y = 0;
							actor.modelRoot.position.y = 0;
							for (const bRef of actor.bones.values()) {
								bRef.bone.position.copy(bRef.restPos);
							}
							actor.body?.reset();
							actor.body?.restore();
							if (actor.locomotion === "seated" && actor.root.position.distanceTo(tmpVec.set(actor.slot.seatPos.x, 0, actor.slot.seatPos.z)) > 0.03) {
								actor.sitFrom.copy(actor.root.position);
								actor.sitSlide = 1;
							}
							if (liveLayoutRef && Math.hypot(actor.root.position.x - actor.slot.seatPos.x, actor.root.position.z - actor.slot.seatPos.z) > 0.6) {
								startSprintBackToDesk(actor.agentId, liveLayoutRef, { carryFolder: false, force: true });
							}
						}
					}
				}
				continue;
			}

			// Handle locomotion movement along waypoint path (Boss's Office, Coffee Room, Conference, Elevator, or SPRINT back!)
			let speed = 0;
			const isInMeeting = actor.locomotion === "in-meeting" || actor.locomotion === "subagent-huddle";
			const isMovingState =
				actor.locomotion === "walking-to-boss" ||
				actor.locomotion === "walking-to-coffee" ||
				actor.locomotion === "sprinting-back" ||
				actor.locomotion === "walking-to-conference" ||
				actor.locomotion === "walking-to-huddle" ||
				actor.locomotion === "leaving-to-elevator";
			// Out of the chair first: the legs take the weight on the spot, then the first step follows.
			if (isMovingState && actor.currentClip?.startsWith("Seated") && actor.elevatorWaitTimer <= 0) {
				actor.elevatorWaitTimer = RISE_SECONDS;
				actor.rise = RISE_SECONDS;
				actor.groundSpeed = 0;
			}
			if (isMovingState) {
				if (actor.elevatorWaitTimer > 0) {
					actor.elevatorWaitTimer = Math.max(0, actor.elevatorWaitTimer - dt);
					actor.velX = 0;
					actor.velZ = 0;
				} else {
				const sprinting = actor.hurt < 0.3 && (
					actor.locomotion === "sprinting-back" ||
					actor.locomotion === "walking-to-conference" ||
					actor.locomotion === "walking-to-huddle");
				const cruise: number = sprinting ? Math.min(SPRINT_SPEED, actor.pace.run * 1.2) : Math.min(WALK_SPEED, actor.pace.walk * actor.baseScale.z) * (1 - 0.35 * actor.hurt);
				const accel = sprinting ? 5.2 : 2.3;
				const oldX = actor.root.position.x;
				const oldZ = actor.root.position.z;
				// Advance intermediate waypoints cleanly when steered laterally around a coworker.
				while (actor.pathIdx < actor.path.length - 1) {
					const wp = actor.path[actor.pathIdx]!;
					const nextWp = actor.path[actor.pathIdx + 1]!;
					const distW = Math.hypot(wp.x - oldX, wp.z - oldZ);
					const passed =
						distW < 0.95 &&
						(oldX - wp.x) * (nextWp.x - wp.x) + (oldZ - wp.z) * (nextWp.z - wp.z) >= 0;
					if (distW <= 0.48 || passed) actor.pathIdx++;
					else break;
				}
				const wp0 = actor.path[actor.pathIdx];
				let desiredSpeed = actor.groundSpeed;
				if (wp0) {
					// Heading: a point a little further along the path, so the body turns before the corner, not after it.
					let ahead = 0.3 + actor.groundSpeed * 0.16;
					let px = oldX;
					let pz = oldZ;
					let left = 0;
					let aimX = wp0.x;
					let aimZ = wp0.z;
					let limit = cruise;
					for (let i = actor.pathIdx; i < actor.path.length; i++) {
						const w = actor.path[i]!;
						const seg = Math.hypot(w.x - px, w.z - pz);
						if (ahead > 0) {
							const u = seg > 1e-4 ? Math.min(1, ahead / seg) : 1;
							aimX = px + (w.x - px) * u;
							aimZ = pz + (w.z - pz) * u;
							ahead -= seg;
						}
						left += seg;
						const n = actor.path[i + 1];
						if (n && seg > 1e-3 && left < 3) {
							const turn = Math.abs(normalizeAngle(Math.atan2(n.x - w.x, n.z - w.z) - Math.atan2(w.x - px, w.z - pz)));
							const corner = cruise * (1 - 0.6 * Math.min(1, turn / 1.5));
							limit = Math.min(limit, Math.sqrt(corner * corner + 2 * accel * left));
						}
						px = w.x;
						pz = w.z;
					}
					limit = Math.min(limit, Math.sqrt(2 * accel * left) + 0.14);
					const dAim = normalizeAngle(Math.atan2(aimX - oldX, aimZ - oldZ) - actor.currentYaw);
					// Nobody walks backward out of a chair: turn first, then go.
					limit *= Math.max(0.1, Math.cos(Math.min(1.5, Math.abs(dAim) * 0.8)));
					const before = actor.groundSpeed;
					actor.groundSpeed += Math.max(-accel * 1.6 * dt, Math.min(accel * dt, limit - actor.groundSpeed));
					actor.groundSpeed = Math.max(0.12, actor.groundSpeed);
					desiredSpeed = actor.groundSpeed;
					const dxp = wp0.x - oldX;
					const dzp = wp0.z - oldZ;
					const distW = Math.hypot(dxp, dzp);
					const prefVx = distW > 1e-4 ? (dxp / distW) * desiredSpeed : 0;
					const prefVz = distW > 1e-4 ? (dzp / distW) * desiredSpeed : 0;
					const steered = steerAroundAgents(
						{ id: actor.agentId, x: oldX, z: oldZ, vx: actor.velX, vz: actor.velZ, weight: 1 },
						prefVx,
						prefVz,
						cruise,
						crowdSnapshot,
					);
					const rawX = oldX + steered.vx * dt;
					const rawZ = oldZ + steered.vz * dt;
					const safe = liveLayoutRef
						? resolvePlayerCollision({ x: rawX, y: 0, z: rawZ }, AGENT_RADIUS, liveLayoutRef.colliders)
						: { x: rawX, y: 0, z: rawZ };
					actor.root.position.x = safe.x;
					actor.root.position.z = safe.z;
					const inv = 1 / Math.max(dt, 1e-4);
					actor.velX = (safe.x - oldX) * inv;
					actor.velZ = (safe.z - oldZ) * inv;
					speed = Math.hypot(actor.velX, actor.velZ);
					const moveYaw =
						speed > 0.15
							? Math.atan2(actor.velX, actor.velZ)
							: Math.atan2(aimX - oldX, aimZ - oldZ);
					const dMove = normalizeAngle(moveYaw - actor.currentYaw);
					const yawStep = Math.max(-5.2 * dt, Math.min(5.2 * dt, dMove * Math.min(1, dt * (sprinting ? 11 : 7))));
					actor.currentYaw = normalizeAngle(actor.currentYaw + yawStep);
					actor.root.rotation.y = actor.currentYaw;
					actor.leanPitch += (Math.max(-0.1, Math.min(0.12, (speed - before) * inv * 0.022)) - actor.leanPitch) * Math.min(1, dt * 7);
					actor.leanRoll += (Math.max(-0.13, Math.min(0.13, -yawStep * inv * speed * 0.035)) - actor.leanRoll) * Math.min(1, dt * 7);
					// Check final waypoint arrival with generous clearance so steering never orbits the goal.
					const lastWp = actor.path[actor.path.length - 1]!;
					if (
						actor.pathIdx >= actor.path.length - 1 &&
						Math.hypot(lastWp.x - actor.root.position.x, lastWp.z - actor.root.position.z) <= Math.max(speed * dt + 0.04, 0.14)
					) {
						actor.root.position.x = lastWp.x;
						actor.root.position.z = lastWp.z;
						actor.pathIdx = actor.path.length;
					}
				}
				// Two steps in one clip loop, at the rate of the clip.
				actor.running = speed > (actor.running ? 1.9 : 2.25);
				actor.stridePhase += dt * (speed / ((actor.running ? actor.pace.run : actor.pace.walk) * actor.baseScale.z)) * Math.PI * 2 / (actor.running ? actor.pace.runLoop : actor.pace.walkLoop);
				const stepCount = Math.floor(actor.stridePhase / Math.PI);
				if (stepCount > actor.lastStepCount) {
					actor.lastStepCount = stepCount;
					const dStep = Math.hypot(playerPos.x - actor.root.position.x, playerPos.z - actor.root.position.z);
					onFootstep?.(actor.agentId, actor.root.position, sprinting, dStep);
				}

				if (actor.pathIdx >= actor.path.length) {
					actor.velX = 0;
					actor.velZ = 0;
					if (actor.locomotion === "walking-to-boss") {
						// Start polite 1.15s drop-off bow; commit folder at u >= 0.42
						actor.locomotion = "at-boss-desk";
						actor.handoffTimer = 1.15;
						actor.handoffFolderCommitted = false;
					} else if (actor.locomotion === "walking-to-coffee") {
						actor.carryFolder = false;
						actor.folderMesh.visible = false;
						actor.mugMesh.visible = true;
						actor.locomotion = "coffee-social";
					} else if (actor.locomotion === "walking-to-conference") {
						actor.carryFolder = false;
						actor.folderMesh.visible = false;
						actor.mugMesh.visible = false;
						actor.meetingYaw = actor.conferenceTargetYaw;
						actor.currentYaw = actor.conferenceTargetYaw;
						actor.root.rotation.y = actor.conferenceTargetYaw;
						actor.locomotion = "in-meeting";
						actor.sitSlide = 0;
					} else if (actor.locomotion === "walking-to-huddle") {
						actor.carryFolder = false;
						actor.folderMesh.visible = false;
						actor.mugMesh.visible = false;
						actor.meetingYaw = actor.conferenceTargetYaw;
						actor.currentYaw = actor.conferenceTargetYaw;
						actor.root.rotation.y = actor.conferenceTargetYaw;
						actor.locomotion = "subagent-huddle";
						actor.sitSlide = 0;
					} else if (actor.locomotion === "leaving-to-elevator") {
						onElevatorMotion?.("depart", actor.agentId);
						toRemove.push(actor.agentId);
						continue;
					} else {
						actor.carryFolder = false;
						actor.folderMesh.visible = false;
						actor.mugMesh.visible = false;
						actor.locomotion = "seated";
						actor.sitFrom.copy(actor.root.position);
						actor.sitSlide = 1;
						onReturnedToDesk(actor.agentId);
					}
				}
				}
			}
			const isMoving =
				actor.locomotion === "walking-to-boss" ||
				actor.locomotion === "walking-to-coffee" ||
				actor.locomotion === "sprinting-back" ||
				actor.locomotion === "walking-to-conference" ||
				actor.locomotion === "walking-to-huddle" ||
				actor.locomotion === "leaving-to-elevator";
			if (!isMoving || speed === 0) {
				actor.groundSpeed = 0;
				actor.velX = 0;
				actor.velZ = 0;
				const relax = Math.exp(-dt * 6);
				actor.leanPitch *= relax;
				actor.leanRoll *= relax;
			}
			if (actor.rise > 0) {
				actor.rise = isMoving ? Math.max(0, actor.rise - dt) : 0;
				actor.leanPitch = 0.12 * Math.sin((Math.PI * actor.rise) / RISE_SECONDS);
			}
			const isAtBoss = actor.locomotion === "at-boss-desk";
			const isCoffee = actor.locomotion === "coffee-social";
			// Without a desk or a chair the work goes on standing, a step back from the wreck.
			const seatless = actor.locomotion === "seated" && lostSeats.has(actor.deskKey);
			const isSeated = actor.locomotion === "seated" && !seatless;
			if (seatless) {
				actor.sitSlide = 1;
				const yaw = actor.slot.facingYaw, tx = actor.slot.seatPos.x - Math.sin(yaw) * SEATLESS_STEP - actor.root.position.x, tz = actor.slot.seatPos.z - Math.cos(yaw) * SEATLESS_STEP - actor.root.position.z, far = Math.hypot(tx, tz), k = far > 1e-4 ? Math.min(1, (dt * 0.9) / far) : 0;
				actor.root.position.x += tx * k; actor.root.position.z += tz * k;
				actor.sitFrom.x = actor.root.position.x; actor.sitFrom.z = actor.root.position.z;
			}

			// At the chair a person turns the back to it on the feet, then sits down.
			const turning = isSeated && actor.sitSlide === 1 && Math.abs(normalizeAngle(actor.slot.facingYaw - actor.currentYaw)) > 0.4;
			if (isSeated && actor.sitSlide > 0 && !turning) {
				actor.sitSlide = Math.max(0, actor.sitSlide - dt / SIT_SLIDE_SECONDS);
				const k = actor.sitSlide * actor.sitSlide * (3 - 2 * actor.sitSlide);
				actor.root.position.x = actor.slot.seatPos.x + (actor.sitFrom.x - actor.slot.seatPos.x) * k;
				actor.root.position.z = actor.slot.seatPos.z + (actor.sitFrom.z - actor.slot.seatPos.z) * k;
			}

			// Spawn materialization pop-in (preserving unique stature scale)
			if (actor.spawnAnim < 1) {
				actor.spawnAnim = Math.min(1, actor.spawnAnim + dt * 3.0);
				const s = 0.85 + 0.15 * actor.spawnAnim;
				actor.modelRoot.scale.set(actor.baseScale.x * s, actor.baseScale.y * s, actor.baseScale.z * s);
			}

			const dx = playerPos.x - actor.root.position.x;
			const dz = playerPos.z - actor.root.position.z;
			const dist = Math.hypot(dx, dz);
			const playerAngle = Math.atan2(dx, dz);
			const speakerActor =
				isInMeeting && !meetingLookAtPlayer && meetingSpeakerId && meetingSpeakerId !== actor.agentId
					? actors.get(meetingSpeakerId) ?? null
					: isCoffee && coffeeSpeakerId && coffeeSpeakerId !== actor.agentId
						? (() => {
								const s = actors.get(coffeeSpeakerId);
								return s && s.locomotion === "coffee-social" && s.coffeeTableIndex === actor.coffeeTableIndex ? s : null;
							})()
						: null;
			const speakerDx = speakerActor ? speakerActor.root.position.x - actor.root.position.x : 0;
			const speakerDz = speakerActor ? speakerActor.root.position.z - actor.root.position.z : 0;
			const speakerAngle = speakerActor ? Math.atan2(speakerDx, speakerDz) : 0;
			const isEngaged = (engagedUntil.get(actor.agentId) ?? 0) > nowMs;
			const talkingToPlayer = isEngaged || talkAmp > 0.04 || (isAlert && dist < 4.5);

			// Proximity greeting nod with hysteresis (4.5m enter, 5.6m exit)
			actor.greetCooldown = Math.max(0, actor.greetCooldown - dt);
			actor.greetTimer = Math.max(0, actor.greetTimer - dt);
			const inGreetNow = dist < (actor.wasInGreetRange ? 5.6 : 4.5) && !isMoving;
			if (inGreetNow && !actor.wasInGreetRange && actor.greetCooldown <= 0 && !isAlert) {
				actor.greetTimer = 0.68;
				actor.greetCooldown = 14 + actor.phase * 1.4;
			}
			actor.wasInGreetRange = inGreetNow;

			const wantsGreetLook = isSeated && inGreetNow && !talkingToPlayer && !isAlert && (actor.gaze === "player" || !actor.face);
			const wantsLook = isInMeeting
				? meetingLookAtPlayer || Boolean(speakerActor)
				: isCoffee
					? Boolean(speakerActor) || talkingToPlayer || dist < 3.2
					: isAtBoss
						? talkingToPlayer || dist < 4.5
						: (talkingToPlayer && dist < 8.5) || wantsGreetLook;
			// Wave latch with hysteresis so the clip never flickers at the range boundary
			actor.waving = isSeated && isAlert && !isEngaged && talkAmp <= 0.04 && dist < (actor.waving ? 10.5 : 9.5);

			// Swap distant (>18m) or mega-overview seated actors to shared instanced low-poly proxies
			const useLod =
				isSeated &&
				!isMoving &&
				!isAlert &&
				!isEngaged &&
				talkAmp <= 0.02 &&
				lodCount < MAX_LOD &&
				(dist > 18 || (overviewMode && actors.size > 24));
			if (useLod) {
				actor.modelRoot.visible = false;
				actor.folderMesh.visible = false;
				actor.mugMesh.visible = false;
				actor.badgeSprite.visible = false;
				actor.headPos.set(actor.root.position.x, 1.24, actor.root.position.z);
				lodQuat.setFromAxisAngle(lodYAxis, actor.currentYaw);
				lodRootMat.compose(actor.root.position, lodQuat, actor.baseScale);
				const idx = lodCount++;
				lodTorso.mesh.setMatrixAt(idx, lodPartMat.copy(lodRootMat).multiply(lodTorso.local));
				lodLegs.mesh.setMatrixAt(idx, lodPartMat.copy(lodRootMat).multiply(lodLegs.local));
				lodArms.mesh.setMatrixAt(idx, lodPartMat.copy(lodRootMat).multiply(lodArms.local));
				lodHead.mesh.setMatrixAt(idx, lodPartMat.copy(lodRootMat).multiply(lodHead.local));
				lodHair.mesh.setMatrixAt(idx, lodPartMat.copy(lodRootMat).multiply(lodHair.local));
				lodTorso.mesh.setColorAt(idx, actor.suitColor);
				lodLegs.mesh.setColorAt(idx, actor.suitColor);
				lodArms.mesh.setColorAt(idx, actor.suitColor);
				lodHead.mesh.setColorAt(idx, actor.skinColor);
				lodHair.mesh.setColorAt(idx, actor.hairColor);
				continue;
			}
			if (!actor.modelRoot.visible) actor.modelRoot.visible = true;

			if (!isMoving) {
				let targetYaw = isInMeeting
					? (actor.meetingYaw ?? 0)
					: isCoffee
						? actor.coffeeFacingYaw
						: isAtBoss
							? (liveLayoutRef
									? bossStandSlotAt(liveLayoutRef.bossOffice, Math.max(0, actor.bossStandSlotIndex)).facingYaw
									: Math.PI / 2)
							: actor.slot.facingYaw;
				if (isInMeeting && meetingLookAtPlayer) {
					const diff = normalizeAngle(playerAngle - targetYaw);
					targetYaw += Math.max(-0.78, Math.min(0.78, diff));
				} else if (speakerActor) {
					const diff = normalizeAngle(speakerAngle - targetYaw);
					targetYaw += Math.max(-0.62, Math.min(0.62, diff));
				} else if (isSeated && talkingToPlayer && dist < 8.5) {
					// Smoothly swivel chair within ±1.15 rad (~66°) so knees never clip desk & rear hysteresis prevents flipping!
					let diff = normalizeAngle(playerAngle - targetYaw);
					if (Math.abs(diff) > Math.PI * 0.78) {
						diff = actor.lastTurnSide * 1.15;
					} else {
						if (Math.abs(diff) > 0.12) actor.lastTurnSide = diff >= 0 ? 1 : -1;
						diff = Math.max(-1.15, Math.min(1.15, diff));
					}
					targetYaw += diff;
				} else if (talkAmp > 0.05 || (isAtBoss && dist < 3.8) || (isCoffee && dist < 3.2) || isEngaged) {
					const diff = normalizeAngle(playerAngle - targetYaw);
					targetYaw += Math.max(-1.6, Math.min(1.6, diff));
				}
				// Until the person sits, only the chair decides the direction, so the turn always ends.
				if (turning) targetYaw = actor.slot.facingYaw;
				const dYaw = normalizeAngle(targetYaw - actor.currentYaw);
				if (isSeated && actor.sitSlide <= 0) {
					// Critically-damped spring chair swivel (natural inertia, zero jitter!)
					const omega = talkingToPlayer ? 7.5 : 5.5;
					const acc = omega * omega * dYaw - 2 * omega * actor.chairYawVel;
					actor.chairYawVel = Math.max(-3.8, Math.min(3.8, actor.chairYawVel + acc * dt));
					actor.currentYaw += actor.chairYawVel * dt;
					if (
						onChairSwivel &&
						dist < 11.0 &&
						Math.abs(actor.chairYawVel) > 0.65 &&
						Math.abs(dYaw) > 0.25 &&
						elapsed - actor.lastSwivelSoundAt > 1.8
					) {
						actor.lastSwivelSoundAt = elapsed;
						onChairSwivel(actor.agentId, actor.root.position, dist);
					}
				} else {
					actor.chairYawVel = 0;
					const turnSpeed = actor.sitSlide > 0 ? 12 : talkingToPlayer ? 6.5 : 4.5;
					actor.currentYaw += turning ? Math.max(-4.4 * dt, Math.min(4.4 * dt, dYaw)) : dYaw * Math.min(1, dt * turnSpeed);
				}
				actor.root.rotation.y = actor.currentYaw;
			}

			// Distance-tiered animation throttling & shadow culling so 100+ agents hold 60 FPS
			const wantShadow = dist <= 14;
			if (wantShadow !== actor.castingShadow) {
				actor.castingShadow = wantShadow;
				actor.modelRoot.traverse((obj) => {
					if ((obj as THREE.Mesh).isMesh) (obj as THREE.Mesh).castShadow = wantShadow;
				});
			}

			if (actor.bones.size > 0) {
				const isListeningToPlayer = isSeated && (isEngaged || talkingToPlayer || talkAmp > 0.04);
				const isListeningInMeeting = isInMeeting && (meetingLookAtPlayer || Boolean(speakerActor) || talkAmp > 0.04);
				const isSpeakingNow =
					talkAmp > 0.06 ||
					(isInMeeting && meetingSpeakerId === actor.agentId) ||
					(isCoffee && coffeeSpeakerId === actor.agentId);
				const walk: MotionName = actor.carryFolder ? "WalkCarryFolder" : "WalkFree";
				const run: MotionName = actor.carryFolder ? "SprintCarryFolder" : "SprintFree";
				const wanted: MotionName =
					turning || (isMoving && speed === 0)
						? "StandAtBossDesk"
						: actor.locomotion === "walking-to-boss" ||
					actor.locomotion === "walking-to-coffee" ||
					actor.locomotion === "leaving-to-elevator"
						? walk
						: actor.locomotion === "sprinting-back" ||
							actor.locomotion === "walking-to-conference" ||
							actor.locomotion === "walking-to-huddle"
							? (actor.running ? run : walk)
							: isCoffee
								? isSpeakingNow
									? "StandTalking"
									: "StandCoffeeHold"
								: isAtBoss || seatless
									? isSpeakingNow
										? "StandTalking"
										: "StandAtBossDesk"
									: actor.waving
										? "SeatedAlertWave"
										: isSpeakingNow
											? "SeatedTalking"
											: isListeningToPlayer || isListeningInMeeting || (isInMeeting && lostTables.length > 0 && tableGone(actor.root.position.x, actor.root.position.z))
												? "SeatedIdle"
												: (isBusy && actor.hurt < 0.3) || isInMeeting
													? "SeatedTyping"
													: "SeatedIdle";
				const desired = actor.actions[wanted] ? wanted : (CLIP_STAND_IN[wanted] ?? wanted);
				const firstFrame = actor.currentClip === null;
				const clipDriven = playClip(actor, desired, firstFrame ? 0 : actor.rise > 0 ? RISE_SECONDS : CLIP_FADE[desired]);

				// Organic desk typing burst / pause / think-pause rhythm
				if (actor.startleFor > 0 && (actor.startleIn -= dt) <= 0) {
					if (actor.gaze !== "away" || actor.gazeTimer <= 0) actor.gazeAway.set((Math.random() - 0.5) * 1.4, 1.5, 1.9);
					actor.gaze = "away";
					actor.gazeTimer = Math.max(actor.gazeTimer, 0.3);
					actor.startleFor -= dt;
				}
				if (isSeated && isBusy && !isAlert && !isListeningToPlayer && !actor.waving) {
					if (actor.startleFor > 0 && actor.startleIn <= 0) {
						actor.deskMode = "pause";
						actor.deskModeTimer = 0.8;
					}
					actor.deskModeTimer -= dt;
					if (actor.deskModeTimer <= 0) {
						if (actor.deskMode === "burst") {
							const roll = Math.random();
							if (roll < 0.30) {
								actor.deskMode = "think";
								actor.deskModeTimer = 1.6 + Math.random() * 1.6;
							} else {
								actor.deskMode = "pause";
								actor.deskModeTimer = 0.7 + Math.random() * 1.1;
							}
						} else {
							actor.deskMode = "burst";
							actor.deskModeTimer = 2.4 + Math.random() * 3.4;
						}
					}
				} else {
					actor.deskMode = "burst";
				}
				const thinkTarget = actor.deskMode === "think" && isSeated && isBusy && !isListeningToPlayer ? 1 : 0;
				actor.thinkBlend += (thinkTarget - actor.thinkBlend) * (1 - Math.exp(-dt * 4.5));

				// Cached O(1) neighbor glance between coworkers in same pod
				let neighborActor: AgentActor | null = null;
				if (isSeated && !isAlert && !isEngaged && !wantsGreetLook && talkAmp <= 0.04 && dist < 12 && actor.neighborId) {
					if (actor.peerLookTimer > 0) {
						actor.peerLookTimer -= dt;
						neighborActor = actors.get(actor.neighborId) ?? null;
					} else {
						actor.peerLookCooldown -= dt;
						if (actor.peerLookCooldown <= 0) {
							actor.peerLookTimer = 1.2 + Math.random() * 1.0;
							actor.peerLookCooldown = 10 + Math.random() * 9;
							neighborActor = actors.get(actor.neighborId) ?? null;
						}
					}
				}

				// Coffee Room sip timer
				if (isCoffee && coffeeSpeakerId !== actor.agentId && !isEngaged) {
					if (actor.sipTimer > 0) actor.sipTimer = Math.max(0, actor.sipTimer - dt);
					else {
						actor.sipCooldown -= dt;
						if (actor.sipCooldown <= 0) {
							actor.sipTimer = 2.2;
							actor.sipCooldown = 6.5 + Math.random() * 5.5;
						}
					}
				} else {
					actor.sipTimer = 0;
				}

				// Boss's Office folder handoff bow timer
				let handoffBow = 0;
				if (isAtBoss && actor.handoffTimer > 0) {
					actor.handoffTimer = Math.max(0, actor.handoffTimer - dt);
					const u = 1 - actor.handoffTimer / 1.15;
					if (u >= 0.42 && !actor.handoffFolderCommitted) {
						actor.handoffFolderCommitted = true;
						actor.carryFolder = false;
						actor.folderMesh.visible = false;
						onFolderDropped(actor.agentId, actor.folderSlotIndex);
					}
					handoffBow = u < 0.42 ? (u / 0.42) : u < 0.72 ? 1.0 : Math.max(0, (1 - u) / 0.28);
				}

				// Look-at target in model space (+yaw = toward the character's left, +pitch = down)
				let lookYawTarget = 0;
				let lookPitchTarget = actor.startleFor > 0 && actor.startleIn <= 0 ? -0.4 : isSeated && !wantsLook ? 0.09 : 0;
				const activeLookActor = speakerActor ?? neighborActor;
				const lookAngle = activeLookActor
					? Math.atan2(activeLookActor.root.position.x - actor.root.position.x, activeLookActor.root.position.z - actor.root.position.z)
					: playerAngle;
				const lookDist = activeLookActor
					? Math.hypot(activeLookActor.root.position.x - actor.root.position.x, activeLookActor.root.position.z - actor.root.position.z)
					: dist;
				const lookEyeY = activeLookActor
					? activeLookActor.headPos.y
					: playerPos.y > 0.6
						? playerPos.y
						: 1.62;
				if ((wantsLook || neighborActor) && !isMoving) {
					const diff = normalizeAngle(lookAngle - actor.currentYaw);
					lookYawTarget = Math.max(-0.82, Math.min(0.82, diff));
				}

				if (clipDriven && actor.mixer) {
					// The baked clips carry the hips (seat height, stride bob) themselves
					// A half step toward the desk brings the folder over its edge.
					actor.modelRoot.position.set(0, 0, 0.2 * handoffBow * handoffBow * (3 - 2 * handoffBow));
					actor.modelRoot.rotation.set(actor.leanPitch, 0, actor.leanRoll);
					const action = actor.actions[desired]!;
					const gait = desired === walk ? actor.pace.walk : desired === run ? actor.pace.run : 0;
					if (gait > 0 && isMoving) action.timeScale = speed > 0 ? speed / (gait * actor.baseScale.z) : 1;
					else if (desired === "SeatedTyping") {
						// Captured body motion never stops; only the model's own typing loop is slowed for a pause.
						const baseRate = 0.92 + ((actor.actorIndex * 37) % 19) * 0.015;
						action.timeScale = actor.actions.WalkFree || actor.deskMode === "burst" ? baseRate : actor.deskMode === "pause" ? 0.16 : 0.08;
					} else {
						action.timeScale = 1;
					}

					// Staggered distance-tiered animation updates
					const stride =
						isSeated && !isMoving && !isInMeeting && !isAlert && !wantsLook && actor.greetTimer <= 0
							? dist > 26
								? 6
								: dist > 14
									? 3
									: 1
							: isMoving && dist > 24
								? 2
								: 1;
					const stepMixer = stride === 1 || (mixerFrame + actor.actorIndex) % stride === 0;
					if (stepMixer) {
						if (actor.body) {
							actor.body.restore();
							actor.mixer.update(dt * stride);
							actor.body.save();
						} else {
							for (const l of [actor.spine1Clean, actor.spine2Clean, ...actor.lookBones]) l?.bone.quaternion.copy(l.clean);
							actor.mixer.update(dt * stride);
							for (const l of [actor.spine1Clean, actor.spine2Clean, ...actor.lookBones]) l?.clean.copy(l.bone.quaternion);
						}
						actor.root.updateMatrixWorld(true);
					}
					if (!stepMixer) {
						// Keep the last full pose: layers must never stack on themselves.
						if (stride >= 6)
						actor.folderMesh.visible = false;
					} else {
						const poseDt = dt * stride;
						const near = dist < 14;
						bodyInput.dt = poseDt;
						// Until the hips are on the chair the legs carry the body: planted feet, real steps.
						bodyInput.seated = (isSeated && actor.sitSlide <= 0) || isInMeeting;
						bodyInput.moving = isMoving && speed > 0;
						bodyInput.sprinting = desired === run;
						bodyInput.swing = !actor.actions.WalkFree;
						bodyInput.carrying = actor.carryFolder;
						bodyInput.holdHands = bodyInput.seated && !actor.waving;
						bodyInput.typing = bodyInput.seated && desired === "SeatedTyping";
						bodyInput.keyTop = isSeated ? undefined : LAPTOP_TIP_Y;
						bodyInput.near = near;
						bodyInput.cup = actor.mugMesh.visible;
						bodyInput.sip = actor.sipTimer > 0 ? Math.sin(Math.PI * Math.min(1, (2.2 - actor.sipTimer) / 2.2)) : 0;
						if (near) actor.body?.begin(bodyInput, actor.root, actor.modelRoot);
						const head = getBone(actor.bones, "Bip01 Head");
						if ((wantsLook || neighborActor) && !isMoving && head) {
							head.bone.getWorldPosition(tmpVec);
							lookPitchTarget = Math.max(-0.42, Math.min(0.3, Math.atan2(tmpVec.y + 0.08 - lookEyeY, Math.max(0.4, lookDist))));
						}
						if (isMoving && speed > 0) {
							const wp = actor.path[Math.min(actor.pathIdx + 1, actor.path.length - 1)];
							// The head turns into a corner before the shoulders do.
							if (wp) lookYawTarget = Math.max(-0.5, Math.min(0.5, normalizeAngle(Math.atan2(wp.x - actor.root.position.x, wp.z - actor.root.position.z) - actor.currentYaw) * 0.6));
						}
						// Inertia: when the body turns, the head stays behind in the world and then catches up.
						const bodyTurn = normalizeAngle(actor.currentYaw - actor.lastYaw);
						actor.lastYaw = actor.currentYaw;
						actor.lookYaw = Math.max(-0.95, Math.min(0.95, actor.lookYaw - Math.max(-0.2, Math.min(0.2, bodyTurn)) * 0.5));
						const w0 = talkingToPlayer ? 8.5 : 6.2 + (actor.actorIndex % 5) * 0.4;
						const h = Math.min(poseDt, 0.033);
						actor.lookYawVel += ((lookYawTarget - actor.lookYaw) * w0 * w0 - 1.75 * w0 * actor.lookYawVel) * h;
						actor.lookPitchVel += ((lookPitchTarget - actor.lookPitch) * w0 * w0 - 1.75 * w0 * actor.lookPitchVel) * h;
						actor.lookYaw += actor.lookYawVel * h;
						actor.lookPitch += actor.lookPitchVel * h;
						stepHitSpring(actor, h);

						const greetNod = actor.greetTimer > 0 ? Math.sin(Math.PI * (1 - actor.greetTimer / 0.68)) * 0.14 : 0;
						const coffeeListenerNod = isCoffee && speakerActor ? Math.max(0, Math.sin(elapsed * 2.8 + actor.phase)) ** 2 * 0.085 : 0;
						const nod =
							greetNod +
							coffeeListenerNod +
							(talkAmp > 0.05
								? Math.sin(elapsed * 14) * talkAmp * 0.05
								: isListeningToPlayer || isListeningInMeeting
									? Math.sin(elapsed * 2.4 + actor.phase) * 0.04
									: 0);

						// Breathing in is quicker than breathing out, and a pause follows.
						actor.breathPhase = (actor.breathPhase + poseDt * actor.breathRate * (isMoving ? 1.8 : 1)) % (Math.PI * 2);
						const breath = Math.sin(actor.breathPhase + 0.55 * Math.sin(actor.breathPhase));
						const breathAmp = isMoving ? 0.028 : 0.018;

						actor.modelRoot.getWorldQuaternion(tmpQuat);
						// Additive upper torso layers (NEVER rotates Bip01 Spine, which carries thighs!)
						if (actor.spine1Clean) {
							const sp1Pitch =
								(isListeningToPlayer && talkAmp <= 0.04 ? -0.05 : 0) +
								actor.thinkBlend * -0.10 +
								handoffBow * 0.3 +
								(actor.body?.posture.x ?? 0) +
								(actor.hitPitch + actor.hurt * 0.3) * 0.6;
							const sp1Yaw = actor.thinkBlend * 0.04 + (actor.body?.posture.y ?? 0) + actor.hitYaw * 0.6;
							const sp1Roll = (actor.body?.posture.z ?? 0) + actor.hitRoll * 0.6;
							if (Math.abs(sp1Pitch) + Math.abs(sp1Yaw) + Math.abs(sp1Roll) > 1e-4) {
								tmpEuler.set(sp1Pitch, sp1Yaw, sp1Roll, "YXZ");
								addModelSpaceOffset(actor.spine1Clean.bone, tmpQuat, tmpQuatB.setFromEuler(tmpEuler));
							}
						}
						if (actor.spine2Clean) {
							const sp2Yaw = talkingToPlayer && isSeated ? Math.max(-0.26, Math.min(0.26, normalizeAngle(lookAngle - actor.currentYaw) * 0.28)) : 0;
							const sp2Pitch = -breath * breathAmp + handoffBow * 0.16 + (actor.hitPitch + actor.hurt * 0.3) * 0.4;
							tmpEuler.set(sp2Pitch, sp2Yaw, breath * 0.006 + actor.hitRoll * 0.4, "YXZ");
							addModelSpaceOffset(actor.spine2Clean.bone, tmpQuat, tmpQuatB.setFromEuler(tmpEuler));
						}
						const totalPitch = actor.lookPitch + nod + breath * 0.012 + actor.thinkBlend * -0.07 + actor.hurt * 0.1 + handoffBow * 0.14 - (actor.body?.posture.x ?? 0) * 0.7 + actor.hitPitch * 0.8;
						const totalYaw = actor.lookYaw + actor.thinkBlend * -0.10;
						const totalRoll = actor.thinkBlend * 0.06 - (actor.body?.posture.z ?? 0) * 0.6;
						if (Math.abs(totalYaw) > 1e-4 || Math.abs(totalPitch) > 1e-4 || Math.abs(totalRoll) > 1e-4) {
							for (const lb of actor.lookBones) {
								tmpEuler.set(totalPitch * lb.share, totalYaw * lb.share, totalRoll * lb.share, "YXZ");
								addModelSpaceOffset(lb.bone, tmpQuat, tmpQuatB.setFromEuler(tmpEuler));
							}
						}
						if (head) actor.headPos.setFromMatrixPosition(head.bone.matrixWorld);
						if (near && actor.body) {
							bodyInput.breath = breath;
							folderTilt = 0;
							const clutch = actor.hurt > 0.2 && !bodyInput.typing && !actor.waving && !actor.carryFolder && !actor.mugMesh.visible;
							const wound = clutch ? getBone(actor.bones, WOUND_BONE[actor.woundZone]) : null;
							if (wound) {
								actor.root.worldToLocal(tmpVec.setFromMatrixPosition(wound.bone.matrixWorld));
								const out = actor.woundZone === "head" ? 0.12 : actor.woundZone === "lLeg" || actor.woundZone === "rLeg" ? 0.1 : 0.17;
								tmpVec.z += out;
								tmpVec.x *= 0.8;
								if (actor.woundZone === "head") tmpVec.y += 0.06;
							}
							// The hand of the other side reaches a shoulder; the right hand goes to all other places.
							const woundHand = actor.woundZone === "rShoulder" || actor.woundZone === "lLeg" ? 0 : 1;
							const handing = isAtBoss && actor.handoffTimer > 0 && !actor.handoffFolderCommitted && actor.carryFolder;
							if (handing) {
								// Both hands keep the folder and lay it on the desk.
								const u = Math.min(1, (1 - actor.handoffTimer / 1.15) / 0.42);
								const e = u * u * (3 - 2 * u);
								folderTilt = 1.45 * e;
								const midY = (actor.folderHold[0].y + actor.folderHold[1].y) / 2;
								const midZ = (actor.folderHold[0].z + actor.folderHold[1].z) / 2;
								tmpHoldTurn.setFromAxisAngle(tiltAxis, folderTilt);
								for (const side of [0, 1] as const) {
									const from = actor.folderHold[side];
									tmpVec.set(from.x, from.y - midY, from.z - midZ).applyQuaternion(tmpHoldTurn);
									tmpVec.y += midY + (0.845 - midY) * e;
									tmpVec.z += midZ + (0.57 - midZ) * e;
									actor.body.hold(side, tmpVec, tmpHandTurn.copy(tmpHoldTurn).multiply(actor.folderTurn[side]), true);
								}
							} else for (const side of [0, 1] as const) actor.body.hold(side, wound && side === woundHand ? tmpVec : null);
							actor.body.finish(bodyInput, actor.root, actor.modelRoot);
							if (isMoving && actor.carryFolder) for (const side of [0, 1] as const) actor.body.handPose(side, actor.root, actor.folderHold[side], actor.folderTurn[side]);
						}

						if (actor.face && head) {
							if (near) {
								const peer = speakerActor ?? neighborActor;
								const shifted = chooseGaze(actor, poseDt, {
									talking: talkingToPlayer || (isInMeeting && meetingLookAtPlayer) || (isAlert && dist < 9.5),
									peer: Boolean(peer), moving: isMoving, work: isSeated || isInMeeting, busy: isBusy, dist,
									bearing: Math.abs(normalizeAngle(playerAngle - actor.currentYaw)),
								});
								aimFace(actor.face, head.bone, actor.gaze === "player" ? tmpVec.set(playerPos.x, lookEyeY - 0.04, playerPos.z)
									: actor.gaze === "peer" && peer ? tmpVec.copy(peer.headPos).setY(peer.headPos.y + 0.09)
									: actor.gaze === "ahead" || (!isSeated && !isInMeeting && actor.gaze !== "away") ? tmpVec.set(Math.sin(actor.currentYaw + actor.lookYaw * 1.3) * 5, 1.35, Math.cos(actor.currentYaw + actor.lookYaw * 1.3) * 5).add(actor.root.position)
									: actor.gaze === "away" ? tmpVec.copy(actor.gazeAway).applyAxisAngle(lodYAxis, actor.currentYaw).add(actor.headPos)
									: tmpVec.set(Math.sin(actor.currentYaw) * 0.6, actor.gaze === "keys" ? 0.82 : 1.0, Math.cos(actor.currentYaw) * 0.6).add(actor.root.position),
									poseDt, shifted, talkAmp, actor.waving ? 0.6 : 0, actor.gaze === "work" && isBusy);
							}
						} else applyModelSpaceEulerOffset(getBone(actor.bones, "Bip01 MJaw"), actor.modelRoot, talkAmp * 0.22, 0, 0);

						// Mug is parented directly to Bip01 R Hand bone — zero floating!
						if ((isMoving || (isAtBoss && actor.handoffTimer > 0 && !actor.handoffFolderCommitted)) && actor.carryFolder) {
							actor.folderMesh.visible = placeFolderFromBones(
								actor,
								desired === run ? "SprintCarryFolder" : "WalkCarryFolder",
								folderTilt,
							);
						} else {
							actor.folderMesh.visible = false;
						}
					}
				} else {
					// --- Fallback: the GLB lacks this clip, pose the skeleton procedurally ---
					stopClips(actor);
					const sprinting =
						actor.locomotion === "sprinting-back" ||
						actor.locomotion === "walking-to-conference" ||
						actor.locomotion === "walking-to-huddle";
					const bob = isMoving ? Math.abs(Math.sin(actor.stridePhase)) * (sprinting ? 0.055 : 0.025) : 0;
					if (isSeated) actor.modelRoot.position.copy(FALLBACK_SEAT_OFFSET);
					else actor.modelRoot.position.set(0, bob, 0);
					if (isMoving && actor.carryFolder) {
						actor.folderMesh.visible = true;
						actor.folderMesh.position.set(
							0.16,
							1.04 + bob + Math.sin(actor.stridePhase * 2) * (sprinting ? 0.03 : 0.01),
							sprinting ? 0.30 : 0.24,
						);
						actor.folderMesh.rotation.set(sprinting ? 0.65 : 0.32, 0.25, 0.14);
					} else {
						actor.folderMesh.visible = false;
					}
					applyProceduralBodyPose(actor, elapsed, isMoving, isAtBoss, isBusy && !isListeningToPlayer && !isListeningInMeeting, actor.waving);

					const head = getBone(actor.bones, "Bip01 Head");
					if (head) {
						let pitchOff = isSeated && isBusy ? 0.14 + Math.sin(elapsed * 0.9 + actor.phase) * 0.035 : 0.02;
						if (wantsLook && !isMoving) pitchOff = -0.05;
						if (talkAmp > 0.05) pitchOff += Math.sin(elapsed * 14) * talkAmp * 0.05;
						applyModelSpaceEulerOffset(head, actor.modelRoot, pitchOff, lookYawTarget, 0);
						head.bone.getWorldPosition(actor.headPos);
					}
					applyModelSpaceEulerOffset(getBone(actor.bones, "Bip01 MJaw"), actor.modelRoot, talkAmp * 0.22, 0, 0);
				}
			}

			// Organic burst-cadence mechanical Dasher keystrokes while actively typing
			const isListeningNow = isSeated && (isEngaged || talkingToPlayer || talkAmp > 0.04);
			if (isSeated && isBusy && !actor.waving && !isListeningNow && actor.deskMode === "burst" && dist < 13.5 && elapsed - actor.lastTypingTrigger > actor.keyGap) {
				actor.lastTypingTrigger = elapsed;
				tmpVec.set(actor.slot.terminalPos.x, 0.82, actor.slot.terminalPos.z);
				const r = Math.random();
				// The stroke that you hear is the stroke that you see. Hands usually alternate, words end in a short gap.
				const hand = Math.random() < 0.72 ? 1 - (actor.lastKeyHand ?? 0) : (actor.lastKeyHand ?? 0);
				actor.lastKeyHand = hand;
				actor.body?.strike(hand, r < 0.06 ? 3 : Math.floor(Math.random() * 3.4));
				actor.keyGap = r < 0.22 ? 0.16 + Math.random() * 0.22 : 0.075 + Math.random() * 0.095;
				onKeystroke(agent.id, tmpVec, dist, r < 0.06 ? "return" : r < 0.22 ? "space" : "key");
			}

			const hpFrac = actor.hp / actor.maxHp;
			if (dist < 6) {
				const badgeKey = `${agent.name}:${agent.status}:${actor.locomotion}:${agent.needsYou?.reason ?? ""}:${isAlert ? (pulse > 0.5 ? "1" : "0") : "0"}:${Math.round(hpFrac * 100)}`;
				if (badgeKey !== actor.lastBadgeKey) {
					actor.lastBadgeKey = badgeKey;
					actor.badgeCtx.setTransform(actor.badgeScale, 0, 0, actor.badgeScale, 0, 0);
					drawStatusBadge(actor.badgeCtx, 512, 128, agent, pulse, hpFrac, false);
					actor.badgeTex.needsUpdate = true;
				}
			}
			stepTag(actor, dt, dist);
		}

		for (const rid of toRemove) {
			removeActorImmediately(rid);
		}

		if (liveLayoutRef) {
			const postCrowd: CrowdAgent[] = [];
			const postActors: AgentActor[] = [];
			for (const a of actors.values()) {
				if (a.locomotion === "dying" || a.combatState === "ko") continue;
				if (a.locomotion === "seated" && a.sitSlide > 0 && !lostSeats.has(a.deskKey)) continue;
				postCrowd.push({
					id: a.agentId,
					x: a.root.position.x,
					z: a.root.position.z,
					vx: a.velX,
					vz: a.velZ,
					weight: crowdWeightOf(a),
				});
				postActors.push(a);
			}
			resolveAgentOverlaps(postCrowd, liveLayoutRef.colliders, 3);
			for (let i = 0; i < postActors.length; i++) {
				const a = postActors[i]!;
				const c = postCrowd[i]!;
				a.root.position.x = c.x;
				a.root.position.z = c.z;
			}
		}

		for (const part of [lodTorso, lodLegs, lodArms, lodHead, lodHair]) {
			part.mesh.count = lodCount;
			part.mesh.visible = lodCount > 0;
			if (lodCount > 0) {
				part.mesh.instanceMatrix.needsUpdate = true;
				if (part.mesh.instanceColor) part.mesh.instanceColor.needsUpdate = true;
			}
		}

		// Pose active Subagent NPCs seated and typing on their Conference Room laptops + spatial keystrokes & lip-sync
		for (const sub of subagentActors) {
			const subDist = Math.hypot(playerPos.x - sub.root.position.x, playerPos.z - sub.root.position.z);
			stepTag(sub, dt, subDist);
			const subTalkAmp = sub.id === huddleSpeakerId ? Math.max(getSpeakingAmp(sub.id), 0.35) : getSpeakingAmp(sub.id);
			if (sub.mixer) {
				const idle = lostTables.length > 0 && tableGone(sub.root.position.x, sub.root.position.z);
				if ((motion && !sub.captured) || (motion && idle !== sub.idle)) {
					sub.captured = true;
					sub.idle = idle;
					const clips = motionFor(sub.modelSlot, motion)?.clips;
					const clip = (idle ? clips?.SeatedIdle : null) ?? clips?.SeatedTyping ?? clips?.SeatedIdle;
					if (clip) {
						if (!sub.action) sub.mixer.stopAllAction();
						const action = sub.mixer.clipAction(clip);
						// Nobody at the table moves in step with a neighbour.
						action.time = (sub.phase / (Math.PI * 2) % 1) * clip.duration;
						action.timeScale = 0.92 + (sub.modelSlot % 5) * 0.03;
						action.play();
						if (sub.action && sub.action !== action) action.crossFadeFrom(sub.action, 0.45, false);
						sub.action = action;
					}
				}
				sub.modelRoot.position.set(0, 0, 0);
				sub.body?.restore();
				sub.mixer.update(dt);
				sub.body?.save();
				if (sub.face || sub.body) sub.root.updateMatrixWorld(true);
				if (sub.body && subDist < 14) {
					Object.assign(subInput, { dt, breath: Math.sin(elapsed * 1.5 + sub.phase), keyTop: LAPTOP_TIP_Y, typing: !sub.idle });
					sub.body.begin(subInput, sub.root, sub.modelRoot);
				}
			} else if (sub.bones.size > 0) {
				const lThigh = getBone(sub.bones, "Bip01 L Thigh");
				const rThigh = getBone(sub.bones, "Bip01 R Thigh");
				const lCalf = getBone(sub.bones, "Bip01 L Calf");
				const rCalf = getBone(sub.bones, "Bip01 R Calf");
				const spine1 = getBone(sub.bones, "Bip01 Spine1");
				const lUpper = getBone(sub.bones, "Bip01 L UpperArm");
				const rUpper = getBone(sub.bones, "Bip01 R UpperArm");
				const lFore = getBone(sub.bones, "Bip01 L Forearm");
				const rFore = getBone(sub.bones, "Bip01 R Forearm");
				if (lThigh) {
					tmpDir.set(0.06, 0.02, 0.99).normalize();
					aimBoneInModelSpace(lThigh, sub.modelRoot, tmpDir, 1.0);
				}
				if (rThigh) {
					tmpDir.set(-0.06, 0.02, 0.99).normalize();
					aimBoneInModelSpace(rThigh, sub.modelRoot, tmpDir, 1.0);
				}
				if (lCalf) {
					tmpDir.set(0.02, -0.99, 0.08).normalize();
					aimBoneInModelSpace(lCalf, sub.modelRoot, tmpDir, 1.0);
				}
				if (rCalf) {
					tmpDir.set(-0.02, -0.99, 0.08).normalize();
					aimBoneInModelSpace(rCalf, sub.modelRoot, tmpDir, 1.0);
				}
				applyModelSpaceEulerOffset(spine1, sub.modelRoot, 0.08 + Math.sin(elapsed * 2.1 + sub.phase) * 0.015, 0, 0);
				const lTap = Math.sin(elapsed * 11.5 + sub.phase) * 0.06;
				const rTap = Math.sin(elapsed * 12.8 + sub.phase + 1.9) * 0.06;
				if (lUpper) {
					tmpDir.set(0.18, -0.82, 0.54).normalize();
					aimBoneInModelSpace(lUpper, sub.modelRoot, tmpDir, 1.0);
				}
				if (rUpper) {
					tmpDir.set(-0.18, -0.82, 0.54).normalize();
					aimBoneInModelSpace(rUpper, sub.modelRoot, tmpDir, 1.0);
				}
				if (lFore) {
					tmpDir.set(-0.22, -0.20 + lTap, 0.95).normalize();
					aimBoneInModelSpace(lFore, sub.modelRoot, tmpDir, 1.0);
				}
				if (rFore) {
					tmpDir.set(0.22, -0.20 + rTap, 0.95).normalize();
					aimBoneInModelSpace(rFore, sub.modelRoot, tmpDir, 1.0);
				}
			}

			// Jaw lip-sync on speaking subagent + subtle head turn toward speaker for teammates
			if (sub.bones.size > 0) {
				if (!sub.face) applyModelSpaceEulerOffset(getBone(sub.bones, "Bip01 MJaw"), sub.modelRoot, subTalkAmp * 0.22, 0, 0);
				const head = getBone(sub.bones, "Bip01 Head");
				if (head) {
					if (huddleSpeakerId && huddleSpeakerId !== sub.id && subDist < 12) {
						const sp = subagentActors.find((it) => it.id === huddleSpeakerId && it.roomIndex === sub.roomIndex);
						const lead = !sp ? actors.get(sub.leadAgentId) : undefined;
						const tx = sp ? sp.headPos.x : lead && huddleSpeakerId === sub.leadAgentId ? lead.headPos.x : null;
						const tz = sp ? sp.headPos.z : lead && huddleSpeakerId === sub.leadAgentId ? lead.headPos.z : null;
						if (tx !== null && tz !== null) {
							const ang = Math.atan2(tx - sub.root.position.x, tz - sub.root.position.z);
							const rel = Math.max(-0.55, Math.min(0.55, normalizeAngle(ang - sub.root.rotation.y)));
							applyModelSpaceEulerOffset(head, sub.modelRoot, 0, rel, 0);
						}
					} else if (subTalkAmp > 0.05) {
						applyModelSpaceEulerOffset(head, sub.modelRoot, Math.sin(elapsed * 12 + sub.phase) * 0.04, 0, 0);
					}
					sub.headPos.setFromMatrixPosition(head.bone.matrixWorld);
					if (sub.face && subDist < 14) {
						const yaw = sub.root.rotation.y;
						const talker = huddleSpeakerId && huddleSpeakerId !== sub.id ? subagentActors.find((it) => it.id === huddleSpeakerId && it.roomIndex === sub.roomIndex) : undefined;
						if (talker) tmpVec.copy(talker.headPos).setY(talker.headPos.y + 0.09);
						else tmpVec.set(sub.root.position.x + Math.sin(yaw) * 0.6, 0.9, sub.root.position.z + Math.cos(yaw) * 0.6);
						aimFace(sub.face, head.bone, tmpVec, dt, false, subTalkAmp, 0, !talker);
					}
				}
			}

			if (sub.body && subDist < 14) sub.body.finish(subInput, sub.root, sub.modelRoot);

			// Soft spatialized laptop typing clicks when player is inside/near the conference room
			if (
				subDist < 9.5 &&
				!sub.idle &&
				sub.id !== huddleSpeakerId &&
				elapsed - sub.lastKeystrokeAt > 0.18 + Math.random() * 0.28
			) {
				sub.lastKeystrokeAt = elapsed;
				tmpVec.set(sub.root.position.x, 0.80, sub.root.position.z);
				onKeystroke(sub.id, tmpVec, subDist);
				sub.body?.strike(Math.random() < 0.5 ? 0 : 1, Math.floor(Math.random() * 4));
			}
		}
	};

	let meetingSpeakerId: string | null = null;
	let meetingLookAtPlayer = false;

	const applySeatedPlacement = (actor: AgentActor) => {
		actor.sitSlide = 0;
		actor.folderMesh.visible = false;
		if (actor.mixer && (actor.actions.SeatedTyping || actor.actions.SeatedIdle)) {
			actor.modelRoot.position.set(0, 0, 0);
			playClip(actor, actor.locomotion === "in-meeting" || actor.locomotion === "subagent-huddle" ? "SeatedTyping" : "SeatedIdle", 0);
		} else {
			actor.modelRoot.position.copy(FALLBACK_SEAT_OFFSET);
		}
	};

	const seatActorAtSlot = (
		actor: AgentActor,
		locomotion: "in-meeting" | "subagent-huddle",
		slot: { pos: Vec3; facingYaw: number },
	) => {
		actor.locomotion = locomotion;
		actor.meetingYaw = slot.facingYaw;
		actor.root.position.set(slot.pos.x, 0, slot.pos.z);
		actor.currentYaw = slot.facingYaw;
		actor.root.rotation.y = slot.facingYaw;
		applySeatedPlacement(actor);
	};

	const resetActorToDesk = (actor: AgentActor) => {
		actor.locomotion = "seated";
		actor.meetingYaw = undefined;
		actor.root.position.set(actor.slot.seatPos.x, 0, actor.slot.seatPos.z);
		actor.currentYaw = actor.slot.facingYaw;
		actor.root.rotation.y = actor.slot.facingYaw;
		applySeatedPlacement(actor);
	};

	const moveToConferenceSeats: AgentCharacterSystem["moveToConferenceSeats"] = (agentIds, layout, immediate = false) => {
		const slots = layout.conferenceRoom.seatSlots;
		const uniqueIds = [...new Set(agentIds)].filter((id) => actors.has(id));
		const maxSeats = Math.max(0, slots.length);
		const assignedIds = new Set(uniqueIds.slice(0, maxSeats));

		// Evict any actor currently seated/walking to Room 0 who is NOT in this meeting
		for (const actor of actors.values()) {
			if (
				actor.conferenceRoomIndex === 0 &&
				(actor.locomotion === "in-meeting" || actor.locomotion === "walking-to-conference") &&
				!assignedIds.has(actor.agentId)
			) {
				if (immediate) resetActorToDesk(actor);
				else startSprintBackToDesk(actor.agentId, layout, { carryFolder: false });
			}
		}

		// Assign each unique attendee a strictly unique seat in Room 0 (never wrap modulo!)
		const used = new Set<number>();
		let nextSlot = 0;
		for (const id of assignedIds) {
			const actor = actors.get(id);
			if (!actor) continue;
			while (used.has(nextSlot) && nextSlot < slots.length) nextSlot++;
			const sIdx = nextSlot;
			const s = slots[sIdx];
			if (!s) break;
			used.add(sIdx);
			nextSlot++;
			actor.conferenceRoomIndex = 0;
			actor.conferenceSlotIndex = sIdx;
			actor.conferenceTargetYaw = s.facingYaw;
			actor.carryFolder = false;
			actor.folderMesh.visible = false;
			actor.mugMesh.visible = false;
			actor.bossStandSlotIndex = -1;
			actor.coffeeSlotIndex = -1;
			actor.coffeeTableIndex = -1;
			actor.sitSlide = 0;
			if (immediate) {
				actor.path = [];
				actor.pathIdx = 0;
				seatActorAtSlot(actor, "in-meeting", s);
				continue;
			}
			actor.path = buildAgentWalkPath(
				layout,
				{ x: actor.root.position.x, y: 0, z: actor.root.position.z },
				s.pos,
			);
			actor.pathIdx = 1;
			actor.locomotion = "walking-to-conference";
		}
	};

	const returnFromConference: AgentCharacterSystem["returnFromConference"] = (agentIds, layout) => {
		meetingSpeakerId = null;
		meetingLookAtPlayer = false;
		for (const id of agentIds) {
			const actor = actors.get(id);
			if (!actor || (actor.locomotion !== "in-meeting" && actor.locomotion !== "walking-to-conference")) continue;
			startSprintBackToDesk(id, layout, { carryFolder: false });
		}
	};

	const loseSeat = (deskKey: string, atOnce = false) => {
		lostSeats.add(deskKey);
		// After a new build of the floor they stand there already.
		if (atOnce) for (const a of actors.values()) if (a.deskKey === deskKey && a.locomotion === "seated") { a.root.position.x = a.slot.seatPos.x - Math.sin(a.slot.facingYaw) * SEATLESS_STEP; a.root.position.z = a.slot.seatPos.z - Math.cos(a.slot.facingYaw) * SEATLESS_STEP; }
	};

	const startle = (dark: boolean, x: number, z: number) => {
		for (const a of actors.values()) {
			if (Math.hypot(a.root.position.x - x, a.root.position.z - z) > 6.5) continue;
			a.startleIn = 0.18 + Math.random() * 0.7;
			a.startleFor = dark ? 2.6 + Math.random() * 3.5 : 0.9 + Math.random() * 1.2;
		}
	};

	const setMeetingSpeaker = (speakerId: string | null, lookAtPlayer: boolean) => {
		meetingSpeakerId = speakerId;
		meetingLookAtPlayer = lookAtPlayer;
	};

	// --- Multi-Room Subagent Laptop Huddle NPCs (1 Conference Room per active subagent team) ---
	const subagentGroup = new THREE.Group();
	subagentGroup.name = "ConferenceSubagents";
	group.add(subagentGroup);
	let huddleKey = "";
	let huddleSpeakerId: string | null = null;
	const currentHuddleLeads = new Map<string, number>();
	const subagentActors: Array<{
		id: string;
		roomIndex: number;
		badgeSprite: THREE.Sprite;
		tagFade: number;
		leadAgentId: string;
		leadName: string;
		project: string;
		leadActivity: string | null;
		role: string;
		label: string;
		headPos: THREE.Vector3;
		voiceIndex: number;
		lastKeystrokeAt: number;
		root: THREE.Group;
		modelRoot: THREE.Object3D;
		bones: Map<string, BoneRef>;
		phase: number;
		mixer: THREE.AnimationMixer | null;
		modelSlot: number;
		/** The captured seated clip is in use (or was not available for this model). */
		captured: boolean;
		/** The table is gone. */
		idle: boolean;
		action: THREE.AnimationAction | null;
		body: BodyRig | null;
		face: FaceRig | null;
		disposables: Array<{ dispose: () => void }>;
	}> = [];

	const clearSubagentNpcs = () => {
		for (const sub of subagentActors) {
			if (sub.mixer) {
				sub.mixer.stopAllAction();
				sub.mixer.uncacheRoot(sub.modelRoot);
			}
			disposeSkeletonsIn(sub.modelRoot);
			for (const d of sub.disposables) d.dispose();
			sub.disposables.length = 0;
			subagentGroup.remove(sub.root);
		}
		while (subagentGroup.children.length > 0) {
			subagentGroup.remove(subagentGroup.children[0]!);
		}
		subagentActors.length = 0;
	};

	const syncSubagentHuddles: AgentCharacterSystem["syncSubagentHuddles"] = (assignments, layout, immediate = false) => {
		const laptopMap = new Map<number, Array<{ seatIndex: number; label: string; colorHex?: number }>>();
		const nextKey = assignments
			.map((a) => `${a.roomIndex}:${a.lead.id}:${Math.min(5, a.lead.subagentsRunning)}`)
			.sort()
			.join("|");

		if (nextKey === huddleKey) {
			for (const { roomIndex, lead } of assignments) {
				const count = Math.min(5, lead.subagentsRunning);
				laptopMap.set(roomIndex, [
					{ seatIndex: 6, label: `${lead.name} (LEAD)`, colorHex: 0x5ef2c2 },
					...Array.from({ length: count }, (_, i) => ({
						seatIndex: i,
						label: lead.subagents?.[i]?.role ?? `SUBAGENT ${i + 1}`,
						colorHex: 0x5ce1e6,
					})),
				]);
			}
			return laptopMap;
		}

		// Return any lead no longer assigned to a conference huddle
		const nextLeadIds = new Set(assignments.map((a) => a.lead.id));
		for (const prevId of [...currentHuddleLeads.keys()]) {
			if (!nextLeadIds.has(prevId)) {
				const prev = actors.get(prevId);
				if (prev && (prev.locomotion === "subagent-huddle" || prev.locomotion === "walking-to-huddle")) {
					if (immediate) resetActorToDesk(prev);
					else startSprintBackToDesk(prev.agentId, layout, { carryFolder: false });
				}
				currentHuddleLeads.delete(prevId);
			}
		}

		huddleKey = nextKey;
		clearSubagentNpcs();

		for (const { roomIndex, lead: leadAgent } of assignments) {
			const cRoom = layout.conferenceRooms[roomIndex];
			if (!cRoom) continue;
			currentHuddleLeads.set(leadAgent.id, roomIndex);

			// Seed occupied seats from any real actors already assigned to this conference room
			const usedSeats = new Set<number>();
			for (const other of actors.values()) {
				if (
					other.agentId !== leadAgent.id &&
					other.conferenceRoomIndex === roomIndex &&
					(other.locomotion === "in-meeting" ||
						other.locomotion === "walking-to-conference" ||
						other.locomotion === "subagent-huddle" ||
						other.locomotion === "walking-to-huddle")
				) {
					usedSeats.add(other.conferenceSlotIndex);
				}
			}

			// Reserve head seat (6) for lead if free, else pick last free seat
			let leadSeatIdx = 6;
			if (usedSeats.has(leadSeatIdx)) {
				for (let k = cRoom.seatSlots.length - 1; k >= 0; k--) {
					if (!usedSeats.has(k)) {
						leadSeatIdx = k;
						break;
					}
				}
			}
			usedSeats.add(leadSeatIdx);

			const leadActor = actors.get(leadAgent.id);
			const headSlot = cRoom.seatSlots[leadSeatIdx];
			if (
				leadActor &&
				headSlot &&
				leadActor.locomotion !== "walking-to-boss" &&
				leadActor.locomotion !== "sprinting-back" &&
				leadActor.locomotion !== "in-meeting" &&
				leadActor.locomotion !== "walking-to-conference" &&
				leadActor.locomotion !== "leaving-to-elevator"
			) {
				const movedRoomOrSeat =
					leadActor.conferenceRoomIndex !== roomIndex ||
					leadActor.conferenceSlotIndex !== leadSeatIdx;
				leadActor.conferenceRoomIndex = roomIndex;
				leadActor.conferenceSlotIndex = leadSeatIdx;
				if (immediate) {
					seatActorAtSlot(leadActor, "subagent-huddle", headSlot);
				} else if (
					movedRoomOrSeat ||
					(leadActor.locomotion !== "subagent-huddle" && leadActor.locomotion !== "walking-to-huddle")
				) {
					leadActor.path = buildAgentWalkPath(
						layout,
						{ x: leadActor.root.position.x, y: 0, z: leadActor.root.position.z },
						headSlot.pos,
					);
					leadActor.pathIdx = 1;
					leadActor.conferenceTargetYaw = headSlot.facingYaw;
					leadActor.locomotion = "walking-to-huddle";
					leadActor.carryFolder = false;
					leadActor.folderMesh.visible = false;
					leadActor.mugMesh.visible = false;
					leadActor.bossStandSlotIndex = -1;
					leadActor.coffeeSlotIndex = -1;
					leadActor.coffeeTableIndex = -1;
					leadActor.sitSlide = 0;
				}
			}

			// Allocate subagents strictly from freeSeats (never collide with lead or existing attendees!)
			const freeSeats: number[] = [];
			for (let k = 0; k < cRoom.seatSlots.length; k++) {
				if (!usedSeats.has(k)) freeSeats.push(k);
			}
			const count = Math.min(5, leadAgent.subagentsRunning, freeSeats.length);
			const laptopSeats: Array<{ seatIndex: number; label: string; colorHex?: number }> = [
				{ seatIndex: leadSeatIdx, label: `${leadAgent.name} (LEAD)`, colorHex: 0x5ef2c2 },
			];
			for (let i = 0; i < count; i++) {
				const seatIdx = freeSeats[i]!;
				usedSeats.add(seatIdx);
				const s = cRoom.seatSlots[seatIdx]!;
				const subInfo = leadAgent.subagents?.[i];
				const roleLabel = subInfo?.role ?? `Subagent ${i + 1}`;
				const modelSlot = (i + leadAgent.avatarIndex + 1) % Math.max(1, assets.models.refiners.length);
				const gltf = assets.models.refiners[modelSlot];
				const root = new THREE.Group();
				root.position.set(s.pos.x, 0, s.pos.z);
				root.rotation.y = s.facingYaw;
				const bones = new Map<string, BoneRef>();
				const subDisposables: Array<{ dispose: () => void }> = [];
				let modelRoot: THREE.Object3D;
				let subMixer: THREE.AnimationMixer | null = null;
				if (gltf) {
					modelRoot = SkeletonUtils.clone(gltf.scene);
					modelRoot.traverse((obj) => {
						if ((obj as THREE.Mesh).isMesh) {
							(obj as THREE.Mesh).castShadow = true;
							(obj as THREE.Mesh).receiveShadow = true;
							(obj as THREE.Mesh).frustumCulled = false;
						}
						if ((obj as THREE.Bone).isBone) {
							bones.set(normBone(obj.name), {
								bone: obj as THREE.Bone,
								restQuat: obj.quaternion.clone(),
								restPos: obj.position.clone(),
								restDirModel: null,
							});
						}
					});
					applyUniqueAppearance(modelRoot, bones, seededHash(`${leadAgent.id}-sub-${i}`), seededHash(leadAgent.project), subDisposables, true);
					measureRestBoneDirs(modelRoot, bones);
					const typingClip = gltf.animations.length > 0
						? THREE.AnimationClip.findByName(gltf.animations, "SeatedTyping")
						: null;
					if (typingClip) {
						subMixer = new THREE.AnimationMixer(modelRoot);
						const action = subMixer.clipAction(typingClip);
						action.setLoop(THREE.LoopRepeat, Infinity);
						action.time = ((i * 0.37) % 1) * typingClip.duration;
						action.play();
						modelRoot.position.set(0, 0, 0);
					} else {
						modelRoot.position.copy(FALLBACK_SEAT_OFFSET);
					}
				} else {
					modelRoot = buildFallbackActor(subDisposables);
				}
				root.add(modelRoot);
				root.updateMatrixWorld(true);
				const subBody = subMixer ? BodyRig.create(modelRoot, bones, null, seededHash(`${leadAgent.id}:body:${i}`)) : null;
				const subFace = gltf ? FaceRig.create(modelRoot, bones, seededHash(`${leadAgent.id}:face:${i}`)) : null;

				const bc = document.createElement("canvas");
				bc.width = 1024;
				bc.height = 256;
				const bctx = bc.getContext("2d")!;
				bctx.setTransform(2, 0, 0, 2, 0, 0);
				bctx.fillStyle = "rgba(8, 20, 22, 0.86)";
				bctx.fillRect(32, 16, 448, 96);
				bctx.fillStyle = "#e6efec";
				bctx.textAlign = "center";
				bctx.textBaseline = "middle";
				bctx.font = '600 30px "Helvetica Neue", Arial, sans-serif';
				bctx.fillText(roleLabel.slice(0, 24), 256, 48);
				bctx.fillStyle = "#9fb8b2";
				bctx.font = '500 21px "Helvetica Neue", Arial, sans-serif';
				bctx.fillText(`Works with ${leadAgent.name.slice(0, 20)}`, 256, 84);
				const bTex = new THREE.CanvasTexture(bc);
				bTex.colorSpace = THREE.SRGBColorSpace;
				bTex.anisotropy = maxAniso;
				const spMat = new THREE.SpriteMaterial({ map: bTex, transparent: true, depthTest: true, depthWrite: false });
				subDisposables.push(bTex, spMat);
				const sp = new THREE.Sprite(spMat);
				sp.visible = false;
				root.add(sp);

				subagentGroup.add(root);
				const subId = `huddle:${leadAgent.id}:sub:${i}`;
				const subTaskLabel = subInfo?.label ?? leadAgent.activity ?? "active subtask";
				subagentActors.push({
					id: subId,
					roomIndex,
					leadAgentId: leadAgent.id,
					leadName: leadAgent.name,
					project: leadAgent.project,
					leadActivity: leadAgent.activity ?? null,
					role: roleLabel,
					label: subTaskLabel,
					headPos: new THREE.Vector3(s.pos.x, 1.24, s.pos.z),
					voiceIndex: (seededHash(subId) % 6),
					badgeSprite: sp,
					tagFade: 0,
					lastKeystrokeAt: i * 0.14,
					root,
					modelRoot,
					bones,
					phase: i * 1.4,
					mixer: subMixer,
					modelSlot,
					captured: false,
					idle: false,
					action: null,
					body: subBody,
					face: subFace,
					disposables: subDisposables,
				});
				laptopSeats.push({ seatIndex: seatIdx, label: roleLabel, colorHex: 0x5ce1e6 });
			}
			laptopMap.set(roomIndex, laptopSeats);
		}
		return laptopMap;
	};

	const dispose = () => {
		clearSubagentNpcs();
		for (const actor of actors.values()) releaseActor(actor);
		actors.clear();
		for (const d of lodDisposables) d.dispose();
	};

	const system: AgentCharacterSystem = {
		group,
		getActor: (id) => actors.get(id),
		getAllPositions: () =>
			[...actors.values()].map((a) => ({
				agentId: a.agentId,
				x: a.root.position.x,
				z: a.root.position.z,
				locomotion: a.locomotion,
			})),
		exportSnapshots,
		restoreSnapshots,
		removeActorImmediately,
		syncAgents,
		startDeliverToBoss,
		startSprintBackToDesk,
		startGoToCoffee,
		getCoffeeSocialAgents: () =>
			[...actors.values()]
				.filter((a) => a.locomotion === "coffee-social")
				.map((a) => ({ agentId: a.agentId, tableIndex: a.coffeeTableIndex })),
		setCoffeeSpeaker: (id) => {
			coffeeSpeakerId = id;
		},
		engageAgent,
		getChairPoses,
		triggerHitReaction,
		raycastAgentHitZone,
		applyWeaponHit,
		reviveAgent,
		snapToBossWalkMidway,
		snapAtBossDesk,
		moveToConferenceSeats,
		returnFromConference,
		setMeetingSpeaker,
		startle,
		loseSeat,
		loseTable: (box) => { lostTables.push(box); },
		syncSubagentHuddles,
		getHuddleTeams: () => {
			const byRoom = new Map<number, {
				roomIndex: number;
				leadAgentId: string;
				leadName: string;
				project: string;
				leadActivity: string | null;
				leadHeadPos: Vec3;
				members: Array<{ id: string; role: string; label: string; headPos: Vec3; voiceIndex: number }>;
			}>();
			for (const sub of subagentActors) {
				let team = byRoom.get(sub.roomIndex);
				if (!team) {
					const lead = actors.get(sub.leadAgentId);
					team = {
						roomIndex: sub.roomIndex,
						leadAgentId: sub.leadAgentId,
						leadName: sub.leadName,
						project: sub.project,
						leadActivity: sub.leadActivity,
						leadHeadPos: lead
							? { x: lead.headPos.x, y: lead.headPos.y, z: lead.headPos.z }
							: { x: sub.headPos.x, y: 1.28, z: sub.headPos.z },
						members: [],
					};
					byRoom.set(sub.roomIndex, team);
				}
				team.members.push({
					id: sub.id,
					role: sub.role,
					label: sub.label,
					headPos: { x: sub.headPos.x, y: sub.headPos.y, z: sub.headPos.z },
					voiceIndex: sub.voiceIndex,
				});
			}
			return [...byRoom.values()];
		},
		getHuddleMemberHeadPos: (memberId) => {
			const found = subagentActors.find((s) => s.id === memberId);
			return found ? { x: found.headPos.x, y: found.headPos.y, z: found.headPos.z } : null;
		},
		setHuddleSpeaker: (memberId) => {
			huddleSpeakerId = memberId;
		},
		update,
		dispose,
	};
	// Demo mode only: capture scripts step the clock and measure bones through this handle.
	if (typeof location !== "undefined" && new URLSearchParams(location.search).has("demo")) {
		(globalThis as Record<string, unknown>).__PULSAR_OFFICE_CHARACTERS__ = system;
	}
	return system;
}
