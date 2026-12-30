/** Deterministic placement shared by the static dressing and the physics props. No three.js, no DOM. */
import { BOSS_DESK_TOP_Y, DESK_HEIGHT, type AABB, type DeskSlot, type FloorLayout } from "../FloorLayout.ts";
import type { BodyDef, StaticShape, SurfaceMaterial } from "./PropSolver.ts";

export type PropKind = "mug" | "paper" | "pen" | "binder" | "bin" | "phone" | "stool" | "ball" | "stapler" | "casing" | "shard" | "leaf" | "terminal";

export const PROP_BODY: Record<PropKind, Omit<BodyDef, "x" | "y" | "z" | "type">> = {
	mug: { shape: "cylinder", hx: 0.041, hy: 0.047, hz: 0.041, mass: 0.36, friction: 0.45, restitution: 0.18, breakSpeed: 2.9 },
	paper: { shape: "sheet", hx: 0.105, hy: 0.0004, hz: 0.1485, mass: 0.005, friction: 0.55, restitution: 0 },
	/** A page that a hit throws from a stack. */
	leaf: { shape: "sheet", hx: 0.105, hy: 0.0004, hz: 0.1485, mass: 0.005, friction: 0.55, restitution: 0 },
	pen: { shape: "cylinder", hx: 0.0045, hy: 0.069, hz: 0.0045, mass: 0.011, friction: 0.35, restitution: 0.3 },
	binder: { shape: "box", hx: 0.13, hy: 0.029, hz: 0.158, mass: 1.1, friction: 0.55, restitution: 0.05 },
	bin: { shape: "cylinder", hx: 0.135, hy: 0.15, hz: 0.135, mass: 0.9, friction: 0.4, restitution: 0.25 },
	phone: { shape: "box", hx: 0.095, hy: 0.045, hz: 0.11, mass: 1.2, friction: 0.7, restitution: 0.08 },
	stool: { shape: "cylinder", hx: 0.19, hy: 0.241, hz: 0.19, mass: 5.5, friction: 0.45, restitution: 0.12 },
	ball: { shape: "box", hx: 0.024, hy: 0.02, hz: 0.023, mass: 0.006, friction: 0.7, restitution: 0.2 },
	stapler: { shape: "box", hx: 0.019, hy: 0.028, hz: 0.072, mass: 0.32, friction: 0.5, restitution: 0.12 },
	/** One Dasher chassis: tube housing and keyboard are a single casting. */
	terminal: { shape: "box", hx: 0.255, hy: 0.196, hz: 0.345, mass: 12, friction: 0.5, restitution: 0.04 },
	casing: { shape: "cylinder", hx: 0.0049, hy: 0.0096, hz: 0.0049, mass: 0.008, friction: 0.35, restitution: 0.42 },
	shard: { shape: "box", hx: 0.021, hy: 0.0035, hz: 0.018, mass: 0.03, friction: 0.45, restitution: 0.22 },
};

export interface PlannedProp {
	kind: PropKind;
	key: string;
	x: number; y: number; z: number;
	yaw: number;
	tint: number;
	/** Stands on its spine (binders on a shelf) or lies on its side (pens). */
	pose?: "upright" | "lying";
	/** Desk that owns a terminal. */
	desk?: string;
}

/** Body centre of a terminal in the frame of its model (origin on the desk, keyboard toward +Z). */
export const TERMINAL_CENTRE = { y: 0.196, z: -0.015 };

export interface DeskPlan {
	slot: DeskSlot;
	/** Yaw that turns local +Z to the occupant, so local +X is the occupant's right hand. */
	yaw: number;
	occupied: boolean;
	hand: 1 | -1;
	rng: Rng;
	at: (right: number, toSeat: number) => [number, number];
}

