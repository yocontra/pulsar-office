import * as THREE from "three";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import type { OfficeHumanPeer } from "../../../src/shared/types.ts";
import type { OfficeAssets } from "./AssetLoader.ts";
import { classifyMaterial, enhanceCharacterMaterial, measureFaceFrame } from "./characters/CharacterMaterials.ts";
import { CHARACTER_CLIPS, type CharacterClipName } from "./characterClips.generated.ts";
import { createWeaponMesh } from "./Weapons.ts";

interface PeerActor {
	peerId: string;
	avatarIndex: number;
	name: string;
	root: THREE.Group;
	modelRoot: THREE.Object3D;
	mixer: THREE.AnimationMixer | null;
	actions: Partial<Record<CharacterClipName, THREE.AnimationAction>>;
	currentClip: CharacterClipName | null;
	badgeCanvas: HTMLCanvasElement;
	badgeCtx: CanvasRenderingContext2D;
	badgeTex: THREE.CanvasTexture;
	badgeSprite: THREE.Sprite;
	speakRing: THREE.Mesh;
	speakRingMat: THREE.MeshBasicMaterial;
	weaponSlot: THREE.Group;
	weaponKind: "bat" | "saw" | "gun" | null;
	targetPos: THREE.Vector3;
	targetYaw: number;
	curPos: THREE.Vector3;
	curYaw: number;
	speed: number;
	speaking: boolean;
	lastSeenAt: number;
	disposables: Array<{ dispose: () => void }>;
}

const CLIP_FADE: Record<string, number> = {
	StandAtBossDesk: 0.25,
	WalkCarryFolder: 0.22,
	SprintCarryFolder: 0.18,
};

function disposeSkeletonsIn(root: THREE.Object3D): void {
	const seen = new Set<THREE.Skeleton>();
	root.traverse((obj) => {
		const sm = obj as THREE.SkinnedMesh;
		if (sm.isSkinnedMesh && sm.skeleton && !seen.has(sm.skeleton)) {
			seen.add(sm.skeleton);
			sm.skeleton.dispose();
		}
	});
}

function drawHumanBadge(
	ctx: CanvasRenderingContext2D,
	w: number,
	h: number,
	name: string,
	speaking: boolean,
): void {
	ctx.clearRect(0, 0, w, h);
	ctx.fillStyle = speaking ? "rgba(18, 62, 54, 0.94)" : "rgba(12, 24, 28, 0.88)";
	ctx.fillRect(10, 14, w - 20, h - 28);
	ctx.strokeStyle = speaking ? "#ffd166" : "#5ce1e6";
	ctx.lineWidth = 4;
	ctx.strokeRect(10, 14, w - 20, h - 28);
	ctx.fillStyle = speaking ? "#ffd166" : "#5ce1e6";
	ctx.font = '700 22px "SF Mono", Menlo, monospace';
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	const label = `HUMAN · ${name.toUpperCase().slice(0, 16)}${speaking ? " ●" : ""}`;
	ctx.fillText(label, w * 0.5, h * 0.5 + 1);
}

/** Visitors wear one plain navy suit, so they never read as a tinted agent. */
const PEER_SUIT = new THREE.Color(0x2c3c54);

export class MultiplayerPeerSystem {
	readonly group = new THREE.Group();
	private readonly actors = new Map<string, PeerActor>();
	private readonly assets: OfficeAssets;
	private readonly maxAniso: number;
	private readonly ringGeo = new THREE.RingGeometry(0.46, 0.54, 32);

	constructor(assets: OfficeAssets, maxAniso = 8) {
		this.group.name = "MultiplayerHumanPeers";
		this.assets = assets;
		this.maxAniso = maxAniso;
		this.ringGeo.rotateX(-Math.PI / 2);
	}

