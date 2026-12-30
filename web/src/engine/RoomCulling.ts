import * as THREE from "three";
import type { FloorLayout } from "./FloorLayout.ts";
import { serviceGaps } from "./WallDamage.ts";

interface Zone { id: string; minX: number; maxX: number; minZ: number; maxZ: number; portals: Portal[] }
interface Portal { ax: number; az: number; bx: number; bz: number; to: Zone; breach?: boolean }

/** Objects may stand this far into a wall and still belong to the room (door frames, wall lamps). */
const EDGE = 0.05;
const PAD = 0.32;
const FULL: readonly [number, number] = [-Math.PI, Math.PI];

/** Rooms are closed boxes that connect only through doorways, so a room that no doorway shows needs no drawing. */
export class RoomGraph {
	readonly zones: Zone[] = [];

	constructor(layout: FloorLayout) {
		const add = (id: string, r: { minX: number; maxX: number; minZ: number; maxZ: number }): Zone => {
			const z = { id, minX: r.minX, maxX: r.maxX, minZ: r.minZ, maxZ: r.maxZ, portals: [] };
			this.zones.push(z);
			return z;
		};
		const link = (a: Zone, b: Zone, ax: number, az: number, bx: number, bz: number) => {
			a.portals.push({ ax, az, bx, bz, to: b });
			b.portals.push({ ax, az, bx, bz, to: a });
		};
		const corridor = add("corridor", layout.corridor);
		const lobby = add("lobby", layout.lobby);
		link(corridor, lobby, corridor.minX, corridor.maxZ, corridor.maxX, corridor.maxZ);
		const behindDoor = (id: string, r: FloorLayout["coffeeRoom"] | FloorLayout["rooms"][number] | FloorLayout["bossOffice"] | FloorLayout["weaponsRoom"] | FloorLayout["conferenceRoom"], from: Zone) => {
			const d = r.door;
			// The opening runs across the door normal; a little extra covers the frame.
			const half = d.width / 2 + 0.1;
			const tx = Math.abs(d.normalZ), tz = Math.abs(d.normalX);
			link(from, add(id, r), d.pos.x - tx * half, d.pos.z - tz * half, d.pos.x + tx * half, d.pos.z + tz * half);
		};
		for (const r of layout.rooms) behindDoor(r.id, r, corridor);
		layout.conferenceRooms.forEach((c, i) => behindDoor(`conf-${i}`, c, corridor));
		behindDoor("coffee", layout.coffeeRoom, corridor);
		const outside = (d: { pos: { x: number; z: number }; normalX: number; normalZ: number }) => this.zoneAt(d.pos.x + d.normalX * 0.6, d.pos.z + d.normalZ * 0.6) ?? corridor;
		behindDoor("boss", layout.bossOffice, outside(layout.bossOffice.door));
		behindDoor("weapons", layout.weaponsRoom, outside(layout.weaponsRoom.door));
		// No door leads there: only a hole does.
		for (const g of serviceGaps(layout)) add(g.id, g);
	}

	/** Holes in walls are openings like doors. Replaces the holes of the last call. */
	setBreaches(list: ReadonlyArray<{ ax: number; az: number; bx: number; bz: number; from: string; to: string }>): void {
		for (const z of this.zones) z.portals = z.portals.filter((p) => !p.breach);
		for (const { ax, az, bx, bz, from, to } of list) {
			const a = this.zones.find((z) => z.id === from), b = this.zones.find((z) => z.id === to);
			if (!a || !b) continue;
			a.portals.push({ ax, az, bx, bz, to: b, breach: true });
			b.portals.push({ ax, az, bx, bz, to: a, breach: true });
		}
	}

	zoneAt(x: number, z: number, pad = 0): Zone | null {
		return this.zones.find((q) => x >= q.minX - pad && x <= q.maxX + pad && z >= q.minZ - pad && z <= q.maxZ + pad) ?? null;
	}

	/**
	 * The rooms that a camera at x,z can see, each with the wedges (from, to angle) that the doorways leave open.
	 * `halfAngle` is half the horizontal view. Null: draw everything.
	 */
	visibleFrom(x: number, z: number, dirX: number, dirZ: number, halfAngle: number): Map<string, number[]> | null {
		const start = this.zoneAt(x, z);
		if (!start) return null;
		const seen = new Map<string, number[]>();
		const angle = (px: number, pz: number) => Math.atan2(dirX * (pz - z) - dirZ * (px - x), dirX * (px - x) + dirZ * (pz - z));
		const visit = (q: Zone, lo: number, hi: number, from: Portal | null, depth: number) => {
			const w = seen.get(q.id);
			if (w) w.push(lo, hi);
			else seen.set(q.id, [lo, hi]);
			if (depth === 0) return;
			for (const p of q.portals) {
				if (from && p.ax === from.ax && p.az === from.az && p.bx === from.bx) continue;
				// Close to a doorway the angles jump around, so take all that lies behind it.
				const len2 = (p.bx - p.ax) ** 2 + (p.bz - p.az) ** 2;
				const t = Math.max(0, Math.min(1, ((x - p.ax) * (p.bx - p.ax) + (z - p.az) * (p.bz - p.az)) / len2));
				const near = Math.hypot(p.ax + t * (p.bx - p.ax) - x, p.az + t * (p.bz - p.az) - z) < 0.7;
				let a = near ? lo : angle(p.ax, p.az);
				let b = near ? hi : angle(p.bx, p.bz);
				if (a > b) [a, b] = [b, a];
				if (b - a > Math.PI) {
					// The opening crosses the direction straight behind the camera.
					if (b < hi) visit(p.to, b, hi, p, depth - 1);
					if (a > lo) visit(p.to, lo, a, p, depth - 1);
					continue;
				}
				const l = Math.max(lo, a), h = Math.min(hi, b);
				if (l < h) visit(p.to, l, h, p, depth - 1);
			}
		};
		visit(start, Math.max(FULL[0], -halfAngle), Math.min(FULL[1], halfAngle), null, 4);
		return seen;
	}
}

