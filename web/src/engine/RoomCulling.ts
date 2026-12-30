import * as THREE from "three";
import type { FloorLayout } from "./FloorLayout.ts";

interface Zone { id: string; minX: number; maxX: number; minZ: number; maxZ: number; portals: Portal[] }
interface Portal { ax: number; az: number; bx: number; bz: number; to: Zone }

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
	}

	zoneAt(x: number, z: number, pad = 0): Zone | null {
		return this.zones.find((q) => x >= q.minX - pad && x <= q.maxX + pad && z >= q.minZ - pad && z <= q.maxZ + pad) ?? null;
	}

	/** Ids of the rooms that a camera at x,z can see. `halfAngle` is half the horizontal view. Null: draw everything. */
	visibleFrom(x: number, z: number, dirX: number, dirZ: number, halfAngle: number): Set<string> | null {
		const start = this.zoneAt(x, z);
		if (!start) return null;
		const seen = new Set<string>();
		const angle = (px: number, pz: number) => Math.atan2(dirX * (pz - z) - dirZ * (px - x), dirX * (px - x) + dirZ * (pz - z));
		const visit = (q: Zone, lo: number, hi: number, from: Portal | null, depth: number) => {
			seen.add(q.id);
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
	private readonly graph: RoomGraph;
	private readonly fixed = new Map<string, THREE.Object3D[]>();
	private moverGroups: readonly THREE.Object3D[] = [];
	private readonly hidden = new WeakSet<THREE.Object3D>();
	private shown: Set<string> | null = null;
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
			const list = this.fixed.get(zone.id);
			if (list) list.push(o);
			else this.fixed.set(zone.id, [o]);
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
		for (const [id, list] of this.fixed) {
			const on = !now || now.has(id);
			if (on === (!this.shown || this.shown.has(id))) continue;
			for (const o of list) o.layers.mask = on ? 1 : 0;
		}
		this.shown = now;
		for (const group of this.moverGroups) for (const root of group.children) {
			if ((root as THREE.InstancedMesh).isInstancedMesh || this.moverGroups.includes(root)) continue;
			const zone = now ? this.graph.zoneAt(root.position.x, root.position.z, -0.5) : null;
			const on = !now || !zone || now.has(zone.id);
			if (on === !this.hidden.has(root)) continue;
			if (on) this.hidden.delete(root);
			else this.hidden.add(root);
			root.traverse((o) => { o.layers.mask = on ? 1 : 0; });
		}
	}
}
