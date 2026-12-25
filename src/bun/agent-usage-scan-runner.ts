import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { executeAgentUsageScan, type AgentUsageScanJob, type AgentUsageScanResult } from "./agent-usage-scan";
import { createLogger } from "./logger";
import { traceJob } from "./stall-breadcrumbs";

const log = createLogger("agent-usage");

/** A first scan reads every transcript on the machine, tens of GB on a busy one. */
const TIMEOUT_MS = 30 * 60_000;

export type AgentUsageWorkerReply = { result: AgentUsageScanResult; error?: undefined } | { error: string };

let workerPath: string | null = null;
let warnedMissing = false;
let lastScan: Promise<unknown> = Promise.resolve();

/** Point usage scans at their bundled worker; unset (tests, a build without it) runs inline. */
export function configureAgentUsageWorker(path: string | null): void {
	workerPath = path;
}

function runInWorker(path: string, job: AgentUsageScanJob): Promise<AgentUsageScanResult> {
	return new Promise((resolve, reject) => {
		const worker = new Worker(path, { name: "dev3-usage", workerData: job });
		let settled = false;
		const finish = (settle: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			void worker.terminate().catch(() => {});
			settle();
		};
		const timer = setTimeout(() => finish(() => reject(new Error(`Usage scan timed out after ${TIMEOUT_MS} ms`))), TIMEOUT_MS);
		worker.on("message", (reply: AgentUsageWorkerReply) => {
			finish(() => ("result" in reply ? resolve(reply.result) : reject(new Error(reply.error))));
		});
		worker.on("error", (error) => finish(() => reject(error)));
		worker.on("exit", (code) => finish(() => reject(new Error(`Usage scan worker exited with code ${code}`))));
	});
}

/** One scan at a time: a second one would read the same files and hold a second share of memory. */
export function runAgentUsageScan(job: AgentUsageScanJob): Promise<AgentUsageScanResult> {
	const scan = lastScan.then(() => {
		const path = workerPath;
		if (path && existsSync(path)) return traceJob("usage scan", () => runInWorker(path, job));
		if (workerPath && !warnedMissing) {
			warnedMissing = true;
			log.warn("Usage worker missing; scanning on the host thread");
		}
		return executeAgentUsageScan(job);
	});
	// The Stats page only leaves its usage figures out, so the reason has to be in the log.
	lastScan = scan.catch((error) => log.error("Usage scan failed", { error: String(error) }));
	return scan;
}
