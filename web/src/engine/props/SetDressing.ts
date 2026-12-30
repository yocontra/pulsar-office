/**
 * Decades of use, as static dressing: ceiling hardware, wiring, paper, notices and wear.
 * Everything is merged by material, so the whole floor is ten draw calls.
 */
import { roomCeilingGrid } from "../materials/ceilingGrid.ts";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { cloneTextureRepeat, type OfficeAssets } from "../AssetLoader.ts";
import { DESK_HEIGHT, DOOR_HEIGHT, type AABB, type FloorLayout } from "../FloorLayout.ts";
import { glassMaterial } from "./Glassware.ts";
import type { PropMaterial } from "../audio/synth.ts";
import { batchParts, type BreakPart } from "./Breakables.ts";
import { buildRoomStories } from "./RoomStories.ts";
import { Batch, buildGrimeAtlas, buildPrintAtlas, lathe, mat, type PrintAtlas, type Rect, tube, splitByRoom } from "./PropKit.ts";
import { CAFE_TOP_Y, CONF_TOP_Y, COUNTER_TOP_Y, CREDENZA_TOP_Y, LOBBY_BENCH, LOBBY_TABLE, pick, planProps, type PropPlan, RECEPTION_TOP_Y, type Rng, seeded, span, UMBRELLA_STAND } from "./PropPlan.ts";

export interface SetDressing {
	/** The parts of the merged meshes, for `Breakables`. */
	breakParts: () => BreakPart[];
	group: THREE.Group;
	/** Hide with the ceilings in the overview. */
	ceiling: THREE.Group;
	/** Lets PropPhysics move the notes with a terminal: `props.drive(dressing)`. */
	setTerminalPose: (deskKey: string, pose: THREE.Matrix4) => void;
	/** Shared with PropPhysics. */
	atlas: PrintAtlas;
	plan: PropPlan;
	/** Player colliders of the new lobby furniture; append to `layout.colliders`. */
	colliders: AABB[];
	update: (dt: number) => void;
	dispose: () => void;
}

const UP = -Math.PI / 2;
const CREAM = 0xd9d3c0, IVORY = 0xe6e2d4, CHAR = 0x24282a, BRASS = 0xb08d45, STEEL = 0xb4b9bb;