	private createActor(peer: OfficeHumanPeer): PeerActor {
		const disposables: Array<{ dispose: () => void }> = [];
		const root = new THREE.Group();
		root.name = `HumanPeer_${peer.peerId}`;
		root.position.set(peer.x, peer.y, peer.z);
		root.rotation.y = peer.yaw + Math.PI;

		const pool = this.assets.models.refiners;
		const gltf = pool.length > 0 ? pool[Math.abs(peer.avatarIndex) % pool.length] : null;
		let modelRoot: THREE.Object3D;
		let mixer: THREE.AnimationMixer | null = null;
		const actions: Partial<Record<CharacterClipName, THREE.AnimationAction>> = {};

		if (gltf) {
			modelRoot = SkeletonUtils.clone(gltf.scene);
			const face = measureFaceFrame(modelRoot);
			modelRoot.traverse((obj) => {
				if ((obj as THREE.Mesh).isMesh) {
					const m = obj as THREE.Mesh;
					m.castShadow = true;
					m.receiveShadow = true;
					if ((m as THREE.SkinnedMesh).isSkinnedMesh) {
						m.frustumCulled = false;
					}
					const isArray = Array.isArray(m.material);
					const mats = isArray ? (m.material as THREE.Material[]) : [m.material as THREE.Material];
					const nextMats = mats.map((mat) => {
						if (!(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) return mat;
						const std = (mat as THREE.MeshStandardMaterial).clone();
						disposables.push(std);
						const ml = std.name.toLowerCase();
						if (ml.includes("opacity")) {
							std.alphaTest = 0.45;
							std.transparent = false;
							std.depthWrite = true;
							std.side = THREE.DoubleSide;
						} else if (ml.includes("glasses")) {
							std.transparent = true;
							std.depthWrite = false;
						}
						const kind = classifyMaterial(std.name);
						if (kind && kind !== "glasses" && kind !== "shoes") enhanceCharacterMaterial(std, kind, face, PEER_SUIT, 0.6);
						return std;
					});
					m.material = isArray ? nextMats : nextMats[0]!;
				}
			});
			mixer = new THREE.AnimationMixer(modelRoot);
			for (const clip of gltf.animations ?? []) {
				const name = clip.name as CharacterClipName;
				if (name === "StandAtBossDesk" || name === "WalkCarryFolder" || name === "SprintCarryFolder") {
					const act = mixer.clipAction(clip);
					act.play();
					act.setEffectiveWeight(name === "StandAtBossDesk" ? 1 : 0);
					actions[name] = act;
				}
			}
		} else {
			modelRoot = new THREE.Group();
			const bodyGeo = new THREE.CapsuleGeometry(0.22, 1.1, 6, 12);
			const bodyMat = new THREE.MeshStandardMaterial({ color: 0x3b8ea5, roughness: 0.55 });
			disposables.push(bodyGeo, bodyMat);
			const body = new THREE.Mesh(bodyGeo, bodyMat);
			body.position.y = 0.85;
			body.castShadow = true;
			modelRoot.add(body);
		}
		root.add(modelRoot);

		// Nameplate sprite
		const badgeCanvas = document.createElement("canvas");
		badgeCanvas.width = 512;
		badgeCanvas.height = 96;
		const badgeCtx = badgeCanvas.getContext("2d")!;
		drawHumanBadge(badgeCtx, 512, 96, peer.name, Boolean(peer.speaking));
		const badgeTex = new THREE.CanvasTexture(badgeCanvas);
		badgeTex.colorSpace = THREE.SRGBColorSpace;
		badgeTex.anisotropy = this.maxAniso;
		const badgeMat = new THREE.SpriteMaterial({ map: badgeTex, transparent: true, depthTest: true });
		const badgeSprite = new THREE.Sprite(badgeMat);
		badgeSprite.scale.set(0.95, 0.18, 1);
		badgeSprite.position.set(0, 2.02, 0);
		root.add(badgeSprite);
		disposables.push(badgeTex, badgeMat);

		// Floor ring indicator (cyan normally, glowing gold when speaking)
		const speakRingMat = new THREE.MeshBasicMaterial({
			color: peer.speaking ? 0xffd166 : 0x5ce1e6,
			transparent: true,
			opacity: peer.speaking ? 0.72 : 0.32,
			depthWrite: false,
		});
		const speakRing = new THREE.Mesh(this.ringGeo, speakRingMat);
		speakRing.position.set(0, 0.02, 0);
		root.add(speakRing);
		disposables.push(speakRingMat);

		// Optional held weapon attached near right hip/hand
		const weaponSlot = new THREE.Group();
		weaponSlot.position.set(0.28, 1.05, 0.25);
		root.add(weaponSlot);

		this.group.add(root);
		const actor: PeerActor = {
			peerId: peer.peerId,
			avatarIndex: peer.avatarIndex,
			name: peer.name,
			root,
			modelRoot,
			mixer,
			actions,
			currentClip: "StandAtBossDesk",
			badgeCanvas,
			badgeCtx,
			badgeTex,
			badgeSprite,
			speakRing,
			speakRingMat,
			weaponSlot,
			weaponKind: null,
			targetPos: new THREE.Vector3(peer.x, peer.y, peer.z),
			targetYaw: peer.yaw,
			curPos: new THREE.Vector3(peer.x, peer.y, peer.z),
			curYaw: peer.yaw,
			speed: peer.speed ?? 0,
			speaking: Boolean(peer.speaking),
			lastSeenAt: Date.now(),
			disposables,
		};
		this.syncWeapon(actor, peer.weapon ?? null);
		return actor;
	}

	private syncWeapon(actor: PeerActor, kind: "bat" | "saw" | "gun" | null): void {
		if (actor.weaponKind === kind) return;
		actor.weaponKind = kind;
		while (actor.weaponSlot.children.length > 0) {
			const c = actor.weaponSlot.children[0]!;
			actor.weaponSlot.remove(c);
		}
		if (kind) {
			const mesh = createWeaponMesh(kind, this.assets);
			mesh.scale.setScalar(kind === "gun" ? 1.1 : 0.85);
			actor.weaponSlot.add(mesh);
		}
	}

	syncPeers(peers: OfficeHumanPeer[], localPeerId: string | null): void {
		const activeIds = new Set<string>();
		const now = Date.now();
		for (const p of peers) {
			if (!p || !p.peerId || p.peerId === localPeerId) continue;
			activeIds.add(p.peerId);
			let actor = this.actors.get(p.peerId);
			if (!actor || actor.avatarIndex !== p.avatarIndex) {
				if (actor) this.removeActor(p.peerId);
				actor = this.createActor(p);
				this.actors.set(p.peerId, actor);
			}
			actor.targetPos.set(p.x, Math.max(0, p.y - 1.68), p.z);
			actor.targetYaw = p.yaw;
			actor.speed = p.speed ?? 0;
			actor.lastSeenAt = now;
			const nextSpeaking = Boolean(p.speaking);
			if (actor.name !== p.name || actor.speaking !== nextSpeaking) {
				actor.name = p.name;
				actor.speaking = nextSpeaking;
				drawHumanBadge(actor.badgeCtx, 512, 96, actor.name, actor.speaking);
				actor.badgeTex.needsUpdate = true;
			}
			this.syncWeapon(actor, p.weapon ?? null);
		}
		for (const id of [...this.actors.keys()]) {
			if (!activeIds.has(id)) this.removeActor(id);
		}
	}

	private removeActor(peerId: string): void {
		const actor = this.actors.get(peerId);
		if (!actor) return;
		this.group.remove(actor.root);
		if (actor.mixer) {
			actor.mixer.stopAllAction();
			actor.mixer.uncacheRoot(actor.modelRoot);
		}
		disposeSkeletonsIn(actor.root);
		for (const d of actor.disposables) d.dispose();
		this.actors.delete(peerId);
	}

	update(dt: number, elapsed: number): void {
		const lerpT = Math.min(1, dt * 10);
		for (const actor of this.actors.values()) {
			const prevX = actor.curPos.x;
			const prevZ = actor.curPos.z;
			actor.curPos.lerp(actor.targetPos, lerpT);
			// Shortest-angle yaw interpolation
			let dYaw = actor.targetYaw - actor.curYaw;
			while (dYaw > Math.PI) dYaw -= Math.PI * 2;
			while (dYaw < -Math.PI) dYaw += Math.PI * 2;
			actor.curYaw += dYaw * lerpT;

			const moveSpeed = Math.max(
				actor.speed,
				Math.hypot(actor.curPos.x - prevX, actor.curPos.z - prevZ) / Math.max(0.001, dt),
			);
			actor.root.position.set(actor.curPos.x, actor.curPos.y, actor.curPos.z);
			// Player yaw=0 faces -Z; Rocketbox models face +Z
			actor.root.rotation.y = actor.curYaw + Math.PI;

			const nextClip: CharacterClipName =
				moveSpeed > 3.1
					? "SprintCarryFolder"
					: moveSpeed > 0.35
						? "WalkCarryFolder"
						: "StandAtBossDesk";
			if (actor.mixer) {
				if (actor.currentClip !== nextClip && actor.actions[nextClip]) {
					const prev = actor.currentClip ? actor.actions[actor.currentClip] : undefined;
					const next = actor.actions[nextClip]!;
					next.reset().setEffectiveWeight(1).fadeIn(CLIP_FADE[nextClip] ?? 0.2).play();
					if (prev && prev !== next) prev.fadeOut(CLIP_FADE[nextClip] ?? 0.2);
					actor.currentClip = nextClip;
				}
				// Each clip was made for one ground speed; the ratio keeps the feet on the floor.
				const made = nextClip === "WalkCarryFolder" ? CHARACTER_CLIPS.walkSpeed : CHARACTER_CLIPS.sprintSpeed;
				actor.mixer.update(dt * (nextClip === "StandAtBossDesk" ? 1 : Math.min(2.2, Math.max(0.35, moveSpeed / made))));
			}

			const pulse = actor.speaking ? 0.55 + 0.3 * Math.sin(elapsed * 9.0) : 0.28;
			actor.speakRingMat.color.setHex(actor.speaking ? 0xffd166 : 0x5ce1e6);
			actor.speakRingMat.opacity = pulse;
		}
	}

	getCount(): number {
		return this.actors.size;
	}

	dispose(): void {
		for (const id of [...this.actors.keys()]) this.removeActor(id);
		this.ringGeo.dispose();
	}
}
