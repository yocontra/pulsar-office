/**
 * Furniture that breaks: desks, tables, counters, seats, cabinets, machines, door frames and the lift doors.
 * First a mark, then a split with a hanging part, then a wreck of thick pieces on the floor (HeavyRules.ts).
 * A thing stays in the shared meshes until the blow that splits it. Nothing here runs per frame while all pieces lie still.
 */
import { Packs } from "./Packs.ts";
import * as THREE from "three";
import type { PropMaterial } from "../audio/synth.ts";
import type { AABB, FloorLayout } from "../FloorLayout.ts";
import { setStanding, stepShared } from "../RagdollPhysics.ts";
import type { SolidWorld } from "../SolidMap.ts";
import type { WorkstationSystem } from "../Workstation.ts";
import type { Breakables } from "./Breakables.ts";
import { type Chunk, type Cut, cutChunk, dent, emptyChunk, isEmpty, makeCut, makeSource, meshesOf, shapeOf, type Source, worldOf } from "./Fracture.ts";
import { type HeavyKind, HeavyLedger, type HeavyRecord, type HeavyWeapon, type Stage } from "./HeavyRules.ts";
import type { PropPhysics } from "./PropPhysics.ts";
import { LOBBY_BENCH, LOBBY_TABLE, planFurniture, seeded } from "./PropPlan.ts";
import type { Rubble } from "./Rubble.ts";
import { makePiece, type Piece, Wreckage } from "./Wreckage.ts";
import { type Fixture, lookOf, type SurfaceHit, type Wrecks, type WreckFx } from "./Wrecks.ts";

interface Part { chunk: Chunk; body: Piece; group: THREE.Group; meshes: THREE.Mesh[]; /** Small part that comes off first. */ loose: boolean; solid: AABB | null }
interface Cell {
	key: string; kind: HeavyKind; box: THREE.Box3; asm: Assembly;
	material: PropMaterial;
	/** Outward direction of the front, for things that stand against a wall. */
	front: THREE.Vector3 | null;
	desks: string[];
	parts: Part[];
	whole: Part | null;
	chunk: Chunk | null;
	/** An open door sticks out so far and stops nobody. */
	reach?: number;
	/** Whole furniture that is still in the way, once the plan box of the assembly is gone. */
	solid: AABB | null;
}
interface Assembly {
	key: string; box: THREE.Box3; cells: Cell[];
	/** Planes between the cells: 0 for x, 2 for z. */
	seams: Array<[0 | 2, number]>;
	from: RegExp | THREE.Object3D | null;
	taken: boolean;
	/** Desk chair: it stands where its person left it. */
	chair?: string;
}
export interface HeavyWorld {
	arch: THREE.Group; dressing: THREE.Group; ceiling: THREE.Group; work: WorkstationSystem; layout: FloorLayout;
	wrecks: Wrecks; breakables: Breakables; props: PropPhysics; ledger: HeavyLedger; fx: WreckFx;
	/** Small crumbs. */
	crumbs: Pick<Rubble, "scatter">;
	/** What stands on the floor changed. */
	onSolids(): void;
	/** Where people are now. */
	people(): Array<{ x: number; z: number; locomotion: string }>;
	/** A desk or its chair is gone: whoever works there gets up. */
	onSeatGone(deskKey: string): void;
	onTableGone(box: { minX: number; maxX: number; minZ: number; maxZ: number }): void;
	startle(x: number, z: number): void;
}

const DENSITY: Record<string, number> = { wood: 160, metal: 130, plastic: 90, cloth: 60, paper: 60, glass: 160, ceramic: 160 };
const SKIP = /^(ContactShadowDecals|EmergencyLenses|LightLenses|Dressing_(Ceiling|Exit|BezelNotes|Grime)|InstTerm_|InstChair_|WreckTube|HeavyWarm|EspressoSteam|CRT_Screen)/;
const UP = new THREE.Vector3(0, 1, 0);
const v3 = (a: readonly number[]) => new THREE.Vector3(a[0], a[1], a[2]);
const holds = (b: THREE.Box3, x: number, y: number, z: number, e = 0) => x > b.min.x - e && x < b.max.x + e && y > b.min.y - e && y < b.max.y + e && z > b.min.z - e && z < b.max.z + e;

/** Pressed chips of wood, seen on a broken edge. Grey, so that the colour of each core tints it. */
function chipTexture(): THREE.CanvasTexture {
	const cv = document.createElement("canvas"); cv.width = cv.height = 256;
	const c = cv.getContext("2d")!, r = seeded("chipboard");
	c.fillStyle = "#c8c8c8"; c.fillRect(0, 0, 256, 256);
	for (let i = 0; i < 2600; i++) {
		const g = Math.floor(120 + r() * 135), x = r() * 256, y = r() * 256, a = r() * 3.14, l = 2 + r() * 8;
		c.strokeStyle = `rgb(${g},${g},${g})`; c.lineWidth = 0.8 + r() * 2.2;
		for (const [ox, oy] of [[0, 0], [256, 0], [0, 256], [-256, 0], [0, -256]] as const) { c.beginPath(); c.moveTo(x + ox, y + oy); c.lineTo(x + ox + Math.cos(a) * l, y + oy + Math.sin(a) * l); c.stroke(); }
	}
	const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
	return t;
}

export class Heavies {
	readonly group = new THREE.Group();
	readonly rubble: Wreckage;
	readonly core: THREE.MeshStandardMaterial;
	private readonly chips = chipTexture();
	private readonly things: Assembly[] = [];
	private readonly meshes: Array<{ mesh: THREE.Mesh; box: THREE.Box3 }> = [];
	private readonly chairCells = new Map<string, Cell>();
	private readonly swapped = new Map<THREE.Mesh, THREE.BufferGeometry>();
	private readonly own: Array<{ dispose(): void }> = [];
	private readonly packs = new Packs<Assembly>();
	private readonly warm = new THREE.Group();
	private warmFrames = 0;
	private solids: SolidWorld | null = null;
	private quiet = true;
	private readonly lift: Array<{ mesh: THREE.Mesh; key: string }> = [];

	constructor(private readonly w: HeavyWorld) {
		this.group.name = "Heavies";
		this.core = new THREE.MeshStandardMaterial({ map: this.chips, vertexColors: true, roughness: 0.92 });
		this.core.userData.surface = "wood";
		this.rubble = new Wreckage(() => [...(this.solids?.boxes ?? [])], stepShared);
		this.rubble.onImpact = (pos, speed, material, mass) => {
			w.props.onImpact?.({ pos: { x: pos.x, y: pos.y, z: pos.z }, speed: Math.min(7, 2 + speed + mass * 0.03), material: "stone", kind: "mug", broke: true, sound: material });
			if (speed > 1.6) w.fx.dust(new THREE.Vector3(pos.x, 0.05, pos.z), UP, 0xb8b4a8, mass > 12);
		};
		for (const root of [w.arch, w.dressing, w.work.group]) {
			root.updateMatrixWorld(true);
			const visit = (o: THREE.Object3D) => {
				if (o === w.ceiling || o.name === "LumonCeilings" || o.name.startsWith("Weapon_") || o.name === "MainBreaker" || o.name.startsWith("ConferenceLaptops") || o.name === "BossDeskFolders" || o.name.startsWith("PropContact")) return;
				const m = o as THREE.Mesh;
				if (m.isMesh && !SKIP.test(o.name)) this.meshes.push({ mesh: m, box: boundsOf(m) });
				for (const c of o.children) visit(c);
			};
			visit(root);
		}
		this.register();
		this.heat();
		setStanding((b) => this.standing(b));
		for (const a of this.things) if (a.cells.some((c) => w.ledger.stage(c.key) >= 2)) for (const c of a.cells) if (w.ledger.stage(c.key) >= 2) this.show(c, null, true);
		for (const l of this.lift) for (const d of w.ledger.records.get(l.key)?.dents ?? []) this.bend(l.mesh, d);
		this.quiet = false;
		this.sorting = this.sort();
	}

	// ------------------------------------------------------------------------------------------------ the list

