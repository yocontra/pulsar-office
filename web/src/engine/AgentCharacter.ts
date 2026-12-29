import * as THREE from "three";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import type { OfficeAgent } from "../../../src/shared/types.ts";
import type { OfficeAssets } from "./AssetLoader.ts";
import {
	buildAgentWalkPath,
	type DeskSlot,
	type FloorLayout,
	type Vec3,
} from "./FloorLayout.ts";

export type ActorLocomotion = "seated" | "walking-to-boss" | "at-boss-desk" | "sprinting-back" | "in-meeting" | "subagent-huddle";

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
	meetingYaw?: number;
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
	moveToConferenceSeats(agentIds: string[], layout: FloorLayout): void;
	returnFromConference(agentIds: string[]): void;
	setMeetingSpeaker(speakerId: string | null, lookAtPlayer: boolean): void;
	syncSubagentHuddle(leadAgent: OfficeAgent | null, layout: FloorLayout, meetingActive: boolean): Array<{ seatIndex: number; label: string; colorHex?: number }>;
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
 *  - Cloned clothing materials (never mutates shared GLTF mats) tinted with one of 10 corporate suit palettes
 *  - Subtle stature variation (height 0.96..1.04)
 *  - Deterministic brass/tortoise eyeglasses (~45% of agents) attached to Bip01 Head
 *  - Project-coded Lumon lanyard & white ID badge attached to Bip01 Spine2
 */
