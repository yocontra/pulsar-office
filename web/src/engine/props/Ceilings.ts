/**
 * Mineral-fibre ceilings that come down tile by tile. A tile leaves a hole between its T-bars, and behind the hole is a
 * dark plenum with the slab, a duct and cable trays. The first hole in a room cuts its one ceiling sheet into modules.
 */
import * as THREE from "three";
import { Batch, mat } from "./PropKit.ts";
import type { HeavyLedger, HeavyWeapon } from "./HeavyRules.ts";
import type { PropPhysics } from "./PropPhysics.ts";
import { seeded, span } from "./PropPlan.ts";
import type { Piece, Rubble } from "./Rubble.ts";
import { makePiece, type Wreckage } from "./Wreckage.ts";
import type { SurfaceHit, Wrecks, WreckFx } from "./Wrecks.ts";

export interface CeilingPlan { zoneId: string; minX: number; minZ: number; sx: number; sz: number; nx: number; nz: number; cy: number; /** Modules that hold a lamp. */ lamps: string[]; grilles: string[] }
interface Zone { plan: CeilingPlan; mesh: THREE.Mesh; plenum: THREE.Mesh; cut: boolean; whole: THREE.BufferGeometry }

const THICK = 0.019, LAP = 0.03, HIGH = 0.62;
const FACE = 0xdfe0dc, CORE = 0xb6ae9a, BACK = 0xa59d88;
const BARS = 420;
const UP = new THREE.Vector3(0, 1, 0);
const key = (i: number, j: number) => `${i}/${j}`;

/** Splits a polygon along a jagged line from side to side. */
function tear(poly: THREE.Vector2[], rng: () => number, angle: number, off: number): [THREE.Vector2[], THREE.Vector2[]] {
	const n = new THREE.Vector2(Math.cos(angle), Math.sin(angle)), t = new THREE.Vector2(-n.y, n.x), a: THREE.Vector2[] = [], b: THREE.Vector2[] = [], cross: THREE.Vector2[] = [];
	poly.forEach((p, i) => {
		const q = poly[(i + 1) % poly.length]!, fp = p.dot(n) - off, fq = q.dot(n) - off;
		(fp >= 0 ? a : b).push(p);
		if (fp >= 0 !== fq >= 0) { const c = p.clone().lerp(q, fp / (fp - fq)); a.push(c); b.push(c); cross.push(c); }
	});
	if (cross.length !== 2) return [poly, []];
	const [p, q] = cross as [THREE.Vector2, THREE.Vector2], steps = THREE.MathUtils.clamp(Math.round(p.distanceTo(q) / 0.07), 3, 7);
	const line = Array.from({ length: steps - 1 }, (_, i) => p.clone().lerp(q, (i + 1) / steps).addScaledVector(n, (rng() - 0.5) * 0.032).addScaledVector(t, (rng() - 0.5) * 0.012));
	const thread = (l: THREE.Vector2[]) => { const i = l.indexOf(p), j = l.indexOf(q); return (i + 1) % l.length === j ? [...l.slice(0, i + 1), ...line, ...l.slice(i + 1)] : [...l.slice(0, j + 1), ...[...line].reverse(), ...l.slice(j + 1)]; };
	return [thread(a), thread(b)];
}

const TILE = { front: FACE, back: BACK, layers: [[1, CORE]] } as const, STEEL = { front: 0xe2e3e1, back: 0xb9bbb9, layers: [[1, 0xc9cbc9]] } as const;
/** The painted face of a tile looks down. */
const FACE_DOWN = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);

