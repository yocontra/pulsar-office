import { MANTLE, STEP_UP, type SolidWorld } from "./SolidMap.ts";
import { breakerPosition } from "./MainBreaker.ts";
import * as THREE from "three";
import {
	floorSurfaceAt,
	type FloorLayout,
	PLAYER_EYE_HEIGHT,
	PLAYER_RADIUS,
	resolvePlayerCollision, type AABB } from "./FloorLayout.ts";
import type { SpatialAudio } from "./SpatialAudio.ts";
import { HeadMotion, type StepEvent } from "./player/HeadMotion.ts";
import { canSprint, type MoveIntent, stepLocomotion } from "./player/Locomotion.ts";
import { clamp, Spring } from "./player/math.ts";
import { motionComfort, playerMotion } from "./player/motion.ts";
import { raycastLayout } from "./player/raycast.ts";

import type { BossFolderItem } from "../../../src/shared/types.ts";
import type { WeaponKind } from "../../../src/shared/firing.ts";

export interface FocusTarget {
	kind: "agent" | "empty-desk" | "folder" | "weapon-pickup" | "manager-pc" | "breaker" | "none";
	deskKey: string | null;
	agentId: string | null;
	roomId: string | null;
	weaponKind?: WeaponKind;
	distance: number;
}

export interface PlayerStepEvent extends StepEvent {
	surface: "carpet" | "stone" | "tile";
	x: number;
	z: number;
}

const GRAVITY = 14.5;
/** A jump lifts the feet 0.62 m; the hands add the rest onto a table. */
const JUMP_SPEED = Math.sqrt(2 * 14.5 * 0.62);
/** The knees take the same visible load as from the higher jump that the landing was tuned for. */
const LAND_WEIGHT = 1.27;
/** Head height above the eye line that still clears the corridor ceiling. */
const MAX_JUMP = 0.72;
const CROUCH_DROP = 0.62;

export class PlayerController {
	readonly pos = new THREE.Vector3(0, PLAYER_EYE_HEIGHT, 3.4);
	yaw = 0; // 0 faces -Z
	pitch = -0.02;
	private velocity = new THREE.Vector3();
	private keys = new Set<string>();
	private dragging = false;
	/** The finger that turns the view. The other thumb can hold the walk pad. */
	private lookFinger: number | null = null;
	private lastDragX = 0;
	private lastDragY = 0;
	private pointerLocked = false;
	private readonly head = new HeadMotion();
	private readonly crouchSpring = new Spring(13, 1);
	private readonly recoilPitch = new Spring(24, 0.85);
	private readonly recoilYaw = new Spring(24, 0.85);
	private readonly intent: MoveIntent = { forward: 0, right: 0, yaw: 0, sprint: false, crouch: false, grounded: true };
	private readonly body = { x: 0, z: 0, vx: 0, vz: 0 };
	private sprintingNow = false;
	private lastYaw = 0;
	private lastPitch = 0;
	private groundTime = 1;
	/** Every footfall with foot, speed and surface. Audio may replace the built-in footstep by returning true. */
	onStep?: (e: PlayerStepEvent) => boolean | void;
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
	/** Height of the feet over the floor of the building. */
	private verticalOffset = 0;
	/** Height of what the player jumped from. */
	private jumpFrom = 0;
	/** The eye follows a climb a little later than the feet. */
	private climbLag = 0;
	private girth = PLAYER_RADIUS;
	/** The built world, and the people near by; both from the engine. */
	solids: SolidWorld | null = null;
	readonly people: AABB[] = [];
	private verticalVel = 0;
	private grounded = true;

	get isSprinting(): boolean {
		return this.sprintingNow;
	}

	get bobPhase(): number {
		return this.head.step * Math.PI * 2;
	}

	get isCrouching(): boolean {
		return this.intent.crouch;
	}

	getStrafeInput(): number {
		return this.intent.right;
	}

	getVerticalVel(): number {
		return this.verticalVel;
	}

	get isLeaningIn(): boolean {
		return this.leanState !== null && !this.leanState.returning;
	}

