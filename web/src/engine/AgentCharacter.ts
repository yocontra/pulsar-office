import * as THREE from "three";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import type { OfficeAgent } from "../../../src/shared/types.ts";
import type { OfficeAssets } from "./AssetLoader.ts";
import { CHARACTER_CLIPS, type CharacterClipName } from "./characterClips.generated.ts";
import {
	buildAgentWalkPath,
	type DeskSlot,
	type FloorLayout,
	type Vec3,
} from "./FloorLayout.ts";

export type ActorLocomotion = "seated" | "walking-to-boss" | "at-boss-desk" | "sprinting-back";

const CLIP_NAMES = Object.keys(CHARACTER_CLIPS.clips) as CharacterClipName[];
/** Crossfade length (seconds) into each clip. */
const CLIP_FADE: Record<CharacterClipName, number> = {
	SeatedTyping: 0.4,
	SeatedIdle: 0.5,
	SeatedAlertWave: 0.3,
	WalkCarryFolder: 0.28,
	SprintCarryFolder: 0.22,
	StandAtBossDesk: 0.32,
};
/** Seat offset of the procedural fallback pose (the baked seated clips lower the hips themselves). */
const FALLBACK_SEAT_OFFSET = new THREE.Vector3(0, -0.37, 0.04);
/** Time to slide from the stand position onto the chair when a sprint ends. */
const SIT_SLIDE_SECONDS = 0.32;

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
	folderMesh: THREE.Group;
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
	/** Baked-clip playback; null when the GLB has no usable clips (procedural fallback). */
	mixer: THREE.AnimationMixer | null;
	actions: Partial<Record<CharacterClipName, THREE.AnimationAction>>;
	currentClip: CharacterClipName | null;
	/** Smoothed additive look-at (radians, model space) layered on top of the clip. */
	lookYaw: number;
	lookPitch: number;
	/** Chest bone rest rotation relative to the actor root: the folder rides on its delta. */
	chestRestInv: THREE.Quaternion | null;
	/** Neck + head: `clean` holds the clip pose without the additive look-at layer. */
	lookBones: Array<{ bone: THREE.Bone; clean: THREE.Quaternion; share: number }>;
	/** Hysteresis latch for the alert wave. */
	waving: boolean;
	/** Remaining slide from the stand position onto the chair (0 = seated). */
	sitSlide: number;
	sitFrom: THREE.Vector3;
}

export interface AgentCharacterSystem {
	group: THREE.Group;
	getActor(agentId: string): AgentActor | undefined;
	getAllPositions(): Array<{ agentId: string; x: number; z: number; locomotion: ActorLocomotion }>;
	syncAgents(
		agents: OfficeAgent[],
		desksByAgent: Map<string, DeskSlot>,
	): void;
	startDeliverToBoss(agentId: string, layout: FloorLayout, slotIndex: number): void;
	startSprintBackToDesk(agentId: string, layout: FloorLayout): void;
	snapToBossWalkMidway(agentId: string, layout: FloorLayout, frac: number, mode: "walking-to-boss" | "sprinting-back"): void;
	snapAtBossDesk(agentId: string, layout: FloorLayout, slotIndex: number): void;
	update(
		dt: number,
		elapsed: number,
		playerPos: THREE.Vector3,
		agentsById: Map<string, OfficeAgent>,
		getSpeakingAmp: (agentId: string) => number,
		onKeystroke: (agentId: string, pos: THREE.Vector3, dist: number) => void,
		onFolderDropped: (agentId: string, slotIndex: number) => void,
		onReturnedToDesk: (agentId: string) => void,
	): void;
	dispose(): void;
}

function normBone(name: string): string {
	return name.replace(/[\s_]+/g, "_").toLowerCase();
}

