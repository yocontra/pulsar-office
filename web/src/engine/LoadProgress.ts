export type LoadPhase = "boot" | "assets" | "world" | "gi" | "warmup";

export interface LoadProgressEvent {
	pct: number;
	label: string;
	detail?: string;
	phase: LoadPhase;
}

export interface AssetProgressItem {
	id: string;
	weightKb: number;
	label: string;
}

export interface AssetProgressSnapshot {
	fraction: number;
	label: string;
	detail: string;
	completed: number;
	total: number;
	loadedKb: number;
	totalKb: number;
}

type PhaseRange = readonly [start: number, end: number];

const GI_RANGES: Record<LoadPhase, PhaseRange> = {
	boot: [0, 4],
	assets: [4, 56],
	world: [56, 72],
	gi: [72, 94],
	warmup: [94, 100],
};

const FALLBACK_RANGES: Record<LoadPhase, PhaseRange> = {
	boot: [0, 5],
	assets: [5, 72],
	world: [72, 95],
	gi: [95, 95],
	warmup: [95, 100],
};

export function phaseRanges(withGi: boolean): Record<LoadPhase, PhaseRange> {
	return withGi ? GI_RANGES : FALLBACK_RANGES;
}

export class LoadTracker {
	private readonly ranges: Record<LoadPhase, PhaseRange>;
	private readonly onEmit: (ev: LoadProgressEvent) => void;
	private lastPct = 0;
	private emittedPct = -1;
	private emittedLabel = "";
	private emittedDetail: string | undefined;

	constructor(withGi: boolean, onEmit: (ev: LoadProgressEvent) => void) {
		this.ranges = phaseRanges(withGi);
		this.onEmit = onEmit;
	}

	setPhase(phase: LoadPhase, fraction: number, label: string, detail?: string): void {
		const [start, end] = this.ranges[phase];
		const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
		const mapped = start + (end - start) * clamped;
		const rounded = Math.round(Math.max(this.lastPct, mapped) * 10) / 10;
		this.lastPct = Math.min(100, rounded);
		const changed =
			this.lastPct >= 100 ||
			this.lastPct - this.emittedPct >= 0.2 ||
			label !== this.emittedLabel ||
			detail !== this.emittedDetail;
		if (!changed) return;
		this.emittedPct = this.lastPct;
		this.emittedLabel = label;
		this.emittedDetail = detail;
		this.onEmit({
			pct: this.lastPct,
			label,
			...(detail !== undefined ? { detail } : {}),
			phase,
		});
	}

	complete(): void {
		this.lastPct = 100;
		this.emittedPct = 100;
		this.emittedLabel = "Ready";
		this.emittedDetail = "";
		this.onEmit({ pct: 100, label: "Ready", detail: "", phase: "warmup" });
	}
}

interface ItemState {
	weightKb: number;
	label: string;
	fraction: number;
	done: boolean;
}

function formatMb(kb: number): string {
	return (kb / 1024).toFixed(1);
}

export class AssetProgressTracker {
	private readonly items = new Map<string, ItemState>();
	private readonly onUpdate: (snap: AssetProgressSnapshot) => void;
	private readonly totalKb: number;
	private readonly total: number;
	private completed = 0;
	private activeLabel = "Loading assets";
	private lastEmittedFraction = -1;
	private lastEmittedLabel = "";
	private lastEmittedCompleted = -1;

	constructor(items: readonly AssetProgressItem[], onUpdate: (snap: AssetProgressSnapshot) => void) {
		this.onUpdate = onUpdate;
		let sum = 0;
		for (const item of items) {
			const weightKb = Math.max(1, item.weightKb);
			this.items.set(item.id, {
				weightKb,
				label: item.label,
				fraction: 0,
				done: false,
			});
			sum += weightKb;
		}
		this.totalKb = Math.max(1, sum);
		this.total = this.items.size;
		if (items[0]) this.activeLabel = items[0].label;
	}

	progress(id: string, fraction: number, labelOverride?: string): void {
		const item = this.items.get(id);
		if (!item || item.done) return;
		const clamped = Math.max(0, Math.min(0.99, Number.isFinite(fraction) ? fraction : 0));
		if (clamped < item.fraction) return;
		item.fraction = clamped;
		if (labelOverride) this.activeLabel = labelOverride;
		else if (clamped > 0) this.activeLabel = item.label;
		this.emit(false);
	}

	done(id: string, labelOverride?: string): void {
		const item = this.items.get(id);
		if (!item || item.done) return;
		item.fraction = 1;
		item.done = true;
		this.completed++;
		this.activeLabel = labelOverride ?? item.label;
		this.emit(true);
	}

	private emit(force: boolean): void {
		let loadedKb = 0;
		for (const item of this.items.values()) {
			loadedKb += item.weightKb * item.fraction;
		}
		const fraction = Math.max(0, Math.min(1, loadedKb / this.totalKb));
		const changed =
			force ||
			this.completed !== this.lastEmittedCompleted ||
			fraction - this.lastEmittedFraction >= 0.004 ||
			this.activeLabel !== this.lastEmittedLabel;
		if (!changed) return;
		this.lastEmittedFraction = fraction;
		this.lastEmittedLabel = this.activeLabel;
		this.lastEmittedCompleted = this.completed;
		const detail = `${this.completed} / ${this.total} items · ${formatMb(loadedKb)} / ${formatMb(this.totalKb)} MB`;
		this.onUpdate({
			fraction,
			label: this.activeLabel,
			detail,
			completed: this.completed,
			total: this.total,
			loadedKb,
			totalKb: this.totalKb,
		});
	}
}
