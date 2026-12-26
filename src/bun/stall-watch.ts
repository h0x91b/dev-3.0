/**
 * Saves the native stack of the main thread while it is stuck. `loop-monitor.ts` runs on that thread and speaks only
 * after the stall, so a worker watches a counter instead and runs macOS `sample` on this process when it stops moving.
 * macOS only. See decisions/2026/12/25/stall-stacks-from-a-watchdog-thread.md.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { createLogger, getLogPath } from "./logger";
import { CHECK_MS, WATCHER_LATE, WATCHER_WOKE } from "./stall-sampler";

const log = createLogger("stall-watch");

export interface StallWatchJob {
	/** Three Int32: this thread adds to the first on every tick of the loop monitor; the watcher keeps the others, {@link WATCHER_LATE} and {@link WATCHER_WOKE}. */
	beats: SharedArrayBuffer;
	directory: string;
	threadId: string;
}

export type StallWatchReply =
	| { outcome: "saved"; file: string; silentMs: number; seenMs: number }
	/** The stall ended before `sample` was attached. */
	| { outcome: "missed" }
	| { outcome: "failed"; code: number | null };

let beats: Int32Array | null = null;
let watcher: Worker | null = null;

export function stallStacksDirectory(): string {
	return join(getLogPath(), "stalls");
}

/** This thread is alive. Costs one atomic add, or nothing when no watch runs. */
export function beatStallWatch(): void {
	if (beats) Atomics.add(beats, 0, 1);
}

/**
 * How late the watcher, a thread as urgent as this one, woke since the last call. Close to the stall: the machine gave
 * neither a core. Close to 0: it did run, so this thread waited for a call of its own. Undefined without a watcher.
 */
export function takeWatcherLateMs(now: number): number | undefined {
	if (!beats) return undefined;
	const late = Atomics.exchange(beats, WATCHER_LATE, 0);
	const woke = Atomics.load(beats, WATCHER_WOKE);
	return woke === 0 ? undefined : Math.max(late, ((now | 0) - woke | 0) - CHECK_MS, 0);
}

/** `threadId` is the calling thread's, or undefined where it cannot be read: nothing is watched then. */
export function startStallWatch(workerPath: string, threadId: string | undefined, platform: NodeJS.Platform = process.platform): void {
	if (platform !== "darwin" || !threadId || watcher) return;
	if (!existsSync(workerPath)) {
		log.warn("Stall watch worker missing; stalls are logged without a stack");
		return;
	}
	const shared = new SharedArrayBuffer(12);
	try {
		const worker = new Worker(workerPath, { name: "dev3-stalls", workerData: { beats: shared, directory: stallStacksDirectory(), threadId } satisfies StallWatchJob });
		watcher = worker;
		beats = new Int32Array(shared);
		worker.unref();
		worker.on("message", (reply: StallWatchReply) => {
			if (reply.outcome === "saved") log.warn("Saved the stack of an event loop stall", { ...reply });
			else log.info("No stack for this event loop stall", { ...reply });
		});
		worker.on("error", (error) => log.warn("Stall watch failed; the app continues", { error: String(error) }));
		worker.on("exit", () => {
			if (watcher === worker) watcher = beats = null;
		});
	} catch (error) {
		log.warn("Stall watch could not start; the app continues", { error: String(error) });
	}
}

export async function stopStallWatch(): Promise<void> {
	const worker = watcher;
	watcher = beats = null;
	await worker?.terminate();
}
