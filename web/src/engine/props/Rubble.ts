import type * as Rapier from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import type { AABB } from "../FloorLayout.ts";
import { loadRapier } from "../RagdollPhysics.ts";

/**
 * Large broken pieces: slabs of wall, table tops, ceiling tiles. They have thickness, fall and lie on each other, and stay.
 * All of them are one draw call. A piece that lies still costs nothing until something touches it.
 */

type XYZ = { x: number; y: number; z: number };
/** Colours through the thickness, from the front face to the back face: layers as [part of the thickness, colour]. */
export interface PieceLook { front: number; back: number; layers: ReadonlyArray<readonly [number, number]> }
export interface Piece {
	/** Outline in metres around the centre of the piece, counter-clockwise seen from the front (+z). At most 12 points. */
	outline: ReadonlyArray<readonly [number, number]>;
	thick: number;
	look: PieceLook;
	pos: XYZ;
	quat: THREE.Quaternion;
	vel?: XYZ;
	spin?: XYZ;
	/** kg per cubic metre. */
	density?: number;
	/** Called at each hard landing with the speed in m/s. */
	onLand?: (pos: XYZ, speed: number) => void;
}

const MAX = 420, POINTS = 12, LAYERS = 3;
const VERTS = POINTS * 2 + POINTS * LAYERS * 4, INDEX = (POINTS - 2) * 6 + POINTS * LAYERS * 6;
const STEP = 1 / 60;
const RUBBLE = 0x0001_0007, SOLID = 0x0002_0001, PLAYER = 0x0004_0001;

interface Body { slot: number; geo: number; pos: THREE.Vector3; quat: THREE.Quaternion; vel: THREE.Vector3; spin: THREE.Vector3; half: number; flat: number; still: boolean; body: Rapier.RigidBody | null; piece: Piece; quiet: number }

const _m = new THREE.Matrix4(), _one = new THREE.Vector3(1, 1, 1), _q = new THREE.Quaternion(), _c = new THREE.Color(), _v = new THREE.Vector3();

/** The prism of a piece, always with the same number of vertices so that slots can be used again. */
export function pieceGeometry(p: Pick<Piece, "outline" | "thick" | "look">): THREE.BufferGeometry {
	const pos = new Float32Array(VERTS * 3), nor = new Float32Array(VERTS * 3), col = new Float32Array(VERTS * 3), idx = new Uint16Array(INDEX);
	const n = Math.min(POINTS, p.outline.length), h = p.thick / 2;
	let v = 0, k = 0;
	const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number, c: number, tone = 1) => {
		_c.setHex(c).multiplyScalar(tone);
		pos.set([x, y, z], v * 3); nor.set([nx, ny, nz], v * 3); col.set([_c.r, _c.g, _c.b], v * 3);
		return v++;
	};
	for (const side of [1, -1]) {
		const first = v;
		for (let i = 0; i < n; i++) put(p.outline[i]![0], p.outline[i]![1], h * side, 0, 0, side, side > 0 ? p.look.front : p.look.back);
		for (let i = 1; i + 1 < n; i++) { idx.set(side > 0 ? [first, first + i, first + i + 1] : [first, first + i + 1, first + i], k); k += 3; }
	}
	const layers = p.look.layers.slice(0, LAYERS), total = layers.reduce((s, l) => s + l[0], 0);
	let z1 = h;
	for (const [part, c] of layers) {
		const z0 = z1 - (part / total) * p.thick;
		for (let i = 0; i < n; i++) {
			const a = p.outline[i]!, b = p.outline[(i + 1) % n]!, len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
			const nx = (b[1] - a[1]) / len, ny = -(b[0] - a[0]) / len, tone = 0.86 + 0.14 * Math.abs(Math.sin(i * 12.9 + a[0] * 40));
			const q = put(a[0], a[1], z1, nx, ny, 0, c, tone);
			put(a[0], a[1], z0, nx, ny, 0, c, tone); put(b[0], b[1], z0, nx, ny, 0, c, tone); put(b[0], b[1], z1, nx, ny, 0, c, tone);
			idx.set([q, q + 1, q + 2, q, q + 2, q + 3], k); k += 6;
		}
		z1 = z0;
	}
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
	g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
	g.setAttribute("color", new THREE.BufferAttribute(col, 3));
	g.setIndex(new THREE.BufferAttribute(idx, 1));
	g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Math.max(...p.outline.map(([x, y]) => Math.hypot(x, y, h))));
	g.boundingBox = new THREE.Box3().setFromArray(pos);
	return g;
}

/** An uneven outline inside a w x h rectangle. */
export function brokenOutline(w: number, h: number, rnd: () => number, points = 8): Array<[number, number]> {
	const out: Array<[number, number]> = [];
	for (let i = 0; i < points; i++) {
		const a = ((i + (rnd() - 0.5) * 0.5) / points) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
		const r = (0.84 + rnd() * 0.16) / Math.max(Math.abs(c), Math.abs(s));
		out.push([(c * r * w) / 2, (s * r * h) / 2]);
	}
	return out;
}

