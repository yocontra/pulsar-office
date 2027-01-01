import * as THREE from "three";
import { type MarkKind, Marks } from "./marks.ts";
import { clamp } from "./math.ts";
import { playerMotion } from "./motion.ts";
import { type HitSurface, raycastLayout } from "./raycast.ts";

type Kind = "shell" | "spark" | "chip";
interface Particle {
	alive: boolean;
	pos: THREE.Vector3;
	vel: THREE.Vector3;
	rot: THREE.Quaternion;
	spin: THREE.Vector3;
	life: number;
	max: number;
	size: number;
	stretch: number;
	bounced: boolean;
	resting: boolean;
}
interface Pool { mesh: THREE.InstancedMesh; items: Particle[]; next: number; live: number }
interface Puff { alive: boolean; pos: THREE.Vector3; vel: THREE.Vector3; life: number; max: number; size: number; grow: number; alpha: number; seed: number; tint: THREE.Color }

const MAX_PUFFS = 72;
const DUST: Record<HitSurface, { color: number; chips: number; dust: number; dustColor?: number }> = {
	carpet: { color: 0x1d3a2b, dustColor: 0x6f7d74, chips: 7, dust: 0.22 },
	stone: { color: 0xb9b7b0, chips: 9, dust: 0.6 },
	tile: { color: 0xd8d8d2, chips: 10, dust: 0.45 },
	plaster: { color: 0xc9c4b6, dustColor: 0xe4e2da, chips: 14, dust: 0.9 },
	ceiling: { color: 0xdedcd2, chips: 12, dust: 0.8 },
	wood: { color: 0xa87a4a, dustColor: 0x8a6a4c, chips: 12, dust: 0.3 },
	metal: { color: 0x8c9093, chips: 0, dust: 0.08 },
};

const rand = (a: number, b: number): number => a + Math.random() * (b - a);
const Z = new THREE.Vector3(0, 0, 1);

/** World-space debris in instanced pools: one draw call per kind in use, none when idle, no allocation per shot. */
export class EffectPools {
	readonly group = new THREE.Group();
	private readonly pools: Record<Kind, Pool>;
	private readonly puffs: Puff[] = [];
	private readonly marks = new Marks();
	private readonly puffMesh: THREE.InstancedMesh;
	private readonly puffMat: THREE.MeshStandardMaterial;
	private readonly puffData: THREE.InstancedBufferAttribute;
	private readonly disposables: Array<{ dispose(): void }> = [];
	private readonly m = new THREE.Matrix4();
	private readonly s = new THREE.Vector3();
	private readonly q = new THREE.Quaternion();
	private readonly v = new THREE.Vector3();
	private readonly q0 = new THREE.Vector3();
	private readonly color = new THREE.Color();
	onShellBounce?: (pos: THREE.Vector3) => void;

