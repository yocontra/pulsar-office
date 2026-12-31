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
	/** The first hard landing breaks it into these. */
	breaksInto?: (pos: THREE.Vector3, quat: THREE.Quaternion, vel: THREE.Vector3) => Piece[];
	/** Called at each hard landing with the speed in m/s. */
	onLand?: (pos: XYZ, speed: number) => void;
}

const POINTS = 12, LAYERS = 3;
/** How many pieces of one layer and of more layers can lie around. */
const THIN = 1100, THICK = 160, MAX = THIN + THICK;
const vertsOf = (layers: number) => POINTS * 2 + POINTS * layers * 4, indexOf = (layers: number) => (POINTS - 2) * 6 + POINTS * layers * 6;
const STEP = 1 / 60;
const RUBBLE = 0x0001_0007, SOLID = 0x0002_0001, PLAYER = 0x0004_0001;

interface Body { kind: number; slot: number; geo: number; pos: THREE.Vector3; quat: THREE.Quaternion; vel: THREE.Vector3; spin: THREE.Vector3; half: number; flat: number; still: boolean; body: Rapier.RigidBody | null; piece: Piece; quiet: number; tips: number; calm: number; age: number }

const _s = new THREE.Vector3(), _m = new THREE.Matrix4(), _one = new THREE.Vector3(1, 1, 1), _q = new THREE.Quaternion(), _c = new THREE.Color(), _v = new THREE.Vector3();

/** The prism of a piece, always with the same number of vertices so that slots can be used again. */
export function pieceGeometry(p: Pick<Piece, "outline" | "thick" | "look">): THREE.BufferGeometry {
	const size = p.look.layers.length > 1 ? LAYERS : 1, V = vertsOf(size), pos = new Float32Array(V * 3), nor = new Float32Array(V * 3), col = new Float32Array(V * 3), idx = new Uint16Array(indexOf(size));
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

/** A splinter of board: few, uneven corners, longer than wide, never a neat polygon. */
export function shardOutline(size: number, rnd: () => number): Array<[number, number]> {
	const n = 4 + Math.floor(rnd() * 4), long = 1 + rnd() * rnd() * 1.6, turn = rnd() * 6.28, c = Math.cos(turn), s = Math.sin(turn);
	const at = Array.from({ length: n }, () => rnd() + 0.35), sum = at.reduce((p, q) => p + q, 0), pts: Array<[number, number]> = [];
	let a = 0;
	for (const step of at) {
		a += (step / sum) * Math.PI * 2;
		const r = size * 0.5, x = Math.cos(a) * r * long, y = (Math.sin(a) * r) / Math.sqrt(long);
		pts.push([x * c - y * s, x * s + y * c]);
	}
	return pts;
}

/** A rectangle of board with torn sides: straight in the large, uneven in the small. */
export function slabOutline(w: number, h: number, rnd: () => number): Array<[number, number]> {
	const out: Array<[number, number]> = [], j = () => (rnd() - 0.5) * Math.min(w, h) * 0.16;
	for (const [ax, ay, bx, by] of [[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]] as const) {
		for (const t of [0, 0.3 + rnd() * 0.1, 0.66 + rnd() * 0.1]) {
			const inner = t === 0 ? -Math.abs(j()) * 0.5 : j();
			out.push([((ax + (bx - ax) * t) * w) / 2 + (ay === by ? 0 : inner) - (t === 0 ? Math.sign(ax) * Math.abs(inner) : 0), ((ay + (by - ay) * t) * h) / 2 + (ax === bx ? 0 : inner)]);
		}
	}
	return out;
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

const CRUMBS = 1600;
/**
 * Crumbs of plaster and splinters: they fly, bounce once or twice and lie. They do not touch each other, so hundreds of
 * them cost less than one real body. The oldest make room.
 */
class Crumbs {
	readonly mesh: THREE.InstancedMesh;
	private readonly p = new Float32Array(CRUMBS * 3);
	private readonly v = new Float32Array(CRUMBS * 3);
	private readonly s = new Float32Array(CRUMBS);
	private readonly live = new Set<number>();
	private next = 1;
	private readonly c = new THREE.Color();
	private readonly e = new THREE.Euler();

	constructor() {
		const g = new THREE.IcosahedronGeometry(0.5, 0), a = g.attributes.position!;
		for (let i = 0; i < a.count; i++) { const k = Math.sin(a.getX(i) * 12.3 + a.getY(i) * 7.1 + a.getZ(i) * 3.7) * 0.28 + 0.9; a.setXYZ(i, a.getX(i) * k, a.getY(i) * k * 0.55, a.getZ(i) * k * 0.8); }
		g.computeVertexNormals();
		this.mesh = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ roughness: 0.95 }), CRUMBS);
		this.mesh.setColorAt(0, this.c.setHex(0xffffff));
		this.mesh.setMatrixAt(0, _m.makeTranslation(0, -50, 0));
		this.mesh.count = 1;
		this.mesh.frustumCulled = false;
		this.mesh.receiveShadow = true;
		this.mesh.raycast = () => {};
		this.mesh.userData.walkThrough = true;
	}

	add(at: XYZ, dir: XYZ, colors: readonly number[], n: number, speed: number, spread: number): void {
		for (let q = 0; q < n; q++) {
			const i = this.next, k = i * 3;
			this.next = i + 1 >= CRUMBS ? 1 : i + 1;
			this.p.set([at.x + (Math.random() - 0.5) * spread, Math.max(0.02, at.y + (Math.random() - 0.5) * spread), at.z + (Math.random() - 0.5) * spread], k);
			const f = speed * (0.4 + Math.random() * 1.8);
			this.v.set([dir.x * f + (Math.random() - 0.5) * 1.6, dir.y * f + Math.random() * 1.6, dir.z * f + (Math.random() - 0.5) * 1.6], k);
			this.s[i] = 0.008 + 0.034 * Math.random() ** 2.4;
			this.mesh.setColorAt(i, this.c.setHex(colors[Math.floor(Math.random() * colors.length)]!));
			this.mesh.count = Math.max(this.mesh.count, i + 1);
			this.live.add(i);
		}
		this.mesh.instanceColor!.needsUpdate = true;
	}

	update(dt: number, floor: (x: number, z: number, y: number) => number): void {
		if (!this.live.size) return;
		const { p, v } = this;
		for (const i of this.live) {
			const k = i * 3, s = this.s[i]!;
			v[k + 1]! -= 9.81 * dt;
			p[k]! += v[k]! * dt; p[k + 1]! += v[k + 1]! * dt; p[k + 2]! += v[k + 2]! * dt;
			const g = (p[k + 1]! < 1.3 ? floor(p[k]!, p[k + 2]!, p[k + 1]! + 0.12) : 0) + s * 0.2;
			if (p[k + 1]! < g) {
				p[k + 1] = g;
				if (v[k + 1]! > -0.7) this.live.delete(i);
				v[k]! *= 0.45; v[k + 1]! *= -0.28; v[k + 2]! *= 0.45;
			}
			const turn = (p[k]! + p[k + 1]! + p[k + 2]!) * 9;
			_q.setFromEuler(this.e.set(this.live.has(i) ? turn : 0, i * 2.4, this.live.has(i) ? turn * 0.7 : 0));
			this.mesh.setMatrixAt(i, _m.compose(_v.set(p[k]!, p[k + 1]!, p[k + 2]!), _q, _s.setScalar(s)));
		}
		this.mesh.instanceMatrix.needsUpdate = true;
	}

	dispose(): void { this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); this.mesh.dispose(); }
}

