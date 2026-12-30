import { serviceGaps } from "../WallDamage.ts";
import { breakerPosition } from "../MainBreaker.ts";
import { SURFACE_ALBEDO } from "../materials/albedo.ts";
import { CORRIDOR_CEILING_Y, DESK_HEIGHT, ROOM_CEILING_Y, type FloorLayout } from "./../FloorLayout.ts";

export type Rgb = readonly [number, number, number];

/** Axis-aligned box the path tracer can hit. All colours are linear. */
export interface GiBox {
	min: Rgb;
	max: Rgb;
	albedo: Rgb;
	/** Emitted radiance. Boxes with a lightId can change at runtime. */
	emit?: Rgb;
	lightId?: string;
	/** Which way the emitter shines. Every emitter with a facing is sampled directly by the baker. */
	facing?: GiFacing;
}

/** -Y ceiling panel, single-sided wall lamps and screens, or a blade sign lit on both Z faces. */
export type GiFacing = "-y" | "+x" | "-x" | "+z" | "-z" | "zz";

export interface GiZone {
	id: string;
	minX: number;
	maxX: number;
	minZ: number;
	maxZ: number;
	ceilingY: number;
}

export interface GiPanel {
	lightId: string;
	zoneId: string;
	x: number;
	y: number;
	z: number;
	halfX: number;
	halfZ: number;
	radiance: Rgb;
}

export interface GiScene {
	boxes: GiBox[];
	zones: GiZone[];
	panels: GiPanel[];
	bounds: { minX: number; maxX: number; minZ: number; maxZ: number; maxY: number };
}

export const GI_ALBEDO = {
	wall: SURFACE_ALBEDO.wall,
	ceiling: [0.78, 0.78, 0.75],
	carpetGreen: SURFACE_ALBEDO.roomCarpet,
	carpetCorridor: SURFACE_ALBEDO.corridorCarpet,
	stone: SURFACE_ALBEDO.terrazzo,
	slate: SURFACE_ALBEDO.darkTerrazzo,
	walnut: [0.22, 0.11, 0.055],
	laminate: [0.5, 0.47, 0.38],
	partition: [0.17, 0.2, 0.18],
	steel: [0.35, 0.36, 0.36],
	white: [0.75, 0.75, 0.73],
} as const satisfies Record<string, Rgb>;

const COOL: Rgb = [0.96, 1.0, 0.965];
const WARM: Rgb = [1.0, 0.9, 0.74];
const scale = (c: Rgb, k: number): Rgb => [c[0] * k, c[1] * k, c[2] * k];

/** Turns the floor layout into the exact boxes and light panels that the renderer draws. */
/** A luminous ceiling lens as the architecture really built it (world space, w along x, d along z). */
export interface LightLens { x: number; y: number; z: number; w: number; d: number }

