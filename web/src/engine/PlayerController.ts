import * as THREE from "three";
import {
	floorSurfaceAt,
	type FloorLayout,
	PLAYER_EYE_HEIGHT,
	PLAYER_RADIUS,
	resolvePlayerCollision,
} from "./FloorLayout.ts";
import type { SpatialAudio } from "./SpatialAudio.ts";

import type { BossFolderItem } from "../../../src/shared/types.ts";
import type { WeaponKind } from "../../../src/shared/firing.ts";

export interface FocusTarget {
	kind: "agent" | "empty-desk" | "folder" | "weapon-pickup" | "manager-pc" | "none";
	deskKey: string | null;
	agentId: string | null;
	roomId: string | null;
	weaponKind?: WeaponKind;
	distance: number;
}

export class PlayerController {
	readonly pos = new THREE.Vector3(0, PLAYER_EYE_HEIGHT, 3.4);
	yaw = 0; // 0 faces -Z
	pitch = -0.02;
	private velocity = new THREE.Vector3();
	private keys = new Set<string>();
	private dragging = false;
	private lastDragX = 0;
	private lastDragY = 0;
	private pointerLocked = false;
	private headBobPhase = 0;
	private bobOffsetY = 0;
	private bobOffsetX = 0;
	private sprintingNow = false;
	private strafeRoll = 0;
	private landDip = 0;
	private landDipVel = 0;
	private takeoffDip = 0;
	private leanState: {
		fromPos: THREE.Vector3;
		fromYaw: number;
		fromPitch: number;
		toPos: THREE.Vector3;
		toYaw: number;
		toPitch: number;
		t: number;
		duration: number;
		returning: boolean;
		sitDip: boolean;
	} | null = null;
	private savedPose: { pos: THREE.Vector3; yaw: number; pitch: number } | null = null;
	private exitLeanTimer: ReturnType<typeof setTimeout> | null = null;
	private enabled = true;
	private touchMoveVec = new THREE.Vector2(0, 0);
	private recoilPitch = 0;
	private recoilYaw = 0;
	private verticalOffset = 0;
	private verticalVel = 0;
	private lastStrafeInput = 0;
	private grounded = true;

	get isSprinting(): boolean {
		return this.sprintingNow;
	}

	get bobPhase(): number {
		return this.headBobPhase;
	}

	getStrafeInput(): number {
		return this.lastStrafeInput;
	}

	getVerticalVel(): number {
		return this.verticalVel;
	}

	get isLeaningIn(): boolean {
		return this.leanState !== null && !this.leanState.returning;
	}

	private stepCooldown = 0;
	private readonly camera: THREE.PerspectiveCamera;
	private readonly domElement: HTMLElement;
	private readonly audio: SpatialAudio;
	private onPointerLockChange?: (locked: boolean) => void;

	constructor(
		camera: THREE.PerspectiveCamera,
		domElement: HTMLElement,
		audio: SpatialAudio,
		onPointerLockChange?: (locked: boolean) => void,
	) {
		this.camera = camera;
		this.domElement = domElement;
		this.audio = audio;
		this.onPointerLockChange = onPointerLockChange;
		this.bind();
	}

	setEnabled(enabled: boolean): void {
		this.enabled = enabled;
		if (!enabled) {
			this.keys.clear();
			this.dragging = false;
			if (document.pointerLockElement === this.domElement) {
				document.exitPointerLock?.();
			}
		}
	}

	setTouchMove(x: number, y: number): void {
		this.touchMoveVec.set(x, y);
	}

	get isPointerLocked(): boolean {
		return this.pointerLocked;
	}

	addCameraKick(pitchKick: number, yawKick: number): void {
		this.recoilPitch += pitchKick;
		this.recoilYaw += yawKick;
	}

	getSpeed(): number {
		return Math.hypot(this.velocity.x, this.velocity.z);
	}

	private clearExitLeanTimer(): void {
		if (this.exitLeanTimer !== null) {
			clearTimeout(this.exitLeanTimer);
			this.exitLeanTimer = null;
		}
	}