export function buildSetDressing(layout: FloorLayout, assets: OfficeAssets, maxAniso = 8, names?: ReadonlyMap<string, string>): SetDressing {
	const plan = planProps(layout);
	const group = new THREE.Group();
	group.name = "SetDressing";
	const ceiling = new THREE.Group();
	ceiling.name = "SetDressingCeiling";
	group.add(ceiling);
	const disposables: Array<{ dispose: () => void }> = [];

	// Name plates: up to 40 fit in the atlas; later desks share the number plate.
	const plateOf = new Map<string, string>();
	for (const d of plan.desks) {
		if (!d.slot.agentId) continue;
		const name = names?.get(d.slot.agentId)?.trim();
		plateOf.set(d.slot.key, plateOf.size < 40 ? (name ? name.toUpperCase().slice(0, 18) : `OCCUPANT ${d.slot.deskIndex + 11}-${"ABCD"[d.slot.seatIndex]}`) : "OCCUPANT");
	}
	const atlas = buildPrintAtlas(maxAniso, [...new Set([...plateOf.values(), "OCCUPANT", "PLEASE WAIT TO BE NOTICED"])]);
	const grime = buildGrimeAtlas(maxAniso);
	disposables.push(atlas.texture, grime.texture);

	const matte = new Batch(), satin = new Batch(), metal = new Batch(), print = new Batch(), walnut = new Batch(), decal = new Batch(), exit = new Batch(), pane = new Batch();
	/** Notes stuck to the terminals: they follow a terminal that is pushed. */
	const bezel = new Batch();
	const bezelOf = new Map<string, { from: number; to: number; home: THREE.Matrix4 }>();
	const cSatin = new Batch(), cMetal = new Batch(), cDecal = new Batch();
	const quad = new THREE.PlaneGeometry(1, 1);
	const cube = new THREE.BoxGeometry(1, 1, 1);
	const block = (b: Batch, x: number, y: number, z: number, sx: number, sy: number, sz: number, color: number, ry = 0) => b.add(cube, mat(x, y, z, ry, 0, 0, [sx, sy, sz]), color);

	// --- Decals -----------------------------------------------------------------------------------------
	let layer = 0;
	const lift = () => 0.0012 + (layer++ % 7) * 0.0002;
	const floorDecal = (r: Rect, x: number, y: number, z: number, w: number, d: number, yaw: number, tint = 0xffffff) =>
		decal.add(quad, mat(x, y + lift(), z, yaw, UP, 0, [w, d, 1]), tint, r);
	/** Yaw is the outward direction of the wall. */
	const wallDecal = (r: Rect, x: number, y: number, z: number, w: number, h: number, yaw: number, roll = 0) =>
		decal.add(quad, mat(x + Math.sin(yaw) * lift(), y, z + Math.cos(yaw) * lift(), yaw, 0, roll, [w, h, 1]), 0xffffff, r);

	// --- Wall pieces ------------------------------------------------------------------------------------
	const wallM = (x: number, y: number, z: number, yaw: number) => (dx: number, dy: number, dz: number, rx = 0, rz = 0, s: number | [number, number, number] = 1) =>
		new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z).multiply(mat(dx, dy, dz, 0, rx, rz, s));
	let units = 0;
	const plateGeo = new RoundedBoxGeometry(0.072, 0.116, 0.007, 1, 0.003);
	const outlet = (x: number, z: number, yaw: number, y = 0.3) => {
		const m = wallM(x, y, z, yaw);
		satin.add(plateGeo, m(0, 0, 0.0035), 0xd2c8a8);
		for (const s of [-1, 1]) {
			satin.add(cube, m(0, s * 0.024, 0.0075, 0, 0, [0.034, 0.03, 0.002]), 0xc6bb98);
			for (const k of [-1, 1]) matte.add(cube, m(k * 0.007, s * 0.024 + 0.003, 0.0088, 0, 0, [0.0028, 0.01, 0.0008]), 0x15140f);
			matte.add(cube, m(0, s * 0.024 - 0.008, 0.0088, 0, 0, [0.005, 0.005, 0.0008]), 0x15140f);
		}
		metal.add(new THREE.CylinderGeometry(0.0032, 0.0032, 0.002, 8).rotateX(Math.PI / 2), m(0, 0, 0.0075), 0x9b977f);
	};
	const plug = (x: number, z: number, yaw: number, y = 0.324) => satin.add(new RoundedBoxGeometry(0.03, 0.026, 0.034, 1, 0.005), wallM(x, y, z, yaw)(0, 0, 0.026), 0x35332c);
	const frame = (rect: Rect, x: number, y: number, z: number, yaw: number, w: number, h: number, roll: number) => Batch.as(`frame@${yaw.toFixed(4)}#${units++}`, () => {
		const m = wallM(x, y, z, yaw);
		const t = 0.017;
		const place = (dx: number, dy: number, sx: number, sy: number) => walnut.add(cube, m(Math.cos(roll) * dx - Math.sin(roll) * dy, Math.sin(roll) * dx + Math.cos(roll) * dy, 0.011, 0, roll, [sx, sy, 0.022]), 0xffffff);
		place(0, h / 2 + t / 2, w + 2 * t, t); place(0, -h / 2 - t / 2, w + 2 * t, t); place(-w / 2 - t / 2, 0, t, h); place(w / 2 + t / 2, 0, t, h);
		print.add(quad, m(0, 0, 0.009, 0, roll, [w, h, 1]), 0xffffff, rect);
	});
	const pinned = (rect: Rect, x: number, y: number, z: number, yaw: number, w: number, h: number, roll: number, tint = 0xffffff) => {
		const g = new THREE.PlaneGeometry(w, h, 3, 4);
		const p = g.attributes.position!;
		for (let i = 0; i < p.count; i++) { const k = 0.5 - p.getY(i) / h; p.setZ(i, 0.002 + 0.02 * k * k * (0.35 + Math.abs(p.getX(i)) / w)); }
		g.computeVertexNormals();
		print.add(g, wallM(x, y, z, yaw)(0, 0, 0, 0, roll), tint, rect);
		satin.add(new THREE.SphereGeometry(0.0052, 8, 6), wallM(x, y, z, yaw)(-Math.sin(roll) * h * 0.46, h * 0.46, 0.006), pickPin(rect));
	};
	const pickPin = (r: Rect) => [0x9c2a24, 0x2b5f86, 0xd8c14e, 0x2f6b4d][Math.floor(r.u * 977) % 4]!;
	const extinguisher = (x: number, z: number, yaw: number) => {
		const m = wallM(x, 1.18, z, yaw);
		const w = 0.3, h = 0.66, d = 0.13;
		const RED = 0x9e211c;
		satin.add(cube, m(0, h / 2, d / 2, 0, 0, [w, 0.02, d]), RED).add(cube, m(0, -h / 2, d / 2, 0, 0, [w, 0.02, d]), RED);
		for (const s of [-1, 1]) satin.add(cube, m((s * w) / 2, 0, d / 2, 0, 0, [0.02, h + 0.02, d]), RED).add(cube, m(s * (w / 2 - 0.016), 0, d - 0.004, 0, 0, [0.03, h, 0.012]), 0xb12a24);
		satin.add(cube, m(0, 0, 0.004, 0, 0, [w, h, 0.004]), 0x611410);
		satin.add(cube, m(0, h / 2 - 0.05, d - 0.004, 0, 0, [w, 0.09, 0.012]), 0xb12a24);
		print.add(quad, m(0, h / 2 - 0.05, d + 0.0035, 0, 0, [0.17, 0.082, 1]), 0xffffff, atlas.extinguisher);
		Batch.unit = `extinguisher#${units++}`;
		satin.add(lathe([[0, -0.21], [0.058, -0.21], [0.061, -0.2], [0.061, 0.08], [0.052, 0.12], [0.024, 0.142], [0.022, 0.16], [0, 0.16]], 24), m(0, -0.09, 0.07), 0xa9201b);
		metal.add(lathe([[0, 0], [0.018, 0], [0.018, 0.035], [0.008, 0.04], [0, 0.04]], 12), m(0, 0.07, 0.07), BRASS);
		metal.add(cube, m(0.025, 0.115, 0.07, 0, 0.25, [0.09, 0.008, 0.018]), STEEL);
		satin.add(tube([[0.01, 0.09, 0.07], [0.07, 0.07, 0.075], [0.082, -0.05, 0.075], [0.07, -0.18, 0.075]], 0.0075, 14, 7), m(0, 0, 0), 0x181818);
		Batch.unit = null;
		metal.add(new THREE.CylinderGeometry(0.009, 0.009, 0.02, 12).rotateX(Math.PI / 2), m(w / 2 - 0.02, -0.02, d + 0.008), STEEL);
	};
	const exitSign = (x: number, y: number, z: number, yaw: number, hung: boolean) => Batch.as(`exit#${units++}`, () => {
		const m = wallM(x, y, z, yaw);
		const dz = hung ? 0 : 0.034;
		satin.add(new RoundedBoxGeometry(0.36, 0.19, 0.06, 1, 0.006), m(0, 0, dz), 0xc9c8ba);
		exit.add(quad, m(0, 0, dz + 0.0308, 0, 0, [0.334, 0.166, 1]), 0xffffff, atlas.exit);
		if (hung) {
			exit.add(quad, m(0, 0, -0.0308, 0, 0, [0.334, 0.166, 1]).multiply(new THREE.Matrix4().makeRotationY(Math.PI)), 0xffffff, atlas.exit);
			for (const s of [-1, 1]) metal.add(cube, m(s * 0.12, 0.14, 0, 0, 0, [0.008, 0.1, 0.008]), STEEL);
		}
	});

	// --- Ceiling hardware ------------------------------------------------------------------------------
	const sprinklerRose = lathe([[0.013, -0.014], [0.034, -0.006], [0.037, 0], [0, 0]], 20);
	const ceilZone = (key: string, z: { minX: number; maxX: number; minZ: number; maxZ: number }, y: number, vents: boolean) => {
		const r = seeded(`${key}#ceiling`);
		const w = z.maxX - z.minX, d = z.maxZ - z.minZ;
		const grid = roomCeilingGrid(w, d), sx = w / grid.nx, sz = d / grid.nz;
		const Y = y + 0.022;
		// Every fitting sits in the centre of its own tile. Lights, grilles and the cut tiles along the walls stay free.
		const used = new Set<string>();
		for (const ix of grid.xs) for (const iz of grid.zs) used.add(`${ix}/${iz}`).add(`${ix + 1}/${iz}`);
		if (vents) for (const [ix, iz] of grid.grilles) used.add(`${ix}/${iz}`);
		const free: Array<[number, number]> = [];
		for (let i = 1; i < grid.nx - 1; i++) for (let j = 1; j < grid.nz - 1; j++) {
			if (!used.has(`${i}/${j}`)) free.push([z.minX + (i + 0.5) * sx, z.minZ + (j + 0.5) * sz]);
		}
		for (let i = free.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [free[i], free[j]] = [free[j]!, free[i]!]; }
		const take = (): [number, number] | null => { const c = free.pop(); return c ?? null; };
		const area = w * d;
		for (let i = Math.max(1, Math.round(area / 22)); i > 0; i--) {
			const c = take(); if (!c) break;
			cSatin.add(sprinklerRose, mat(c[0], Y, c[1]), IVORY);
			cMetal.add(new THREE.CylinderGeometry(0.009, 0.007, 0.03, 10), mat(c[0], Y - 0.026, c[1]), BRASS);
			for (const s of [-1, 1]) cMetal.add(cube, mat(c[0] + s * 0.01, Y - 0.05, c[1], 0.4, 0, s * 0.35, [0.003, 0.026, 0.004]), BRASS);
			cMetal.add(new THREE.CylinderGeometry(0.0185, 0.0185, 0.0018, 14), mat(c[0], Y - 0.064, c[1]), BRASS);
			cSatin.add(new THREE.CylinderGeometry(0.0028, 0.0028, 0.022, 6), mat(c[0], Y - 0.051, c[1]), 0xa6251f);
		}
		for (let i = Math.max(1, Math.round(area / 55)); i > 0; i--) {
			const c = take(); if (!c) break;
			// The older the detector, the yellower the plastic.
			cSatin.add(lathe([[0, -0.052], [0.026, -0.05], [0.034, -0.042], [0.036, -0.03], [0.052, -0.024], [0.056, 0], [0, 0]], 24), mat(c[0], Y, c[1]), pick(r, [0xded3ad, 0xe4dfcc, 0xd2c08c]));
			cSatin.add(new THREE.CylinderGeometry(0.0035, 0.0035, 0.004, 8), mat(c[0] + 0.04, Y - 0.027, c[1]), 0x9b2019);
		}
		for (let i = Math.max(1, Math.round(area / 48)); i > 0; i--) {
			const c = take(); if (!c) break;
			cSatin.add(lathe([[0.112, -0.004], [0.132, -0.009], [0.142, -0.005], [0.144, 0], [0.1, 0]], 32), mat(c[0], Y, c[1]), IVORY);
			cSatin.add(new THREE.CylinderGeometry(0.114, 0.114, 0.003, 32), mat(c[0], Y - 0.002, c[1]), 0x9c9a8d);
			for (let k = -4; k <= 4; k++) { const half = Math.sqrt(Math.max(0, 0.108 ** 2 - (k * 0.0235) ** 2)); cSatin.add(cube, mat(c[0] + k * 0.0235, Y - 0.006, c[1], 0, 0, 0, [0.005, 0.005, half * 2]), 0xd4d0c0); }
		}
		// The dust that the return grilles have pulled out of the room.
		if (vents) for (const [ix, iz] of grid.grilles) {
			cDecal.add(quad, mat(z.minX + (ix + 0.5) * sx, Y - 0.001, z.minZ + (iz + 0.5) * sz, r() * 6.28, Math.PI / 2, 0, [1.1, 1.1, 1]), 0xffffff, grime.dust);
		}
		// One leak in the whole building, over the coffee machine. Everybody knows it.
		if (key === "coffee") { const c = free[0]; if (c) cDecal.add(quad, mat(c[0] + 0.2, Y - 0.0014, c[1] - 0.16, r() * 6, Math.PI / 2, 0, [0.72, 0.62, 1]), 0xffffff, grime.leak); }
	};
	for (const room of layout.rooms) ceilZone(room.id, room, room.ceilingY, true);
	ceilZone("lobby", layout.lobby, layout.lobby.ceilingY, false);
	ceilZone("boss", layout.bossOffice, layout.bossOffice.ceilingY, true);
	ceilZone("weapons", layout.weaponsRoom, layout.weaponsRoom.ceilingY, false);
	ceilZone("coffee", layout.coffeeRoom, layout.coffeeRoom.ceilingY, true);
	for (const c of layout.conferenceRooms) ceilZone(c.id, c, c.ceilingY, true);
	{
		// The corridor ceiling is all light panels: hardware sits on the bars between them.
		const c = layout.corridor, r = seeded("corridor#ceiling");
		const n = Math.max(1, Math.round((c.maxZ - c.minZ) / 2.2)), step = (c.maxZ - c.minZ) / n;
		for (let i = 1; i < n; i++) {
			const z = c.minZ + i * step, x = span(r, -0.25, 0.25);
			if (i % 3 === 1) { cSatin.add(sprinklerRose, mat(x, c.ceilingY - 0.014, z), IVORY); cMetal.add(new THREE.CylinderGeometry(0.008, 0.0165, 0.04, 12), mat(x, c.ceilingY - 0.04, z), BRASS); }
			else if (i % 6 === 2) cSatin.add(lathe([[0, -0.045], [0.034, -0.038], [0.052, -0.02], [0.054, 0], [0, 0]], 20), mat(x, c.ceilingY - 0.014, z), 0xddd2ae);
		}
		exitSign(0.55, c.ceilingY - 0.21, c.maxZ - 1.2, 0, true);
		exitSign(-0.4, c.ceilingY - 0.21, c.minZ + 3.4, 0, true);
	}

	// --- Paper stacks ----------------------------------------------------------------------------------
	for (const s of plan.stacks) {
		const r = seeded(`stack${s.seed.toFixed(6)}`);
		// Separate reams, each a little turned, so the edge is not one clean box.
		let y = s.y;
		const reams = Math.max(2, Math.round(s.h / 0.012));
		for (let i = 0; i < reams; i++) {
			const h = s.h / reams;
			matte.add(cube, mat(s.x + span(r, -0.006, 0.006), y + h / 2, s.z + span(r, -0.006, 0.006), s.yaw + span(r, -0.07, 0.07), 0, 0, [0.21, h * 0.96, 0.297]), pick(r, [0xe6e2d4, 0xdfd9c6, 0xebe8dd, 0xd9cfa9]));
			y += h;
		}
		print.add(quad, mat(s.x, y + 0.0012, s.z, s.yaw + 0.05, UP, 0, [0.21, 0.297, 1]), 0xffffff, atlas.pages[r() < 0.5 ? 0 : 1]!);
	}

	// --- Desks -----------------------------------------------------------------------------------------
	const note = new THREE.PlaneGeometry(0.066, 0.066, 1, 4);
	{
		const p = note.attributes.position!;
		for (let i = 0; i < p.count; i++) { const k = 0.5 - p.getY(i) / 0.066; p.setZ(i, 0.0006 + 0.013 * k * k); }
		note.computeVertexNormals();
	}
	const vacated = new Set<string>();
	for (const d of plan.desks) {
		const r = d.rng;
		const local = (x: number, y: number, z: number, ry = 0, rx = 0, rz = 0, s: number | [number, number, number] = 1) =>
			new THREE.Matrix4().makeRotationY(d.yaw).setPosition(d.slot.terminalPos.x, 0, d.slot.terminalPos.z).multiply(mat(x, y, z, ry, rx, rz, s));
		const Y = DESK_HEIGHT;
		// Under the desk: a looping bundle from the terminal grommet to a brass floor box.
		const [bx, bz] = [span(r, -0.24, -0.1), span(r, -0.62, -0.5)];
		for (let i = 0; i < 4; i++) {
			const o = i * 0.011, s = span(r, 0.05, 0.16);
			matte.add(tube([[0.05 + o, 0.7, -0.38], [0.04 + o, 0.5 - s, -0.42 - o], [-0.05 + o * 2, 0.33 - s, -0.47], [bx + 0.05 - o, 0.16, bz + o], [bx + o - 0.015, 0.035, bz]], i === 1 ? 0.0065 : 0.0045, 22, 6), local(0, 0, 0), [CHAR, 0x6d6a5e, 0x8d8468, 0x1c1f20][i]!);
		}
		satin.add(new THREE.TorusGeometry(0.017, 0.0026, 6, 12), local(0.012, 0.335, -0.456, 0, 1.1), 0xcfc9b4);
		metal.add(new RoundedBoxGeometry(0.13, 0.036, 0.1, 1, 0.006), local(bx, 0.018, bz), BRASS);
		if (d.slot.seatIndex % 2 === 0) {
			// Power strip on the carpet, with a long lead that disappears under the pedestal.
			satin.add(new RoundedBoxGeometry(0.29, 0.034, 0.052, 1, 0.006), local(0.26, 0.017, -0.5, 0.35), 0xc9c0a0);
			for (let k = 0; k < 4; k++) matte.add(cube, local(0.26 + Math.cos(0.35) * (k - 1.5) * 0.06, 0.0345, -0.5 - Math.sin(0.35) * (k - 1.5) * 0.06, 0.35, 0, 0, [0.026, 0.002, 0.026]), 0x1a1a17);
			matte.add(tube([[0.12, 0.018, -0.45], [0.02, 0.006, -0.36], [-0.16, 0.006, -0.4], [bx, 0.02, bz + 0.04]], 0.0045, 18, 6), local(0, 0, 0), 0x57534a);
		}
		// Caster dents and the arc of a chair that has turned here since the seventies.
		const seat = d.slot.seatPos;
		decal.add(quad, mat(seat.x, lift(), seat.z, r() * 6.28, UP, 0, [0.96, 0.96, 1]), 0xffffff, grime.dents);
		const [wx, wz] = d.at(0, 1.55);
		if (!d.occupied) {
			const cluster = `${d.slot.roomId}:${d.slot.clusterIndex}`;
			if (!vacated.has(cluster) && r() < 0.75) {
				// Somebody left. The box was never collected.
				vacated.add(cluster);
				const m = (x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0, rx = 0, rz = 0) => local(0.52, Y, 0.12, 0.22).multiply(mat(x, y, z, ry, rx, rz, [sx, sy, sz]));
				const K = 0xa07c50;
				matte.add(cube, m(0, 0.003, 0, 0.36, 0.006, 0.27), K);
				for (const s of [-1, 1]) matte.add(cube, m(s * 0.178, 0.11, 0, 0.004, 0.22, 0.27), K).add(cube, m(0, 0.11, s * 0.133, 0.36, 0.22, 0.004), K).add(cube, m(s * 0.225, 0.213, 0, 0.1, 0.004, 0.265, 0, 0, s * -0.35), 0xaa8658);
				print.add(quad, local(0.52, Y, 0.12, 0.22).multiply(mat(0, 0.12, 0.1356, 0, 0, 0.02, [0.12, 0.024, 1])), 0xffffff, atlas.plate.get("OCCUPANT")!);
				satin.add(new RoundedBoxGeometry(0.05, 0.24, 0.2, 1, 0.003), local(0.52, Y, 0.12, 0.22).multiply(mat(-0.1, 0.17, 0.01, 0.1, 0, 0.12)), 0x23463a);
				satin.add(lathe([[0, 0], [0.034, 0], [0.041, 0.09], [0.038, 0.09], [0.031, 0.006], [0, 0.006]], 20), local(0.52, Y, 0.12, 0.22).multiply(mat(0.09, 0.15, 0.04, 0, 0.4, 0.5)), 0x9a4f3c);
				print.add(quad, local(0.52, Y, 0.12, 0.22).multiply(mat(0.03, 0.2, -0.06, 0.3, -0.35, 0.1, [0.22, 0.155, 1])), 0xffffff, atlas.certs[1]!);
				walnut.add(cube, local(0.52, Y, 0.12, 0.22).multiply(mat(0.03, 0.198, -0.064, 0.3, -0.35, 0.1, [0.245, 0.18, 0.008])), 0xffffff);
			}
			continue;
		}
		// Name plate on a brass foot at the front corner, readable from the aisle.
		const px = d.hand > 0 ? -0.43 : 0.56;
		const plate = atlas.plate.get(plateOf.get(d.slot.key)!)!;
		const pm = local(px, Y, 0.385, span(r, -0.12, 0.12));
		metal.add(new RoundedBoxGeometry(0.19, 0.008, 0.04, 1, 0.002), pm.clone().multiply(mat(0, 0.004, 0)), BRASS);
		walnut.add(cube, pm.clone().multiply(mat(0, 0.028, 0, 0, -0.25, 0, [0.184, 0.042, 0.01])), 0xffffff);
		print.add(quad, pm.clone().multiply(mat(0, 0.0295, 0.0056, 0, -0.25, 0, [0.176, 0.0352, 1])), 0xffffff, plate);
		// Notes: on the bezel, on the divider, and the memo that everybody got.
		const n = 1 + Math.floor(r() * 3);
		const n0 = bezel.vertices;
		for (let i = 0; i < n; i++) bezel.add(note, local((r() < 0.5 ? -1 : 1) * span(r, 0.205, 0.232), span(r, 0.99, 1.1), 0.1615, 0, 0, span(r, -0.16, 0.16)), 0xffffff, pick(r, atlas.sticky));
		bezelOf.set(d.slot.key, { from: n0, to: bezel.vertices, home: local(0, Y, 0).invert() });
		for (let i = 1 + Math.floor(r() * 3); i > 0; i--) print.add(note, local(-0.598, Y + span(r, 0.18, 0.36), span(r, -0.55, 0.2), Math.PI / 2, 0, span(r, -0.14, 0.14)), 0xffffff, pick(r, atlas.sticky));
		if (r() < 0.75) {
			const small = 0.62;
			print.add(quad, local(-0.5975, Y + 0.24, span(r, -0.36, -0.1), Math.PI / 2, 0, span(r, -0.06, 0.06), [0.21 * small, 0.297 * small, 1]), pick(r, [0xffffff, 0xf4eccb]), pick(r, atlas.pages));
		}
		if (r() < 0.5) print.add(quad, local(span(r, 0.3, 0.55), Y + 0.27, -0.8775, 0, 0, span(r, -0.05, 0.05), [0.14, 0.178, 1]), 0xffffff, atlas.calendar);
		// Desk caddy with pencils
		if (r() < 0.8) {
			const cx = span(r, 0.4, 0.56), cz = span(r, -0.36, -0.24);
			metal.add(lathe([[0, 0], [0.036, 0], [0.036, 0.098], [0.034, 0.098], [0.034, 0.004], [0, 0.004]], 24), local(cx, Y, cz), 0x50585a);
			for (let i = 0; i < 5; i++) { const a = r() * 6.28, t = span(r, 0.1, 0.22); satin.add(new THREE.CylinderGeometry(0.0036, 0.0036, 0.17, 6).translate(0, 0.088, 0), local(cx - Math.sin(a) * 0.012, Y + 0.006, cz - Math.cos(a) * 0.012, a, t), pick(r, [0xc99b2e, 0xc99b2e, 0x2b4f86, 0x7b231e])); }
		}
		// Rings where the mug has always stood.
		const ringX = d.hand > 0 ? 0.41 : -0.39;
		for (let i = 1 + Math.floor(r() * 3); i > 0; i--) { const [x, z] = d.at(ringX + span(r, -0.07, 0.07), span(r, 0.08, 0.3)); floorDecal(pick(r, grime.rings), x, Y, z, 0.092, 0.092, r() * 6.28); }
		if (r() < 0.22) { const [x, z] = d.at(span(r, 0.45, 0.6), span(r, -0.1, 0.2)); floorDecal(pick(r, grime.spills), x, Y, z, 0.17, 0.17, r() * 6.28); }
		if (r() < 0.3) { const [x, z] = d.at(span(r, 0.6, 0.95), span(r, 0.6, 1.1)); floorDecal(pick(r, grime.spills), x, 0, z, 0.3, 0.3, r() * 6.28, 0x9a9a9a); }
	}

	// --- Project rooms ---------------------------------------------------------------------------------
	for (const room of layout.rooms) {
		const r = seeded(`${room.id}#walls`);
		const west = room.side === "west";
		const inX = west ? 1 : -1; // from the far wall into the room
		const far = west ? room.minX : room.maxX, near = west ? room.maxX : room.minX;
		const farYaw = west ? Math.PI / 2 : -Math.PI / 2;
		const c = room.clusterCenters[0]!;
		// A power lead across the carpet under a rubber ramp: a temporary fix from 1978.
		const oz = room.center.z + (r() < 0.5 ? -1 : 1) * span(r, 1.55, 1.95);
		outlet(far, oz, farYaw); plug(far, oz, farYaw);
		matte.add(tube([[far + inX * 0.045, 0.32, oz], [far + inX * 0.07, 0.2, oz + 0.02], [far + inX * 0.06, 0.03, oz - 0.02], [far + inX * 0.24, 0.008, oz]], 0.0045, 20, 6), null, 0x35332c);
		const x0 = far + inX * 0.2, x1 = c.x - inX * 1.5;
		const len = Math.abs(x1 - x0);
		const ramp = new THREE.ExtrudeGeometry(new THREE.Shape([[-0.055, 0], [0.055, 0], [0.026, 0.013], [-0.026, 0.013]].map(([a, b]) => new THREE.Vector2(a, b))), { depth: len, bevelEnabled: false });
		matte.add(ramp, mat(Math.min(x0, x1), 0.0005, oz, Math.PI / 2), 0x4b4f4a);
		matte.add(tube([[x1 - inX * 0.02, 0.006, oz], [x1 + inX * 0.25, 0.006, oz + (c.z - oz) * 0.35], [c.x - inX * 0.75, 0.006, c.z + (oz - c.z) * 0.3], [c.x - inX * 0.45, 0.012, c.z + (oz > c.z ? 0.35 : -0.35)]], 0.0045, 20, 6), null, 0x35332c);
		// Outlets where a contractor thought they were needed
		for (const s of [-1, 1]) outlet(room.center.x + s * span(r, 1.5, 3.4), s < 0 ? room.minZ : room.maxZ, s < 0 ? 0 : Math.PI);
		outlet(near, room.center.z + span(r, 1.8, 3), west ? -Math.PI / 2 : Math.PI / 2);
		// Certificates, not quite level
		const cert = (x: number, z: number, yaw: number, rect: Rect, y: number) => frame(rect, x, y, z, yaw, 0.36, 0.254, span(r, -0.022, 0.022));
		const cx = room.center.x + (r() < 0.5 ? -1 : 1) * span(r, 1.75, 2.1);
		cert(cx, room.minZ, 0, atlas.certs[0]!, 1.72); if (r() < 0.7) cert(cx + 0.47, room.minZ, 0, atlas.certs[2]!, 1.68);
		cert(room.center.x - span(r, 1.7, 2.3), room.maxZ, Math.PI, atlas.certs[1]!, 1.7);
		const doorYaw = west ? -Math.PI / 2 : Math.PI / 2;
		exitSign(near, DOOR_HEIGHT + 0.24, room.center.z, doorYaw, false);
		pinned(atlas.calendar, near, 1.5, room.center.z - span(r, 1.5, 1.8), doorYaw, 0.26, 0.33, span(r, -0.03, 0.03));
		pinned(pick(r, atlas.notices), near, 1.52, room.center.z + span(r, 1.5, 1.7), doorYaw, 0.28, 0.196, span(r, -0.05, 0.05));
		// Scuffs at shoe and chair-back height, more of them beside the door
		for (let i = 0; i < 2; i++) wallDecal(pick(r, grime.scuffs), near, span(r, 0.16, 0.5), room.center.z + (r() < 0.5 ? -1 : 1) * span(r, 1.1, 2.6), span(r, 0.4, 0.8), 0.2, doorYaw, span(r, -0.1, 0.1));
		for (let i = 0; i < 1; i++) { const s = r() < 0.5; wallDecal(pick(r, grime.scuffs), room.center.x + span(r, -3.6, 3.6), span(r, 0.2, 0.85), s ? room.minZ : room.maxZ, span(r, 0.4, 0.9), 0.2, s ? 0 : Math.PI, span(r, -0.12, 0.12)); }
		// Letter tray and desk fan on the credenza
		const kx = west ? room.minX + 0.25 : room.maxX - 0.25;
		for (let k = 0; k < 3; k++) {
			const y = CREDENZA_TOP_Y + 0.004 + k * 0.062;
			block(metal, kx, y, room.center.z - 0.12, 0.3, 0.003, 0.24, 0x4a5253);
			for (const s of [-1, 1]) block(metal, kx, y + 0.018, room.center.z - 0.12 + s * 0.12, 0.3, 0.036, 0.003, 0x4a5253);
			if (k < 2) block(matte, kx + 0.006 * k, y + 0.012 + k * 0.004, room.center.z - 0.12, 0.27, 0.02 + k * 0.008, 0.205, 0xe2dcc9, 0.03);
			for (const s of [-1, 1]) block(metal, kx + s * 0.146, y + 0.03, room.center.z - 0.0, 0.004, 0.06, 0.004, 0x4a5253);
		}
		extinguisher(west ? layout.corridor.minX : layout.corridor.maxX, room.center.z + 2.5, west ? Math.PI / 2 : -Math.PI / 2);
	}

	// --- Lobby -----------------------------------------------------------------------------------------
	{
		const r = seeded("lobby#dress");
		const L = layout.lobby, b = LOBBY_BENCH, t = LOBBY_TABLE, u = UMBRELLA_STAND;
		// Waiting bench: buttoned green vinyl on a steel frame, one seat more used than the others
		for (let i = 0; i < 3; i++) {
			const z = b.z + (i - 1) * 0.57;
			satin.add(new RoundedBoxGeometry(0.56, 0.12 - (i === 1 ? 0.012 : 0), 0.56, 3, 0.03), mat(b.x - 0.01, b.seatY - 0.06 - (i === 1 ? 0.006 : 0), z), i === 1 ? 0x2c5443 : 0x24493a);
			satin.add(new RoundedBoxGeometry(0.1, 0.4, 0.56, 3, 0.03), mat(b.x + 0.265, b.seatY + 0.2, z, 0, 0, -0.1), 0x24493a);
			for (const s of [-1, 1]) metal.add(new THREE.SphereGeometry(0.009, 8, 6), mat(b.x + 0.207, b.seatY + 0.2, z + s * 0.12), BRASS);
		}
		for (const s of [-1, 1]) {
			block(metal, b.x, 0.3, b.z + s * 0.8, 0.58, 0.022, 0.03, STEEL);
			for (const q of [-1, 1]) block(metal, b.x + q * 0.27, 0.155, b.z + s * 0.8, 0.022, 0.31, 0.03, STEEL);
		}
		block(metal, b.x, 0.3, b.z, 0.03, 0.022, 1.6, STEEL);
		walnut.add(new RoundedBoxGeometry(t.half * 2, 0.03, t.half * 2, 1, 0.004), mat(t.x, t.topY - 0.015, t.z), 0xffffff);
		for (const sx of [-1, 1]) for (const sz of [-1, 1]) metal.add(new THREE.CylinderGeometry(0.011, 0.008, t.topY - 0.03, 10), mat(t.x + sx * 0.2, (t.topY - 0.03) / 2, t.z + sz * 0.2), STEEL);
		const magazine = (rect: Rect, x: number, y: number, z: number, yaw: number) => {
			block(matte, x, y + 0.0022, z, 0.206, 0.0042, 0.276, 0xe5e0d0, yaw);
			print.add(quad, mat(x, y + 0.0049, z, yaw, UP, 0, [0.21, 0.28, 1]), 0xffffff, rect);
		};
		magazine(atlas.mags[0]!, t.x - 0.08, t.topY, t.z + 0.08, -1.3);
		magazine(atlas.mags[3]!, t.x - 0.05, t.topY + 0.005, t.z + 0.06, -1.75);
		magazine(atlas.mags[1]!, b.x - 0.06, b.seatY - 0.004, b.z - 0.5, -1.2);
		floorDecal(grime.rings[0]!, t.x - 0.14, t.topY, t.z - 0.15, 0.1, 0.1, 1);
		// Umbrella stand
		satin.add(lathe([[0, 0], [u.r * 0.86, 0], [u.r * 0.88, 0.012], [u.r * 0.8, 0.03], [u.r * 0.84, u.h * 0.5], [u.r, u.h], [u.r * 0.93, u.h], [u.r * 0.78, u.h * 0.5], [u.r * 0.74, 0.04], [0, 0.04]], 32), mat(u.x, 0, u.z), 0x23463a);
		metal.add(new THREE.TorusGeometry(u.r * 0.98, 0.006, 8, 32).rotateX(Math.PI / 2), mat(u.x, u.h, u.z), BRASS);
		([[0.4, 0.13, CHAR], [2.6, 0.1, 0x5b1f1c], [4.4, 0.15, 0x1d2b3c]] as const).forEach(([a, tilt, color]) => {
			const m = mat(u.x - Math.sin(a) * 0.03, 0.045, u.z - Math.cos(a) * 0.03, a, tilt);
			matte.add(lathe([[0, 0.02], [0.012, 0.05], [0.027, 0.2], [0.03, 0.42], [0.021, 0.58], [0.008, 0.62], [0, 0.62]], 9), m, color);
			metal.add(new THREE.CylinderGeometry(0.004, 0.004, 0.2, 8), m.clone().multiply(mat(0, 0.7, 0)), STEEL);
			walnut.add(tube([[0, 0.76, 0], [0, 0.83, 0], [0.012, 0.862, 0], [0.036, 0.866, 0], [0.05, 0.84, 0], [0.05, 0.81, 0]], 0.0085, 16, 8), m, 0xffffff);
		});
		// Reception desk: bell, sign, visitor book ribbon, note
		const d = L.receptionDeskPos, Y = RECEPTION_TOP_Y;
		metal.add(lathe([[0, 0.043], [0.004, 0.043], [0.004, 0.036], [0.02, 0.033], [0.034, 0.02], [0.038, 0.008], [0.036, 0.008], [0, 0.009]], 28), mat(d.x + 0.12, Y, d.z + 0.3), BRASS);
		satin.add(new THREE.CylinderGeometry(0.041, 0.044, 0.009, 28), mat(d.x + 0.12, Y + 0.0045, d.z + 0.3), CHAR);
		walnut.add(cube, mat(d.x - 0.2, Y + 0.03, d.z + 0.33, 0, -0.2, 0, [0.34, 0.06, 0.014]), 0xffffff);
		print.add(quad, mat(d.x - 0.2, Y + 0.0315, d.z + 0.3385, 0, -0.2, 0, [0.32, 0.05, 1]), 0xffffff, atlas.plate.get("PLEASE WAIT TO BE NOTICED")!);
		extinguisher(L.minX, -2.7, Math.PI / 2);
		frame(atlas.certs[1]!, L.minX, 1.7, -3.7, Math.PI / 2, 0.42, 0.296, 0.012);
		frame(atlas.certs[2]!, L.maxX, 1.72, -1.5, -Math.PI / 2, 0.4, 0.282, -0.016);
		outlet(L.maxX, -3.95, -Math.PI / 2); outlet(L.minX, 3.1, Math.PI / 2); outlet(-4.6, L.minZ, 0);
		for (let i = 0; i < 4; i++) floorDecal(pick(r, grime.scuffs), span(r, -2.6, 2.6), 0, span(r, 0.6, 4.4), span(r, 0.35, 0.7), 0.2, r() * 6.28, 0xcccccc);
		for (let i = 0; i < 3; i++) { const s = r() < 0.5 ? -1 : 1; wallDecal(pick(r, grime.scuffs), s * L.maxX, span(r, 0.16, 0.5), (r() < 0.5 ? -1 : 1) * span(r, 1.2, 4.5), span(r, 0.4, 0.8), 0.2, (-s * Math.PI) / 2, span(r, -0.1, 0.1)); }
	}

	// --- Corridor --------------------------------------------------------------------------------------
	{
		const c = layout.corridor, r = seeded("corridor#dress");
		const doors = [layout.coffeeRoom.door, ...layout.rooms.map((x) => x.door), ...layout.conferenceRooms.filter((x) => x.side !== "north").map((x) => x.door)];
		const clear = (z: number, east: boolean) => !doors.some((d) => (d.pos.x > 0) === east && Math.abs(d.pos.z - z) < 1.35);
		for (let z = c.maxZ - 1; z > c.minZ + 1; z -= span(r, 3.2, 6.5)) {
			const east = r() < 0.5;
			const x = east ? c.maxX : c.minX, yaw = east ? -Math.PI / 2 : Math.PI / 2;
			if (clear(z, east)) wallDecal(pick(r, grime.scuffs), x, r() < 0.6 ? span(r, 0.16, 0.4) : span(r, 0.75, 0.95), z, span(r, 0.4, 0.9), span(r, 0.12, 0.24), yaw, span(r, -0.06, 0.06));
			if (r() < 0.3 && clear(z - 0.8, !east)) outlet(-x, z - 0.8, -yaw);
		}
		floorDecal(grime.spills[1]!, 0.62, 0, layout.coffeeRoom.center.z + 0.9, 0.34, 0.34, 1.1, 0xbbbbbb);
	}

	// --- Coffee room -----------------------------------------------------------------------------------
	{
		const c = layout.coffeeRoom, r = seeded("coffee#dress");
		const x = c.counterPos.x, z = c.counterPos.z, Y = COUNTER_TOP_Y;
		// Cork board on the north wall
		const bx = c.center.x + 0.3, by = 1.58, bz = c.minZ;
		matte.add(cube, mat(bx, by, bz + 0.012, 0, 0, 0, [1.5, 0.94, 0.02]), 0x7f6348);
		for (const s of [-1, 1]) { walnut.add(cube, mat(bx, by + s * 0.485, bz + 0.016, 0, 0, 0, [1.57, 0.035, 0.032]), 0xffffff); walnut.add(cube, mat(bx + s * 0.767, by, bz + 0.016, 0, 0, 0, [0.035, 0.94, 0.032]), 0xffffff); }
		const pin = (rect: Rect, dx: number, dy: number, w: number, h: number, roll: number, tint?: number) => pinned(rect, bx + dx, by + dy, bz + 0.023, 0, w, h, roll, tint);
		pin(atlas.notices[1]!, -0.5, 0.2, 0.36, 0.252, 0.03); pin(atlas.notices[2]!, -0.1, 0.17, 0.32, 0.224, -0.04); pin(atlas.pages[1]!, 0.3, 0.12, 0.21, 0.297, 0.02); pin(atlas.pages[0]!, 0.55, 0.16, 0.21, 0.297, -0.03, 0xf3e6a2);
		pin(atlas.certs[1]!, -0.45, -0.21, 0.3, 0.21, -0.03); pin(atlas.calendar, 0.08, -0.22, 0.25, 0.317, 0.02); pin(atlas.pages[1]!, 0.42, -0.24, 0.15, 0.21, 0.09, 0xe9c9c4);
		for (let i = 0; i < 5; i++) pin(atlas.sticky[i]!, span(r, -0.65, 0.65), span(r, -0.38, 0.36), 0.075, 0.075, span(r, -0.2, 0.2));
		// Years of notices, one over the other, and the ones that no longer fit on the board
		const more: Array<[Rect, number, number, number, number, number, number?]> = [
			[atlas.pages[1]!, -0.62, -0.02, 0.21, 0.297, 0.05, 0xf4efe0], [atlas.pages[0]!, -0.27, -0.03, 0.18, 0.255, -0.06, 0xd9e6d6], [atlas.notices[0]!, -0.17, -0.33, 0.24, 0.168, 0.05], [atlas.pages[0]!, 0.24, -0.05, 0.15, 0.212, 0.08, 0xe7dcc0],
			[atlas.pages[1]!, 0.63, -0.1, 0.19, 0.269, 0.04], [atlas.notices[2]!, 0.6, -0.34, 0.26, 0.182, -0.05, 0xf0e4a8], [atlas.certs[0]!, 0.1, 0.34, 0.24, 0.168, 0.03], [atlas.pages[0]!, 0.36, 0.3, 0.16, 0.226, -0.07, 0xdfe5ee],
			[atlas.pages[0]!, -0.94, 0.12, 0.21, 0.297, -0.02], [atlas.pages[1]!, -0.96, -0.24, 0.21, 0.297, 0.03, 0xf3e6a2], [atlas.notices[1]!, 0.98, 0.1, 0.3, 0.21, 0.02],
		];
		more.forEach(([rect, dx, dy, w, h, roll, tint], i) => pinned(rect, bx + dx, by + dy, Math.abs(dx) > 0.9 ? bz + 0.003 : bz + 0.0245 + i * 0.0006, 0, w, h, roll, tint));
		for (let i = 0; i < 6; i++) pinned(atlas.sticky[i % atlas.sticky.length]!, bx + span(r, -0.68, 0.68), by + span(r, -0.4, 0.4), bz + 0.032 + i * 0.0004, 0, 0.075, 0.075, span(r, -0.25, 0.25));
		// Wall behind the counter
		for (const [rect, dz, y, w, h, roll, tint] of [[atlas.pages[1]!, 0.28, 1.4, 0.21, 0.297, 0.03, 0xf3e6a2], [atlas.pages[0]!, 1.02, 1.38, 0.21, 0.297, -0.02, 0xffffff], [atlas.notices[2]!, 1.38, 1.42, 0.3, 0.21, 0.03, 0xffffff], [atlas.sticky[2]!, 0.44, 1.33, 0.075, 0.075, 0.1, 0xffffff], [atlas.sticky[4]!, -0.6, 1.36, 0.075, 0.075, -0.08, 0xffffff]] as const) pinned(rect, c.maxX - 0.003, y, z + dz, -Math.PI / 2, w, h, roll, tint);
		// Back row of the counter: towel roll, tea, instant coffee, plates, biscuit tin, washing-up liquid
		const back = x + 0.25;
		metal.add(lathe([[0, 0], [0.075, 0], [0.075, 0.008], [0.007, 0.012], [0.006, 0.31], [0, 0.315]], 28), mat(back, Y, z + 0.06), STEEL);
		matte.add(lathe([[0.02, 0.012], [0.058, 0.012], [0.06, 0.018], [0.06, 0.268], [0.058, 0.274], [0.02, 0.274]], 32), mat(back, Y, z + 0.06), 0xe9e5da);
		[0x7a2f2a, 0x2f5a46, 0xb98a3a, 0x31506e].forEach((tone, i) => {
			const w = 0.076 + (i % 2) * 0.012, h = 0.125 + ((i * 7) % 3) * 0.012, m = mat(back + 0.02, Y, z + 0.56 + i * 0.094, span(r, -0.08, 0.08));
			matte.add(new RoundedBoxGeometry(0.15, h, w, 1, 0.003), m.clone().multiply(mat(0, h / 2, 0)), tone);
			matte.add(cube, m.clone().multiply(mat(-0.0752, h * 0.58, 0, 0, 0, 0, [0.001, h * 0.4, w * 0.8])), 0xe8dfc6);
		});
		for (let i = 0; i < 2; i++) {
			const jar = mat(x - 0.02 - i * 0.05, Y, z + 0.62 + i * 0.12);
			satin.add(lathe([[0, 0.002], [0.04, 0.002], [0.044, 0.008], [0.044, 0.1], [0.036, 0.118], [0.034, 0.122], [0, 0.122]], 28), jar, i ? 0xd8d2c2 : 0x4a3222);
			satin.add(lathe([[0.038, 0.118], [0.038, 0.14], [0.035, 0.143], [0, 0.143]], 28), jar, i ? 0x31506e : 0x7a2f2a);
			matte.add(lathe([[0.0444, 0.03], [0.0446, 0.031], [0.0446, 0.082], [0.0444, 0.083]], 28), jar, 0xe8dfc6);
		}
		for (let i = 0; i < 9; i++) matte.add(lathe([[0, 0.002], [0.075, 0.002], [0.112, 0.012], [0.113, 0.0135], [0.075, 0.0045], [0, 0.0045]], 36), mat(back - 0.03 + span(r, -0.002, 0.002), Y + i * 0.0038, z + 1.6 + span(r, -0.002, 0.002)), 0xece7d8);
		satin.add(lathe([[0, 0], [0.105, 0], [0.108, 0.004], [0.108, 0.075], [0, 0.075]], 40), mat(back - 0.02, Y, z + 2.14), 0x7a2f2a);
		metal.add(lathe([[0.1095, 0.062], [0.1105, 0.064], [0.1105, 0.086], [0.107, 0.09], [0, 0.092]], 40), mat(back - 0.02, Y, z + 2.14), 0xb08f45);
		satin.add(lathe([[0, 0], [0.034, 0], [0.037, 0.006], [0.037, 0.14], [0.022, 0.175], [0.012, 0.185], [0.012, 0.21], [0, 0.212]], 28), mat(back + 0.02, Y, z + 2.4), 0x6f8f3a);
		matte.add(new RoundedBoxGeometry(0.07, 0.03, 0.11, 2, 0.006), mat(back - 0.09, Y + 0.015, z + 2.38, 0.3), 0xc9a53e);
		magazineOn(x - 0.24, Y, z + 0.66, -1.35, atlas.mags[0]!); magazineOn(x - 0.2, Y + 0.004, z + 2.05, -1.8, atlas.mags[1]!);
		// Counter: paper cups, sugar, napkins, stirrers, the notice
		for (let k = 0; k < 2; k++) for (let i = 0; i < 9 - k * 3; i++) matte.add(lathe([[0.026, 0], [0.036, 0.088], [0.038, 0.09], [0.0365, 0.092]], 18), mat(x + 0.02 + k * 0.09, Y + i * 0.011, z - 2.16 + k * 0.03), 0xece7d8);
		satin.add(lathe([[0, 0], [0.042, 0], [0.045, 0.005], [0.045, 0.11], [0.036, 0.125], [0, 0.125]], 20), mat(x - 0.02, Y, z + 0.22), 0xe8e6de);
		metal.add(lathe([[0, 0.125], [0.037, 0.125], [0.034, 0.143], [0.008, 0.152], [0.007, 0.168], [0, 0.17]], 20), mat(x - 0.02, Y, z + 0.22), STEEL);
		metal.add(new RoundedBoxGeometry(0.13, 0.12, 0.1, 1, 0.006), mat(x + 0.02, Y + 0.06, z + 0.46, 0.1), STEEL);
		block(matte, x - 0.046, Y + 0.065, z + 0.467, 0.012, 0.075, 0.07, 0xf0ece0, 0.1);
		satin.add(lathe([[0, 0], [0.034, 0], [0.037, 0.09], [0.034, 0.09], [0.031, 0.005], [0, 0.005]], 18), mat(x - 0.13, Y, z + 0.33), 0x7a2f2a);
		for (let i = 0; i < 8; i++) { const a = r() * 6.28; matte.add(new THREE.BoxGeometry(0.0045, 0.14, 0.0015).translate(0, 0.075, 0), mat(x - 0.13, Y + 0.006, z + 0.33, a, 0.18), 0xc8a36e); }
		block(walnut, x - 0.06, Y + 0.008, z + 1.86, 0.05, 0.016, 0.22, 0xffffff);
		print.add(quad, mat(x - 0.066, Y + 0.105, z + 1.86, -Math.PI / 2, -0.12, 0, [0.28, 0.196, 1]), 0xffffff, atlas.notices[0]!);
		matte.add(cube, mat(x - 0.063, Y + 0.105, z + 1.86, -Math.PI / 2, -0.12, 0, [0.285, 0.2, 0.004]), 0x8f8a78);
		for (let i = 0; i < 9; i++) floorDecal(pick(r, grime.rings), x - span(r, 0.05, 0.38), Y, z + span(r, -1.5, 0.9), 0.095, 0.095, r() * 6.28);
		floorDecal(grime.spills[0]!, x - 0.3, Y, z - 0.42, 0.2, 0.2, 2);
		for (const t of c.tables) for (let i = 0; i < 4; i++) { const a = r() * 6.28, q = span(r, 0.1, 0.4); floorDecal(pick(r, grime.rings), t.x + Math.cos(a) * q, CAFE_TOP_Y, t.z + Math.sin(a) * q, 0.095, 0.095, r() * 6.28); }
		magazineOn(c.tables[0]!.x - 0.05, CAFE_TOP_Y, c.tables[0]!.z + 0.05, 0.6, atlas.mags[2]!);
		floorDecal(grime.spills[1]!, x - 0.95, 0, z - 0.75, 0.42, 0.42, 0.4); floorDecal(grime.spills[0]!, x - 1.3, 0, z - 0.45, 0.16, 0.16, 2.2);
		for (let i = 0; i < 4; i++) floorDecal(pick(r, grime.scuffs), span(r, c.minX + 1, x - 0.6), 0, span(r, c.minZ + 0.8, c.maxZ - 0.8), 0.55, 0.2, r() * 6.28, 0xcccccc);
		for (let i = 0; i < 3; i++) wallDecal(pick(r, grime.scuffs), span(r, c.minX + 0.6, c.maxX - 1.4), span(r, 0.16, 0.8), i % 2 ? c.minZ : c.maxZ, 0.7, 0.2, i % 2 ? 0 : Math.PI, span(r, -0.1, 0.1));
		outlet(c.maxX, z - 0.35, -Math.PI / 2, 1.13); outlet(c.maxX, z + 0.7, -Math.PI / 2, 1.13); plug(c.maxX, z - 0.35, -Math.PI / 2, 1.154);
		matte.add(tube([[c.maxX - 0.045, 1.15, z - 0.35], [c.maxX - 0.07, 1.02, z - 0.37], [c.maxX - 0.08, Y + 0.006, z - 0.5], [c.maxX - 0.06, Y + 0.006, z - 1.1], [x + 0.2, Y + 0.03, z - 1.4]], 0.0045, 18, 6), null, CHAR);
		outlet(c.minX + 1.35, c.minZ, 0);
		exitSign(c.minX, DOOR_HEIGHT + 0.24, c.center.z, Math.PI / 2, false);
		extinguisher(c.minX, c.center.z - 1.6, Math.PI / 2);
	}
	function magazineOn(x: number, y: number, z: number, yaw: number, rect: Rect) {
		block(matte, x, y + 0.0022, z, 0.206, 0.0042, 0.276, 0xe5e0d0, yaw);
		print.add(quad, mat(x, y + 0.0049, z, yaw, UP, 0, [0.21, 0.28, 1]), 0xffffff, rect);
	}

	// --- Boss, armoury, conference -----------------------------------------------------------------------
	{
		const b = layout.bossOffice, w = layout.weaponsRoom, r = seeded("suite#dress");
		frame(atlas.certs[0]!, b.center.x - 0.5, 1.74, b.minZ, 0, 0.42, 0.296, 0.006); frame(atlas.certs[2]!, b.center.x + 0.05, 1.74, b.minZ, 0, 0.42, 0.296, -0.014);
		outlet(b.center.x + 1.2, b.minZ, 0); outlet(b.center.x, b.maxZ, Math.PI);
		exitSign(b.minX, DOOR_HEIGHT + 0.24, 0, Math.PI / 2, false);
		floorDecal(grime.rings[0]!, b.deskPos.x + 0.41, 0.772, 0.36, 0.095, 0.095, 0.5);
		floorDecal(grime.dents, b.chairPos.x, 0, b.chairPos.z, 1, 1, 0.3);
		extinguisher(w.maxX, 2.4, -Math.PI / 2);
		exitSign(w.maxX, DOOR_HEIGHT + 0.24, 0, -Math.PI / 2, false);
		pinned(atlas.notices[0]!, w.maxX, 1.5, -1.5, -Math.PI / 2, 0.3, 0.21, 0.04);
		for (let i = 0; i < 10; i++) floorDecal(pick(r, grime.scuffs), span(r, w.minX + 1.3, w.maxX - 0.5), 0, span(r, -3, 3), 0.6, 0.2, r() * 6.28);
		for (const c of layout.conferenceRooms) {
			const q = seeded(`${c.id}#dress`);
			for (let i = 0; i < 6; i++) { const along = c.side !== "north"; const l = span(q, -1.9, 1.9), s = span(q, -0.75, 0.75); floorDecal(pick(q, grime.rings), c.tablePos.x + (along ? l : s), CONF_TOP_Y, c.tablePos.z + (along ? s : l), 0.095, 0.095, q() * 6.28); }
			for (const s of c.seatSlots) floorDecal(grime.dents, s.pos.x, 0, s.pos.z, 0.95, 0.95, q() * 6.28);
			outlet(c.center.x + 2.6, c.maxZ, Math.PI);
		}
	}

	// --- Furniture and room stories --------------------------------------------------------------------
	try {
		buildRoomStories(layout, plan, { matte, satin, metal, print, walnut, pane, atlas, pinned, frame });
	} catch (err) {
		console.warn("[office] room stories are off", err);
	}
	// --- Bake ------------------------------------------------------------------------------------------
	const walnutMaps = [cloneTextureRepeat(assets.textures.walnut.albedo, 0.5, 0.5), cloneTextureRepeat(assets.textures.walnut.normal, 0.5, 0.5), cloneTextureRepeat(assets.textures.walnut.roughness, 0.5, 0.5)] as const;
	for (const t of walnutMaps) if (t) disposables.push(t);
	const paint = (roughness: number, metalness = 0) => new THREE.MeshStandardMaterial({ vertexColors: true, roughness, metalness });
	const grimeMat = new THREE.MeshStandardMaterial({ map: grime.texture, vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, roughness: 0.85 });
	const rects = [layout.corridor, layout.lobby, ...layout.rooms, ...layout.conferenceRooms, layout.coffeeRoom, layout.bossOffice, layout.weaponsRoom];
	/** Before the split by room. The pieces share its vertices, so a change here shows in all of them. */
	const wholes = new Map<string, THREE.BufferGeometry>();
	const mesh = (b: Batch, m: THREE.Material, name: string, parent: THREE.Group, shadow: boolean, split = true) => {
		if (b.empty) return;
		const whole = b.geometry();
		wholes.set(name, whole);
		disposables.push(m);
		for (const g of split ? splitByRoom(whole, rects) : [whole]) {
			const o = new THREE.Mesh(g, m);
			o.name = `Dressing_${name}`;
			o.castShadow = shadow; o.receiveShadow = true;
			o.matrixAutoUpdate = false;
			o.raycast = () => {};
			parent.add(o);
			disposables.push(g);
		}
	};
	const matteMat = paint(0.88), satinMat = paint(0.44), metalMat = paint(0.34, 1);
	mesh(matte, matteMat, "Matte", group, true);
	mesh(satin, satinMat, "Satin", group, true);
	mesh(metal, metalMat, "Metal", group, true);
	const printMat = new THREE.MeshStandardMaterial({ map: atlas.texture, vertexColors: true, roughness: 0.86, side: THREE.DoubleSide });
	mesh(print, printMat, "Print", group, false);
	mesh(bezel, printMat, "BezelNotes", group, false, false);
	const notes = (group.getObjectByName("Dressing_BezelNotes") as THREE.Mesh | undefined)?.geometry;
	const rest = notes ? { p: notes.attributes.position!.clone(), n: notes.attributes.normal!.clone() } : null;
	const v = new THREE.Vector3(), delta = new THREE.Matrix4();
	const setTerminalPose = (deskKey: string, pose: THREE.Matrix4) => {
		const o = bezelOf.get(deskKey);
		if (!o || !notes || !rest) return;
		delta.multiplyMatrices(pose, o.home);
		for (let i = o.from; i < o.to; i++) {
			v.fromBufferAttribute(rest.p, i).applyMatrix4(delta); notes.attributes.position!.setXYZ(i, v.x, v.y, v.z);
			v.fromBufferAttribute(rest.n, i).transformDirection(delta); notes.attributes.normal!.setXYZ(i, v.x, v.y, v.z);
		}
		notes.attributes.position!.needsUpdate = notes.attributes.normal!.needsUpdate = true;
	};
	mesh(walnut, new THREE.MeshStandardMaterial({ map: walnutMaps[0], normalMap: walnutMaps[1], roughnessMap: walnutMaps[2], color: walnutMaps[0] ? 0xffffff : 0x5c3a24, roughness: 0.7 }), "Walnut", group, true);
	mesh(exit, new THREE.MeshStandardMaterial({ map: atlas.texture, emissiveMap: atlas.texture, emissive: 0xffffff, emissiveIntensity: 0.55, roughness: 0.4 }), "Exit", group, false);
	mesh(decal, grimeMat, "Grime", group, false);
	mesh(pane, glassMaterial(), "Glass", group, false);
	group.getObjectByName("Dressing_Glass")?.traverse((o) => { o.userData.treatAsOpaque = true; o.renderOrder = 2; });
	mesh(cSatin, satinMat, "CeilingSatin", ceiling, false);
	mesh(cMetal, metalMat, "CeilingMetal", ceiling, false);
	mesh(cDecal, grimeMat, "CeilingGrime", ceiling, false);

	const partsOf = (name: string, b: Batch, material: PropMaterial, flat = false): BreakPart[] => {
		const g = wholes.get(name);
		return g ? batchParts(g, b.ranges, material, flat) : [];
	};
	const breakParts = () => [
		...partsOf("Matte", matte, "plastic"), ...partsOf("Satin", satin, "ceramic"), ...partsOf("Metal", metal, "metal"),
		...partsOf("Walnut", walnut, "wood"), ...partsOf("Glass", pane, "glass"), ...partsOf("Exit", exit, "glass"), ...partsOf("Print", print, "paper", true), ...partsOf("Grime", decal, "paper", true),
	];

	return {
		group, ceiling, atlas, plan, setTerminalPose, breakParts,
		colliders: plan.colliders,
		update: () => {},
		dispose: () => { for (const d of disposables) d.dispose(); group.clear(); },
	};
}