export class Rubble {
	private readonly crumbs = new Crumbs();
	/** Height of what stands at a place, not above y. */
	support: (x: number, z: number, y: number) => number = () => 0;
	readonly group = new THREE.Group();
	readonly material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.93, metalness: 0 });
	private readonly mesh: THREE.BatchedMesh;
	private readonly pieces: Body[] = [];
	/** Free places: [thin, thick]. */
	private readonly spare: Array<Array<{ slot: number; geo: number }>> = [[], []];
	private readonly used = [0, 0];
	private readonly eye = { x: 0, z: 0 };
	private R: typeof Rapier | null = null;
	private world: Rapier.World | null = null;
	private readonly statics = new Map<AABB, Rapier.Collider>();
	private player: Rapier.RigidBody | null = null;
	private clock = 0;
	private solids: readonly AABB[] = [];
	private disposed = false;

	constructor() {
		this.mesh = new THREE.BatchedMesh(MAX, THIN * vertsOf(1) + THICK * vertsOf(LAYERS), THIN * indexOf(1) + THICK * indexOf(LAYERS), this.material);
		this.mesh.name = "Rubble";
		this.mesh.frustumCulled = false;
		this.mesh.sortObjects = false;
		this.mesh.castShadow = this.mesh.receiveShadow = true;
		this.mesh.userData.walkThrough = true;
		this.group.add(this.mesh, this.crumbs.mesh);
		// One piece far below the floor, so that the shader and the buffers are on the GPU before the first blow.
		const g = pieceGeometry({ outline: brokenOutline(0.1, 0.1, () => 0.5), thick: 0.02, look: { front: 0xffffff, back: 0xffffff, layers: [[1, 0xffffff]] } });
		const geo = this.mesh.addGeometry(g), slot = this.mesh.addInstance(geo);
		this.mesh.setMatrixAt(slot, _m.makeTranslation(0, -50, 0));
		this.spare[0]!.push({ slot, geo });
		g.dispose();
		void loadRapier().then((R) => {
			if (this.disposed) return;
			this.R = R;
			this.world = new R.World({ x: 0, y: -9.81, z: 0 });
			this.world.timestep = STEP;
			this.world.createCollider(R.ColliderDesc.cuboid(90, 5, 90).setTranslation(0, -5, -30).setFriction(0.8).setCollisionGroups(SOLID));
			this.player = this.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -20, 0));
			this.world.createCollider(R.ColliderDesc.capsule(0.55, 0.26).setCollisionGroups(PLAYER), this.player);
			this.syncSolids();
			// The first steps of the library are slow, so they are done now and not at the first blow.
			const test = this.world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 1.2, 0));
			for (let i = 0; i < 4; i++) this.world.createCollider(R.ColliderDesc.convexHull(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]))!.setCollisionGroups(RUBBLE), test);
			for (let i = 0; i < 30; i++) this.world.step();
			this.world.removeRigidBody(test);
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
			for (const p of this.pieces) if (p.body && p.pos.x > b.minX - p.half && p.pos.x < b.maxX + p.half && p.pos.z > b.minZ - p.half && p.pos.z < b.maxZ + p.half) this.wake(p);
		}
		let fresh = 0;
		for (const b of now) {
			if (this.statics.has(b)) continue;
			const y0 = b.minY ?? 0, y1 = Math.min(b.maxY ?? 3.4, 3.4);
			if (y1 - y0 < 0.01) continue;
			this.statics.set(b, w.createCollider(R.ColliderDesc.cuboid(Math.max(0.01, (b.maxX - b.minX) / 2), (y1 - y0) / 2, Math.max(0.01, (b.maxZ - b.minZ) / 2))
				.setTranslation((b.minX + b.maxX) / 2, (y0 + y1) / 2, (b.minZ + b.maxZ) / 2).setFriction(0.7).setCollisionGroups(SOLID)));
			fresh++;
		}
		// A new floor: sort it into the library's tree now.
		if (fresh > 200 && !this.moving) w.step();
	}

	add(piece: Piece): void {
		const kind = piece.look.layers.length > 1 ? 1 : 0;
		if (this.used[kind]! >= (kind ? THICK : THIN) - 1) this.makeRoom(kind);
		this.used[kind]!++;
		const g = pieceGeometry(piece), old = this.spare[kind]!.pop();
		const geo = old ? old.geo : this.mesh.addGeometry(g);
		if (old) this.mesh.setGeometryAt(geo, g);
		const slot = old ? old.slot : this.mesh.addInstance(geo);
		const flat = piece.thick / 2;
		const b: Body = {
			kind, slot, geo, pos: new THREE.Vector3(piece.pos.x, piece.pos.y, piece.pos.z), quat: piece.quat.clone(), half: g.boundingSphere!.radius, flat,
			vel: new THREE.Vector3(piece.vel?.x, piece.vel?.y, piece.vel?.z), spin: new THREE.Vector3(piece.spin?.x, piece.spin?.y, piece.spin?.z), still: false, body: null, piece, quiet: 0, tips: 0, calm: 0, age: 0,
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

	/** Small debris for the eye only. `spread`: size of the place it comes from. */
	scatter(at: XYZ, dir: XYZ, colors: readonly number[], n: number, speed = 1, spread = 0.2): void { this.crumbs.add(at, dir, colors, n, speed, spread); }

	/** A blow or a shot near lying pieces throws them. */
	push(at: XYZ, dir: XYZ, radius: number, speed: number): void {
		for (const b of this.pieces) {
			const d = b.pos.distanceTo(at as THREE.Vector3);
			if (d > radius + b.half * 0.6 || !b.body) continue;
			const s = speed * b.body.mass() * Math.max(0.2, 1 - d / (radius + b.half));
			this.wake(b);
			b.body.applyImpulse({ x: dir.x * s, y: (dir.y + 0.3) * s, z: dir.z * s }, true);
		}
	}

	/** What lies far from the player goes first, and crumbs before boards. */
	private makeRoom(kind: number): void {
		const mine = (p: Body) => p.kind === kind;
		let i = -1, best = -1;
		for (const [k, p] of this.pieces.entries()) {
			if (!mine(p)) continue;
			const far = Math.hypot(p.pos.x - this.eye.x, p.pos.z - this.eye.z) * (p.half < 0.13 ? 3 : 1) * (p.still ? 1 : 0.2);
			if (far > best) { best = far; i = k; }
		}
		if (i >= 0) this.drop(i);
	}

	private drop(i: number): void {
		const [b] = this.pieces.splice(i, 1);
		if (!b) return;
		if (b.body) this.world?.removeRigidBody(b.body);
		// What lay on it falls.
		if (b.still) for (const p of this.pieces) if (p.pos.y > b.pos.y && p.pos.distanceTo(b.pos) < p.half + b.half) this.wake(p);
		this.mesh.setMatrixAt(b.slot, _m.makeTranslation(0, -50, 0));
		this.used[b.kind]!--;
		this.spare[b.kind]!.push({ slot: b.slot, geo: b.geo });
	}

	private place(b: Body): void { this.mesh.setMatrixAt(b.slot, _m.compose(b.pos, b.quat, _one)); }

	update(dt: number, player?: XYZ): void {
		this.crumbs.update(Math.min(dt, 0.05), this.support);
		if (player) { this.eye.x = player.x; this.eye.z = player.z; }
		if (!this.pieces.length) return;
		const w = this.world;
		if (w && player && this.player) {
			// Only a person who is close to a piece can kick it.
			const at = this.player.translation(), near = this.pieces.some((b) => Math.hypot(b.pos.x - player.x, b.pos.z - player.z) < b.half + 0.8);
			if (!near) { if (at.y > -10) this.player.setTranslation({ x: 0, y: -20, z: 0 }, false); }
			else if (at.y < -10) this.player.setTranslation({ x: player.x, y: player.y + 0.86, z: player.z }, false);
			else if (Math.hypot(at.x - player.x, at.z - player.z) > 1e-4) {
				this.player.setNextKinematicTranslation({ x: player.x, y: player.y + 0.86, z: player.z });
				for (const b of this.pieces) if (b.still && b.body && Math.hypot(b.pos.x - player.x, b.pos.z - player.z) < b.half + 0.5) this.wake(b);
			}
		}
		if (!this.pieces.some((b) => !b.still)) {
			return;
		}
		const split: Body[] = [];
		this.clock = Math.min(this.clock + dt, STEP * 3);
		while (this.clock >= STEP) {
			this.clock -= STEP;
			if (w) w.step(); else this.simple();
			for (const b of this.pieces) {
				if (!b.body) continue;
				if (b.still) continue;
				if (b.body.isSleeping()) { this.rest(b, split); continue; }
				const v = b.body.linvel(), before = b.vel.length(), after = Math.hypot(v.x, v.y, v.z);
				b.quiet = Math.max(0, b.quiet - STEP);
				if (before - after > 1.6 && b.quiet === 0) { b.quiet = 0.25; b.piece.onLand?.(b.pos, before - after); if (b.piece.breaksInto && !split.includes(b)) split.push(b); }
				b.vel.set(v.x, v.y, v.z);
				// In a pile one trembling piece keeps all others awake. What hardly moves for a while is fixed until something disturbs it.
				const turn = b.body.angvel();
				// The longer it trembles, the sooner that counts as lying.
				b.age += STEP;
				const slack = 1 + Math.min(4, b.age * 0.7);
				b.calm = after < 0.11 * slack && Math.hypot(turn.x, turn.y, turn.z) < 0.4 * slack ? b.calm + STEP : 0;
				if (b.calm > 0.5) this.rest(b, split);
			}
		}
		for (const b of this.pieces) if (!b.still) { if (b.body) this.read(b); this.place(b); }
		for (const b of split) {
			const i = this.pieces.indexOf(b), parts = b.piece.breaksInto!(b.pos, b.quat, b.vel);
			if (i >= 0) this.drop(i);
			for (const p of parts) this.add(p);
		}
	}

	/** The piece lies. It costs nothing from now on. */
	private rest(b: Body, split: Body[]): void {
		b.calm = 0;
		// What came down softly breaks now, if it is meant to.
		if (b.piece.breaksInto) { if (!split.includes(b)) split.push(b); return; }
		this.read(b);
		// A thin piece that stands on its edge looks wrong. Unless something holds it, a small push lays it down.
		if (b.tips < 2 && Math.abs(_v.set(0, 0, 1).applyQuaternion(b.quat).y) < 0.45) { b.tips++; b.body!.applyTorqueImpulse(this.across(b), true); return; }
		b.still = true;
		b.vel.set(0, 0, 0);
		this.place(b);
		b.body!.setBodyType(this.R!.RigidBodyType.Fixed, false);
	}

	private wake(b: Body): void {
		if (!b.body || !b.still) return;
		b.body.setBodyType(this.R!.RigidBodyType.Dynamic, true);
		b.still = false;
		b.calm = b.age = 0;
	}

	/** A push around the edge on which the piece stands. */
	private across(b: Body): XYZ {
		const n = new THREE.Vector3(0, 0, 1).applyQuaternion(b.quat), k = b.body!.mass() * b.half * (b.tips % 2 ? 0.9 : -0.9);
		return { x: -n.z * k, y: 0, z: n.x * k };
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
		this.crumbs.dispose();
		this.mesh.dispose();
		this.material.dispose();
		this.world?.free();
		this.world = null;
	}
}
