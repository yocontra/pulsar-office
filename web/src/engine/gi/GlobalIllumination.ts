import { OccluderGrid } from "./OccluderGrid.ts";
import * as THREE from "three";
import type { GiBox, GiScene, Rgb } from "./GiScene.ts";
import { BAKE_FRAG, GI_CEILING_GLSL, GI_OCCLUDER_GLSL, GI_TRACE_GLSL, GI_VOLUME_GLSL, RESOLVE_FRAG, SWITCH_FRAG } from "./giShaders.ts";

const DIRS = 6;
/** Facing codes read by giLightCos() in giShaders.ts. */
const FACING = { "-y": 1, "+x": 2, "-x": 3, "+z": 4, "-z": 5, zz: 6 } as const;
/** Bounce rays per texel in one batch, and the average total with the shadow rays to nearby panels. */
const RAYS = 8;
const RAYS_COST = 30;
const MAX_TEXELS = 5_200_000;
const BOX_ROW = 256;
const INDEX_ROW = 1024;

interface Region { x0: number; x1: number; z0: number; z1: number }
interface Epoch { rays: number; bounce: boolean }
interface Job { fine?: boolean; region: Region; epochs: Epoch[]; epoch: number; batch: number; tile: number }

/** Uniforms shared by the baker and by every patched material. */
const OCC_GRID = new OccluderGrid();
const shared = {
	uGiBoxes: { value: null as THREE.Texture | null },
	uGiCells: { value: null as THREE.Texture | null },
	uGiIndex: { value: null as THREE.Texture | null },
	uGiLightCells: { value: null as THREE.Texture | null },
	uGiCellInfo: { value: new THREE.Vector4() },
	uGiVolume: { value: null as THREE.Texture | null },
	uGiOrigin: { value: new THREE.Vector3() },
	uGiVoxel: { value: new THREE.Vector3(1, 1, 1) },
	uGiDim: { value: new THREE.Vector3(1, 1, 1) },
	uGiOcc: { value: Array.from({ length: 64 }, () => new THREE.Vector4()) },
	uGiOccHalf: { value: Array.from({ length: 64 }, () => new THREE.Vector4()) },
	uGiOccGrid: { value: OCC_GRID.texture },
	uGiOccOrigin: { value: OCC_GRID.origin },
	/** Brightness of unlit materials (labels, papers, glow sprites) against the current exposure. */
	uGiUnlit: { value: 1 },
	uGiOff: { value: 0 },
	/** Camera-to-world of the main camera, so the first-person overlay scene samples the right spot too. */
	uGiCamWorld: { value: new THREE.Matrix4() },
};

const VERT = /* glsl */ `
in vec3 position;
in float aTile;
uniform vec4 uRegion;
uniform vec3 uGiDim;
void main() {
	vec2 tile = vec2(mod(aTile, uGiDim.y), floor(aTile / uGiDim.y));
	vec2 px = tile * uGiDim.xz + mix(uRegion.xy, uRegion.zw, position.xy);
	gl_Position = vec4(px / vec2(uGiDim.x * uGiDim.y, uGiDim.z * ${DIRS}.0) * 2.0 - 1.0, 0.0, 1.0);
}`;

function dataTexture(data: Float32Array, w: number, h: number, format: THREE.PixelFormat): THREE.DataTexture {
	const t = new THREE.DataTexture(data, w, h, format, THREE.FloatType);
	t.minFilter = t.magFilter = THREE.NearestFilter;
	t.needsUpdate = true;
	return t;
}

/**
 * Path-traced global illumination for a world of boxes and light panels.
 * Light is traced on the GPU into an irradiance volume, off the frame budget, and re-traced
 * around any light that changes. Reading it back costs a few texture fetches per pixel.
 */
/** Centre and half extents of something that stands or lies near other surfaces. */
export type OccluderBox = readonly [x: number, y: number, z: number, hx: number, hy: number, hz: number];

export class GlobalIllumination {
	private readonly renderer: THREE.WebGLRenderer;
	private accum: THREE.WebGLRenderTarget | null = null;
	private display: THREE.WebGLRenderTarget | null = null;
	private boxData: Float32Array | null = null;
	private boxTex: THREE.DataTexture | null = null;
	private lights = new Map<string, { index: number; base: Rgb; x: number; z: number }>();
	private levels = new Map<string, number>();
	private jobs: Job[] = [];
	private dirty: Region | null = null;
	private readonly quad: THREE.InstancedBufferGeometry;
	private readonly mesh: THREE.Mesh;
	private readonly stage = new THREE.Scene();
	private readonly cam = new THREE.Camera();
	private readonly bake: THREE.RawShaderMaterial;
	private readonly resolve: THREE.RawShaderMaterial;
	private readonly mix: THREE.RawShaderMaterial;
	/** The light of the floor with the power on, kept during a blackout; and what glowed when the power came back. */
	private full: THREE.WebGLRenderTarget | null = null;
	private rest: THREE.WebGLRenderTarget | null = null;
	private levelMap: THREE.DataTexture | null = null;
	private switching = false;
	/** The volume is already close to the result, so the next pass keeps its bounced light. */
	private primed = false;
	/** Rooms in voxel units, and those that still show the coarse pass. */
	private zones: Array<Region & { id: string }> = [];
	private coarse = new Set<Region>();
	private tileAttr: THREE.InstancedBufferAttribute | null = null;