	teleport(x: number, z: number, yaw: number, pitch = -0.02): void {
		this.clearExitLeanTimer();
		this.leanState = null;
		this.savedPose = null;
		this.pos.set(x, PLAYER_EYE_HEIGHT, z);
		this.yaw = yaw;
		this.pitch = pitch;
		this.applyCamera();
	}

	setExactCamera(pos: THREE.Vector3, lookAt: THREE.Vector3): void {
		this.clearExitLeanTimer();
		this.leanState = null;
		this.savedPose = null;
		this.pos.copy(pos);
		this.camera.position.copy(pos);
		this.camera.lookAt(lookAt);
		const euler = new THREE.Euler().setFromQuaternion(this.camera.quaternion, "YXZ");
		this.yaw = euler.y;
		this.pitch = euler.x;
	}

	leanToTerminal(termPos: THREE.Vector3, facingYaw: number): void {
		this.clearExitLeanTimer();
		if (!this.savedPose) {
			this.savedPose = { pos: this.pos.clone(), yaw: this.yaw, pitch: this.pitch };
		}
		this.bobOffsetX = 0; this.bobOffsetY = 0; this.landDip = 0; this.landDipVel = 0; this.takeoffDip = 0; this.strafeRoll = 0;
		this.velocity.set(0, 0, 0);
		const dist = 0.62;
		const dx = -Math.sin(facingYaw) * dist;
		const dz = -Math.cos(facingYaw) * dist;
		const targetPos = new THREE.Vector3(termPos.x + dx, termPos.y + 0.25, termPos.z + dz);
		this.leanState = {
			fromPos: this.pos.clone(),
			fromYaw: this.yaw,
			fromPitch: this.pitch,
			toPos: targetPos,
			toYaw: facingYaw,
			toPitch: -0.04,
			t: 0,
			duration: 0.38,
			returning: false,
			sitDip: false,
		};
		if (document.pointerLockElement === this.domElement) {
			document.exitPointerLock?.();
		}
	}

	/** Smoothly sit the player in the Boss's leather executive chair facing the Manager CRT. */
	sitInBossChair(chairPos: THREE.Vector3, lookAtTarget: THREE.Vector3): void {
		this.clearExitLeanTimer();
		if (!this.savedPose) {
			this.savedPose = { pos: this.pos.clone(), yaw: this.yaw, pitch: this.pitch };
		}
		this.bobOffsetX = 0; this.bobOffsetY = 0; this.landDip = 0; this.landDipVel = 0; this.takeoffDip = 0; this.strafeRoll = 0;
		this.velocity.set(0, 0, 0);
		const targetPos = new THREE.Vector3(chairPos.x - 0.08, 1.24, chairPos.z + 0.05);
		const m = new THREE.Matrix4().lookAt(targetPos, lookAtTarget, new THREE.Vector3(0, 1, 0));
		const euler = new THREE.Euler().setFromRotationMatrix(m, "YXZ");
		this.leanState = {
			fromPos: this.pos.clone(),
			fromYaw: this.yaw,
			fromPitch: this.pitch,
			toPos: targetPos,
			toYaw: euler.y,
			toPitch: euler.x,
			t: 0,
			duration: 0.56,
			returning: false,
			sitDip: true,
		};
		if (document.pointerLockElement === this.domElement) {
			document.exitPointerLock?.();
		}
	}

	exitLean(): void {
		this.clearExitLeanTimer();
		if (this.savedPose) {
			const ret = this.savedPose;
			this.savedPose = null;
			this.leanState = {
				fromPos: this.pos.clone(),
				fromYaw: this.yaw,
				fromPitch: this.pitch,
				toPos: ret.pos.clone(),
				toYaw: ret.yaw,
				toPitch: ret.pitch,
				t: 0,
				duration: 0.40,
				returning: true,
				sitDip: false,
			};
		} else {
			this.leanState = null;
		}
	}

