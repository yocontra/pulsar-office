import type { GiPanel, GiScene } from "./GiScene.ts";

export type PowerEvent =
	| { type: "tube-fail"; x: number; y: number; z: number }
	| { type: "relay"; x: number; y: number; z: number; on: boolean }
	| { type: "power-down" }
	| { type: "power-up" };

interface Tube {
	panel: GiPanel;
	broken: boolean;
	level: number;
	target: number;
	/** Remaining strike or death flickers: seconds until each change, and the level it changes to. */
	script: Array<{ at: number; level: number }>;
	clock: number;
}

/** Small deterministic generator, so a replayed blackout looks the same on every client. */
const rng = (seed: number) => () => {
	seed = (seed + 0x6d2b79f5) | 0;
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/**
 * The electrical life of the floor. Each ceiling panel is a tube that can break, flicker and re-strike,
 * and each zone sits on a breaker. It only decides how bright each light is; the path tracer does the rest.
 */
export class PowerGrid {
	private tubes = new Map<string, Tube>();
	private emergency: string[] = [];
	/** Broken tubes survive a floor rebuild when the panel still exists. */
	private broken = new Set<string>();
	private brokenBefore = new Set<string>();
	private queue: Array<{ at: number; run: () => void }> = [];
	private time = 0;
	private nextTick = 25;
	private rand = rng(7919);
	private powered = true;
	/** True from the lever until the last lamp of the sweep has settled. */
	private sweep = false;
	private readonly setLevel: (lightId: string, level: number) => void;
	private readonly emit: (e: PowerEvent) => void;

	constructor(setLevel: (lightId: string, level: number) => void, emit: (e: PowerEvent) => void) {
		this.setLevel = setLevel;
		this.emit = emit;
	}

	/** Share of working light around a point, 0 to 1. Drives eye adaptation. */
	lightLevelAt(x: number, z: number): number {
		let sum = 0;
		let max = 0;
		for (const t of this.tubes.values()) {
			const d2 = (t.panel.x - x) ** 2 + (t.panel.z - z) ** 2;
			if (d2 > 64) continue;
			const w = 1 / (1.5 + d2);
			sum += t.level * w;
			max += w;
		}
		return max > 0 ? sum / max : 1;
	}

	get isPowered(): boolean {
		return this.powered;
	}

	get switching(): boolean {
		return this.sweep;
	}

	/** Live lamps for the quick light of a sweep. A lamp that broke before the sweep is not in the stored light either. */
	get lamps(): Array<{ x: number; z: number; zoneId: string; level: number }> {
		return [...this.tubes.values()].filter((t) => !t.broken || !this.brokenBefore.has(t.panel.lightId)).map((t) => ({ x: t.panel.x, z: t.panel.z, zoneId: t.panel.zoneId, level: t.level }));
	}

	setScene(scene: GiScene): void {
		this.queue = [];
		this.sweep = false;
		this.tubes.clear();
		this.emergency = scene.boxes.flatMap((b) => (b.lightId?.startsWith("emergency/") ? [b.lightId] : []));
		for (const panel of scene.panels) {
			const broken = this.broken.has(panel.lightId);
			const level = broken || !this.powered ? 0 : 1;
			this.tubes.set(panel.lightId, { panel, broken, level, target: level, script: [], clock: 0 });
			this.setLevel(panel.lightId, level);
		}
		for (const id of this.emergency) this.setLevel(id, this.powered ? 0 : 1);
	}

	/** Breaks the panel that a ray meets first. The caller passes the distance of any wall in between. */
	shoot(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number): GiPanel | null {
		if (dy <= 0.01) return null;
		let best: Tube | null = null;
		let bestT = maxDist;
		for (const t of this.tubes.values()) {
			const s = (t.panel.y - oy) / dy;
			if (s <= 0 || s >= bestT || t.broken) continue;
			if (Math.abs(ox + dx * s - t.panel.x) > t.panel.halfX || Math.abs(oz + dz * s - t.panel.z) > t.panel.halfZ) continue;
			best = t;
			bestT = s;
		}
		if (!best) return null;
		this.breakTube(best);
		return best.panel;
	}

	private breakTube(t: Tube): void {
		t.broken = true;
		this.broken.add(t.panel.lightId);
		t.target = 0;
		if (t.level > 0) {
			// The arc gutters for a moment before the gas is gone.
			t.clock = 0;
			t.script = [
				{ at: 0, level: 0.08 },
				{ at: 0.07, level: 0.7 },
				{ at: 0.12, level: 0.05 },
				{ at: 0.24, level: 0.35 },
				{ at: 0.3, level: 0 },
			];
		}
		this.emit({ type: "tube-fail", x: t.panel.x, y: t.panel.y, z: t.panel.z });
	}

	/** Cuts or restores power. Breakers trip outwards from the given point, one zone after another. */
	setPower(on: boolean, fromX = 0, fromZ = 0): void {
		if (on === this.powered) return;
		this.powered = on;
		this.queue = [];
		// The full light is stored when the power goes, so only lamps that break after that are missing from it.
		if (!on && !this.sweep) this.brokenBefore = new Set(this.broken);
		this.sweep = true;
		this.emit({ type: on ? "power-up" : "power-down" });
		// Group by breaker: a room is one circuit, the corridor has one for every two rows of panels.
		const circuits = new Map<string, Tube[]>();
		for (const t of this.tubes.values()) {
			const key = t.panel.zoneId === "corridor" ? `corridor/${Math.floor(t.panel.z / 4.4)}` : t.panel.zoneId;
			const list = circuits.get(key);
			if (list) list.push(t);
			else circuits.set(key, [t]);
		}
		const order = [...circuits.values()]
			.map((tubes) => {
				const x = tubes.reduce((a, t) => a + t.panel.x, 0) / tubes.length;
				const z = tubes.reduce((a, t) => a + t.panel.z, 0) / tubes.length;
				return { tubes, x, z, d: Math.hypot(x - fromX, z - fromZ) };
			})
			// Off runs from the far end towards the player. On runs from the player outwards.
			.sort((a, b) => (on ? a.d - b.d : b.d - a.d));
		const gap = Math.min(0.42, 4.2 / Math.max(1, order.length));
		order.forEach((c, i) => {
			this.queue.push({
				at: this.time + 0.35 + i * gap,
				run: () => {
					this.emit({ type: "relay", x: c.x, y: c.tubes[0]!.panel.y, z: c.z, on });
					for (const t of c.tubes) {
						t.target = on && !t.broken ? 1 : 0;
						t.clock = 0;
						t.script = on && !t.broken ? this.strike() : [{ at: 0, level: 0 }];
					}
				},
			});
		});
		const end = this.time + 0.35 + order.length * gap;
		this.queue.push({
			at: on ? this.time + 0.2 : end + 0.45,
			run: () => {
				for (const id of this.emergency) this.setLevel(id, on ? 0 : 1);
			},
		});
	}

	/** A cold fluorescent tube: a few failed strikes, then it holds. */
	private strike(): Tube["script"] {
		const s: Tube["script"] = [];
		let at = this.rand() * 0.5;
		const tries = 1 + Math.floor(this.rand() * 3);
		for (let i = 0; i < tries; i++) {
			s.push({ at, level: 0.25 + this.rand() * 0.45 }, { at: at + 0.04 + this.rand() * 0.05, level: 0.02 });
			at += 0.12 + this.rand() * 0.22;
		}
		s.push({ at, level: 0.82 }, { at: at + 0.5, level: 1 });
		return s;
	}

	update(dt: number, px: number, pz: number): void {
		this.time += dt;
		for (let i = this.queue.length - 1; i >= 0; i--) {
			if (this.queue[i]!.at <= this.time) this.queue.splice(i, 1)[0]!.run();
		}
		// Old wiring: now and then one tube near the player stutters and recovers.
		this.nextTick -= dt;
		if (this.nextTick <= 0 && !this.sweep) {
			this.nextTick = 35 + this.rand() * 50;
			const near = [...this.tubes.values()].filter((t) => t.level === 1 && !t.script.length && Math.hypot(t.panel.x - px, t.panel.z - pz) < 9);
			const t = near[Math.floor(this.rand() * near.length)];
			if (t) {
				t.clock = 0;
				t.script = [{ at: 0, level: 0.3 }, { at: 0.05, level: 1 }, { at: 0.21, level: 0.15 }, { at: 0.29, level: 0.9 }, { at: 0.5, level: 1 }];
			}
		}
		for (const t of this.tubes.values()) {
			if (!t.script.length) continue;
			t.clock += dt;
			while (t.script[0] && t.script[0].at <= t.clock) t.level = t.script.shift()!.level;
			this.setLevel(t.panel.lightId, t.level);
		}
		if (this.sweep && !this.queue.length && ![...this.tubes.values()].some((t) => t.script.length)) this.sweep = false;
	}
}