	static supported(renderer: THREE.WebGLRenderer): boolean {
		return renderer.extensions.has("EXT_color_buffer_float") && renderer.extensions.has("EXT_float_blend");
	}

	constructor(renderer: THREE.WebGLRenderer) {
		this.renderer = renderer;
		this.quad = new THREE.InstancedBufferGeometry();
		this.quad.setAttribute("position", new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0]), 3));
		const common = { glslVersion: THREE.GLSL3, vertexShader: VERT, depthTest: false, depthWrite: false } as const;
		this.bake = new THREE.RawShaderMaterial({
			...common,
			fragmentShader: BAKE_FRAG,
			uniforms: { ...shared, uRegion: { value: new THREE.Vector4() }, uFirst: { value: 0 }, uRays: { value: 8 }, uBounce: { value: true }, uMask: { value: null } },
			transparent: true,
			blending: THREE.CustomBlending,
			blendSrc: THREE.ConstantAlphaFactor,
			blendDst: THREE.OneMinusConstantAlphaFactor,
		});
		this.resolve = new THREE.RawShaderMaterial({
			...common,
			fragmentShader: RESOLVE_FRAG,
			uniforms: { uSrc: { value: null }, uGiDim: shared.uGiDim, uRegion: this.bake.uniforms.uRegion! },
			blending: THREE.NoBlending,
		});
		this.mix = new THREE.RawShaderMaterial({
			...common,
			fragmentShader: SWITCH_FRAG,
			uniforms: { uFull: { value: null }, uRest: { value: null }, uLevel: { value: null }, uRestGain: { value: 0 }, uGiDim: shared.uGiDim, uRegion: { value: new THREE.Vector4() } },
			blending: THREE.NoBlending,
		});
		this.mesh = new THREE.Mesh(this.quad, this.bake);
		this.mesh.frustumCulled = false;
		this.stage.add(this.mesh);
	}

	setScene(scene: GiScene): void {
		this.releaseScene();
		this.uploadBoxes(scene);
		const { bounds } = scene;
		// --- Irradiance volume
		const w = bounds.maxX - bounds.minX;
		const d = bounds.maxZ - bounds.minZ;
		const ny = 12;
		const cap = this.renderer.capabilities.maxTextureSize;
		let vs = 0.25;
		while ((w / vs) * (d / vs) * ny * DIRS > MAX_TEXELS || (w / vs) * ny > cap || (d / vs) * DIRS > cap) vs *= 1.08;
		const nx = Math.ceil(w / vs);
		const nz = Math.ceil(d / vs);
		shared.uGiOrigin.value.set(bounds.minX, 0, bounds.minZ);
		shared.uGiVoxel.value.set(vs, bounds.maxY / ny, vs);
		shared.uGiDim.value.set(nx, ny, nz);
		// Most of the bounding box is void between rooms. Only trace where somebody can stand.
		const mask = new Float32Array(nx * nz);
		for (const q of scene.zones) {
			const pad = 0.35;
			for (let z = Math.max(0, Math.floor((q.minZ - pad - bounds.minZ) / vs)); z < Math.min(nz, Math.ceil((q.maxZ + pad - bounds.minZ) / vs)); z++) {
				for (let x = Math.max(0, Math.floor((q.minX - pad - bounds.minX) / vs)); x < Math.min(nx, Math.ceil((q.maxX + pad - bounds.minX) / vs)); x++) mask[z * nx + x] = 1;
			}
		}
		(this.bake.uniforms.uMask!.value as THREE.Texture | null)?.dispose();
		this.bake.uniforms.uMask!.value = dataTexture(mask, nx, nz, THREE.RedFormat);
		const opts = { depthBuffer: false, stencilBuffer: false, generateMipmaps: false, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping };
		this.accum = new THREE.WebGLRenderTarget(nx * ny, nz * DIRS, { ...opts, type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
		this.display = new THREE.WebGLRenderTarget(nx * ny, nz * DIRS, { ...opts, type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
		shared.uGiVolume.value = this.display.texture;
		this.resolve.uniforms.uSrc!.value = this.accum.texture;
		this.tileAttr = new THREE.InstancedBufferAttribute(new Float32Array(ny * DIRS), 1);
		this.quad.setAttribute("aTile", this.tileAttr);
		const prev = this.renderer.getRenderTarget();
		for (const rt of [this.accum, this.display]) {
			this.renderer.setRenderTarget(rt);
			this.renderer.clear(true, false, false);
		}
		this.renderer.setRenderTarget(prev);
		this.zones = scene.zones.map((q) => ({
			id: q.id,
			x0: Math.max(0, Math.floor((q.minX - 0.35 - bounds.minX) / vs)),
			x1: Math.min(nx, Math.ceil((q.maxX + 0.35 - bounds.minX) / vs)),
			z0: Math.max(0, Math.floor((q.minZ - 0.35 - bounds.minZ) / vs)),
			z1: Math.min(nz, Math.ceil((q.maxZ + 0.35 - bounds.minZ) / vs)),
		}));
		this.coarse = new Set(this.zones);
		this.jobs = [{ region: this.fullRegion(), epochs: [48, 24, 24].map((rays, i) => ({ rays, bounce: i > 0 })), epoch: 0, batch: 0, tile: 0 }];
	}

	/** The whole floor was traced once. From then on the light that is there is the first guess for what bounces, so no change makes a ceiling dark for a moment. */
	private complete = false;
	/** Which lamps reach which column. Lamps do not move when a wall breaks. */
	private lampLists: { key: string; cells: Float32Array; flat: number[] } | null = null;

	private lampsPerColumn(scene: GiScene, panelIdx: readonly number[], ox: number, oz: number, cw: number, cd: number): { cells: Float32Array; flat: number[] } {
		const cells = new Float32Array(cw * cd * 2), flat: number[] = [];
		for (let z = 0; z < cd; z++) for (let x = 0; x < cw; x++) {
			const start = flat.length;
			// Every lamp of the own room, however far. Lamps of other rooms only when they are close to a doorway's reach.
			const wx = ox + x + 0.5, wz = oz + z + 0.5;
			const home = scene.zones.filter((q) => wx > q.minX - 1 && wx < q.maxX + 1 && wz > q.minZ - 1 && wz < q.maxZ + 1);
			for (const i of panelIdx) {
				const b = scene.boxes[i]!, bx = (b.min[0] + b.max[0]) / 2, bz = (b.min[2] + b.max[2]) / 2;
				const own = home.some((q) => bx > q.minX - 0.3 && bx < q.maxX + 0.3 && bz > q.minZ - 0.3 && bz < q.maxZ + 0.3);
				const reach = own ? 16.75 : 8.25;
				if ((bx - wx) ** 2 + (bz - wz) ** 2 < reach * reach) flat.push(i);
			}
			cells[(z * cw + x) * 2] = start;
			cells[(z * cw + x) * 2 + 1] = flat.length - start;
		}
		return { cells, flat };
	}

	/** What the rays meet. */
	private uploadBoxes(scene: GiScene): void {
		const { bounds, boxes } = scene;
		// --- Column grid: which boxes touch each 1 m column
		const cw = Math.ceil(bounds.maxX - bounds.minX) + 2;
		const cd = Math.ceil(bounds.maxZ - bounds.minZ) + 2;
		const ox = bounds.minX - 1;
		const oz = bounds.minZ - 1;
		const cols: number[][] = Array.from({ length: cw * cd }, () => []);
		boxes.forEach((b, i) => {
			const x0 = Math.max(0, Math.floor(b.min[0] - ox));
			const x1 = Math.min(cw - 1, Math.floor(b.max[0] - ox));
			const z0 = Math.max(0, Math.floor(b.min[2] - oz));
			const z1 = Math.min(cd - 1, Math.floor(b.max[2] - oz));
			for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) cols[z * cw + x]!.push(i);
		});
		// Floors, ceilings and lamps come last in each list: a ray only meets them where it leaves the height of the room.
		const isCeiling = (b: GiBox) => b.facing === "-y" || (b.min[1] > 2.3 && b.max[0] - b.min[0] > 1 && b.max[2] - b.min[2] > 1);
		const isFlat = (b: GiBox) => b.max[1] <= 0.001 || isCeiling(b);
		const cellData = new Float32Array(cw * cd * 4);
		const panelIdx = boxes.flatMap((b, i) => (b.facing ? [i] : []));
		const lampKey = `${cw}x${cd}|${ox}|${oz}|${scene.zones.length}|${panelIdx.join()}`;
		if (this.lampLists?.key !== lampKey) this.lampLists = { key: lampKey, ...this.lampsPerColumn(scene, panelIdx, ox, oz, cw, cd) };
		// The lamp lists come first, so that they stay the same when only walls change.
		const lightCells = this.lampLists.cells.slice(), flat = this.lampLists.flat.slice();
		cols.forEach((c, i) => {
			const solid = c.filter((k) => !isFlat(boxes[k]!));
			const planes = c.filter((k) => isFlat(boxes[k]!));
			const top = Math.min(100, ...planes.filter((k) => isCeiling(boxes[k]!)).map((k) => boxes[k]!.min[1]));
			cellData.set([flat.length, c.length, solid.length, top], i * 4);
			flat.push(...solid, ...planes);
		});
		const idx = new Float32Array(INDEX_ROW * Math.max(1, Math.ceil(flat.length / INDEX_ROW)));
		idx.set(flat);
		const rows = Math.max(1, Math.ceil(boxes.length / BOX_ROW));
		const data = new Float32Array(BOX_ROW * 4 * rows * 4);
		boxes.forEach((b, i) => {
			const o = i * 16;
			data.set(b.min, o);
			data.set(b.max, o + 4);
			data[o + 3] = b.facing ? FACING[b.facing] : 0;
			data.set(b.albedo, o + 8);
			if (b.emit) data.set(b.emit, o + 12);
			if (b.emit && b.lightId) {
				this.lights.set(b.lightId, { index: i, base: b.emit, x: (b.min[0] + b.max[0]) / 2, z: (b.min[2] + b.max[2]) / 2 });
				const lv = this.levels.get(b.lightId);
				if (lv !== undefined) for (let k = 0; k < 3; k++) data[o + 12 + k] = b.emit[k]! * lv;
			}
		});
		this.boxData = data;
		this.boxTex = dataTexture(data, BOX_ROW * 4, rows, THREE.RGBAFormat);
		shared.uGiBoxes.value = this.boxTex;
		shared.uGiCells.value = dataTexture(cellData, cw, cd, THREE.RGBAFormat);
		shared.uGiLightCells.value = dataTexture(lightCells, cw, cd, THREE.RGFormat);
		shared.uGiIndex.value = dataTexture(idx, INDEX_ROW, idx.length / INDEX_ROW, THREE.RedFormat);
		shared.uGiCellInfo.value.set(ox, oz, cw, cd);
	}

	/**
	 * Walls changed near these places: the rays meet the new boxes, and only the light around them is traced again.
	 * Until then the old light stays, so nothing goes dark.
	 */
	updateWalls(scene: GiScene, places: ReadonlyArray<{ x: number; z: number }>): void {
		if (!this.accum || !places.length) return;
		for (const t of [shared.uGiBoxes, shared.uGiCells, shared.uGiIndex, shared.uGiLightCells]) t.value?.dispose();
		this.lights.clear();
		this.uploadBoxes(scene);
		for (const p of places) this.touch(p.x, p.z, 7);
	}

	/** Scales a light's emission. 0 is off. The surroundings are re-traced over the next frames. */
	setLight(lightId: string, level: number): void {
		const l = this.lights.get(lightId);
		if (!l || !this.boxData || !this.boxTex || this.levels.get(lightId) === level) return;
		this.levels.set(lightId, level);
		for (let k = 0; k < 3; k++) this.boxData[l.index * 16 + 12 + k] = l.base[k]! * level;
		this.boxTex.needsUpdate = true;
		// Nothing traced yet: the pending bake already picks up the new value.
		const j = this.jobs[0];
		if (j && j.epoch === 0 && j.batch === 0 && j.tile === 0) return;
		this.touch(l.x, l.z, 13);
	}

	/** The light within this many metres has to be traced again. */
	private touch(x: number, z: number, reach: number): void {
		const r = reach / shared.uGiVoxel.value.x;
		const cx = (x - shared.uGiOrigin.value.x) / shared.uGiVoxel.value.x;
		const cz = (z - shared.uGiOrigin.value.z) / shared.uGiVoxel.value.z;
		const f = this.fullRegion();
		const n = { x0: Math.max(0, Math.floor(cx - r)), x1: Math.min(f.x1, Math.ceil(cx + r)), z0: Math.max(0, Math.floor(cz - r)), z1: Math.min(f.z1, Math.ceil(cz + r)) };
		const q = this.dirty;
		this.dirty = q ? { x0: Math.min(q.x0, n.x0), x1: Math.max(q.x1, n.x1), z0: Math.min(q.z0, n.z0), z1: Math.max(q.z1, n.z1) } : n;
	}

	getLightLevel(lightId: string): number {
		return this.levels.get(lightId) ?? 1;
	}

	/**
	 * A power cut or a power-up changes every lamp within seconds, faster than the tracer can follow.
	 * Until `endSwitch` the volume shows the stored full light, scaled by the lamps near each point.
	 */
	beginSwitch(on: boolean): void {
		if (!this.display) return;
		const first = !this.switching;
		if (on ? !this.full : !first && Boolean(this.full)) {
			// Up without stored light: the tracer does it alone. Down again during a sweep: the stored light is still right.
			this.switching = !on;
			return;
		}
		if (on) this.rest = this.copyDisplay(this.rest);
		else this.full = this.copyDisplay(this.full);
		this.switching = true;
	}

	showSwitch(lamps: ReadonlyArray<{ x: number; z: number; zoneId: string; level: number }>, rest: number): void {
		if (!this.switching || !this.full || !this.display) return;
		const { x: nx, z: nz } = shared.uGiDim.value, vs = shared.uGiVoxel.value.x, o = shared.uGiOrigin.value;
		this.levelMap ??= dataTexture(new Float32Array(nx * nz), nx, nz, THREE.RedFormat);
		const out = this.levelMap.image.data as unknown as Float32Array;
		// Light from other rooms comes in through the doors.
		const spill = 0.04 * (lamps.reduce((a, l) => a + l.level, 0) / Math.max(1, lamps.length));
		out.fill(spill);
		for (const zone of this.zones) {
			const own = lamps.filter((l) => l.zoneId === zone.id);
			if (!own.length) continue;
			for (let z = zone.z0; z < zone.z1; z++) for (let x = zone.x0; x < zone.x1; x++) {
				let sum = 0, all = 0;
				for (const l of own) {
					const d2 = (l.x - o.x - (x + 0.5) * vs) ** 2 + (l.z - o.z - (z + 0.5) * vs) ** 2, w = 1 / (2 + d2) ** 2;
					sum += w * l.level;
					all += w;
				}
				out[z * nx + x] = Math.max(spill, sum / all);
			}
		}
		this.levelMap.needsUpdate = true;
		const u = this.mix.uniforms, prev = this.renderer.getRenderTarget();
		u.uFull!.value = this.full.texture;
		u.uRest!.value = (this.rest ?? this.full).texture;
		u.uLevel!.value = this.levelMap;
		u.uRestGain!.value = this.rest ? rest : 0;
		this.drawAll(this.mix, this.display);
		this.renderer.setRenderTarget(prev);
	}

	/** Hands the light back to the tracer, which starts from what is on the screen now. */
	endSwitch(): void {
		if (!this.switching) return;
		this.switching = false;
		this.primed = true;
		this.jobs = [];
	}

	private copyDisplay(into: THREE.WebGLRenderTarget | null): THREE.WebGLRenderTarget {
		const src = this.display!, out = into ?? src.clone(), prev = this.renderer.getRenderTarget();
		this.renderer.initRenderTarget(out);
		this.renderer.copyTextureToTexture(src.texture, out.texture);
		this.renderer.setRenderTarget(prev);
		return out;
	}

	private drawAll(mat: THREE.RawShaderMaterial, target: THREE.WebGLRenderTarget): void {
		const f = this.fullRegion(), auto = this.renderer.autoClear;
		(mat.uniforms.uRegion!.value as THREE.Vector4).set(f.x0, f.z0, f.x1, f.z1);
		this.renderer.autoClear = false;
		this.draw(mat, target, 0, shared.uGiDim.value.y * DIRS);
		this.renderer.autoClear = auto;
	}

	zoneAt(x: number, z: number): string | null {
		const cx = (x - shared.uGiOrigin.value.x) / shared.uGiVoxel.value.x, cz = (z - shared.uGiOrigin.value.z) / shared.uGiVoxel.value.z;
		// The rectangles overlap inside the walls; the one whose middle is nearest by share of its size wins.
		let best: string | null = null, bestD = 1.02;
		for (const q of this.zones) {
			const d = Math.max(Math.abs(cx - (q.x0 + q.x1) / 2) / ((q.x1 - q.x0) / 2), Math.abs(cz - (q.z0 + q.z1) / 2) / ((q.z1 - q.z0) / 2));
			if (d < bestD) { best = q.id; bestD = d; }
		}
		return best;
	}

	/** Incident light at the centre of each zone, at eye height: the mean of the four sides, the top and the bottom. */
	async meter(): Promise<Map<string, number>> {
		const out = new Map<string, number>(), target = this.display;
		if (!target) return out;
		const { x: nx, y: ny, z: nz } = shared.uGiDim.value, iy = Math.min(ny - 1, Math.floor(1.6 / shared.uGiVoxel.value.y));
		await Promise.all(this.zones.map(async (q) => {
			const px = Math.floor((q.x0 + q.x1) / 2) + iy * nx, pz = Math.floor((q.z0 + q.z1) / 2);
			const faces = await Promise.all(Array.from({ length: DIRS }, async (_, dir) => {
				const half = new Uint16Array(4);
				await this.renderer.readRenderTargetPixelsAsync(target, px, pz + dir * nz, 1, 1, half);
				const [r, g, b] = [...half].map((h) => THREE.DataUtils.fromHalfFloat(h));
				return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
			}));
			out.set(q.id, faces.reduce((a, v) => a + v, 0) / DIRS);
		}));
		return out;
	}

	/** Diagnostics: switches parts of the shading off, to measure what each one costs. */
	setDisabled(bits: number): void {
		shared.uGiOff.value = bits;
	}

	setUnlitLevel(level: number): void {
		shared.uGiUnlit.value = level;
	}

	/** Boxes that block light this frame, sorted into the cells of the floor around the camera. */
	setOccluders(boxes: readonly OccluderBox[], camX: number, camZ: number): void {
		const n = Math.min(boxes.length, shared.uGiOcc.value.length);
		for (let i = 0; i < n; i++) {
			const [x, y, z, hx, hy, hz] = boxes[i]!;
			const size = 4 * Math.max(hx * hy, hy * hz, hx * hz);
			shared.uGiOcc.value[i]!.set(x, y, z, size * 14);
			shared.uGiOccHalf.value[i]!.set(hx, hy, hz, 0);
		}
		OCC_GRID.fill(shared.uGiOcc.value, n, camX, camZ);
	}

	/** Forces the GPU to finish, then returns milliseconds and rays for a fixed amount of tracing. Diagnostics only. */
	benchmark(rays = 60e6): { ms: number; mrays: number; texels: number } {
		const px = new Float32Array(4);
		const sync = () => this.renderer.readRenderTargetPixels(this.accum!, 0, 0, 1, 1, px);
		const job: Job = { region: this.fullRegion(), epochs: [{ rays: 1e9, bounce: true }], epoch: 0, batch: 0, tile: 0 };
		const prev = this.renderer.getRenderTarget();
		sync();
		const t = performance.now();
		let done = 0;
		while (done < rays) done += this.step(job, 10e6);
		sync();
		const ms = performance.now() - t;
		this.renderer.setRenderTarget(prev);
		return { ms, mrays: done / 1e6, texels: this.accum!.width * this.accum!.height };
	}

	/** True once every room has its first full light. The smooth pass may still run. */
	get lit(): boolean {
		return this.dirty === null && (!this.jobs[0] || Boolean(this.jobs[0].fine));
	}

	/** Tile-level progress through the initial full-floor GI bake. */
	get initialProgress(): {
		fraction: number;
		pass: number;
		totalPasses: number;
		tilesDone: number;
		totalTiles: number;
	} {
		const job = this.jobs[0];
		if (!this.accum || this.lit || !job || job.fine) {
			return { fraction: 1, pass: 3, totalPasses: 3, tilesDone: 1, totalTiles: 1 };
		}
		const tilesPerBatch = Math.max(1, shared.uGiDim.value.y * DIRS);
		let totalBatches = 0;
		let doneBatches = 0;
		for (let i = 0; i < job.epochs.length; i++) {
			const b = Math.max(1, Math.ceil(job.epochs[i]!.rays / RAYS));
			totalBatches += b;
			if (i < job.epoch) doneBatches += b;
		}
		const totalTiles = Math.max(1, totalBatches * tilesPerBatch);
		const tilesDone = Math.min(totalTiles, (doneBatches + job.batch) * tilesPerBatch + job.tile);
		return {
			fraction: tilesDone / totalTiles,
			pass: Math.min(job.epoch + 1, job.epochs.length),
			totalPasses: job.epochs.length,
			tilesDone,
			totalTiles,
		};
	}

	get busy(): boolean {
		return this.jobs.length > 0 || this.dirty !== null || this.coarse.size > 0;
	}

	/** Traces up to `rayBudget` rays, then returns. Call once per frame. */
	update(camera: THREE.Camera, rayBudget: number): void {
		shared.uGiCamWorld.value.copy(camera.matrixWorld);
		if (!this.accum || !this.display || this.switching) return;
		// A new change restarts only after the running quick pass, so a flickering light still converges.
		if (this.dirty && (!this.jobs[0] || this.jobs[0].fine)) {
			const d = this.dirty;
			this.jobs = [{ region: d, epochs: [16, 16, 16].map((rays, i) => ({ rays, bounce: i > 0 || this.primed || this.complete })), epoch: 0, batch: 0, tile: 0 }];
			for (const z of this.zones) if (z.x0 < d.x1 && z.x1 > d.x0 && z.z0 < d.z1 && z.z1 > d.z0) this.coarse.add(z);
			this.dirty = null;
			this.primed = false;
		}
		if (!this.jobs[0]) this.refineNearest(camera);
		if (!this.jobs[0]) return;
		const r = this.renderer;
		const prevTarget = r.getRenderTarget();
		const prevAuto = r.autoClear;
		r.autoClear = false;
		let budget = rayBudget;
		while (budget > 0 && this.jobs[0]) budget -= this.step(this.jobs[0], budget);
		r.setRenderTarget(prevTarget);
		r.autoClear = prevAuto;
	}

	/** The long, smooth pass goes room by room, and the room with the camera comes first. */
	private refineNearest(camera: THREE.Camera): void {
		const m = camera.matrixWorld.elements;
		const x = (m[12]! - shared.uGiOrigin.value.x) / shared.uGiVoxel.value.x;
		const z = (m[14]! - shared.uGiOrigin.value.z) / shared.uGiVoxel.value.z;
		let best: Region | null = null;
		let bestD = Infinity;
		for (const r of this.coarse) {
			const d = Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.z0 - z, 0, z - r.z1));
			if (d < bestD) {
				bestD = d;
				best = r;
			}
		}
		if (!best) return;
		this.coarse.delete(best);
		this.jobs.push({ fine: true, region: best, epochs: [{ rays: 256, bounce: true }], epoch: 0, batch: 0, tile: 0 });
	}

	private step(job: Job, budget: number): number {
		const ep = job.epochs[job.epoch]!;
		const tiles = shared.uGiDim.value.y * DIRS;
		const area = (job.region.x1 - job.region.x0) * (job.region.z1 - job.region.z0);
		const n = Math.min(tiles - job.tile, Math.max(1, Math.floor(budget / (area * RAYS_COST))));
		const u = this.bake.uniforms;
		(u.uRegion!.value as THREE.Vector4).set(job.region.x0, job.region.z0, job.region.x1, job.region.z1);
		u.uFirst!.value = job.batch * RAYS;
		u.uRays!.value = RAYS;
		u.uBounce!.value = ep.bounce;
		this.bake.blendAlpha = 1 / (job.batch + 1);
		this.draw(this.bake, this.accum!, job.tile, n);
		job.tile += n;
		if (job.tile >= tiles) {
			job.tile = 0;
			job.batch++;
			if (job.batch * RAYS >= ep.rays) {
				this.draw(this.resolve, this.display!, 0, tiles);
				job.batch = 0;
				job.epoch++;
				if (job.epoch >= job.epochs.length) { this.jobs.shift(); this.complete = true; }
			}
		}
		return n * area * RAYS_COST;
	}

	private draw(mat: THREE.RawShaderMaterial, target: THREE.WebGLRenderTarget, first: number, count: number): void {
		const a = this.tileAttr!;
		for (let i = 0; i < count; i++) a.setX(i, first + i);
		a.needsUpdate = true;
		this.quad.instanceCount = count;
		this.mesh.material = mat;
		this.renderer.setRenderTarget(target);
		this.renderer.render(this.stage, this.cam);
	}

	private fullRegion(): Region {
		return { x0: 0, x1: shared.uGiDim.value.x, z0: 0, z1: shared.uGiDim.value.z };
	}

	private releaseScene(): void {
		this.accum?.dispose();
		this.display?.dispose();
		this.full?.dispose();
		this.rest?.dispose();
		this.levelMap?.dispose();
		this.full = this.rest = this.levelMap = null;
		this.switching = this.primed = this.complete = false;
		shared.uGiBoxes.value?.dispose();
		shared.uGiCells.value?.dispose();
		shared.uGiIndex.value?.dispose();
		shared.uGiLightCells.value?.dispose();
		this.lights.clear();
		this.jobs = [];
		this.zones = [];
		this.coarse.clear();
		this.dirty = null;
	}

	dispose(): void {
		this.releaseScene();
		this.quad.dispose();
		this.bake.dispose();
		this.resolve.dispose();
		this.mix.dispose();
	}
}

