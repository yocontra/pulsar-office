/**
 * Compact rigid-body solver for small office props. No three.js, no DOM, no allocation while it steps.
 *
 * Fixed 120 Hz sequential impulses with speculative contacts: a point that would cross a face within the
 * step is stopped on that face, so thin slabs and walls cannot be tunnelled. Bodies collide by their
 * corner / rim points against static boxes and discs, the floor plane and the boxes of other bodies.
 * Sleeping bodies are skipped completely.
 */
export type SurfaceMaterial = "carpet" | "stone" | "wood" | "metal" | "plaster" | "fabric" | "plastic";

export interface StaticShape {
	minX: number; maxX: number;
	minY: number; maxY: number;
	minZ: number; maxZ: number;
	material: SurfaceMaterial;
	/** Upright disc inscribed in the box (round table tops, planters). */
	round?: boolean;
	/** Part of a wall of the building, which can change. */
	wall?: boolean;
}

export interface BodyDef {
	type: string;
	shape: "box" | "cylinder" | "sheet";
	/** Half extents. Cylinder: hx = radius, hy = half height along local Y. */
	hx: number; hy: number; hz: number;
	mass: number;
	friction?: number;
	restitution?: number;
	/** Approach speed (m/s) at which the body breaks. */
	breakSpeed?: number;
	x: number; y: number; z: number;
	yaw?: number;
	quat?: [number, number, number, number];
	asleep?: boolean;
}

export interface RayHit {
	x: number; y: number; z: number;
	nx: number; ny: number; nz: number;
	dist: number;
	material: SurfaceMaterial;
	body: Body | null;
}

export const FIXED_DT = 1 / 120;
const GRAVITY = 9.81;
const ITERATIONS = 8;
const SLOP = 0.0006;
const MAX_SPEED = 14;
const MAX_SPIN = 45;
const SLEEP_SPEED2 = 0.035 * 0.035;
const SLEEP_TIME = 0.4;
const FLOOR_FRICTION: Record<SurfaceMaterial, number> = {
	carpet: 0.95, stone: 0.42, wood: 0.5, metal: 0.4, plaster: 0.6, fabric: 0.9, plastic: 0.5,
};
const SOFTNESS: Record<SurfaceMaterial, number> = {
	carpet: 0.35, stone: 1, wood: 0.85, metal: 1, plaster: 0.8, fabric: 0.3, plastic: 0.8,
};

export class Body {
	readonly type: string;
	readonly shape: BodyDef["shape"];
	readonly hx: number; readonly hy: number; readonly hz: number;
	readonly radius: number;
	readonly mass: number;
	readonly invMass: number;
	readonly ix: number; readonly iy: number; readonly iz: number;
	readonly friction: number;
	readonly restitution: number;
	readonly breakSpeed: number;
	/** Contact points in local space, xyz triples. */
	readonly points: Float64Array;
	x: number; y: number; z: number;
	qx = 0; qy = 0; qz = 0; qw = 1;
	px: number; py: number; pz: number;
	pqx = 0; pqy = 0; pqz = 0; pqw = 1;
	vx = 0; vy = 0; vz = 0;
	wx = 0; wy = 0; wz = 0;
	/** Rotation matrix, row major. */
	readonly r = new Float64Array(9);
	awake: boolean;
	alive = true;
	still = 0;
	awakeFor = 0;
	/** Hardest approach speed of the last step, and where and on what. */
	impact = 0;
	impactMaterial: SurfaceMaterial = "wood";
	impactCooldown = 0;
	touching = false;
	/** Scales the friction of this body now. */
	grip = 1;
	/** Rest offset; loose sheets get different values so stacked paper does not z-fight. */
	skin = 0;
	index = -1;
	slot = -1;
	key = "";