	constructor() {
		this.group.name = "SeveranceFX";
		this.group.add(this.marks.group);
		this.disposables.push(this.marks);
		const make = (geo: THREE.BufferGeometry, mat: THREE.Material, n: number): Pool => {
			const mesh = new THREE.InstancedMesh(geo, mat, n);
			mesh.frustumCulled = false;
			mesh.visible = false;
			mesh.castShadow = false;
			this.group.add(mesh);
			this.disposables.push(geo, mat, mesh);
			return {
				mesh, next: 0, live: 0,
				items: Array.from({ length: n }, () => ({
					alive: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), rot: new THREE.Quaternion(), spin: new THREE.Vector3(),
					life: 0, max: 1, size: 1, stretch: 1, bounced: false, resting: false,
				})),
			};
		};
		// 9 mm case: rim, extractor groove, straight wall, open mouth.
		const case9 = new THREE.LatheGeometry(
			[[0, -0.0096], [0.0049, -0.0096], [0.0049, -0.0085], [0.0042, -0.008], [0.0042, -0.0071], [0.0049, -0.0064], [0.0048, 0.0096], [0.0042, 0.0096], [0.0041, 0.002]].map(([x, y]) => new THREE.Vector2(x, y)), 12,
		);
		this.pools = {
			shell: make(case9, new THREE.MeshStandardMaterial({ color: 0xd9b063, metalness: 1, roughness: 0.28, side: THREE.DoubleSide }), 24),
			spark: make(new THREE.BoxGeometry(0.003, 0.003, 0.018), new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 2.9, 1.1) }), 64),
			chip: make(new THREE.DodecahedronGeometry(0.0032).scale(1, 0.55, 1.3), new THREE.MeshStandardMaterial({ roughness: 0.9 }), 96),
		};
		for (let i = 0; i < 96; i++) this.pools.chip.mesh.setColorAt(i, this.color.setHex(0xffffff));

		const quad = new THREE.PlaneGeometry(1, 1);
		this.puffData = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PUFFS * 3), 3);
		quad.setAttribute("aPuff", this.puffData);
		// A standard material, so the light of the room falls on smoke as on anything else: grey in a dim room, black in the dark.
		this.puffMat = new THREE.MeshStandardMaterial({ roughness: 1, transparent: true, depthWrite: false });
		this.puffMat.onBeforeCompile = (sh) => {
			sh.vertexShader = sh.vertexShader
				.replace("#include <common>", "#include <common>\nattribute vec3 aPuff; varying vec2 vPuffUv; varying vec3 vPuff;")
				.replace("#include <project_vertex>", `vPuffUv = uv * 2.0 - 1.0; vPuff = aPuff;
					vec4 mvPosition = modelViewMatrix * vec4(instanceMatrix[3].xyz, 1.0);
					mvPosition.xy += position.xy * length(instanceMatrix[0].xyz);
					gl_Position = projectionMatrix * mvPosition;`);
			sh.fragmentShader = sh.fragmentShader
				.replace("#include <common>", `#include <common>
					varying vec2 vPuffUv; varying vec3 vPuff;
					float pHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
					float pNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
						return mix(mix(pHash(i), pHash(i + vec2(1, 0)), f.x), mix(pHash(i + vec2(0, 1)), pHash(i + vec2(1, 1)), f.x), f.y); }`)
				.replace("#include <color_fragment>", `#include <color_fragment>
					float pr = length(vPuffUv);
					if (pr > 1.0) discard;
					// Sheets that curl: noise that is bent by slower noise, and more so as the smoke ages.
					float turn = vPuff.y * 6.28 + vPuff.z * 0.9;
					vec2 pp = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * vPuffUv * vec2(1.0, 1.7) + vPuff.y * 31.0;
					vec2 bend = vec2(pNoise(pp * 1.1 + vPuff.z), pNoise(pp * 1.1 + 9.0 - vPuff.z)) - 0.5;
					vec2 pq = pp * 1.5 + bend * (1.2 + 2.2 * vPuff.z);
					float sheet = 1.0 - abs(2.0 * pNoise(pq * 1.6) - 1.0), wisp = 1.0 - abs(2.0 * pNoise(pq * 3.7 + 4.0) - 1.0);
					float density = 0.2 + 1.25 * sheet * sheet * sheet + 0.7 * wisp * wisp * wisp * sheet;
					diffuseColor.a = clamp(density * pow(max(0.0, 1.0 - pr * pr * (0.8 + 0.5 * pNoise(pp * 2.0))), 1.4) * vPuff.x, 0.0, 1.0);`)
				.replace("#include <normal_fragment_begin>", `#include <normal_fragment_begin>
					// Light goes through smoke, so the round shape only leans the light a little.
					normal = normalize(vec3(vPuffUv * 0.6, 0.9));`);
		};
		this.puffMat.customProgramCacheKey = () => "smoke-puff";
		this.puffMesh = new THREE.InstancedMesh(quad, this.puffMat, MAX_PUFFS);
		this.puffMesh.frustumCulled = false;
		this.puffMesh.visible = false;
		// The AO pass would treat a see-through quad as a solid rectangle.
		this.puffMesh.userData.treatAsOpaque = true;
		for (let i = 0; i < MAX_PUFFS; i++) {
			this.puffMesh.setColorAt(i, this.color.setHex(0xffffff));
			this.puffs.push({ alive: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: 0, max: 1, size: 0.1, grow: 0.1, alpha: 0, seed: 0, tint: new THREE.Color() });
		}
		this.group.add(this.puffMesh);
		this.disposables.push(quad, this.puffMat, this.puffMesh);
	}

	private spawn(kind: Kind, pos: THREE.Vector3, max: number, size: number): Particle {
		const pool = this.pools[kind];
		const p = pool.items[pool.next]!;
		pool.next = (pool.next + 1) % pool.items.length;
		if (!p.alive) pool.live++;
		p.alive = true; p.life = 0; p.max = max; p.size = size; p.stretch = 1; p.bounced = false; p.resting = false;
		p.pos.copy(pos);
		p.rot.setFromEuler(new THREE.Euler(rand(0, 6), rand(0, 6), rand(0, 6)));
		return p;
	}

	shell(pos: THREE.Vector3, vel: THREE.Vector3, rot: THREE.Quaternion): void {
		const p = this.spawn("shell", pos, 9, 1);
		p.vel.copy(vel);
		p.rot.copy(rot);
		p.spin.set(rand(-6, 6), rand(18, 30), rand(-34, -20));
	}

	/** Loose thread and lint with a few hot flecks where a tool meets a person or a hard object. */
	sparks(pos: THREE.Vector3, n: number, speed: number, dir?: THREE.Vector3): void {
		for (let i = 0; i < n; i++) {
			const p = this.spawn("spark", pos, rand(0.12, 0.3), rand(0.6, 1.1));
			p.vel.set(rand(-1, 1), rand(-0.3, 1.1), rand(-1, 1)).multiplyScalar(speed);
			if (dir) p.vel.addScaledVector(dir, speed * 0.9);
			p.stretch = rand(0.8, 2);
			p.spin.set(0, 0, 0);
		}
	}

	puff(pos: THREE.Vector3, vel: THREE.Vector3, size: number, grow: number, max: number, alpha: number, color: number): void {
		const p = this.puffs.find((x) => !x.alive) ?? this.puffs[0]!;
		p.alive = true; p.life = 0; p.max = max; p.size = size; p.grow = grow; p.alpha = alpha; p.seed = Math.random();
		p.pos.copy(pos); p.vel.copy(vel); p.tint.setHex(color);
	}

	/** Debris, dust and a mark where a bullet or a bat meets the building. */
	surface(pos: THREE.Vector3, normal: THREE.Vector3, surface: HitSurface, power: number, mark: boolean, as?: MarkKind): void {
		const d = DUST[surface];
		const chip = this.pools.chip;
		for (let i = 0; i < Math.round(d.chips * power); i++) {
			const slot = chip.next, p = this.spawn("chip", pos, rand(3, 6), rand(0.5, 1) * (Math.random() < 0.3 ? 2.6 : 1.2));
			chip.mesh.setColorAt(slot, this.color.setHex(d.color).multiplyScalar(rand(0.7, 1.05)));
			p.vel.set(rand(-1, 1), rand(-0.6, 1.1), rand(-1, 1)).multiplyScalar(0.9).addScaledVector(normal, rand(0.5, 2.4));
			p.spin.set(rand(-20, 20), rand(-20, 20), rand(-20, 20));
		}
		if (chip.mesh.instanceColor) chip.mesh.instanceColor.needsUpdate = true;
		if (surface === "metal" || surface === "stone") this.sparks(pos, Math.round(7 * power), 2.4, normal);
		// The dust leaves along the normal as a jet that slows down, so the hole stays in view.
		for (let i = 0; i < 5; i++) {
			this.v.copy(normal).multiplyScalar(0.7 + i * 0.75).add(this.s.set(rand(-0.22, 0.22), rand(-0.1, 0.22), rand(-0.22, 0.22)));
			this.puff(this.q0.copy(pos).addScaledVector(normal, 0.02 + i * 0.03), this.v, 0.018 + i * 0.012, 0.1 + i * 0.05, rand(0.45, 0.75) + i * 0.08, d.dust * (0.5 - i * 0.05) * power, d.dustColor ?? d.color);
		}
		if (mark) this.marks.add(pos, normal, surface, as);
	}

	private bounceOffWalls(p: Particle, dt: number): void {
		const l = playerMotion.layout, sp = p.vel.length();
		if (!l || sp < 0.05) return;
		const h = raycastLayout(l, p.pos.x, p.pos.y, p.pos.z, p.vel.x / sp, p.vel.y / sp, p.vel.z / sp, sp * dt + 0.006);
		if (!h || h.ny < 0) return;
		if (h.nx) p.vel.x *= -0.42;
		if (h.nz) p.vel.z *= -0.42;
		if (h.ny > 0 && h.y > 0.02) this.land(p, h.y + 0.005);
	}

	private land(p: Particle, y: number): void {
		const hit = -p.vel.y;
		p.pos.y = y;
		if (!p.bounced && hit > 0.4) { p.bounced = true; this.onShellBounce?.(p.pos); }
		p.vel.y = hit > 0.35 ? hit * 0.38 : 0;
		p.vel.x *= 0.66; p.vel.z *= 0.66;
		p.spin.multiplyScalar(0.55);
		if (p.vel.y === 0) {
			// At rest a case lies on its side: turn the long axis into the floor plane.
			this.v.set(0, 1, 0).applyQuaternion(p.rot);
			this.s.set(this.v.x, 0, this.v.z);
			if (this.s.lengthSq() < 1e-4) this.s.set(1, 0, 0);
			p.rot.premultiply(this.q.setFromUnitVectors(this.v, this.s.normalize()));
			p.spin.set(0, 0, 0);
			p.resting = true;
		}
	}

	update(dt: number): void {
		for (const kind in this.pools) {
			const pool = this.pools[kind as Kind];
			if (pool.live === 0) { pool.mesh.visible = false; continue; }
			let n = 0;
			for (let i = 0; i < pool.items.length; i++) {
				const p = pool.items[i]!;
				if (!p.alive) { this.m.makeScale(0, 0, 0); pool.mesh.setMatrixAt(i, this.m); continue; }
				p.life += dt;
				if (p.life >= p.max) { p.alive = false; pool.live--; this.m.makeScale(0, 0, 0); pool.mesh.setMatrixAt(i, this.m); continue; }
				n = i + 1;
				if (!p.resting) {
					p.vel.y -= 9.81 * dt;
					if (kind === "shell") this.bounceOffWalls(p, dt);
					p.pos.addScaledVector(p.vel, dt);
					const floor = kind === "shell" ? 0.005 : 0.004;
					if (p.pos.y < floor) {
						if (kind === "shell") this.land(p, floor);
						else {
							p.pos.y = floor; p.vel.multiplyScalar(0.3); p.vel.y = 0; p.spin.set(0, 0, 0);
							if (kind === "chip" && p.vel.lengthSq() < 0.01) p.resting = true;
						}
					}
					const w = p.spin.length();
					if (w > 0.01) p.rot.multiply(this.q.setFromAxisAngle(this.v.copy(p.spin).divideScalar(w), w * dt));
					if (kind === "spark" && p.vel.lengthSq() > 0.01) p.rot.setFromUnitVectors(Z, this.v.copy(p.vel).normalize());
				}
				const size = p.size * clamp((p.max - p.life) / 0.12, 0, 1);
				this.m.compose(p.pos, p.rot, this.s.set(size, size, size * p.stretch));
				pool.mesh.setMatrixAt(i, this.m);
			}
			pool.mesh.count = Math.max(1, n);
			pool.mesh.visible = n > 0;
			pool.mesh.instanceMatrix.needsUpdate = true;
		}
		let live = 0;
		for (const p of this.puffs) {
			if (!p.alive) continue;
			p.life += dt;
			const u = p.life / p.max;
			if (u >= 1) { p.alive = false; continue; }
			p.vel.multiplyScalar(Math.exp(-3.2 * dt));
			p.vel.y += 0.16 * dt;
			// The air of the room is never still: a slow swirl that differs from place to place.
			const swirl = p.pos.y * 5 + p.seed * 6.3 + p.life * 1.3;
			p.vel.x += Math.sin(swirl) * 0.22 * dt;
			p.vel.z += Math.cos(swirl * 0.8) * 0.22 * dt;
			p.pos.addScaledVector(p.vel, dt);
			const size = p.size + p.grow * (1 - Math.exp(-3 * u));
			this.m.makeScale(size, size, size).setPosition(p.pos);
			this.puffMesh.setMatrixAt(live, this.m);
			this.puffMesh.setColorAt(live, p.tint);
			this.puffData.setXYZ(live, p.alpha * Math.min(1, u * 14) * (1 - u) ** 1.6, p.seed, u);
			live++;
		}
		this.puffMesh.visible = live > 0;
		if (live > 0) {
			this.puffMesh.count = live;
			this.puffMesh.instanceMatrix.needsUpdate = true;
			this.puffMesh.instanceColor!.needsUpdate = true;
			this.puffData.needsUpdate = true;
		}
	}

	/** Shows every pool once so that all shaders compile before the first shot. */
	setAllVisible(on: boolean): void {
		for (const kind in this.pools) this.pools[kind as Kind].mesh.visible = on;
		this.puffMesh.visible = on;
		this.marks.setAllVisible(on);
	}

	dispose(): void { for (const d of this.disposables) d.dispose(); }
}