function getBone(bones: Map<string, BoneRef>, name: string): BoneRef | undefined {
	return bones.get(normBone(name));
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
	bone.quaternion.premultiply(_tmpLocal);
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
) {
	ctx.clearRect(0, 0, w, h);
	const isAlert = agent.status === "needs-you" || agent.needsYou !== null;
	const isBusy = agent.status === "busy";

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
		const sub = (agent.needsYou?.detail ?? agent.name).slice(0, 34);
		ctx.fillText(sub, w * 0.5, 86);
		return;
	}

	// Compact subtle name & status pill above agent
	ctx.fillStyle = "rgba(8, 28, 23, 0.82)";
	ctx.fillRect(64, 24, w - 128, h - 48);
	ctx.strokeStyle = isBusy ? "#5ef2c2" : "rgba(158, 200, 186, 0.55)";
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
}

/**
 * Fallback procedural humanoid (only used if a GLB fails to load).
 */
function buildFallbackActor(): THREE.Group {
	const g = new THREE.Group();
	const suit = new THREE.MeshStandardMaterial({ color: 0x1f282a, roughness: 0.85 });
	const shirt = new THREE.MeshStandardMaterial({ color: 0xdfe4e2, roughness: 0.8 });
	const skin = new THREE.MeshStandardMaterial({ color: 0xd4a98c, roughness: 0.65 });
	const torso = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.52, 0.22), shirt);
	torso.position.set(0, 0.78, 0);
	torso.castShadow = true;
	g.add(torso);
	const head = new THREE.Mesh(new THREE.SphereGeometry(0.11, 20, 16), skin);
	head.position.set(0, 1.18, 0);
	head.castShadow = true;
	g.add(head);
	const legs = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, 0.44), suit);
	legs.position.set(0, 0.48, 0.18);
	g.add(legs);
	return g;
}