	constructor(d: BodyDef) {
		this.type = d.type;
		this.shape = d.shape;
		this.hx = d.hx; this.hy = d.hy; this.hz = d.hz;
		this.mass = d.mass;
		this.invMass = 1 / d.mass;
		const k = 1 / (d.mass / 3);
		if (d.shape === "cylinder") {
			const side = d.mass * (d.hx * d.hx * 0.25 + (d.hy * d.hy) / 3);
			this.ix = 1 / side; this.iz = 1 / side;
			this.iy = 1 / (0.6 * d.mass * d.hx * d.hx);
			this.radius = Math.hypot(d.hx, d.hy);
		} else {
			// The floor on the thin axis keeps sheets and pens stable at 120 Hz.
			this.ix = k / Math.max(d.hy * d.hy + d.hz * d.hz, 2e-5);
			this.iy = k / Math.max(d.hx * d.hx + d.hz * d.hz, 2e-5);
			this.iz = k / Math.max(d.hx * d.hx + d.hy * d.hy, 2e-5);
			this.radius = Math.hypot(d.hx, d.hy, d.hz);
		}
		this.friction = d.friction ?? 0.5;
		this.restitution = d.restitution ?? 0.2;
		this.breakSpeed = d.breakSpeed ?? Infinity;
		this.x = this.px = d.x; this.y = this.py = d.y; this.z = this.pz = d.z;
		if (d.quat) [this.qx, this.qy, this.qz, this.qw] = d.quat;
		else if (d.yaw) { this.qy = Math.sin(d.yaw / 2); this.qw = Math.cos(d.yaw / 2); }
		this.awake = !d.asleep;
		const pts: number[] = [];
		if (d.shape === "cylinder") {
			for (const s of [-1, 1]) for (let i = 0; i < 8; i++) {
				const a = (i * Math.PI) / 4;
				pts.push(Math.cos(a) * d.hx, s * d.hy, Math.sin(a) * d.hx);
			}
		} else if (d.shape === "sheet") {
			for (const sx of [-1, 0, 1]) for (const sz of [-1, 1]) pts.push(sx * d.hx, 0, sz * d.hz);
		} else {
			for (const sy of [-1, 1]) {
				for (const sx of [-1, 1]) for (const sz of [-1, 1]) pts.push(sx * d.hx, sy * d.hy, sz * d.hz);
				// Edge middles carry a box that is turned on a box of the same size.
				for (const s of [-1, 1]) pts.push(s * d.hx, sy * d.hy, 0, 0, sy * d.hy, s * d.hz);
			}
		}
		this.points = new Float64Array(pts);
		this.savePrevious();
		this.refresh();
	}

	savePrevious(): void {
		this.px = this.x; this.py = this.y; this.pz = this.z;
		this.pqx = this.qx; this.pqy = this.qy; this.pqz = this.qz; this.pqw = this.qw;
	}

	refresh(): void {
		const { qx: x, qy: y, qz: z, qw: w, r } = this;
		r[0] = 1 - 2 * (y * y + z * z); r[1] = 2 * (x * y - z * w); r[2] = 2 * (x * z + y * w);
		r[3] = 2 * (x * y + z * w); r[4] = 1 - 2 * (x * x + z * z); r[5] = 2 * (y * z - x * w);
		r[6] = 2 * (x * z - y * w); r[7] = 2 * (y * z + x * w); r[8] = 1 - 2 * (x * x + y * y);
	}

	/** Apply an impulse (N s) at a world point. */
	impulseAt(jx: number, jy: number, jz: number, px: number, py: number, pz: number): void {
		const ax = px - this.x, ay = py - this.y, az = pz - this.z;
		this.push(jx, jy, jz, ay * jz - az * jy, az * jx - ax * jz, ax * jy - ay * jx, 1);
	}

	push(jx: number, jy: number, jz: number, tx: number, ty: number, tz: number, s: number): void {
		const m = this.invMass * s;
		this.vx += jx * m; this.vy += jy * m; this.vz += jz * m;
		const r = this.r;
		const lx = (r[0]! * tx + r[3]! * ty + r[6]! * tz) * this.ix * s;
		const ly = (r[1]! * tx + r[4]! * ty + r[7]! * tz) * this.iy * s;
		const lz = (r[2]! * tx + r[5]! * ty + r[8]! * tz) * this.iz * s;
		this.wx += r[0]! * lx + r[1]! * ly + r[2]! * lz;
		this.wy += r[3]! * lx + r[4]! * ly + r[5]! * lz;
		this.wz += r[6]! * lx + r[7]! * ly + r[8]! * lz;
	}

	/** Inverse effective mass along n at arm a. */
	invEffective(ax: number, ay: number, az: number, nx: number, ny: number, nz: number): number {
		const cx = ay * nz - az * ny, cy = az * nx - ax * nz, cz = ax * ny - ay * nx;
		const r = this.r;
		const lx = r[0]! * cx + r[3]! * cy + r[6]! * cz;
		const ly = r[1]! * cx + r[4]! * cy + r[7]! * cz;
		const lz = r[2]! * cx + r[5]! * cy + r[8]! * cz;
		return this.invMass + lx * lx * this.ix + ly * ly * this.iy + lz * lz * this.iz;
	}
}

interface Contact {
	a: Body;
	b: Body | null;
	ax: number; ay: number; az: number;
	bx: number; by: number; bz: number;
	nx: number; ny: number; nz: number;
	tx: number; ty: number; tz: number;
	ux: number; uy: number; uz: number;
	mn: number; mt: number; mu: number;
	jn: number; jt: number; ju: number;
	target: number;
	friction: number;
}

const newContact = (): Contact => ({
	a: null as unknown as Body, b: null,
	ax: 0, ay: 0, az: 0, bx: 0, by: 0, bz: 0, nx: 0, ny: 0, nz: 0, tx: 0, ty: 0, tz: 0, ux: 0, uy: 0, uz: 0,
	mn: 0, mt: 0, mu: 0, jn: 0, jt: 0, ju: 0, target: 0, friction: 0,
});

