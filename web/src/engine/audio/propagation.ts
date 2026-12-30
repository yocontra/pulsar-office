/** How sound gets from one room to another: through the open doorways, bent and low-passed. Pure functions. */
import { WALL_THICKNESS, type DoorSpec, type FloorLayout, type Vec3 } from "../FloorLayout.ts";

export interface Propagation {
	/** Linear gain on top of the distance law. */
	directGain: number;
	lowpassHz: number;
	/** Where the sound seems to come from: towards the doorway, at the length of the real path. */
	virtualPos: Vec3;
	/** Path length through the doorways in metres. */
	pathLength: number;
	/** Walls between the two points on the straight line. */
	walls: number;
}

export const OPEN_LOWPASS_HZ = 20000;
const MIN_LOWPASS_HZ = 260;

/**
 * Loss from the geometry. The barrier formula of Maekawa gives the insertion loss 10 log10(1 + 20 N), where
 * N = 2 detour / wavelength (the usual 3 is 1 here, so there is no step at the shadow edge). The level is taken at
 * 250 Hz and the filter just below the frequency that loses 6 dB more, because
 * the frame and the carpet at the door take some of the top too. Each further wall is one more room boundary that
 * keeps energy back. Both results fall monotonically with walls and with detour.
 */
export function occlusionFor(walls: number, detour: number): { directGain: number; lowpassHz: number } {
	if (walls <= 0) return { directGain: 1, lowpassHz: OPEN_LOWPASS_HZ };
	const k = 40 / 343, d = Math.max(0, detour);
	const atRef = 1 + k * d * 250;
	const extra = walls - 1;
	const cut = d < 1e-4 ? OPEN_LOWPASS_HZ : (0.95 * (4 * atRef - 1)) / (k * d);
	return {
		directGain: Math.max(0.02, atRef ** -0.5 * 0.7 ** extra),
		lowpassHz: Math.max(MIN_LOWPASS_HZ, Math.min(OPEN_LOWPASS_HZ, cut) * 0.72 ** extra),
	};
}

/** Walls that the straight line crosses. A line through an open doorway crosses none. */
export function countWalls(layout: FloorLayout, ax: number, az: number, bx: number, bz: number): number {
	const dx = bx - ax, dz = bz - az;
	const hits: number[] = [];
	for (const w of layout.walls) {
		if (w.kind === "trim" || (w.baseY ?? 0) > 1.2 || w.height < 1.8) continue;
		let t0 = 0, t1 = 1;
		const clip = (o: number, d: number, lo: number, hi: number) => {
			if (Math.abs(d) < 1e-9) return o >= lo && o <= hi;
			const a = (lo - o) / d, b = (hi - o) / d;
			t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
			return t0 <= t1;
		};
		if (clip(ax, dx, w.cx - w.width / 2, w.cx + w.width / 2) && clip(az, dz, w.cz - w.depth / 2, w.cz + w.depth / 2)) hits.push((t0 + t1) / 2);
	}
	// Two boxes that touch (a corner, or two layers of one wall) are one wall.
	hits.sort((a, b) => a - b);
	const len = Math.hypot(dx, dz);
	let n = 0, last = -Infinity;
	for (const t of hits) { if ((t - last) * len > 0.45) n++; last = t; }
	return n;
}

interface Aperture { x: number; z: number; alongX: boolean; half: number }

const doorAperture = (d: DoorSpec): Aperture => ({ x: d.pos.x, z: d.pos.z, alongX: Math.abs(d.normalZ) > 0.5, half: d.width / 2 - 0.12 });