	requestPointerLock(): void {
		this.audio.unlock();
		if (this.domElement.requestPointerLock && !this.pointerLocked) {
			try {
				const res = this.domElement.requestPointerLock() as unknown as Promise<void> | undefined;
				if (res && typeof res.catch === "function") res.catch(() => {});
			} catch {}
		}
	}

	private onKeyDown = (e: KeyboardEvent) => {
		if (!this.enabled) return;
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		const tag = (e.target as HTMLElement | null)?.tagName;
		if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
		if (
			e.code === "Space" ||
			e.code === "ArrowUp" ||
			e.code === "ArrowDown" ||
			e.code === "ArrowLeft" ||
			e.code === "ArrowRight"
		) {
			e.preventDefault();
		}
		this.keys.add(e.code);
	};

	private onKeyUp = (e: KeyboardEvent) => {
		this.keys.delete(e.code);
	};

	private onMouseMove = (e: MouseEvent) => {
		if (!this.enabled || this.leanState) return;
		const sens = 0.0022;
		if (this.pointerLocked) {
			this.yaw -= e.movementX * sens;
			this.pitch = Math.max(-1.25, Math.min(1.15, this.pitch - e.movementY * sens));
		} else if (this.dragging) {
			const dx = e.clientX - this.lastDragX;
			const dy = e.clientY - this.lastDragY;
			this.lastDragX = e.clientX;
			this.lastDragY = e.clientY;
			this.yaw -= dx * sens * 1.4;
			this.pitch = Math.max(-1.25, Math.min(1.15, this.pitch - dy * sens * 1.4));
		}
	};

	private onPointerDown = (e: PointerEvent) => {
		this.audio.unlock();
		(document.activeElement as HTMLElement | null)?.blur?.();
		this.domElement.focus({ preventScroll: true });
		if (!this.enabled || e.button !== 0 || this.leanState) return;
		if (!this.pointerLocked) {
			this.requestPointerLock();
			this.dragging = true;
			this.lastDragX = e.clientX;
			this.lastDragY = e.clientY;
		}
	};

	private onPointerUp = () => {
		this.dragging = false;
	};

	private onPointerLock = () => {
		this.pointerLocked = document.pointerLockElement === this.domElement;
		if (this.pointerLocked) this.dragging = false;
		this.onPointerLockChange?.(this.pointerLocked);
	};

	private onPointerLockError = () => {
		// Silent fallback to drag-to-look when pointer lock is unavailable or denied
	};

	private onBlur = () => {
		this.keys.clear();
		this.dragging = false;
	};

	private bind(): void {
		this.domElement.tabIndex = 0;
		this.domElement.style.outline = "none";
		window.addEventListener("keydown", this.onKeyDown);
		window.addEventListener("keyup", this.onKeyUp);
		window.addEventListener("mousemove", this.onMouseMove);
		window.addEventListener("pointerup", this.onPointerUp);
		window.addEventListener("blur", this.onBlur);
		this.domElement.addEventListener("pointerdown", this.onPointerDown);
		document.addEventListener("pointerlockchange", this.onPointerLock);
		document.addEventListener("pointerlockerror", this.onPointerLockError);
	}