export function buildAgentCharacters(assets: OfficeAssets): AgentCharacterSystem {
	const group = new THREE.Group();
	group.name = "LumonAgents";
	const actors = new Map<string, AgentActor>();

	// Reusable temp math objects (zero per-frame GC allocations!)
	const tmpVec = new THREE.Vector3();
	const tmpDir = new THREE.Vector3();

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

	const createActor = (agent: OfficeAgent, slot: DeskSlot): AgentActor => {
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
					// Roughness / metalness / base colour are authored in Blender (scripts/blender/build_characters.py);
					// only the alpha handling needs runtime help.
					const mats = Array.isArray(m.material) ? m.material : [m.material];
					for (const mat of mats) {
						if (!(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) continue;
						const std = mat as THREE.MeshStandardMaterial;
						const ml = std.name.toLowerCase();
						if (ml.includes("opacity")) {
							// Hair cards and lashes: alpha-tested and two-sided. The Rocketbox cards are stacked
							// layers made to draw in index order, so they must not write depth (with depth
							// writes the flat-lit top layer shows as grey strips). They draw after the other
							// opaque meshes so that nothing paints over the fringe.
							std.alphaTest = 0.42;
							std.transparent = false;
							std.depthWrite = false;
							std.side = THREE.DoubleSide;
							m.renderOrder = 2;
						} else if (ml.includes("glasses")) {
							std.transparent = true;
							std.depthWrite = false;
						}
					}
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
			// Measure exact rest-pose limb directions directly from live skeleton hierarchy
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
		} else {
			modelRoot = buildFallbackActor();
		}

		root.add(modelRoot);

		// Baked NLA clips (SeatedTyping, WalkCarryFolder, …) play through one mixer per actor.
		let mixer: THREE.AnimationMixer | null = null;
		const actions: AgentActor["actions"] = {};
		const lookBones: AgentActor["lookBones"] = [];
		let chestRestInv: THREE.Quaternion | null = null;
		if (refinerGltf && refinerGltf.animations.length > 0) {
			mixer = new THREE.AnimationMixer(modelRoot);
			for (const name of CLIP_NAMES) {
				const clip = THREE.AnimationClip.findByName(refinerGltf.animations, name);
				if (!clip) continue;
				const action = mixer.clipAction(clip);
				action.setLoop(THREE.LoopRepeat, Infinity);
				actions[name] = action;
			}
			root.updateMatrixWorld(true);
			const chest = getBone(bones, "Bip01 Spine2");
			if (chest) {
				const rootQ = root.getWorldQuaternion(new THREE.Quaternion());
				chestRestInv = rootQ.invert().multiply(chest.bone.getWorldQuaternion(new THREE.Quaternion())).invert();
			}
			for (const [boneName, share] of [["Bip01 Neck", 0.35], ["Bip01 Head", 0.65]] as const) {
				const ref = getBone(bones, boneName);
				if (ref) lookBones.push({ bone: ref.bone, clean: ref.bone.quaternion.clone(), share });
			}
		}

		// Diegetic overhead status badge sprite — respects wall occlusion (depthTest: true!)
		const badgeCanvas = document.createElement("canvas");
		badgeCanvas.width = 512;
		badgeCanvas.height = 128;
		const badgeCtx = badgeCanvas.getContext("2d")!;
		drawStatusBadge(badgeCtx, 512, 128, agent, 1);
		const badgeTex = new THREE.CanvasTexture(badgeCanvas);
		badgeTex.colorSpace = THREE.SRGBColorSpace;
		const badgeSprite = new THREE.Sprite(
			new THREE.SpriteMaterial({ map: badgeTex, transparent: true, depthTest: true, depthWrite: false }),
		);
		badgeSprite.scale.set(0.62, 0.155, 1);
		badgeSprite.position.set(0, 1.56, 0);
		root.add(badgeSprite);

		// Physical 3D Lumon Manila Work Folder carried by the agent to/from the Boss's Office!
		const folderMesh = new THREE.Group();
		const fCover = new THREE.Mesh(
			new THREE.BoxGeometry(0.28, 0.028, 0.22),
			new THREE.MeshStandardMaterial({ color: 0xebd7aa, roughness: 0.68 }),
		);
		const fPaper = new THREE.Mesh(
			new THREE.BoxGeometry(0.26, 0.018, 0.20),
			new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 }),
		);
		const fStripe = new THREE.Mesh(
			new THREE.BoxGeometry(0.055, 0.032, 0.225),
			new THREE.MeshStandardMaterial({
				color: agent.workBoard?.category === "perf" ? 0x2ec492 : agent.workBoard?.category === "gameplay" ? 0xffbe5c : 0x4ea8de,
				roughness: 0.45,
			}),
		);
		fStripe.position.x = -0.11;
		folderMesh.add(fCover, fPaper, fStripe);
		folderMesh.position.set(0.20, 1.02, 0.26);
		folderMesh.rotation.set(0.35, 0.2, 0.12);
		folderMesh.visible = false;
		root.add(folderMesh);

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
			folderMesh,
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
			mixer,
			actions,
			currentClip: null,
			lookYaw: 0,
			lookPitch: 0,
			chestRestInv,
			lookBones,
			waving: false,
			sitSlide: 0,
			sitFrom: new THREE.Vector3(),
		};
	};

	/**
	 * Make `name` the active clip. `fade` = 0 switches instantly (snaps and first frame).
	 * Returns false when the GLB does not contain the clip (the caller then poses procedurally).
	 */
	const playClip = (actor: AgentActor, name: CharacterClipName, fade: number): boolean => {
		const next = actor.actions[name];
		if (!actor.mixer || !next) return false;
		if (actor.currentClip === name) return true;
		const prev = actor.currentClip ? actor.actions[actor.currentClip] : undefined;
		const locomotionClip = name === "WalkCarryFolder" || name === "SprintCarryFolder";
		if (!next.isRunning()) {
			next.reset();
			// Seated / standing loops start out of phase so a pod of four never moves in unison
			next.time = locomotionClip ? 0 : (actor.phase / (Math.PI * 2)) * next.getClip().duration;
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

	const stopClips = (actor: AgentActor) => {
		if (!actor.mixer || actor.currentClip === null) return;
		actor.mixer.stopAllAction();
		actor.currentClip = null;
	};

	const releaseActor = (actor: AgentActor) => {
		group.remove(actor.root);
		if (actor.mixer) {
			actor.mixer.stopAllAction();
			actor.mixer.uncacheRoot(actor.modelRoot);
		}
		actor.badgeTex.dispose();
		actor.badgeSprite.material.dispose();
	};

	const syncAgents: AgentCharacterSystem["syncAgents"] = (agents, desksByAgent) => {
		const liveIds = new Set(agents.map((a) => a.id));
		// Remove gone/killed agents
		for (const [id, actor] of actors) {
			if (!liveIds.has(id) || !desksByAgent.has(id)) {
				releaseActor(actor);
				actors.delete(id);
			}
		}
		// Add new or reassigned agents
		for (const a of agents) {
			const slot = desksByAgent.get(a.id);
			if (!slot) continue;
			const existing = actors.get(a.id);
			if (existing && existing.deskKey === slot.key) {
				existing.slot = slot;
				continue;
			}
			if (existing) releaseActor(existing);
			actors.set(a.id, createActor(a, slot));
		}
	};

	const startDeliverToBoss: AgentCharacterSystem["startDeliverToBoss"] = (agentId, layout, slotIndex) => {
		const actor = actors.get(agentId);
		if (!actor) return;
		if (actor.locomotion === "walking-to-boss" || actor.locomotion === "at-boss-desk") return;
		actor.folderSlotIndex = slotIndex;
		actor.path = buildAgentWalkPath(
			layout,
			{ x: actor.root.position.x, y: 0, z: actor.root.position.z },
			layout.bossOffice.dropStandPos,
		);
		actor.pathIdx = 1;
		actor.locomotion = "walking-to-boss";
		actor.folderMesh.visible = true;
		actor.sitSlide = 0;
	};

	const startSprintBackToDesk: AgentCharacterSystem["startSprintBackToDesk"] = (agentId, layout) => {
		const actor = actors.get(agentId);
		if (!actor) return;
		if (actor.locomotion === "seated" || actor.locomotion === "sprinting-back") return;
		actor.path = buildAgentWalkPath(
			layout,
			{ x: actor.root.position.x, y: 0, z: actor.root.position.z },
			actor.slot.standPos,
		);
		actor.pathIdx = 1;
		actor.locomotion = "sprinting-back";
		actor.folderMesh.visible = true;
		actor.sitSlide = 0;
	};

	const snapToBossWalkMidway: AgentCharacterSystem["snapToBossWalkMidway"] = (agentId, layout, frac, mode) => {
		const actor = actors.get(agentId);
		if (!actor) return;
		const path =
			mode === "walking-to-boss"
				? buildAgentWalkPath(layout, actor.slot.standPos, layout.bossOffice.dropStandPos)
				: buildAgentWalkPath(layout, layout.bossOffice.dropStandPos, actor.slot.standPos);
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
		actor.folderMesh.visible = true;
		actor.sitSlide = 0;
		// A snap is a cut, not a blend: the stride must already be in full swing on the next frame
		playClip(actor, mode === "walking-to-boss" ? "WalkCarryFolder" : "SprintCarryFolder", 0);
	};

	const snapAtBossDesk: AgentCharacterSystem["snapAtBossDesk"] = (agentId, layout, slotIndex) => {
		const actor = actors.get(agentId);
		if (!actor) return;
		actor.folderSlotIndex = slotIndex;
		actor.root.position.set(layout.bossOffice.dropStandPos.x, 0, layout.bossOffice.dropStandPos.z);
		actor.currentYaw = Math.PI / 2; // Facing east toward Boss's walnut desk
		actor.root.rotation.y = actor.currentYaw;
		actor.locomotion = "at-boss-desk";
		actor.folderMesh.visible = false;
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
	const placeFolderFromBones = (actor: AgentActor, clip: "WalkCarryFolder" | "SprintCarryFolder") => {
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

	const update: AgentCharacterSystem["update"] = (
		dt,
		elapsed,
		playerPos,
		agentsById,
		getSpeakingAmp,
		onKeystroke,
		onFolderDropped,
		onReturnedToDesk,
	) => {
		const pulse = 0.5 + 0.5 * Math.sin(elapsed * 5.2);
		const lookBlend = 1 - Math.exp(-dt * 7);

		for (const actor of actors.values()) {
			const agent = agentsById.get(actor.agentId);
			if (!agent) continue;

			const isAlert = agent.status === "needs-you" || agent.needsYou !== null;
			const isBusy = agent.status === "busy";
			const talkAmp = getSpeakingAmp(agent.id);

			// Handle locomotion movement along waypoint path (walk to Boss's Office or SPRINT back!)
			let speed = 0;
			if (actor.locomotion === "walking-to-boss" || actor.locomotion === "sprinting-back") {
				const sprinting = actor.locomotion === "sprinting-back";
				speed = sprinting ? SPRINT_SPEED : WALK_SPEED;
				let remaining = speed * dt;
				while (remaining > 0 && actor.pathIdx < actor.path.length) {
					const wp = actor.path[actor.pathIdx]!;
					const dxp = wp.x - actor.root.position.x;
					const dzp = wp.z - actor.root.position.z;
					const distW = Math.hypot(dxp, dzp);
					if (distW <= remaining + 0.05) {
						actor.root.position.x = wp.x;
						actor.root.position.z = wp.z;
						remaining -= distW;
						actor.pathIdx++;
					} else {
						actor.root.position.x += (dxp / distW) * remaining;
						actor.root.position.z += (dzp / distW) * remaining;
						const moveYaw = Math.atan2(dxp, dzp);
						let dy = moveYaw - actor.currentYaw;
						while (dy > Math.PI) dy -= Math.PI * 2;
						while (dy < -Math.PI) dy += Math.PI * 2;
						actor.currentYaw += dy * Math.min(1, dt * (sprinting ? 14 : 9));
						actor.root.rotation.y = actor.currentYaw;
						remaining = 0;
					}
				}
				actor.stridePhase += dt * (sprinting ? 12.5 : 6.2);

				if (actor.pathIdx >= actor.path.length) {
					actor.folderMesh.visible = false;
					if (actor.locomotion === "walking-to-boss") {
						// Yaw eases toward the desk in the standing branch below
						actor.locomotion = "at-boss-desk";
						onFolderDropped(actor.agentId, actor.folderSlotIndex);
					} else {
						// Slide from the stand point onto the chair while the clips crossfade
						actor.locomotion = "seated";
						actor.sitFrom.copy(actor.root.position);
						actor.sitSlide = 1;
						onReturnedToDesk(actor.agentId);
					}
				}
			}
			const isMoving = actor.locomotion === "walking-to-boss" || actor.locomotion === "sprinting-back";
			const isAtBoss = actor.locomotion === "at-boss-desk";
			const isSeated = actor.locomotion === "seated";

			if (isSeated && actor.sitSlide > 0) {
				actor.sitSlide = Math.max(0, actor.sitSlide - dt / SIT_SLIDE_SECONDS);
				const k = actor.sitSlide * actor.sitSlide * (3 - 2 * actor.sitSlide);
				actor.root.position.x = actor.slot.seatPos.x + (actor.sitFrom.x - actor.slot.seatPos.x) * k;
				actor.root.position.z = actor.slot.seatPos.z + (actor.sitFrom.z - actor.slot.seatPos.z) * k;
			}

			// Spawn materialization pop-in
			if (actor.spawnAnim < 1) {
				actor.spawnAnim = Math.min(1, actor.spawnAnim + dt * 3.0);
				const s = 0.85 + 0.15 * actor.spawnAnim;
				actor.modelRoot.scale.set(s, s, s);
			}

			const dx = playerPos.x - actor.root.position.x;
			const dz = playerPos.z - actor.root.position.z;
			const dist = Math.hypot(dx, dz);
			const playerAngle = Math.atan2(dx, dz);
			const wantsLook = isAtBoss ? dist < 8.5 : (isAlert && dist < 8.0) || talkAmp > 0.04 || dist < 2.9;
			// Wave latch with hysteresis so the clip never flickers at the range boundary
			actor.waving = isSeated && isAlert && dist < (actor.waving ? 10.5 : 9.5);

			if (!isMoving) {
				let targetYaw = isAtBoss ? Math.PI / 2 : actor.slot.facingYaw;
				if (talkAmp > 0.05 || (isAlert && dist < 4.5) || (isAtBoss && dist < 3.8)) {
					let diff = playerAngle - targetYaw;
					while (diff > Math.PI) diff -= Math.PI * 2;
					while (diff < -Math.PI) diff += Math.PI * 2;
					targetYaw += Math.max(-0.55, Math.min(0.55, diff));
				}
				let dYaw = targetYaw - actor.currentYaw;
				while (dYaw > Math.PI) dYaw -= Math.PI * 2;
				while (dYaw < -Math.PI) dYaw += Math.PI * 2;
				actor.currentYaw += dYaw * Math.min(1, dt * (actor.sitSlide > 0 ? 12 : 4.5));
				actor.root.rotation.y = actor.currentYaw;
			}

			if (actor.bones.size > 0) {
				const desired: CharacterClipName =
					actor.locomotion === "walking-to-boss"
						? "WalkCarryFolder"
						: actor.locomotion === "sprinting-back"
							? "SprintCarryFolder"
							: isAtBoss
								? "StandAtBossDesk"
								: actor.waving
									? "SeatedAlertWave"
									: isBusy
										? "SeatedTyping"
										: "SeatedIdle";
				const firstFrame = actor.currentClip === null;
				const clipDriven = playClip(actor, desired, firstFrame ? 0 : CLIP_FADE[desired]);

				// Look-at target in model space (+yaw = toward the character's left, +pitch = down)
				let lookYawTarget = 0;
				let lookPitchTarget = 0;
				if (wantsLook && !isMoving) {
					let diff = playerAngle - actor.currentYaw;
					while (diff > Math.PI) diff -= Math.PI * 2;
					while (diff < -Math.PI) diff += Math.PI * 2;
					lookYawTarget = Math.max(-0.68, Math.min(0.68, diff));
				}

				if (clipDriven && actor.mixer) {
					// The baked clips carry the hips (seat height, stride bob) themselves
					actor.modelRoot.position.set(0, 0, 0);
					const action = actor.actions[desired]!;
					if (desired === "WalkCarryFolder") action.timeScale = speed > 0 ? speed / CHARACTER_CLIPS.walkSpeed : 1;
					else if (desired === "SprintCarryFolder") action.timeScale = speed > 0 ? speed / CHARACTER_CLIPS.sprintSpeed : 1;

					// Remove last frame's additive layer, advance the clips, remember the clean pose
					for (const lb of actor.lookBones) lb.bone.quaternion.copy(lb.clean);
					actor.mixer.update(dt);
					for (const lb of actor.lookBones) lb.clean.copy(lb.bone.quaternion);
					actor.root.updateMatrixWorld(true);

					const head = getBone(actor.bones, "Bip01 Head");
					if (wantsLook && !isMoving && head) {
						head.bone.getWorldPosition(tmpVec);
						const eyeY = playerPos.y > 0.6 ? playerPos.y : 1.62;
						lookPitchTarget = Math.max(-0.42, Math.min(0.3, Math.atan2(tmpVec.y + 0.08 - eyeY, Math.max(0.4, dist))));
					}
					actor.lookYaw += (lookYawTarget - actor.lookYaw) * lookBlend;
					actor.lookPitch += (lookPitchTarget - actor.lookPitch) * lookBlend;
					const nod = talkAmp > 0.05 ? Math.sin(elapsed * 14) * talkAmp * 0.05 : 0;
					if (Math.abs(actor.lookYaw) > 1e-4 || Math.abs(actor.lookPitch + nod) > 1e-4) {
						actor.modelRoot.getWorldQuaternion(tmpQuat);
						for (const lb of actor.lookBones) {
							tmpEuler.set((actor.lookPitch + nod) * lb.share, actor.lookYaw * lb.share, 0, "YXZ");
							addModelSpaceOffset(lb.bone, tmpQuat, tmpQuatB.setFromEuler(tmpEuler));
						}
					}
					if (head) head.bone.getWorldPosition(actor.headPos);

					// Jaw has no baked track: rebuild it from rest every frame for lip-sync
					applyModelSpaceEulerOffset(getBone(actor.bones, "Bip01 MJaw"), actor.modelRoot, talkAmp * 0.22, 0, 0);

					if (isMoving) {
						actor.folderMesh.visible = placeFolderFromBones(
							actor,
							desired === "SprintCarryFolder" ? "SprintCarryFolder" : "WalkCarryFolder",
						);
					}
				} else {
					// --- Fallback: the GLB lacks this clip, pose the skeleton procedurally ---
					stopClips(actor);
					const sprinting = actor.locomotion === "sprinting-back";
					const bob = isMoving ? Math.abs(Math.sin(actor.stridePhase)) * (sprinting ? 0.055 : 0.025) : 0;
					if (isSeated) actor.modelRoot.position.copy(FALLBACK_SEAT_OFFSET);
					else actor.modelRoot.position.set(0, bob, 0);
					if (isMoving) {
						actor.folderMesh.visible = true;
						actor.folderMesh.position.set(
							0.16,
							1.04 + bob + Math.sin(actor.stridePhase * 2) * (sprinting ? 0.03 : 0.01),
							sprinting ? 0.30 : 0.24,
						);
						actor.folderMesh.rotation.set(sprinting ? 0.65 : 0.32, 0.25, 0.14);
					}
					applyProceduralBodyPose(actor, elapsed, isMoving, isAtBoss, isBusy, actor.waving);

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

			// Trigger spatialized mechanical Dasher keystroke clicks while seated & busy
			if (isSeated && isBusy && !actor.waving && dist < 13.5 && elapsed - actor.lastTypingTrigger > 0.09 + Math.random() * 0.14) {
				actor.lastTypingTrigger = elapsed;
				tmpVec.set(actor.slot.terminalPos.x, 0.82, actor.slot.terminalPos.z);
				onKeystroke(agent.id, tmpVec, dist);
			}

			const badgeKey = `${agent.name}:${agent.status}:${actor.locomotion}:${agent.needsYou?.reason ?? ""}:${isAlert ? (pulse > 0.5 ? "1" : "0") : "0"}`;
			if (badgeKey !== actor.lastBadgeKey) {
				actor.lastBadgeKey = badgeKey;
				drawStatusBadge(actor.badgeCtx, 512, 128, agent, pulse);
				actor.badgeTex.needsUpdate = true;
			}
			const baseY = isMoving || isAtBoss ? 1.98 : isAlert ? 1.56 + Math.sin(elapsed * 4.2 + actor.phase) * 0.035 : 1.48;
			actor.badgeSprite.position.y = baseY;
			const fade = isAlert || isMoving ? 1.0 : Math.max(0, Math.min(1, (dist - 1.55) / 0.85));
			actor.badgeSprite.material.opacity = fade;
			actor.badgeSprite.visible = fade > 0.05 && (isAlert || isMoving || dist < 10.5);
		}
	};

	const dispose = () => {
		for (const actor of actors.values()) releaseActor(actor);
		actors.clear();
	};

	return {
		group,
		getActor: (id) => actors.get(id),
		getAllPositions: () =>
			[...actors.values()].map((a) => ({
				agentId: a.agentId,
				x: a.root.position.x,
				z: a.root.position.z,
				locomotion: a.locomotion,
			})),
		syncAgents,
		startDeliverToBoss,
		startSprintBackToDesk,
		snapToBossWalkMidway,
		snapAtBossDesk,
		update,
		dispose,
	};
}