/** The room door at a position, or the open hub (corridor or lobby) when there is none. */
function locate(layout: FloorLayout, x: number, z: number): { id: string; door: DoorSpec | null; hub: "lobby" | "hall" } {
	// The depth of the door frame belongs to the room: there the door plane is already behind you.
	const m = WALL_THICKNESS - 0.005;
	const inside = (b: { minX: number; maxX: number; minZ: number; maxZ: number }) => x >= b.minX - m && x <= b.maxX + m && z >= b.minZ - m && z <= b.maxZ + m;
	const hubOf = (d: DoorSpec) => (d.pos.z > layout.lobby.minZ ? "lobby" : "hall") as "lobby" | "hall";
	const room = (id: string, door: DoorSpec) => ({ id, door, hub: hubOf(door) });
	for (const r of layout.rooms) if (inside(r)) return room(r.id, r.door);
	for (const c of layout.conferenceRooms) if (inside(c)) return room(c.id, c.door);
	if (inside(layout.coffeeRoom)) return room("coffee", layout.coffeeRoom.door);
	if (inside(layout.bossOffice)) return room("boss", layout.bossOffice.door);
	if (inside(layout.weaponsRoom)) return room("weapons", layout.weaponsRoom.door);
	const hub = z > layout.lobby.minZ ? "lobby" : "hall";
	return { id: hub, door: null, hub };
}

/** Same acoustic volume: the sound feeds the reverb of the listener's room directly. */
export function sameSpace(layout: FloorLayout, a: Vec3, b: Vec3): boolean {
	return locate(layout, a.x, a.z).id === locate(layout, b.x, b.z).id;
}

export function computePropagation(layout: FloorLayout, listener: Vec3, source: Vec3): Propagation {
	const from = locate(layout, listener.x, listener.z), to = locate(layout, source.x, source.z);
	const straight = Math.hypot(source.x - listener.x, source.z - listener.z);
	const open: Propagation = { directGain: 1, lowpassHz: OPEN_LOWPASS_HZ, virtualPos: { ...source }, pathLength: straight, walls: 0 };
	if (from.id === to.id) return open;

	const gates: Aperture[] = [];
	if (from.door) gates.push(doorAperture(from.door));
	if (from.hub !== to.hub) gates.push({ x: 0, z: layout.lobby.minZ, alongX: true, half: (layout.corridor.maxX - layout.corridor.minX) / 2 - 0.12 });
	if (to.door) gates.push(doorAperture(to.door));

	// Shortest path: pull each point along its opening to the straight line between its neighbours, a few times.
	const pts = gates.map((g) => ({ x: g.x, z: g.z }));
	for (let pass = 0; pass < 6; pass++) {
		for (let i = 0; i < gates.length; i++) {
			const g = gates[i]!, a = i === 0 ? listener : pts[i - 1]!, b = i === gates.length - 1 ? source : pts[i + 1]!, p = pts[i]!;
			if (g.alongX) {
				const da = Math.abs(a.z - g.z), db = Math.abs(b.z - g.z), t = da + db < 1e-6 ? 0.5 : da / (da + db);
				p.x = Math.max(g.x - g.half, Math.min(g.x + g.half, a.x + (b.x - a.x) * t));
			} else {
				const da = Math.abs(a.x - g.x), db = Math.abs(b.x - g.x), t = da + db < 1e-6 ? 0.5 : da / (da + db);
				p.z = Math.max(g.z - g.half, Math.min(g.z + g.half, a.z + (b.z - a.z) * t));
			}
		}
	}
	let pathLength = 0, px = listener.x, pz = listener.z;
	let aim: { x: number; z: number } | null = null;
	for (const p of [...pts, source]) {
		const seg = Math.hypot(p.x - px, p.z - pz);
		// Aim at the point 1 m along the path. The direction then stays stable while the listener walks through the door.
		if (!aim && pathLength + seg >= 1) { const t = (1 - pathLength) / seg; aim = { x: px + (p.x - px) * t, z: pz + (p.z - pz) * t }; }
		pathLength += seg; px = p.x; pz = p.z;
	}
	const detour = pathLength - straight;
	const walls = countWalls(layout, listener.x, listener.z, source.x, source.z);
	if (detour < 0.004 && walls === 0) return open;
	const effective = Math.max(1, walls);
	const { directGain, lowpassHz } = occlusionFor(effective, detour);
	const ax = (aim ?? source).x - listener.x, az = (aim ?? source).z - listener.z, al = Math.hypot(ax, az);
	const virtualPos = al < 1e-3
		? { ...source }
		: { x: listener.x + (ax / al) * pathLength, y: listener.y + (source.y - listener.y) * 0.5, z: listener.z + (az / al) * pathLength };
	return { directGain, lowpassHz, virtualPos, pathLength, walls: effective };
}