export class PropSolver {
	readonly bodies: Body[] = [];
	awakeCount = 0;
	onImpact: ((b: Body, speed: number, material: SurfaceMaterial) => void) | null = null;
	onBreak: ((b: Body) => void) | null = null;
	private statics: StaticShape[];
	private readonly floorAt: (x: number, z: number) => SurfaceMaterial;
	private readonly grid = new Map<number, number[]>();
	private stamp = new Int32Array(0);
	private stampId = 0;
	private readonly contacts: Contact[] = [];
	private contactCount = 0;
	private readonly wakeStack: Body[] = [];

	constructor(statics: StaticShape[], floorAt: (x: number, z: number) => SurfaceMaterial = () => "carpet") {
		this.statics = statics;
		this.floorAt = floorAt;
		this.index();
	}

	/** Walls that changed. Loose things then fly and roll through the holes. */
	setWalls(walls: StaticShape[]): void {
		this.statics = [...this.statics.filter((s) => !s.wall && s.minX < 1e5), ...walls];
		this.index();
	}

	private index(): void {
		this.stamp = new Int32Array(this.statics.length + 32);
		this.stampId = 0;
		this.grid.clear();
		this.statics.forEach((s, i) => this.enter(s, i));
	}

	add(def: BodyDef): Body {
		const b = new Body(def);
		b.index = this.bodies.length;
		this.bodies.push(b);
		if (b.awake) this.awakeCount++;
		return b;
	}

	/** Takes a box out of the fixed shapes. Of a larger shape only the part outside the box stays. */
	freeStatics(minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number): void {
		const E = 0.06, left: StaticShape[] = [];
		for (const s of this.statics) {
			if (s.minY < minY - 0.05 || s.maxY > maxY + 0.25 || s.minY > maxY + 0.02 || s.material === "plaster") continue;
			if (s.maxX < minX + E || s.minX > maxX - E || s.maxZ < minZ + E || s.minZ > maxZ - E) {
				if (!(s.minX > minX - E && s.maxX < maxX + E && s.minZ > minZ - E && s.maxZ < maxZ + E)) continue;
			}
			const { minX: x0, maxX: x1, minZ: z0, maxZ: z1 } = s, part = (a: number, b: number, c: number, d: number) => { if (b - a > E && d - c > 0.01 || d - c > E && b - a > 0.01) left.push({ ...s, minX: a, maxX: b, minZ: c, maxZ: d, round: false }); };
			if (x0 < minX - E) part(x0, minX, z0, z1);
			if (x1 > maxX + E) part(maxX, x1, z0, z1);
			if (z0 < minZ - E) part(Math.max(x0, minX), Math.min(x1, maxX), z0, minZ);
			if (z1 > maxZ + E) part(Math.max(x0, minX), Math.min(x1, maxX), maxZ, z1);
			// It keeps its place in the list, but nothing can touch it.
			s.minX = s.maxX = s.minZ = s.maxZ = 1e6; s.minY = s.maxY = -1e6;
		}
		for (const s of left) { this.statics.push(s); this.enter(s, this.statics.length - 1); }
		if (this.stamp.length < this.statics.length) this.stamp = new Int32Array(this.statics.length + 32);
	}

	private enter(s: StaticShape, i: number): void {
		for (let cx = Math.floor(s.minX - 0.05); cx <= Math.floor(s.maxX + 0.05); cx++) {
			for (let cz = Math.floor(s.minZ - 0.05); cz <= Math.floor(s.maxZ + 0.05); cz++) {
				const k = cx * 8192 + cz, list = this.grid.get(k);
				if (list) list.push(i);
				else this.grid.set(k, [i]);
			}
		}
	}

	/** Bring a body back at a new place; ring buffers of casings and shards reuse their oldest entry. */
	reset(b: Body, x: number, y: number, z: number): void {
		if (!b.awake) { b.awake = true; this.awakeCount++; }
		b.alive = true;
		b.x = x; b.y = y; b.z = z;
		b.vx = b.vy = b.vz = b.wx = b.wy = b.wz = 0;
		b.still = b.awakeFor = b.impactCooldown = 0;
		b.refresh();
		b.savePrevious();
	}

	remove(b: Body): void {
		if (!b.alive) return;
		this.wake(b);
		b.alive = false;
		b.awake = false;
		this.awakeCount--;
	}

	/** Wake a body and everything that rests on or against it. */
	wake(first: Body): void {
		if (!first.alive) return;
		if (first.awake) { first.still = 0; return; }
		const stack = this.wakeStack;
		stack.push(first);
		first.awake = true;
		while (stack.length > 0) {
			const b = stack.pop()!;
			b.still = 0;
			b.awakeFor = 0;
			this.awakeCount++;
			for (const o of this.bodies) {
				if (o.awake || !o.alive) continue;
				const reach = b.radius + o.radius + 0.004;
				const dx = o.x - b.x, dy = o.y - b.y, dz = o.z - b.z;
				if (dy < -0.02 || dx * dx + dy * dy + dz * dz > reach * reach) continue;
				o.awake = true;
				stack.push(o);
			}
		}
	}

