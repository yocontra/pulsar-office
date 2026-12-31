/**
 * Persistent small props that the player and the weapons can move. The office starts at rest, so the whole
 * system costs one integer compare per frame until something is touched.
 */
import type { PropMaterial } from "../audio/synth.ts";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { cloneTextureRepeat, type OfficeAssets } from "../AssetLoader.ts";
import type { OccluderBox } from "../gi/GlobalIllumination.ts";
import type { FloorLayout } from "../FloorLayout.ts";
import { Batch, buildPrintAtlas, type DecalKind, decalTexture, lathe, mat, tube, type PrintAtlas } from "./PropKit.ts";
import { planProps, PROP_BODY, seeded, span, TERMINAL_CENTRE, type PlannedProp, type PropKind, type PropPlan } from "./PropPlan.ts";
import { type Body, FIXED_DT, PropSolver, type SurfaceMaterial } from "./PropSolver.ts";

export type { DecalKind } from "./PropKit.ts";
type XYZ = { x: number; y: number; z: number };
export interface PropImpact { pos: XYZ; speed: number; material: SurfaceMaterial; kind: PropKind; broke: boolean; sound?: PropMaterial }
export interface PropRayResult { pos: XYZ; normal: XYZ; material: SurfaceMaterial; prop: PropKind | null; dist: number }
export interface PropState {
	zones: string[];
	bodies: Map<string, { home: [number, number]; t: number[] | null; spilled: boolean }>;
	decals: Array<{ kind: DecalKind; m: number[]; tint: number }>;
	loose: Array<{ kind: LooseKind; t: number[]; tint: number; size?: number }>;
}

/** Draws the terminals; the matrix is the pose of the model origin in the world. */
export interface TerminalRig { setTerminalPose(deskKey: string, pose: THREE.Matrix4): void }

const DECAL_CAP = 128;
const DECALS: readonly DecalKind[] = ["bullet", "dent", "coffee", "punch", "splinter", "crack", "water"];
const LOOSE_CAP = { casing: 96, shard: 420, leaf: 48 } as const;
type LooseKind = keyof typeof LOOSE_CAP;
const isLoose = (k: PropKind): k is LooseKind => k in LOOSE_CAP;
/** Stacks farther than this (m) from a hit keep their pages. */
const STACK_REACH = 1.7;
/** No single hit moves a prop faster than this (m/s); a sheet of paper would leave the building. */
const MAX_KICK = 8.5;
const PLAYER_R = 0.3;
/** Mass (kg) above which a shake moves a prop less than its neighbours. */
const SHAKE_MASS = 3;
/** How far (m) the cables let a terminal slide. */
const CABLE = 0.11;
/** Somebody straightens a terminal this long (s) after it stopped, when the player is not near. */
const TIDY_AFTER = 20;
const TIDY_DISTANCE = 6;
const FLAT = new Set<PropKind>(["paper", "pen", "casing", "shard", "leaf"]);

export class PropPhysics {
	readonly group = new THREE.Group();
	readonly solver: PropSolver;
	/** Assign to hear props. Called for contacts faster than 0.4 m/s, at most 14 times a second per prop. */
	onImpact: ((e: PropImpact) => void) | null = null;
	private readonly meshes = new Map<PropKind, THREE.InstancedMesh[]>();
	private readonly coffee: THREE.InstancedMesh;
	private readonly rigs: TerminalRig[] = [];
	private readonly contact: { round: THREE.InstancedMesh; box: THREE.InstancedMesh };
	private readonly fixedContacts: Array<{ x: number; z: number; mesh: THREE.InstancedMesh; slot: number }> = [];
	private readonly contactOf = new Map<Body, { mesh: THREE.InstancedMesh; slot: number; k: number }>();
	private tidyIn = 1;
	private readonly movedAt = new Map<Body, number>();
	private readonly byKind = new Map<PropKind, Body[]>();
	private readonly planned = new Map<string, PlannedProp>();
	private readonly spilled = new Set<Body>();
	private readonly decals = new Map<DecalKind, { mesh: THREE.InstancedMesh; next: number; tints: number[] }>();
	private readonly cursor = { casing: 0, shard: 0, leaf: 0 };
	private readonly stacks: PropPlan["stacks"];
	/** How much each sheet is bent now: 1 in the air, almost 0 at rest. */
	private readonly bend = new Map<Body, number>();
	private readonly looseTint = new Map<Body, number>();
	/** Size of each shard: a chip of plaster is much smaller than a piece of a pot. */
	private readonly grain = new Map<Body, number>();
	/** Things that fall now. Each returns false when it lies still. */
	private readonly moving = new Set<(dt: number) => boolean>();
	private readonly disposables: Array<{ dispose: () => void }> = [];
	private readonly moved: Body[] = [];
	private readonly rng = seeded("prop-physics");
	private readonly zones: string[];
	private acc = 0;
	private readonly m = new THREE.Matrix4();
	private readonly m2 = new THREE.Matrix4();
	private readonly mc = new THREE.Matrix4();
	private readonly q = new THREE.Quaternion();
	private readonly q2 = new THREE.Quaternion();
	private readonly p = new THREE.Vector3();
	private readonly size = new THREE.Vector3();
	private readonly one = new THREE.Vector3(1, 1, 1);
	private readonly tint = new THREE.Color();

