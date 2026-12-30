/** How much furniture and ceilings take before they break. No three.js and no DOM: the ledger is the part that survives a floor rebuild. */

export type HeavyKind = "desk" | "table" | "counter" | "seat" | "chair" | "case" | "machine" | "light" | "frame" | "lift";
export type HeavyWeapon = "gun" | "bat" | "heavy" | "saw";
/** 0 whole, 1 marked, 2 damaged (split, dented, a part hangs), 3 wreck. */
export type Stage = 0 | 1 | 2 | 3;

/** A heavy swing carries about seven times what one bullet does to a desk: it moves the whole board, the bullet only drills it. */
export const DAMAGE: Record<HeavyWeapon, number> = { gun: 1, saw: 1.5, bat: 3, heavy: 7 };
/** Damage at which a thing is split, and at which it falls down. */
export const TOUGH: Record<HeavyKind, readonly [number, number]> = {
	desk: [4, 10], table: [4, 10], counter: [5, 13], seat: [4, 10], chair: [3, 6], case: [4, 13], machine: [3, 6], light: [2, 5], frame: [4, 9], lift: [3, Infinity],
};

export interface HeavyRecord {
	hurt: number;
	stage: Stage;
	/** Place and direction of the blow that split it, relative to the middle of the thing: the crack goes through here. */
	at: [number, number, number];
	dir: [number, number, number];
	/** Centre of the thing when the record was made. A room that moves takes its wrecks with it. */
	home: [number, number];
	/** Pose of each piece (x y z, quaternion), as an offset from `home`. */
	rest?: number[][];
	/** A desk chair was somewhere else when it broke: turns its first place into that one. */
	moved?: number[];
	/** Dents in metal: place, direction, radius, depth. */
	dents: number[][];
}

export class HeavyLedger {
	readonly records = new Map<string, HeavyRecord>();
	/** Ceiling tiles that are down, by zone. */
	readonly tiles = new Map<string, Set<string>>();
	/** Pieces of tiles on the floor, relative to the corner of their room. */
	readonly tileRest: Array<{ zone: string; shape: number; pose: number[] }> = [];

	stage(key: string): Stage { return this.records.get(key)?.stage ?? 0; }

	/** One blow. A thing goes at most one stage further with each blow, so nobody misses the crack. */
	strike(key: string, kind: HeavyKind, weapon: HeavyWeapon, home: readonly [number, number], at: readonly [number, number, number], dir: readonly [number, number, number], floor: Stage = 0): { stage: Stage; from: Stage } {
		let r = this.records.get(key);
		if (!r) this.records.set(key, (r = { hurt: 0, stage: 0, at: [...at], dir: [...dir], home: [...home], dents: [] }));
		const from = r.stage;
		if (from === 3) return { stage: 3, from };
		r.hurt += DAMAGE[weapon];
		const [split, gone] = TOUGH[kind];
		const due: Stage = r.hurt >= gone ? 3 : r.hurt >= split ? 2 : 1;
		r.stage = Math.min(from + (from === 0 && due >= 2 ? 2 : 1), Math.max(due, floor, from)) as Stage;
		if (r.stage === 2 && from < 2) { r.at = [...at]; r.dir = [...dir]; }
		if (r.stage === 3) r.dir = [...dir];
		return { stage: r.stage, from };
	}

	/** Breaks at once: what it stood on is gone. */
	fell(key: string, home: readonly [number, number], dir: readonly [number, number, number]): Stage {
		const r = this.records.get(key), from = r?.stage ?? 0;
		if (r) { r.stage = 3; r.dir = [...dir]; }
		else this.records.set(key, { hurt: 99, stage: 3, at: [0, 0, 0], dir: [...dir], home: [...home], dents: [] });
		return from;
	}
}
