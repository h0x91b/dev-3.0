import { loadavg } from "node:os";
import { probeHostSleep, type SleepProbe } from "./host-sleep-probe";
import { createLogger } from "./logger";
import { forgetCrumbs, stallCrumbs } from "./stall-breadcrumbs";
import { beatStallWatch, takeWatcherLateMs } from "./stall-watch";
import type { ThreadScheduling, ThreadState } from "./thread-scheduling";

const log = createLogger("loop");

// We tick every TICK_MS and measure how much extra wall-clock elapsed
// before the timer actually fired. If the extra delay exceeds STALL_MS,
// something blocked the Bun event loop for that long. Only those stalls
// produce a log line — quiet during normal operation, loud when it matters.
const TICK_MS = 250;
const STALL_MS = 200;
/** From here on a sleeping Mac is a likely cause, and asking the OS costs a process. */
const SLEEP_CHECK_MS = 5_000;
/** The ceiling of a partly napped process; a full nap or background work means 4. Agents' work runs at 31. */
const NAPPED_MAX_PRIORITY = 28;

/**
 * - `slept`: the machine slept in the gap.
 * - `background`: macOS capped the process below normal priority (App Nap), so a busy machine gave it no CPU.
 * - `busy`: the thread itself was computing (a big JSON, a runaway regex, GC on this thread).
 * - `waiting`: it used little CPU: a synchronous call that waited, or no free core. `watcherLateMs` beside it tells which.
 */
export type StallCause = "slept" | "background" | "busy" | "waiting";

export function stallCause(stallMs: number, before: ThreadState | null, after: ThreadState | null): StallCause | null {
	if (!before || !after) return null;
	// The nap often ends the moment the stall does, so the reading from before it counts as well.
	if (Math.min(before.maxPriority, after.maxPriority) <= NAPPED_MAX_PRIORITY) return "background";
	return after.cpuMs - before.cpuMs >= stallMs / 2 ? "busy" : "waiting";
}

let started = false;
let timer: ReturnType<typeof setInterval> | null = null;

export function startLoopMonitor(scheduling: ThreadScheduling | null = null, sleepProbe: SleepProbe = probeHostSleep): void {
	if (started) return;
	started = true;
	let last = Date.now();
	let before = scheduling?.thread() ?? null;
	timer = setInterval(() => {
		beatStallWatch();
		const now = Date.now();
		const drift = now - last - TICK_MS;
		const gapStart = last;
		last = now;
		const after = scheduling?.thread() ?? null;
		const watcherLateMs = takeWatcherLateMs(now);
		if (drift >= STALL_MS) {
			const report = {
				stallMs: drift,
				tickMs: TICK_MS,
				cause: stallCause(drift, before, after) ?? undefined,
				threadCpuMs: before && after ? Math.round(after.cpuMs - before.cpuMs) : undefined,
				priority: after?.priority,
				maxPriority: after?.maxPriority,
				watcherLateMs,
				load: Math.round(loadavg()[0] ?? 0),
				footprintMb: scheduling?.footprintMb() ?? undefined,
				...stallCrumbs(),
			};
			if (drift < SLEEP_CHECK_MS) log.warn("Event loop stall detected", report);
			else void sleepProbe(gapStart, now).then((slept) => log.warn("Event loop stall detected", slept === "slept" ? { ...report, cause: "slept" } : report));
		}
		before = after;
		forgetCrumbs();
	}, TICK_MS);
}

export function _stopLoopMonitorForTests(): void {
	if (timer) clearInterval(timer);
	timer = null;
	started = false;
}
