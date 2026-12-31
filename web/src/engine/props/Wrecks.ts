/**
 * What a bullet, a bat or a saw does to everything that is not a small thing on a table (those are in Breakables.ts).
 * A thing goes to pieces, stays as a wreck, falls from its wall, or keeps a mark that suits its material.
 * Nothing here runs per frame: a hit starts a short fall in PropPhysics.animate, which ends by itself.
 */
import { prepareRays, raycastMesh } from "./RayChunks.ts";
import * as THREE from "three";
import type { PropMaterial } from "../audio/synth.ts";
import type { WorkstationSystem } from "../Workstation.ts";
import { type Breakable, type Breakables, falls } from "./Breakables.ts";
import { Batch, cracks, type DecalKind, mat } from "./PropKit.ts";
import type { HeavyWeapon } from "./HeavyRules.ts";
import type { Rubble } from "./Rubble.ts";
import type { PropPhysics } from "./PropPhysics.ts";
import { seeded } from "./PropPlan.ts";

type XYZ = { x: number; y: number; z: number };
export interface Fixture {
	/** shatter: gone, in pieces. fall: off the wall, whole. topple: over on its side. hang: askew on its hook. board: a lit panel that dies. crt: the tube implodes. Small instanced hardware is marked `bits` on the mesh, and goes one by one. */
	kind: "shatter" | "fall" | "topple" | "hang" | "board" | "crt" | "custom";
	key: string;
	material: PropMaterial;
	colors: number[];
	objects?: THREE.Object3D[];
	/** Instances that belong to it. */
	on?: Array<[THREE.InstancedMesh, number]>;
	hideInstances?: () => THREE.InstancedMesh[];
	/** Known size; else it is measured. */
	box?: THREE.Box3;
	/** Moves instances from their first place. Objects are moved without it. */
	pose?(m: THREE.Matrix4): void;
	onBreak?(): void;
	/** Lit meshes that go dark. */
	dead?: THREE.Mesh[];
	sparks?: boolean;
	spill?: number;
	pages?: number;
	/** Material slot of the lit face of a board. */
	face?: number;
	/** Yaw of the wall normal. */
	facing?: number;
	roll?: number;
	depth?: number;
	/** Ends flat on the floor, not against the wall. */
	flat?: boolean;
	/** The only way it can fall. */
	axis?: [number, number, number];
	/** Height of the floor under it, when it stands in a stand. */
	ground?: number;
	/** Its pot or base also breaks. */
	many?: boolean;
}
export type Surface = "plaster" | "wood" | "metal" | "plastic" | "glass" | "cloth" | "carpet" | "paper" | "lamp";
export interface SurfaceHit { dist: number; pos: THREE.Vector3; normal: THREE.Vector3; mesh: THREE.Mesh; instance: number; color: number; surface: Surface; fixture: Fixture | null }
export interface WreckFx { hit(at: THREE.Vector3, normal: THREE.Vector3, surface: "plaster" | "wood" | "metal" | "carpet"): void; sparks(at: THREE.Vector3, n: number, speed: number): void; dust(at: THREE.Vector3, dir: XYZ, color: number, big: boolean): void }

const SOUND: Record<Surface, PropMaterial> = { plaster: "ceramic", wood: "wood", metal: "metal", plastic: "plastic", glass: "glass", cloth: "paper", carpet: "paper", paper: "paper", lamp: "glass" };
/** Mark, its size for a bullet, whether it takes the colour of the skin, and how many chips fly. */
const MARK: Record<Surface, [DecalKind, number, boolean, number]> = {
	plaster: ["bullet", 0.075, false, 6], wood: ["splinter", 0.095, false, 6], metal: ["punch", 0.052, true, 2], plastic: ["punch", 0.05, true, 5],
	glass: ["crack", 0.34, false, 7], cloth: ["punch", 0.05, true, 4], carpet: ["punch", 0.1, true, 5], paper: ["punch", 0.036, true, 3], lamp: ["punch", 0, true, 0],
};
const SKIP = /^(ContactShadowDecals|Dressing_(Grime|CeilingGrime|BezelNotes)|PropDecal|PropContact|EspressoSteam)/;
/** These move by themselves, so a mark would stay behind in the air. */
const MOVES = /^(InstChair_|InstTerm_)/;
const moves = (m: THREE.Mesh) => MOVES.test(m.name) || Boolean(m.userData.moves);
const UP = new THREE.Vector3(0, 1, 0);

/** Black glass with one large break: for every panel that dies. */
function deadTexture(): THREE.CanvasTexture {
	const cv = document.createElement("canvas"); cv.width = 1024; cv.height = 640;
	const c = cv.getContext("2d")!, r = seeded("dead-panel");
	c.fillStyle = "#07090a"; c.fillRect(0, 0, 1024, 640);
	for (let i = 0; i < 9; i++) { const x = r() * 1024, y = r() * 640, s = c.createRadialGradient(x, y, 0, x, y, 120 + r() * 200); s.addColorStop(0, ["rgba(26,34,48,.5)", "rgba(20,40,38,.5)", "rgba(40,28,44,.4)"][i % 3]!); s.addColorStop(1, "rgba(0,0,0,0)"); c.fillStyle = s; c.fillRect(0, 0, 1024, 640); }
	cracks(c, 560, 300, 760, r, 17);
	const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
	return t;
}

