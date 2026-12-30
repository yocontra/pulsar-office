import { clamp, damp, Spring } from "./math.ts";

export interface StepEvent { foot: "left" | "right"; speed: number; sprinting: boolean; crouching: boolean }

export interface HeadInput {
	dt: number;
	/** Distance covered on the floor this frame, metres. */
	travelled: number;
	speed: number;
	velRight: number;
	yawRate: number;
	sprinting: boolean;
	crouching: boolean;
	grounded: boolean;
	/** 1, or a small factor for reduced motion. */
	comfort: number;
}

/** Step length grows with speed: about 0.9 m at a stroll, 1.4 m at a brisk walk, 2.3 m at a sprint. */
export const stepLength = (speed: number): number => 0.5 + 0.25 * speed;

/** Distance of the point that the eyes hold steady while the head moves. */
const GAZE_DISTANCE = 4.5;

/** Head pose offsets from gait, breath, landings and turns. It never touches the look direction input. */
export class HeadMotion {
	/** Offsets in the view frame, metres and radians. */
	right = 0;
	up = 0;
	pitch = 0;
	yaw = 0;
	roll = 0;
	/** Gait phase in steps; each whole number is a heel strike, even ones are the left foot. */
	step = 0;
	gait = 0;
	exertion = 0;
	breath = 0;
	readonly strike = new Spring(30, 0.42);
	readonly knees = new Spring(12.5, 0.82);
	private readonly lean = new Spring(9, 1);
	private breathPhase = 0;
	private clock = 0;
	/** Idle life starts with the first input, so a placed camera stays exactly where it was put. */
	private awake = 0;
	private wakeTarget = 0;
	onStep?: (e: StepEvent) => void;

	wake(): void { this.wakeTarget = 1; }

	rest(): void {
		this.right = this.up = this.pitch = this.yaw = this.roll = 0;
		this.gait = this.awake = this.wakeTarget = 0;
		this.strike.reset(); this.knees.reset(); this.lean.reset();
	}

	/** Ease back to the plain eye position, for seated and terminal poses. */
	settle(dt: number): void {
		const k = Math.exp(-14 * dt);
		this.right *= k; this.up *= k; this.pitch *= k; this.yaw *= k; this.roll *= k;
		this.gait *= k;
		this.strike.reset(); this.knees.reset(); this.lean.reset();
	}

	/** Impact speed in m/s: the body keeps falling into the knees, then rises. */
	land(impact: number): void { this.knees.v -= clamp(impact * 0.8, 0.5, 3.6); }
	takeOff(): void { this.knees.v -= 0.7; }

	update(i: HeadInput): void {
		const { dt, speed, comfort } = i;
		this.clock += dt;
		this.awake = damp(this.awake, this.wakeTarget, 1.6, dt);
		const walking = i.grounded && speed > 0.25 && i.travelled > 0;
		if (walking) {
			if (this.gait < 0.02) this.step = Math.floor(this.step) + 0.45; // The first foot lands half a stride after the start.
			const before = Math.floor(this.step);
			this.step += i.travelled / stepLength(speed);
			for (let k = before + 1; k <= Math.floor(this.step); k++) {
				this.strike.v -= 32 + 18 * Math.min(1.8, speed / 3.4);
				this.onStep?.({ foot: k % 2 === 0 ? "left" : "right", speed, sprinting: i.sprinting, crouching: i.crouching });
			}
		}
		const gaitTarget = walking ? Math.min(1.6, speed / 3.4) : 0;
		this.gait = damp(this.gait, gaitTarget, gaitTarget > this.gait ? 9 : 11, dt);
		if (!walking && this.gait < 0.001) this.gait = 0;
		this.strike.step(0, dt);
		this.knees.step(0, dt);

		// Breath: slow at rest, fast and deep after a sprint.
		this.exertion = damp(this.exertion, i.sprinting ? 1 : 0, i.sprinting ? 0.22 : 0.13, dt);
		this.breathPhase += dt * Math.PI * 2 * (0.23 + 0.42 * this.exertion);
		this.breath = Math.sin(this.breathPhase) + 0.22 * Math.sin(this.breathPhase * 2 + 0.6);
		const idle = this.awake * comfort;
		const breathe = this.breath * (0.0022 + 0.0075 * this.exertion) * idle;
		// Balance sway: three unrelated slow periods, so it never repeats visibly.
		const t = this.clock;
		const swayX = (Math.sin(t * 0.61) + 0.6 * Math.sin(t * 1.37 + 1.1)) * 0.0024 * idle * (1 + this.exertion);
		const swayZ = (Math.sin(t * 0.47 + 2) + 0.5 * Math.sin(t * 1.13)) * 0.0011 * idle * (1 + this.exertion);

		// Lowest just after heel strike, highest over the straight leg; sideways at half that rate.
		const g = this.gait * comfort * (i.crouching ? 0.7 : 1);
		const ph = this.step * Math.PI * 2;
		const up = -Math.cos(ph - 0.5) * 0.0165 * g - Math.cos(2 * ph - 0.9) * 0.0032 * g;
		const side = Math.sin(this.step * Math.PI + 0.15) * 0.0125 * g;
		const strike = clamp(this.strike.x, -1.5, 1.5) * comfort;

		this.right = side + swayX;
		this.up = up + breathe + strike * 0.006 + clamp(this.knees.x, -0.2, 0.05) * (0.35 + 0.65 * comfort);
		// The vestibular reflex: turn the eyes against the head so that the gaze point holds still.
		const hold = this.right / GAZE_DISTANCE, holdUp = (up + breathe) / GAZE_DISTANCE;
		this.yaw = hold;
		this.pitch = -holdUp * 0.9 + strike * 0.0011 + this.knees.x * 0.16 * comfort + this.breath * 0.0014 * this.exertion * idle;
		const lean = this.lean.step(clamp(-i.velRight * 0.0026 + i.yawRate * speed * 0.0011, -0.026, 0.026), dt);
		this.roll = (lean + swayZ) * comfort - side * 0.24;
	}
}