	private readonly euler = new THREE.Euler(0, 0, 0, "YXZ");
	private readonly fwd = new THREE.Vector3();
	private readonly upVec = new THREE.Vector3();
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
		this.head.onStep = (e) => this.footfall(e);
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
		if (x !== 0 || y !== 0) this.head.wake();
	}

	get isPointerLocked(): boolean {
		return this.pointerLocked;
	}

	addCameraKick(pitchKick: number, yawKick: number): void {
		this.recoilPitch.kick(pitchKick * motionComfort());
		this.recoilYaw.kick(yawKick * motionComfort());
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

	/** Stand still at a new place: no leftover momentum, bob or recoil. */
	private settleBody(): void {
		this.velocity.set(0, 0, 0);
		this.verticalVel = 0;
		this.verticalOffset = this.climbLag = 0;
		this.grounded = true;
		this.head.rest();
		this.crouchSpring.reset();
		this.recoilPitch.reset();
		this.recoilYaw.reset();
	}

	teleport(x: number, z: number, yaw: number, pitch = -0.02): void {
		this.clearExitLeanTimer();
		this.settleBody();
		this.leanState = null;
		this.savedPose = null;
		this.pos.set(x, PLAYER_EYE_HEIGHT, z);
		this.yaw = yaw;
		this.pitch = pitch;
		this.lastYaw = yaw;
		this.lastPitch = pitch;
		this.applyCamera();
	}

	setExactCamera(pos: THREE.Vector3, lookAt: THREE.Vector3): void {
		this.clearExitLeanTimer();
		this.settleBody();
		this.leanState = null;
		this.savedPose = null;
		this.pos.copy(pos);
		this.camera.position.copy(pos);
		this.camera.lookAt(lookAt);
		const euler = new THREE.Euler().setFromQuaternion(this.camera.quaternion, "YXZ");
		this.yaw = this.lastYaw = euler.y;
		this.pitch = this.lastPitch = euler.x;
	}

	leanToTerminal(termPos: THREE.Vector3, facingYaw: number): void {
		this.clearExitLeanTimer();
		if (!this.savedPose) {
			this.savedPose = { pos: this.pos.clone(), yaw: this.yaw, pitch: this.pitch };
		}
		this.crouchSpring.reset();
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
		this.crouchSpring.reset();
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
		this.head.wake();
	};

	private onKeyUp = (e: KeyboardEvent) => {
		this.keys.delete(e.code);
	};

	private onMouseMove = (e: MouseEvent) => {
		if (!this.enabled || this.leanState) return;
		if (this.pointerLocked || this.dragging) this.head.wake();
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

	/** A touch screen sends no mouse moves while a finger drags. A finger has less room than a mouse, so it turns further. */
	private onTouchMove = (e: PointerEvent) => {
		if (e.pointerId !== this.lookFinger || !this.enabled || this.leanState) return;
		this.head.wake();
		const sens = 0.0055;
		this.yaw -= (e.clientX - this.lastDragX) * sens;
		this.pitch = Math.max(-1.25, Math.min(1.15, this.pitch - (e.clientY - this.lastDragY) * sens));
		this.lastDragX = e.clientX;
		this.lastDragY = e.clientY;
	};
	private onPointerDown = (e: PointerEvent) => {
		this.audio.unlock();
		(document.activeElement as HTMLElement | null)?.blur?.();
		this.domElement.focus({ preventScroll: true });
		if (!this.enabled || e.button !== 0 || this.leanState) return;
		if (e.pointerType === "touch") {
			if (this.lookFinger !== null) return;
			this.lookFinger = e.pointerId;
			this.lastDragX = e.clientX;
			this.lastDragY = e.clientY;
			return;
		}
		if (!this.pointerLocked) {
			this.requestPointerLock();
			this.dragging = true;
			this.lastDragX = e.clientX;
			this.lastDragY = e.clientY;
		}
	};

	private onPointerUp = (e: PointerEvent) => {
		if (e.pointerId === this.lookFinger) this.lookFinger = null;
		if (e.pointerType !== "touch") this.dragging = false;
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
		this.lookFinger = null;
	};

	private bind(): void {
		this.domElement.tabIndex = 0;
		this.domElement.style.outline = "none";
		window.addEventListener("keydown", this.onKeyDown);
		window.addEventListener("keyup", this.onKeyUp);
		window.addEventListener("mousemove", this.onMouseMove);
		window.addEventListener("pointerup", this.onPointerUp);
		window.addEventListener("pointercancel", this.onPointerUp);
		window.addEventListener("pointermove", this.onTouchMove);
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
			this.head.settle(dt);
			this.sprintingNow = false;
			this.lastYaw = this.yaw;
			this.lastPitch = this.pitch;
			Object.assign(playerMotion, { yawRate: 0, pitchRate: 0, velRight: 0, velForward: 0, velUp: 0, speed: 0, gait: this.head.gait, strike: 0, dip: 0, sprinting: false, crouch: 0, layout });
			this.applyCamera();
			if (ls.t >= 1 && ls.returning) {
				this.leanState = null;
			}
			return;
		}

		const i = this.intent;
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
		const mag = Math.max(1, Math.hypot(moveF, moveR));
		i.forward = moveF / mag;
		i.right = moveR / mag;
		i.yaw = this.yaw;
		i.sprint = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
		i.crouch = this.enabled && this.grounded && this.keys.has("KeyZ");
		i.grounded = this.grounded;

		const b = this.body;
		b.x = this.pos.x; b.z = this.pos.z; b.vx = this.velocity.x; b.vz = this.velocity.z;
		const before = -b.vx * Math.sin(this.yaw) - b.vz * Math.cos(this.yaw);
		const step = this.grounded ? STEP_UP : MANTLE;
		// On furniture there is little room: a person there stands narrow. The width comes back slowly, so nothing shoves.
		this.girth += ((this.verticalOffset > 0.3 ? 0.2 : PLAYER_RADIUS) - this.girth) * (1 - Math.exp(-dt * (this.verticalOffset > 0.3 ? 30 : 7)));
		const travelled = stepLocomotion(b, i, dt, this.girth, this.solids?.around(b.x, b.z, this.verticalOffset, step, this.people) ?? layout.colliders);
		const floor = this.solids?.support(b.x, b.z, this.verticalOffset + step) ?? 0;
		this.pos.x = b.x;
		this.pos.z = b.z;
		this.velocity.set(b.vx, 0, b.vz);
		const speed = Math.hypot(b.vx, b.vz);
		this.sprintingNow = canSprint(i) && speed > 1;

		this.recoilPitch.step(0, dt);
		this.recoilYaw.step(0, dt);

		// Jump and fall: exact ballistic arc, then the knees take the rest of the speed.
		this.groundTime += dt;
		if (this.enabled && this.grounded && this.groundTime > 0.09 && this.keys.has("Space")) {
			this.verticalVel = JUMP_SPEED;
			this.jumpFrom = this.verticalOffset;
			this.grounded = false;
			this.head.takeOff();
			this.audio.playJump(floorSurfaceAt(layout, b.x, b.z));
		}
		if (this.grounded && floor > this.verticalOffset) { this.climbLag += floor - this.verticalOffset; this.verticalOffset = floor; }
		else if (this.grounded && floor < this.verticalOffset - 0.02) { this.grounded = false; this.verticalVel = 0; this.jumpFrom = this.verticalOffset; }
		this.climbLag *= Math.exp(-dt * 11);
		if (!this.grounded) {
			this.verticalOffset += this.verticalVel * dt - 0.5 * GRAVITY * dt * dt;
			this.verticalVel -= GRAVITY * dt;
			// The head stays under the ceiling.
			const top = Math.min(this.jumpFrom + MAX_JUMP, layout.corridor.ceilingY - PLAYER_EYE_HEIGHT - 0.16);
			if (this.verticalOffset > top) {
				this.verticalOffset = top;
				if (this.verticalVel > 0) this.verticalVel = 0;
			}
			if (this.verticalOffset <= floor && this.verticalVel <= 0) {
				// Speed at the floor from the energy balance, so it does not depend on where in the frame contact was.
				const impact = Math.sqrt(Math.max(0, this.verticalVel * this.verticalVel + 2 * GRAVITY * (this.verticalOffset - floor)));
				this.climbLag += floor - this.verticalOffset;
				this.verticalOffset = floor;
				this.verticalVel = 0;
				this.grounded = true;
				this.groundTime = 0;
				// Absorbing the fall costs a stride: about a quarter of the speed.
				this.velocity.multiplyScalar(0.74);
				this.head.land(impact * LAND_WEIGHT);
				this.audio.playLand(floorSurfaceAt(layout, b.x, b.z), impact);
			}
		}
		const crouch = this.crouchSpring.step(i.crouch ? 1 : 0, dt);
		this.pos.y = PLAYER_EYE_HEIGHT + this.verticalOffset - this.climbLag - crouch * CROUCH_DROP;

		const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
		const velRight = b.vx * cos - b.vz * sin;
		const yawRate = clamp((this.yaw - this.lastYaw) / dt, -14, 14);
		const pitchRate = clamp((this.pitch - this.lastPitch) / dt, -14, 14);
		this.lastYaw = this.yaw;
		this.lastPitch = this.pitch;
		const comfort = motionComfort();
		this.head.update({
			dt, travelled, speed, velRight, accel: (-b.vx * sin - b.vz * cos - before) / dt, yawRate, sprinting: this.sprintingNow, crouching: i.crouch, grounded: this.grounded, comfort,
		});
		this.applyCamera();

		const m = playerMotion, h = this.head;
		m.yawRate = yawRate; m.pitchRate = pitchRate;
		m.velRight = velRight; m.velForward = -b.vx * sin - b.vz * cos; m.velUp = this.verticalVel;
		m.speed = speed; m.step = h.step; m.gait = h.gait; m.strike = h.strike.x; m.dip = h.knees.x;
		m.breath = h.breath; m.exertion = h.exertion; m.sprinting = this.sprintingNow; m.crouch = crouch;
		m.comfort = comfort; m.layout = layout;
		m.wallDistance = this.handClearance(layout, sin, cos);

		// Sync spatial audio listener to camera
		const fwd = this.fwd.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
		const up = this.upVec.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
		this.audio.updateListener(
			{ x: this.pos.x, y: this.pos.y, z: this.pos.z },
			{ x: fwd.x, y: fwd.y, z: fwd.z },
			{ x: up.x, y: up.y, z: up.z },
		);
	}

	private footfall(e: StepEvent): void {
		const l = playerMotion.layout;
		if (!l) return;
		const surface = floorSurfaceAt(l, this.pos.x, this.pos.z);
		if (this.onStep?.({ ...e, surface, x: this.pos.x, z: this.pos.z })) return;
		if (!e.crouching) this.audio.playFootstep(surface, e.sprinting);
	}

	/** Free space ahead of the hands: straight on and towards the weapon side. */
	private handClearance(layout: FloorLayout, sin: number, cos: number): number {
		const y = this.pos.y - 0.22;
		let near = 9;
		for (const a of [0, 0.32]) {
			const s = Math.sin(a), c = Math.cos(a);
			const hit = raycastLayout(layout, this.pos.x, y, this.pos.z, -sin * c + cos * s, 0, -cos * c - sin * s, 2);
			if (hit && hit.t < near) near = hit.t;
		}
		return near;
	}

	private applyCamera(): void {
		const h = this.head, ahead = h.ahead + playerMotion.lunge;
		this.camera.position.set(
			this.pos.x + Math.cos(this.yaw) * h.right - Math.sin(this.yaw) * ahead,
			this.pos.y + h.up,
			this.pos.z - Math.sin(this.yaw) * h.right - Math.cos(this.yaw) * ahead,
		);
		// Look input is used as it is; everything else is a small offset on top.
		this.euler.set(
			clamp(this.pitch + this.recoilPitch.x + h.pitch, -1.3, 1.2),
			this.yaw + this.recoilYaw.x + h.yaw,
			h.roll,
			"YXZ",
		);
		this.camera.quaternion.setFromEuler(this.euler);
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

		// The lever of the main breaker
		{
			const b = breakerPosition(layout);
			const to = new THREE.Vector3(b.x - 0.2 - this.pos.x, b.y - 0.1 - this.pos.y, b.z - this.pos.z), dist = to.length();
			if (dist <= 2.2 && fwd.dot(to.divideScalar(dist)) > 0.86) {
				bestScore = 0.1;
				best = { kind: "breaker", deskKey: null, agentId: null, roomId: null, distance: dist };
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
		window.removeEventListener("pointercancel", this.onPointerUp);
		window.removeEventListener("pointermove", this.onTouchMove);
		window.removeEventListener("blur", this.onBlur);
		this.domElement.removeEventListener("pointerdown", this.onPointerDown);
		document.removeEventListener("pointerlockchange", this.onPointerLock);
		document.removeEventListener("pointerlockerror", this.onPointerLockError);
	}
}
