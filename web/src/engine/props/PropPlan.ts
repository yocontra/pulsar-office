/** Deterministic placement shared by the static dressing and the physics props. No three.js, no DOM. */
import { BOSS_DESK_TOP_Y, DESK_HEIGHT, type AABB, type DeskSlot, type FloorLayout } from "../FloorLayout.ts";
import type { BodyDef, StaticShape, SurfaceMaterial } from "./PropSolver.ts";

export type PropKind = "mug" | "paper" | "pen" | "binder" | "bin" | "phone" | "stool" | "ball" | "stapler" | "casing" | "shard";

export const PROP_BODY: Record<PropKind, Omit<BodyDef, "x" | "y" | "z" | "type">> = {
	mug: { shape: "cylinder", hx: 0.041, hy: 0.047, hz: 0.041, mass: 0.36, friction: 0.45, restitution: 0.18, breakSpeed: 2.9 },
	paper: { shape: "sheet", hx: 0.105, hy: 0.0004, hz: 0.1485, mass: 0.005, friction: 0.55, restitution: 0 },
	pen: { shape: "cylinder", hx: 0.0045, hy: 0.069, hz: 0.0045, mass: 0.011, friction: 0.35, restitution: 0.3 },
	binder: { shape: "box", hx: 0.13, hy: 0.029, hz: 0.158, mass: 1.1, friction: 0.55, restitution: 0.05 },
	bin: { shape: "cylinder", hx: 0.135, hy: 0.15, hz: 0.135, mass: 0.9, friction: 0.4, restitution: 0.25 },
	phone: { shape: "box", hx: 0.095, hy: 0.045, hz: 0.11, mass: 1.2, friction: 0.7, restitution: 0.08 },
	stool: { shape: "cylinder", hx: 0.19, hy: 0.241, hz: 0.19, mass: 5.5, friction: 0.45, restitution: 0.12 },
	ball: { shape: "box", hx: 0.024, hy: 0.02, hz: 0.023, mass: 0.006, friction: 0.7, restitution: 0.2 },
	stapler: { shape: "box", hx: 0.019, hy: 0.028, hz: 0.072, mass: 0.32, friction: 0.5, restitution: 0.12 },
	casing: { shape: "cylinder", hx: 0.0055, hy: 0.0105, hz: 0.0055, mass: 0.008, friction: 0.35, restitution: 0.42 },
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
}

export interface DeskPlan {
	slot: DeskSlot;
	/** Yaw that turns local +Z to the occupant, so local +X is the occupant's right hand. */
	yaw: number;
	occupied: boolean;
	hand: 1 | -1;
	rng: Rng;
	at: (right: number, toSeat: number) => [number, number];
}

export interface PropPlan {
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

export function planProps(layout: FloorLayout): PropPlan {
	const props: PlannedProp[] = [];
	const statics: StaticShape[] = [];
	const stacks: PropPlan["stacks"] = [];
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

	for (const w of layout.walls) box(w.cx, w.cz, w.width / 2, w.depth / 2, w.baseY ?? 0, (w.baseY ?? 0) + w.height, "plaster");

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
			const turned = Math.abs(sin) > 0.5;
			const term = (toSeat: number, hw: number, hd: number, h: number) => {
				const [x, z] = at(0, toSeat);
				box(x, z, turned ? hd : hw, turned ? hw : hd, DESK_HEIGHT, DESK_HEIGHT + h, "plastic");
			};
			term(-0.1, 0.25, 0.26, 0.392);
			term(0.24, 0.255, 0.09, 0.08);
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
				const [x, z] = at(hand * span(r, 0.3, 0.52), span(r, 0.32, 0.41));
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
		box(c.counterPos.x + 0.06, c.counterPos.z - 0.85, 0.2, 0.3, COUNTER_TOP_Y, 1.385, "metal");
		box(c.maxX - 0.13, c.counterPos.z, 0.12, 1.8, 1.702, 1.738, "wood");
		box(c.coolerPos.x, c.coolerPos.z, 0.19, 0.19, 0, 1.3, "plastic");
		for (const z of [c.minZ + 0.65, c.maxZ - 0.65]) box(c.maxX - 0.55, z, 0.2, 0.2, 0, 0.42, "stone", true);
		c.tables.forEach((t, i) => {
			box(t.x, t.z, 0.52, 0.52, 0.739, CAFE_TOP_Y, "wood", true);
			box(t.x, t.z, 0.04, 0.04, 0.02, 0.74, "metal", true);
			box(t.x, t.z, 0.3, 0.3, 0, 0.026, "metal", true);
			mug(r, "coffee", t.x + 0.16, CAFE_TOP_Y, t.z - 0.12);
			mug(r, "coffee", t.x - 0.2, CAFE_TOP_Y, t.z + (i ? 0.2 : -0.22));
			paper(r, "coffee", t.x + 0.02, CAFE_TOP_Y, t.z + 0.19, span(r, -1, 1));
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
		bin(r, c.id, c.minX + 0.4, c.maxZ - 0.45);
	}

	const w = layout.weaponsRoom;
	box(w.minX + 0.64, 0, 0.46, 2.4, 0.785, 0.855, "metal");
	box(w.minX + 0.14, 0, 0.04, 2.38, 0.87, 2.45, "metal");

	const inside = (a: { minX: number; maxX: number; minZ: number; maxZ: number }, x: number, z: number) => x >= a.minX && x <= a.maxX && z >= a.minZ && z <= a.maxZ;
	const floorAt = (x: number, z: number): SurfaceMaterial => (inside(layout.lobby, x, z) || inside(layout.coffeeRoom, x, z) || inside(w, x, z) ? "stone" : "carpet");
	const aabb = (x: number, z: number, hx: number, hz: number, label: string): AABB => ({ minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz, label });
	return {
		props, statics, desks, stacks, floorAt,
		colliders: [
			aabb(LOBBY_BENCH.x, LOBBY_BENCH.z, LOBBY_BENCH.halfX, LOBBY_BENCH.halfZ, "lobby-bench"),
			aabb(LOBBY_TABLE.x, LOBBY_TABLE.z, LOBBY_TABLE.half, LOBBY_TABLE.half, "lobby-table"),
			aabb(UMBRELLA_STAND.x, UMBRELLA_STAND.z, UMBRELLA_STAND.r, UMBRELLA_STAND.r, "umbrella-stand"),
		],
	};
}