/** Module grid of one ceiling, without the tiles that are down. Texture coordinates are the same as on the whole sheet. */
export function ceilingGrid(p: CeilingPlan, holes: ReadonlySet<string>): THREE.BufferGeometry {
	const g = new THREE.BufferGeometry(), pos: number[] = [], nor: number[] = [], uv: number[] = [], ix: number[] = [], w = p.nx * p.sx, d = p.nz * p.sz;
	const at = (i: number, n: number, s: number) => (i === 0 ? -LAP : i === n ? n * s + LAP : i * s);
	for (let j = 0; j <= p.nz; j++) for (let i = 0; i <= p.nx; i++) { const x = at(i, p.nx, p.sx), z = at(j, p.nz, p.sz); pos.push(x - w / 2, z - d / 2, 0); nor.push(0, 0, 1); uv.push(x / p.sx, z / p.sz); }
	for (let j = 0; j < p.nz; j++) for (let i = 0; i < p.nx; i++) { if (holes.has(key(i, j))) continue; const a = j * (p.nx + 1) + i, b = a + p.nx + 1; ix.push(a, a + 1, b + 1, a, b + 1, b); }
	g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(ix);
	g.boundingBox = new THREE.Box3(new THREE.Vector3(-w / 2 - LAP, -d / 2 - LAP, 0), new THREE.Vector3(w / 2 + LAP, d / 2 + LAP, 0)); g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
	return g;
}

/** Slab, side walls, a duct, pipes and hangers over one room, unlit and dark. The walls close it, so nobody looks out of the building. */
function plenum(p: CeilingPlan): THREE.BufferGeometry {
	const b = new Batch(), r = seeded(`plenum:${p.zoneId}`), w = p.nx * p.sx, d = p.nz * p.sz, x0 = p.minX, z0 = p.minZ, y = p.cy + 0.004, cx = x0 + w / 2, cz = z0 + d / 2, cube = new THREE.BoxGeometry(1, 1, 1);
	const block = (x: number, yy: number, z: number, sx: number, sy: number, sz: number, c: number) => b.add(cube, mat(x, yy, z, 0, 0, 0, [sx, sy, sz]), c);
	block(cx, y + HIGH + 0.03, cz, w + 0.1, 0.06, d + 0.1, 0x262523);
	for (const s of [-1, 1]) { block(cx + s * (w / 2 + 0.03), y + HIGH / 2, cz, 0.06, HIGH, d + 0.1, 0x1c1b1a); block(cx, y + HIGH / 2, cz + s * (d / 2 + 0.03), w + 0.1, HIGH, 0.06, 0x191817); }
	const long = w > d, L = long ? w : d, S = long ? d : w;
	const run = (o: number, yy: number, a: number, h: number, c: number) => (long ? block(cx, yy, z0 + o, L, h, a, c) : block(x0 + o, yy, cz, a, h, L, c));
	// Ribs of the steel deck run across, the duct and the pipes along the room.
	for (let q = 0.4; q < L; q += 0.62) { if (long) block(x0 + q, y + HIGH - 0.035, cz, 0.11, 0.07, S, 0x1d1c1b); else block(cx, y + HIGH - 0.035, z0 + q, S, 0.07, 0.11, 0x1d1c1b); }
	for (let o = span(r, 0.7, 1.1); o < S - 0.3; o += span(r, 2.1, 2.9)) {
		run(o, y + 0.4, 0.42, 0.26, 0x4a4c4c); run(o - 0.212, y + 0.4, 0.006, 0.27, 0x2c2d2d);
		for (let q = 0.6; q < L; q += 1.25) { if (long) block(x0 + q, y + 0.4, z0 + o, 0.03, 0.29, 0.45, 0x5b5d5d); else block(x0 + o, y + 0.4, z0 + q, 0.45, 0.29, 0.03, 0x5b5d5d); }
		if (o + 0.75 < S) { run(o + 0.62, y + 0.33, 0.055, 0.055, 0x5c2a20); run(o + 0.95, y + 0.24, 0.2, 0.012, 0x3f4141); for (const k of [-0.06, -0.02, 0.03, 0.07]) run(o + 0.95 + k, y + 0.255, 0.022, 0.022, [0x23303a, 0x3a3a38, 0x5a5648, 0x222222][Math.floor(r() * 4)]!); }
	}
	for (let i = 0.6; i < p.nx; i += 2) for (let j = 0.6; j < p.nz; j += 2) block(x0 + i * p.sx, y + HIGH / 2, z0 + j * p.sz, 0.004, HIGH, 0.004, 0x595a58);
	return b.geometry();
}

