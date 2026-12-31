/**
 * The large pieces of what broke. They are rigid bodies in the physics world of the ragdolls, so people fall over
 * them. A piece that lies still leaves the simulation and costs nothing. Without the physics library a piece falls
 * on a simple path and ends in the same kind of place.
 */
import type * as Rapier from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import type { PropMaterial } from "../audio/synth.ts";
import type { AABB } from "../FloorLayout.ts";
import { DEBRIS, DEBRIS_FREE, DEBRIS_WALLS, loadRagdollPhysics, sharedWorld, hullShape } from "../RagdollPhysics.ts";

export interface Piece {
	/** Moves the drawable: from the place where it stood to where it is now. */
	place(m: THREE.Matrix4): void;
	/** Middle of the piece where it stood. */
	pivot: THREE.Vector3;
	/** Outer points, from the middle. */
	hull: THREE.Vector3[];
	mass: number;
	material: PropMaterial;
	pos: THREE.Vector3;
	quat: THREE.Quaternion;
	body: Rapier.RigidBody | null;
	/** Speeds for the path without physics. */
	vel: THREE.Vector3;
	spin: THREE.Vector3;
	speed: number;
	age: number;
	lying: boolean;
	/** Fast enough to be heard since the last sound. */
	quietFor: number;
	/** It stands around a wall and falls past it. */
	ghost?: boolean;
	/** It lay still and starts to move again. */
	onMove?: () => void;
	onRest?: () => void;
}
export function makePiece(hull: THREE.Vector3[], box: THREE.Box3, material: PropMaterial, density: number, place: (m: THREE.Matrix4) => void): Piece {
	const pivot = hull.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(Math.max(1, hull.length)), s = box.getSize(new THREE.Vector3());
	return {
		place, pivot, hull: hull.map((p) => p.clone().sub(pivot)), material, mass: THREE.MathUtils.clamp(s.x * s.y * s.z * density, 0.4, 90), pos: pivot.clone(), quat: new THREE.Quaternion(), body: null,
		vel: new THREE.Vector3(), spin: new THREE.Vector3(), speed: 0, age: 0, lying: true, quietFor: 0,
	};
}

/** Bodies that move at one time. The oldest stops where it is when more start. */
const ACTIVE = 64;
/** Still bodies that later debris can land on. */
const RESTING = 140;
const M = new THREE.Matrix4(), T = new THREE.Matrix4(), ONE = new THREE.Vector3(1, 1, 1), P = new THREE.Vector3(), Q = new THREE.Quaternion();

export class Wreckage {
	private readonly active: Piece[] = [];
	private readonly resting: Piece[] = [];
	private readonly walls = new Map<AABB, Rapier.Collider>();
	private clock = 0;
	onImpact: ((pos: THREE.Vector3, speed: number, material: PropMaterial, mass: number) => void) | null = null;
	/** Everything that stands: walls and whole furniture. */
	constructor(private readonly solids: () => readonly AABB[], private readonly step: (clock: number) => void) { void loadRagdollPhysics(); }

	get moving(): number { return this.active.length; }

	draw(p: Piece): void { p.place(M.compose(p.pos, p.quat, ONE).multiply(T.makeTranslation(-p.pivot.x, -p.pivot.y, -p.pivot.z))); }