	step(h = FIXED_DT): void {
		if (this.awakeCount === 0) return;
		const bodies = this.bodies;
		this.contactCount = 0;
		for (let i = 0; i < bodies.length; i++) {
			const b = bodies[i]!;
			if (!b.awake) continue;
			b.savePrevious();
			b.impact = 0;
			b.vy -= GRAVITY * h;
			if (b.shape === "sheet") this.flutter(b, h); // reads `touching` of the step before
			b.touching = false;
			const v2 = b.vx * b.vx + b.vy * b.vy + b.vz * b.vz;
			if (v2 > MAX_SPEED * MAX_SPEED) { const s = MAX_SPEED / Math.sqrt(v2); b.vx *= s; b.vy *= s; b.vz *= s; }
			const w2 = b.wx * b.wx + b.wy * b.wy + b.wz * b.wz;
			if (w2 > MAX_SPIN * MAX_SPIN) { const s = MAX_SPIN / Math.sqrt(w2); b.wx *= s; b.wy *= s; b.wz *= s; }
		}
		for (let i = 0; i < bodies.length; i++) {
			const b = bodies[i]!;
			if (!b.awake) continue;
			this.collideStatics(b, h);
			this.collideBodies(b, h);
		}
		for (let it = 0; it < ITERATIONS; it++) for (let c = 0; c < this.contactCount; c++) this.solve(this.contacts[c]!);
		for (let i = 0; i < bodies.length; i++) {
			const b = bodies[i]!;
			if (b.awake) this.integrate(b, h);
		}
	}

	private integrate(b: Body, h: number): void {
		b.x += b.vx * h; b.y += b.vy * h; b.z += b.vz * h;
		const hx = b.wx * h * 0.5, hy = b.wy * h * 0.5, hz = b.wz * h * 0.5;
		const { qx, qy, qz, qw } = b;
		let nx = qx + hx * qw + hy * qz - hz * qy;
		let ny = qy + hy * qw + hz * qx - hx * qz;
		let nz = qz + hz * qw + hx * qy - hy * qx;
		let nw = qw - hx * qx - hy * qy - hz * qz;
		const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
		nx *= l; ny *= l; nz *= l; nw *= l;
		b.qx = nx; b.qy = ny; b.qz = nz; b.qw = nw;
		b.refresh();
		b.awakeFor += h;
		if (b.impactCooldown > 0) b.impactCooldown -= h;
		if (b.touching) {
			// Rolling resistance: casings and pens run out instead of rolling for ever.
			const k = Math.exp(-1.6 * h);
			b.wx *= k; b.wy *= k; b.wz *= k;
		}
		if (b.impact > 0.4 && b.impactCooldown <= 0) {
			b.impactCooldown = 0.07;
			this.onImpact?.(b, b.impact, b.impactMaterial);
			if (b.impact * breakScale(b.impactMaterial) > b.breakSpeed) {
				this.onBreak?.(b);
				if (!b.alive) return;
			}
		}
		if (b.y < -2) { b.y = 0.3; b.vx = b.vy = b.vz = 0; }
		const spin2 = (b.wx * b.wx + b.wy * b.wy + b.wz * b.wz) * b.radius * b.radius;
		const speed2 = b.vx * b.vx + b.vy * b.vy + b.vz * b.vz;
		const calm = b.awakeFor > 6 ? 16 : 1;
		if (b.touching && speed2 < SLEEP_SPEED2 * calm && spin2 < SLEEP_SPEED2 * calm) {
			b.still += h;
			if (b.still > SLEEP_TIME) {
				b.awake = false;
				this.awakeCount--;
				b.vx = b.vy = b.vz = b.wx = b.wy = b.wz = 0;
				b.savePrevious();
			}
		} else b.still = 0;
	}

	/** Air drag for loose paper: strong across the sheet, weak along it, and lift that makes it sway. */
	private flutter(b: Body, h: number): void {
		const r = b.r;
		const nx = r[1]!, ny = r[4]!, nz = r[7]!;
		const vn = b.vx * nx + b.vy * ny + b.vz * nz;
		const speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
		const dvn = vn * (1 - Math.exp(-7.5 * speed * h));
		b.vx -= nx * dvn; b.vy -= ny * dvn; b.vz -= nz * dvn;
		const along = Math.exp(-2.4 * speed * h);
		b.vx *= along; b.vy *= along; b.vz *= along;
		const w = Math.exp(-3.2 * h);
		b.wx *= w; b.wy *= w; b.wz *= w;
		if (speed > 0.15) {
			// The centre of pressure moves to the leading edge and turns the sheet broadside.
			const k = 26 * h * vn;
			b.wx += (b.vy * nz - b.vz * ny) * k;
			b.wy += (b.vz * nx - b.vx * nz) * k;
			b.wz += (b.vx * ny - b.vy * nx) * k;
		}
		// A page is too soft to stand or lean: a tilted one folds down, and its foot slides until it lies flat.
		const tilted = Math.abs(ny) < 0.94;
		b.grip = tilted ? 0.1 : 1;
		if (tilted && b.touching && speed < 0.4) {
			const k = (ny < 0 ? -12 : 12) * h;
			b.wx -= nz * k; b.wz += nx * k;
		}
	}