	update(dt: number, layout: FloorLayout): void {
		if (this.leanState) {
			const ls = this.leanState;
			ls.t = Math.min(1, ls.t + dt / Math.max(0.05, ls.duration));
			const u = ls.t;
			const s = u * u * u * (u * (u * 6 - 15) + 10); // smootherstep
			this.pos.lerpVectors(ls.fromPos, ls.toPos, s);
			if (ls.sitDip) this.pos.y -= 0.045 * Math.sin(u * Math.PI);
			let dy = ls.toYaw - ls.fromYaw;
			while (dy > Math.PI) dy -= Math.PI * 2;
			while (dy < -Math.PI) dy += Math.PI * 2;
			this.yaw = ls.fromYaw + dy * s;
			this.pitch = ls.fromPitch + (ls.toPitch - ls.fromPitch) * s;
			this.strafeRoll *= Math.exp(-dt * 12);
			this.applyCamera();
			if (ls.t >= 1 && ls.returning) {
				this.leanState = null;
			}
			return;
		}

		let moveF = 0;
		let moveR = 0;
		if (this.enabled) {
			if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) moveF += 1;
			if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) moveF -= 1;
			if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) moveR += 1;
			if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) moveR -= 1;
			moveF += this.touchMoveVec.y;
			moveR += this.touchMoveVec.x;
		}

		const mag = Math.hypot(moveF, moveR);
		if (mag > 1) {
			moveF /= mag;
			moveR /= mag;
		}
		this.lastStrafeInput = moveR;

		const sprinting = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
		this.sprintingNow = sprinting;
		const speed = sprinting ? 7.2 : 3.4;
		const forwardX = -Math.sin(this.yaw);
		const forwardZ = -Math.cos(this.yaw);
		const rightX = Math.cos(this.yaw);
		const rightZ = -Math.sin(this.yaw);

		const targetVx = (forwardX * moveF + rightX * moveR) * speed;
		const targetVz = (forwardZ * moveF + rightZ * moveR) * speed;
		const accel = Math.min(1, dt * 12);
		this.velocity.x += (targetVx - this.velocity.x) * accel;
		this.velocity.z += (targetVz - this.velocity.z) * accel;

		const nextPos = {
			x: this.pos.x + this.velocity.x * dt,
			y: PLAYER_EYE_HEIGHT,
			z: this.pos.z + this.velocity.z * dt,
		};
		const resolved = resolvePlayerCollision(nextPos, PLAYER_RADIUS, layout.colliders);
		this.pos.x = resolved.x;
		this.pos.z = resolved.z;

		// Smoothly decay transient weapon camera recoil kick
		if (Math.abs(this.recoilPitch) > 1e-4 || Math.abs(this.recoilYaw) > 1e-4) {
			const damp = Math.exp(-dt * 12);
			this.recoilPitch *= damp;
			this.recoilYaw *= damp;
		} else {
			this.recoilPitch = 0;
			this.recoilYaw = 0;
		}

		// Jump physics (Spacebar; clamped below corridor ceiling) with spring landing dip & distinct foley
		if (this.enabled && this.grounded && this.keys.has("Space")) {
			this.verticalVel = 4.6;
			this.grounded = false;
			this.takeoffDip = -0.025;
			this.audio.playJump(floorSurfaceAt(layout, this.pos.x, this.pos.z));
		}
		if (!this.grounded) {
			const prevVy = this.verticalVel;
			this.verticalVel -= 14.5 * dt;
			this.verticalOffset += this.verticalVel * dt;
			if (this.verticalOffset > 0.82) {
				this.verticalOffset = 0.82;
				if (this.verticalVel > 0) this.verticalVel = 0;
			}
			if (this.verticalOffset <= 0) {
				this.verticalOffset = 0;
				const impact = Math.abs(prevVy);
				this.verticalVel = 0;
				this.grounded = true;
				this.landDipVel -= THREE.MathUtils.clamp(impact * 0.24, 0.35, 1.15);
				this.audio.playLand(floorSurfaceAt(layout, this.pos.x, this.pos.z), impact);
			}
		}

		// Critically-damped landing dip spring
		this.landDipVel += (-135 * this.landDip - 18.5 * this.landDipVel) * dt;
		this.landDip = THREE.MathUtils.clamp(this.landDip + this.landDipVel * dt, -0.14, 0.03);
		this.takeoffDip *= Math.exp(-dt * 10);

		// Sinusoidal figure-8 head-bob + gentle strafe roll + surface-aware footsteps
		const hSpeed = Math.hypot(this.velocity.x, this.velocity.z);
		const speedNorm = Math.min(1, hSpeed / 3.4);
		if (this.grounded && hSpeed > 0.35) {
			const rate = sprinting ? 12.2 : 8.4;
			this.headBobPhase += dt * rate;
			const targetY = Math.sin(this.headBobPhase) * (sprinting ? 0.036 : 0.024) * speedNorm;
			const targetX = Math.cos(this.headBobPhase * 0.5) * (sprinting ? 0.017 : 0.011) * speedNorm;
			const kBob = 1 - Math.exp(-dt * 14);
			this.bobOffsetY += (targetY - this.bobOffsetY) * kBob;
			this.bobOffsetX += (targetX - this.bobOffsetX) * kBob;
			this.stepCooldown -= dt;
			if (this.stepCooldown <= 0) {
				this.audio.playFootstep(floorSurfaceAt(layout, this.pos.x, this.pos.z), sprinting);
				this.stepCooldown = sprinting ? 0.28 : 0.45;
			}
		} else {
			const kDecay = Math.exp(-dt * 12);
			this.bobOffsetY *= kDecay;
			this.bobOffsetX *= kDecay;
			if (this.grounded) this.stepCooldown = 0.1;
		}
		this.pos.y = PLAYER_EYE_HEIGHT + this.verticalOffset;

		const localRightVel = this.velocity.x * rightX + this.velocity.z * rightZ;
		const rollTarget = -THREE.MathUtils.clamp(localRightVel / (sprinting ? 7.2 : 3.4), -1, 1) * 0.011
			+ (sprinting && this.grounded ? Math.cos(this.headBobPhase * 0.5) * 0.0022 * speedNorm : 0);
		this.strafeRoll += (rollTarget - this.strafeRoll) * (1 - Math.exp(-dt * 10));

		this.applyCamera();

		// Sync spatial audio listener to camera
		const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
		const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
		this.audio.updateListener(
			{ x: this.pos.x, y: this.pos.y, z: this.pos.z },
			{ x: fwd.x, y: fwd.y, z: fwd.z },
			{ x: up.x, y: up.y, z: up.z },
		);
	}

	private applyCamera(): void {
		const rightX = Math.cos(this.yaw);
		const rightZ = -Math.sin(this.yaw);
		this.camera.position.set(
			this.pos.x + rightX * this.bobOffsetX,
			this.pos.y + this.bobOffsetY + this.landDip + this.takeoffDip,
			this.pos.z + rightZ * this.bobOffsetX,
		);
		const euler = new THREE.Euler(
			Math.max(-1.3, Math.min(1.2, this.pitch + this.recoilPitch)),
			this.yaw + this.recoilYaw,
			this.strafeRoll,
			"YXZ",
		);
		this.camera.quaternion.setFromEuler(euler);
	}

	/** Determine the closest desk/agent/folder/weapon pickup/manager PC in front of player's gaze. */
	findFocusTarget(
		layout: FloorLayout,
		bossFolders: BossFolderItem[] = [],
		liveAgentPositions: Array<{ agentId: string; x: number; z: number; locomotion: string }> = [],
	): FocusTarget {
		const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
		let best: FocusTarget = {
			kind: "none",
			deskKey: null,
			agentId: null,
			roomId: null,
			distance: Infinity,
		};
		let bestScore = Infinity;

		// Check Manager's Computer terminal OR Boss's executive leather chair
		{
			const pc = layout.bossOffice.managerPcPos;
			const ch = layout.bossOffice.chairPos;
			const candidates = [
				{ x: pc.x, y: pc.y + 0.25, z: pc.z },
				{ x: ch.x, y: 0.72, z: ch.z },
			];
			for (const c of candidates) {
				const tx = c.x - this.pos.x;
				const ty = c.y - this.pos.y;
				const tz = c.z - this.pos.z;
				const dist = Math.hypot(tx, ty, tz);
				if (dist <= 3.4) {
					const dot = fwd.dot(new THREE.Vector3(tx, ty, tz).normalize());
					if (dot > 0.80) {
						const score = dist * (1.2 - dot);
						if (score < bestScore) {
							bestScore = score;
							best = {
								kind: "manager-pc",
								deskKey: null,
								agentId: null,
								roomId: "boss-office",
								distance: dist,
							};
						}
					}
				}
			}
		}

		// Check weapon pickup slots inside Weapons Room (strongly prefer crosshair alignment)
		for (const p of layout.weaponsRoom.pickups) {
			const tx = p.pos.x - this.pos.x;
			const ty = p.pos.y + 0.16 - this.pos.y;
			const tz = p.pos.z - this.pos.z;
			const dist = Math.hypot(tx, ty, tz);
			if (dist > 3.2) continue;
			const dot = fwd.dot(new THREE.Vector3(tx, ty, tz).normalize());
			if (dot < 0.88) continue;
			const score = (1 - dot) * 4.5 + dist * 0.15;
			if (score < bestScore) {
				bestScore = score;
				best = {
					kind: "weapon-pickup",
					deskKey: null,
					agentId: null,
					roomId: "weapons-room",
					weaponKind: p.kind,
					distance: dist,
				};
			}
		}

		// Check physical work folders sitting on the Boss's walnut desk first
		for (const f of bossFolders) {
			if (f.pickedUp) continue;
			const fp = layout.bossOffice.folderSlots[f.slotIndex % layout.bossOffice.folderSlots.length]!;
			const tx = fp.x - this.pos.x;
			const ty = fp.y - this.pos.y;
			const tz = fp.z - this.pos.z;
			const dist = Math.hypot(tx, ty, tz);
			if (dist > 3.2) continue;
			const dot = fwd.dot(new THREE.Vector3(tx, ty, tz).normalize());
			if (dot < 0.84) continue;
			const score = dist * (1.2 - dot);
			if (score < bestScore) {
				bestScore = score;
				best = {
					kind: "folder",
					deskKey: null,
					agentId: f.agentId,
					roomId: "boss-office",
					distance: dist,
				};
			}
		}

		// Check live moving/standing agents (e.g., inside Boss's Office or sprinting in corridor)
		for (const ap of liveAgentPositions) {
			if (ap.locomotion === "seated") continue;
			const tx = ap.x - this.pos.x;
			const ty = 1.25 - this.pos.y;
			const tz = ap.z - this.pos.z;
			const dist = Math.hypot(tx, ty, tz);
			if (dist > 3.8) continue;
			const dot = fwd.dot(new THREE.Vector3(tx, ty, tz).normalize());
			if (dot < 0.72) continue;
			const score = dist * (1.25 - dot);
			if (score < bestScore) {
				bestScore = score;
				best = {
					kind: "agent",
					deskKey: null,
					agentId: ap.agentId,
					roomId: null,
					distance: dist,
				};
			}
		}

		for (const slot of layout.desksByKey.values()) {
			const tx = slot.seatPos.x - this.pos.x;
			const ty = 1.05 - this.pos.y;
			const tz = slot.seatPos.z - this.pos.z;
			const dist = Math.hypot(tx, ty, tz);
			if (dist > 3.8) continue;
			const dir = new THREE.Vector3(tx, ty, tz).normalize();
			const dot = fwd.dot(dir);
			if (dot < 0.72) continue;
			const score = dist * (1.3 - dot);
			if (score < bestScore) {
				bestScore = score;
				best = {
					kind: slot.agentId ? "agent" : "empty-desk",
					deskKey: slot.key,
					agentId: slot.agentId,
					roomId: slot.roomId,
					distance: dist,
				};
			}
		}
		return best;
	}

	dispose(): void {
		this.clearExitLeanTimer();
		window.removeEventListener("keydown", this.onKeyDown);
		window.removeEventListener("keyup", this.onKeyUp);
		window.removeEventListener("mousemove", this.onMouseMove);
		window.removeEventListener("pointerup", this.onPointerUp);
		window.removeEventListener("blur", this.onBlur);
		this.domElement.removeEventListener("pointerdown", this.onPointerDown);
		document.removeEventListener("pointerlockchange", this.onPointerLock);
		document.removeEventListener("pointerlockerror", this.onPointerLockError);
	}
}