function applyUniqueAppearance(
	modelRoot: THREE.Object3D,
	bones: Map<string, BoneRef>,
	seed: number,
	projectSeed: number,
	isSubagent = false,
): void {
	const suitTint = new THREE.Color(isSubagent ? 0x224a52 : SUIT_PALETTES[seed % SUIT_PALETTES.length]!);
	const lanyardHex = isSubagent ? 0x5ce1e6 : LANYARD_COLORS[projectSeed % LANYARD_COLORS.length]!;

	modelRoot.traverse((obj) => {
		if (!(obj as THREE.Mesh).isMesh) return;
		const m = obj as THREE.Mesh;
		const isArray = Array.isArray(m.material);
		const origMats = isArray ? (m.material as THREE.Material[]) : [m.material as THREE.Material];
		const clonedMats = origMats.map((mat) => {
			if (!(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) return mat;
			const std = (mat as THREE.MeshStandardMaterial).clone();
			const ml = std.name.toLowerCase();
			if (ml.includes("opacity") || ml.includes("hair")) {
				std.alphaTest = 0.42;
				std.transparent = false;
				std.side = THREE.DoubleSide;
				std.roughness = 0.72;
			} else if (ml.includes("glasses")) {
				std.transparent = true;
				std.opacity = 0.35;
				std.roughness = 0.08;
			} else if (ml.includes("head") || ml.includes("skin") || ml.includes("face") || ml.includes("eye")) {
				std.roughness = 0.54;
				std.metalness = 0.0;
			} else {
				std.roughness = 0.78;
				std.metalness = 0.04;
				std.envMapIntensity = 0.65;
				std.color.lerp(suitTint, isSubagent ? 0.58 : 0.42).multiplyScalar(1.16);
			}
			return std;
		});
		m.material = isArray ? clonedMats : clonedMats[0]!;
	});

	// Subtle stature differentiation
	const hScale = isSubagent ? 0.96 : 0.96 + ((seed >>> 3) % 9) * 0.01;
	const wScale = isSubagent ? 0.96 : 0.97 + ((seed >>> 7) % 7) * 0.01;
	modelRoot.scale.set(wScale, hScale, wScale);

	// Optional brass/tortoise eyeglasses (~45% of agents)
	const headBone = getBone(bones, "Bip01 Head");
	if (headBone && ((seed >>> 13) % 100) < 45) {
		const frameColor = seed % 2 === 0 ? 0xb89448 : 0x3b2618;
		const frameMat = new THREE.MeshStandardMaterial({ color: frameColor, roughness: 0.28, metalness: 0.78 });
		const glasses = new THREE.Group();
		glasses.name = "UniqueGlasses";
		for (const side of [-0.032, 0.032]) {
			const rim = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.0028, 6, 16), frameMat);
			rim.position.set(side, 0, 0);
			glasses.add(rim);
		}
		const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.003, 0.003), frameMat);
		glasses.add(bridge);
		glasses.position.set(0.095, 0.0, 0.098);
		// Position cleanly in local Bip01 space by measuring approximate forward eye offset
		glasses.position.set(0.08, 0.0, 0.0);
		headBone.bone.add(glasses);
	}

	// Color-coded Lumon lanyard & white ID badge on chest
	const spine2 = getBone(bones, "Bip01 Spine2") ?? getBone(bones, "Bip01 Spine1");
	if (spine2) {
		const lanyard = new THREE.Group();
		lanyard.name = "LumonLanyard";
		const strapMat = new THREE.MeshStandardMaterial({ color: lanyardHex, roughness: 0.65 });
		const badgeMat = new THREE.MeshStandardMaterial({ color: 0xf4f7f5, roughness: 0.45 });
		const badge = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.08, 0.008), badgeMat);
		badge.position.set(0, -0.02, 0.125);
		const strip = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.016, 0.009), strapMat);
		strip.position.set(0, 0.012, 0.126);
		lanyard.add(badge, strip);
		spine2.bone.add(lanyard);
	}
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
				false,
			);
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
			// Seat pelvis squarely on chair cushion (y ~ 0.49m vs standing 0.90m, slight push forward)
			modelRoot.position.set(0, -0.37, 0.04);
		} else {
			modelRoot = buildFallbackActor();
		}

		root.add(modelRoot);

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
		};
	};

	const syncAgents: AgentCharacterSystem["syncAgents"] = (agents, desksByAgent) => {
		const liveIds = new Set(agents.map((a) => a.id));
		// Remove gone/killed agents
		for (const [id, actor] of actors) {
			if (!liveIds.has(id) || !desksByAgent.has(id)) {
				group.remove(actor.root);
				actor.badgeTex.dispose();
				actor.badgeSprite.material.dispose();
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
			if (existing) {
				group.remove(existing.root);
				existing.badgeTex.dispose();
				existing.badgeSprite.material.dispose();
			}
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
		actor.modelRoot.position.set(0, 0, 0);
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
		actor.modelRoot.position.set(0, 0, 0);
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
		actor.modelRoot.position.set(0, 0, 0);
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
		actor.modelRoot.position.set(0, 0, 0);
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

		for (const actor of actors.values()) {
			const agent = agentsById.get(actor.agentId);
			if (!agent) continue;

			const isAlert = agent.status === "needs-you" || agent.needsYou !== null;
			const isBusy = agent.status === "busy";
			const talkAmp = getSpeakingAmp(agent.id);

			// Handle locomotion movement along waypoint path (walk to Boss's Office or SPRINT back!)
			const isMoving = actor.locomotion === "walking-to-boss" || actor.locomotion === "sprinting-back";
			const isAtBoss = actor.locomotion === "at-boss-desk";
			const isInMeeting = actor.locomotion === "in-meeting" || actor.locomotion === "subagent-huddle";
			if (isMoving) {
				const sprinting = actor.locomotion === "sprinting-back";
				const speed = sprinting ? 4.6 : 1.95;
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
				const bob = Math.abs(Math.sin(actor.stridePhase)) * (sprinting ? 0.055 : 0.025);
				actor.modelRoot.position.set(0, bob, 0);

				// Folder bobs tightly clutched against chest while walking/sprinting!
				actor.folderMesh.visible = true;
				actor.folderMesh.position.set(
					0.16,
					1.04 + bob + Math.sin(actor.stridePhase * 2) * (sprinting ? 0.03 : 0.01),
					sprinting ? 0.30 : 0.24,
				);
				actor.folderMesh.rotation.set(sprinting ? 0.65 : 0.32, 0.25, 0.14);

				if (actor.pathIdx >= actor.path.length) {
					if (actor.locomotion === "walking-to-boss") {
						actor.locomotion = "at-boss-desk";
						actor.folderMesh.visible = false;
						actor.modelRoot.position.set(0, 0, 0);
						actor.currentYaw = Math.PI / 2;
						actor.root.rotation.y = actor.currentYaw;
						onFolderDropped(actor.agentId, actor.folderSlotIndex);
					} else {
						actor.locomotion = "seated";
						actor.folderMesh.visible = false;
						actor.root.position.set(actor.slot.seatPos.x, 0, actor.slot.seatPos.z);
						actor.modelRoot.position.set(0, -0.37, 0.04);
						actor.currentYaw = actor.slot.facingYaw;
						actor.root.rotation.y = actor.currentYaw;
						onReturnedToDesk(actor.agentId);
					}
				}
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
			const wantsLook = isInMeeting
				? meetingLookAtPlayer || Boolean(meetingSpeakerId && meetingSpeakerId !== actor.agentId)
				: isAtBoss
					? dist < 8.5
					: (isAlert && dist < 8.0) || talkAmp > 0.04 || dist < 2.9;

			if (!isMoving) {
				let targetYaw = isInMeeting
					? (actor.meetingYaw ?? 0)
					: isAtBoss
						? Math.PI / 2
						: actor.slot.facingYaw;
				if (isInMeeting && meetingLookAtPlayer) {
					let diff = playerAngle - targetYaw;
					while (diff > Math.PI) diff -= Math.PI * 2;
					while (diff < -Math.PI) diff += Math.PI * 2;
					targetYaw += Math.max(-0.7, Math.min(0.7, diff));
				} else if (isInMeeting && meetingSpeakerId && meetingSpeakerId !== actor.agentId) {
					const sp = actors.get(meetingSpeakerId);
					if (sp) {
						const sa = Math.atan2(sp.root.position.x - actor.root.position.x, sp.root.position.z - actor.root.position.z);
						let diff = sa - targetYaw;
						while (diff > Math.PI) diff -= Math.PI * 2;
						while (diff < -Math.PI) diff += Math.PI * 2;
						targetYaw += Math.max(-0.6, Math.min(0.6, diff));
					}
				} else if (talkAmp > 0.05 || (isAlert && dist < 4.5) || (isAtBoss && dist < 3.8)) {
					let diff = playerAngle - targetYaw;
					while (diff > Math.PI) diff -= Math.PI * 2;
					while (diff < -Math.PI) diff += Math.PI * 2;
					targetYaw += Math.max(-0.55, Math.min(0.55, diff));
				}
				let dYaw = targetYaw - actor.currentYaw;
				while (dYaw > Math.PI) dYaw -= Math.PI * 2;
				while (dYaw < -Math.PI) dYaw += Math.PI * 2;
				actor.currentYaw += dYaw * Math.min(1, dt * 4.5);
				actor.root.rotation.y = actor.currentYaw;
			}

			// --- Reset pose to rest before applying layered procedural animation ---
			if (actor.bones.size > 0) {
				for (const bRef of actor.bones.values()) {
					bRef.bone.quaternion.copy(bRef.restQuat);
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
						if (isAlert && dist < 9.5) {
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
						if (isAlert && dist < 9.5) {
							const wave = Math.sin(elapsed * 5.2 + actor.phase) * 0.30;
							tmpDir.set(-0.18 + wave, 0.92, 0.24).normalize();
						} else {
							tmpDir.set(0.24, -0.22 + rTap, 0.94).normalize();
						}
						aimBoneInModelSpace(rFore, actor.modelRoot, tmpDir, 1.0);
					}
				}

				// Head look-at IK in model space
				const head = getBone(actor.bones, "Bip01 Head");
				if (head) {
					let yawOff = 0;
					let pitchOff = !isMoving && !isAtBoss && isBusy
						? 0.14 + Math.sin(elapsed * 0.9 + actor.phase) * 0.035
						: 0.02;
					if (wantsLook && !isMoving) {
						let targetAngle = playerAngle;
						if (isInMeeting && !meetingLookAtPlayer && meetingSpeakerId && meetingSpeakerId !== actor.agentId) {
							const sp = actors.get(meetingSpeakerId);
							if (sp) targetAngle = Math.atan2(sp.root.position.x - actor.root.position.x, sp.root.position.z - actor.root.position.z);
						}
						let diff = targetAngle - actor.currentYaw;
						while (diff > Math.PI) diff -= Math.PI * 2;
						while (diff < -Math.PI) diff += Math.PI * 2;
						yawOff = Math.max(-0.68, Math.min(0.68, diff));
						pitchOff = -0.05;
					}
					if (talkAmp > 0.05) {
						pitchOff += Math.sin(elapsed * 14) * talkAmp * 0.05;
					}
					applyModelSpaceEulerOffset(head, actor.modelRoot, pitchOff, yawOff, 0);
					head.bone.getWorldPosition(actor.headPos);
				}

				const jaw = getBone(actor.bones, "Bip01 MJaw");
				if (jaw) {
					applyModelSpaceEulerOffset(jaw, actor.modelRoot, talkAmp * 0.22, 0, 0);
				}
			}

			// Trigger spatialized mechanical Dasher keystroke clicks while seated & busy
			if (actor.locomotion === "seated" && isBusy && dist < 13.5 && elapsed - actor.lastTypingTrigger > 0.09 + Math.random() * 0.14) {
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

		// Pose active Subagent NPCs seated and typing rapidly on their Conference Room laptops
		for (const sub of subagentActors) {
			if (sub.bones.size === 0) continue;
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
	};

	let meetingSpeakerId: string | null = null;
	let meetingLookAtPlayer = false;

	const moveToConferenceSeats = (agentIds: string[], layout: FloorLayout) => {
		const slots = layout.conferenceRoom.seatSlots;
		agentIds.forEach((id, idx) => {
			const actor = actors.get(id);
			const s = slots[idx % Math.max(1, slots.length - 1)];
			if (!actor || !s) return;
			actor.locomotion = "in-meeting";
			actor.folderMesh.visible = false;
			actor.root.position.set(s.pos.x, 0, s.pos.z);
			actor.modelRoot.position.set(0, -0.37, 0.04);
			actor.meetingYaw = s.facingYaw;
			actor.currentYaw = s.facingYaw;
			actor.root.rotation.y = s.facingYaw;
		});
	};

	const returnFromConference = (agentIds: string[]) => {
		meetingSpeakerId = null;
		meetingLookAtPlayer = false;
		for (const id of agentIds) {
			const actor = actors.get(id);
			if (!actor || actor.locomotion !== "in-meeting") continue;
			actor.locomotion = "seated";
			actor.root.position.set(actor.slot.seatPos.x, 0, actor.slot.seatPos.z);
			actor.modelRoot.position.set(0, -0.37, 0.04);
			actor.currentYaw = actor.slot.facingYaw;
			actor.root.rotation.y = actor.slot.facingYaw;
		}
	};

	const setMeetingSpeaker = (speakerId: string | null, lookAtPlayer: boolean) => {
		meetingSpeakerId = speakerId;
		meetingLookAtPlayer = lookAtPlayer;
	};

	// --- Subagent Laptop Huddle NPCs seated in Conference Room with their lead agent ---
	const subagentGroup = new THREE.Group();
	subagentGroup.name = "ConferenceSubagents";
	group.add(subagentGroup);
	let huddleKey = "";
	let currentHuddleLeadId: string | null = null;
	const subagentActors: Array<{ root: THREE.Group; modelRoot: THREE.Object3D; bones: Map<string, BoneRef>; phase: number }> = [];

	const clearSubagentNpcs = () => {
		while (subagentGroup.children.length > 0) {
			subagentGroup.remove(subagentGroup.children[0]!);
		}
		subagentActors.length = 0;
	};

	const syncSubagentHuddle: AgentCharacterSystem["syncSubagentHuddle"] = (leadAgent, layout, meetingActive) => {
		if (meetingActive || !leadAgent || leadAgent.subagentsRunning <= 0) {
			if (currentHuddleLeadId) {
				const prev = actors.get(currentHuddleLeadId);
				if (prev && prev.locomotion === "subagent-huddle") {
					prev.locomotion = "seated";
					prev.root.position.set(prev.slot.seatPos.x, 0, prev.slot.seatPos.z);
					prev.modelRoot.position.set(0, -0.37, 0.04);
					prev.currentYaw = prev.slot.facingYaw;
					prev.root.rotation.y = prev.slot.facingYaw;
				}
				currentHuddleLeadId = null;
			}
			if (huddleKey !== "") {
				huddleKey = "";
				clearSubagentNpcs();
			}
			return [];
		}

		const count = Math.min(5, leadAgent.subagentsRunning);
		const nextKey = `${leadAgent.id}:${count}`;
		if (nextKey === huddleKey) {
			return [
				{ seatIndex: 6, label: `${leadAgent.name} (LEAD)`, colorHex: 0x5ef2c2 },
				...Array.from({ length: count }, (_, i) => ({
					seatIndex: i,
					label: leadAgent.subagents?.[i]?.role ?? `SUBAGENT ${i + 1}`,
					colorHex: 0x5ce1e6,
				})),
			];
		}

		// Move previous lead back if changed
		if (currentHuddleLeadId && currentHuddleLeadId !== leadAgent.id) {
			const prev = actors.get(currentHuddleLeadId);
			if (prev && prev.locomotion === "subagent-huddle") {
				prev.locomotion = "seated";
				prev.root.position.set(prev.slot.seatPos.x, 0, prev.slot.seatPos.z);
				prev.modelRoot.position.set(0, -0.37, 0.04);
				prev.currentYaw = prev.slot.facingYaw;
				prev.root.rotation.y = prev.slot.facingYaw;
			}
		}

		huddleKey = nextKey;
		currentHuddleLeadId = leadAgent.id;
		clearSubagentNpcs();

		// Seat lead agent at North head seat of Conference Room table (slot 6)
		const leadActor = actors.get(leadAgent.id);
		const headSlot = layout.conferenceRoom.seatSlots[6]!;
		if (leadActor && headSlot && leadActor.locomotion !== "walking-to-boss" && leadActor.locomotion !== "sprinting-back") {
			leadActor.locomotion = "subagent-huddle";
			leadActor.meetingYaw = headSlot.facingYaw;
			leadActor.root.position.set(headSlot.pos.x, 0, headSlot.pos.z);
			leadActor.modelRoot.position.set(0, -0.37, 0.04);
			leadActor.currentYaw = headSlot.facingYaw;
			leadActor.root.rotation.y = headSlot.facingYaw;
		}

		// Spawn Subagent NPCs seated around the table on laptops!
		const laptopSeats: Array<{ seatIndex: number; label: string; colorHex?: number }> = [
			{ seatIndex: 6, label: `${leadAgent.name} (LEAD)`, colorHex: 0x5ef2c2 },
		];
		for (let i = 0; i < count; i++) {
			const s = layout.conferenceRoom.seatSlots[i]!;
			const subInfo = leadAgent.subagents?.[i];
			const roleLabel = subInfo?.role ?? `Subagent ${i + 1}`;
			const gltf = assets.models.refiners[(i + leadAgent.avatarIndex + 1) % Math.max(1, assets.models.refiners.length)];
			const root = new THREE.Group();
			root.position.set(s.pos.x, 0, s.pos.z);
			root.rotation.y = s.facingYaw;
			const bones = new Map<string, BoneRef>();
			let modelRoot: THREE.Object3D;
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
				applyUniqueAppearance(modelRoot, bones, seededHash(`${leadAgent.id}-sub-${i}`), seededHash(leadAgent.project), true);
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
				modelRoot.position.set(0, -0.37, 0.04);
			} else {
				modelRoot = buildFallbackActor();
			}
			root.add(modelRoot);

			// Compact cyan SUBAGENT floating badge
			const bc = document.createElement("canvas");
			bc.width = 384;
			bc.height = 96;
			const bctx = bc.getContext("2d")!;
			bctx.fillStyle = "rgba(6, 32, 38, 0.9)";
			bctx.fillRect(16, 12, 352, 72);
			bctx.strokeStyle = "#5ce1e6";
			bctx.lineWidth = 4;
			bctx.strokeRect(16, 12, 352, 72);
			bctx.fillStyle = "#5ce1e6";
			bctx.font = '700 20px "SF Mono", Menlo, monospace';
			bctx.textAlign = "center";
			bctx.textBaseline = "middle";
			bctx.fillText(`SUB · ${roleLabel.toUpperCase().slice(0, 18)}`, 192, 48);
			const bTex = new THREE.CanvasTexture(bc);
			bTex.colorSpace = THREE.SRGBColorSpace;
			const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: bTex, transparent: true, depthTest: true }));
			sp.scale.set(0.5, 0.125, 1);
			sp.position.set(0, 1.44, 0);
			root.add(sp);

			subagentGroup.add(root);
			subagentActors.push({ root, modelRoot, bones, phase: i * 1.4 });
			laptopSeats.push({ seatIndex: i, label: roleLabel, colorHex: 0x5ce1e6 });
		}
		return laptopSeats;
	};

	const dispose = () => {
		clearSubagentNpcs();
		for (const actor of actors.values()) {
			actor.badgeTex.dispose();
			actor.badgeSprite.material.dispose();
		}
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
		moveToConferenceSeats,
		returnFromConference,
		setMeetingSpeaker,
		syncSubagentHuddle,
		update,
		dispose,
	};
}
