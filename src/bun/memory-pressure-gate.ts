import type { MemoryPressure } from "../shared/types";

/** How long the OS verdict must hold before dev3 interrupts anyone with it. */
const SUSTAINED_MS = { warn: 60_000, critical: 30_000 };
/** How long it must stay normal before the pressure counts as over. */
const CLEARED_MS = 60_000;
/** Two samples can straddle a sleep or a stuck poll; a held verdict needs more than that. */
const MIN_SAMPLES = 3;
const STALE_MS = 60_000;

export const PRESSURE_SNOOZE_MS = 30 * 60_000;
export const PRESSURE_DISMISS_MS = 60 * 60_000;

const RANK: Record<MemoryPressure, number> = { normal: 0, warn: 1, critical: 2 };

type Run = { since: number; samples: number };

/** Decides when memory pressure may open a suggestion. Pure: it is told every sample and every answer. */
export class PressureGate {
	private stressed: Run | null = null;
	private critical: Run | null = null;
	private normal: Run | null = null;
	private lastAt = 0;
	private quiet: { until: number; level: MemoryPressure; untilCleared: boolean } | null = null;

	observe(pressure: MemoryPressure, at: number): void {
		if (at - this.lastAt > STALE_MS) this.stressed = this.critical = this.normal = null;
		this.lastAt = at;
		const extend = (run: Run | null, holds: boolean): Run | null =>
			holds ? { since: run?.since ?? at, samples: (run?.samples ?? 0) + 1 } : null;
		this.stressed = extend(this.stressed, pressure !== "normal");
		this.critical = extend(this.critical, pressure === "critical");
		this.normal = extend(this.normal, pressure === "normal");
		if (this.quiet?.untilCleared && this.cleared()) this.quiet.untilCleared = false;
	}

	/** The verdict that has held long enough to act on. */
	level(): MemoryPressure {
		if (this.held(this.critical, SUSTAINED_MS.critical)) return "critical";
		return this.held(this.stressed, SUSTAINED_MS.warn) ? "warn" : "normal";
	}

	cleared(): boolean {
		return this.held(this.normal, CLEARED_MS);
	}

	due(now: number): boolean {
		const level = this.level();
		if (level === "normal" || now - this.lastAt > STALE_MS) return false;
		if (!this.quiet || RANK[level] > RANK[this.quiet.level]) return true;
		return !this.quiet.untilCleared && now >= this.quiet.until;
	}

	/** Asks again after a while if the pressure is still there. */
	snooze(now: number): void {
		this.quiet = { until: now + PRESSURE_SNOOZE_MS, level: this.askedAt(), untilCleared: false };
	}

	/** Silent for the rest of this episode, and for at least an hour. */
	dismiss(now: number): void {
		this.quiet = { until: now + PRESSURE_DISMISS_MS, level: this.askedAt(), untilCleared: true };
	}

	/** Whoever answers was asked about at least a warning, even if it has eased by now. */
	private askedAt(): MemoryPressure {
		return this.level() === "critical" ? "critical" : "warn";
	}

	private held(run: Run | null, ms: number): boolean {
		return !!run && run.samples >= MIN_SAMPLES && this.lastAt - run.since >= ms;
	}
}
