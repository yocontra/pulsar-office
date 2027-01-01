import * as THREE from "three";
import type { GiPanel } from "../gi/GiScene.ts";
import { playerMotion } from "./motion.ts";
import { raycastLayout } from "./raycast.ts";

const MAX_LAMPS = 64;
const MAX_SHARDS = 640;
const PER_LAMP = 46;
const THICK = 0.0028;

interface Shard { pos: THREE.Vector3; vel: THREE.Vector3; rot: THREE.Quaternion; spin: THREE.Vector3; size: THREE.Vector3; wait: number; bounces: number }
interface Broken { hx: number; hz: number; seed: number }
type Panel = Pick<GiPanel, "lightId" | "x" | "y" | "z" | "halfX" | "halfZ">;

const rand = (a: number, b: number): number => a + Math.random() * (b - a);

/**
 * The open lamp is one flat quad in place of the lens. The ceiling sheet is closed 12 mm above it, so the
 * trough, the tubes and their holders are found along the view ray in the shader. That gives true parallax.
 */
const INSIDE = /* glsl */ `
	vec2 half2 = vLamp.zw * 0.5, p2 = vWorld.xz - vLamp.xy;
	vec3 rd = normalize(vWorld - cameraPosition);
	rd.y = max(rd.y, 0.03);
	// Pieces that still hang in the frame: teeth along each side, longer away from the shot.
	vec2 toEdge = half2 - abs(p2);
	float away = smoothstep(0.05, 0.5, length(p2 - vHit.xy));
	float along = p2.x * 7.0 + (p2.y > 0.0 ? 3.0 : 11.0), across = p2.y * 7.0 + (p2.x > 0.0 ? 19.0 : 31.0);
	float left = max(tooth(along + vHit.z * 40.0) * mix(0.35, 1.0, away) - toEdge.y, tooth(across + vHit.z * 40.0) * mix(0.35, 1.0, away) - toEdge.x);
	float lampGlow, lampRough = 0.45;
	vec3 lampN = vec3(0.0, -1.0, 0.0);
	if (left > 0.0) {
		vec2 c = fract(p2 / 0.0095) - 0.5;
		float seen = smoothstep(0.55, 0.16, max(fwidth(p2.x), fwidth(p2.y)) / 0.0095);
		vec2 facet = abs(c.x) > abs(c.y) ? vec2(sign(c.x), 0.0) : vec2(0.0, sign(c.y));
		vec2 h = p2 - vHit.xy;
		float ray = atan(h.y, h.x) * 3.5 + vHit.z * 9.0 + 0.16 * lHash(floor(length(h) * 9.0));
		float crack = 1.0 - smoothstep(0.0, 0.0016 + fwidth(ray) * 0.02, abs(fract(ray) - 0.5) * length(h) * 0.28);
		float rim = 1.0 - smoothstep(0.0015, 0.004, left);
		diffuseColor.rgb = vec3(mix(0.62, 0.9, rim)) * (1.0 - 0.55 * crack);
		lampGlow = 0.36 + 0.5 * rim - 0.15 * crack;
		lampN = normalize(vec3(facet.x * 0.35 * seen, -1.0, facet.y * 0.35 * seen));
		lampRough = 0.3;
	} else {
		const float DEPTH = 0.085;
		vec3 o = vec3(p2.x, 0.0, p2.y);
		float t = DEPTH / rd.y, wallX = (sign(rd.x) * half2.x - o.x) / (abs(rd.x) < 1e-4 ? 1e-4 : rd.x), wallZ = (sign(rd.z) * half2.y - o.z) / (abs(rd.z) < 1e-4 ? 1e-4 : rd.z);
		lampN = vec3(0.0, -1.0, 0.0);
		if (wallX < t) { t = wallX; lampN = vec3(-sign(rd.x), 0.0, 0.0); }
		if (wallZ < t) { t = wallZ; lampN = vec3(0.0, 0.0, -sign(rd.z)); }
		vec3 q = o + rd * t;
		float corner = min(min(half2.x - abs(q.x), half2.y - abs(q.z)) + (DEPTH - q.y), 0.09) / 0.09;
		vec3 tone = vec3(0.7, 0.71, 0.69) * mix(0.42, 1.0, corner);
		lampGlow = 0.3 * mix(0.5, 1.0, corner);
		float pitch = vLamp.w / 4.0, shot = floor((vHit.y + half2.y) / pitch);
		// The seam of the reflector, and the shadow that each tube lays on it.
		tone *= 1.0 - 0.3 * exp(-pow((fract((q.z + half2.y) / pitch) - 0.5) * pitch / 0.018, 2.0));
		for (float k = 0.0; k < 4.0; k++) {
			float zc = (k + 0.5) * pitch - half2.y;
			vec2 c = vec2(o.z - zc, -0.045), d = rd.zy;
			float R = 0.013, a = dot(d, d), b = dot(c, d), disc = b * b - a * (dot(c, c) - R * R);
			if (disc < 0.0) continue;
			float s = (-b - sqrt(disc)) / a;
			if (s < 0.0 || s > t) continue;
			float x = o.x + rd.x * s, end = half2.x - abs(x), gap = abs(x - vHit.x) - 0.13 - 0.05 * lHash(floor((c.x + d.x * s) * 500.0) + k);
			// The tube that was hit is two stumps.
			if (k == shot && gap < 0.0 && end > 0.05) continue;
			t = s;
			vec2 n = (c + d * s) / R;
			lampN = vec3(0.0, n.y, n.x);
			bool cap = end < 0.034;
			float burnt = smoothstep(0.034, 0.1, end);
			tone = end < 0.016 ? vec3(0.55) : cap ? vec3(0.42, 0.42, 0.4) : mix(vec3(0.16, 0.15, 0.14), vec3(0.8, 0.81, 0.8), burnt);
			tone *= 0.62 + 0.38 * max(0.0, -n.y);
			lampGlow = cap || k == shot ? 0.02 : 1.25 * burnt;
			lampRough = 0.16;
		}
		diffuseColor.rgb = tone;
		lampN = normalize(lampN * 0.55 + vec3(0.0, -0.75, 0.0));
	}`;

