import * as THREE from "three";
import type { HitSurface } from "./raycast.ts";

/** What a bullet leaves behind. Each kind is one instanced quad with its own picture, so marks can stay for good. */
export type MarkKind = "plaster" | "wood" | "steel" | "carpet" | "stone" | "glass";
export const MARK_OF: Record<HitSurface, MarkKind> = {
	plaster: "plaster", ceiling: "plaster", wood: "wood", metal: "steel", carpet: "carpet", stone: "stone", tile: "stone",
};
/** Edge of the quad in metres, and how many marks stay before the oldest is used again. */
const SIZE: Record<MarkKind, number> = { plaster: 0.13, wood: 0.125, steel: 0.075, carpet: 0.09, stone: 0.12, glass: 0.15 };
const KEEP: Record<MarkKind, number> = { plaster: 96, wood: 48, steel: 48, carpet: 48, stone: 48, glass: 24 };
const N = 256;

type Ctx = CanvasRenderingContext2D;
/** A broken outline: radius varies in facets, not in waves. */
function shard(c: Ctx, r: number, rough: number, n: number, sx = 1, sy = 1): void {
	c.beginPath();
	for (let i = 0; i < n; i++) {
		const a = ((i + Math.random() * 0.7) / n) * Math.PI * 2, d = r * (1 - rough * Math.random());
		c.lineTo(N / 2 + Math.cos(a) * d * sx, N / 2 + Math.sin(a) * d * sy);
	}
	c.closePath();
	c.fill();
}

const PAINT: Record<MarkKind, (c: Ctx, h: Ctx) => void> = {
	// Paint skin torn off, chalky core around a black hole, hairline cracks.
	plaster: (c, h) => {
		c.strokeStyle = "#6f6c64"; c.lineWidth = 2.2;
		for (let i = 0; i < 6; i++) {
			let a = Math.random() * 6.28, r = 40, x = N / 2 + Math.cos(a) * r, y = N / 2 + Math.sin(a) * r;
			c.beginPath(); c.moveTo(x, y);
			for (let k = 0; k < 4; k++) { a += (Math.random() - 0.5) * 0.9; r = 9 + Math.random() * 9; x += Math.cos(a) * r; y += Math.sin(a) * r; c.lineTo(x, y); }
			c.stroke();
		}
		c.fillStyle = "#8b877c"; shard(c, 74, 0.34, 17);
		c.fillStyle = "#b9b4a6"; shard(c, 64, 0.32, 15);
		c.fillStyle = "#7d786c"; shard(c, 38, 0.3, 12);
		c.fillStyle = "#0b0a09"; shard(c, 23, 0.22, 11);
		h.fillStyle = "#777"; shard(h, 66, 0.3, 15); h.fillStyle = "#3a3a3a"; shard(h, 40, 0.3, 12); h.fillStyle = "#000"; shard(h, 23, 0.2, 11);
	},
	// Fibres lift along the grain.
	wood: (c, h) => {
		for (let i = 0; i < 34; i++) {
			const y = N / 2 + (Math.random() - 0.5) * 48, l = 22 + Math.random() * 66, x = N / 2 + (Math.random() - 0.5) * 34, w = 2 + Math.random() * 4;
			c.fillStyle = ["#c79a66", "#a87a4a", "#dcb482", "#5a3a20"][i % 4]!;
			c.beginPath(); c.moveTo(x - l, y + (Math.random() - 0.5) * 8); c.lineTo(x, y - w); c.lineTo(x + l, y + (Math.random() - 0.5) * 8); c.lineTo(x, y + w); c.fill();
		}
		c.fillStyle = "#3a2412"; shard(c, 30, 0.35, 13, 1.35, 0.9);
		c.fillStyle = "#070504"; shard(c, 21, 0.25, 11, 1.15, 0.95);
		h.fillStyle = "#c8c8c8"; shard(h, 60, 0.4, 14, 1.3, 0.5); h.fillStyle = "#000"; shard(h, 24, 0.25, 11, 1.15, 0.95);
	},
	// A dent: paint gone in a ring, bright bare metal, a dark cup.
	steel: (c, h) => {
		c.fillStyle = "#3c4043"; shard(c, 84, 0.16, 22);
		c.fillStyle = "#c9ccce"; shard(c, 72, 0.12, 22);
		const g = c.createRadialGradient(N / 2, N / 2, 6, N / 2, N / 2, 60);
		g.addColorStop(0, "#08090a"); g.addColorStop(0.55, "#2b2e30"); g.addColorStop(1, "#a4a8aa");
		c.fillStyle = g; c.beginPath(); c.arc(N / 2, N / 2, 58, 0, 7); c.fill();
		const d = h.createRadialGradient(N / 2, N / 2, 0, N / 2, N / 2, 80);
		d.addColorStop(0, "#000"); d.addColorStop(0.7, "#fff"); d.addColorStop(1, "#808080");
		h.fillStyle = d; h.beginPath(); h.arc(N / 2, N / 2, 80, 0, 7); h.fill();
	},
	// Burnt and torn tufts, no rim.
	carpet: (c) => {
		for (let i = 0; i < 150; i++) {
			const a = Math.random() * 6.28, r = Math.pow(Math.random(), 0.8) * 60, x = N / 2 + Math.cos(a) * r, y = N / 2 + Math.sin(a) * r, l = 9 + Math.random() * 14, b = Math.random() * 6.28;
			c.strokeStyle = r < 26 ? "#050706" : ["#0c1a13", "#16281e", "#2c4a3a", "#0a0f0c"][i % 4]!;
			c.lineWidth = 5; c.beginPath(); c.moveTo(x, y); c.lineTo(x + Math.cos(b) * l, y + Math.sin(b) * l); c.stroke();
		}
	},
	// A small black hole, long cracks from it, and short ones that join them.
	glass: (c) => {
		const spokes = Array.from({ length: 13 }, (_, i) => ((i + Math.random() * 0.7) / 13) * 6.283);
		c.strokeStyle = "#dfe8ea";
		for (const a of spokes) {
			let b = a, x = N / 2, y = N / 2;
			const n = 3 + Math.floor(Math.random() * 5);
			c.lineWidth = 3.4; c.beginPath(); c.moveTo(x, y);
			for (let k = 0; k < n; k++) { b += (Math.random() - 0.5) * 0.25; x += Math.cos(b) * 15; y += Math.sin(b) * 15; c.lineTo(x, y); }
			c.stroke();
		}
		c.lineWidth = 2.4;
		for (const r of [27, 46, 66]) spokes.forEach((a, i) => {
			if (Math.random() < r / 95) return;
			const b = spokes[(i + 1) % 13]!;
			c.beginPath(); c.moveTo(N / 2 + Math.cos(a) * r, N / 2 + Math.sin(a) * r); c.lineTo(N / 2 + Math.cos(b) * r, N / 2 + Math.sin(b) * r); c.stroke();
		});
		c.fillStyle = "#eef3f4"; shard(c, 21, 0.4, 13);
		c.fillStyle = "#040505"; shard(c, 12, 0.3, 9);
	},
	stone: (c, h) => {
		c.fillStyle = "#77756f"; shard(c, 76, 0.5, 15);
		c.fillStyle = "#c4c1b8"; shard(c, 62, 0.45, 13);
		c.fillStyle = "#5d5a54"; shard(c, 30, 0.35, 10);
		c.fillStyle = "#141312"; shard(c, 15, 0.25, 9);
		h.fillStyle = "#666"; shard(h, 64, 0.45, 13); h.fillStyle = "#111"; shard(h, 30, 0.35, 10);
	},
};

