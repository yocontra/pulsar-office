/** Frame-rate independent motion helpers: every step is the exact solution, so dt can be split in any way. */

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smooth01 = (t: number): number => { const u = clamp(t, 0, 1); return u * u * (3 - 2 * u); };

/** Move x to target with the given rate (1/s). */
export const damp = (x: number, target: number, rate: number, dt: number): number => target + (x - target) * Math.exp(-rate * dt);

/** Damped harmonic oscillator, stepped with its closed-form solution. */
export class Spring {
	x = 0;
	v = 0;
	readonly omega: number;
	readonly zeta: number;

	constructor(omega: number, zeta = 1) {
		this.omega = omega;
		this.zeta = zeta;
	}

	step(target: number, dt: number): number {
		const w = this.omega, z = this.zeta;
		const y = this.x - target, v = this.v;
		if (z >= 1) {
			const e = Math.exp(-w * dt), c = v + w * y;
			this.x = target + (y + c * dt) * e;
			this.v = (v - c * w * dt) * e;
		} else {
			const wd = w * Math.sqrt(1 - z * z), e = Math.exp(-z * w * dt);
			const c = Math.cos(wd * dt), s = Math.sin(wd * dt), b = (v + z * w * y) / wd;
			this.x = target + e * (y * c + b * s);
			this.v = e * (v * c - (z * w * b + wd * y) * s);
		}
		return this.x;
	}

	/** Velocity kick whose peak displacement is about `peak` (critical damping peaks at v/(e*omega)). */
	kick(peak: number): void {
		this.v += peak * Math.E * this.omega * (this.zeta >= 1 ? 1 : 0.62 + 0.38 * this.zeta);
	}

	reset(x = 0): void { this.x = x; this.v = 0; }
}