/**
 * Hides what stands in rooms that no doorway shows. It uses the layer mask, so it never fights with code that
 * sets `visible`. Objects that reach across rooms stay drawn.
 */
export class RoomCulling {
	readonly graph: RoomGraph;
	private readonly fixed = new Map<string, Array<{ o: THREE.Object3D; x: number; z: number; r: number; on: boolean }>>();
	private moverGroups: readonly THREE.Object3D[] = [];
	private readonly hidden = new WeakSet<THREE.Object3D>();
	private readonly dir = new THREE.Vector3();
	private readonly box = new THREE.Box3();

	constructor(layout: FloorLayout) {
		this.graph = new RoomGraph(layout);
	}

	/** Static objects: each drawable that fits in one room is assigned to that room, once. */
	addStatic(root: THREE.Object3D): void {
		root.updateMatrixWorld(true);
		root.traverse((o) => {
			const m = o as THREE.Mesh;
			// Broken walls grow into other rooms.
			if (o.userData.everyRoom) return;
			if (!m.isMesh && !(o as THREE.Sprite).isSprite && !(o as THREE.Points).isPoints) return;
			if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).computeBoundingBox();
			this.box.setFromObject(o, false);
			if (this.box.isEmpty()) return;
			const { min, max } = this.box;
			const zone = this.graph.zones.find((q) => min.x >= q.minX - PAD && max.x <= q.maxX + PAD && min.z >= q.minZ - PAD && max.z <= q.maxZ + PAD);
			if (!zone) return;
			// A wall between two rooms shows on both sides. The margin covers rounding where it ends exactly on the edge of the next room.
			const both = this.graph.zones.some((q) => q !== zone && min.x <= q.maxX + EDGE && max.x >= q.minX - EDGE && min.z <= q.maxZ + EDGE && max.z >= q.minZ - EDGE);
			if (both) return;
			const item = { o, x: (min.x + max.x) / 2, z: (min.z + max.z) / 2, r: Math.hypot(max.x - min.x, max.z - min.z) / 2 + 0.05, on: true };
			const list = this.fixed.get(zone.id);
			if (list) list.push(item);
			else this.fixed.set(zone.id, [item]);
		});
	}

	/**
	 * People, assigned by where they stand now. The groups are read live, so people who join later are included.
	 * Pass the direct parents of the people. Shared meshes (the stand-ins for distant people) have no place of their own and stay drawn.
	 */
	setMovers(groups: readonly THREE.Object3D[]): void {
		this.moverGroups = groups;
	}

	update(camera: THREE.PerspectiveCamera, off = false): void {
		const e = camera.matrixWorld.elements;
		camera.getWorldDirection(this.dir);
		const flat = Math.hypot(this.dir.x, this.dir.z);
		// Looking far up or down turns the view cone into the whole room.
		const half = flat < 0.75 ? Math.PI : Math.atan((Math.tan((camera.fov * Math.PI) / 360) * camera.aspect) / flat) + 0.12;
		const now = off ? null : this.graph.visibleFrom(e[12]!, e[14]!, this.dir.x / (flat || 1), this.dir.z / (flat || 1), half);
		const x = e[12]!, z = e[14]!, dx = this.dir.x, dz = this.dir.z;
		/** True when a circle on the floor plan touches one of the wedges. */
		const inWedge = (wedges: number[] | undefined, px: number, pz: number, r: number): boolean => {
			if (!wedges) return false;
			const vx = px - x, vz = pz - z, d = Math.hypot(vx, vz);
			if (d <= r + 0.3) return true;
			const c = Math.atan2(dx * vz - dz * vx, dx * vx + dz * vz), w = Math.asin(r / d) + 0.01;
			for (let i = 0; i < wedges.length; i += 2) {
				const lo = wedges[i]! - w, hi = wedges[i + 1]! + w;
				if ((c >= lo && c <= hi) || c + Math.PI * 2 <= hi || c - Math.PI * 2 >= lo) return true;
			}
			return false;
		};
		for (const [id, list] of this.fixed) {
			const wedges = now?.get(id);
			for (const item of list) {
				const on = !now || inWedge(wedges, item.x, item.z, item.r);
				if (on === item.on) continue;
				item.on = on;
				item.o.layers.mask = on ? 1 : 0;
			}
		}
		for (const group of this.moverGroups) for (const root of group.children) {
			if ((root as THREE.InstancedMesh).isInstancedMesh || this.moverGroups.includes(root)) continue;
			const zone = now ? this.graph.zoneAt(root.position.x, root.position.z, -0.5) : null;
			const on = !now || !zone || inWedge(now.get(zone.id), root.position.x, root.position.z, 2);
			if (on === !this.hidden.has(root)) continue;
			if (on) this.hidden.delete(root);
			else this.hidden.add(root);
			root.traverse((o) => { o.layers.mask = on ? 1 : 0; });
		}
	}
}