	launch(p: Piece, vel: THREE.Vector3, spin: THREE.Vector3): void {
		if (!p.lying) { p.vel.add(vel); p.body?.setLinvel(p.vel, true); return; }
		p.onMove?.();
		p.lying = false; p.age = 0; p.speed = vel.length();
		p.vel.copy(vel); p.spin.copy(spin);
		const at = this.resting.indexOf(p);
		if (at >= 0) this.resting.splice(at, 1);
		if (this.active.length >= ACTIVE) this.rest(this.active[0]!);
		if (!this.active.length) this.clock = sharedWorld()?.time ?? 0;
		this.active.push(p);
		const wd = sharedWorld();
		if (!wd) return;
		if (p.body) wd.w.removeRigidBody(p.body);
		const { R, w } = wd, desc = R.RigidBodyDesc.dynamic().setTranslation(p.pos.x, p.pos.y, p.pos.z).setRotation(p.quat).setLinvel(vel.x, vel.y, vel.z).setAngvel(spin).setAngularDamping(0.5).setLinearDamping(0.05).setCcdEnabled(p.mass < 4);
		p.body = w.createRigidBody(desc);
		const flat = new Float32Array(p.hull.length * 3);
		// A little smaller than the piece, so that pieces that stood side by side do not push each other apart.
		p.hull.forEach((q, i) => { flat[i * 3] = shrink(q.x); flat[i * 3 + 1] = shrink(q.y); flat[i * 3 + 2] = shrink(q.z); });
		const shape = hullShape(R, flat);
		w.createCollider(shape.setMass(p.mass).setFriction(0.75).setRestitution(0.05).setCollisionGroups(p.ghost ? DEBRIS_FREE : DEBRIS), p.body);
		this.enclose(p);
	}

	/** The things near a piece that it can hit. */
	private enclose(p: Piece): void {
		const wd = sharedWorld()!;
		for (const b of this.solids()) {
			if (this.walls.has(b) || p.pos.x < b.minX - 2.2 || p.pos.x > b.maxX + 2.2 || p.pos.z < b.minZ - 2.2 || p.pos.z > b.maxZ + 2.2) continue;
			const y0 = b.minY ?? 0, y1 = Math.min(b.maxY ?? 3.2, 3.2);
			if (y1 - y0 < 0.02) continue;
			// A thing that stands inside the box of a neighbour must not be thrown out of it.
			if (p.pos.x > b.minX && p.pos.x < b.maxX && p.pos.z > b.minZ && p.pos.z < b.maxZ && p.pos.y < y1) continue;
			this.walls.set(b, wd.w.createCollider(wd.R.ColliderDesc.cuboid(Math.max(0.01, (b.maxX - b.minX) / 2), (y1 - y0) / 2, Math.max(0.01, (b.maxZ - b.minZ) / 2)).setTranslation((b.minX + b.maxX) / 2, (y0 + y1) / 2, (b.minZ + b.maxZ) / 2).setFriction(0.6).setCollisionGroups(DEBRIS_WALLS)));
		}
	}

	/** Things that stood here are gone: what they held up falls, and nothing bounces off them any more. */
	refresh(gone: THREE.Box3 | null): void {
		const wd = sharedWorld(), now = new Set(this.solids());
		for (const [b, c] of this.walls) if (!now.has(b)) { wd?.w.removeCollider(c, true); this.walls.delete(b); }
		if (this.active.length && wd) for (const p of this.active) this.enclose(p);
		if (!gone) return;
		const box = gone.clone().expandByVector(P.set(0.25, 0, 0.25)); box.min.y = 0.1; box.max.y += 0.9;
		for (const p of [...this.resting]) if (box.containsPoint(p.pos)) this.launch(p, new THREE.Vector3(0, -0.05, 0), new THREE.Vector3());
	}

	/** A wall broke: what leans on it or lies high beside it falls again. */
	lean(wall: THREE.Box3): void {
		const box = wall.clone().expandByVector(P.set(0.7, 0, 0.7)); box.min.y = 0.3;
		for (const p of [...this.resting]) if (box.containsPoint(p.pos)) this.launch(p, new THREE.Vector3(0, -0.05, 0), new THREE.Vector3());
	}

	/** Puts a piece down without a fall. */
	put(p: Piece, pose: readonly number[]): void {
		p.pos.set(pose[0]!, pose[1]!, pose[2]!); p.quat.set(pose[3]!, pose[4]!, pose[5]!, pose[6]!).normalize();
		p.lying = true;
		this.draw(p);
	}