	private collideStatics(b: Body, h: number): void {
		const r = b.r;
		const pts = b.points;
		const reach = b.radius + 0.01 + MAX_SPEED * h * 0.2;
		const n = pts.length + (b.shape === "cylinder" ? 6 : 0);
		const nearFloor = b.y - b.radius < 0.12;
		const floorMat = nearFloor ? this.floorAt(b.x, b.z) : "carpet";
		// Candidate statics for this body.
		const id = ++this.stampId;
		const cand = this.candidates;
		cand.length = 0;
		for (let cx = Math.floor(b.x - reach); cx <= Math.floor(b.x + reach); cx++) {
			for (let cz = Math.floor(b.z - reach); cz <= Math.floor(b.z + reach); cz++) {
				const list = this.grid.get(cx * 8192 + cz);
				if (!list) continue;
				for (const si of list) {
					if (this.stamp[si] === id) continue;
					this.stamp[si] = id;
					const s = this.statics[si]!;
					if (b.x + reach < s.minX || b.x - reach > s.maxX || b.y + reach < s.minY || b.y - reach > s.maxY || b.z + reach < s.minZ || b.z - reach > s.maxZ) continue;
					cand.push(s);
				}
			}
		}
		if (!nearFloor && cand.length === 0) return;
		for (let i = 0; i < n; i += 3) {
			let ax: number, ay: number, az: number;
			if (i < pts.length) {
				const lx = pts[i]!, ly = pts[i + 1]!, lz = pts[i + 2]!;
				ax = r[0]! * lx + r[1]! * ly + r[2]! * lz;
				ay = r[3]! * lx + r[4]! * ly + r[5]! * lz;
				az = r[6]! * lx + r[7]! * ly + r[8]! * lz;
			} else {
				// Exact lowest rim point, so a cylinder rolls round and not as an octagon.
				const s = i === pts.length ? 1 : -1;
				const ux = r[1]!, uy = r[4]!, uz = r[7]!;
				let dx = ux * uy, dy = uy * uy - 1, dz = uz * uy;
				const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
				if (l < 0.05) continue;
				dx *= b.hx / l; dy *= b.hx / l; dz *= b.hx / l;
				ax = dx + ux * s * b.hy; ay = dy + uy * s * b.hy; az = dz + uz * s * b.hy;
			}
			const px = b.x + ax, py0 = b.y + ay - b.skin, pz = b.z + az;
			const vx = b.vx + b.wy * az - b.wz * ay;
			const vy = b.vy + b.wz * ax - b.wx * az;
			const vz = b.vz + b.wx * ay - b.wy * ax;
			if (nearFloor && py0 < 0.004 - Math.min(0, vy) * h) this.addContact(b, null, ax, ay, az, 0, 1, 0, py0, vy, h, floorMat);
			for (let c = 0; c < cand.length; c++) {
				const s = cand[c]!;
				let py = py0;
				let sep: number, nx = 0, ny = 0, nz = 0;
				const cy = (s.minY + s.maxY) / 2, hy = (s.maxY - s.minY) / 2;
				let dy = Math.abs(py - cy) - hy;
				const mx = (s.minX + s.maxX) / 2, mz = (s.minZ + s.maxZ) / 2;
				if (s.round) {
					const rx = px - mx, rz = pz - mz;
					const d = Math.sqrt(rx * rx + rz * rz) || 1e-6;
					const dr = d - (s.maxX - s.minX) / 2;
					if (dy > dr || (dr < 0 && dy > -0.02)) { sep = dy; ny = py > cy ? 1 : -1; } else { sep = dr; nx = rx / d; nz = rz / d; }
					if (sep > 0 && ny !== 0 && dr > 0) continue;
				} else {
					let dx = Math.abs(px - mx) - (s.maxX - s.minX) / 2;
					let dz = Math.abs(pz - mz) - (s.maxZ - s.minZ) / 2;
					if (dx < 0 && dy < 0 && dz < 0) {
						// Inside: leave by a face that the body's centre is still in front of, never through a thin slab.
						const fx = b.x < s.minX || b.x > s.maxX, fy = b.y < s.minY || b.y > s.maxY, fz = b.z < s.minZ || b.z > s.maxZ;
						if (fy && !(fx && dx > dy) && !(fz && dz > dy)) {
							const up = b.y > cy;
							dx = -1e9; dz = -1e9;
							dy = up ? py - s.maxY : s.minY - py;
							py = up ? Math.max(py, cy + 1e-9) : Math.min(py, cy - 1e-9);
						} else if (fx && !(fz && dz > dx)) { dy = -1e9; dz = -1e9; }
						else if (fz) { dy = -1e9; dx = -1e9; }
					}
					if (dy >= dx && dy >= dz) { sep = dy; ny = py > cy ? 1 : -1; }
					else if (dx >= dz) { sep = dx; nx = px > mx ? 1 : -1; }
					else { sep = dz; nz = pz > mz ? 1 : -1; }
					if (sep > 0) {
						// Does the point really meet the face, or does it pass beside the edge?
						const vn = vx * nx + vy * ny + vz * nz;
						if (sep > 0.003 - Math.min(0, vn) * h) continue;
						const t = vn < -1e-6 ? Math.min(h, sep / -vn) : 0;
						if (nx === 0 && Math.abs(px + vx * t - mx) > (s.maxX - s.minX) / 2) continue;
						if (ny === 0 && Math.abs(py + vy * t - cy) > hy) continue;
						if (nz === 0 && Math.abs(pz + vz * t - mz) > (s.maxZ - s.minZ) / 2) continue;
					}
				}
				const vn = vx * nx + vy * ny + vz * nz;
				if (sep > 0.003 - Math.min(0, vn) * h) continue;
				this.addContact(b, null, ax, ay, az, nx, ny, nz, sep, vn, h, s.material);
			}
		}
	}
	private readonly candidates: StaticShape[] = [];

