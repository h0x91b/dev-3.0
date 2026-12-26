/** Where a harness worker's thread runs: in dev3's own process, or in the harness process (`process-link.ts`). */
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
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

/** Off until it has run on every platform: `DEV3_HARNESS_PROCESS=1` turns it on. */
export const harnessProcessOn = (): boolean => process.env.DEV3_HARNESS_PROCESS === "1";

export function startHarnessThread(path: string, options: HarnessThreadOptions): HarnessThread {
	return harnessProcessOn() && harnessProcess.usable ? harnessProcess.start(path, options) : new Worker(path, options);
}