	/** A resting place that needs no simulation: over on its lowest side, on the floor. */
	settleNow(p: Piece, rng: () => number): void {
		let best = Infinity;
		const q = new THREE.Quaternion(), e = new THREE.Euler(), base = p.pos.clone();
		for (const [x, z] of [[0, 0], [1.571, 0], [-1.571, 0], [0, 1.571], [0, -1.571], [0.35, 0], [-0.35, 0], [0, 0.35], [0, -0.35]] as const) {
			q.setFromEuler(e.set(x, 0, z));
			let lo = Infinity;
			for (const h of p.hull) lo = Math.min(lo, P.copy(h).applyQuaternion(q).y);
			if (-lo < best - 0.02) { best = -lo; p.quat.copy(q); }
		}
		p.quat.premultiply(q.setFromAxisAngle(P.set(0, 1, 0), (rng() - 0.5) * 0.5));
		p.pos.set(base.x + (rng() - 0.5) * 0.25, best + 0.002, base.z + (rng() - 0.5) * 0.25);
		p.lying = true;
		this.draw(p);
	}

	private rest(p: Piece): void {
		const i = this.active.indexOf(p);
		if (i >= 0) this.active.splice(i, 1);
		p.lying = true;
		const wd = sharedWorld();
		if (wd && p.body) {
			p.body.setBodyType(wd.R.RigidBodyType.Fixed, false);
			this.resting.push(p);
			if (this.resting.length > RESTING) { const old = this.resting.shift()!; if (old.body) wd.w.removeRigidBody(old.body); old.body = null; }
		}
		p.onRest?.();
		if (this.active.length) return;
		if (wd) for (const c of this.walls.values()) wd.w.removeCollider(c, false);
		this.walls.clear();
	}

	update(dt: number): void {
		if (!this.active.length) return;
		const h = Math.min(dt, 0.033), wd = sharedWorld();
		if (wd) {
			this.clock = Math.max(this.clock + h, wd.time);
			this.step(this.clock);
		}
		for (const p of [...this.active]) {
			p.age += h; p.quietFor -= h;
			if (p.body) {
				const t = p.body.translation(), r = p.body.rotation(), v = p.body.linvel(), was = p.vel.y;
				p.pos.set(t.x, t.y, t.z); p.quat.set(r.x, r.y, r.z, r.w);
				const drop = P.copy(p.vel).sub(v as THREE.Vector3).length();
				p.vel.set(v.x, v.y, v.z);
				if (drop > 1.1 && was < -0.3 && p.quietFor <= 0) { p.quietFor = 0.22; this.onImpact?.(p.pos, drop, p.material, p.mass); }
				this.draw(p);
				if (p.body.isSleeping() || (p.age > 6 && p.vel.lengthSq() < 0.01) || p.age > 12) this.rest(p);
				continue;
			}
			p.vel.y -= 9.81 * h;
			p.pos.addScaledVector(p.vel, h);
			const w = p.spin.length();
			if (w > 1e-3) p.quat.premultiply(Q.setFromAxisAngle(P.copy(p.spin).divideScalar(w), w * h));
			let lo = Infinity;
			for (const q of p.hull) lo = Math.min(lo, P.copy(q).applyQuaternion(p.quat).y);
			if (p.pos.y + lo <= 0) { this.onImpact?.(p.pos, 2.5, p.material, p.mass); this.settleNow(p, () => 0.5); this.rest(p); continue; }
			this.draw(p);
		}
	}

	pose(p: Piece): number[] { return [p.pos.x, p.pos.y, p.pos.z, p.quat.x, p.quat.y, p.quat.z, p.quat.w]; }

	/** Takes a piece out for good. */
	drop(p: Piece): void {
		for (const l of [this.active, this.resting]) { const i = l.indexOf(p); if (i >= 0) l.splice(i, 1); }
		if (p.body) sharedWorld()?.w.removeRigidBody(p.body);
		p.body = null;
	}

	dispose(): void {
		const w = sharedWorld()?.w;
		for (const p of [...this.active, ...this.resting]) { if (p.body) w?.removeRigidBody(p.body); p.body = null; }
		for (const c of this.walls.values()) w?.removeCollider(c, false);
		this.active.length = this.resting.length = 0;
		this.walls.clear();
	}
}
const shrink = (v: number) => v - Math.sign(v) * Math.min(0.008, Math.abs(v) * 0.2);