/** Inside of a picture tube without its face: a dark funnel, the gun at the back, and teeth of glass round the edge. Unit size, opening on z = 0. */
function tubeGeometry(): THREE.BufferGeometry {
	const b = new Batch(), r = seeded("tube"), n = 28;
	const rim = (k: number, s: number): [number, number] => { const a = (k / n) * Math.PI * 2, c = Math.cos(a), d = Math.sin(a), q = 1 / (Math.abs(c) ** 8 + Math.abs(d) ** 8) ** (1 / 8); return [c * q * 0.5 * s, d * q * 0.5 * s]; };
	const tri = (p: number[], both = false) => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(both ? [...p, ...p.slice(0, 3), ...p.slice(6, 9), ...p.slice(3, 6)] : p, 3)); g.computeVertexNormals(); return g; };
	const steps: Array<[number, number, number]> = [[1, 0, 0x4e5652], [0.94, -0.12, 0x2b302e], [0.62, -0.55, 0x121514], [0.2, -0.92, 0x080909], [0, -0.92, 0x060707]];
	for (let i = 0; i + 1 < steps.length; i++) for (let k = 0; k < n; k++) {
		const [s0, z0, c] = steps[i]!, [s1, z1] = steps[i + 1]!, p = rim(k, s0), q = rim(k + 1, s0), u = rim(k, s1), v = rim(k + 1, s1);
		b.add(tri([...p, z0, ...q, z0, ...v, z1]), null, c); if (s1) b.add(tri([...p, z0, ...v, z1, ...u, z1]), null, c);
	}
	b.add(new THREE.CylinderGeometry(0.055, 0.055, 0.34, 14).rotateX(Math.PI / 2), mat(0, 0, -0.76), 0x8d9390);
	b.add(new THREE.TorusGeometry(0.13, 0.035, 8, 20), mat(0, 0, -0.8), 0x7c4a26);
	for (let k = 0; k < n; k++) {
		if (r() < 0.2) continue;
		const p = rim(k - 0.1, 1), q = rim(k + 1.1, 1), t = rim(k + 0.2 + r() * 0.6, 1 - 0.1 - r() ** 2 * 0.5), z = 0.004 + r() * 0.05;
		b.add(tri([...p, 0.002, ...q, 0.002, ...t, z], true), null, r() < 0.5 ? 0x93a39d : 0x5f6c68);
	}
	return b.geometry();
}