	private add(key: string, kind: HeavyKind, box: THREE.Box3, material: PropMaterial, o: { seams?: Array<[0 | 2, number]>; from?: Assembly["from"]; front?: THREE.Vector3 | null } = {}): Assembly {
		const asm: Assembly = { key, box, cells: [], seams: o.seams ?? [], from: o.from ?? null, taken: false };
		let boxes = [box.clone()];
		for (const [axis, at] of asm.seams) boxes = boxes.flatMap((b) => {
			const lo = b.clone(), hi = b.clone();
			lo.max.setComponent(axis, at); hi.min.setComponent(axis, at);
			return at > b.min.getComponent(axis) + 0.05 && at < b.max.getComponent(axis) - 0.05 ? [lo, hi] : [b];
		});
		boxes.forEach((b, i) => asm.cells.push({ key: boxes.length > 1 ? `${key}/${i}` : key, kind, box: b, asm, material, front: o.front ?? null, desks: [], parts: [], whole: null, chunk: null, solid: null }));
		this.things.push(asm);
		return asm;
	}

	private register(): void {
		const { layout: l, arch } = this.w, B = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1));
		/** Seams every so many metres along the long side. */
		const along = (b: THREE.Box3, n: number): Array<[0 | 2, number]> => {
			const axis = b.max.x - b.min.x > b.max.z - b.min.z ? 0 : 2, a = b.min.getComponent(axis), d = b.max.getComponent(axis) - a;
			return Array.from({ length: n - 1 }, (_, i) => [axis, a + (d * (i + 1)) / n]);
		};
		for (const room of l.rooms) room.clusterCenters.forEach((c, i) => {
			// The divider panels and the post stand on the middle line. The seam runs beside them, so they stay in one part.
			const a = this.add(`desk:${room.id}:${i}`, "desk", B(c.x - 1.46, -0.01, c.z - 1.46, c.x + 1.46, 1.36, c.z + 1.46), "wood", { seams: [[0, c.x + 0.1], [2, c.z + 0.1]], from: /^InstDesk_/ });
			for (const slot of room.desks) a.cells.find((q) => holds(q.box, slot.terminalPos.x, 0.5, slot.terminalPos.z))?.desks.push(slot.key);
		});
		for (const room of l.rooms) for (const slot of room.desks) {
			const a = this.add(`chair:${slot.key}`, "chair", B(slot.seatPos.x - 0.36, 0, slot.seatPos.z - 0.36, slot.seatPos.x + 0.36, 1, slot.seatPos.z + 0.36), "plastic", { from: /^InstChair_/ });
			a.chair = slot.key; a.cells[0]!.desks.push(slot.key);
			this.chairCells.set(slot.key, a.cells[0]!);
		}
		const TOPS: Array<[RegExp, HeavyKind, number, number]> = [[/^conference-table/, "table", 0.8, 3], [/^coffee-table/, "table", 0.8, 1], [/^coffee-counter/, "counter", 0.965, 4], [/^weapons-bench/, "counter", 0.93, 3], [/^boss-desk/, "table", 0.79, 2], [/^reception-desk/, "counter", 1.1, 2], [/^water-cooler/, "light", 1.04, 1]];
		const seen = new Map<string, number>();
		for (const c of l.colliders) {
			const t = TOPS.find(([r]) => r.test(c.label ?? ""));
			if (!t) continue;
			const n = seen.get(c.label!) ?? 0; seen.set(c.label!, n + 1);
			const box = B(c.minX - 0.07, -0.01, c.minZ - 0.07, c.maxX + 0.07, t[2], c.maxZ + 0.07);
			this.add(`${c.label}#${n}`, t[1], box, "wood", { seams: along(box, t[3]) });
		}
		planFurniture(l).forEach((f, i) => {
			const kind = ({ sofa: "seat", lowTable: "table", cabinet: "case", archive: "light", coatStand: "light", lockers: "case", crate: "light", fridge: "case", vending: "case", mailCart: "light", moving: "light", suitcase: "light" } as Partial<Record<typeof f.kind, HeavyKind>>)[f.kind];
			if (!kind) return;
			const turned = Math.abs(Math.sin(f.yaw)) > 0.7, hx = (turned ? f.hz : f.hx) + 0.05, hz = (turned ? f.hx : f.hz) + 0.05, y0 = f.kind === "archive" ? 0.715 : -0.01;
			const thing = this.add(`${f.room}:${f.kind}:${i}`, kind, B(f.x - hx, y0, f.z - hz, f.x + hx, f.h + (f.kind === "sofa" ? 0.12 : f.kind === "archive" ? 0.76 : 0.06), f.z + hz), f.kind === "sofa" ? "paper" : f.material === "metal" ? "metal" : f.material === "wood" ? "wood" : "plastic", { front: new THREE.Vector3(Math.sin(f.yaw), 0, Math.cos(f.yaw)), seams: f.kind === "lockers" ? [[0, f.x]] : [] });
			// A locker door stands open in front.
			if (f.kind === "lockers") for (const b of [thing.box, ...thing.cells.map((c) => c.box)]) { b.expandByPoint(b.getCenter(new THREE.Vector3()).addScaledVector(thing.cells[0]!.front!, 0.72)); for (const c of thing.cells) c.reach = 0.5; }
		});
		this.add("lobby:bench", "seat", B(LOBBY_BENCH.x - 0.36, -0.01, LOBBY_BENCH.z - 0.92, LOBBY_BENCH.x + 0.38, 0.9, LOBBY_BENCH.z + 0.92), "paper", { front: new THREE.Vector3(-1, 0, 0) });
		this.add("lobby:table", "table", B(LOBBY_TABLE.x - 0.29, -0.01, LOBBY_TABLE.z - 0.29, LOBBY_TABLE.x + 0.29, 0.475, LOBBY_TABLE.z + 0.29), "wood");

		// Whole models that stand on their own: chairs, the brewer, the lounge chair.
		let n = 0;
		const models = new Set<THREE.Object3D>();
		arch.traverse((o) => {
			const kind: HeavyKind | null = o.name === "Chair_ChairShell" ? "chair" : o.name === "coffee_brewer" ? "machine" : o.name === "lounge_chair" ? "seat" : null;
			if (!kind || models.has(o.parent!)) return;
			let top = o.parent!;
			if (kind === "chair") while (top.parent && top.name !== "Scene") top = top.parent;
			if (models.has(top)) return;
			models.add(top);
			const box = new THREE.Box3().setFromObject(kind === "chair" ? top : o).expandByScalar(0.01);
			this.add(`${o.name}:${n++}`, kind, box, kind === "seat" ? "paper" : "plastic", { from: kind === "chair" ? top : o });
		});
		// Frames of the doorways, and every free piece of the building that nobody named: low cabinets and wall shelves.
		const metal = (m: THREE.Mesh) => (m.material as THREE.Material).userData?.surface as string | undefined;
		for (const { mesh, box } of [...this.meshes]) {
			if ((mesh as THREE.InstancedMesh).isInstancedMesh || !this.within(mesh, arch) || mesh.userData.moves || Array.isArray(mesh.material)) continue;
			const s = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3()), long = Math.max(s.x, s.z), thin = Math.min(s.x, s.z);
			if (metal(mesh) === "metal" && box.min.y < 0.02 && s.y > 2.2 && s.y < 2.6 && long < 2.6 && thin < 0.4 && mesh.parent?.rotation.y !== undefined && l.lobby.maxZ - c.z > 0.6) {
				this.add(`frame:${c.x.toFixed(1)},${c.z.toFixed(1)}`, "frame", box.clone().expandByScalar(0.005), "metal", { from: mesh });
				continue;
			}
			if (metal(mesh) !== "wood" || long < 0.4 || long > 4 || thin < 0.15 || thin > 1.2) continue;
			if (this.things.some((a) => holds(a.box, c.x, c.y, c.z))) continue;
			const b = box.clone().expandByScalar(0.012);
			this.add(`wood:${c.x.toFixed(1)},${c.y.toFixed(1)},${c.z.toFixed(1)}`, box.min.y > 0.3 ? "light" : "counter", b, "wood", { seams: long > 2 ? along(b, 2) : [] });
		}
		arch.traverse((o) => { if (o.userData.moves && (o as THREE.Mesh).isMesh && boundsOf(o as THREE.Mesh).max.y > 2) this.lift.push({ mesh: o as THREE.Mesh, key: `lift:${this.lift.length}` }); });
	}
	private within(o: THREE.Object3D, root: THREE.Object3D): boolean { for (let q: THREE.Object3D | null = o; q; q = q.parent) if (q === root) return true; return false; }

	/** Shaders of instanced furniture differ from those of a single piece. Empty triangles make the second kind ready. */
	private heat(): void {
		const seen = new Set<THREE.Material>([this.core]), g = (from: THREE.BufferGeometry | null) => {
			const e = new THREE.BufferGeometry();
			for (const [k, n] of from ? Object.entries(from.attributes).map(([k, a]) => [k, a.itemSize] as const) : ([["position", 3], ["normal", 3], ["color", 3], ["uv", 2]] as const)) e.setAttribute(k, new THREE.BufferAttribute(new Float32Array(3 * n), n));
			this.own.push(e);
			return e;
		};
		const put = (geo: THREE.BufferGeometry, m: THREE.Material) => { const o = new THREE.Mesh(geo, m); o.name = "HeavyWarm"; o.frustumCulled = false; o.castShadow = o.receiveShadow = true; o.raycast = () => {}; this.warm.add(o); };
		put(g(null), this.core);
		for (const { mesh } of this.meshes) if ((mesh as THREE.InstancedMesh).isInstancedMesh && /^InstDesk_/.test(mesh.name)) for (const m of [mesh.material].flat()) if (!seen.has(m)) { seen.add(m); put(g(mesh.geometry), m); }
		this.w.work.group.traverse((o) => { const m = o as THREE.Mesh; if (/^InstChair_/.test(o.name)) for (const q of [m.material].flat()) if (!seen.has(q)) { seen.add(q); put(g(m.geometry), q); } });
		this.group.add(this.warm, this.packs.group);
	}

	// ------------------------------------------------------------------------------------------------ hits

	/** The thing at a hit. */
	private find(h: SurfaceHit): Cell | null {
		const mine = h.mesh.userData.heavy as Cell | undefined;
		if (mine) return mine;
		if (/^InstChair_/.test(h.mesh.name)) { for (const d of this.w.work.desks.values()) if (d.chairIndex === h.instance) return this.chairCells.get(d.slot.key) ?? null; return null; }
		let best: Cell | null = null, size = Infinity;
		for (const a of this.things) {
			if (a.taken || a.chair) continue;
			if (!holds(a.box, h.pos.x, h.pos.y, h.pos.z, 0.03)) continue;
			if (a.from instanceof RegExp ? !a.from.test(h.mesh.name) : a.from ? !this.within(h.mesh, a.from) : !this.meshes.some((m) => m.mesh === h.mesh)) continue;
			for (const c of a.cells) { const s = c.box.getSize(new THREE.Vector3()), v = s.x * s.y * s.z; if (v < size && holds(c.box, h.pos.x, h.pos.y, h.pos.z, 0.03)) { best = c; size = v; } }
		}
		return best;
	}

	/** One blow on furniture. False when the hit was on something else, which then only gets its mark. */
	hit(h: SurfaceHit, dir: THREE.Vector3, weapon: HeavyWeapon): boolean {
		const door = this.lift.find((l) => l.mesh === h.mesh);
		if (door) { this.dentLift(door, h, dir, weapon); return true; }
		const c = this.find(h);
		if (!c) return false;
		if (c.asm.chair && this.occupied(c)) return true;
		const home = this.home(c), at = h.pos, { stage, from } = this.w.ledger.strike(c.key, c.kind, weapon, home, [at.x - home[0], at.y, at.z - home[1]], [dir.x, dir.y, dir.z]), r = this.w.ledger.records.get(c.key)!;
		const punch = weapon === "heavy" ? 1 : weapon === "bat" ? 0.6 : 0.25;
		if (from === 3) { this.kick(h.mesh, at, dir, punch); return true; }
		if (stage >= 2 && c.material === "metal" && weapon !== "saw") r.dents.push([at.x - home[0], at.y, at.z - home[1], -h.normal.x, -h.normal.y, -h.normal.z, weapon === "gun" ? 0.07 : 0.2 + punch * 0.12, weapon === "gun" ? 0.012 : 0.03 + punch * 0.035]);
		if (stage === from) { if (stage === 2) { this.shudder(c, dir, punch); } return true; }
		if (stage >= 2) this.show(c, dir, false, from, punch, h);
		return true;
	}

	private home(c: Cell): [number, number] {
		const p = c.asm.chair ? this.w.work.desks.get(c.asm.chair)?.chairGroup.position : null;
		return p ? [p.x, p.z] : [(c.box.min.x + c.box.max.x) / 2, (c.box.min.z + c.box.max.z) / 2];
	}
	private occupied(c: Cell): boolean { const [x, z] = this.home(c); return this.w.people().some((p) => p.locomotion !== "dying" && Math.hypot(p.x - x, p.z - z) < 0.42); }

	/** A blow moves a piece that lies there. */
	private kick(mesh: THREE.Mesh, at: THREE.Vector3, dir: THREE.Vector3, punch: number): void {
		const c = mesh.userData.heavy as Cell | undefined, part = c?.parts.find((p) => p.meshes.includes(mesh));
		if (!part || punch < 0.3) return;
		const k = Math.min(3, (26 * punch) / (part.body.mass + 5)), arm = at.clone().sub(part.body.pos);
		this.free(c!, part, new THREE.Vector3(dir.x * k, 0.35 * k + 0.2, dir.z * k), arm.cross(new THREE.Vector3(dir.x, 0, dir.z)).multiplyScalar(k * 1.6));
	}
	/** Another blow on a split thing: it gives a little more. */
	private shudder(c: Cell, dir: THREE.Vector3, punch: number): void {
		for (const p of c.parts) if (p.body.lying && !p.loose) { p.body.pos.x += dir.x * 0.006 * punch; p.body.pos.z += dir.z * 0.006 * punch; this.rubble.draw(p.body); }
	}

	// ------------------------------------------------------------------------------------------------ take it out of the building

	private take(a: Assembly): void {
		if (a.taken) return;
		a.taken = true;
		let whole = emptyChunk();
		const box = this.reachOf(a);
		const store = (mesh: THREE.Mesh, instance: number, moved: THREE.Matrix4 | null) => {
			const g = mesh.geometry, ix = g.index, count = ix ? ix.count : g.attributes.position!.count, mats = Array.isArray(mesh.material) ? mesh.material : null, out: number[] = [], mine = instance < 0 ? this.trisOf(a, mesh) : null;
			if (mine && !mine.length) return;
			const groups = mats ? g.groups : [{ start: 0, count, materialIndex: 0 }];
			let any = false;
			for (const q of groups) {
				const m = (mats ? mats[q.materialIndex!]! : mesh.material) as THREE.Material;
				const src: Source = makeSource(mesh, instance, m, (i) => lookOf(mesh, { a: i, b: i, c: i, normal: UP, materialIndex: q.materialIndex ?? 0 }));
				if (moved) src.world.premultiply(moved);
				const list: number[] = [], add = (i: number) => { const x = ix ? ix.getX(i) : i, y = ix ? ix.getX(i + 1) : i + 1, z = ix ? ix.getX(i + 2) : i + 2; if (x !== y) { list.push(x, y, z); out.push(i); } };
				if (instance >= 0) for (let i = q.start; i + 2 < q.start + q.count; i += 3) add(i);
				else for (const i of mine!) if (i >= q.start && i < q.start + q.count) add(i);
				if (list.length && !(m.transparent && !m.depthWrite)) whole.refs.set(src, list);
				any ||= list.length > 0;
			}
			if (any && instance < 0) this.cutOut(mesh, out);
		};
		if (a.chair) {
			const di = this.w.work.desks.get(a.chair)!, r = this.w.ledger.records.get(a.key);
			this.w.work.group.traverse((o) => {
				if (!/^InstChair_/.test(o.name)) return;
				const inst = o as THREE.InstancedMesh, now = new THREE.Matrix4(); inst.getMatrixAt(di.chairIndex, now);
				const base = new THREE.Matrix4().makeRotationY(di.slot.facingYaw).setPosition(di.slot.seatPos.x, 0, di.slot.seatPos.z);
				if (r && !r.moved) r.moved = new THREE.Matrix4().makeRotationY(di.chairGroup.rotation.y).setPosition(di.chairGroup.position.x, 0, di.chairGroup.position.z).multiply(base.clone().invert()).toArray();
				// After a rebuild the chair stands at its desk again; the wreck belongs where the chair was.
				store(inst, di.chairIndex, this.quiet && r?.moved ? new THREE.Matrix4().fromArray(r.moved) : null);
			});
			this.w.work.breakChair(a.chair);
		} else for (const { mesh, box: b } of this.meshes) {
			if (!this.belongs(a, mesh)) continue;
			if (!b.intersectsBox(box) || !shown(mesh)) continue;
			const surface = (([mesh.material].flat()[0] as THREE.Material).userData?.surface ?? "") as string;
			if (surface === "plaster" || surface === "carpet" || surface === "lamp") continue;
			const inst = mesh as THREE.InstancedMesh;
			if (!inst.isInstancedMesh) { store(mesh, -1, null); continue; }
			if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
			for (let i = 0; i < inst.count; i++) {
				const m = new THREE.Matrix4(); inst.getMatrixAt(i, m);
				if (m.elements[0] === 0 && m.elements[2] === 0) continue;
				if (!box.containsBox(mesh.geometry.boundingBox!.clone().applyMatrix4(m.premultiply(mesh.matrixWorld)))) continue;
				store(mesh, i, null);
				inst.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0)); inst.instanceMatrix.needsUpdate = true;
			}
		}
		const rng = seeded(`${a.key}#seams`);
		let list: Chunk[] = [whole];
		for (const [axis, d] of a.seams) list = list.flatMap((c) => cutChunk(c, makeCut(new THREE.Vector3(axis === 0 ? 1 : 0, 0, axis === 2 ? 1 : 0), new THREE.Vector3().setComponent(axis, d), rng, 0.012), rng).reverse());
		whole = emptyChunk();
		for (const c of list) {
			if (isEmpty(c)) continue;
			const m = shapeOf(c).box.getCenter(new THREE.Vector3());
			const cell = a.cells.find((q) => !q.chunk && holds(q.box, m.x, 0.5 * (q.box.min.y + q.box.max.y), m.z, 0.02)) ?? a.cells.find((q) => !q.chunk);
			if (cell) cell.chunk = c;
		}
		for (const c of a.cells) if (c.chunk && this.w.ledger.stage(c.key) < 2) c.whole = this.part(c, c.chunk, false);
	}

	/** The mesh goes on without these triangles (places in its index). They become points, so all other places stay valid. */
	private cutOut(mesh: THREE.Mesh, at: readonly number[]): void {
		const from = mesh.geometry, n = from.index ? from.index.count : from.attributes.position!.count, g = new THREE.BufferGeometry();
		if (!this.swapped.has(mesh)) this.swapped.set(mesh, from); else this.own.push(from);
		for (const [k, a] of Object.entries(from.attributes)) g.setAttribute(k, a);
		const list = from.index ? (from.index.array.slice() as Uint32Array) : Uint32Array.from({ length: n }, (_, i) => i);
		for (const i of at) list[i + 1] = list[i + 2] = list[i]!;
		g.setIndex(new THREE.BufferAttribute(list, 1));
		for (const q of from.groups) g.addGroup(q.start, q.count, q.materialIndex);
		g.boundingBox = (from.boundingBox ?? new THREE.Box3()).clone(); g.boundingSphere = from.boundingSphere?.clone() ?? g.boundingBox.getBoundingSphere(new THREE.Sphere());
		mesh.geometry = g;
		const gone = (this.lost.get(mesh) ?? 0) + at.length;
		this.lost.set(mesh, gone);
		if (gone * 3 >= n) mesh.visible = false;
	}

	private reachOf(a: Assembly): THREE.Box3 { return a.box.clone().expandByScalar(0.012); }
	private belongs(a: Assembly, mesh: THREE.Mesh): boolean { return a.from instanceof RegExp ? a.from.test(mesh.name) : !a.from || this.within(mesh, a.from); }

	/**
	 * Which triangles of the merged meshes belong to which thing. This list is made in small steps after the floor is
	 * built, so that the blow which splits a thing does not search through all furniture of the room.
	 */
	private *sort(): Generator<void> {
		const grid = new Map<number, Array<{ a: Assembly; b: THREE.Box3 }>>(), key = (x: number, z: number) => (Math.floor(x) + 512) * 4096 + Math.floor(z) + 2048;
		for (const a of this.things) if (!a.chair) { const b = this.reachOf(a), q = { a, b }; for (let x = Math.floor(b.min.x); x <= b.max.x; x++) for (let z = Math.floor(b.min.z); z <= b.max.z; z++) { const k = key(x, z), l = grid.get(k); if (l) l.push(q); else grid.set(k, [q]); } }
		let work = 0;
		for (const { mesh } of this.meshes) {
			if ((mesh as THREE.InstancedMesh).isInstancedMesh || this.sorted.has(mesh)) continue;
			for (const _ of this.scan(mesh, (x, z) => grid.get(key(x, z)))) { if (++work % 4 === 0) yield; }
			this.sorted.add(mesh);
			if (++work % 4 === 0) yield;
		}
	}
	private *scan(mesh: THREE.Mesh, near: (x: number, z: number) => ReadonlyArray<{ a: Assembly; b: THREE.Box3 }> | undefined): Generator<void> {
		const g = mesh.geometry, pos = g.attributes.position!, ix = g.index, n = ix ? ix.count : pos.count, m = mesh.matrixWorld, p = new THREE.Vector3();
		for (let i = 0; i + 2 < n; i += 3) {
			if (i && i % 3000 === 0) yield;
			p.fromBufferAttribute(pos, ix ? ix.getX(i) : i).applyMatrix4(m);
			for (const { a, b } of near(p.x, p.z) ?? []) {
				if (!b.containsPoint(p.fromBufferAttribute(pos, ix ? ix.getX(i) : i).applyMatrix4(m)) || !b.containsPoint(p.fromBufferAttribute(pos, ix ? ix.getX(i + 1) : i + 1).applyMatrix4(m)) || !b.containsPoint(p.fromBufferAttribute(pos, ix ? ix.getX(i + 2) : i + 2).applyMatrix4(m)) || !this.belongs(a, mesh)) continue;
				// The sill of a doorway closes the floor. It stays.
				if (a.cells[0]!.kind === "frame" && p.y < 0.05 && pos.getY(ix ? ix.getX(i) : i) < 0.05 && pos.getY(ix ? ix.getX(i + 1) : i + 1) < 0.05) continue;
				let l = this.tris.get(a); if (!l) this.tris.set(a, (l = new Map()));
				const q = l.get(mesh); if (q) q.push(i); else l.set(mesh, [i]);
			}
		}
	}
	private trisOf(a: Assembly, mesh: THREE.Mesh): number[] {
		if (!this.sorted.has(mesh)) {
			// Hit before the list was ready: search this mesh for this thing only.
			this.tris.get(a)?.delete(mesh);
			const only = [{ a, b: this.reachOf(a) }];
			for (const _ of this.scan(mesh, () => only)) { /* all at once */ }
			const l = this.tris.get(a)?.get(mesh) ?? [];
			this.tris.get(a)?.delete(mesh);
			return l;
		}
		return this.tris.get(a)?.get(mesh) ?? [];
	}
	private readonly tris = new Map<Assembly, Map<THREE.Mesh, number[]>>();
	private readonly sorted = new Set<THREE.Mesh>();
	private readonly lost = new Map<THREE.Mesh, number>();
	private sorting: Generator<void> | null = null;

	private part(c: Cell, chunk: Chunk, loose: boolean): Part {
		const group = new THREE.Group(), { box, hull } = shapeOf(chunk), meshes = meshesOf(chunk, this.core);
		group.matrixAutoUpdate = false;
		for (const m of meshes) { m.userData.heavy = c; m.userData.moves = true; group.add(m); this.own.push(m.geometry); }
		this.group.add(group);
		const body = makePiece(hull, box, c.material, DENSITY[c.material] ?? 120, (m) => { group.matrix.copy(m); group.matrixWorldNeedsUpdate = true; this.packs.touch(c.asm); });
		this.rubble.draw(body);
		group.updateMatrixWorld(true);
		for (const m of meshes) this.w.wrecks.addTarget(m);
		const p: Part = { chunk, body, group, meshes, loose, solid: null };
		this.packs.add(c.asm, p);
		body.ghost = c.kind === "frame";
		body.onMove = () => { for (const m of meshes) this.w.wrecks.hideTarget(m); if (p.solid) { this.unblock(p.solid); p.solid = null; } };
		return p;
	}
	private discard(p: Part): void { this.rubble.drop(p.body); const c = p.meshes[0]?.userData.heavy as Cell | undefined; if (c) this.packs.remove(c.asm, p); p.group.removeFromParent(); for (const m of p.meshes) this.w.wrecks.removeTarget(m); }

	// ------------------------------------------------------------------------------------------------ the stages

	/** Where a thing breaks. Pieces come out in the order of the list; the first cut takes the part next to the blow. */
	private cuts(c: Cell, r: HeavyRecord, box: THREE.Box3, rng: () => number): Array<{ cut: Cut; of: number; loose?: boolean }> {
		const s = box.getSize(new THREE.Vector3()), m = box.getCenter(new THREE.Vector3()), [hx, hz] = this.home(c), h = new THREE.Vector3(r.at[0] + hx, r.at[1], r.at[2] + hz);
		if (r.at[0] === 0 && r.at[1] === 0) h.set(m.x + (rng() - 0.5) * s.x * 0.4, box.max.y, m.z + (rng() - 0.5) * s.z * 0.4);
		h.clamp(box.min, box.max);
		const long = s.x > s.z ? 0 : 2, L = s.getComponent(long), u = new THREE.Vector3().setComponent(long, 1), W = new THREE.Vector3().setComponent(2 - long, 1);
		const soft = c.kind === "seat" || c.kind === "chair", metal = c.material === "metal" || c.kind === "machine", amp = metal ? 0.005 : soft ? 0.01 : 0.02;
		const cut = (n: THREE.Vector3, at: THREE.Vector3) => makeCut(n, at, rng, amp, metal ? 0.05 : 0.055, Math.max(1.4, s.length() * 0.6), !metal && !soft);
		const tilt = (k: number) => (rng() - 0.5) * k;
		if (c.kind === "chair" || (c.kind === "seat" && s.y > 0.6)) {
			// The back is on the side on which the upper half stands.
			const back = c.front ? c.front.clone().negate() : backOf(c.chunk!, m, box);
			const seat = c.kind === "chair" ? 0.47 : box.min.y + s.y * 0.42, depth = Math.abs(back.x) > 0.7 ? s.x : s.z;
			const at = m.clone().addScaledVector(back, depth * (c.kind === "chair" ? 0.27 : 0.2));
			const list: Array<{ cut: Cut; of: number; loose?: boolean }> = [{ cut: cut(back.clone().addScaledVector(UP, 0.22), at.setY(seat)), of: 0 }];
			if (c.kind === "chair") list.push({ cut: cut(UP.clone().add(new THREE.Vector3(tilt(0.2), 0, tilt(0.2))), m.clone().setY(0.4)), of: 1 });
			else list.push({ cut: cut(u.clone().add(new THREE.Vector3(tilt(0.4), tilt(0.3), tilt(0.4))), h.clone().lerp(m, 0.5)), of: 1 });
			return list;
		}
		if (c.kind === "frame") {
			const a = m.clone(), b = m.clone();
			a.setComponent(long, box.min.getComponent(long) + 0.13); b.setComponent(long, box.max.getComponent(long) - 0.13);
			return [{ cut: cut(u.clone().negate().addScaledVector(UP, 0.12), a.setY(box.max.y - 0.2)), of: 0 }, { cut: cut(u.clone().addScaledVector(UP, 0.12), b.setY(box.max.y - 0.2)), of: 1 }];
		}
		if (c.kind === "case" && c.front) {
			// The front comes off as one plate; the body behind it splits where it was hit.
			const face = m.clone().addScaledVector(c.front, (Math.abs(c.front.x) > 0.7 ? s.x : s.z) / 2 - 0.085);
			return [{ cut: cut(c.front, face), of: 0 }, { cut: cut(UP.clone().addScaledVector(W, tilt(0.7)).addScaledVector(u, tilt(0.7)), m.clone().setY(THREE.MathUtils.clamp(h.y, box.min.y + s.y * 0.35, box.min.y + s.y * 0.62))), of: 1 }];
		}
		const list: Array<{ cut: Cut; of: number; loose?: boolean }> = [];
		// A corner or an edge next to the blow breaks off first.
		const n = new THREE.Vector3(h.x - m.x, 0, h.z - m.z);
		if (n.lengthSq() < 0.01) n.copy(W).multiplyScalar(rng() < 0.5 ? 1 : -1).addScaledVector(u, tilt(1));
		n.normalize().addScaledVector(u, tilt(0.7)).normalize();
		const reach = Math.abs(n.x) * s.x / 2 + Math.abs(n.z) * s.z / 2, bite = Math.min(0.3, 0.16 + 0.1 * L);
		if (L > 0.7) list.push({ cut: cut(n.clone().addScaledVector(UP, 0.15), m.clone().addScaledVector(n, Math.max(reach - bite, n.dot(h.clone().sub(m)) - 0.1)).setY(box.max.y)), of: 0, loose: true });
		const main = m.clone(), q = h.getComponent(long) - m.getComponent(long);
		main.setComponent(long, m.getComponent(long) + THREE.MathUtils.clamp(q, -0.2 * L, 0.2 * L)).setY(box.max.y);
		const boxy = c.kind === "counter" || c.kind === "light";
		list.push({ cut: cut(u.clone().addScaledVector(W, tilt(0.7)).addScaledVector(UP, boxy ? (rng() < 0.5 ? -1 : 1) * (0.5 + rng() * 0.4) : tilt(0.25)), main), of: list.length });
		if (L > 1.1 || boxy) list.push({ cut: cut(W.clone().addScaledVector(u, tilt(0.9)).addScaledVector(UP, boxy ? 0.9 : tilt(0.3)), m.clone().setY(box.min.y + s.y * (boxy ? 0.45 : 1))), of: list.length });
		return list;
	}

	/** Shows a thing in the stage that the ledger gives it. */
	private show(c: Cell, dir: THREE.Vector3 | null, quiet: boolean, from: Stage = 0, punch = 0.6, h?: SurfaceHit): void {
		const { ledger, props, fx } = this.w, r = ledger.records.get(c.key)!, rng = seeded(`${c.key}#break`);
		const push = dir ? new THREE.Vector3(dir.x, 0, dir.z).normalize() : v3(r.dir).setY(0).normalize();
		const riders = r.stage === 3 ? this.clearTop(c, push, quiet) : [];
		this.take(c.asm);
		if (c.whole) { this.discard(c.whole); c.whole = null; }
		if (!c.chunk || isEmpty(c.chunk)) { if (r.stage === 3) this.gone(c); return; }
		const fresh = !c.parts.length, { box } = shapeOf(c.chunk), [hx, hz] = c.asm.chair && this.quiet && r.moved ? r.home : this.home(c), shift = this.quiet && !c.asm.chair ? [hx - r.home[0], hz - r.home[1]] : [0, 0];
		if (fresh) {
			for (const d of r.dents) dent(c.chunk, new THREE.Vector3(d[0]! + hx, d[1], d[2]! + hz), new THREE.Vector3(d[3], d[4], d[5]), d[6]!, d[7]!, rng);
			let pieces: Array<{ chunk: Chunk; loose: boolean }> = [{ chunk: c.chunk, loose: false }];
			for (const { cut, of, loose } of this.cuts(c, r, box, rng)) {
				const p = pieces[Math.min(of, pieces.length - 1)]!, [a, b] = cutChunk(p.chunk, cut, rng);
				if (isEmpty(a) || isEmpty(b)) continue;
				pieces = pieces.flatMap((q) => (q === p ? [{ chunk: a, loose: Boolean(loose) }, { chunk: b, loose: false }] : [q]));
			}
			// The order in the list decides which rest pose belongs to which piece.
			for (const p of pieces) c.parts.push(this.part(c, p.chunk, p.loose));
			this.crack(c, box, rng);
		}
		for (const o of riders) c.parts.push(o);
		const pivot = (p: Part) => p.body.pivot;
		if (quiet) {
			c.parts.forEach((p, i) => {
				const at = r.rest?.[i];
				if (at) this.rubble.put(p.body, [at[0]! + shift[0]! + r.home[0], at[1]!, at[2]! + shift[1]! + r.home[1], ...at.slice(3)]);
				else if (r.stage === 3 || p.loose) this.rubble.settleNow(p.body, rng);
				this.landed(c, p);
			});
			if (!c.asm.chair) r.home = [hx, hz];
			if (r.stage === 3) this.gone(c);
			return;
		}
		props.clearDecals(box.clone().expandByScalar(0.03));
		const mid = box.getCenter(new THREE.Vector3()), at = h?.pos ?? mid, look = CHIPS[c.material] ?? CHIPS.wood!;
		if (r.stage === 2) {
			for (const p of c.parts) if (p.loose) this.free(c, p, push.clone().multiplyScalar(0.5 * punch + 0.2).add(new THREE.Vector3((rng() - 0.5) * 0.6, 0.3, (rng() - 0.5) * 0.6)), new THREE.Vector3((rng() - 0.5) * 4, (rng() - 0.5) * 2, (rng() - 0.5) * 4));
			this.w.crumbs.scatter(at, h?.normal ?? UP, look, 22, 1.4, 0.3);
			fx.dust(at, h?.normal ?? UP, look[0]!, true);
			this.save(c);
			return;
		}
		if (from < 3) {
			this.w.crumbs.scatter(at, UP, look, 40, 1.7, 0.45);
			for (let i = 0; i < 3; i++) fx.dust(new THREE.Vector3(box.min.x + rng() * (box.max.x - box.min.x), mid.y * (0.4 + rng() * 0.8), box.min.z + rng() * (box.max.z - box.min.z)), UP, look[0]!, true);
			props.onImpact?.({ pos: { x: mid.x, y: mid.y, z: mid.z }, speed: 6, material: "stone", kind: "mug", broke: true, sound: c.material });
		}
		this.gone(c);
		const tall = c.kind === "case" || c.kind === "frame", lean = c.front ?? push, k = 0.35 + punch * 0.9;
		c.parts.forEach((p, i) => {
			if (p.loose && !p.body.lying) return;
			const out = pivot(p).clone().sub(mid).setY(0), v = push.clone().multiplyScalar(k * 0.8).addScaledVector(out.lengthSq() > 1e-4 ? out.normalize() : out, 0.35 * k + rng() * 0.3);
			const w = new THREE.Vector3((rng() - 0.5) * 1.6, (rng() - 0.5) * 1.2, (rng() - 0.5) * 1.6);
			if (tall) {
				// It goes over its lower edge, so the middle moves as fast as the turn asks for.
				const way = c.kind === "frame" ? push.clone().multiplyScalar(rng() < 0.75 ? 1 : -1) : lean, turn = (c.kind === "frame" ? 1.3 : 2.5) + rng() * 0.9;
				w.addScaledVector(new THREE.Vector3().crossVectors(UP, way), turn); v.addScaledVector(way, turn * Math.max(0.2, pivot(p).y) * 0.9);
			} else if (c.kind === "seat") {
				// The back folds over the seat; the halves of the seat drop apart.
				if (i === 0) { w.addScaledVector(new THREE.Vector3().crossVectors(UP, lean), 3.2); v.addScaledVector(lean, 1.3).setY(1.1); }
				else { w.addScaledVector(new THREE.Vector3().crossVectors(UP, out), 1.8 + rng()); v.y += 0.9; }
			} else if (c.kind === "table" && c.asm.cells.length === 1) { const turn = 2.6 + rng(); w.addScaledVector(new THREE.Vector3().crossVectors(UP, push), turn); v.addScaledVector(push, turn * pivot(p).y * 0.8); }
			else if (c.kind === "counter") w.addScaledVector(new THREE.Vector3().crossVectors(UP, push), 1.3 + rng() * 1.2);
			else if (c.kind === "chair") { v.addScaledVector(push, 0.9 * k); v.y += 0.8 * k; w.multiplyScalar(2.4); }
			this.free(c, p, v, w);
		});
		this.rubble.refresh(c.box);
		this.w.startle(mid.x, mid.z);
	}

	/** The split: halves that sag to the crack, a back that hangs, a door that stands open. */
	private crack(c: Cell, box: THREE.Box3, rng: () => number): void {
		const mid = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
		c.parts.forEach((p, i) => {
			if (p.loose) return;
			const out = p.body.pivot.clone().sub(mid).setY(0), q = p.body.quat, hinge = p.body.pivot.clone();
			if (out.lengthSq() < 1e-5) return;
			out.normalize();
			const axis = new THREE.Vector3().crossVectors(UP, out), far = Math.max(...p.body.hull.map((v) => v.dot(out)));
			if (c.kind === "chair" || c.kind === "seat") {
				if (i) return;
				// The back leans away from its broken joint.
				hinge.setY(p.body.pivot.y + Math.min(...p.body.hull.map((v) => v.y)));
				q.setFromAxisAngle(axis, 0.2 + rng() * 0.1);
			} else if (c.kind === "case") {
				if (i) return;
				// The door hangs on one hinge.
				const side = new THREE.Vector3().crossVectors(UP, out), w = Math.max(...p.body.hull.map((v) => v.dot(side)));
				hinge.addScaledVector(side, w);
				q.setFromAxisAngle(UP, 0.2 + rng() * 0.12).multiply(new THREE.Quaternion().setFromAxisAngle(out, 0.02));
			} else if (c.kind === "frame") { if (i !== 0) return; hinge.setY(0); q.setFromAxisAngle(axis, 0.03); }
			else {
				const boxy = c.kind === "counter" || c.kind === "light" || box.min.y > 0.3, sag = boxy ? -0.012 : 0.035 + rng() * 0.02;
				hinge.addScaledVector(out, far).setY(box.min.y);
				q.setFromAxisAngle(axis, sag / Math.max(0.3, Math.min(s.length(), far * 2)));
			}
			// Turned about the hinge.
			p.body.pos.copy(p.body.pivot).sub(hinge).applyQuaternion(q).add(hinge);
			this.rubble.draw(p.body);
			this.landed(c, p);
		});
	}

	private free(c: Cell, p: Part, vel: THREE.Vector3, spin: THREE.Vector3): void {
		p.body.onRest = () => { this.landed(c, p); this.save(c); };
		this.rubble.launch(p.body, vel, spin);
	}

	/** Its place is final: hits can find it, and a large one is in the way. */
	private landed(c: Cell, p: Part): void {
		p.group.updateMatrixWorld(true);
		for (const m of p.meshes) this.w.wrecks.addTarget(m);
		// A fallen door frame is thin bars around nothing: one steps over it.
		if (c.kind === "frame" || this.w.ledger.stage(c.key) < 3 || !this.solids) return;
		const b = new THREE.Box3(), q = new THREE.Vector3();
		for (const h of p.body.hull) b.expandByPoint(q.copy(h).applyQuaternion(p.body.quat).add(p.body.pos));
		const inset = 0.12;
		if (b.max.y < 0.42 || b.max.x - b.min.x < 0.4 || b.max.z - b.min.z < 0.4 || p.solid) return;
		// Nobody gets locked into a wreck.
		if (this.player && holds(b, this.player.x, 0.5, this.player.z, 0.25)) return;
		p.solid = { minX: b.min.x + inset, maxX: b.max.x - inset, minZ: b.min.z + inset, maxZ: b.max.z - inset, maxY: Math.min(b.max.y, 1.4), label: "wreck" };
		this.solids.add(p.solid as AABB & { maxY: number });
		this.w.onSolids();
	}
	player: { x: number; z: number } | null = null;
	private unblock(b: AABB): void { const l = this.solids?.boxes; if (!l) return; const i = l.indexOf(b); if (i >= 0) l.splice(i, 1); this.solids!.grid.lower(b, 0); this.w.onSolids(); }

	private save(c: Cell): void { const r = this.w.ledger.records.get(c.key); if (r) r.rest = c.parts.map((p) => { const q = this.rubble.pose(p.body); q[0]! -= r.home[0]; q[2]! -= r.home[1]; return q; }); }

	// ------------------------------------------------------------------------------------------------ what stood on it, and the way

	private clearTop(c: Cell, dir: THREE.Vector3, quiet: boolean): Part[] {
		const { breakables, wrecks, props, arch } = this.w, top = c.kind === "desk" ? 0.745 : c.box.max.y, zone = c.box.clone();
		zone.min.x += 0.02; zone.min.z += 0.02; zone.max.x -= 0.02; zone.max.z -= 0.02;
		zone.max.y = top + 0.75;
		if (c.kind === "frame" || c.kind === "chair" || c.box.min.y > 0.3) { if (c.box.min.y > 0.3) zone.min.y = c.box.min.y - 0.02; else return []; }
		const riders: Part[] = [], mid = new THREE.Vector3(), list = [...(arch.userData.fixtures as Fixture[]), ...(arch.userData.liveFixtures as () => Fixture[])()];
		for (const f of list) {
			wrecks.boxOf(f).getCenter(mid);
			if (!zone.containsPoint(mid)) continue;
			wrecks.fell(f, dir, quiet);
			// A terminal without a cable to a desk is no loose object. It falls as one piece.
			if (f.kind === "crt") { const p = this.rider(c, f.objects!); if (p) riders.push(p); }
		}
		for (const k of c.desks) if (c.kind === "desk") wrecks.fellTerminal(k, dir, quiet);
		let loud = quiet ? 0 : 1;
		for (const o of breakables.objects) { if (o.broken) continue; o.box.getCenter(mid); if (!zone.containsPoint(mid)) continue; if (loud-- > 0) { wrecks.breakObject(o, dir); continue; }
			breakables.smash(o);
			// Bodies for all of these would stop the picture, so the rest is only seen.
			if (!quiet) { props.clearDecals(o.box); this.w.crumbs.scatter(o.box.getCenter(mid), UP, [...new Set(o.parts.map((p) => p.color))], 12, 1.3, 0.12); }
		}
		for (const a of this.things) for (const q of a.cells) {
			if (q === c || a.chair || this.w.ledger.stage(q.key) === 3 || Math.abs(q.box.min.y - top) > 0.07) continue;
			q.box.getCenter(mid);
			if (!holds(zone, mid.x, top, mid.z)) continue;
			const from = this.w.ledger.fell(q.key, this.home(q), [dir.x, dir.y, dir.z]);
			this.show(q, dir, quiet, from, 0.3);
		}
		props.freeSupport(new THREE.Box3(new THREE.Vector3(c.box.min.x, c.box.min.y, c.box.min.z), new THREE.Vector3(c.box.max.x, c.kind === "desk" ? 1.36 : top, c.box.max.z)));
		if (c.key.startsWith("boss-desk")) { const f = arch.getObjectByName("BossDeskFolders"); if (f) f.visible = false; }
		if (c.key.startsWith("conference-table")) this.hideLaptops();
		// Rings, cables and labels that lay on it.
		const skin = zone.clone(); skin.min.y = top - 0.03;
		this.erase(skin);
		if (c.front) this.erase(c.box.clone().expandByScalar(0.35), /^Dressing_Grime/);
		const shade = arch.getObjectByName("ContactShadowDecals") as THREE.InstancedMesh | undefined;
		if (shade) for (let i = 0, m = new THREE.Matrix4(); i < shade.count; i++) { shade.getMatrixAt(i, m); mid.setFromMatrixPosition(m); if (holds(c.asm.box, mid.x, 0.5, mid.z) && c.asm.cells.every((q) => this.w.ledger.stage(q.key) === 3)) { shade.setMatrixAt(i, m.makeScale(0, 0, 0)); shade.instanceMatrix.needsUpdate = true; } }
		return riders;
	}

	/** A whole object that stood on the furniture, as a piece. */
	private rider(c: Cell, objects: readonly THREE.Object3D[]): Part | null {
		const chunk = emptyChunk();
		for (const o of objects) { o.updateWorldMatrix(true, true); o.traverse((q) => {
			const m = q as THREE.Mesh;
			if (!m.isMesh || !shown(m) || Array.isArray(m.material) || m.material.transparent) return;
			const g = m.geometry, n = g.index ? g.index.count : g.attributes.position!.count;
			chunk.refs.set(makeSource(m, -1, m.material, () => ({ surface: "plastic", color: 0x3a3d3c })), Array.from({ length: n }, (_, i) => (g.index ? g.index.getX(i) : i)));
		}); }
		if (isEmpty(chunk)) return null;
		for (const o of objects) o.visible = false;
		return this.part(c, chunk, false);
	}

	/** Takes flat leftovers of the merged dressing out of a space. */
	private erase(box: THREE.Box3, which = /^Dressing_(Matte|Satin|Metal|Print|Walnut|Grime|Glass)/): void {
		const p = new THREE.Vector3();
		this.w.dressing.traverse((o) => {
			const m = o as THREE.Mesh;
			if (!m.isMesh || !which.test(o.name)) return;
			const g = m.geometry, ix = g.index!, pos = g.attributes.position!;
			if (!boundsOf(m).intersectsBox(box)) return;
			const out: number[] = [];
			for (let i = 0; i < ix.count; i += 3) {
				let inside = true;
				for (let j = 0; j < 3 && inside; j++) inside = box.containsPoint(p.fromBufferAttribute(pos, ix.getX(i + j)));
				if (inside && ix.getX(i) !== ix.getX(i + 1)) out.push(i);
			}
			if (out.length) this.cutOut(m, out);
		});
	}

	/** No laptop stands on a table that is gone. People who join a meeting later bring none either. */
	hideLaptops(): void {
		const p = new THREE.Vector3(), gone = this.tablesGone;
		if (!gone.length) return;
		this.w.arch.traverse((o) => {
			if (!o.name.startsWith("ConferenceLaptops")) return;
			for (const q of o.children) { q.getWorldPosition(p); if (gone.some((b) => p.x > b.minX - 0.1 && p.x < b.maxX + 0.1 && p.z > b.minZ - 0.1 && p.z < b.maxZ + 0.1)) q.visible = false; }
		});
	}

	/** The way is free, and whoever worked there knows it. */
	private gone(c: Cell): void {
		if (c.kind === "desk" || c.kind === "chair") for (const k of c.desks) this.w.onSeatGone(k);
		if (c.key.startsWith("conference-table")) this.w.onTableGone(this.boxOf(c));
		if (c.kind !== "frame" && !c.asm.chair) this.clearWay(c);
	}
	private clearWay(c: Cell): void {
		const s = this.solids;
		if (!s) return;
		const { min, max } = c.asm.box;
		s.remove(min.x, max.x, min.z, max.z, 0);
		for (const q of c.asm.cells) if (q.solid) { this.unblock(q.solid); q.solid = null; }
		for (const q of c.asm.cells) if (this.w.ledger.stage(q.key) < 3) { q.solid = this.boxOf(q); s.add(q.solid as AABB & { maxY: number }); }
		for (const q of c.asm.cells) for (const p of q.parts) if (p.solid) { p.solid = null; this.landed(q, p); }
		this.rubble.refresh(null);
		this.w.onSolids();
	}
	private boxOf(c: Cell): AABB {
		const e = 0.05;
		if (c.reach) { const b = c.box.clone(), f = c.front!, r = c.reach; if (f.x > 0.5) b.max.x -= r; else if (f.x < -0.5) b.min.x += r; else if (f.z > 0) b.max.z -= r; else b.min.z += r; return { minX: b.min.x + e, maxX: b.max.x - e, minZ: b.min.z + e, maxZ: b.max.z - e, minY: 0, maxY: b.max.y, label: "part" }; }
		return { minX: c.box.min.x + e, maxX: c.box.max.x - e, minZ: c.box.min.z + e, maxZ: c.box.max.z - e, minY: 0, maxY: c.kind === "desk" ? 0.745 : c.box.max.y, label: c.kind === "desk" || c.kind === "table" ? "desk-part" : "part" };
	}

	/** The floor has its collision now: replay what is gone. */
	attach(solids: SolidWorld): void {
		this.solids = solids;
		for (const a of this.things) { const down = a.cells.filter((c) => this.w.ledger.stage(c.key) === 3); if (down.length && down[0]!.kind !== "frame" && !a.chair) this.clearWay(down[0]!); for (const c of down) for (const p of c.parts) if (p.body.lying) this.landed(c, p); }
	}
	/** Walls broke. Wrecks that leaned there move on, and a door frame falls when hardly anything around it holds it. */
	wallsChanged(walls: ReadonlyArray<{ cx: number; cz: number; width: number; depth: number; height: number; baseY?: number }>, broken: ReadonlyArray<{ alongX: boolean; u0: number; mid: number; length: number; y0: number; height: number; thick: number }>): void {
		this.rubble.refresh(null);
		for (const w of broken) { const h = w.thick / 2, y = w.y0 + w.height, e = w.u0 + w.length; this.rubble.lean(w.alongX ? new THREE.Box3(new THREE.Vector3(w.u0, 0, w.mid - h), new THREE.Vector3(e, y, w.mid + h)) : new THREE.Box3(new THREE.Vector3(w.mid - h, 0, w.u0), new THREE.Vector3(w.mid + h, y, e))); }
		const at = (x: number, y: number, z: number) => walls.some((w) => Math.abs(x - w.cx) < w.width / 2 && Math.abs(z - w.cz) < w.depth / 2 && y > (w.baseY ?? 0) && y < (w.baseY ?? 0) + w.height);
		for (const a of this.things) for (const c of a.cells) {
			if (c.kind !== "frame" || this.w.ledger.stage(c.key) === 3) continue;
			const { min, max } = c.box, x = (min.x + max.x) / 2, z = (min.z + max.z) / 2, wide = max.x - min.x > max.z - min.z;
			let held = 0;
			for (const s of [-1, 1]) for (const y of [0.5, 1.2, 1.9]) if (wide ? at(s < 0 ? min.x - 0.12 : max.x + 0.12, y, z) : at(x, y, s < 0 ? min.z - 0.12 : max.z + 0.12)) held++;
			if (held > 1) continue;
			const dir = wide ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
			this.show(c, dir, false, this.w.ledger.fell(c.key, this.home(c), [dir.x, dir.y, dir.z]), 0.3);
		}
	}

	/** For falling people: the plan still lists furniture that is gone. */
	private standing(b: AABB): readonly AABB[] {
		if (!b.label || b.label.startsWith("wall")) return [b];
		const x = (b.minX + b.maxX) / 2, z = (b.minZ + b.maxZ) / 2;
		const a = this.things.find((q) => !q.chair && q.cells[0]!.kind !== "frame" && holds(q.box, x, 0.3, z) && Math.abs(q.box.max.x - q.box.min.x - (b.maxX - b.minX)) < 0.3);
		if (!a || !a.cells.some((c) => this.w.ledger.stage(c.key) === 3)) return [b];
		return a.cells.filter((c) => this.w.ledger.stage(c.key) < 3).map((c) => (c.solid ??= this.boxOf(c)));
	}
	get tablesGone(): AABB[] { return this.things.flatMap((a) => a.cells.filter((c) => c.key.startsWith("conference-table") && this.w.ledger.stage(c.key) === 3).map((c) => this.boxOf(c))); }
	get seatsGone(): string[] { return this.things.flatMap((a) => a.cells.filter((c) => (c.kind === "desk" || c.kind === "chair") && this.w.ledger.stage(c.key) === 3).flatMap((c) => c.desks)); }

	// ------------------------------------------------------------------------------------------------ lift

	private dentLift(l: { mesh: THREE.Mesh; key: string }, h: SurfaceHit, dir: THREE.Vector3, weapon: HeavyWeapon): void {
		const home = l.mesh.getWorldPosition(new THREE.Vector3()), at: [number, number, number] = [h.pos.x - home.x, h.pos.y - home.y, h.pos.z - home.z];
		this.w.ledger.strike(l.key, "lift", weapon, [home.x, home.z], at, [dir.x, dir.y, dir.z]);
		if (weapon === "saw") return;
		const big = weapon === "heavy" ? 1 : weapon === "bat" ? 0.6 : 0, d = [...at, -h.normal.x, -h.normal.y, -h.normal.z, big ? 0.2 + 0.16 * big : 0.05, big ? 0.02 + 0.028 * big : 0.008], r = this.w.ledger.records.get(l.key)!;
		if (r.dents.length > 24) return;
		r.dents.push(d);
		this.bend(l.mesh, d);
	}
	private bend(mesh: THREE.Mesh, d: number[]): void {
		mesh.updateWorldMatrix(true, false);
		const home = mesh.getWorldPosition(new THREE.Vector3()), c = emptyChunk(), src = makeSource(mesh, -1, mesh.material as THREE.Material, () => ({ surface: "metal", color: 0x9aa2a4 })), g = mesh.geometry, n = g.index ? g.index.count : g.attributes.position!.count;
		c.refs.set(src, Array.from({ length: n }, (_, i) => (g.index ? g.index.getX(i) : i)));
		dent(c, new THREE.Vector3(d[0]! + home.x, d[1]! + home.y, d[2]! + home.z), new THREE.Vector3(d[3], d[4], d[5]), d[6]!, d[7]!, seeded(`${d[0]},${d[1]}`));
		const rest = c.refs.get(src);
		if (rest) { c.refs.delete(src); const l = c.cut.get(src) ?? []; for (const i of rest) { const o = worldOf(src, i), v = [src.pos[o]!, src.pos[o + 1]!, src.pos[o + 2]!]; for (const [, a] of src.attrs) for (let k = 0; k < a.itemSize; k++) v.push((a as THREE.BufferAttribute).getComponent(i, k)); l.push(v); } c.cut.set(src, l); }
		const made = meshesOf(c, this.core)[0];
		if (!made) return;
		if (!this.swapped.has(mesh)) this.swapped.set(mesh, g); else g.dispose();
		mesh.geometry = made.geometry;
		mesh.userData.jammed = true;
	}

	// ------------------------------------------------------------------------------------------------ frame

	/** `drawn`: the loading screen is gone, so everything was drawn once. */
	update(dt: number, drawn: boolean): void {
		if (this.warm.parent && drawn && ++this.warmFrames > 12) this.warm.removeFromParent();
		if (drawn && this.sorting) { const end = performance.now() + 1; do { if (this.sorting.next().done) this.sorting = null; } while (this.sorting && performance.now() < end); }
		this.rubble.update(dt);
		this.packs.update(dt);
	}

	dispose(): void {
		for (const a of this.things) for (const c of a.cells) if (c.parts.length && this.w.ledger.stage(c.key) >= 2) this.save(c);
		setStanding(null);
		this.packs.dispose();
		this.rubble.dispose();
		for (const [mesh, g] of this.swapped) { const now = mesh.geometry; mesh.geometry = g; if (now !== g) now.dispose(); }
		for (const o of this.own) o.dispose();
		this.core.dispose(); this.chips.dispose();
		this.group.clear();
	}
}