export function buildGiScene(layout: FloorLayout, lenses: readonly LightLens[], pictureLamps: ReadonlyArray<{ x: number; y: number; z: number; halfX: number; halfZ: number }> = []): GiScene {
	const boxes: GiBox[] = [];
	const zones: GiZone[] = [];
	const panels: GiPanel[] = [];
	const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, albedo: Rgb, extra: Partial<GiBox> = {}) =>
		boxes.push({ min: [x0, y0, z0], max: [x1, y1, z1], albedo, ...extra });

	/** Every lens inside the zone becomes a light, so the light and the visible lens always coincide. */
	const zone = (
		id: string,
		r: { minX: number; maxX: number; minZ: number; maxZ: number },
		ceilingY: number,
		floor: Rgb,
		radiance: Rgb,
	) => {
		zones.push({ id, minX: r.minX, maxX: r.maxX, minZ: r.minZ, maxZ: r.maxZ, ceilingY });
		box(r.minX, -0.2, r.minZ, r.maxX, 0, r.maxZ, floor);
		box(r.minX, ceilingY + 0.02, r.minZ, r.maxX, ceilingY + 0.2, r.maxZ, GI_ALBEDO.ceiling);
		for (const l of lenses) {
			if (l.x < r.minX || l.x > r.maxX || l.z < r.minZ || l.z > r.maxZ) continue;
			const halfX = l.w / 2;
			const halfZ = l.d / 2;
			// Position in the name keeps a broken lamp broken when the floor is rebuilt.
			const lightId = `${id}/${Math.round((l.x - r.minX) * 10)}-${Math.round((l.z - r.minZ) * 10)}`;
			panels.push({ lightId, zoneId: id, x: l.x, y: l.y, z: l.z, halfX, halfZ, radiance });
			box(l.x - halfX, l.y, l.z - halfZ, l.x + halfX, ceilingY + 0.02, l.z + halfZ, GI_ALBEDO.white, { emit: radiance, lightId, facing: "-y" });
		}
	};

	zone("lobby", layout.lobby, layout.lobby.ceilingY, GI_ALBEDO.stone, scale(COOL, 8.3));
	zone("corridor", layout.corridor, CORRIDOR_CEILING_Y, GI_ALBEDO.carpetCorridor, scale(COOL, 3.3));
	for (const r of layout.rooms) zone(r.id, r, ROOM_CEILING_Y, GI_ALBEDO.carpetGreen, scale(COOL, 8.0));
	zone("boss", layout.bossOffice, layout.bossOffice.ceilingY, GI_ALBEDO.carpetGreen, scale(WARM, 7.8));
	zone("weapons", layout.weaponsRoom, layout.weaponsRoom.ceilingY, GI_ALBEDO.slate, scale(WARM, 8.3));
	layout.conferenceRooms.forEach((c, i) => zone(`conf-${i}`, c, c.ceilingY, GI_ALBEDO.carpetGreen, scale(COOL, 8.7)));
	zone("coffee", layout.coffeeRoom, layout.coffeeRoom.ceilingY, GI_ALBEDO.stone, scale(WARM, 7.8));

	for (const g of serviceGaps(layout)) {
		zones.push({ id: g.id, minX: g.minX, maxX: g.maxX, minZ: g.minZ, maxZ: g.maxZ, ceilingY: g.ceilingY });
		box(g.minX, -0.2, g.minZ, g.maxX, 0, g.maxZ, GI_ALBEDO.slate);
		box(g.minX, g.ceilingY + 0.02, g.minZ, g.maxX, g.ceilingY + 0.2, g.maxZ, GI_ALBEDO.slate);
		for (const c of g.caps) box(c.minX, c.minY, c.minZ, c.maxX, g.ceilingY + 0.2, c.maxZ, GI_ALBEDO.slate);
	}

	const b = layout.bounds;
	// Slab under everything, so doorway thresholds are not holes.
	box(b.minX - 1, -0.4, b.minZ - 1, b.maxX + 1, -0.002, b.maxZ + 1, GI_ALBEDO.carpetCorridor);

	for (const c of layout.colliders) {
		const l = c.label ?? "";
		if (l.startsWith("wall-")) continue;
		const cx = (c.minX + c.maxX) / 2;
		const cz = (c.minZ + c.maxZ) / 2;
		const solid = (y0: number, y1: number, albedo: Rgb, inset = 0) =>
			box(c.minX + inset, y0, c.minZ + inset, c.maxX - inset, y1, c.maxZ - inset, albedo);
		if (l.startsWith("desk-")) {
			solid(DESK_HEIGHT - 0.045, DESK_HEIGHT - 0.005, GI_ALBEDO.laminate, 0.06);
			box(cx - 1.3, DESK_HEIGHT, cz - 0.025, cx + 1.3, 1.14, cz + 0.025, GI_ALBEDO.partition);
			box(cx - 0.025, DESK_HEIGHT, cz - 1.3, cx + 0.025, 1.14, cz + 1.3, GI_ALBEDO.partition);
		} else if (l.startsWith("conference-table")) {
			solid(0.7, 0.755, GI_ALBEDO.walnut);
			box(cx - 0.5, 0, cz - 0.5, cx + 0.5, 0.7, cz + 0.5, GI_ALBEDO.walnut);
		} else if (l === "coffee-table") {
			solid(0.71, 0.745, GI_ALBEDO.walnut);
		} else if (l === "coffee-counter") solid(0, 0.95, GI_ALBEDO.walnut);
		else if (l === "reception-desk") solid(0, 1.06, GI_ALBEDO.walnut);
		else if (l === "boss-desk") solid(0.05, 0.775, GI_ALBEDO.walnut);
		else if (l === "weapons-bench") solid(0.84, 0.9, GI_ALBEDO.steel);
		else if (/^prop-(sofa|cabinet|archive|lockers|crate|fridge|vending)$/.test(l)) solid(0, l === "prop-sofa" ? 0.4 : (c.maxY ?? 0.5) - 0.2, l === "prop-archive" ? GI_ALBEDO.laminate : l === "prop-sofa" || l === "prop-crate" ? GI_ALBEDO.walnut : GI_ALBEDO.slate, 0.08);
		else if (l === "water-cooler") solid(0, 1.35, GI_ALBEDO.white, 0.12);
	}

	// Lit CRT faces: faint next to the ceiling, but they carry the room when the power is cut.
	for (const d of layout.desksByKey.values()) {
		const fx = Math.sin(d.facingYaw);
		const fz = Math.cos(d.facingYaw);
		// The screen looks back at the seat, so put the emitter on the seat side of the shell.
		const toSeat = Math.sign((d.seatPos.x - d.terminalPos.x) * fx + (d.seatPos.z - d.terminalPos.z) * fz) || -1;
		const px = d.terminalPos.x + fx * toSeat * 0.2;
		const pz = d.terminalPos.z + fz * toSeat * 0.2;
		const hx = Math.abs(fz) * 0.15 + 0.006;
		const hz = Math.abs(fx) * 0.15 + 0.006;
		box(px - hx, DESK_HEIGHT + 0.13, pz - hz, px + hx, DESK_HEIGHT + 0.34, pz + hz, [0.05, 0.05, 0.05], {
			emit: d.agentId ? [0.4, 1.5, 1.05] : [0.05, 0.24, 0.17],
			lightId: `crt/${d.key}`,
			facing: Math.abs(fx) > Math.abs(fz) ? (fx * toSeat > 0 ? "+x" : "-x") : fz * toSeat > 0 ? "+z" : "-z",
		});
	}
	for (const r of layout.rooms) {
		const s = r.door.signPos;
		box(s.x - 0.3, s.y - 0.13, s.z - 0.02, s.x + 0.3, s.y + 0.13, s.z + 0.02, [0.1, 0.1, 0.1], {
			// A sign is readable; it does not light the corridor.
			emit: r.hasAlert ? [0.3, 0.02, 0.02] : [0.03, 0.2, 0.09],
			lightId: `sign/${r.id}`,
			facing: "zz",
		});
	}

	pictureLamps.forEach((l, i) => {
		box(l.x - l.halfX, l.y, l.z - l.halfZ, l.x + l.halfX, l.y + 0.03, l.z + l.halfZ, GI_ALBEDO.white, { emit: scale(WARM, 42), lightId: `sign/picture-${i}`, facing: "-y" });
	});
	// Battery egress lamps: dark until the power fails, then dim red pools along the corridor and at the lobby doors.
	// A trace of white in the red: a real lens leaks some, and objects keep a little of their own colour.
	const red: Rgb = [7.4, 0.95, 0.62];
	const c = layout.corridor;
	for (let i = 0, z = c.maxZ - 2.2; z > c.minZ + 1; z -= 5.5, i++) {
		const x = i % 2 ? c.minX + 0.03 : c.maxX - 0.03;
		box(x - 0.03, 2.3, z - 0.2, x + 0.03, 2.38, z + 0.2, GI_ALBEDO.white, { emit: red, lightId: `emergency/c${i}`, facing: i % 2 ? "+x" : "-x" });
	}
	// One above the main breaker, so that the way back to the light can be found.
	const main = breakerPosition(layout);
	box(c.maxX - 0.06, 2.3, main.z - 0.2, c.maxX, 2.38, main.z + 0.2, GI_ALBEDO.white, { emit: scale(red, 2.2), lightId: "emergency/breaker", facing: "-x" });
	// One lamp above the exit sign on the inside of each room door.
	for (const r of layout.rooms) {
		const west = r.side === "west";
		const x = west ? r.maxX - 0.16 : r.minX + 0.16;
		box(x - 0.03, 2.79, r.door.pos.z - 0.22, x + 0.03, 2.87, r.door.pos.z + 0.22, GI_ALBEDO.white, { emit: scale(red, 12), lightId: `emergency/${r.id}`, facing: west ? "-x" : "+x" });
	}
	// The other rooms: a door normal points out of the room, so the lamp hangs on its other side.
	const special = [["boss", layout.bossOffice], ["weapons", layout.weaponsRoom], ["coffee", layout.coffeeRoom], ...layout.conferenceRooms.map((r, i) => [`conf-${i}`, r] as const)] as const;
	for (const [id, r] of special) {
		const { pos, normalX: nx, normalZ: nz } = r.door;
		// 16 cm in from the edge of the room, so that the lamp clears the wall.
		const x = nx > 0.5 ? r.maxX - 0.16 : nx < -0.5 ? r.minX + 0.16 : pos.x, z = nz > 0.5 ? r.maxZ - 0.16 : nz < -0.5 ? r.minZ + 0.16 : pos.z;
		const hx = Math.abs(nz) > 0.5 ? 0.22 : 0.03, hz = Math.abs(nz) > 0.5 ? 0.03 : 0.22;
		box(x - hx, 2.79, z - hz, x + hx, 2.87, z + hz, GI_ALBEDO.white, {
			emit: scale(red, 15),
			lightId: `emergency/${id}`,
			facing: nx > 0.5 ? "-x" : nx < -0.5 ? "+x" : nz > 0.5 ? "-z" : "+z",
		});
	}
	// Two stronger lamps on the end wall of the lobby wash the floor and the desk.
	for (const s of [-1, 1]) {
		const z = layout.lobby.minZ + 0.16;
		box(s * 1.95 - 0.25, 2.86, z - 0.03, s * 1.95 + 0.25, 2.96, z + 0.03, GI_ALBEDO.white, { emit: scale(red, 5), lightId: `emergency/l${s}`, facing: "+z" });
	}

	// Last, so that the numbers of all other boxes stay when a wall breaks.
	for (const w of layout.walls) {
		const y0 = w.baseY ?? 0;
		box(w.cx - w.width / 2, y0, w.cz - w.depth / 2, w.cx + w.width / 2, y0 + w.height, w.cz + w.depth / 2, GI_ALBEDO.wall);
	}

	return {
		boxes,
		zones,
		panels,
		bounds: { minX: b.minX - 0.5, maxX: b.maxX + 0.5, minZ: b.minZ - 0.5, maxZ: b.maxZ + 0.5, maxY: 3.36 },
	};
}