	constructor(layout: FloorLayout, assets: OfficeAssets, atlas: PrintAtlas, plan: PropPlan = planProps(layout)) {
		this.group.name = "PropPhysics";
		this.solver = new PropSolver(plan.statics, plan.floorAt);
		this.zones = zoneKeys(layout);
		this.stacks = plan.stacks;
		for (const p of plan.props) {
			const b = this.solver.add({ type: p.kind, ...PROP_BODY[p.kind], x: p.x, y: p.y, z: p.z, quat: poseQuat(p), asleep: true });
			b.key = p.key;
			this.enlist(b, p.kind);
			this.planned.set(p.key, p);
		}
		this.buildMeshes(assets, atlas);
		const nMug = this.byKind.get("mug")?.length ?? 0;
		this.coffee = this.instanced(coffeeGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.08 }), nMug, "PropCoffee", false);
		this.contact = this.buildContacts(plan.contacts);
		for (const [kind, list] of this.byKind) for (const b of list) {
			const p = this.planned.get(b.key)!;
			if (kind !== "terminal") this.setTint(kind, b.slot, p.tint);
			this.writeMatrix(b, 1);
			if (kind === "mug" && (this.rng() < 0.2 || p.y > 1.5)) { this.spilled.add(b); this.hideCoffee(b); } // an empty mug
		}
		for (const kind of DECALS) {
			const tex = decalTexture(kind);
			const material = new THREE.MeshStandardMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, roughness: kind === "coffee" ? 0.35 : kind === "water" ? 0.04 : kind === "crack" ? 0.25 : 0.9 });
			const mesh = this.instanced(new THREE.PlaneGeometry(1, 1), material, DECAL_CAP, `PropDecal_${kind}`, false);
			// Drawn from the start with no instances, so that its shader is ready before the first hit.
			for (let i = 0; i < DECAL_CAP; i++) mesh.setColorAt(i, this.tint.setHex(0xffffff));
			mesh.count = 0; mesh.renderOrder = 1;
			this.disposables.push(tex);
			this.decals.set(kind, { mesh, next: 0, tints: [] });
		}
		this.solver.onImpact = (b, speed, material) => this.onImpact?.({ pos: { x: b.x, y: b.y, z: b.z }, speed, material, kind: b.type as PropKind, broke: false });
		this.solver.onBreak = (b) => this.shatter(b);
	}

	/** Boxes of everything thick enough to darken what it stands on. Thin things such as paper and pens are left out. */
	*occluders(): Iterable<OccluderBox> {
		for (const b of this.solver.bodies) {
			if (!b.alive || b.hy < 0.012 || b.radius < 0.045) continue;
			const upright = Math.abs(b.r[4]!) > 0.9;
			if (b.type === "stool" && upright) {
				yield [b.x, b.y + b.hy - 0.03, b.z, b.hx * 0.9, 0.03, b.hz * 0.9];
				yield [b.x, b.y - b.hy + 0.015, b.z, b.hx * 0.8, 0.012, b.hz * 0.8];
				continue;
			}
			const r = b.r;
			const half = (i: number) => Math.abs(r[i]!) * b.hx + Math.abs(r[i + 1]!) * b.hy + Math.abs(r[i + 2]!) * b.hz;
			// The shader leaves points on the box lit, with a margin of 8 % and 6 mm. The box is that much shorter, or else
			// the support counts as a part of the item and shows as a lit square around it.
			const fit = b.shape === "cylinder" && upright ? 0.9 / (Math.abs(r[0]!) + Math.abs(r[2]!)) : 1;
			yield [b.x, b.y, b.z, half(0) * fit, Math.max(0.002, (half(3) - 0.0075) / 1.08), half(6) * fit];
		}
	}

	/** Number of bodies that are simulated now. */
	get awake(): number { return this.solver.awakeCount; }

	/** Attach a system that draws terminals. It gets the pose of every terminal that is not at home. */
	drive(rig: TerminalRig): void {
		this.rigs.push(rig);
		for (const b of this.byKind.get("terminal") ?? []) if (this.away(b) > 1e-4) this.writeMatrix(b, 1);
	}

	/** Runs `step` each frame until it returns false. */
	animate(step: (dt: number) => boolean): void { this.moving.add(step); }

	/** A piece of furniture broke: nothing rests on it any more, and what stood on it falls. */
	freeSupport(box: THREE.Box3): void {
		this.solver.freeStatics(box.min.x, box.max.x, box.min.y, box.max.y, box.min.z, box.max.z);
		for (const b of this.solver.bodies) {
			if (!b.alive || b.x < box.min.x || b.x > box.max.x || b.z < box.min.z || b.z > box.max.z || b.y < box.min.y || b.y > box.max.y + 0.6) continue;
			this.solver.wake(b);
			if (b.type === "terminal") this.homeless.add(b);
		}
		this.clearContact(box);
	}
	/** Terminals without a desk: nobody puts them back. */
	private readonly homeless = new Set<Body>();

	/** Height of the first fixed surface under a point. */
	supportBelow(x: number, y: number, z: number): number {
		return this.solver.raycast(x, y, z, 0, -1, 0, y + 0.05, 0, true)?.y ?? 0;
	}

	/** Free way (m) from a point along the floor plan, at most `max`. */
	room(x: number, y: number, z: number, dx: number, dz: number, max: number): number {
		return this.solver.raycast(x, y, z, dx, 0, dz, max, 0, true)?.dist ?? max;
	}

	update(dt: number, playerPos: XYZ, playerVel: XYZ): void {
		if (this.moving.size) for (const step of this.moving) if (!step(Math.min(dt, 0.05))) this.moving.delete(step);
		this.bump(playerPos, playerVel);
		this.tidyIn -= dt;
		if (this.tidyIn <= 0) { this.tidyIn = 1; this.tidy(playerPos); }
		if (this.solver.awakeCount === 0 && this.moved.length === 0) { this.acc = 0; return; }
		// More than four steps would let a slow frame make the next one slower.
		this.acc = Math.min(this.acc + dt, FIXED_DT * 4.99);
		while (this.acc >= FIXED_DT) {
			this.acc -= FIXED_DT;
			this.solver.step();
		}
		const alpha = this.acc / FIXED_DT;
		const moved = this.moved;
		for (const b of moved) this.writeMatrix(b, 1);
		moved.length = 0;
		if (this.solver.awakeCount === 0) return;
		for (const b of this.solver.bodies) {
			if (!b.awake) continue;
			if (b.type === "mug" && !this.spilled.has(b) && b.r[4]! < 0.45) this.spill(b);
			this.writeMatrix(b, alpha);
			moved.push(b); // one more write after it sleeps, at the exact rest pose
		}
	}

	/** Push props along a ray. A thin ray (bullet) hits the first thing; a wide one (bat, saw) sweeps all in reach. */
	applyImpulseRay(origin: XYZ, dir: XYZ, maxDist: number, strength: number, radius = 0.02): PropRayResult | null {
		const s = this.solver;
		const hit = s.raycast(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, maxDist, Math.min(radius, 0.012));
		if (radius <= 0.05) {
			if (hit?.body) this.strike(hit.body, dir, strength, hit.x, hit.y, hit.z, true);
		} else {
			for (const b of [...s.bodies]) {
				if (!b.alive) continue;
				const cx = b.x - origin.x, cy = b.y - origin.y, cz = b.z - origin.z;
				const t = Math.max(0, Math.min(maxDist, cx * dir.x + cy * dir.y + cz * dir.z));
				const ox = cx - dir.x * t, oy = cy - dir.y * t, oz = cz - dir.z * t;
				const d = Math.hypot(ox, oy, oz) - b.radius;
				if (d > radius || !this.sees(origin, b)) continue;
				const k = 1 - 0.6 * Math.max(0, d / radius);
				const jitter = 0.35 * (this.rng() - 0.5);
				const v = { x: dir.x + dir.z * jitter, y: Math.max(dir.y, -0.1) + 0.28, z: dir.z - dir.x * jitter };
				this.strike(b, v, strength * k, b.x - dir.x * b.hx * 0.6, b.y + b.hy * 0.4, b.z - dir.z * b.hx * 0.6, false);
			}
		}
		if (!hit) return null;
		return { pos: { x: hit.x, y: hit.y, z: hit.z }, normal: { x: hit.nx, y: hit.ny, z: hit.nz }, material: hit.material, prop: (hit.body?.type as PropKind) ?? null, dist: hit.dist };
	}

	/**
	 * Shake everything within `radius` of a hit. `strength` is the speed (m/s) that a light item gets at the centre;
	 * a terminal gets about half of it. A person who is struck beside a desk: 0.8 gun, 2 bat, 3 heavy bat, radius 1.2.
	 */
	applyRadialImpulse(pos: XYZ, strength: number, radius: number): void {
		// A hit on the legs still shakes the desk above it.
		const over = { x: pos.x, y: Math.max(pos.y, 1), z: pos.z };
		for (const b of [...this.solver.bodies]) {
			if (!b.alive) continue;
			const dx = b.x - pos.x, dy = b.y - pos.y, dz = b.z - pos.z;
			const flat = Math.hypot(dx, dz);
			const d = Math.hypot(flat, Math.max(0, Math.abs(dy) - 0.6));
			if (d > radius || !(this.sees(pos, b) || this.sees(over, b))) continue;
			const k = 1 - (d / radius) ** 2;
			const speed = Math.min(MAX_KICK, strength * k * span(this.rng, 0.8, 1.15) * Math.sqrt(Math.min(1, SHAKE_MASS / b.mass)));
			const l = 1 / Math.max(flat, 0.05), lift = b.mass > SHAKE_MASS ? 0.12 : 0.4;
			this.strike(b, { x: dx * l, y: lift, z: dz * l }, speed * b.mass * Math.hypot(Math.min(1, flat * l), lift), b.x, b.y + b.hy * 0.25, b.z, false);
		}
	}

	/** Eject a real casing that stays where it lands. */
	spawnCasing(pos: XYZ, vel: XYZ): void {
		const b = this.loose("casing", pos, 0xffffff);
		b.vx = vel.x; b.vy = vel.y; b.vz = vel.z;
		b.wx = 14; b.wy = 9; b.wz = 17;
	}

	/** Throw pages from the paper stack nearest to a hit, away from it. No stack near: no paper. */
	scatterPages(hit: XYZ, count: number): void {
		let from: PropPlan["stacks"][number] | null = null, near = STACK_REACH;
		for (const s of this.stacks) {
			const d = Math.hypot(s.x - hit.x, s.z - hit.z);
			if (d < near && this.clear(hit, s.x, s.y + s.h + 0.06, s.z)) { near = d; from = s; }
		}
		if (!from) return;
		const l = 1 / Math.max(near, 0.05), ax = (from.x - hit.x) * l, az = (from.z - hit.z) * l;
		for (let i = 0; i < count; i++) {
			const b = this.loose("leaf", { x: from.x, y: from.y + from.h + 0.012 + i * 0.006, z: from.z }, i % 4 === 3 ? 0xf6f1df : 0xffffff);
			const out = span(this.rng, 0.7, 2.1), turn = span(this.rng, -0.95, 0.95), c = Math.cos(turn), s = Math.sin(turn);
			b.vx = (ax * c - az * s) * out; b.vz = (az * c + ax * s) * out; b.vy = span(this.rng, 0.9, 2.3);
			b.wx = span(this.rng, -9, 9); b.wy = span(this.rng, -5, 5); b.wz = span(this.rng, -9, 9);
		}
	}

	private clear(o: XYZ, x: number, y: number, z: number): boolean {
		const dx = x - o.x, dy = y - o.y, dz = z - o.z, d = Math.hypot(dx, dy, dz);
		if (d < 0.05) return true;
		const h = this.solver.raycast(o.x, o.y, o.z, dx / d, dy / d, dz / d, d, 0, true);
		return !h || h.dist > d - 0.12;
	}

	addDecal(pos: XYZ, normal: XYZ, kind: DecalKind, size?: number, tint = 0xffffff): void {
		const s = size ?? (kind === "bullet" ? 0.075 : kind === "dent" ? 0.15 : 0.3) * span(this.rng, 0.85, 1.15);
		this.q.setFromUnitVectors(this.p.set(0, 0, 1), new THREE.Vector3(normal.x, normal.y, normal.z).normalize());
		this.q.multiply(this.q2.setFromAxisAngle(this.p.set(0, 0, 1), this.rng() * Math.PI * 2));
		this.m.compose(new THREE.Vector3(pos.x + normal.x * 0.0015, pos.y + normal.y * 0.0015, pos.z + normal.z * 0.0015), this.q, new THREE.Vector3(s, s, 1));
		this.putDecal(kind, this.m, tint);
	}

	/** The walls as they stand now. */
	setWalls(walls: ReadonlyArray<{ cx: number; cz: number; width: number; depth: number; height: number; baseY?: number }>): void {
		this.solver.setWalls(walls.map((w) => ({
			minX: w.cx - w.width / 2, maxX: w.cx + w.width / 2, minZ: w.cz - w.depth / 2, maxZ: w.cz + w.depth / 2, minY: w.baseY ?? 0, maxY: (w.baseY ?? 0) + w.height, material: "plaster" as const, wall: true,
		})));
	}

	/** Takes away the marks on a thing that moves or goes. */
	clearDecals(box: THREE.Box3): void {
		for (const { mesh } of this.decals.values()) for (let i = 0; i < mesh.count; i++) {
			mesh.getMatrixAt(i, this.m);
			if (!box.containsPoint(this.p.setFromMatrixPosition(this.m)) || this.m.elements[0] === 0) continue;
			mesh.setMatrixAt(i, this.m.makeScale(0, 0, 0));
			mesh.instanceMatrix.needsUpdate = true;
		}
	}

	/** Small debris that a hit throws back from a surface. */
	chips(pos: XYZ, normal: XYZ, colors: readonly number[], n: number, size = 0.3, speed = 1): void {
		for (let i = 0; i < n; i++) {
			const b = this.loose("shard", { x: pos.x + normal.x * 0.02, y: Math.max(0.012, pos.y + normal.y * 0.02), z: pos.z + normal.z * 0.02 }, colors[i % colors.length]!, size * span(this.rng, 0.6, 1.5));
			const out = span(this.rng, 0.5, 2.2) * speed;
			b.vx = normal.x * out + (this.rng() - 0.5) * 1.5 * speed; b.vz = normal.z * out + (this.rng() - 0.5) * 1.5 * speed; b.vy = normal.y * out + (this.rng() - 0.25) * 1.3 * speed;
			b.wx = (this.rng() - 0.5) * 40; b.wy = (this.rng() - 0.5) * 40; b.wz = (this.rng() - 0.5) * 40;
		}
	}

	/** Loose pages from a folder that was hit. */
	throwPages(at: XYZ, dir: XYZ, n: number): void {
		for (let i = 0; i < n; i++) {
			const b = this.loose("leaf", { x: at.x, y: at.y + 0.02 + i * 0.006, z: at.z }, i % 3 ? 0xffffff : 0xf6f1df);
			b.vx = dir.x * span(this.rng, 0.3, 1.8) + (this.rng() - 0.5); b.vz = dir.z * span(this.rng, 0.3, 1.8) + (this.rng() - 0.5); b.vy = span(this.rng, 0.9, 2.2);
			b.wx = span(this.rng, -9, 9); b.wy = span(this.rng, -5, 5); b.wz = span(this.rng, -9, 9);
		}
	}

	exportState(): PropState {
		const bodies: PropState["bodies"] = new Map();
		const loose: PropState["loose"] = [];
		for (const b of this.solver.bodies) {
			const t = b.alive ? [b.x, b.y, b.z, b.qx, b.qy, b.qz, b.qw] : null;
			const home = this.planned.get(b.key);
			if (home) bodies.set(b.key, { home: [home.x, home.z], t, spilled: this.spilled.has(b) });
			else if (t) loose.push({ kind: b.type as LooseKind, t, tint: this.looseTint.get(b) ?? 0xffffff, size: this.grain.get(b) });
		}
		const decals: PropState["decals"] = [];
		for (const [kind, d] of this.decals) for (let i = 0; i < d.mesh.count; i++) { d.mesh.getMatrixAt(i, this.m); decals.push({ kind, m: this.m.toArray(), tint: d.tints[i]! }); }
		return { zones: this.zones, bodies, decals, loose };
	}

	/** Carry the mess over a floor rebuild, but only in rooms that did not move. */
	restoreState(s: PropState): void {
		for (const b of [...this.solver.bodies]) {
			const old = s.bodies.get(b.key), home = this.planned.get(b.key);
			if (!old || !home || Math.hypot(old.home[0] - home.x, old.home[1] - home.z) > 0.01) continue;
			if (old.spilled && b.type === "mug") { this.spilled.add(b); this.hideCoffee(b); }
			if (old.t) this.place(b, old.t);
			else { this.solver.remove(b); this.hide(b); }
		}
		const keep = new Set(s.zones.filter((z) => this.zones.includes(z)));
		const known = (x: number, z: number) => {
			for (const k of keep) { const [a, b, c, d] = k.split(",").map(Number) as [number, number, number, number]; if (x > a - 0.1 && x < b + 0.1 && z > c - 0.1 && z < d + 0.1) return true; }
			return false;
		};
		for (const d of s.decals) if (known(d.m[12]!, d.m[14]!)) this.putDecal(d.kind, this.m.fromArray(d.m), d.tint);
		for (const l of s.loose) if (known(l.t[0]!, l.t[2]!)) this.place(this.loose(l.kind, { x: l.t[0]!, y: l.t[1]!, z: l.t[2]! }, l.tint, l.size), l.t);
	}

	dispose(): void {
		for (const d of this.disposables) d.dispose();
		this.group.clear();
	}

	private place(b: Body, t: number[]): void {
		[b.x, b.y, b.z, b.qx, b.qy, b.qz, b.qw] = t as [number, number, number, number, number, number, number];
		b.refresh(); b.savePrevious();
		if (b.awake) { b.awake = false; this.solver.awakeCount--; }
		this.writeMatrix(b, 1);
	}

	/** The player is a moving upright cylinder: it shoves props aside, and a run lifts loose paper. */
	private bump(p: XYZ, v: XYZ): void {
		const speed = Math.hypot(v.x, v.z);
		if (speed < 0.05) return;
		for (const b of this.solver.bodies) {
			const dx = b.x - p.x;
			if (b.type === "terminal") continue;
			if (dx > 0.7 || dx < -0.7) continue;
			const dz = b.z - p.z;
			if (dz > 0.7 || dz < -0.7 || !b.alive || b.y > 1.75) continue;
			const d = Math.hypot(dx, dz) || 1e-4;
			const r = b.shape === "cylinder" && b.r[4]! > 0.7 ? b.hx : Math.min(b.radius, 0.12);
			if (d > PLAYER_R + r) continue;
			const nx = dx / d, nz = dz / d;
			if (b.shape === "sheet") {
				if (speed < 2.4 || b.vy > 0.2) continue;
				this.solver.wake(b);
				b.vx += v.x * 0.22; b.vz += v.z * 0.22; b.vy += 0.55;
				b.wx += (this.rng() - 0.5) * 5; b.wz += (this.rng() - 0.5) * 5;
				continue;
			}
			const closing = (v.x - b.vx) * nx + (v.z - b.vz) * nz;
			if (closing <= 0.02) continue;
			this.solver.wake(b);
			const j = b.mass * closing * 1.08;
			b.impulseAt(nx * j, j * (b.y < 0.1 ? 0.12 : 0), nz * j, b.x - nx * r, Math.min(b.y + b.hy * 0.3, 0.3), b.z - nz * r);
			if (closing > 1.4 && b.impactCooldown <= 0) {
				b.impactCooldown = 0.2;
				this.onImpact?.({ pos: { x: b.x, y: b.y, z: b.z }, speed: closing, material: "plastic", kind: b.type as PropKind, broke: false });
			}
		}
	}

	private sees(o: XYZ, b: Body): boolean {
		const dx = b.x - o.x, dy = b.y - o.y, dz = b.z - o.z;
		const d = Math.hypot(dx, dy, dz);
		if (d < 0.05) return true;
		const h = this.solver.raycast(o.x, o.y, o.z, dx / d, dy / d, dz / d, d);
		return !h || h.body !== null || h.dist > d - b.radius - 0.02;
	}

	private strike(b: Body, dir: XYZ, strength: number, x: number, y: number, z: number, bullet: boolean): void {
		this.solver.wake(b);
		const l = 1 / (Math.hypot(dir.x, dir.y, dir.z) || 1);
		const j = Math.min(strength, b.mass * MAX_KICK, b.type === "terminal" && !this.homeless.has(b) ? b.mass * this.slack(b, dir) : Infinity) * l;
		b.impulseAt(dir.x * j, dir.y * j, dir.z * j, x, y, z);
		if (b.type === "mug" && (bullet || (j / l) * b.invMass > 6.5)) this.shatter(b);
		if (b.type === "phone" && b.alive && (bullet || strength > 1.8)) this.wreckPhone(b, dir);
	}

	/** The cables hold a terminal: the largest speed along `dir` that friction still stops within CABLE metres from home. */
	private slack(b: Body, dir: XYZ): number {
		const home = this.planned.get(b.key);
		const flat = Math.hypot(dir.x, dir.z);
		if (!home || flat < 1e-4) return MAX_KICK;
		const ux = dir.x / flat, uz = dir.z / flat, ox = b.x - home.x, oz = b.z - home.z;
		const along = ox * ux + oz * uz, side2 = Math.max(0, ox * ox + oz * oz - along * along);
		const left = Math.sqrt(Math.max(0, CABLE * CABLE - side2)) - along;
		return Math.max(0, Math.sqrt(2 * b.friction * 9.81 * Math.max(0, left)) - Math.max(0, b.vx * ux + b.vz * uz));
	}

	private spill(b: Body): void {
		this.spilled.add(b);
		this.hideCoffee(b);
		this.stainBelow(b, 0.26);
	}

	private stainBelow(b: Body, size: number): void {
		const h = this.solver.raycast(b.x, b.y + 0.02, b.z, 0, -1, 0, 1.4, 0, true);
		if (h) this.addDecal(h, { x: h.nx, y: h.ny, z: h.nz }, "coffee", size);
	}

	private wreckPhone(b: Body, dir: XYZ): void {
		const tint = this.planned.get(b.key)?.tint ?? 0xd8d2c0, r = b.r;
		const half = [0, 3, 6].map((i) => Math.abs(r[i]!) * b.hx + Math.abs(r[i + 1]!) * b.hy + Math.abs(r[i + 2]!) * b.hz) as [number, number, number];
		const box = new THREE.Box3(new THREE.Vector3(b.x - half[0], b.y - half[1], b.z - half[2]), new THREE.Vector3(b.x + half[0], b.y + half[1], b.z + half[2]));
		this.solver.remove(b);
		this.hide(b);
		this.burst(box, [tint, tint, 0x3a3a38, 0xf3efe2, 0x8a8678], dir, "plastic");
	}

	private shatter(b: Body): void {
		if (!b.alive) return;
		const full = !this.spilled.has(b);
		if (full) this.stainBelow(b, 0.36);
		this.spilled.add(b);
		this.hideCoffee(b);
		this.solver.remove(b);
		this.hide(b);
		const tint = this.planned.get(b.key)?.tint ?? 0xffffff;
		for (let i = 0; i < 10; i++) {
			const a = (i / 10) * Math.PI * 2 + this.rng();
			const c = Math.cos(a), s = Math.sin(a);
			const shard = this.loose("shard", { x: b.x + c * 0.03, y: Math.max(b.y, 0.02) + (this.rng() - 0.3) * 0.04, z: b.z + s * 0.03 }, tint);
			const out = span(this.rng, 0.35, 1.5);
			shard.vx = b.vx * 0.45 + c * out; shard.vz = b.vz * 0.45 + s * out; shard.vy = Math.abs(b.vy) * 0.2 + this.rng() * 1.1;
			shard.wx = (this.rng() - 0.5) * 34; shard.wy = (this.rng() - 0.5) * 34; shard.wz = (this.rng() - 0.5) * 34;
		}
		this.onImpact?.({ pos: { x: b.x, y: b.y, z: b.z }, speed: Math.max(3, b.impact), material: "stone", kind: "mug", broke: true });
	}

	/** Throw the pieces of a thing that just broke. `push` is the direction of the blow. */
	burst(box: THREE.Box3, colors: readonly number[], push: XYZ, sound: PropMaterial, wet = false): void {
		this.clearContact(box);
		this.clearDecals(box);
		const s = box.getSize(new THREE.Vector3()), area = s.x * s.y + s.y * s.z + s.x * s.z, n = Math.min(34, 6 + Math.round(area * 90)), size = Math.min(2.2, 0.75 + area * 1.6);
		for (let i = 0; i < n; i++) {
			const at = { x: box.min.x + s.x * this.rng(), y: box.min.y + 0.01 + s.y * this.rng(), z: box.min.z + s.z * this.rng() };
			const b = this.loose("shard", at, colors[Math.floor(this.rng() * colors.length)] ?? 0xffffff, size);
			b.vx = push.x * span(this.rng, 0.4, 2.4) + (this.rng() - 0.5) * 2.2;
			b.vz = push.z * span(this.rng, 0.4, 2.4) + (this.rng() - 0.5) * 2.2;
			b.vy = 0.4 + this.rng() * 1.9;
			b.wx = (this.rng() - 0.5) * 34; b.wy = (this.rng() - 0.5) * 34; b.wz = (this.rng() - 0.5) * 34;
		}
		if (wet) {
			const h = this.solver.raycast((box.min.x + box.max.x) / 2, box.min.y + 0.03, (box.min.z + box.max.z) / 2, 0, -1, 0, 1.4, 0, true);
			if (h) this.addDecal(h, { x: h.nx, y: h.ny, z: h.nz }, "water", 0.3);
		}
		this.onImpact?.({ pos: box.getCenter(new THREE.Vector3()), speed: 4.5, material: "stone", kind: "mug", broke: true, sound });
	}

	private loose(kind: LooseKind, at: XYZ, tint: number, size = 1): Body {
		const list = this.byKind.get(kind) ?? [];
		const cap = LOOSE_CAP[kind];
		let b: Body;
		if (list.length < cap) {
			b = this.solver.add({ type: kind, ...PROP_BODY[kind], x: at.x, y: at.y, z: at.z });
			this.enlist(b, kind);
		} else {
			b = list[this.cursor[kind]++ % cap]!;
			this.solver.reset(b, at.x, at.y, at.z);
		}
		this.looseTint.set(b, tint);
		if (kind === "shard") this.grain.set(b, size);
		for (const mesh of this.meshes.get(kind)!) { mesh.count = this.byKind.get(kind)!.length; }
		this.setTint(kind, b.slot, tint);
		return b;
	}

	private enlist(b: Body, kind: PropKind): void {
		let list = this.byKind.get(kind);
		if (!list) { list = []; this.byKind.set(kind, list); }
		b.slot = list.length;
		list.push(b);
		if (kind === "paper" || kind === "leaf") {
			// Neighbouring sheets rest at different heights, so overlapping paper never z-fights.
			b.skin = 0.0005 + (b.slot % 7) * 0.0013;
			b.y += b.skin; b.py = b.y;
		}
	}

	private setTint(kind: PropKind, slot: number, hex: number): void {
		const mesh = this.meshes.get(kind)![0]!;
		mesh.setColorAt(slot, this.tint.setHex(hex));
		mesh.instanceColor!.needsUpdate = true;
	}

	private writeMatrix(b: Body, k: number): void {
		if (!b.alive) return;
		const i = 1 - k;
		this.p.set(b.px * i + b.x * k, b.py * i + b.y * k, b.pz * i + b.z * k);
		const s = b.pqx * b.qx + b.pqy * b.qy + b.pqz * b.qz + b.pqw * b.qw < 0 ? -k : k;
		this.q.set(b.pqx * i + b.qx * s, b.pqy * i + b.qy * s, b.pqz * i + b.qz * s, b.pqw * i + b.qw * s).normalize();
		// Shards differ in size; the solver keeps one shape for all of them.
		this.m.compose(this.p, this.q, b.type === "shard" ? this.size.setScalar((0.65 + (b.slot % 5) * 0.24) * (this.grain.get(b) ?? 1)) : b.shape === "sheet" ? this.size.set(1, this.curl(b), 1) : this.one);
		this.writeContact(b);
		if (b.type === "terminal") {
			const desk = this.planned.get(b.key)!.desk!;
			this.m.multiply(this.m2.makeTranslation(0, -TERMINAL_CENTRE.y, -TERMINAL_CENTRE.z));
			for (const rig of this.rigs) rig.setTerminalPose(desk, this.m);
			return;
		}
		const list = this.meshes.get(b.type as PropKind)!;
		for (const mesh of list) { mesh.setMatrixAt(b.slot, this.m); mesh.instanceMatrix.needsUpdate = true; }
		if (b.type === "mug" && !this.spilled.has(b)) { this.coffee.setMatrixAt(b.slot, this.m); this.coffee.instanceMatrix.needsUpdate = true; }
	}

	/** Paper bends in the air and lies almost flat when it rests. */
	private curl(b: Body): number {
		const k = this.bend.get(b) ?? 0;
		const target = b.awake && !b.touching ? 1 : 0;
		const next = b.awake ? k + (target - k) * (target ? 0.3 : 0.12) : 0;
		this.bend.set(b, next);
		return 0.07 + 0.93 * next;
	}

	/** A thing that is gone leaves no shadow under it. */
	clearContact(box: THREE.Box3): void {
		for (const c of this.fixedContacts) {
			if (c.x < box.min.x || c.x > box.max.x || c.z < box.min.z || c.z > box.max.z) continue;
			c.mesh.setMatrixAt(c.slot, this.mc.makeScale(0, 0, 0));
			c.mesh.instanceMatrix.needsUpdate = true;
		}
	}

	/** A soft dark patch where the prop stands. The lightmaps and the wide occlusion pass are too coarse for a mug. */
	private writeContact(b: Body): void {
		const c = this.contactOf.get(b);
		if (!c) return;
		const r = b.r;
		// The local axis that points most nearly up; the other two span the footprint.
		const up = Math.abs(r[4]!) > 0.72 ? 1 : Math.abs(r[3]!) > Math.abs(r[5]!) ? 0 : 2;
		const h = [b.hx, b.hy, b.shape === "cylinder" ? b.hx : b.hz];
		const i = up === 0 ? 1 : 0, j = up === 2 ? 1 : 2;
		const under = b.y - (Math.abs(r[3]!) * h[0]! + Math.abs(r[4]!) * h[1]! + Math.abs(r[5]!) * h[2]!);
		const target = !b.awake || b.touching ? 1 : 0;
		c.k = b.awake ? c.k + (target - c.k) * 0.4 : 1;
		const yaw = Math.atan2(-r[6 + i]!, r[i]!);
		const s = b.alive ? 2 * c.k : 0;
		const wide = (e: number) => contactHalf(e) * s;
		this.mc.makeRotationY(yaw).scale(this.size.set(wide(h[i]!), 1, wide(h[j]!))).setPosition(b.x, Math.max(under, 0) + 0.0007, b.z);
		c.mesh.setMatrixAt(c.slot, this.mc);
		c.mesh.instanceMatrix.needsUpdate = true;
	}

	private buildContacts(fixed: PropPlan["contacts"]): { round: THREE.InstancedMesh; box: THREE.InstancedMesh } {
		const lists = { round: [] as Body[], box: [] as Body[] };
		for (const [kind, bodies] of this.byKind) if (!FLAT.has(kind)) for (const b of bodies) lists[b.shape === "cylinder" ? "round" : "box"].push(b);
		const make = (shape: "round" | "box") => {
			const tex = contactTexture(shape);
			this.disposables.push(tex);
			const mesh = this.instanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: tex, transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }), lists[shape].length + (shape === "box" ? fixed.length : 0), `PropContact_${shape}`, false);
			mesh.receiveShadow = false;
			if (shape === "box") fixed.forEach((f, i) => { const slot = lists.box.length + i; mesh.setMatrixAt(slot, this.mc.makeRotationY(f.yaw).scale(this.size.set(contactHalf(f.hx) * 2, 1, contactHalf(f.hz) * 2)).setPosition(f.x, f.y + 0.0007, f.z)); this.fixedContacts.push({ x: f.x, z: f.z, mesh, slot }); });
			lists[shape].forEach((b, slot) => this.contactOf.set(b, { mesh, slot, k: 1 }));
			return mesh;
		};
		return { round: make("round"), box: make("box") };
	}

	/** Distance of a prop from its planned place, turned corners included. */
	private away(b: Body): number {
		const home = this.planned.get(b.key);
		if (!home) return 0;
		const q = poseQuat(home);
		const turn = 1 - Math.abs(q[0] * b.qx + q[1] * b.qy + q[2] * b.qz + q[3] * b.qw);
		return Math.hypot(b.x - home.x, b.y - home.y, b.z - home.z) + turn;
	}

	/** People type at these keyboards, so a pushed terminal goes back when the player has left. */
	private tidy(p: XYZ): void {
		for (const b of this.byKind.get("terminal") ?? []) {
			if (b.awake || !b.alive || this.homeless.has(b) || this.away(b) < 0.004) { this.movedAt.delete(b); continue; }
			const t = (this.movedAt.get(b) ?? 0) + 1;
			this.movedAt.set(b, t);
			const home = this.planned.get(b.key)!;
			if (t < TIDY_AFTER || Math.hypot(p.x - home.x, p.z - home.z) < TIDY_DISTANCE) continue;
			this.movedAt.delete(b);
			this.solver.wake(b); // what leans on it must fall
			const q = poseQuat(home);
			b.vx = b.vy = b.vz = b.wx = b.wy = b.wz = 0;
			this.place(b, [home.x, home.y, home.z, ...q]);
		}
	}

	private hide(b: Body): void {
		this.m.makeScale(0, 0, 0).setPosition(b.x, -5, b.z);
		for (const mesh of this.meshes.get(b.type as PropKind) ?? []) { mesh.setMatrixAt(b.slot, this.m); mesh.instanceMatrix.needsUpdate = true; }
		this.writeContact(b);
	}

	private hideCoffee(b: Body): void {
		this.m.makeScale(0, 0, 0).setPosition(b.x, -5, b.z);
		this.coffee.setMatrixAt(b.slot, this.m);
		this.coffee.instanceMatrix.needsUpdate = true;
	}

	private putDecal(kind: DecalKind, m: THREE.Matrix4, tint: number): void {
		const d = this.decals.get(kind)!;
		const i = d.next++ % DECAL_CAP;
		d.mesh.setMatrixAt(i, m);
		d.mesh.setColorAt(i, this.tint.setHex(tint));
		d.tints[i] = tint;
		d.mesh.count = Math.min(d.next, DECAL_CAP);
		d.mesh.instanceMatrix.needsUpdate = true;
		d.mesh.instanceColor!.needsUpdate = true;
	}

	private instanced(g: THREE.BufferGeometry, m: THREE.Material, n: number, name: string, shadow = true): THREE.InstancedMesh {
		const mesh = new THREE.InstancedMesh(g, m, Math.max(1, n));
		mesh.name = name;
		mesh.count = n;
		mesh.castShadow = shadow;
		mesh.receiveShadow = true;
		// Props move, so bounds would go stale; the instances are few and light.
		mesh.frustumCulled = false;
		mesh.raycast = () => {};
		this.group.add(mesh);
		this.disposables.push(g, m, mesh);
		return mesh;
	}

	private buildMeshes(assets: OfficeAssets, atlas: PrintAtlas): void {
		const paint = (roughness: number, metalness = 0, extra: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ vertexColors: true, roughness, metalness, ...extra });
		const make = (kind: PropKind, parts: Array<[THREE.BufferGeometry, THREE.Material, boolean?]>) => {
			const n = isLoose(kind) ? LOOSE_CAP[kind] : (this.byKind.get(kind)?.length ?? 0);
			const list = parts.map(([g, m, shadow], i) => this.instanced(g, m, n, `Prop_${kind}${i || ""}`, shadow ?? true));
			// White fallback, so the colour buffer exists before the first shader compile.
			for (let i = 0; i < n; i++) list[0]!.setColorAt(i, this.tint.setHex(0xffffff));
			if (isLoose(kind)) for (const m of list) m.count = 0;
			this.meshes.set(kind, list);
		};
		make("mug", [[mugGeometry(), paint(0.24)], [mugInside(), paint(0.2), false]]);
		make("paper", [[paperGeometry(atlas, 0), paperMaterial(atlas), false]]);
		make("leaf", [[paperGeometry(atlas, 1), paperMaterial(atlas), false]]);
		make("pen", [[penGeometry(), paint(0.3), false]]);
		const [binder, label] = binderGeometry(atlas);
		make("binder", [[binder, paint(0.62)], [label, new THREE.MeshStandardMaterial({ map: atlas.texture, roughness: 0.75 }), false]]);
		make("bin", [[binGeometry(), paint(0.46, 0.35)]]);
		make("phone", [[phoneGeometry(), paint(0.38)]]);
		const w = assets.textures.walnut;
		const maps = [cloneTextureRepeat(w.albedo, 1, 1), cloneTextureRepeat(w.normal, 1, 1), cloneTextureRepeat(w.roughness, 1, 1)] as const;
		for (const t of maps) if (t) this.disposables.push(t);
		make("stool", [
			[new THREE.CylinderGeometry(0.2, 0.188, 0.045, 32).translate(0, 0.2185, 0), new THREE.MeshStandardMaterial({ map: maps[0], normalMap: maps[1], roughnessMap: maps[2], color: maps[0] ? 0xffffff : 0x6b4227, roughness: 0.6 })],
			[stoolFrame(), new THREE.MeshStandardMaterial({ color: 0xc9cdd0, roughness: 0.2, metalness: 1 })],
		]);
		make("ball", [[ballGeometry(3), paint(0.94, 0, { flatShading: true }), false]]);
		make("stapler", [[staplerGeometry(), paint(0.36, 0.15), false]]);
		make("casing", [[lathe([[0, -0.0105], [0.0058, -0.0105], [0.0058, -0.0092], [0.0048, -0.0086], [0.0055, -0.0078], [0.0055, 0.0105], [0.0044, 0.0105], [0.0044, 0.002], [0, 0.002]], 14), new THREE.MeshStandardMaterial({ color: 0xc79a45, roughness: 0.28, metalness: 1 }), false]]);
		make("shard", [[shardGeometry(), paint(0.26), false]]);
	}
}

