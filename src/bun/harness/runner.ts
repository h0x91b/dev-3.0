/**
 * The only door to the harness: one worker per account, and none at all while
 * `experimentalOwnHarness` is off. While off, nothing here spawns a worker, so the pi chunk is
 * never imported and costs only its bytes on disk (design D1, "Packaging and version").
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { HarnessAccountWorker } from "./account-worker";

export interface HarnessRuntimePaths {
	workerPath: string;
	chunkPath: string;
}

export interface HarnessAccount {
	id: string;
	/** The account's pi config dir (`PI_CODING_AGENT_DIR`). */
	agentDir: string;
	env?: Record<string, string>;
}

export class HarnessUnavailableError extends Error {
	constructor(
		readonly reason: "disabled" | "not-configured" | "chunk-missing",
		message: string,
	) {
		super(message);
		this.name = "HarnessUnavailableError";
	}
}

let paths: HarnessRuntimePaths | null = null;
const workers = new Map<string, HarnessAccountWorker>();

/** `appRoot` holds `workers/` and `harness/`: the packaged `Resources/app`, or `dist/` beside the headless binary. */
export function configureHarnessRuntime(appRoot: string): void {
	paths = {
		workerPath: join(appRoot, "workers", "harness-worker.js"),
		chunkPath: join(appRoot, "harness", "pi-sdk.js"),
	};
}

export function harnessRuntimePaths(): HarnessRuntimePaths | null {
	return paths;
}

/** The live worker for `account`, spawned on first use. Throws while the harness is unavailable. */
export function harnessAccountWorker(account: HarnessAccount): HarnessAccountWorker {
	if (!isOwnHarnessEnabled()) {
		throw new HarnessUnavailableError("disabled", "The own harness is off (Settings → Advanced Experience)");
	}
	if (!paths) throw new HarnessUnavailableError("not-configured", "The harness runtime paths were never configured");
	const existing = workers.get(account.id);
	if (existing?.isAlive) return existing;
	// An install without pi (the optional chunk did not build) ships an empty harness/ dir.
	if (!existsSync(paths.chunkPath) || !existsSync(paths.workerPath)) {
		throw new HarnessUnavailableError("chunk-missing", `The pi chunk is not in this build (${paths.chunkPath})`);
	}
	const quickjs = join(dirname(paths.chunkPath), "quickjs.wasm");
	const worker = new HarnessAccountWorker({
		accountId: account.id,
		agentDir: account.agentDir,
		accountEnv: account.env,
		workerPath: paths.workerPath,
		chunkPath: paths.chunkPath,
		quickjsWasmPath: existsSync(quickjs) ? quickjs : undefined,
	});
	workers.set(account.id, worker);
	return worker;
}

export function liveHarnessWorkerCount(): number {
	return [...workers.values()].filter((worker) => worker.isAlive).length;
}

/** Ends every account worker; their live turns resolve `interrupted` with `reason`. */
export async function stopAllHarnessWorkers(reason: string): Promise<void> {
	const all = [...workers.values()];
	workers.clear();
	await Promise.all(all.map((worker) => worker.terminate(reason)));
}

export function _resetHarnessRuntime(): void {
	paths = null;
	workers.clear();
}