export class Wrecks {
	private readonly targets: Array<{ mesh: THREE.Mesh; box: THREE.Box3 }> = [];
	private readonly owner = new Map<THREE.Object3D, Fixture>();
	private readonly instances = new Map<THREE.InstancedMesh, Map<number, Fixture>>();
	private readonly hits = new Map<string, number>();
	private readonly deadTex = deadTexture();
	private readonly deadMat = new THREE.MeshStandardMaterial({ map: this.deadTex, roughness: 0.22 });
	private readonly tubeGeo = tubeGeometry();
	/** An empty triangle: it makes the shaders ready before the first shot. */
	private readonly warm = new THREE.BufferGeometry();
	private readonly tubeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4 });
	private readonly caster = new THREE.Raycaster();
	private readonly found: THREE.Intersection[] = [];

	constructor(
		private readonly arch: THREE.Group, dressing: THREE.Group, work: WorkstationSystem, private readonly breakables: Breakables,
		private readonly props: PropPhysics, private readonly smashed: Set<string>, private readonly fx: WreckFx,
	) {
		for (const root of [arch, dressing, work.group]) {
			root.updateMatrixWorld(true);
			root.traverse((o) => {
				const mesh = o as THREE.Mesh;
				if (!mesh.isMesh || SKIP.test(o.name) || o.parent?.userData.fixture) return;
				if (o.parent?.name.startsWith("ConferenceLaptops") || o.parent?.parent?.name === "BossDeskFolders") return;
				this.targets.push({ mesh, box: this.boundsOf(mesh) });
			});
		}
		const fixtures = [...(arch.userData.fixtures as Fixture[])];
		const shells = work.group.children.filter((o) => o.name.startsWith("InstTerm_")) as THREE.InstancedMesh[];
		for (const di of work.desks.values()) fixtures.push({
			kind: "crt", key: `crt:${di.slot.key}`, material: "glass", colors: [0x1b211f, 0xaebcb8, 0xbcb5a4, 0x23272b], objects: [di.terminalGroup], on: shells.map((s) => [s, di.chairIndex]), sparks: true,
			// It has nothing to show any more, so it is not drawn again.
			onBreak: () => { di.crt.lastDrawAt = Infinity; },
		});
		for (const f of fixtures) if (f.kind === "crt" && f.key.startsWith("crt:")) this.terminals.set(f.key.slice(4), f);
		for (const f of fixtures) {
			for (const o of f.objects ?? []) o.traverse((q) => { this.owner.set(q, f); });
			for (const [mesh, i] of f.on ?? []) { let m = this.instances.get(mesh); if (!m) this.instances.set(mesh, (m = new Map())); m.set(i, f); }
		}
		// Both materials are drawn once with nothing in them, so their shaders are ready.
		const warm = this.warm;
		for (const k of ["position", "normal", "color"]) warm.setAttribute(k, new THREE.Float32BufferAttribute(new Float32Array(9), 3));
		warm.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(6), 2));
		for (const m of [this.deadMat, this.tubeMat]) { const o = new THREE.Mesh(warm, m); o.frustumCulled = false; o.receiveShadow = true; o.raycast = () => {}; this.props.group.add(o); }

		// What was broken before the floor was built again.
		const seats = arch.userData.brokenLaptops as Set<string>;
		for (const k of smashed) if (k.startsWith("laptop:")) seats.add(k);
		for (const f of fixtures) if (f.kind === "hang" && smashed.has(`${f.key}:off`)) f.kind = "fall";
		for (const f of fixtures) if (smashed.has(f.key)) this.wreck(f, null, true);
		for (const { mesh } of this.targets) {
			if (mesh.userData.fixture?.kind !== "bits") continue;
			const inst = mesh as THREE.InstancedMesh;
			for (let i = 0; i < inst.count; i++) if (smashed.has(bitKey(this.instanceBox(inst, i)))) hideInstance(inst, i);
		}
		for (const o of breakables.objects) if (o.broken && falls(o)) this.dropUnit(o, true);
		for (const t of this.targets) prepareRays(t.mesh);
	}

	dispose(): void { for (const d of [this.deadTex, this.deadMat, this.tubeGeo, this.tubeMat, this.warm]) d.dispose(); }

	private boundsOf(mesh: THREE.Mesh): THREE.Box3 {
		const inst = mesh as THREE.InstancedMesh;
		if (inst.isInstancedMesh) { inst.computeBoundingBox(); return inst.boundingBox!.clone().applyMatrix4(mesh.matrixWorld); }
		if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
		return mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
	}

	/** The first surface on the way, with its material and colour. */
	raycast(origin: XYZ, dir: XYZ, max: number, skip?: Fixture): SurfaceHit | null {
		const { caster, found } = this, at = new THREE.Vector3();
		caster.ray.origin.copy(origin as THREE.Vector3); caster.ray.direction.copy(dir as THREE.Vector3).normalize();
		caster.near = 0; caster.far = max;
		const list: Array<{ mesh: THREE.Mesh; enter: number }> = [];
		const offer = (mesh: THREE.Mesh, box: THREE.Box3) => {
			if (box.containsPoint(caster.ray.origin)) list.push({ mesh, enter: 0 });
			else if (caster.ray.intersectBox(box, at)) { const d = at.distanceTo(caster.ray.origin); if (d <= max) list.push({ mesh, enter: d }); }
		};
		for (const t of this.targets) offer(t.mesh, t.box);
		const live = this.live();
		for (const f of live) for (const o of f.objects ?? []) { o.updateWorldMatrix(true, true); o.traverse((q) => { if ((q as THREE.Mesh).isMesh) { offer(q as THREE.Mesh, this.boundsOf(q as THREE.Mesh)); this.owner.set(q, f); } }); }
		list.sort((a, b) => a.enter - b.enter);
		let best: THREE.Intersection | null = null;
		for (const { mesh, enter } of list) {
			if (best && enter > best.distance) break;
			if (!shown(mesh) || (skip && this.owner.get(mesh) === skip)) continue;
			found.length = 0;
			raycastMesh(mesh, caster, found);
			for (const h of found) if (!(skip && h.instanceId !== undefined && this.instances.get(mesh as THREE.InstancedMesh)?.get(h.instanceId) === skip) && (!best || h.distance < best.distance)) best = h;
			if (best) caster.far = best.distance;
		}
		if (!best) return null;
		const mesh = best.object as THREE.Mesh, normal = best.face!.normal.clone(), instance = best.instanceId ?? -1;
		const world = mesh.matrixWorld.clone();
		if (instance >= 0) { const m = new THREE.Matrix4(); (mesh as THREE.InstancedMesh).getMatrixAt(instance, m); world.multiply(m); }
		normal.applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(world)).normalize();
		if (normal.dot(caster.ray.direction) > 0) normal.negate();
		const look = lookOf(mesh, best.face!);
		return { dist: best.distance, pos: best.point.clone(), normal, mesh, instance, ...look, fixture: (instance >= 0 ? this.instances.get(mesh as THREE.InstancedMesh)?.get(instance) : undefined) ?? this.owner.get(mesh) ?? null };
	}

	/** Its shape changed. */
	refresh(mesh: THREE.Mesh): void { this.addTarget(mesh); }

	/** `lost` tells for a box if the wall behind it is gone. What hung there falls or breaks. */
	wallGone(lost: (box: THREE.Box3) => boolean, dir: XYZ): void {
		for (const f of new Set([...this.owner.values(), ...[...this.instances.values()].flatMap((m) => [...m.values()])])) {
			// A picture that only hung askew falls as well, once it has no wall.
			const off = f.kind === "hang" ? `${f.key}:off` : f.key;
			if (this.smashed.has(off) || !lost(this.boxOf(f))) continue;
			if (f.kind === "hang") { f.kind = "fall"; this.smashed.add(off); }
			this.wreck(f, dir, false);
		}
		for (const o of this.breakables.objects) if (!o.broken && lost(o.box)) this.breakObject(o, dir);
		for (const p of this.breakables.takeDown(lost)) {
			const c = p.box.getCenter(new THREE.Vector3()), s = p.box.getSize(new THREE.Vector3());
			if (p.flat || Math.max(s.x, s.y, s.z) < 0.1) { if (p.material === "paper" && s.y > 0.05) this.props.chips(c, { x: -dir.x, y: 0.1, z: -dir.z }, [p.color], 2, 0.9, 0.5); } else this.props.burst(p.box, [p.color], dir, p.material);
		}
		for (const { mesh } of this.targets) {
			if (mesh.userData.fixture?.kind !== "bits") continue;
			const inst = mesh as THREE.InstancedMesh, colors: number[] = [], area = new THREE.Box3();
			for (let i = 0; i < inst.count; i++) {
				const b = this.instanceBox(inst, i);
				if (b.isEmpty() || !lost(b)) continue;
				this.smashed.add(bitKey(b)); hideInstance(inst, i); area.union(b); colors.push(0xd8d6cf);
			}
			if (colors.length) this.props.chips(area.getCenter(new THREE.Vector3()), { x: -dir.x, y: 0.2, z: -dir.z }, colors, 4);
		}
	}

	private live(): Fixture[] { return (this.arch.userData.liveFixtures as () => Fixture[])(); }

	/** Furniture that breaks in stages (Heavies.ts), and the ceiling (Ceilings.ts). They get each blow that no fixture took. */
	readonly heavy: Array<{ hit(h: SurfaceHit, dir: THREE.Vector3, weapon: HeavyWeapon): boolean }> = [];
	private heavyHit(h: SurfaceHit, dir: XYZ, weapon: HeavyWeapon): void { const d = new THREE.Vector3(dir.x, dir.y, dir.z).normalize(); for (const s of this.heavy) if (s.hit(h, d, weapon)) return; }
	/** Small debris without a body (Rubble.ts). */
	crumbs: Pick<Rubble, "scatter"> | null = null;
	/** A mesh that hits can find, at the place where it is now. */
	addTarget(mesh: THREE.Mesh): void { const t = this.targets.find((q) => q.mesh === mesh), box = this.boundsOf(mesh); if (t) t.box = box; else this.targets.push({ mesh, box }); }
	removeTarget(mesh: THREE.Mesh): void { const i = this.targets.findIndex((q) => q.mesh === mesh); if (i >= 0) this.targets.splice(i, 1); }
	/** While it falls nothing can hit it. */
	hideTarget(mesh: THREE.Mesh): void { const t = this.targets.find((q) => q.mesh === mesh); if (t) t.box = new THREE.Box3(); }
	/** What a fixture stood on is gone. */
	fell(f: Fixture, dir: XYZ, quiet: boolean): void { if (!this.isDown(f)) this.wreck(f, dir, quiet); }
	private readonly terminals = new Map<string, Fixture>();
	fellTerminal(deskKey: string, dir: XYZ, quiet: boolean): void { const f = this.terminals.get(deskKey); if (f) this.fell(f, dir, quiet); }

	/** A small thing from Breakables.ts goes; what stood on it goes too. */
	breakObject(o: Breakable, dir: XYZ): void {
		if (o.broken) return;
		if (falls(o)) { this.breakables.drop(o); this.props.clearDecals(o.box); this.props.chips(o.box.getCenter(new THREE.Vector3()), { x: -dir.x, y: 0.2, z: -dir.z }, [0xdfeae8, 0xc8d6d4], 7, 0.5); this.sound(o.box.getCenter(new THREE.Vector3()), 3.5, "glass"); this.dropUnit(o, false); return; }
		const box = o.box.clone(), at = box.getCenter(new THREE.Vector3());
		this.breakables.smash(o);
		this.props.burst(box, [...new Set(o.parts.map((p) => p.color))], dir, o.material, o.parts.some((p) => p.wet));
		if (o.unit?.startsWith("exit")) this.fx.sparks(at, 12, 2.2);
		if (o.unit?.startsWith("extinguisher")) {
			// The bottle lets go: powder everywhere.
			for (let i = 0; i < 7; i++) this.fx.dust(at, { x: (Math.random() - 0.5) * 2, y: Math.random() * 0.8, z: (Math.random() - 0.5) * 2 }, 0xf1f1ec, true);
			this.props.chips(at, { x: -dir.x, y: 0.3, z: -dir.z }, [0xf4f4f0, 0xe6e6e0], 14, 0.25, 1.4);
		}
		for (const top of this.breakables.above(box)) this.breakObject(top, dir);
	}

	/**
	 * One bullet. What breaks is what the crosshair is on; a hole in a wall goes where the barrel pointed.
	 * Returns the place of the hit.
	 */
	shot(aimed: SurfaceHit, origin: THREE.Vector3, dir: THREE.Vector3, barrel: THREE.Vector3): THREE.Vector3 {
		const breaks = (aimed.fixture && !this.isDown(aimed.fixture)) || aimed.mesh.userData.fixture?.kind === "bits";
		const h = !breaks && barrel.dot(dir) > 0.998 ? this.raycast(origin, barrel, 40) ?? aimed : aimed;
		this.bullet(h, dir);
		return h.pos;
	}


	private bullet(h: SurfaceHit, dir: XYZ): void {
		const f = h.fixture;
		if (f && !this.isDown(f)) {
			const n = (this.hits.get(f.key) ?? 0) + 1;
			this.hits.set(f.key, n);
			// A lit board takes one hole; the second one kills it. A terminal dies from a hit in the glass, or from the third in its case.
			const holds = f.kind === "board" ? n < 2 : f.kind === "crt" ? h.mesh.name.includes("Screen") || h.surface === "glass" ? false : n < 3 : false;
			if (!holds) this.wreck(f, dir, false, h);
			else if (f.sparks) this.fx.sparks(h.pos, 8, 1.8);
			if (f.kind !== "board") { if (holds) this.debris(h, 1); return; }
		}
		if (h.mesh.userData.fixture?.kind === "bits") { this.breakBit(h, dir); return; }
		this.mark(h, 1);
		this.heavyHit(h, dir, "gun");
	}

	/** A swing is wider than a line: it also takes a fixture that is a little off the middle. */
	stroke(origin: THREE.Vector3, dir: THREE.Vector3, reach: number, middle: SurfaceHit | null, heavy: boolean, saw: boolean, busy: boolean): void {
		const breaks = (h: SurfaceHit | null) => h && ((h.fixture && !this.isDown(h.fixture)) || h.mesh.userData.fixture?.kind === "bits");
		let hit = middle;
		if (!breaks(hit)) {
			const right = new THREE.Vector3().crossVectors(dir, UP).normalize(), up = new THREE.Vector3().crossVectors(right, dir), d = new THREE.Vector3();
			for (const [x, y] of [[0.16, 0], [-0.16, 0], [0, -0.16], [0, 0.14]] as const) {
				const h = this.raycast(origin, d.copy(dir).addScaledVector(right, x).addScaledVector(up, y).normalize(), reach);
				if (breaks(h)) { hit = h; break; }
			}
		}
		// A stroke that already met a person or a cup leaves no mark behind it.
		if (hit && (breaks(hit) || !busy)) this.blow(hit, heavy, saw, dir);
	}

	/** One stroke. The bat dents and breaks; the saw only cuts a short mark. */
	private blow(h: SurfaceHit, heavy: boolean, saw: boolean, dir: XYZ): void {
		const f = h.fixture;
		if (f && !this.isDown(f)) { this.wreck(f, dir, false, h); return; }
		if (h.mesh.userData.fixture?.kind === "bits") { this.breakBit(h, dir); return; }
		if (saw) { this.debris(h, 0.6, true); this.heavyHit(h, dir, "saw"); return; }
		if (!moves(h.mesh) && h.surface !== "cloth" && h.surface !== "carpet" && h.surface !== "lamp") this.props.addDecal(h.pos, h.normal, h.surface === "glass" ? "crack" : "dent", (heavy ? 0.2 : 0.14) * (h.surface === "glass" ? 3 : 1));
		this.debris(h, heavy ? 1.4 : 0.8, true);
		this.heavyHit(h, dir, heavy ? "heavy" : "bat");
	}

	isDown(f: Fixture): boolean { return this.smashed.has(f.key); }

	private mark(h: SurfaceHit, k: number): void {
		const [kind, size, tinted] = MARK[h.surface];
		if (size && !moves(h.mesh)) this.props.addDecal(h.pos, h.normal, kind, size * k, tinted ? h.color : 0xffffff);
		this.debris(h, k);
	}

	private debris(h: SurfaceHit, k: number, stroke = false): void {
		const n = MARK[h.surface][3], c = h.color, d = shade(c, 0.6);
		if (!n) return;
		this.props.chips(h.pos, h.normal, h.surface === "wood" ? [0xb98d5c, 0x8c6238, c] : h.surface === "plaster" ? [0xd9d6cb, 0xc4c0b4, 0xe8e6de] : [c, d], Math.round(n * k), h.surface === "wood" ? 0.42 : h.surface === "glass" ? 0.4 : 0.26);
		// A stroke against the building already has its dust and its sound from the weapon.
		if (h.surface === "plaster" || h.surface === "wood" || h.surface === "metal" || h.surface === "carpet") { if (!stroke) this.fx.hit(h.pos, h.normal, h.surface); return; }
		this.fx.dust(h.pos, h.normal, c, false);
		this.sound(h.pos, 2.2 + k, SOUND[h.surface]);
	}

	private sound(pos: XYZ, speed: number, sound: PropMaterial): void { this.props.onImpact?.({ pos: { x: pos.x, y: pos.y, z: pos.z }, speed, material: "stone", kind: "mug", broke: true, sound }); }

	private breakBit(h: SurfaceHit, dir: XYZ): void {
		const mesh = h.mesh as THREE.InstancedMesh, box = this.instanceBox(mesh, h.instance).expandByScalar(0.012);
		// The bar and the rod of a call point belong to another mesh. All that is in the box goes.
		const colors: number[] = [];
		for (const { mesh: m } of this.targets) {
			if (m.userData.fixture?.kind !== "bits") continue;
			const inst = m as THREE.InstancedMesh;
			for (let i = 0; i < inst.count; i++) { const b = this.instanceBox(inst, i); if (b.isEmpty() || !box.intersectsBox(b)) continue; this.smashed.add(bitKey(b)); hideInstance(inst, i); colors.push((inst.material as THREE.MeshStandardMaterial).color.getHex()); }
		}
		this.props.burst(box, colors, { x: h.normal.x + dir.x * 0.2, y: 0, z: h.normal.z + dir.z * 0.2 }, h.mesh.userData.fixture.material);
		this.fx.sparks(h.pos, 10, 2);
		const c = box.getCenter(new THREE.Vector3());
		this.props.addDecal({ x: h.pos.x - h.normal.x * h.normal.dot(new THREE.Vector3().subVectors(h.pos, c)) * 2, y: c.y, z: h.pos.z - h.normal.z * h.normal.dot(new THREE.Vector3().subVectors(h.pos, c)) * 2 }, h.normal, "bullet", 0.09);
	}
	private instanceBox(mesh: THREE.InstancedMesh, i: number): THREE.Box3 {
		const m = new THREE.Matrix4(); mesh.getMatrixAt(i, m);
		if (m.elements[0] === 0 && m.elements[2] === 0) return new THREE.Box3();
		if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
		return mesh.geometry.boundingBox!.clone().applyMatrix4(m.premultiply(mesh.matrixWorld));
	}

	boxOf(f: Fixture): THREE.Box3 { return f.box?.clone() ?? (f.objects ?? []).reduce((b, o) => b.expandByObject(o), new THREE.Box3()); }

	/** Breaks a fixture. `quiet` puts it in its end state without debris or sound. */
	private wreck(f: Fixture, dir: XYZ | null, quiet: boolean, h?: SurfaceHit): void {
		this.smashed.add(f.key);
		const box = this.boxOf(f), at = box.getCenter(new THREE.Vector3()), d = dir ?? { x: 0, y: 0, z: 0 };
		if (!quiet) this.props.clearDecals(box.clone().expandByScalar(0.01));
		if (f.kind === "shatter" || f.kind === "fall" || f.kind === "topple") this.breakables.clearSpace(box);
		if (!quiet && f.sparks) this.fx.sparks(h?.pos ?? at, 16, 2.6);
		switch (f.kind) {
			case "shatter": {
				const hidden = f.hideInstances?.() ?? [];
				for (const o of f.objects ?? []) o.visible = false;
				for (const m of hidden) m.visible = false;
				if (quiet) break;
				this.props.burst(box, f.colors, d, f.material, Boolean(f.spill));
				for (let i = 1; i < (f.spill ?? 0); i++) { const a = i * 2.4, r = 0.18 + i * 0.09; this.props.addDecal({ x: at.x + Math.cos(a) * r, y: 0, z: at.z + Math.sin(a) * r }, UP, "water", 0.42 + 0.08 * i); }
				if (f.pages) this.props.throwPages(at, d, f.pages);
				for (const top of this.breakables.above(box)) this.breakObject(top, d);
				break;
			}
			case "board":
				for (const o of f.objects ?? []) { const m = o as THREE.Mesh; if (f.face !== undefined && Array.isArray(m.material)) m.material = m.material.map((q, i) => (i === f.face ? this.deadMat : q)); else m.material = this.deadMat; }
				if (!quiet) { this.props.chips(h?.pos ?? at, h?.normal ?? UP, f.colors, 14, 0.6, 1.2); this.sound(h?.pos ?? at, 5, "glass"); }
				break;
			case "crt": this.implode(f, box, d, quiet); break;
			case "custom":
				if (!quiet) { const top = box.clone(); top.max.y = Math.min(top.max.y, top.min.y + 0.12); this.props.burst(top, f.colors, { x: d.x * 0.5, y: 0, z: d.z * 0.5 }, f.material); this.props.chips(h?.pos ?? at, UP, [0x4b4d4c, 0x3a3c3c], 12, 0.42, 1); this.sound(at, 4, "glass"); }
				break;
			case "hang": this.askew(f, quiet, h); break;
			case "fall": case "topple": {
				for (const m of f.dead ?? []) m.material = Array.isArray(m.material) && m.material.length === 6 ? m.material.map((q) => ((q as THREE.MeshStandardMaterial).map ? this.deadMat : q)) : this.deadMat;
				if (!quiet) { this.props.chips(h?.pos ?? at, { x: -d.x, y: 0.2, z: -d.z }, f.colors, f.many ? 26 : 10, f.many ? 0.95 : 0.5); if (f.many) this.fx.dust(at, UP, 0x4a3a2c, true); this.sound(at, 4.5, f.material); }
				const rest = (f.objects ?? []).map((o) => { o.updateWorldMatrix(true, false); return { o, m: o.matrixWorld.clone(), inv: o.parent!.matrixWorld.clone().invert() }; });
				const move = (m: THREE.Matrix4) => {
					f.pose?.(m);
					for (const r of rest) { r.o.matrixAutoUpdate = false; r.o.matrix.multiplyMatrices(r.inv, new THREE.Matrix4().multiplyMatrices(m, r.m)); r.o.matrixWorldNeedsUpdate = true; }
				};
				const lowest = (m: THREE.Matrix4) => Math.min(...(f.objects ?? []).map((o, i) => lowestOf(o, m, rest[i]!.m)), ...(f.on ?? []).filter(([, i]) => i >= 0).map(([g, i]) => { const q = new THREE.Matrix4(); if (f.many && g !== f.on![0]![0]) return Infinity; g.getMatrixAt(i, q); return lowestOf(g, m, q); }));
				this.fall({ box, facing: f.kind === "topple" ? undefined : f.facing, flat: f.flat, axis: f.axis, roll: f.roll, ground: f.ground, sink: f.many ? 0.12 : 0, material: f.material, move, lowest, self: f }, d, quiet, () => this.settle(f));
				break;
			}
		}
		f.onBreak?.();
	}

	/** New bounds for what lies somewhere else now. */
	private settle(f: Fixture): void {
		const mine = new Set<THREE.Object3D>((f.on ?? []).map(([m]) => m));
		for (const o of f.objects ?? []) { o.updateWorldMatrix(true, true); o.traverse((q) => { mine.add(q); }); }
		for (const t of this.targets) if (mine.has(t.mesh)) t.box = this.boundsOf(t.mesh);
	}

	private implode(f: Fixture, box: THREE.Box3, dir: XYZ, quiet: boolean): void {
		let face: THREE.Mesh | null = null;
		f.objects![0]!.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !face && (m.name.includes("CRT_Screen") || (m.material as THREE.ShaderMaterial).isShaderMaterial)) face = m; });
		if (!face) return;
		const screen = face as THREE.Mesh, g = screen.geometry;
		if (!g.boundingBox) g.computeBoundingBox();
		screen.updateMatrix();
		const b = g.boundingBox!.clone(), s = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3());
		const tube = new THREE.Mesh(this.tubeGeo, this.tubeMat);
		tube.name = "WreckTube"; tube.receiveShadow = true;
		// The tube stands in the frame of the screen, at its front edge.
		const local = tubeFrame(s, c);
		tube.matrixAutoUpdate = false;
		tube.matrix.copy(screen.matrix).multiply(local);
		screen.parent!.add(tube);
		screen.visible = false;
		tube.updateWorldMatrix(true, false);
		if (quiet) return;
		// The pieces go in first and come out again, mostly to the front.
		const at = new THREE.Vector3().setFromMatrixPosition(tube.matrixWorld), out = new THREE.Vector3(0, 0, 1).transformDirection(tube.matrixWorld);
		if (this.crumbs) this.crumbs.scatter(at, out, [0x93a39d, 0x2a312f, 0xb9c6c2, 0x1b211f], 30, 1.5, 0.2);
		else this.props.chips(at, out, [0x93a39d, 0x2a312f, 0xb9c6c2, 0x1b211f], 26, 0.62, 1.1);
		this.fx.dust(at, out, 0xcfd6d2, true);
		this.sound(at, 6, "glass");
		void box; void dir;
	}

	/** One end of the wire has slipped: the picture swings and stays crooked. */
	private askew(f: Fixture, quiet: boolean, h?: SurfaceHit): void {
		const o = f.objects![0]!, yaw = f.facing ?? 0, base = o.position.clone(), box = this.boxOf(f), hook = (box.max.y - box.min.y) / 2;
		const side = h ? Math.sign((h.pos.x - base.x) * Math.cos(yaw) - (h.pos.z - base.z) * Math.sin(yaw)) || 1 : seeded(f.key)() < 0.5 ? -1 : 1;
		const end = -side * (0.075 + 0.05 * seeded(f.key)());
		const set = (a: number) => {
			o.rotation.set(0, yaw, a, "YXZ");
			// It turns about the hook at the top.
			const dx = Math.sin(a) * hook, dy = hook - Math.cos(a) * hook;
			o.position.set(base.x + dx * Math.cos(yaw), base.y + dy, base.z - dx * Math.sin(yaw));
		};
		if (quiet) { set(end); return; }
		this.sound(h?.pos ?? base, 4, "glass");
		this.props.chips(h?.pos ?? base, h?.normal ?? UP, f.colors, 12, 0.5);
		if (h) {
			// The mark is put where the point will be when the picture hangs still.
			const pivot = new THREE.Vector3(base.x, base.y + hook, base.z), q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)), end);
			h.pos.sub(pivot).applyQuaternion(q).add(pivot);
			this.props.addDecal(h.pos, h.normal, "crack", 0.62);
		}
		let t = 0;
		this.props.animate((dt) => { t += dt; const on = t < 1.6; set(on ? end * (1 - Math.exp(-3.2 * t) * Math.cos(t * 9)) : end); if (!on) this.settle(f); return on; });
	}

	private dropUnit(o: Breakable, quiet: boolean): void {
		const facing = Number(/@(-?[\d.]+)/.exec(o.unit!)?.[1] ?? 0), easel = o.unit!.startsWith("easel");
		const list = o.parts.filter((p) => p.move);
		this.fall({
			box: o.box.clone(), facing: easel ? undefined : facing, axis: easel ? [Math.sin(facing), 0, Math.cos(facing)] : undefined, roll: o.unit!.startsWith("dial") ? 0.9 : 0, material: easel ? "wood" : "glass",
			move: (m) => { for (const p of list) p.move!(m); }, lowest: (m) => Math.min(...list.map((p) => p.lowest!(m))),
		}, { x: 0, y: 0, z: 0 }, quiet, () => { for (const t of this.targets) if (t.mesh.name.startsWith("Dressing_")) { t.mesh.geometry.computeBoundingBox(); t.box = this.boundsOf(t.mesh); } });
	}

	/** Turns and drops one rigid thing until it lies on what is below it. */
	private fall(o: { box: THREE.Box3; facing?: number; flat?: boolean; axis?: [number, number, number]; roll?: number; ground?: number; sink?: number; self?: Fixture; material: PropMaterial; move(m: THREE.Matrix4): void; lowest(m: THREE.Matrix4): number }, dir: XYZ, quiet: boolean, done: () => void): void {
		const s = o.box.getSize(new THREE.Vector3()), c = o.box.getCenter(new THREE.Vector3()), pivot = new THREE.Vector3(c.x, o.box.min.y, c.z), shift = new THREE.Vector3();
		const turn = new THREE.Vector3(), roll = new THREE.Vector3(0, 0, 1);
		let angle: number;
		if (o.facing !== undefined && !o.flat) {
			// Slides down the wall and leans against it.
			const n = new THREE.Vector3(Math.sin(o.facing), 0, Math.cos(o.facing));
			angle = 0.2; turn.crossVectors(UP, n.clone().negate()); roll.copy(n);
			shift.copy(n).multiplyScalar(Math.sin(angle) * s.y + 0.012);
		} else if (o.flat) {
			angle = Math.PI / 2; turn.set(s.x > s.z ? 1 : 0, 0, s.x > s.z ? 0 : 1);
			if (turn.dot(new THREE.Vector3(-dir.z, 0, dir.x)) > 0) turn.negate();
		} else {
			// Over on its side, the way of the blow when there is room, else the free way.
			const d = new THREE.Vector3(dir.x, 0, dir.z).normalize(), free = (q: THREE.Vector3) => this.props.room(c.x, Math.max(0.3, o.box.min.y + 0.1), c.z, q.x, q.z, 3);
			if (o.axis) d.fromArray(o.axis);
			else if (d.lengthSq() < 0.5 || free(d) < s.y + 0.15) { let best = -1; for (let i = 0; i < 8; i++) { const q = new THREE.Vector3(Math.cos(i * 0.785), 0, Math.sin(i * 0.785)), r = free(q); if (r > best) { best = r; d.copy(q); } } }
			angle = Math.PI / 2 + (o.sink ? 0.12 : 0); turn.crossVectors(UP, d); shift.copy(d).multiplyScalar(Math.min(0.12, s.y * 0.2));
		}
		const q = new THREE.Quaternion(), q2 = new THREE.Quaternion(), m = new THREE.Matrix4(), at = new THREE.Vector3();
		const pose = (k: number, drop: number, out: number) => {
			q.setFromAxisAngle(turn, angle * k).multiply(q2.setFromAxisAngle(roll, (o.roll ?? 0) * Math.min(1, k)));
			// With a roll the thing turns about its middle, not about its foot.
			at.copy(o.roll ? c : pivot);
			return m.makeRotationFromQuaternion(q).setPosition(at.clone().addScaledVector(shift, out).setY(at.y + drop).sub(at.clone().applyQuaternion(q)));
		};
		const below = o.self && o.ground === undefined ? this.raycast({ x: c.x + shift.x, y: o.box.min.y + 0.03, z: c.z + shift.z }, { x: 0, y: -1, z: 0 }, 4, o.self) : null;
		const floor = o.ground ?? below?.pos.y ?? this.props.supportBelow(c.x + shift.x, o.box.min.y + 0.03, c.z + shift.z);
		if (o.facing === undefined && !o.flat && !o.sink) {
			// It comes to rest where its middle is lowest: a lamp lies on its shade and its foot, not on the shade alone.
			let best = Infinity, rest = angle;
			for (let i = -4; i <= 10; i++) { angle = Math.PI / 2 + i * 0.05; const p = pose(1, 0, 1), up = at.copy(c).applyMatrix4(p).y - o.lowest(p); if (up < best) { best = up; rest = angle; } }
			angle = rest;
		}
		const drop = floor + 0.002 - (o.sink ?? 0) - o.lowest(pose(1, 0, 1));
		if (quiet) { o.move(pose(1, drop, 1)); done(); return; }
		const T = Math.max(o.facing !== undefined || o.flat ? 0.2 : 0.55, Math.sqrt((2 * Math.abs(drop)) / 9.81));
		let t = 0, landed = false;
		this.props.animate((dt) => {
			t += dt;
			if (t < T) { const k = t / T; o.move(pose(k ** 2.2, drop * k * k, k)); return true; }
			if (!landed) { landed = true; this.sound({ x: c.x, y: floor, z: c.z }, 4, o.material); this.fx.dust(new THREE.Vector3(c.x + shift.x, floor + 0.03, c.z + shift.z), UP, 0xb8b4a8, false); }
			const e = t - T, on = e < 0.35;
			// One small bounce.
			o.move(pose(1 - (on ? 0.05 * Math.sin((e / 0.35) * Math.PI) : 0), drop + (on ? 0.018 * Math.sin((e / 0.35) * Math.PI) : 0), 1));
			if (!on) done();
			return on;
		});
	}
}