export function buildPropPhysics(layout: FloorLayout, assets: OfficeAssets, atlas: PrintAtlas, plan?: PropPlan): PropPhysics {
	return new PropPhysics(layout, assets, atlas, plan);
}

function zoneKeys(l: FloorLayout): string[] {
	const zones = [l.lobby, l.bossOffice, l.weaponsRoom, l.coffeeRoom, l.corridor, ...l.conferenceRooms, ...l.rooms];
	return zones.map((z) => [z.minX, z.maxX, z.minZ, z.maxZ].map((v) => v.toFixed(2)).join(","));
}

function poseQuat(p: PlannedProp): [number, number, number, number] {
	const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(p.pose === "upright" ? -Math.PI / 2 : p.pose === "lying" ? Math.PI / 2 : 0, p.yaw, 0, "YXZ"));
	return [q.x, q.y, q.z, q.w];
}

function mugGeometry(): THREE.BufferGeometry {
	const b = new Batch();
	b.add(lathe([[0, -0.0445], [0.027, -0.0445], [0.0285, -0.047], [0.032, -0.047], [0.0355, -0.043], [0.0385, -0.03], [0.041, 0.02], [0.0412, 0.0452], [0.0402, 0.047], [0.039, 0.0474], [0.0374, 0.0462]], 40, false), null, 0xffffff);
	b.add(tube([[0.038, 0.029, 0], [0.056, 0.031, 0], [0.066, 0.016, 0], [0.065, -0.006, 0], [0.052, -0.022, 0], [0.0375, -0.024, 0]], 0.0052, 20, 8), mat(0, 0, 0, 0, 0, 0, [1, 1, 1.35]), 0xffffff);
	return b.geometry();
}

