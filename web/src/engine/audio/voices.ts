/** Fixed-size voice pool. When it is full, the voice with the lowest priority (then the oldest) gives way. */
export interface Voice { priority: number; startedAt: number; endsAt: number }

export class VoicePool<T extends Voice> {
	private readonly live = new Set<T>();
	constructor(readonly max: number, private readonly onSteal: (v: T) => void, private readonly onEnd: (v: T) => void) {}

	get size(): number { return this.live.size; }

	/** True when `add` with this priority would succeed. Ask before you build nodes. */
	canPlay(priority: number, now: number): boolean {
		this.reap(now);
		if (this.live.size < this.max) return true;
		for (const v of this.live) if (v.priority <= priority) return true;
		return false;
	}

	add(voice: T): boolean {
		this.reap(voice.startedAt);
		if (this.live.size >= this.max) {
			let victim: T | null = null;
			for (const v of this.live) {
				if (v.priority > voice.priority) continue;
				if (!victim || v.priority < victim.priority || (v.priority === victim.priority && v.startedAt < victim.startedAt)) victim = v;
			}
			if (!victim) return false;
			this.live.delete(victim);
			this.onSteal(victim);
		}
		this.live.add(voice);
		return true;
	}

	reap(now: number): void {
		for (const v of this.live) if (v.endsAt <= now) { this.live.delete(v); this.onEnd(v); }
	}
}
