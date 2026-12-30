/**
 * Keeps the frame rate by changing effects, never the resolution.
 *
 * The browser does not tell how much GPU time is left; a frame that is ready early still waits for the display.
 * So the governor tries: after a calm period it goes one step up, and it goes back when frames get longer.
 * Each failed try doubles the wait before the next one. A step down that does not help is undone, because then
 * the GPU is not the cause (other programs, a busy main thread).
 */

/** Bits of `OfficeEngine.applyQuality`, from best to cheapest. */
export const QUALITY_STEPS = [
	8192, // 4x multisampling
	0, // the reference look: 2x multisampling and every effect
	2, // no traced reflections
	2 | 1, // no contact shadows
	2 | 1 | 8, // no ambient occlusion
	2 | 1 | 8 | 512, // no multisampling
] as const;
export const REFERENCE_STEP = 1;

const WINDOW = 90;
/** Frames ignored after a change: new buffers and shaders make them long. */
const SETTLE = 20;
/** Shorter than this is good enough on every display (60 Hz with tolerance). */
const GOOD_MS = 17.6;

export class QualityGovernor {
	step: number = REFERENCE_STEP;
	private readonly times: number[] = [];
	private skip = SETTLE;
	/** The shortest steady frame seen: the refresh interval of the display. */
	private best = Infinity;
	private calmMs = 0;
	private upWaitMs = 8000;
	private downWaitMs = 0;
	private trial: { from: number; median: number } | null = null;

	/** Call once per drawn frame with the real time since the last one. Returns the new bits when they change. */
	sample(ms: number): number | null {
		// A long gap is a hidden tab or a loading step, not a slow frame.
		if (ms > 250) {
			this.times.length = 0;
			this.skip = SETTLE;
			return null;
		}
		this.downWaitMs -= ms;
		if (this.skip > 0) { this.skip--; return null; }
		this.times.push(ms);
		if (this.times.length < WINDOW) return null;
		const sorted = this.times.splice(0).sort((a, b) => a - b);
		const median = sorted[WINDOW >> 1]!, slow = sorted[Math.floor(WINDOW * 0.9)]!, span = median * WINDOW;
		this.best = Math.min(this.best, sorted[Math.floor(WINDOW * 0.2)]!);
		const steady = slow <= Math.max(this.best * 1.25, 1000 / 144) && median <= GOOD_MS;

		const trial = this.trial;
		if (trial && this.step < trial.from) {
			this.trial = null;
			if (!steady) {
				// The better look costs frames.
				this.upWaitMs = Math.min(this.upWaitMs * 2, 300_000);
				this.calmMs = 0;
				return this.go(trial.from);
			}
		}
		if (steady) {
			this.trial = null;
			this.calmMs += span;
			if (this.step > 0 && this.calmMs >= this.upWaitMs) {
				this.calmMs = 0;
				this.trial = { from: this.step, median };
				return this.go(this.step - 1);
			}
			return null;
		}
		this.calmMs = 0;
		if (median <= GOOD_MS) { this.trial = null; return null; }
		if (this.downWaitMs > 0) return null;
		// Too slow. A frame waits for the next refresh of the display, so one step can look useless while two steps help:
		// go on to the end, and return to the last step that helped if nothing below it does.
		if (!this.trial || median <= this.trial.median * 0.93) this.trial = { from: this.step, median };
		if (this.step < QUALITY_STEPS.length - 1) return this.go(this.step + 1);
		const back = this.trial.from;
		this.trial = null;
		this.downWaitMs = 60_000;
		return back === this.step ? null : this.go(back);
	}

	private go(step: number): number {
		this.step = step;
		this.skip = SETTLE;
		return QUALITY_STEPS[step]!;
	}
}