/** The glaze inside is cream on every mug, so the opening reads as an opening. */
function mugInside(): THREE.BufferGeometry {
	return new Batch().add(lathe([[0.0374, 0.0462], [0.0364, 0.02], [0.0355, -0.02], [0.0325, -0.036], [0.026, -0.041], [0, -0.0415]], 40, false), null, 0xcfc6b0).geometry();
}

/** Black coffee with the thin brown edge where it meets the glaze. */
function coffeeGeometry(): THREE.BufferGeometry {
	const b = new Batch();
	const y = 0.029;
	b.add(new THREE.CircleGeometry(0.0335, 32).rotateX(-Math.PI / 2), mat(0, y, 0), 0x1c0d06);
	b.add(new THREE.RingGeometry(0.0335, 0.0368, 32).rotateX(-Math.PI / 2), mat(0, y + 0.0002, 0), 0x4a2712);
	return b.geometry();
}

/** Share of the contact patch that lies under the prop; the rest is the soft edge. */
const CONTACT_CORE = 0.52;
const contactHalf = (e: number) => Math.min(e / CONTACT_CORE, e + 0.09);
function contactTexture(shape: "round" | "box"): THREE.DataTexture {
	const n = 64, data = new Uint8Array(n * n * 4);
	for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
		const u = Math.abs((x + 0.5) / n - 0.5) * 2, v = Math.abs((y + 0.5) / n - 0.5) * 2;
		const d = shape === "round" ? Math.hypot(u, v) : (u ** 6 + v ** 6) ** (1 / 6);
		const t = Math.min(1, Math.max(0, (d - 0.44) / 0.56));
		const a = 0.78 * (1 - t) ** 1.9;
		data.fill(Math.round(a * 255), (y * n + x) * 4, (y * n + x) * 4 + 4);
	}
	const tex = new THREE.DataTexture(data, n, n);
	tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter;
	tex.generateMipmaps = true;
	tex.needsUpdate = true;
	return tex;
}