export class Rubble {
	readonly group = new THREE.Group();
	readonly material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.93, metalness: 0 });
	private readonly mesh: THREE.BatchedMesh;
	private readonly pieces: Body[] = [];
	private readonly spare: Array<{ slot: number; geo: number }> = [];
	private R: typeof Rapier | null = null;
	private world: Rapier.World | null = null;
	private readonly statics = new Map<AABB, Rapier.Collider>();
	private player: Rapier.RigidBody | null = null;
	private clock = 0;
	private solids: readonly AABB[] = [];
	private disposed = false;

	constructor() {
		this.mesh = new THREE.BatchedMesh(MAX, MAX * VERTS, MAX * INDEX, this.material);
		this.mesh.name = "Rubble";
		this.mesh.frustumCulled = false;
		this.mesh.sortObjects = false;
		this.mesh.castShadow = this.mesh.receiveShadow = true;
		this.mesh.userData.walkThrough = true;
		this.group.add(this.mesh);
		// One piece far below the floor, so that the shader and the buffers are on the GPU before the first blow.
		const g = pieceGeometry({ outline: brokenOutline(0.1, 0.1, () => 0.5), thick: 0.02, look: { front: 0xffffff, back: 0xffffff, layers: [[1, 0xffffff]] } });
		const geo = this.mesh.addGeometry(g), slot = this.mesh.addInstance(geo);
		this.mesh.setMatrixAt(slot, _m.makeTranslation(0, -50, 0));
		this.spare.push({ slot, geo });
		g.dispose();
		void loadRapier().then((R) => {
			if (this.disposed) return;
			this.R = R;
			this.world = new R.World({ x: 0, y: -9.81, z: 0 });
			this.world.timestep = STEP;
			this.world.createCollider(R.ColliderDesc.cuboid(500, 0.5, 500).setTranslation(0, -0.5, 0).setFriction(0.8).setCollisionGroups(SOLID));
			this.player = this.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -20, 0));
			this.world.createCollider(R.ColliderDesc.capsule(0.55, 0.26).setCollisionGroups(PLAYER), this.player);
			this.syncSolids();
			for (const p of this.pieces) if (!p.body) this.embody(p);
		}).catch(() => undefined);
	}

	get count(): number { return this.pieces.length; }
	get moving(): number { return this.pieces.reduce((n, p) => n + (p.still ? 0 : 1), 0); }

	/** What stands. Call again after each change: only the difference is worked on, and what lay on a lost thing falls. */
	setSolids(boxes: readonly AABB[]): void { this.solids = boxes; this.syncSolids(); }

	private syncSolids(): void {
		const { R, world: w } = this;
		if (!R || !w) return;
		const now = new Set(this.solids);
		for (const [b, c] of this.statics) if (!now.has(b)) {
			w.removeCollider(c, true);
			this.statics.delete(b);
			// The library does not wake what only lay on it.
			for (const p of this.pieces) if (p.body && p.pos.x > b.minX - p.half && p.pos.x < b.maxX + p.half && p.pos.z > b.minZ - p.half && p.pos.z < b.maxZ + p.half) { p.body.wakeUp(); p.still = false; }
		}
		for (const b of now) {
			if (this.statics.has(b)) continue;
			const y0 = b.minY ?? 0, y1 = Math.min(b.maxY ?? 3.4, 3.4);
			if (y1 - y0 < 0.01) continue;
			this.statics.set(b, w.createCollider(R.ColliderDesc.cuboid(Math.max(0.01, (b.maxX - b.minX) / 2), (y1 - y0) / 2, Math.max(0.01, (b.maxZ - b.minZ) / 2))
				.setTranslation((b.minX + b.maxX) / 2, (y0 + y1) / 2, (b.minZ + b.maxZ) / 2).setFriction(0.7).setCollisionGroups(SOLID)));
		}
	}

	add(piece: Piece): void {
		// The oldest piece that lies still makes room.
		if (this.pieces.length >= MAX - 1) this.drop(Math.max(0, this.pieces.findIndex((p) => p.still)));
		const g = pieceGeometry(piece), old = this.spare.pop();
		const geo = old ? old.geo : this.mesh.addGeometry(g);
		if (old) this.mesh.setGeometryAt(geo, g);
		const slot = old ? old.slot : this.mesh.addInstance(geo);
		const flat = piece.thick / 2;
		const b: Body = {
			slot, geo, pos: new THREE.Vector3(piece.pos.x, piece.pos.y, piece.pos.z), quat: piece.quat.clone(), half: g.boundingSphere!.radius, flat,
			vel: new THREE.Vector3(piece.vel?.x, piece.vel?.y, piece.vel?.z), spin: new THREE.Vector3(piece.spin?.x, piece.spin?.y, piece.spin?.z), still: false, body: null, piece, quiet: 0,
		};
		g.dispose();
		this.pieces.push(b);
		this.embody(b);
		this.place(b);
	}

	private embody(b: Body): void {
		const { R, world: w } = this;
		if (!R || !w) return;
		const h = b.piece.thick / 2, pts = new Float32Array(b.piece.outline.flatMap(([x, y]) => [x, y, h, x, y, -h]));
		const shape = R.ColliderDesc.convexHull(pts) ?? R.ColliderDesc.cuboid(0.05, 0.05, h);
		b.body = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(b.pos.x, b.pos.y, b.pos.z).setRotation(b.quat)
			.setLinvel(b.vel.x, b.vel.y, b.vel.z).setAngvel(b.spin).setAngularDamping(0.5).setLinearDamping(0.05));
		w.createCollider(shape.setDensity(b.piece.density ?? 700).setFriction(0.75).setRestitution(0.06).setCollisionGroups(RUBBLE), b.body);
		b.still = false;
	}

	/** A blow or a shot near lying pieces throws them. */
	push(at: XYZ, dir: XYZ, radius: number, speed: number): void {
		for (const b of this.pieces) {
			const d = b.pos.distanceTo(at as THREE.Vector3);
			if (d > radius + b.half * 0.6 || !b.body) continue;
			const s = speed * b.body.mass() * Math.max(0.2, 1 - d / (radius + b.half));
			b.body.applyImpulse({ x: dir.x * s, y: (dir.y + 0.3) * s, z: dir.z * s }, true);
			b.still = false;
		}
	}

	private drop(i: number): void {
		const [b] = this.pieces.splice(i, 1);
		if (!b) return;
		if (b.body) this.world?.removeRigidBody(b.body);
		this.mesh.setMatrixAt(b.slot, _m.makeTranslation(0, -50, 0));
		this.spare.push({ slot: b.slot, geo: b.geo });
	}

	private place(b: Body): void { this.mesh.setMatrixAt(b.slot, _m.compose(b.pos, b.quat, _one)); }

	update(dt: number, player?: XYZ): void {
		if (!this.pieces.length) return;
		const w = this.world;
		if (w && player && this.player) {
			// Only a person who is close to a piece can kick it.
			const at = this.player.translation(), near = this.pieces.some((b) => Math.hypot(b.pos.x - player.x, b.pos.z - player.z) < b.half + 0.8);
			if (!near) { if (at.y > -10) this.player.setTranslation({ x: 0, y: -20, z: 0 }, false); }
			else if (at.y < -10) this.player.setTranslation({ x: player.x, y: player.y + 0.86, z: player.z }, false);
			else if (Math.hypot(at.x - player.x, at.z - player.z) > 1e-4) {
				this.player.setNextKinematicTranslation({ x: player.x, y: player.y + 0.86, z: player.z });
				for (const b of this.pieces) if (b.still && b.body && Math.hypot(b.pos.x - player.x, b.pos.z - player.z) < b.half + 0.5) { b.body.wakeUp(); b.still = false; }
			}
		}
		if (!this.pieces.some((b) => !b.still)) {
			// Something under a sleeping piece may have gone.
			if (w) for (const b of this.pieces) if (b.body && !b.body.isSleeping()) b.still = false;
			return;
		}
		this.clock = Math.min(this.clock + dt, STEP * 3);
		while (this.clock >= STEP) {
			this.clock -= STEP;
			if (w) w.step(); else this.simple();
			for (const b of this.pieces) {
				if (!b.body) continue;
				if (b.body.isSleeping()) { if (!b.still) { b.still = true; this.read(b); this.place(b); } continue; }
				b.still = false;
				const v = b.body.linvel(), before = b.vel.length(), after = Math.hypot(v.x, v.y, v.z);
				b.quiet = Math.max(0, b.quiet - STEP);
				if (before - after > 1.6 && b.quiet === 0) { b.quiet = 0.25; b.piece.onLand?.(b.pos, before - after); }
				b.vel.set(v.x, v.y, v.z);
			}
		}
		for (const b of this.pieces) if (!b.still) { if (b.body) this.read(b); this.place(b); }
	}

	private read(b: Body): void { b.pos.copy(b.body!.translation() as THREE.Vector3); b.quat.copy(b.body!.rotation() as THREE.Quaternion); }

	/** Without the library: fall, turn flat, lie. */
	private simple(): void {
		for (const b of this.pieces) {
			if (b.still) continue;
			b.vel.y -= 9.81 * STEP;
			b.pos.addScaledVector(b.vel, STEP);
			_q.setFromUnitVectors(_v.set(0, 0, 1).applyQuaternion(b.quat), new THREE.Vector3(0, 1, 0)).multiply(b.quat);
			const floor = b.flat + 0.002;
			b.quat.slerp(_q, b.pos.y < b.half ? 0.25 : 0.03);
			if (b.pos.y > floor) continue;
			if (b.vel.y < -1.6) b.piece.onLand?.(b.pos, -b.vel.y);
			b.pos.y = floor; b.quat.copy(_q); b.vel.set(0, 0, 0); b.still = true;
		}
	}

	dispose(): void {
		this.disposed = true;
		this.group.removeFromParent();
		this.mesh.dispose();
		this.material.dispose();
		this.world?.free();
		this.world = null;
	}
}