/** Puts the unit tube on the front of a screen: its thin axis is the depth. */
export function tubeFrame(s: THREE.Vector3, c: THREE.Vector3): THREE.Matrix4 {
	const depth = Math.min(s.x, s.y) * 0.42;
	if (s.z <= s.x && s.z <= s.y) return new THREE.Matrix4().makeScale(s.x * 0.99, s.y * 0.99, depth).setPosition(c.x, c.y, c.z);
	// glTF parts may keep the axes of the modelling tool: y is the depth, and -y the front.
	return new THREE.Matrix4().makeBasis(new THREE.Vector3(s.x * 0.99, 0, 0), new THREE.Vector3(0, 0, s.z * 0.99), new THREE.Vector3(0, -depth, 0)).setPosition(c.x, c.y, c.z);
}

/** Small wall hardware has no name of its own: its place and size are its name. */
const bitKey = (b: THREE.Box3) => `bit:${[b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].map((v) => Math.round(v * 500)).join(",")}`;
const shade = (hex: number, k: number) => new THREE.Color(hex).multiplyScalar(k).getHex();
function shown(o: THREE.Object3D): boolean { for (let q: THREE.Object3D | null = o; q; q = q.parent) if (!q.visible) return false; return true; }
function hideInstance(mesh: THREE.InstancedMesh, i: number): void { mesh.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0)); mesh.instanceMatrix.needsUpdate = true; }
function lowestOf(root: THREE.Object3D, m: THREE.Matrix4, rest: THREE.Matrix4): number {
	const v = new THREE.Vector3(), inv = root.matrixWorld.clone().invert(), full = new THREE.Matrix4();
	let low = Infinity;
	const scan = (g: THREE.BufferGeometry, t: THREE.Matrix4) => { const p = g.attributes.position!; for (let i = 0; i < p.count; i++) low = Math.min(low, v.fromBufferAttribute(p, i).applyMatrix4(t).y); };
	if ((root as THREE.InstancedMesh).isInstancedMesh) { scan((root as THREE.Mesh).geometry, full.multiplyMatrices(m, rest)); return low; }
	root.traverse((o) => { const g = (o as THREE.Mesh).geometry; if (g) scan(g, full.multiplyMatrices(m, rest).multiply(inv).multiply(o.matrixWorld)); });
	return low;
}

