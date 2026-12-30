import type { FloorLayout } from "../FloorLayout.ts";

/**
 * What the body does this frame. PlayerController writes it, WeaponSystem reads it, so hands and
 * camera share one gait and one look velocity without extra plumbing through the engine.
 */
export interface PlayerMotion {
	/** Raw look velocity in rad/s. */
	yawRate: number;
	pitchRate: number;
	/** Velocity in the view frame: right and forward, m/s. */
	velRight: number;
	velForward: number;
	velUp: number;
	speed: number;
	/** Gait phase in steps: whole numbers are heel strikes. */
	step: number;
	/** 0 at rest, 1 at walking speed, 1.75 at a sprint. */
	gait: number;
	/** Heel strike spring, about -1..1. */
	strike: number;
	/** Knee compression in metres (negative is down). */
	dip: number;
	breath: number;
	exertion: number;
	sprinting: boolean;
	crouch: number;
	/** Metres to the nearest wall or furniture ahead of the hands. */
	wallDistance: number;
	/** 1, or a small factor when the user prefers reduced motion. */
	comfort: number;
	/** Metres that the body leans in to a stroke or to the weapon rack. Written by the weapons. */
	lunge: number;
	layout: FloorLayout | null;
}

export const playerMotion: PlayerMotion = {
	yawRate: 0, pitchRate: 0, velRight: 0, velForward: 0, velUp: 0, speed: 0, step: 0, gait: 0, strike: 0, dip: 0,
	breath: 0, exertion: 0, sprinting: false, crouch: 0, wallDistance: 9, comfort: 1, lunge: 0, layout: null,
};

const reducedQuery = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
export const motionComfort = (): number => (reducedQuery?.matches ? 0.12 : 1);
