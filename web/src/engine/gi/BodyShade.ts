import type * as THREE_NS from "three";
import { BufferAttribute } from "three";

/**
 * How much of the light of a room each point of a body receives, stored per vertex.
 *
 * The irradiance volume knows the room, but not the person: without this, the eye sockets, the underside of the nose
 * and the neck get the same light as the forehead, and a face under ceiling lamps looks flat.
 * `scripts/bake-body-shade.ts` traces the values once, in the rest pose, and writes them to models/body-shade.bin.
 */
export type ShadeTable = Map<string, Uint8Array>;
export const shadeKey = (model: number, mesh: string, vertices: number): string => `${model}/${mesh}/${vertices}`;

export function packShade(table: ShadeTable): Uint8Array {
	const index: Record<string, number> = {};
	let at = 0;
	for (const [k, v] of table) { index[k] = at; at += v.length; }
	const head = new TextEncoder().encode(JSON.stringify(index));
	const out = new Uint8Array(4 + head.length + at);
	new DataView(out.buffer).setUint32(0, head.length, true);
	out.set(head, 4);
	at = 4 + head.length;
	for (const v of table.values()) { out.set(v, at); at += v.length; }
	return out;
}

export function unpackShade(data: ArrayBuffer): ShadeTable {
	const n = new DataView(data).getUint32(0, true), table: ShadeTable = new Map();
	const index = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, n))) as Record<string, number>;
	for (const [k, at] of Object.entries(index)) table.set(k, new Uint8Array(data, 4 + n + at, Number(k.slice(k.lastIndexOf("/") + 1))));
	return table;
}

/** Puts the stored light on every mesh of a model. A mesh without data keeps full light. */
export function applyShade(root: THREE_NS.Object3D, model: number, table: ShadeTable): number {
	let done = 0;
	root.traverse((o) => {
		const mesh = o as THREE_NS.Mesh;
		if (!mesh.isMesh) return;
		const data = table.get(shadeKey(model, mesh.name, mesh.geometry.attributes.position!.count));
		if (!data) return;
		mesh.geometry.setAttribute("aGiShade", new BufferAttribute(data, 1, true));
		// userData survives material.clone(), defines do not.
		for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m.userData.giShade = true;
		done++;
	});
	return done;
}

/** Relative radiance of an office room by direction: lamps above, pale walls, dark floor. */
export const roomRadiance = (y: number): number => (y > 0.25 ? 0.45 + 0.75 * y : y > -0.15 ? 0.4 : 0.14);
/** What a blocked ray sees instead: skin or cloth in the same light. */
export const BODY_RADIANCE = 0.1;

