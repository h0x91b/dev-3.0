/** Where a harness worker's thread runs: in dev3's own process, or in the harness process (`process-link.ts`). */
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { BUILD_CHANNEL } from "../../shared/build-info.generated";
import { HarnessProcess, type HarnessProcessPaths } from "./process-link";
import type { HarnessThread, HarnessThreadOptions } from "./process-protocol";

/** From a source checkout; a packaged dev3 names its bundles (`configureHarnessProcess`). */
let paths: HarnessProcessPaths = {
	linkPath: resolve(import.meta.dirname, "../workers/harness-link-worker.ts"),
	processPath: resolve(import.meta.dirname, "../workers/harness-process.ts"),
};
const harnessProcess = new HarnessProcess(() => paths);

export function configureHarnessProcess(workersDir: string): void {
	paths = { linkPath: resolve(workersDir, "harness-link-worker.js"), processPath: resolve(workersDir, "harness-process.js") };
}

/** On in every released build; a source checkout has no channel. `DEV3_HARNESS_PROCESS` says otherwise, `1` or `0`. */
export function harnessProcessOn(channel: string = BUILD_CHANNEL, choice = process.env.DEV3_HARNESS_PROCESS): boolean {
	return choice === "1" || (choice !== "0" && (channel === "canary" || channel === "stable"));
}

/** dev3 is on its way out and its harness process with it: the last line the log gets about it. */
export const noteHarnessQuit = (why: "app-quit" | "app-update"): void => harnessProcess.quitting(why);

export function startHarnessThread(path: string, options: HarnessThreadOptions): HarnessThread {
	return harnessProcessOn() && harnessProcess.usable ? harnessProcess.start(path, options) : new Worker(path, options);
}