	private collideBodies(a: Body, h: number): void {
		const bodies = this.bodies;
		for (let i = 0; i < bodies.length; i++) {
			const b = bodies[i]!;
			if (b === a || !b.alive || b.shape === "sheet") continue;
			const reach = a.radius + b.radius + 0.01;
			const dx = b.x - a.x;
			if (dx > reach || dx < -reach) continue;
			const dz = b.z - a.z;
			if (dz > reach || dz < -reach) continue;
			const dy = b.y - a.y;
			if (dx * dx + dy * dy + dz * dz > reach * reach) continue;
			// Points of a against the box of b. When both are awake, b runs its own pass against a.
			this.pointsVsBox(a, b, h, false);
			if (!b.awake && a.shape !== "sheet") this.pointsVsBox(b, a, h, true);
		}
	}

	/** `flip`: p is the sleeping body; contacts must still move only the awake one. */
	private pointsVsBox(p: Body, box: Body, h: number, flip: boolean): void {
		const r = p.r, q = box.r;
		const pts = p.points;
		for (let i = 0; i < pts.length; i += 3) {
			const lx = pts[i]!, ly = pts[i + 1]!, lz = pts[i + 2]!;
			const ax = r[0]! * lx + r[1]! * ly + r[2]! * lz;
			const ay = r[3]! * lx + r[4]! * ly + r[5]! * lz;
			const az = r[6]! * lx + r[7]! * ly + r[8]! * lz;
			const bx = p.x + ax - box.x, by = p.y + ay - box.y, bz = p.z + az - box.z;
			const ux = q[0]! * bx + q[3]! * by + q[6]! * bz;
			const uy = q[1]! * bx + q[4]! * by + q[7]! * bz;
			const uz = q[2]! * bx + q[5]! * by + q[8]! * bz;
			const dy = Math.abs(uy) - box.hy;
			if (dy > 0.02) continue;
			let sep: number, mx = 0, my = 0, mz = 0;
			if (box.shape === "cylinder") {
				const d = Math.sqrt(ux * ux + uz * uz) || 1e-6;
				const dr = d - box.hx;
				if (dr > 0.02) continue;
				if (dy > dr) { sep = dy; my = uy > 0 ? 1 : -1; if (dr > 0) continue; } else { sep = dr; mx = ux / d; mz = uz / d; if (dy > 0) continue; }
			} else {
				const dx = Math.abs(ux) - box.hx, dz = Math.abs(uz) - box.hz;
				if (dx > 0.02 || dz > 0.02) continue;
				// A small ledge around the top face: boxes of equal size meet edge to edge.
				if (dy >= dx - 0.012 && dy >= dz - 0.012) { sep = dy; my = uy > 0 ? 1 : -1; if (dx > 0.012 || dz > 0.012) continue; }
				else if (dx >= dz) { sep = dx; mx = ux > 0 ? 1 : -1; if (dy > 0 || dz > 0) continue; }
				else { sep = dz; mz = uz > 0 ? 1 : -1; if (dy > 0 || dx > 0) continue; }
			}
			const nx = q[0]! * mx + q[1]! * my + q[2]! * mz;
			const ny = q[3]! * mx + q[4]! * my + q[5]! * mz;
			const nz = q[6]! * mx + q[7]! * my + q[8]! * mz;
			const rvx = p.vx + p.wy * az - p.wz * ay - (box.vx + box.wy * bz - box.wz * by);
			const rvy = p.vy + p.wz * ax - p.wx * az - (box.vy + box.wz * bx - box.wx * bz);
			const rvz = p.vz + p.wx * ay - p.wy * ax - (box.vz + box.wx * by - box.wy * bx);
			const vn = rvx * nx + rvy * ny + rvz * nz;
			if (sep > 0.003 - Math.min(0, vn) * h) continue;
			const sleeper = flip ? p : box;
			if (!sleeper.awake && vn < -0.12 && (flip ? box : p).shape !== "sheet") this.wake(sleeper);
			const mat: SurfaceMaterial = box.type === "bin" || box.type === "stool" ? "metal" : "plastic";
			if (flip && !p.awake) this.addContact(box, null, bx, by, bz, -nx, -ny, -nz, sep, vn, h, mat);
			else {
				// Sheets never carry weight: they ride on other props, but do not push them.
				const c = this.addContact(p, box.awake && p.shape !== "sheet" ? box : null, ax, ay, az, nx, ny, nz, sep, vn, h, mat, box);
				c.bx = bx; c.by = by; c.bz = bz;
				if (c.b) {
					c.mn = 1 / (1 / c.mn + box.invEffective(bx, by, bz, nx, ny, nz));
					c.mt = 1 / (1 / c.mt + box.invEffective(bx, by, bz, c.tx, c.ty, c.tz));
					c.mu = 1 / (1 / c.mu + box.invEffective(bx, by, bz, c.ux, c.uy, c.uz));
				}
			}
		}
	}