export class Ceilings {
	private readonly zones: Zone[] = [];
	private readonly darkMat = new THREE.MeshBasicMaterial({ vertexColors: true });
	/** Outlines around their own middle, and where that middle is in the tile. */
	private readonly shapes: Array<{ outline: Array<[number, number]>; at: THREE.Vector3 }> = [];
	private readonly bars: THREE.InstancedMesh;
	private readonly barAt = new Map<string, number>();
	private readonly own: Array<{ dispose(): void }> = [];
	private readonly grilles: THREE.InstancedMesh | null;
	private readonly warm = new THREE.Group();
	private warmFrames = 0;
	/** Shape 0 is a whole tile, 1-2 two halves, 3-6 four parts, 7-9 crumbs. */
	constructor(private readonly root: THREE.Object3D, private readonly fittings: THREE.Object3D, private readonly debris: THREE.Group, private readonly wrecks: Wrecks, private readonly props: PropPhysics, private readonly wreckage: Wreckage, private readonly rubble: Rubble, private readonly ledger: HeavyLedger, private readonly fx: WreckFx) {
		const rng = seeded("ceiling-tile"), h = 0.288, sq = [[-h, -h], [h, -h], [h, h], [-h, h]].map(([x, y]) => new THREE.Vector2(x, y));
		const [a, b] = tear(sq, rng, 0.35, 0.04), [c, d] = tear(sq, rng, 1.2, -0.03), [c1, c2] = tear(c, rng, 2.7, 0.02), [d1, d2] = tear(d, rng, 2.6, -0.05);
		const crumb = () => { const n = 6 + Math.floor(rng() * 3), q = 0.03 + rng() * 0.035; return Array.from({ length: n }, (_, i) => new THREE.Vector2(Math.cos((i / n) * 6.283), Math.sin((i / n) * 6.283)).multiplyScalar(q * (0.6 + rng() * 0.6))); };
		// The whole tile has lost a corner to the bar that held it.
		const [body] = tear(sq, rng, 0.8, -0.36);
		for (const poly of [body, a, b, c1, c2, d1, d2, crumb(), crumb(), crumb()]) {
			const mid = poly.reduce((m, q) => m.add(q), new THREE.Vector2()).divideScalar(poly.length);
			this.shapes.push({ outline: poly.slice(0, 12).map((q) => [q.x - mid.x, q.y - mid.y]), at: new THREE.Vector3(mid.x, 0, mid.y) });
		}
		const bar = new Batch().add(new THREE.BoxGeometry(1, 0.003, 0.024), mat(0, 0.0005, 0)).add(new THREE.BoxGeometry(1, 0.036, 0.003), mat(0, 0.02, 0)).geometry();
		const grid = root.children.find((o) => (o as THREE.InstancedMesh).isInstancedMesh && !o.name.startsWith("LightLenses")) as THREE.InstancedMesh | undefined;
		const steel = (grid?.material ?? new THREE.MeshStandardMaterial({ color: 0xe2e3e1 })) as THREE.Material;
		this.bars = new THREE.InstancedMesh(bar, steel, BARS); this.bars.count = 0; this.bars.frustumCulled = false; this.bars.name = "CeilingBars"; this.bars.userData.everyRoom = true; this.bars.raycast = () => {};
		root.add(this.bars); this.own.push(bar, this.bars);
		this.grilles = (root.children.find((o) => o.userData.grilles) as THREE.InstancedMesh | undefined) ?? null;
		for (const o of [...root.children]) {
			const plan = o.userData.ceiling as CeilingPlan | undefined;
			if (!plan) continue;
			const g = plenum(plan), dark = new THREE.Mesh(g, this.darkMat);
			dark.name = "CeilingPlenum"; dark.visible = false; dark.raycast = () => {};
			root.add(dark); this.own.push(g);
			this.zones.push({ plan, mesh: o as THREE.Mesh, plenum: dark, cut: false, whole: (o as THREE.Mesh).geometry });
		}
		this.own.push(this.darkMat);
		this.heat();
		for (const z of this.zones) { const down = ledger.tiles.get(z.plan.zoneId); if (down?.size) this.redraw(z); }
	}

