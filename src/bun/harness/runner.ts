/**
 * The only door to the harness: one worker per account, and none at all while
 * `experimentalOwnHarness` is off. While off, nothing here spawns a worker, so the pi chunk is
 * never imported and costs only its bytes on disk (design D1, "Packaging and version").
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { HarnessAccountWorker, type HarnessWorkerPolicy } from "./account-worker";
import { markDev3HostThread } from "./lock";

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
let workerPolicy: Partial<HarnessWorkerPolicy> = {};
const workers = new Map<string, { worker: HarnessAccountWorker; config: string }>();
/** Replaced after an account change, still finishing their turns. */
const retired = new Set<HarnessAccountWorker>();

/** What a worker was spawned with: a rotated key or a moved agent dir needs a new worker. */
function accountConfig(account: HarnessAccount): string {
	const env = Object.entries(account.env ?? {}).sort(([a], [b]) => a.localeCompare(b));
	return JSON.stringify([account.agentDir, env]);
}

/** `appRoot` holds `workers/` and `harness/`: the packaged `Resources/app`, or `dist/` beside the headless binary. */
export function configureHarnessRuntime(appRoot: string, policy: Partial<HarnessWorkerPolicy> = {}): void {
	// Every dev3 entry (desktop, headless) configures the harness at boot; no harness worker ever does.
	markDev3HostThread();
	workerPolicy = policy;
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
	const config = accountConfig(account);
	const existing = workers.get(account.id);
	if (existing?.worker.isAlive) {
		if (existing.config === config) return existing.worker;
		existing.worker.retire("the account's settings changed");
		if (existing.worker.isAlive) retired.add(existing.worker);
	}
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
		policy: workerPolicy,
	});
	workers.set(account.id, { worker, config });
	return worker;
}

/**
 * A worker of its own for one sign-in session, never shared with turns: the caller stops it when
 * the session ends. Same gate, paths and env as a turn's worker.
 */
export function harnessSignInWorker(account: HarnessAccount): HarnessAccountWorker {
	if (!isOwnHarnessEnabled()) {
		throw new HarnessUnavailableError("disabled", "The own harness is off (Settings → Advanced Experience)");
	}
	if (!paths) throw new HarnessUnavailableError("not-configured", "The harness runtime paths were never configured");
	if (!existsSync(paths.chunkPath) || !existsSync(paths.workerPath)) {
		throw new HarnessUnavailableError("chunk-missing", `The harness runtime is not in this build (${paths.chunkPath})`);
	}
	const quickjs = join(dirname(paths.chunkPath), "quickjs.wasm");
	return new HarnessAccountWorker({
		accountId: `${account.id}:sign-in`,
		agentDir: account.agentDir,
		accountEnv: account.env,
		workerPath: paths.workerPath,
		chunkPath: paths.chunkPath,
		quickjsWasmPath: existsSync(quickjs) ? quickjs : undefined,
		policy: workerPolicy,
	});
}

/** The account's credentials changed on disk: live turns finish, the next turn starts a fresh worker that reads them. */
export function retireHarnessAccountWorker(accountId: string, reason: string): void {
	const entry = workers.get(accountId);
	if (!entry) return;
	workers.delete(accountId);
	entry.worker.retire(reason);
	if (entry.worker.isAlive) retired.add(entry.worker);
}

/** The account is gone (removed): its worker stops at once, live turns end `interrupted`. */
export async function stopHarnessAccountWorker(accountId: string, reason: string): Promise<void> {
	const entry = workers.get(accountId);
	workers.delete(accountId);
	await entry?.worker.terminate(reason);
}

export function liveHarnessWorkerCount(): number {
	for (const worker of retired) if (!worker.isAlive) retired.delete(worker);
	return [...workers.values()].filter(({ worker }) => worker.isAlive).length + retired.size;
}

/** Ends every account worker; their live turns resolve `interrupted` with `reason`. */
export async function stopAllHarnessWorkers(reason: string): Promise<void> {
	const all = [...[...workers.values()].map(({ worker }) => worker), ...retired];
	workers.clear();
	retired.clear();
	await Promise.all(all.map((worker) => worker.terminate(reason)));
}

export function _resetHarnessRuntime(): void {
	paths = null;
	workers.clear();
	retired.clear();
}