const PARS = /* glsl */ `
uniform mat4 uGiCamWorld;
${GI_TRACE_GLSL}
${GI_CEILING_GLSL}
${GI_VOLUME_GLSL}
${GI_OCCLUDER_GLSL}
`;

const LIGHT = /* glsl */ `
#if defined( RE_IndirectDiffuse ) && defined( RE_IndirectSpecular )
{
	mat3 giRot = mat3( uGiCamWorld );
	vec3 giP = ( uGiCamWorld * vec4( - vViewPosition, 1.0 ) ).xyz;
	vec3 giN = normalize( giRot * geometryNormal );
	vec3 giG = normalize( giRot * nonPerturbedNormal );
	vec3 giR = normalize( giRot * reflect( - geometryViewDir, geometryNormal ) );
	float giOcc = giOcclusion( giP, giG );
	#ifdef GI_BODY_SHADE
		giOcc *= vGiShade;
	#endif
	iblIrradiance += giIrradiance( giP, giN, giG ) * giOcc;
	vec3 giSpec = giIrradiance( giP, giR, giG ) * RECIPROCAL_PI * giOcc;
	float giSharp = 1.0 - smoothstep( 0.14, 0.42, material.roughness ); // below 6 % it is not worth a ray
		// Blur grows with distance. Where it is wider than the scene detail, the volume light takes over and the ray stops.
		float giSpread = 0.003 + material.roughness * material.roughness * 1.4;
	if ( ( uGiOff & 2 ) == 0 && giSharp > 0.06 && dot( giR, giG ) > 0.0 ) {
		GiHit h;
		if ( giTrace( giP + giG * 0.012, giR, min( 45.0, 1.1 / giSpread ), h ) ) {
			vec3 hp = giP + giR * h.t;
			float giCone = h.t * giSpread;
			// The thin side of a lamp gets the same cone filter as its lens. Without it the reflection has a bright outline.
			bool giLamp = ( h.n.y < -0.5 && hp.y > 2.5 ) || hp.y > 3.02;
			vec3 giE = giLamp ? giCeilingGlow( hp, giCone ) : giEmission( h.box );
			// A thin tube (picture lamp) is far smaller than the blur of the floor. As a sharp hit it would draw a white line.
			ivec2 giB = ivec2( ( h.box & 255 ) * 4, h.box >> 8 );
			vec3 giS = texelFetch( uGiBoxes, giB + ivec2( 1, 0 ), 0 ).xyz - texelFetch( uGiBoxes, giB, 0 ).xyz;
			float giKeep = step( 0.05, min( giS.x, giS.z ) );
			// The same holds for a battery lamp or a sign: small, bright and with hard edges.
			if ( ! giLamp && min( giS.y, min( giS.x, giS.z ) ) < 0.1 && dot( giE, giE ) > 0.0 ) giKeep = 0.0;
			// With distance the shape of the scene blurs into the light that arrives there, and at last into the light of the room.
			// Walls and ceiling take the same path (two different paths drew a seam across every glossy table), with one lookup.
			float giSoft = smoothstep( 0.06, 0.5, giCone );
			vec3 giN = h.n, giA = giAlbedo( h.box );
			// A blurred joint of wall and ceiling: the wall turns into the ceiling within the width of the cone, so no line is drawn.
			if ( ! giLamp && giS.y > 2.0 ) {
				float giRoof = texelFetch( uGiBoxes, giB + ivec2( 1, 0 ), 0 ).y; // a wall ends at its ceiling
				float giTop = smoothstep( giRoof - 0.04 - giCone, giRoof - 0.04, hp.y );
				if ( giTop > 0.0 ) {
					giN = mix( giN, vec3( 0.0, - 1.0, 0.0 ), giTop );
					giA = mix( giA, vec3( 0.75 ), giTop );
					giE = mix( giE, giCeilingGlow( hp, giCone ), giTop );
				}
			}
			giN = normalize( mix( giN, - giR, giSoft ) + vec3( 0.0, 1e-4, 0.0 ) );
			giA = mix( giA, vec3( 0.72 ), giSoft );
			vec3 L = giA * giIrradiance( hp, giN, giN ) * RECIPROCAL_PI + ( giLamp ? giE : giE * ( 1.0 - giSoft ) );
			L = mix( L, giSpec, smoothstep( 0.55, 1.08, giCone ) );
			giSpec = mix( giSpec, L, giKeep * giSharp );
		}
	}
	radiance += giSpec;
	#ifdef USE_CLEARCOAT
		clearcoatRadiance += giIrradiance( giP, normalize( giRot * reflect( - geometryViewDir, geometryClearcoatNormal ) ), giG ) * RECIPROCAL_PI;
	#endif
}
#endif
`;