export class Marks {
	readonly group = new THREE.Group();
	private readonly kinds = new Map<MarkKind, { mesh: THREE.InstancedMesh; next: number }>();
	private readonly disposables: Array<{ dispose(): void }> = [];
	private readonly m = new THREE.Matrix4();
	private readonly q = new THREE.Quaternion();
	private readonly roll = new THREE.Quaternion();
	private readonly p = new THREE.Vector3();
	private readonly s = new THREE.Vector3();
	private static readonly Z = new THREE.Vector3(0, 0, 1);

	constructor() {
		const quad = new THREE.PlaneGeometry(1, 1);
		this.disposables.push(quad);
		for (const kind of Object.keys(PAINT) as MarkKind[]) {
			const canvas = document.createElement("canvas"), relief = document.createElement("canvas");
			canvas.width = canvas.height = relief.width = relief.height = N;
			const c = canvas.getContext("2d"), h = relief.getContext("2d");
			if (!c || !h) continue;
			h.fillStyle = "#808080"; h.fillRect(0, 0, N, N);
			PAINT[kind](c, h);
			const map = new THREE.CanvasTexture(canvas), bump = new THREE.CanvasTexture(relief);
			map.colorSpace = THREE.SRGBColorSpace;
			map.anisotropy = 8;
			// Cut out, not blended: the marks stay correct in the ambient occlusion and reflection passes.
			const mat = new THREE.MeshStandardMaterial({
				map, bumpMap: bump, bumpScale: 2.2, alphaTest: 0.35, roughness: kind === "steel" || kind === "glass" ? 0.38 : 0.95, metalness: kind === "steel" ? 0.7 : 0,
				polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
			});
			const mesh = new THREE.InstancedMesh(quad, mat, KEEP[kind]);
			mesh.count = 0;
			mesh.visible = false;
			mesh.frustumCulled = false;
			this.group.add(mesh);
			this.disposables.push(map, bump, mat, mesh);
			this.kinds.set(kind, { mesh, next: 0 });
		}
	}

	add(pos: THREE.Vector3, normal: THREE.Vector3, surface: HitSurface, as?: MarkKind): void {
		const kind = as ?? MARK_OF[surface], k = this.kinds.get(kind);
		if (!k) return;
		// Wood keeps its grain direction; everything else can turn freely.
		this.roll.setFromAxisAngle(Marks.Z, kind === "wood" ? (Math.random() - 0.5) * 0.12 : Math.random() * 6.28);
		this.q.setFromUnitVectors(Marks.Z, normal).multiply(this.roll);
		const size = SIZE[kind] * (0.82 + Math.random() * 0.36);
		k.mesh.setMatrixAt(k.next, this.m.compose(this.p.copy(pos).addScaledVector(normal, 0.0012 + Math.random() * 0.0008), this.q, this.s.setScalar(size)));
		k.next = (k.next + 1) % KEEP[kind];
		k.mesh.count = Math.min(KEEP[kind], Math.max(k.mesh.count, k.next || KEEP[kind]));
		k.mesh.visible = true;
		k.mesh.instanceMatrix.needsUpdate = true;
	}

	/** For the shader warm-up. */
	setAllVisible(on: boolean): void { for (const { mesh } of this.kinds.values()) mesh.visible = on || mesh.count > 0; }
	dispose(): void { for (const d of this.disposables) d.dispose(); }
}