	/** An empty triangle with the plenum material, and one bar without size, so that shaders and buffers are ready. */
	private heat(): void {
		const e = new THREE.BufferGeometry();
		for (const k of ["position", "normal", "color"]) e.setAttribute(k, new THREE.BufferAttribute(new Float32Array(9), 3));
		e.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(6), 2));
		const o = new THREE.Mesh(e, this.darkMat); o.frustumCulled = false; o.name = "HeavyWarm"; o.raycast = () => {};
		this.warm.add(o); this.own.push(e); this.debris.add(this.warm);
		const m = new THREE.Matrix4().makeScale(0, 0, 0).setPosition(0, -9, 0);
		for (const s of [this.bars]) { for (let i = 0; i < s.instanceMatrix.count; i++) s.setMatrixAt(i, m); s.count = 1; }
	}

	hit(h: SurfaceHit, dir: THREE.Vector3, weapon: HeavyWeapon): boolean {
		const z = this.zones.find((q) => q.mesh === h.mesh);
		if (!z && !(this.grilles && h.mesh === this.grilles)) return false;
		const zone = z ?? this.zones.find(({ plan: p }) => h.pos.x > p.minX && h.pos.x < p.minX + p.nx * p.sx && h.pos.z > p.minZ && h.pos.z < p.minZ + p.nz * p.sz && Math.abs(h.pos.y - p.cy) < 0.2);
		if (!zone || weapon === "saw") return Boolean(zone);
		const p = zone.plan, i = Math.floor((h.pos.x - p.minX) / p.sx), j = Math.floor((h.pos.z - p.minZ) / p.sz);
		if (!this.fall(zone, i, j, dir, weapon === "gun" ? (Math.random() < 0.3 ? 0 : 2) : 2, weapon === "gun" ? 0.4 : 1.4, h.pos)) return true;
		// The bars around the hole have moved: what lies on them follows, at once or a little later.
		const near = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const, odds = weapon === "gun" ? 0.24 : weapon === "bat" ? 0.4 : 0.72;
		near.forEach(([a, b], k) => {
			if (Math.random() > odds) return;
			let wait = (weapon === "heavy" && k < 2 ? 0.08 : 0.35) + Math.random() * (weapon === "heavy" ? 0.7 : 2.4);
			this.props.animate((dt) => { wait -= dt; if (wait > 0) return true; if (this.alive) this.fall(zone, i + a, j + b, dir, Math.random() < 0.55 ? 0 : 1, 0.2); return false; });
		});
		return true;
	}
	private alive = true;

	/** One tile comes down: 0 whole, 1 in two, 2 in four with crumbs. */
	private fall(z: Zone, i: number, j: number, dir: THREE.Vector3, how: 0 | 1 | 2, push: number, at?: THREE.Vector3): boolean {
		const p = z.plan, k = key(i, j);
		if (i < 0 || j < 0 || i >= p.nx || j >= p.nz || p.lamps.includes(k)) return false;
		let down = this.ledger.tiles.get(p.zoneId);
		if (!down) this.ledger.tiles.set(p.zoneId, (down = new Set()));
		if (down.has(k)) return false;
		down.add(k);
		const c = new THREE.Vector3(p.minX + (i + 0.5) * p.sx, p.cy + 0.012, p.minZ + (j + 0.5) * p.sz), box = new THREE.Box3().setFromCenterAndSize(c, new THREE.Vector3(p.sx, 0.3, p.sz));
		// Marks on the bars around it go too.
		this.props.clearDecals(box.clone().expandByVector(new THREE.Vector3(0.05, 0, 0.05)));
		this.redraw(z);
		const turn = Math.floor(Math.random() * 4) * (Math.PI / 2), q = new THREE.Quaternion().setFromAxisAngle(UP, turn), r = (s: number) => (Math.random() - 0.5) * s;
		for (const s of how === 0 ? [0] : how === 1 ? [1, 2] : [3, 4, 5, 6]) {
			const out = this.shapes[s]!.at.clone().applyQuaternion(q);
			// One side lets go before the other.
			const piece = this.tile(s, c.clone().add(out), q, new THREE.Vector3(dir.x * push * 0.6 + out.x * 1.2 + r(0.3), Math.min(0, dir.y) * push * 0.3 - 0.1 - Math.random() * 0.4, dir.z * push * 0.6 + out.z * 1.2 + r(0.3)), new THREE.Vector3(r(how ? 5 : 2.6), r(2), r(how ? 5 : 2.6)));
			// Many whole tiles break when they land.
			if (how === 0 && Math.random() < 0.7) piece.breaksInto = (pos, quat, vel) => { const turn = quat.clone().multiply(FACE_DOWN.clone().invert()); return [1, 2].map((k) => this.tile(k, this.shapes[k]!.at.clone().applyQuaternion(turn).add(pos), turn, vel.clone().multiplyScalar(0.3).add(new THREE.Vector3(r(0.7), 0.3, r(0.7))), new THREE.Vector3(r(3), r(2), r(3)))); };
			this.rubble.add(piece);
		}
		if (how === 2) for (let n = 0; n < 5; n++) this.rubble.add(this.tile(7 + (n % 3), (at ?? c).clone().add(new THREE.Vector3(r(0.3), -0.02, r(0.3))), q, new THREE.Vector3(r(1.6), -Math.random(), r(1.6)), new THREE.Vector3(r(12), r(12), r(12))));
		this.rubble.scatter(at ?? c, new THREE.Vector3(0, -1, 0), [0xdfe0dc, CORE, 0xc9c3b2], how === 2 ? 26 : 9, 0.9, 0.32);
		for (let n = how === 2 ? 4 : 2; n > 0; n--) this.fx.dust(new THREE.Vector3(c.x + r(0.4), c.y - 0.05, c.z + r(0.4)), new THREE.Vector3(r(0.6), -0.7, r(0.6)), 0xd8d4c6, true);
		this.props.onImpact?.({ pos: { x: c.x, y: c.y, z: c.z }, speed: 4, material: "stone", kind: "mug", broke: true, sound: "paper" });
		this.strip(box);
		return true;
	}

	private tile(shape: number, pos: THREE.Vector3, turn: THREE.Quaternion, vel: THREE.Vector3, spin: THREE.Vector3): Piece {
		return { outline: this.shapes[shape]!.outline, thick: THICK, look: TILE, pos, quat: turn.clone().multiply(FACE_DOWN), vel, spin, density: 260, onLand: (at, speed) => { if (speed > 1.5) this.props.onImpact?.({ pos: at, speed: Math.min(4, speed), material: "stone", kind: "mug", broke: true, sound: "paper" }); } };
	}

	/** Draws the holes: the sheet without its tiles, the bars at their edges, the dark above. */
	private redraw(z: Zone): void {
		const p = z.plan, down = this.ledger.tiles.get(p.zoneId)!, old = z.mesh.geometry;
		z.mesh.geometry = ceilingGrid(p, down);
		if (z.cut) old.dispose();
		z.cut = true;
		z.plenum.visible = true;
		const m = new THREE.Matrix4(), hide = new THREE.Matrix4().makeScale(0, 0, 0).setPosition(0, -9, 0);
		for (const k of down) {
			const [i, j] = k.split("/").map(Number) as [number, number];
			for (const [side, a, b] of [["x", i, j], ["x", i, j + 1], ["z", i, j], ["z", i + 1, j]] as const) {
				const id = `${p.zoneId}:${side}${a}/${b}`, other = side === "x" ? key(a, b === j ? j - 1 : j + 1) : key(a === i ? i - 1 : i + 1, b);
				let slot = this.barAt.get(id);
				if (slot === undefined) {
					if (this.barAt.size >= BARS) continue;
					slot = this.barAt.size; this.barAt.set(id, slot); this.bars.count = Math.max(1, this.barAt.size);
					const len = side === "x" ? p.sx : p.sz;
					m.makeRotationY(side === "x" ? 0 : Math.PI / 2).scale(new THREE.Vector3(len, 1, 1)).setPosition(p.minX + (side === "x" ? a + 0.5 : a) * p.sx, p.cy, p.minZ + (side === "x" ? b : b + 0.5) * p.sz);
					this.bars.setMatrixAt(slot, m);
				}
				// A bar with nothing on either side has lost its hold.
				if (down.has(other) && slot >= 0 && seeded(id)() < 0.45) {
					this.bars.getMatrixAt(slot, m);
					if (m.elements[13]! < 0) continue;
					this.dropBar(m);
					this.bars.setMatrixAt(slot, hide);
				}
			}
			const g = this.grilles;
			if (g && p.grilles.includes(k)) for (let n = 0; n < g.count; n++) { g.getMatrixAt(n, m); if (Math.abs(m.elements[12]! - p.minX - (i + 0.5) * p.sx) < 0.1 && Math.abs(m.elements[14]! - p.minZ - (j + 0.5) * p.sz) < 0.1 && Math.abs(m.elements[13]! - p.cy) < 0.1) this.dropGrille(g, n, m.clone()); }
		}
		this.bars.instanceMatrix.needsUpdate = true;
	}

	private dropBar(at: THREE.Matrix4): void {
		if (!this.ready) return;
		const len = Math.hypot(at.elements[0]!, at.elements[2]!) / 2, q = new THREE.Quaternion(), pos = new THREE.Vector3(), r = (s: number) => (Math.random() - 0.5) * s;
		at.decompose(pos, q, new THREE.Vector3());
		pos.y += 0.014;
		this.rubble.add({ outline: [[-len, -0.012], [len, -0.012], [len, 0.012], [-len, 0.012]], thick: 0.028, look: STEEL, pos, quat: q.multiply(FACE_DOWN), vel: { x: r(0.6), y: -0.2, z: r(0.6) }, spin: { x: r(3), y: r(3), z: r(3) }, density: 1800 });
	}
	private dropGrille(g: THREE.InstancedMesh, n: number, at: THREE.Matrix4): void {
		if (!g.geometry.boundingBox) g.geometry.computeBoundingBox();
		const b = g.geometry.boundingBox!.clone().applyMatrix4(at), hull = [b.min.x, b.max.x].flatMap((x) => [b.min.y, Math.max(b.max.y, b.min.y + 0.02)].flatMap((y) => [b.min.z, b.max.z].map((z) => new THREE.Vector3(x, y, z))));
		const piece = makePiece(hull, b, "metal", 500, (m) => { g.setMatrixAt(n, new THREE.Matrix4().multiplyMatrices(m, at)); g.instanceMatrix.needsUpdate = true; });
		g.computeBoundingSphere(); g.frustumCulled = false;
		if (this.ready) this.wreckage.launch(piece, new THREE.Vector3(0.2, -0.3, 0.1), new THREE.Vector3(1.2, 0.3, 0.8));
		else this.wreckage.settleNow(piece, seeded(`grille${n}`));
	}
	/** False while the holes of an earlier visit are drawn again. */
	private get ready(): boolean { return this.warmFrames > 0; }

	/** What was screwed into the tile falls with it. */
	private strip(box: THREE.Box3): void {
		const v = new THREE.Vector3();
		this.fittings.traverse((o) => {
			const m = o as THREE.Mesh, ix = m.geometry?.index;
			if (!m.isMesh || !ix || !m.geometry.boundingBox?.intersectsBox(box)) return;
			const pos = m.geometry.attributes.position!;
			let hit = false;
			for (let i = 0; i < ix.count; i += 3) { if (!box.containsPoint(v.fromBufferAttribute(pos, ix.getX(i)))) continue; ix.setX(i + 1, ix.getX(i)); ix.setX(i + 2, ix.getX(i)); hit = true; }
			if (hit) { ix.needsUpdate = true; this.rubble.scatter(box.getCenter(v), new THREE.Vector3(0, -1, 0), [0xe6e2d4, 0xb08d45], 5, 0.6, 0.1); }
		});
	}

	update(drawn: boolean): void { if (drawn && this.warm.parent && ++this.warmFrames > 12) this.warm.removeFromParent(); }

	dispose(): void {
		this.alive = false;
		for (const z of this.zones) if (z.cut) { z.mesh.geometry.dispose(); z.mesh.geometry = z.whole; }
		for (const o of this.own) o.dispose();
	}
}