	private addContact(a: Body, b: Body | null, ax: number, ay: number, az: number, nx: number, ny: number, nz: number, sep: number, vn: number, h: number, mat: SurfaceMaterial, other: Body | null = null): Contact {
		let c = this.contacts[this.contactCount];
		if (!c) { c = newContact(); this.contacts.push(c); }
		this.contactCount++;
		c.a = a; c.b = b;
		c.ax = ax; c.ay = ay; c.az = az;
		c.nx = nx; c.ny = ny; c.nz = nz;
		if (Math.abs(ny) > 0.7) { const l = 1 / Math.sqrt(ny * ny + nx * nx); c.tx = ny * l; c.ty = -nx * l; c.tz = 0; }
		else { const l = 1 / Math.sqrt(nx * nx + nz * nz); c.tx = nz * l; c.ty = 0; c.tz = -nx * l; }
		c.ux = ny * c.tz - nz * c.ty; c.uy = nz * c.tx - nx * c.tz; c.uz = nx * c.ty - ny * c.tx;
		c.mn = 1 / a.invEffective(ax, ay, az, nx, ny, nz);
		c.mt = 1 / a.invEffective(ax, ay, az, c.tx, c.ty, c.tz);
		c.mu = 1 / a.invEffective(ax, ay, az, c.ux, c.uy, c.uz);
		c.jn = c.jt = c.ju = 0;
		c.friction = Math.sqrt(a.friction * (other ? other.friction : FLOOR_FRICTION[mat])) * Math.min(a.grip, other ? other.grip : 1);
		const hitsNow = sep + vn * h <= 0;
		if (hitsNow && vn < -0.35) c.target = -a.restitution * SOFTNESS[mat] * vn;
		else c.target = sep > 0 ? -sep / h : Math.min(1.2, (0.22 * Math.max(0, -sep - SLOP)) / h);
		if (hitsNow || sep < 0.003) {
			a.touching = true;
			if (b) b.touching = true;
			if (-vn > a.impact) { a.impact = -vn; a.impactMaterial = mat; }
			if (b && -vn > b.impact) { b.impact = -vn; b.impactMaterial = mat; }
		}
		return c;
	}

	private solve(c: Contact): void {
		const { a, b, ax, ay, az, nx, ny, nz } = c;
		let vx = a.vx + a.wy * az - a.wz * ay;
		let vy = a.vy + a.wz * ax - a.wx * az;
		let vz = a.vz + a.wx * ay - a.wy * ax;
		if (b) {
			vx -= b.vx + b.wy * c.bz - b.wz * c.by;
			vy -= b.vy + b.wz * c.bx - b.wx * c.bz;
			vz -= b.vz + b.wx * c.by - b.wy * c.bx;
		}
		const old = c.jn;
		c.jn = Math.max(0, old + (c.target - (vx * nx + vy * ny + vz * nz)) * c.mn);
		const dn = c.jn - old;
		const lim = c.friction * c.jn;
		const ot = c.jt, ou = c.ju;
		c.jt = Math.max(-lim, Math.min(lim, ot - (vx * c.tx + vy * c.ty + vz * c.tz) * c.mt));
		c.ju = Math.max(-lim, Math.min(lim, ou - (vx * c.ux + vy * c.uy + vz * c.uz) * c.mu));
		const dt = c.jt - ot, du = c.ju - ou;
		const jx = nx * dn + c.tx * dt + c.ux * du;
		const jy = ny * dn + c.ty * dt + c.uy * du;
		const jz = nz * dn + c.tz * dt + c.uz * du;
		a.push(jx, jy, jz, ay * jz - az * jy, az * jx - ax * jz, ax * jy - ay * jx, 1);
		if (b) b.push(jx, jy, jz, c.by * jz - c.bz * jy, c.bz * jx - c.bx * jz, c.bx * jy - c.by * jx, -1);
	}