/** Visible light panels take their brightness from the traced scene, so a dead light also looks dead. */
const EMITTER = /* glsl */ `
{
	vec3 giP = ( uGiCamWorld * vec4( - vViewPosition, 1.0 ) ).xyz;
	GiHit h;
	totalEmissiveRadiance *= giTrace( vec3( giP.x, giP.y - 0.06, giP.z ), vec3( 0.0, 1.0, 0.0 ), 0.2, h ) ? giEmission( h.box ) : vec3( 0.0 );
}
`;

type CompileFn = THREE.Material["onBeforeCompile"];
let installed = false;

/**
 * Hooks the prototype of MeshStandardMaterial (and Physical), so every material, current or future,
 * is lit by the volume. A material's own onBeforeCompile still runs first.
 */
export function installGiMaterials(): void {
	if (installed) return;
	installed = true;
	const own = new WeakMap<THREE.Material, CompileFn>();
	const proto = THREE.MeshStandardMaterial.prototype;
	Object.defineProperty(proto, "onBeforeCompile", {
		configurable: true,
		get(this: THREE.Material): CompileFn {
			const user = own.get(this);
			return (shader, renderer) => {
				user?.call(this, shader, renderer);
				// A material that chains an earlier hook arrives here twice.
				if (shader.fragmentShader.includes("uGiCamWorld")) return;
				Object.assign(shader.uniforms, shared);
				shader.fragmentShader = shader.fragmentShader
					.replace("#include <common>", `#include <common>\n${PARS}`)
					.replace("#include <lights_fragment_maps>", `#include <lights_fragment_maps>\n${LIGHT}`);
				if (this.userData?.giShade) {
					const own = "#define GI_BODY_SHADE\nvarying float vGiShade;\n";
					shader.fragmentShader = own + shader.fragmentShader;
					shader.vertexShader = `attribute float aGiShade;\nvarying float vGiShade;\n${shader.vertexShader.replace(/void main\(\)\s*\{/, (m) => `${m}\n\tvGiShade = aGiShade > 0.0 ? aGiShade : 1.0; // a mesh without the attribute reads 0`)}`;
				}
				if (this.userData?.giEmitter) shader.fragmentShader = shader.fragmentShader.replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n${EMITTER}`);
			};
		},
		set(this: THREE.Material, fn: CompileFn) {
			own.set(this, fn);
		},
	});
	// Unlit materials have no light to lose in a blackout, so they follow one shared level.
	for (const cls of [THREE.MeshBasicMaterial, THREE.SpriteMaterial]) {
		cls.prototype.onBeforeCompile = function (shader) {
			shader.uniforms.uGiUnlit = shared.uGiUnlit;
			shader.fragmentShader = shader.fragmentShader
				.replace("#include <common>", "#include <common>\nuniform float uGiUnlit;")
				.replace("#include <opaque_fragment>", "#include <opaque_fragment>\ngl_FragColor.rgb *= uGiUnlit;");
		};
	}
	proto.customProgramCacheKey = function (this: THREE.Material) {
		return `gi${this.userData?.giEmitter ? "E" : ""}${this.userData?.giShade ? "S" : ""}|${own.get(this)?.toString() ?? ""}`;
	};
}
