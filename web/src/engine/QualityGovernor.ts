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
	8, // no screen ambient occlusion: the traced light and the contact shadows stay
	8 | 512, // no multisampling; the SMAA pass stays
	8 | 512 | 2, // no traced reflections
	8 | 512 | 2 | 1, // no contact shadows
] as const;
export const REFERENCE_STEP = 1;
/** A game starts here: even frames come first, and more effects follow only where the machine has time for them. */
export const START_STEP = 3;

const WINDOW = 48;
/** Frames ignored after a change: new buffers and shaders make them long. */
const SETTLE = 12;
/** Good enough on a 60 Hz display. A faster display asks for more: see `goal`. */
const GOOD_MS = 17.6;

export class QualityGovernor {
	private readonly times: number[] = [];
	constructor(public step: number = REFERENCE_STEP) {}

	private skip = SETTLE;
	/** The shortest steady frame seen: the refresh interval of the display. */
	private best = Infinity;
	private calmMs = 0;
	private upWaitMs = 25_000;
	/** Windows in a row that were too slow. */
	private late = 0;
	private downWaitMs = 0;
	private trial: { from: number; pace: number } | null = null;

	/** Call once per drawn frame with the real time since the last one. Returns the new bits when they change. */
	sample(ms: number, still = true): number | null {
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
		const slow = sorted[Math.floor(WINDOW * 0.9)]!;
		// The mean, not the median: on a 100 Hz display 10, 10, 20 ms has a good median and looks choppy. Two single stalls do not count.
		const pace = sorted.slice(0, WINDOW - 2).reduce((a, b) => a + b, 0) / (WINDOW - 2), span = pace * WINDOW;
		this.best = Math.min(this.best, sorted[Math.floor(WINDOW * 0.2)]!);
		// On a fast display the player sees the difference between 100 and 60 frames, so the goal follows its refresh rate.
		const goal = Math.min(GOOD_MS, Math.max(this.best * 1.12, 8));
		const steady = slow <= Math.max(this.best * 1.25, 1000 / 144) && pace <= goal;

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
			this.late = 0;
			this.calmMs += span;
			// A change of effects can cost one long frame. Nobody should feel that while they run.
			if (still && this.step > 0 && this.calmMs >= this.upWaitMs) {
				this.calmMs = 0;
				this.trial = { from: this.step, pace };
				return this.go(this.step - 1);
			}
			return null;
		}
		this.calmMs = 0;
		if (pace <= goal) { this.trial = null; this.late = 0; return null; }
		if (this.downWaitMs > 0 || ++this.late < 2) return null;
		this.late = 0;
		// Too slow. A frame waits for the next refresh of the display, so one step can look useless while two steps help:
		// go on to the end, and return to the last step that helped if nothing below it does.
		if (!this.trial || pace <= this.trial.pace * 0.93) this.trial = { from: this.step, pace };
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