	/** Nearest surface or body along a unit ray. `inflate` thickens bodies only. */
	raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number, inflate = 0, staticsOnly = false): RayHit | null {
		let best = maxDist, nx = 0, ny = 0, nz = 0, material: SurfaceMaterial = "carpet";
		let body: Body | null = null, hit = false;
		if (dy < -1e-6 && -oy / dy < best && oy > 0) {
			best = -oy / dy; ny = 1; hit = true;
			material = this.floorAt(ox + dx * best, oz + dz * best);
		}
		const slab = [0, 0, 0, 0] as [number, number, number, number];
		for (const s of this.statics) {
			if (!rayBox(ox - (s.minX + s.maxX) / 2, oy - (s.minY + s.maxY) / 2, oz - (s.minZ + s.maxZ) / 2, dx, dy, dz, (s.maxX - s.minX) / 2, (s.maxY - s.minY) / 2, (s.maxZ - s.minZ) / 2, slab) || slab[0] >= best) continue;
			best = slab[0]; [, nx, ny, nz] = slab; material = s.material; hit = true;
		}
		if (!staticsOnly) for (const b of this.bodies) {
			if (!b.alive) continue;
			const cx = ox - b.x, cy = oy - b.y, cz = oz - b.z;
			const along = -(cx * dx + cy * dy + cz * dz);
			const rr = b.radius + inflate;
			if (along < -rr || along - rr > best || cx * cx + cy * cy + cz * cz - along * along > rr * rr) continue;
			const r = b.r;
			if (!rayBox(
				r[0]! * cx + r[3]! * cy + r[6]! * cz, r[1]! * cx + r[4]! * cy + r[7]! * cz, r[2]! * cx + r[5]! * cy + r[8]! * cz,
				r[0]! * dx + r[3]! * dy + r[6]! * dz, r[1]! * dx + r[4]! * dy + r[7]! * dz, r[2]! * dx + r[5]! * dy + r[8]! * dz,
				b.hx + inflate, b.hy + inflate, (b.shape === "cylinder" ? b.hx : b.hz) + inflate, slab,
			) || slab[0] >= best) continue;
			best = slab[0]; hit = true; body = b; material = "plastic";
			nx = r[0]! * slab[1] + r[1]! * slab[2] + r[2]! * slab[3];
			ny = r[3]! * slab[1] + r[4]! * slab[2] + r[5]! * slab[3];
			nz = r[6]! * slab[1] + r[7]! * slab[2] + r[8]! * slab[3];
		}
		if (!hit) return null;
		return { x: ox + dx * best, y: oy + dy * best, z: oz + dz * best, nx, ny, nz, dist: best, material, body };
	}
}

/** Mugs survive a fall on soft carpet a little better than one on stone. */
function breakScale(m: SurfaceMaterial): number {
	return m === "carpet" || m === "fabric" ? 0.88 : 1;
}

/** Ray against an origin-centred box; writes [t, nx, ny, nz]. A ray that starts inside does not hit. */
function rayBox(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, hx: number, hy: number, hz: number, out: [number, number, number, number]): boolean {
	let t0 = -Infinity, t1 = Infinity, axis = 0, sign = 0;
	const o = [ox, oy, oz], d = [dx, dy, dz], e = [hx, hy, hz];
	for (let i = 0; i < 3; i++) {
		if (Math.abs(d[i]!) < 1e-9) { if (Math.abs(o[i]!) > e[i]!) return false; continue; }
		const inv = 1 / d[i]!;
		const near = (-Math.sign(inv) * e[i]! - o[i]!) * inv;
		const far = (Math.sign(inv) * e[i]! - o[i]!) * inv;
		if (near > t0) { t0 = near; axis = i; sign = -Math.sign(inv); }
		if (far < t1) t1 = far;
	}
	if (t0 > t1 || t0 < 0) return false;
	out[0] = t0;
	out[1] = axis === 0 ? sign : 0; out[2] = axis === 1 ? sign : 0; out[3] = axis === 2 ? sign : 0;
	return true;
}