/** A4 page: printed face up, plain face down, bent along a slanted line. The bend is drawn at full size and scaled per page. */
function paperGeometry(atlas: PrintAtlas, page: number): THREE.BufferGeometry {
	const b = new Batch();
	for (const back of [false, true]) {
		const g = new THREE.PlaneGeometry(0.21, 0.297, 6, 8).rotateX(-Math.PI / 2);
		const p = g.attributes.position!, index = g.index!;
		for (let i = 0; i < p.count; i++) {
			const x = p.getX(i) / 0.105, z = p.getZ(i) / 0.1485, u = z * 0.85 + x * 0.4;
			p.setY(i, 0.024 * u * u + 0.007 * Math.sin(x * 2.2 + z) + 0.007);
		}
		if (back) for (let i = 0; i < index.count; i += 3) { const t = index.getX(i); index.setX(i, index.getX(i + 1)); index.setX(i + 1, t); }
		g.computeVertexNormals();
		b.add(g, null, 0xffffff, back ? atlas.white : atlas.pages[page % atlas.pages.length]!);
	}
	return b.geometry();
}

/** Paper passes about a third of the light that falls on its other side, so the face away from the lamps is not grey. */
function paperMaterial(atlas: PrintAtlas): THREE.MeshStandardMaterial {
	const m = new THREE.MeshStandardMaterial({ map: atlas.texture, roughness: 0.92 });
	m.onBeforeCompile = (s) => {
		s.fragmentShader = s.fragmentShader.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
			vec3 paperUp = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
			normal = normalize(normal + paperUp * 1.35 * max(0.0, -dot(normal, paperUp)) + paperUp * 0.25);`);
	};
	m.customProgramCacheKey = () => "paper-both-sides";
	return m;
}

function penGeometry(): THREE.BufferGeometry {
	const b = new Batch();
	b.add(new THREE.CylinderGeometry(0.0043, 0.0043, 0.112, 10), mat(0, 0.0105, 0), 0xffffff);
	b.add(new THREE.CylinderGeometry(0.0041, 0.0012, 0.022, 10), mat(0, -0.0565, 0), 0xb9b2a0);
	b.add(new THREE.CylinderGeometry(0.0024, 0.0024, 0.006, 8), mat(0, 0.0685, 0), 0xc8c2b0);
	b.add(new THREE.BoxGeometry(0.0022, 0.036, 0.0016), mat(0, 0.045, 0.005), 0xd6d0bd);
	return b.geometry();
}

function binderGeometry(atlas: PrintAtlas): [THREE.BufferGeometry, THREE.BufferGeometry] {
	const b = new Batch();
	const cover = new RoundedBoxGeometry(0.262, 0.004, 0.316, 1, 0.0015);
	b.add(cover, mat(0, 0.027, 0)).add(cover, mat(0, -0.027, 0));
	b.add(new RoundedBoxGeometry(0.005, 0.058, 0.316, 1, 0.002), mat(0.1285, 0, 0));
	const l = new Batch();
	const face = new THREE.PlaneGeometry(0.03, 0.1);
	// Spine label (+X), text along the binder; the page block shows on the three open sides.
	l.add(face, new THREE.Matrix4().makeRotationY(Math.PI / 2).premultiply(new THREE.Matrix4().makeRotationX(Math.PI / 2)).setPosition(0.1314, 0, 0.035), 0xffffff, atlas.spine);
	l.add(new THREE.BoxGeometry(0.222, 0.038, 0.292), mat(0.002, -0.006, 0), 0xffffff, atlas.white);
	return [b.geometry(), l.geometry()];
}

function ballGeometry(seed: number, s = 1): THREE.BufferGeometry {
	const g = new THREE.IcosahedronGeometry(0.025 * s, 1);
	const p = g.attributes.position!;
	const v = new THREE.Vector3();
	for (let i = 0; i < p.count; i++) {
		v.fromBufferAttribute(p, i);
		const n = Math.sin(v.x * 311 / s + seed) + Math.sin(v.y * 457 / s + seed * 2) + Math.sin(v.z * 389 / s + seed * 3);
		v.multiplyScalar(0.9 + n * 0.1);
		p.setXYZ(i, v.x, v.y, v.z);
	}
	g.computeVertexNormals();
	return new Batch().add(g, null, 0xe9e5d8).geometry();
}

function binGeometry(): THREE.BufferGeometry {
	const b = new Batch();
	b.add(lathe([[0, -0.15], [0.106, -0.15], [0.109, -0.146], [0.132, 0.14], [0.1355, 0.142], [0.137, 0.147], [0.1345, 0.15], [0.131, 0.148], [0.129, 0.14], [0.106, -0.142], [0, -0.142]], 32), null, 0x6f7a72);
	const r = seeded("bin-litter");
	for (let i = 0; i < 12; i++) {
		const a = r() * 6.28, d = Math.sqrt(r()) * 0.085;
		b.add(ballGeometry(i, 1.35), mat(Math.cos(a) * d, -0.09 + i * 0.011, Math.sin(a) * d, r() * 6, r() * 6), i % 5 === 0 ? 0xd8c98a : 0xe4dfd0);
	}
	const sheet = new THREE.PlaneGeometry(0.15, 0.2, 4, 4);
	const p = sheet.attributes.position!;
	for (let i = 0; i < p.count; i++) p.setZ(i, 0.018 * Math.sin(p.getX(i) * 40) + 0.3 * p.getY(i) ** 2);
	sheet.computeVertexNormals();
	b.add(sheet, mat(-0.03, 0.085, 0.02, 0.7, -0.5, 0.3), 0xe9e4d6);
	return b.geometry();
}

function phoneGeometry(): THREE.BufferGeometry {
	const b = new Batch();
	const shape = new THREE.Shape([[-0.11, -0.045], [0.11, -0.045], [0.11, -0.026], [0.03, 0.012], [-0.1, 0.018], [-0.11, 0.01]].map(([x, y]) => new THREE.Vector2(x, y)));
	const body = new THREE.ExtrudeGeometry(shape, { depth: 0.176, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, bevelSegments: 2 }).translate(0, 0, -0.088).rotateY(-Math.PI / 2);
	b.add(body, null, 0xffffff);
	// 12 keys on the sloped face, slope = atan(38 / 80)
	const slope = 0.443;
	const key = new RoundedBoxGeometry(0.0145, 0.006, 0.011, 1, 0.0015);
	b.add(new THREE.BoxGeometry(0.066, 0.002, 0.07), mat(0.028, -0.0055, 0.067, 0, slope), 0x3a3a38);
	for (let i = 0; i < 12; i++) { const z = (Math.floor(i / 4) - 1) * 0, u = (i % 3) - 1, v = Math.floor(i / 3) - 1.5; b.add(key, mat(0.028 + u * 0.02, -0.0035 - v * 0.0072 + z, 0.067 + v * 0.0152, 0, slope), 0xf3efe2); }
	b.add(new THREE.PlaneGeometry(0.05, 0.02).rotateX(-Math.PI / 2), mat(-0.045, -0.0015, 0.062, 0, slope), 0xf0ead4);
	// Cradle and handset across the back
	for (const s of [-1, 1]) b.add(new RoundedBoxGeometry(0.03, 0.018, 0.05, 1, 0.004), mat(s * 0.068, 0.02, -0.055), 0xffffff);
	b.add(tube([[-0.085, 0.036, -0.055], [-0.05, 0.043, -0.055], [0, 0.0455, -0.055], [0.05, 0.043, -0.055], [0.085, 0.036, -0.055]], 0.0115, 14, 10), null, 0xffffff);
	for (const s of [-1, 1]) b.add(lathe([[0, -0.013], [0.021, -0.013], [0.0245, -0.008], [0.023, 0.006], [0.014, 0.013], [0, 0.0145]], 20), mat(s * 0.088, 0.031, -0.055), 0xffffff);
	const coil: Array<[number, number, number]> = [];
	for (let i = 0; i <= 150; i++) { const t = i / 150, a = t * Math.PI * 2 * 17; coil.push([-0.104 - 0.022 * Math.sin(t * Math.PI) + Math.cos(a) * 0.0052, -0.036 + 0.052 * (1 - t) ** 3 + Math.sin(a) * 0.0052, -0.045 + t * 0.12]); }
	b.add(tube(coil, 0.0015, 252, 3), null, 0x8a8678);
	return b.geometry();
}

function stoolFrame(): THREE.BufferGeometry {
	const b = new Batch();
	b.add(lathe([[0.03, 0.196], [0.03, 0.188], [0.0165, 0.18], [0.0165, -0.205], [0.03, -0.215], [0.12, -0.226], [0.172, -0.23], [0.178, -0.236], [0.176, -0.241], [0, -0.241]], 32), null);
	b.add(new THREE.TorusGeometry(0.115, 0.007, 8, 32).rotateX(Math.PI / 2), mat(0, -0.09, 0));
	for (let i = 0; i < 3; i++) b.add(new THREE.CylinderGeometry(0.005, 0.005, 0.1, 8).rotateZ(Math.PI / 2).translate(0.065, 0, 0), mat(0, -0.09, 0, i * 2.094));
	return b.geometry();
}

function staplerGeometry(): THREE.BufferGeometry {
	const b = new Batch();
	b.add(new RoundedBoxGeometry(0.036, 0.009, 0.142, 1, 0.003), mat(0, -0.0235, 0), 0x3c3f40);
	b.add(new RoundedBoxGeometry(0.026, 0.014, 0.128, 1, 0.003), mat(0, 0.003, 0.002, 0, 0.09), 0xb9bcbc);
	b.add(new RoundedBoxGeometry(0.032, 0.017, 0.134, 2, 0.007), mat(0, 0.0165, 0, 0, 0.09), 0xffffff);
	b.add(new THREE.CylinderGeometry(0.006, 0.006, 0.036, 10).rotateZ(Math.PI / 2), mat(0, 0.002, -0.056), 0xb9bcbc);
	return b.geometry();
}

/** A curved, jagged piece of a mug wall. */
function shardGeometry(): THREE.BufferGeometry {
	const s = new THREE.Shape([[-0.02, -0.012], [-0.004, -0.017], [0.017, -0.009], [0.02, 0.006], [0.005, 0.017], [-0.014, 0.011]].map(([x, y]) => new THREE.Vector2(x, y)));
	const g = new THREE.ExtrudeGeometry(s, { depth: 0.0042, bevelEnabled: false, curveSegments: 1 }).translate(0, 0, -0.002).rotateX(-Math.PI / 2);
	const p = g.attributes.position!;
	for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) + 0.003 - 14 * p.getX(i) ** 2);
	g.computeVertexNormals();
	return new Batch().add(g, null).geometry();
}

export { buildPrintAtlas };
