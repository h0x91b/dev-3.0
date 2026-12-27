import { loadavg } from "node:os";
import { probeHostSleep, type SleepProbe } from "./host-sleep-probe";
import { createLogger, type Logger } from "./logger";
import { watchLoop } from "./loop-watch";
import { SAMPLE_MAIN_MS, sampleThisThread, type TakeStallFunctions } from "./stall-functions";
import { beatStallWatch, takeWatcherLateMs } from "./stall-watch";
import type { ThreadScheduling } from "./thread-scheduling";

/** From here on a sleeping Mac is a likely cause, and asking the OS costs a process. */
const SLEEP_CHECK_MS = 5_000;

/** One line for each stall. A long one asks the OS first whether the machine slept. */
export function logStall(to: Logger, report: Record<string, unknown> & { stallMs: number }, from: number, until: number, sleepProbe: SleepProbe = probeHostSleep): void {
	if (report.stallMs < SLEEP_CHECK_MS) to.warn("Event loop stall detected", report);
	else void sleepProbe(from, until).then((slept) => to.warn("Event loop stall detected", slept === "slept" ? { ...report, cause: "slept" } : report));
}

let stop: (() => void) | null = null;

/** For the thread that runs a process: the app's, and with a `tag` of its own the harness process's. */
export function startLoopMonitor(scheduling: ThreadScheduling | null = null, tag = "loop"): void {
	if (stop) return;
	const log = createLogger(tag);
	let functions: TakeStallFunctions | null = null;
	void sampleThisThread(SAMPLE_MAIN_MS).then((take) => (functions = take));
	let watcherLateMs: number | undefined;
	stop = watchLoop((report, from, until) => logStall(log, {
		...report,
		watcherLateMs,
		load: Math.round(loadavg()[0] ?? 0),
		footprintMb: scheduling?.footprintMb() ?? undefined,
	}, from, until), () => scheduling?.thread() ?? null, () => functions, (now) => {
		beatStallWatch();
		watcherLateMs = takeWatcherLateMs(now);
	});
}