/** Lamps that were shot: the open trough with what is left of the lens, and the pieces of it on the floor. */
export class BrokenLamps {
	readonly group = new THREE.Group();
	/** The first pieces of a lens reach the floor or a desk. */
	onLand?: (pos: THREE.Vector3) => void;
	private readonly open: THREE.InstancedMesh;
	private readonly hits: THREE.InstancedBufferAttribute;
	private readonly mesh: THREE.InstancedMesh;
	private readonly shards: Shard[] = [];
	private readonly moving = new Set<number>();
	private next = 0;
	private heard = 9;
	/** Survives a rebuild of the floor, like the dead tube itself. */
	private readonly broken = new Map<string, Broken>();
	private ceiling: THREE.Object3D | null = null;
	private readonly m = new THREE.Matrix4();
	private readonly v = new THREE.Vector3();
	private readonly s = new THREE.Vector3();
	private readonly q = new THREE.Quaternion();

	constructor() {
		this.group.name = "BrokenLamps";
		const quad = new THREE.PlaneGeometry(1, 1).rotateX(Math.PI / 2);
		this.hits = new THREE.InstancedBufferAttribute(new Float32Array(MAX_LAMPS * 3), 3);
		quad.setAttribute("aHit", this.hits);
		const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1, roughness: 0.4 });
		// The light grid drives the glow, so the lamp stutters with the light that it gives.
		mat.userData.giEmitter = true;
		mat.onBeforeCompile = (sh) => {
			sh.vertexShader = sh.vertexShader
				.replace("#include <common>", "#include <common>\nattribute vec3 aHit; varying vec3 vWorld, vHit; varying vec4 vLamp;")
				.replace("#include <begin_vertex>", `#include <begin_vertex>
					vWorld = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz; vHit = aHit;
					vLamp = vec4(instanceMatrix[3].x, instanceMatrix[3].z, length(instanceMatrix[0].xyz), length(instanceMatrix[2].xyz));`);
			sh.fragmentShader = sh.fragmentShader
				.replace("#include <common>", `#include <common>
					varying vec3 vWorld, vHit; varying vec4 vLamp;
					float lHash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
					float tooth(float s) { float i = floor(s), f = fract(s), top = 0.2 + 0.6 * lHash(i), h = lHash(i + 71.0);
						return 0.007 + (f < top ? f / top : (1.0 - f) / (1.0 - top)) * (0.015 + 0.17 * h * h); }`)
				.replace("#include <color_fragment>", `#include <color_fragment>\n${INSIDE}`)
				.replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = lampRough;")
				.replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>\nnormal = normalize((viewMatrix * vec4(lampN, 0.0)).xyz);")
				.replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance *= lampGlow;");
		};
		mat.customProgramCacheKey = () => "broken-lamp";
		this.open = new THREE.InstancedMesh(quad, mat, MAX_LAMPS);
		this.open.name = "BrokenLenses";
		this.open.count = 0;

		const outline = new THREE.Shape([[-0.5, -0.32], [0.46, -0.44], [0.24, 0.5], [-0.2, 0.22]].map(([x, y]) => new THREE.Vector2(x, y)));
		const piece = new THREE.ExtrudeGeometry(outline, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5).rotateX(Math.PI / 2);
		this.mesh = new THREE.InstancedMesh(piece, new THREE.MeshStandardMaterial({ color: 0xdfe3e0, roughness: 0.24 }), MAX_SHARDS);
		this.mesh.name = "LampShards";
		this.mesh.count = 0;
		for (const o of [this.open, this.mesh]) { o.frustumCulled = false; o.visible = false; this.group.add(o); }
	}

	/** A new floor: the lenses are whole again and there is no litter. Open the lamps that were already broken. */
	setCeiling(ceiling: THREE.Object3D, panels: readonly Panel[]): void {
		this.ceiling = ceiling;
		this.open.count = this.mesh.count = this.next = 0;
		this.open.visible = this.mesh.visible = false;
		this.shards.length = 0;
		this.moving.clear();
		for (const p of panels) { const b = this.broken.get(p.lightId); if (b) this.openLamp(p, b); }
	}

	private openLamp(p: Panel, b: Broken): void {
		if (this.open.count >= MAX_LAMPS) return;
		// Take the whole lens away.
		for (const name of ["LightLensesRoom", "LightLensesCorridor"]) {
			const lens = this.ceiling?.getObjectByName(name) as THREE.InstancedMesh | undefined;
			for (let i = 0; lens && i < lens.count; i++) {
				lens.getMatrixAt(i, this.m);
				const e = this.m.elements;
				if (Math.abs(e[12]! - p.x) > 0.01 || Math.abs(e[14]! - p.z) > 0.01) continue;
				lens.setMatrixAt(i, this.m.makeScale(0, 0, 0).setPosition(p.x, p.y, p.z));
				lens.instanceMatrix.needsUpdate = true;
			}
		}
		const i = this.open.count++;
		this.open.setMatrixAt(i, this.m.makeScale(p.halfX * 2, 1, p.halfZ * 2).setPosition(p.x, p.y, p.z));
		this.hits.setXYZ(i, b.hx, b.hz, b.seed);
		this.open.instanceMatrix.needsUpdate = this.hits.needsUpdate = true;
		this.open.visible = true;
	}

	break(p: Panel, at: THREE.Vector3): void {
		if (this.broken.has(p.lightId)) return;
		const b = { hx: at.x - p.x, hz: at.z - p.z, seed: Math.random() };
		this.broken.set(p.lightId, b);
		this.openLamp(p, b);
		this.heard = 0;
		for (let k = 0; k < PER_LAMP; k++) {
			const i = this.next;
			this.next = (this.next + 1) % MAX_SHARDS;
			// Many splinters, a few large plates.
			const big = Math.random() ** 2.6, size = 0.014 + 0.12 * big, near = k < PER_LAMP * 0.6;
			const x = near ? THREE.MathUtils.clamp(b.hx + rand(-0.2, 0.2), -p.halfX, p.halfX) : rand(-0.9, 0.9) * p.halfX;
			const z = near ? THREE.MathUtils.clamp(b.hz + rand(-0.2, 0.2), -p.halfZ, p.halfZ) : rand(-0.9, 0.9) * p.halfZ;
			this.shards[i] = {
				pos: new THREE.Vector3(p.x + x, p.y - 0.012, p.z + z),
				vel: new THREE.Vector3((x - b.hx) * 1.6 + rand(-0.5, 0.5), rand(-1.6, -0.1), (z - b.hz) * 1.6 + rand(-0.5, 0.5)),
				rot: new THREE.Quaternion().setFromAxisAngle(this.v.set(0, 1, 0), rand(0, 6.28)),
				spin: new THREE.Vector3(rand(-1, 1), rand(-0.5, 0.5), rand(-1, 1)).multiplyScalar(rand(2, 11) * (1 - 0.5 * big)),
				size: new THREE.Vector3(size, THICK, size * rand(0.4, 1)),
				// Away from the shot a piece holds on for a moment before it lets go.
				wait: near ? 0 : Math.random() ** 2 * 0.7, bounces: 0,
			};
			this.moving.add(i);
			this.place(i);
		}
		this.mesh.count = this.shards.length;
		this.mesh.visible = true;
	}

	private place(i: number): void {
		const s = this.shards[i]!;
		this.mesh.setMatrixAt(i, this.m.compose(s.pos, s.rot, s.size));
		this.mesh.instanceMatrix.needsUpdate = true;
	}

	update(dt: number): void {
		// Shards at rest cost nothing: no maths and no upload.
		if (!this.moving.size) return;
		const l = playerMotion.layout;
		for (const i of this.moving) {
			const s = this.shards[i]!;
			if ((s.wait -= dt) > 0) continue;
			s.vel.y -= 9.81 * dt;
			const v = s.vel.length(), hit = l && v > 0.01 ? raycastLayout(l, s.pos.x, s.pos.y, s.pos.z, s.vel.x / v, s.vel.y / v, s.vel.z / v, v * dt + 0.004) : null;
			if (hit && hit.ny <= 0) { if (hit.nx) s.vel.x *= -0.3; if (hit.nz) s.vel.z *= -0.3; if (hit.ny < 0) s.vel.y = Math.min(0, s.vel.y); }
			s.pos.addScaledVector(s.vel, dt);
			const w = s.spin.length();
			if (w > 0.01) s.rot.premultiply(this.q.setFromAxisAngle(this.v.copy(s.spin).divideScalar(w), w * dt)).normalize();
			const floor = hit && hit.ny > 0 ? hit.y : 0;
			if (s.pos.y < floor + THICK || (hit && hit.ny > 0)) this.land(i, s, floor);
			this.place(i);
		}
	}

	private land(i: number, s: Shard, floor: number): void {
		s.pos.y = floor + THICK * 0.6;
		if (s.bounces++ === 0 && this.heard < 4) { this.heard++; this.onLand?.(s.pos); }
		const hit = -s.vel.y;
		s.vel.set(s.vel.x * 0.5 + rand(-0.15, 0.15), hit * rand(0.16, 0.32), s.vel.z * 0.5 + rand(-0.15, 0.15));
		s.spin.multiplyScalar(-0.45);
		// Flat on the floor: turn the thin axis upright, with whichever face is nearer.
		this.v.set(0, 1, 0).applyQuaternion(s.rot);
		this.q.setFromUnitVectors(this.v, this.s.set(0, this.v.y < 0 ? -1 : 1, 0));
		if (s.bounces < 4 && s.vel.y > 0.28) { s.rot.slerp(this.q.multiply(s.rot), 0.55); return; }
		s.rot.premultiply(this.q);
		// Pieces that lie over each other must not share one plane.
		s.pos.y = floor + THICK * 0.5 + (i % 7) * 0.0004;
		this.moving.delete(i);
	}

	/** Compile before the first shot. */
	setAllVisible(on: boolean): void { this.open.visible = on || this.open.count > 0; this.mesh.visible = on || this.mesh.count > 0; }

	dispose(): void {
		for (const o of [this.open, this.mesh]) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); o.dispose(); }
	}
}