const CHIPS: Partial<Record<PropMaterial, number[]>> = { wood: [0xc79f6c, 0x8c6238, 0x6b4a30, 0xd8b98a], metal: [0x8f9496, 0x5d6063, 0xb4b9bb], plastic: [0x2b2f31, 0x55585a, 0x8a8d8e], paper: [0xd9c489, 0xcdbb86, 0x3a4a40] };
function shown(o: THREE.Object3D): boolean { for (let q: THREE.Object3D | null = o; q; q = q.parent) if (!q.visible) return false; return true; }
function boundsOf(mesh: THREE.Mesh): THREE.Box3 {
	const inst = mesh as THREE.InstancedMesh;
	if (inst.isInstancedMesh) { inst.computeBoundingBox(); return inst.boundingBox!.clone().applyMatrix4(mesh.matrixWorld); }
	if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
	return mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
}
/** Direction from the middle of a chair to its back: that is where the upper half is. */
function backOf(c: Chunk, mid: THREE.Vector3, box: THREE.Box3): THREE.Vector3 {
	let x = 0, z = 0;
	const line = box.min.y + (box.max.y - box.min.y) * 0.75;
	for (const [s, l] of c.refs) for (let i = 0; i < l.length; i += 9) { const o = worldOf(s, l[i]!); if (s.pos[o + 1]! > line) { x += s.pos[o]! - mid.x; z += s.pos[o + 2]! - mid.z; } }
	return Math.hypot(x, z) < 1e-4 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(x, 0, z).normalize();
}