/** Floor-standing pieces. Local +Z is the front; `hx`, `hz` are local half extents. */
export interface FurniturePiece {
	kind: "sofa" | "lowTable" | "cabinet" | "archive" | "coatStand" | "lockers" | "crate" | "fridge" | "vending" | "mailCart" | "moving" | "easel" | "suitcase";
	room: string;
	x: number; z: number;
	/** Multiple of 90 degrees, except for easels. */
	yaw: number;
	hx: number; hz: number; h: number;
	variant: number;
	material: SurfaceMaterial;
}

export interface PropPlan {
	furniture: FurniturePiece[];
	/** Footprints of things that never move, for the soft contact patches. */
	contacts: Array<{ x: number; y: number; z: number; hx: number; hz: number; yaw: number }>;
	props: PlannedProp[];
	statics: StaticShape[];
	desks: DeskPlan[];
	/** Paper stacks: centre, base height, stack height, yaw. */
	stacks: Array<{ x: number; y: number; z: number; h: number; yaw: number; seed: number }>;
	/** Player colliders of the new lobby furniture. */
	colliders: AABB[];
	floorAt: (x: number, z: number) => SurfaceMaterial;
}

export type Rng = () => number;

export function seeded(text: string): Rng {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
	let a = h >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export const pick = <T>(r: Rng, list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
export const span = (r: Rng, a: number, b: number): number => a + (b - a) * r();

const MUGS = [0x2c5a4c, 0xe3dcc8, 0x486c80, 0x9a4f3c, 0xb3a27c, 0x35393c, 0xd9d4c4, 0x7c3a34];
const BINDERS = [0x1f4738, 0x23303c, 0x5e3a24, 0x7a2f2a, 0x8a7a50, 0x2b2d2f, 0xb8b09a];
const PAPERS = [0xffffff, 0xffffff, 0xf6f1df, 0xf3e6a2, 0xe9c9c4];
const PENS = [0x1c2224, 0x1f3f7a, 0x8a1f22, 0x1c2224];

export const LOBBY_BENCH = { x: 4.84, z: -2.72, halfX: 0.31, halfZ: 0.86, seatY: 0.44 };
export const LOBBY_TABLE = { x: 4.86, z: -1.46, half: 0.25, topY: 0.46 };
export const UMBRELLA_STAND = { x: 4.93, z: -4.55, r: 0.13, h: 0.52 };
export const COUNTER_TOP_Y = 0.9545;
export const CAFE_TOP_Y = 0.781;
export const CONF_TOP_Y = 0.775;
export const RECEPTION_TOP_Y = 1.086;
export const CREDENZA_TOP_Y = 0.72;

/** The large pieces that carry the story of each room. */
export function planFurniture(layout: FloorLayout): FurniturePiece[] {
	const out: FurniturePiece[] = [];
	const add = (room: string, kind: FurniturePiece["kind"], x: number, z: number, yaw: number, hx: number, hz: number, h: number, material: SurfaceMaterial, variant = 0) => out.push({ room, kind, x, z, yaw, hx, hz, h, material, variant });
	const b = layout.bossOffice, w = layout.weaponsRoom, c = layout.coffeeRoom, E = Math.PI / 2;
	add("boss", "sofa", b.minX + 2.1, b.minZ + 0.47, 0, 0.98, 0.42, 0.8, "fabric");
	add("boss", "lowTable", b.minX + 2.1, b.minZ + 1.6, 0, 0.52, 0.27, 0.4, "wood");
	add("boss", "cabinet", b.minX + 4.5, b.minZ + 0.34, 0, 0.235, 0.31, 1.32, "metal", 0);
	add("boss", "cabinet", b.minX + 4.98, b.minZ + 0.34, 0, 0.235, 0.31, 1.32, "metal", 1);
	add("boss", "archive", b.deskPos.x - 0.1, 1.72, -E, 0.4, 0.19, 0.27, "wood");
	add("boss", "coatStand", b.maxX - 0.5, -2.2, -E, 0.2, 0.2, 1.8, "wood");
	add("weapons", "lockers", w.minX + 2.5, w.minZ + 0.27, 0, 0.8, 0.25, 1.83, "metal");
	add("weapons", "crate", w.minX + 0.62, w.minZ + 0.66, E, 0.5, 0.33, 0.5, "wood");
	add("coffee", "fridge", c.minX + 6.55, c.minZ + 0.36, 0, 0.36, 0.33, 1.62, "metal");
	add("coffee", "vending", c.minX + 7.05, c.maxZ - 0.42, Math.PI, 0.46, 0.4, 1.83, "metal");
	add("lobby", "suitcase", LOBBY_BENCH.x + 0.08, LOBBY_BENCH.z - 1.17, -E, 0.26, 0.09, 0.42, "plastic");
	layout.rooms.forEach((r, i) => {
		const inX = r.side === "west" ? 1 : -1, x = r.clusterCenters[0]!.x;
		if (i % 3 === 0) add(r.id, "mailCart", x, r.minZ + 0.42, 0, 0.48, 0.25, 0.92, "metal");
		else if (i % 3 === 1) add(r.id, "moving", x, r.minZ + 0.36, 0, 0.84, 0.25, 0.7, "wood");
		else add(r.id, "easel", x + inX * 1.7, r.minZ + 0.62, inX * -0.25, 0.34, 0.27, 1.7, "wood", 0);
	});
	for (const q of layout.conferenceRooms) add(q.id, "easel", q.minX + 0.85, q.minZ + 0.8, Math.PI / 4, 0.36, 0.36, 1.7, "wood", 1);
	return out;
}

export function planProps(layout: FloorLayout): PropPlan {
	const props: PlannedProp[] = [];
	const statics: StaticShape[] = [];
	const stacks: PropPlan["stacks"] = [];
	const contacts: PropPlan["contacts"] = [];
	const desks: DeskPlan[] = [];
	const count = new Map<string, number>();
	const put = (zone: string, kind: PropKind, x: number, y: number, z: number, yaw: number, tint = 0xffffff, pose?: PlannedProp["pose"]) => {
		const n = count.get(zone + kind) ?? 0;
		count.set(zone + kind, n + 1);
		props.push({ kind, key: `${zone}/${kind}/${n}`, x, y, z, yaw, tint, pose });
	};
	const box = (x: number, z: number, hx: number, hz: number, minY: number, maxY: number, material: SurfaceMaterial, round = false) =>
		statics.push({ minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz, minY, maxY, material, round });
	const stack = (x: number, y: number, z: number, h: number, yaw: number, seed: number) => {
		stacks.push({ x, y, z, h, yaw, seed });
		contacts.push({ x, y, z, hx: 0.105, hz: 0.148, yaw });
		box(x, z, 0.105, 0.105, y, y + h, "plastic");
	};
	const mug = (r: Rng, zone: string, x: number, y: number, z: number) => put(zone, "mug", x, y + 0.047, z, r() * 6.28, pick(r, MUGS));
	const pen = (r: Rng, zone: string, x: number, y: number, z: number, yaw = r() * 6.28) => put(zone, "pen", x, y + 0.0045, z, yaw, pick(r, PENS), "lying");
	const paper = (r: Rng, zone: string, x: number, y: number, z: number, yaw: number) => put(zone, "paper", x, y, z, yaw, pick(r, PAPERS));
	const bin = (r: Rng, zone: string, x: number, z: number) => {
		put(zone, "bin", x, 0.15, z, r() * 6.28);
		for (let i = Math.floor(r() * 3); i > 0; i--) {
			const a = r() * 6.28, d = span(r, 0.24, 0.5);
			const bx = x + Math.cos(a) * d, bz = z + Math.sin(a) * d;
			if (statics.some((s) => s.minY < 0.06 && bx > s.minX - 0.05 && bx < s.maxX + 0.05 && bz > s.minZ - 0.05 && bz < s.maxZ + 0.05)) continue;
			put(zone, "ball", bx, 0.02, bz, r() * 6.28);
		}
	};
	/** A run of binders along Z on a credenza, some leaning gaps, facing +/-X. */
	const binderRow = (r: Rng, zone: string, x: number, y: number, z0: number, n: number, faceX: 1 | -1) => {
		let z = z0;
		for (let i = 0; i < n; i++) {
			put(zone, "binder", x + faceX * span(r, -0.015, 0.015), y + 0.158, z, faceX > 0 ? 0 : Math.PI, pick(r, BINDERS), "upright");
			z += 0.0605 + (r() > 0.82 ? 0.07 : 0);
		}
	};

	const furniture = planFurniture(layout);
	const footprint = (f: FurniturePiece): [number, number] => (Math.abs(Math.sin(f.yaw)) > 0.9 ? [f.hz, f.hx] : [f.hx, f.hz]);
	for (const f of furniture) {
		if (f.kind === "easel" || f.kind === "coatStand") { box(f.x, f.z, 0.06, 0.06, 0, f.h, f.material, true); continue; }
		const [hx, hz] = footprint(f);
		if (f.kind !== "lowTable") contacts.push({ x: f.x, y: f.kind === "sofa" ? 0.0135 : 0, z: f.z, hx: f.hx, hz: f.hz, yaw: f.yaw });
		box(f.x, f.z, hx, hz, f.kind === "lowTable" ? f.h - 0.04 : 0, f.kind === "sofa" ? 0.42 : f.h, f.material);
	}

	for (const w of layout.walls) box(w.cx, w.cz, w.width / 2, w.depth / 2, w.baseY ?? 0, (w.baseY ?? 0) + w.height, "plaster");
	for (const s of statics.slice(-layout.walls.length)) s.wall = true;

	for (const room of layout.rooms) {
		const zone = room.id;
		for (const c of room.clusterCenters) {
			box(c.x, c.z, 1.366, 1.366, 0.698, DESK_HEIGHT, "wood");
			box(c.x, c.z, 1.32, 0.02, 0.312, 1.157, "fabric");
			box(c.x, c.z, 0.02, 1.32, 0.312, 1.157, "fabric");
			box(c.x, c.z, 0.095, 0.095, 0, 1.33, "metal");
		}
		for (const slot of room.desks) {
			const r = seeded(`${slot.key}#desk`);
			const yaw = slot.facingYaw + Math.PI;
			const cos = Math.cos(yaw), sin = Math.sin(yaw);
			const at = (right: number, toSeat: number): [number, number] => [slot.terminalPos.x + right * cos + toSeat * sin, slot.terminalPos.z - right * sin + toSeat * cos];
			const hand: 1 | -1 = r() < 0.72 ? 1 : -1;
			const occupied = slot.agentId !== null;
			const desk: DeskPlan = { slot, yaw, occupied, hand, rng: seeded(`${slot.key}#dress`), at };
			desks.push(desk);
			const [tx, tz] = at(0, TERMINAL_CENTRE.z);
			props.push({ kind: "terminal", key: `${slot.key}/terminal`, desk: slot.key, x: tx, y: DESK_HEIGHT + TERMINAL_CENTRE.y, z: tz, yaw, tint: 0xffffff });
			const Y = DESK_HEIGHT;
			// Right side has 0.75 m to the edge, left side 0.60 m to the divider.
			const phoneX = hand > 0 ? -0.44 : 0.5;
			if (occupied || r() > 0.4) {
				const [x, z] = at(phoneX, span(r, -0.12, 0.06));
				put(zone, "phone", x, Y + 0.045, z, yaw + span(r, -0.3, 0.3), pick(r, [0xd8cfb8, 0x2b2d2e, 0xb9ad8c, 0x5a6b5c]));
			}
			if (occupied || r() > 0.55) {
				const [x, z] = at(span(r, 0.47, 0.58), span(r, -0.6, -0.46));
				stack(x, Y, z, span(r, 0.018, 0.075), yaw + span(r, -0.15, 0.15), r());
			}
			if (!occupied) continue;
			const side = hand > 0 ? span(r, 0.36, 0.46) : span(r, -0.42, -0.36);
			if (r() > 0.12) { const [x, z] = at(side, span(r, 0.1, 0.26)); mug(r, zone, x, Y, z); }
			if (r() > 0.66) { const [x, z] = at(span(r, -0.5, -0.36), span(r, -0.7, -0.5)); mug(r, zone, x, Y, z); }
			const sheetX = hand > 0 ? 0.55 : 0.42;
			for (let i = 1 + Math.floor(r() * 3); i > 0; i--) {
				const [x, z] = at(sheetX + span(r, -0.03, 0.06), span(r, -0.12, 0.26));
				paper(r, zone, x, Y, z, yaw + span(r, -0.5, 0.35));
			}
			for (let i = 1 + Math.floor(r() * 2); i > 0; i--) {
				const [x, z] = at(hand * span(r, 0.345, 0.53), span(r, 0.32, 0.41));
				pen(r, zone, x, Y, z, yaw + 1.57 + span(r, -0.5, 0.5));
			}
			if (r() > 0.45) { const [x, z] = at(0.31 + r() * 0.03, span(r, -0.28, -0.12)); put(zone, "stapler", x, Y + 0.028, z, yaw + span(r, -0.4, 0.4), pick(r, [0x7e1f1f, 0x2a2d2f, 0x55604f])); }
			if (r() > 0.42) {
				const [x, z] = at(span(r, 0.0, 0.2), span(r, -0.68, -0.6));
				const by = yaw + Math.PI / 2 + span(r, -0.12, 0.12);
				put(zone, "binder", x, Y + 0.029, z, by, pick(r, BINDERS));
				if (r() > 0.5) put(zone, "binder", x, Y + 0.0872, z, by + span(r, -0.18, 0.18), pick(r, BINDERS));
			}
			if (r() > 0.25) { const [x, z] = r() > 0.35 ? at(span(r, 0.92, 1.0), span(r, 0.05, 0.3)) : at(0.5, -0.1); bin(r, zone, x, z); }
		}
		// Credenza below the far painting.
		const r = seeded(`${room.id}#credenza`);
		const west = room.side === "west";
		const cx = west ? room.minX + 0.25 : room.maxX - 0.25;
		const cz = room.center.z;
		box(cx, cz, 0.23, 1.1, 0, CREDENZA_TOP_Y, "wood");
		for (const z of [room.minZ + 0.65, room.maxZ - 0.65]) box(west ? room.minX + 0.65 : room.maxX - 0.65, z, 0.22, 0.22, 0, 0.44, "stone", true);
		const n = 5 + Math.floor(r() * 5);
		binderRow(r, zone, cx, CREDENZA_TOP_Y, cz - 1.0, n, west ? 1 : -1);
		stack(cx + span(r, -0.05, 0.05), CREDENZA_TOP_Y, cz + 0.46, span(r, 0.05, 0.12), Math.PI / 2 + span(r, -0.14, 0.14), r());
		stack(cx, CREDENZA_TOP_Y, cz + 0.71, span(r, 0.02, 0.06), Math.PI / 2 + span(r, -0.08, 0.08), r());
		paper(r, zone, cx + 0.02, CREDENZA_TOP_Y, cz + 0.95, Math.PI / 2 + span(r, -0.12, 0.12));
		if (r() > 0.3) mug(r, zone, cx + (west ? 0.1 : -0.1), CREDENZA_TOP_Y, cz + 0.2);
	}

	// Boss's office
	const boss = layout.bossOffice;
	{
		const r = seeded("boss");
		box(boss.deskPos.x, boss.deskPos.z, 0.56, 1.275, 0, BOSS_DESK_TOP_Y, "wood");
		box(boss.managerPcPos.x, boss.managerPcPos.z, 0.25, 0.25, BOSS_DESK_TOP_Y, BOSS_DESK_TOP_Y + 0.37, "plastic");
		box(boss.maxX - 0.26, 0, 0.24, 1.2, 0, 0.74, "wood");
		for (const [z, h] of [[1.06, 0.43], [0.6, 0.06]] as const) box(boss.deskPos.x - 0.34, z, 0.165, 0.125, BOSS_DESK_TOP_Y, BOSS_DESK_TOP_Y + h, "plastic");
		for (const z of [1.06, 0.6]) contacts.push({ x: boss.deskPos.x - 0.34, y: BOSS_DESK_TOP_Y, z, hx: 0.165, hz: 0.125, yaw: 0 });
		put("boss", "phone", boss.deskPos.x + 0.36, BOSS_DESK_TOP_Y + 0.045, -0.72, Math.PI / 2 + 0.2, 0x7c1c1c);
		pen(r, "boss", boss.deskPos.x + 0.3, BOSS_DESK_TOP_Y, 0.14, 0.4);
		mug(r, "boss", boss.deskPos.x + 0.42, BOSS_DESK_TOP_Y, 0.28);
		binderRow(r, "boss", boss.maxX - 0.27, 0.74, -1.1, 9, -1);
		stack(boss.maxX - 0.27, 0.74, 0.75, 0.05, 0.1, 0.4);
		bin(r, "boss", boss.deskPos.x + 0.75, 1.15);
	}

	// Lobby
	{
		const r = seeded("lobby");
		const d = layout.lobby.receptionDeskPos;
		box(d.x, d.z + 0.03, 1.52, 0.45, 0, RECEPTION_TOP_Y, "wood");
		box(LOBBY_BENCH.x, LOBBY_BENCH.z, LOBBY_BENCH.halfX, LOBBY_BENCH.halfZ, 0.12, LOBBY_BENCH.seatY, "fabric");
		box(LOBBY_TABLE.x, LOBBY_TABLE.z, LOBBY_TABLE.half, LOBBY_TABLE.half, LOBBY_TABLE.topY - 0.03, LOBBY_TABLE.topY, "wood");
		box(UMBRELLA_STAND.x, UMBRELLA_STAND.z, UMBRELLA_STAND.r, UMBRELLA_STAND.r, 0, UMBRELLA_STAND.h, "metal", true);
		put("lobby", "phone", d.x - 1.2, RECEPTION_TOP_Y + 0.045, d.z - 0.06, Math.PI - 0.3, 0xd8cfb8);
		put("lobby", "binder", d.x + 0.42, RECEPTION_TOP_Y + 0.029, d.z + 0.2, Math.PI / 2 + 0.08, 0x23303c);
		pen(r, "lobby", d.x + 0.66, RECEPTION_TOP_Y, d.z + 0.22, 0.5);
		paper(r, "lobby", d.x + 0.05, RECEPTION_TOP_Y, d.z - 0.12, 0.2);
		mug(r, "lobby", d.x - 0.88, RECEPTION_TOP_Y, d.z - 0.2);
		mug(r, "lobby", LOBBY_TABLE.x + 0.13, LOBBY_TABLE.topY, LOBBY_TABLE.z - 0.14);
		bin(r, "lobby", d.x + 1.2, d.z - 0.75);
	}

	// Coffee room
	{
		const c = layout.coffeeRoom;
		const r = seeded("coffee");
		box(c.counterPos.x - 0.02, c.counterPos.z, 0.43, 2.57, 0.9, COUNTER_TOP_Y, "stone");
		box(c.counterPos.x, c.counterPos.z, 0.38, 2.5, 0, 0.9, "wood");
		box(c.counterPos.x + 0.25, c.counterPos.z + 0.06, 0.06, 0.06, COUNTER_TOP_Y, COUNTER_TOP_Y + 0.27, "plastic");
		box(c.counterPos.x + 0.26, c.counterPos.z + 0.7, 0.08, 0.19, COUNTER_TOP_Y, COUNTER_TOP_Y + 0.13, "plastic");
		for (const [dx, dz, q] of [[0.25, 0.06, 0.06], [-0.02, 0.62, 0.042], [-0.07, 0.74, 0.042], [0.22, 1.6, 0.09], [0.23, 2.14, 0.1], [0.27, 2.4, 0.036]] as const) contacts.push({ x: c.counterPos.x + dx, y: COUNTER_TOP_Y, z: c.counterPos.z + dz, hx: q, hz: q, yaw: 0 });
		contacts.push({ x: c.counterPos.x + 0.27, y: COUNTER_TOP_Y, z: c.counterPos.z + 0.7, hx: 0.075, hz: 0.18, yaw: 0 });
		// The brewer, and the tins beside it
		for (const [dx, dz, hx, hz, h] of [[-0.035, -1.61, 0.285, 0.295, 0.665], [0.06, -0.955, 0.24, 0.28, 0.2]] as const) {
			box(c.counterPos.x + dx, c.counterPos.z + dz, hx, hz, COUNTER_TOP_Y, COUNTER_TOP_Y + h, "metal");
			contacts.push({ x: c.counterPos.x + dx, y: COUNTER_TOP_Y, z: c.counterPos.z + dz, hx: hx * 0.95, hz: hz * 0.95, yaw: 0 });
		}
		box(c.maxX - 0.13, c.counterPos.z, 0.12, 1.8, 1.702, 1.738, "wood");
		box(c.coolerPos.x, c.coolerPos.z, 0.19, 0.19, 0, 1.03, "plastic");
		for (const z of [c.minZ + 0.65, c.maxZ - 0.65]) box(c.maxX - 0.55, z, 0.2, 0.2, 0, 0.42, "stone", true);
		c.tables.forEach((t, i) => {
			box(t.x, t.z, 0.52, 0.52, 0.739, CAFE_TOP_Y, "wood", true);
			box(t.x, t.z, 0.04, 0.04, 0.02, 0.74, "metal", true);
			box(t.x, t.z, 0.3, 0.3, 0, 0.026, "metal", true);
			// The second table holds the cake (RoomStories.ts).
			if (i === 1) box(t.x + 0.02, t.z - 0.03, 0.17, 0.15, CAFE_TOP_Y, CAFE_TOP_Y + 0.08, "plastic");
			if (i === 1) contacts.push({ x: t.x + 0.02, y: CAFE_TOP_Y, z: t.z - 0.03, hx: 0.2, hz: 0.145, yaw: 0.35 }, { x: t.x + 0.3, y: CAFE_TOP_Y, z: t.z + 0.24, hx: 0.06, hz: 0.06, yaw: 0 }, { x: t.x + 0.3, y: CAFE_TOP_Y, z: t.z - 0.24, hx: 0.05, hz: 0.05, yaw: 0 });
			mug(r, "coffee", t.x + (i ? 0.02 : 0.16), CAFE_TOP_Y, t.z - (i ? 0.33 : 0.12));
			mug(r, "coffee", t.x - (i ? 0.36 : 0.2), CAFE_TOP_Y, t.z + (i ? 0.12 : -0.22));
			if (!i) paper(r, "coffee", t.x + 0.02, CAFE_TOP_Y, t.z + 0.19, span(r, -1, 1));
			for (const s of [-1, 1]) put("coffee", "stool", t.x + s * span(r, 0.72, 0.82), 0.241, t.z + span(r, -0.16, 0.16), r() * 6.28);
		});
		for (let i = 0; i < 4; i++) mug(r, "coffee", c.counterPos.x - span(r, 0.05, 0.3), COUNTER_TOP_Y, c.counterPos.z - 0.42 + i * 0.13);
		for (let i = 0, z = c.counterPos.z - 1.5; i < 9; i++, z += r() < 0.3 ? span(r, 0.4, 0.55) : span(r, 0.11, 0.2)) mug(r, "coffee", c.maxX - span(r, 0.11, 0.16), 1.738, z);
		bin(r, "coffee", c.counterPos.x - 0.62, c.counterPos.z + 1.9);
	}

	for (const c of layout.conferenceRooms) {
		const r = seeded(c.id);
		const alongX = c.side !== "north";
		const L = 2.2, W = 1.0;
		box(c.tablePos.x, c.tablePos.z, alongX ? L : W, alongX ? W : L, 0.71, CONF_TOP_Y, "wood");
		const at = (l: number, w: number): [number, number] => (alongX ? [c.tablePos.x + l, c.tablePos.z + w] : [c.tablePos.x + w, c.tablePos.z + l]);
		for (let i = 0; i < 3; i++) {
			const s = r() > 0.5 ? 1 : -1;
			const l = -1.7 + i * 1.45 + span(r, -0.2, 0.2);
			const [x, z] = at(l, s * span(r, 0.22, 0.34)); paper(r, c.id, x, CONF_TOP_Y, z, r() * 6.28);
			const [px, pz] = at(l + 0.22, s * 0.34); pen(r, c.id, px, CONF_TOP_Y, pz);
			if (i !== 1) { const [mx, mz] = at(l - 0.24, s * 0.3); mug(r, c.id, mx, CONF_TOP_Y, mz); }
		}
		contacts.push(alongX ? { x: c.tablePos.x + 0.25, y: CONF_TOP_Y, z: c.tablePos.z + 0.62, hx: 0.115, hz: 0.058, yaw: 0.2 } : { x: c.tablePos.x + 0.62, y: CONF_TOP_Y, z: c.tablePos.z + 0.73, hx: 0.115, hz: 0.058, yaw: Math.PI / 2 + 0.2 });
		bin(r, c.id, c.minX + 0.4, c.maxZ - 0.45);
	}

	const w = layout.weaponsRoom;
	box(w.minX + 0.64, 0, 0.46, 2.4, 0.785, 0.855, "metal");
	box(w.minX + 0.14, 0, 0.04, 2.38, 0.87, 2.45, "metal");
	contacts.push({ x: w.minX + 0.72, y: 0.855, z: 0.68, hx: 0.23, hz: 0.155, yaw: Math.PI / 2 + 0.12 });
	for (const z of [-0.9, -0.62, 0.75]) contacts.push({ x: w.minX + 0.62, y: 0, z, hx: 0.14, hz: 0.075, yaw: 0 });

	const inside = (a: { minX: number; maxX: number; minZ: number; maxZ: number }, x: number, z: number) => x >= a.minX && x <= a.maxX && z >= a.minZ && z <= a.maxZ;
	const floorAt = (x: number, z: number): SurfaceMaterial => (inside(layout.lobby, x, z) || inside(layout.coffeeRoom, x, z) || inside(w, x, z) ? "stone" : "carpet");
	const aabb = (x: number, z: number, hx: number, hz: number, label: string): AABB => ({ minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz, label });
	return {
		props, statics, desks, stacks, furniture, contacts, floorAt,
		colliders: [
			...furniture.map((f): AABB => { const [hx, hz] = footprint(f); return { ...aabb(f.x, f.z, hx, hz, `prop-${f.kind}`), maxY: f.h }; }),
			aabb(LOBBY_BENCH.x, LOBBY_BENCH.z, LOBBY_BENCH.halfX, LOBBY_BENCH.halfZ, "lobby-bench"),
			aabb(LOBBY_TABLE.x, LOBBY_TABLE.z, LOBBY_TABLE.half, LOBBY_TABLE.half, "lobby-table"),
			aabb(UMBRELLA_STAND.x, UMBRELLA_STAND.z, UMBRELLA_STAND.r, UMBRELLA_STAND.r, "umbrella-stand"),
		],
	};
}