/** Material and colour of the skin at one triangle. */
export function lookOf(mesh: THREE.Mesh, face: THREE.Face): { surface: Surface; color: number } {
	const all = mesh.material, m = (Array.isArray(all) ? all[face.materialIndex] ?? all[0]! : all) as THREE.MeshStandardMaterial;
	const c = (m.color ?? new THREE.Color(0x222422)).clone(), vc = m.vertexColors ? mesh.geometry.attributes.color : undefined;
	if (vc) c.multiply(new THREE.Color(vc.getX(face.a), vc.getY(face.a), vc.getZ(face.a)));
	const n = mesh.name, tag = (m.userData.surface ?? mesh.userData.surface) as Surface | undefined, fin = mesh.geometry.attributes.aFin;
	let surface: Surface = "plastic";
	if (tag) surface = tag;
	else if (/Lens/.test(n)) surface = "lamp";
	else if ((m as unknown as THREE.ShaderMaterial).isShaderMaterial || /CRT_Screen|_Glass|_Exit/.test(n)) surface = "glass";
	else if (fin) { const k = fin.getZ(face.a); surface = k < 2 ? "cloth" : k === 3 || k === 6 ? "paper" : k === 2 || fin.getY(face.a) > 0.5 ? "metal" : "plastic"; }
	else if (/Walnut|CounterTop|RecWhite/.test(n)) surface = "wood";
	else if (/_Print/.test(n)) surface = "paper";
	else if (/Fabric|Sage|Leather|DeskPad|lounge/.test(n)) surface = "cloth";
	else if (/_Matte/.test(n)) surface = "paper";
	else if (/Steel|Brass|Alumin|Chrome|_Metal/.test(n) || m.metalness > 0.5) surface = "metal";
	if (m.map && !vc && c.getHex() > 0xe0e0e0) c.setHex(surface === "wood" ? 0x6b4a30 : 0x8a8a80);
	if (surface === "wood") c.setHex(0x6b4a30);
	return { surface, color: c.getHex() };
}
