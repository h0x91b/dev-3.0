/** Notices that the calling thread was held up, and says for how long and what it was doing. Writes and starts nothing itself: any thread can use it. */
import { forgetCrumbs, type StallCrumbs, stallCrumbs } from "./stall-breadcrumbs";
import type { StallFunctions, TakeStallFunctions } from "./stall-functions";
import type { ThreadState } from "./thread-scheduling";

// We tick every TICK_MS and measure how much extra wall-clock elapsed
// before the timer actually fired. If the extra delay exceeds STALL_MS,
// something blocked the Bun event loop for that long. Only those stalls
// produce a log line — quiet during normal operation, loud when it matters.
const TICK_MS = 250;
const STALL_MS = 200;
/** The ceiling of a partly napped process; a full nap or background work means 4. Agents' work runs at 31. */
const NAPPED_MAX_PRIORITY = 28;

/**
 * - `slept`: the machine slept in the gap.
 * - `background`: macOS capped the process below normal priority (App Nap), so a busy machine gave it no CPU.
 * - `busy`: the thread itself was computing (a big JSON, a runaway regex, GC on this thread).
 * - `waiting`: it used little CPU: a synchronous call that waited, or no free core. `watcherLateMs` beside it tells which.
 */
export type StallCause = "slept" | "background" | "busy" | "waiting";

/** What is known of a thread: off macOS, and in a chat worker, its CPU time alone. */
export type ThreadReading = Pick<ThreadState, "cpuMs"> & Partial<ThreadState>;

export function stallCause(stallMs: number, before: ThreadReading | null, after: ThreadReading | null): StallCause | null {
	if (!before || !after) return null;
	// The nap often ends the moment the stall does, so the reading from before it counts as well.
	if (Math.min(before.maxPriority ?? Infinity, after.maxPriority ?? Infinity) <= NAPPED_MAX_PRIORITY) return "background";
	return after.cpuMs - before.cpuMs >= stallMs / 2 ? "busy" : "waiting";
}

export interface StallReport extends StallCrumbs, Partial<StallFunctions> {
	stallMs: number;
	cause?: StallCause;
	threadCpuMs?: number;
	priority?: number;
	maxPriority?: number;
}

/** Watches the calling thread and tells of each stall, with the times it began and ended. Returns how to stop. */
export function watchLoop(tell: (report: StallReport, from: number, to: number) => void, read: () => ThreadReading | null, functions?: () => TakeStallFunctions | null, onTick?: (now: number) => void): () => void {
	let last = Date.now();
	let before = read();
	const timer = setInterval(() => {
		const now = Date.now();
		const from = last;
		const stallMs = now - last - TICK_MS;
		last = now;
		onTick?.(now);
		const after = read();
		const stalled = stallMs >= STALL_MS;
		const seen = functions?.()?.(stalled ? stallMs : null);
		if (stalled) {
			tell({
				stallMs,
				cause: stallCause(stallMs, before, after) ?? undefined,
				threadCpuMs: before && after ? Math.round(after.cpuMs - before.cpuMs) : undefined,
				priority: after?.priority,
				maxPriority: after?.maxPriority,
				...stallCrumbs(),
				...seen,
			}, from, now);
		}
		before = after;
		forgetCrumbs();
	}, TICK_MS);
	return () => clearInterval(timer);
}
