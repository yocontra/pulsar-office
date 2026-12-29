import * as THREE from "three";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import type { OfficeAgent } from "../../../src/shared/types.ts";
import type { OfficeAssets } from "./AssetLoader.ts";
import type { DeskSlot } from "./FloorLayout.ts";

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
	lastBadgeKey: string;
	phase: number;
	currentYaw: number;
	spawnAnim: number;
	lastTypingTrigger: number;
	/** World-space position of head for spatial audio voice/chimes */
	headPos: THREE.Vector3;
}

export interface AgentCharacterSystem {
	group: THREE.Group;
	getActor(agentId: string): AgentActor | undefined;
	syncAgents(
		agents: OfficeAgent[],
		desksByAgent: Map<string, DeskSlot>,
	): void;
	update(
		dt: number,
		elapsed: number,
		playerPos: THREE.Vector3,
		agentsById: Map<string, OfficeAgent>,
		getSpeakingAmp: (agentId: string) => number,
		onKeystroke: (agentId: string, pos: THREE.Vector3, dist: number) => void,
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
					const mats = Array.isArray(m.material) ? m.material : [m.material];
					for (const mat of mats) {
						if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
							const std = mat as THREE.MeshStandardMaterial;
							const ml = std.name.toLowerCase();
							if (ml.includes("opacity")) {
								std.alphaTest = 0.42;
								std.transparent = false;
								std.side = THREE.DoubleSide;
								std.roughness = 0.72;
							} else if (ml.includes("glasses")) {
								std.transparent = true;
								std.opacity = 0.35;
								std.roughness = 0.08;
							} else if (ml.includes("head")) {
								std.roughness = 0.58;
								std.metalness = 0.0;
							} else {
								std.roughness = 0.74;
								std.metalness = 0.04;
								std.envMapIntensity = 0.75;
								// Lift crushed blacks in dark wool suits so jacket folds & lapels read clearly
								std.color.multiplyScalar(1.22);
							}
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
			lastBadgeKey: "",
			phase: Math.random() * Math.PI * 2,
			currentYaw: slot.facingYaw,
			spawnAnim: 0.01,
			lastTypingTrigger: 0,
			headPos: new THREE.Vector3(slot.seatPos.x, 1.32, slot.seatPos.z),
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

	const update: AgentCharacterSystem["update"] = (
		dt,
		elapsed,
		playerPos,
		agentsById,
		getSpeakingAmp,
		onKeystroke,
	) => {
		const pulse = 0.5 + 0.5 * Math.sin(elapsed * 5.2);

		for (const actor of actors.values()) {
			const agent = agentsById.get(actor.agentId);
			if (!agent) continue;

			const isAlert = agent.status === "needs-you" || agent.needsYou !== null;
			const isBusy = agent.status === "busy";
			const talkAmp = getSpeakingAmp(agent.id);

			// Spawn materialization pop-in
			if (actor.spawnAnim < 1) {
				actor.spawnAnim = Math.min(1, actor.spawnAnim + dt * 3.0);
				const s = 0.85 + 0.15 * actor.spawnAnim;
				actor.modelRoot.scale.set(s, s, s);
			}

			// Determine distance & facing toward player (only turn chair if alert/conversing/very close)
			const dx = playerPos.x - actor.slot.seatPos.x;
			const dz = playerPos.z - actor.slot.seatPos.z;
			const dist = Math.hypot(dx, dz);
			const playerAngle = Math.atan2(dx, dz);
			const wantsLook = (isAlert && dist < 8.0) || talkAmp > 0.04 || dist < 2.9;

			// Keep chair mostly facing terminal while typing; subtly turn toward player when conversing
			let targetYaw = actor.slot.facingYaw;
			if (talkAmp > 0.05 || (isAlert && dist < 4.5)) {
				let diff = playerAngle - actor.slot.facingYaw;
				while (diff > Math.PI) diff -= Math.PI * 2;
				while (diff < -Math.PI) diff += Math.PI * 2;
				targetYaw = actor.slot.facingYaw + Math.max(-0.55, Math.min(0.55, diff));
			}
			let dYaw = targetYaw - actor.currentYaw;
			while (dYaw > Math.PI) dYaw -= Math.PI * 2;
			while (dYaw < -Math.PI) dYaw += Math.PI * 2;
			actor.currentYaw += dYaw * Math.min(1, dt * 4.5);
			actor.root.rotation.y = actor.currentYaw;

			// --- Reset pose to rest before applying layered procedural seated animation ---
			if (actor.bones.size > 0) {
				for (const bRef of actor.bones.values()) {
					bRef.bone.quaternion.copy(bRef.restQuat);
				}
				actor.root.updateMatrixWorld(true);

				// 1. Seated legs: thighs horizontal forward (+Z), calves vertical down (-Y)
				const lThigh = getBone(actor.bones, "Bip01 L Thigh");
				const rThigh = getBone(actor.bones, "Bip01 R Thigh");
				const lCalf = getBone(actor.bones, "Bip01 L Calf");
				const rCalf = getBone(actor.bones, "Bip01 R Calf");
				const lFoot = getBone(actor.bones, "Bip01 L Foot");
				const rFoot = getBone(actor.bones, "Bip01 R Foot");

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

				// 2. Subtle breathing spine posture (slight forward work lean in model space)
				const breath = Math.sin(elapsed * 1.9 + actor.phase) * 0.014;
				const spine1 = getBone(actor.bones, "Bip01 Spine1");
				applyModelSpaceEulerOffset(spine1, actor.modelRoot, 0.05 + breath, 0, 0);

				// 3. Arms: Elbows down near torso sides, forearms reaching forward over Dasher keyboard!
				const lUpper = getBone(actor.bones, "Bip01 L UpperArm");
				const rUpper = getBone(actor.bones, "Bip01 R UpperArm");
				const lFore = getBone(actor.bones, "Bip01 L Forearm");
				const rFore = getBone(actor.bones, "Bip01 R Forearm");

				const typeSpeed = 9.5 + (actor.phase % 3.5);
				const lTap = isBusy ? Math.sin(elapsed * typeSpeed + actor.phase) * 0.055 : 0;
				const rTap = isBusy ? Math.sin(elapsed * typeSpeed * 1.13 + actor.phase + 2.1) * 0.055 : 0;

				if (lUpper) {
					tmpDir.set(0.20, -0.82, 0.54).normalize();
					aimBoneInModelSpace(lUpper, actor.modelRoot, tmpDir, 1.0);
				}
				if (rUpper) {
					if (isAlert && dist < 9.5) {
						// Natural bent-elbow raise (not rigid stick straight up)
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

				// 4. Head look-at IK in model space (never twists sideways!)
				const head = getBone(actor.bones, "Bip01 Head");
				if (head) {
					let yawOff = 0;
					// Slight positive pitch (+X) tilts head gently downward toward CRT monitor
					let pitchOff = isBusy ? 0.14 + Math.sin(elapsed * 0.9 + actor.phase) * 0.035 : 0.04;
					if (wantsLook) {
						let diff = playerAngle - actor.currentYaw;
						while (diff > Math.PI) diff -= Math.PI * 2;
						while (diff < -Math.PI) diff += Math.PI * 2;
						yawOff = Math.max(-0.68, Math.min(0.68, diff));
						pitchOff = -0.06;
					}
					if (talkAmp > 0.05) {
						pitchOff += Math.sin(elapsed * 14) * talkAmp * 0.05;
					}
					applyModelSpaceEulerOffset(head, actor.modelRoot, pitchOff, yawOff, 0);
					head.bone.getWorldPosition(actor.headPos);
				}

				// 5. Real-time jaw bone lip-sync driven by spatial audio RMS!
				const jaw = getBone(actor.bones, "Bip01 MJaw");
				if (jaw) {
					applyModelSpaceEulerOffset(jaw, actor.modelRoot, talkAmp * 0.22, 0, 0);
				}
			}

			// Trigger spatialized mechanical Dasher keystroke clicks while busy
			if (isBusy && dist < 13.5 && elapsed - actor.lastTypingTrigger > 0.09 + Math.random() * 0.14) {
				actor.lastTypingTrigger = elapsed;
				tmpVec.set(actor.slot.terminalPos.x, 0.82, actor.slot.terminalPos.z);
				onKeystroke(agent.id, tmpVec, dist);
			}

			// Refresh diegetic overhead status badge only when state changes (or pulsing alert)
			const badgeKey = `${agent.name}:${agent.status}:${agent.needsYou?.reason ?? ""}:${agent.needsYou?.detail ?? ""}:${isAlert ? (pulse > 0.5 ? "1" : "0") : "0"}`;
			if (badgeKey !== actor.lastBadgeKey) {
				actor.lastBadgeKey = badgeKey;
				drawStatusBadge(actor.badgeCtx, 512, 128, agent, pulse);
				actor.badgeTex.needsUpdate = true;
			}
			actor.badgeSprite.position.y = isAlert
				? 1.56 + Math.sin(elapsed * 4.2 + actor.phase) * 0.035
				: 1.48;
			// Fade out nameplate when player is right behind the agent so it never obscures the face/CRT
			const fade = isAlert ? 1.0 : Math.max(0, Math.min(1, (dist - 1.55) / 0.85));
			actor.badgeSprite.material.opacity = fade;
			actor.badgeSprite.visible = fade > 0.05 && (isAlert || dist < 10.5);
		}
	};

	const dispose = () => {
		for (const actor of actors.values()) {
			actor.badgeTex.dispose();
			actor.badgeSprite.material.dispose();
		}
		actors.clear();
	};

	return {
		group,
		getActor: (id) => actors.get(id),
		syncAgents,
		update,
		dispose,
	};
}