/** Light per vertex, 0 to 1, for a triangle soup. `solid[t]` is the opacity of triangle t. */
export function traceShade(pos: Float32Array, index: Uint32Array, solid: Float32Array, rays = 96, reach = 0.7): Float32Array {
	const tris = index.length / 3, verts = pos.length / 3;
	// Smooth normals over the welded surface, so that texture seams do not show.
	const weld = new Map<string, number>(), id = new Uint32Array(verts);
	for (let i = 0; i < verts; i++) {
		const k = `${Math.round(pos[i * 3]! * 2e4)},${Math.round(pos[i * 3 + 1]! * 2e4)},${Math.round(pos[i * 3 + 2]! * 2e4)}`;
		let w = weld.get(k);
		if (w === undefined) weld.set(k, (w = weld.size));
		id[i] = w;
	}
	const nrm = new Float32Array(weld.size * 3), e = new Float64Array(tris * 9), lo = new Float32Array(tris * 3), hi = new Float32Array(tris * 3);
	for (let t = 0; t < tris; t++) {
		const a = index[t * 3]! * 3, b = index[t * 3 + 1]! * 3, c = index[t * 3 + 2]! * 3;
		for (let k = 0; k < 3; k++) {
			e[t * 9 + k] = pos[a + k]!; e[t * 9 + 3 + k] = pos[b + k]! - pos[a + k]!; e[t * 9 + 6 + k] = pos[c + k]! - pos[a + k]!;
			lo[t * 3 + k] = Math.min(pos[a + k]!, pos[b + k]!, pos[c + k]!); hi[t * 3 + k] = Math.max(pos[a + k]!, pos[b + k]!, pos[c + k]!);
		}
		const [ux, uy, uz, vx, vy, vz] = e.subarray(t * 9 + 3, t * 9 + 9) as unknown as number[];
		const n = [uy! * vz! - uz! * vy!, uz! * vx! - ux! * vz!, ux! * vy! - uy! * vx!];
		for (let v = 0; v < 3; v++) for (let k = 0; k < 3; k++) nrm[id[index[t * 3 + v]!]! * 3 + k]! += n[k]!;
	}
	// Median-split tree over the triangle boxes.
	const order = Uint32Array.from({ length: tris }, (_, i) => i), nodes: Array<{ b: number[]; from: number; to: number; l: number; r: number }> = [];
	const grow = (from: number, to: number): number => {
		const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
		for (let i = from; i < to; i++) for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k]!, lo[order[i]! * 3 + k]!); b[k + 3] = Math.max(b[k + 3]!, hi[order[i]! * 3 + k]!); }
		const at = nodes.push({ b, from, to, l: -1, r: -1 }) - 1;
		if (to - from > 4) {
			const size = [b[3]! - b[0]!, b[4]! - b[1]!, b[5]! - b[2]!], ax = size.indexOf(Math.max(...size));
			order.subarray(from, to).sort((p, q) => lo[p * 3 + ax]! + hi[p * 3 + ax]! - lo[q * 3 + ax]! - hi[q * 3 + ax]!);
			const mid = (from + to) >> 1;
			nodes[at]!.l = grow(from, mid); nodes[at]!.r = grow(mid, to);
		}
		return at;
	};
	grow(0, tris);
	const stack = new Int32Array(64);
	/** Light that passes: 1 is free, 0 is blocked. Hair cards let half of it through. */
	const pass = (ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number => {
		const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
		let sp = 1, open = 1;
		stack[0] = 0;
		while (sp) {
			const n = nodes[stack[--sp]!]!, b = n.b;
			const x0 = (b[0]! - ox) * ix, x1 = (b[3]! - ox) * ix, y0 = (b[1]! - oy) * iy, y1 = (b[4]! - oy) * iy, z0 = (b[2]! - oz) * iz, z1 = (b[5]! - oz) * iz;
			const near = Math.max(Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1), 0), far = Math.min(Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1), reach);
			if (near > far) continue;
			if (n.l >= 0) { stack[sp++] = n.l; stack[sp++] = n.r; continue; }
			for (let i = n.from; i < n.to; i++) {
				const t = order[i]! * 9, ux = e[t + 3]!, uy = e[t + 4]!, uz = e[t + 5]!, vx = e[t + 6]!, vy = e[t + 7]!, vz = e[t + 8]!;
				const px = dy * vz - dz * vy, py = dz * vx - dx * vz, pz = dx * vy - dy * vx, det = ux * px + uy * py + uz * pz;
				if (Math.abs(det) < 1e-14) continue;
				const inv = 1 / det, sx = ox - e[t]!, sy = oy - e[t + 1]!, sz = oz - e[t + 2]!, u = (sx * px + sy * py + sz * pz) * inv;
				if (u < 0 || u > 1) continue;
				const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux, v = (dx * qx + dy * qy + dz * qz) * inv;
				if (v < 0 || u + v > 1) continue;
				const d = (vx * qx + vy * qy + vz * qz) * inv;
				if (d < 0 || d > reach) continue;
				open *= 1 - solid[order[i]!]!;
				if (open < 0.02) return 0;
			}
		}
		return open;
	};
	const dirs = Array.from({ length: rays }, (_, i) => {
		const y = 1 - (2 * i + 1) / rays, r = Math.sqrt(1 - y * y), a = i * 2.399963229728653;
		return [r * Math.cos(a), y, r * Math.sin(a)] as const;
	});
	const welded = new Float32Array(weld.size).fill(-1), out = new Float32Array(verts);
	for (let i = 0; i < verts; i++) {
		const w = id[i]!;
		if (welded[w]! < 0) {
			const len = Math.hypot(nrm[w * 3]!, nrm[w * 3 + 1]!, nrm[w * 3 + 2]!) || 1, nx = nrm[w * 3]! / len, ny = nrm[w * 3 + 1]! / len, nz = nrm[w * 3 + 2]! / len;
			let got = 0, all = 0;
			for (const [dx, dy, dz] of dirs) {
				const c = dx * nx + dy * ny + dz * nz;
				if (c <= 0.02) continue;
				const L = roomRadiance(dy), p = pass(pos[i * 3]! + nx * 0.002, pos[i * 3 + 1]! + ny * 0.002, pos[i * 3 + 2]! + nz * 0.002, dx, dy, dz);
				all += L * c;
				got += (p * L + (1 - p) * Math.min(L, BODY_RADIANCE)) * c;
			}
			welded[w] = all > 0 ? got / all : 1;
		}
		out[i] = welded[w]!;
	}
	return out;
}
