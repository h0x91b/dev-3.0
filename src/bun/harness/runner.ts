/**
 * The only door to the harness: one worker per account and agent extension set, and none at all while
 * `experimentalOwnHarness` is off. While off, nothing here spawns a worker, so the pi chunk is
 * never imported and costs only its bytes on disk (design D1, "Packaging and version").
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { HarnessAccountWorker, type HarnessWorkerPolicy } from "./account-worker";
import { onExtensionsStateChanged } from "../extensions";
import { markDev3HostThread } from "./lock";
import { createLogger } from "../logger";
import { workerHealthLog } from "./worker-health-log";

const log = createLogger("harness");
const logCatalogError = (reason: string) => log.warn("Could not read the ChatGPT model list; using the cached or bundled one", { reason });

export interface HarnessRuntimePaths {
	workerPath: string;
	chunkPath: string;
}

export interface HarnessAccount {
	id: string;
	/** The account's pi config dir (`PI_CODING_AGENT_DIR`). */
	agentDir: string;
	env?: Record<string, string>;
	/** The agent extensions its turns load (`TurnAgentExtensions.set`): each set gets a worker of its own. */
	extensionSet?: string;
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
/** By account and agent extension set: module state an extension leaves never reaches a turn that did not load it. */
const workers = new Map<string, { accountId: string; extensionSet: string; worker: HarnessAccountWorker; config: string }>();

function workerKey(account: HarnessAccount): string {
	return JSON.stringify([account.id, account.extensionSet ?? ""]);
}

function accountEntries(accountId: string) {
	return [...workers.entries()].filter(([, entry]) => entry.accountId === accountId);
}
/** Replaced after an account change, still finishing their turns. */
const retired = new Set<HarnessAccountWorker>();
let stopWatchingExtensions: (() => void) | null = null;

function retireEntry(key: string, reason: string): void {
	const entry = workers.get(key);
	if (!entry) return;
	workers.delete(key);
	entry.worker.retire(reason);
	if (entry.worker.isAlive) retired.add(entry.worker);
}

/**
 * Every worker that loaded agent extensions: their live turns finish, then they stop, so code the user disabled or
 * replaced does not idle on (review 2594 W2). The empty-set workers, a foreign turn's included, are not touched.
 */
export function retireHarnessExtensionWorkers(reason: string): void {
	for (const [key, entry] of [...workers]) if (entry.extensionSet) retireEntry(key, reason);
}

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
	stopWatchingExtensions?.();
	stopWatchingExtensions = onExtensionsStateChanged(() => retireHarnessExtensionWorkers("the installed agent extensions changed"));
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
		throw new HarnessUnavailableError("disabled", "dev3 Agent is off (Settings → Advanced Experience)");
	}
	if (!paths) throw new HarnessUnavailableError("not-configured", "The harness runtime paths were never configured");
	const config = accountConfig(account);
	const key = workerKey(account);
	for (const [other, entry] of [...workers]) if (!entry.worker.isAlive) workers.delete(other);
	const existing = workers.get(key);
	if (existing?.worker.isAlive) {
		const { notResponding } = existing.worker;
		if (existing.config === config && !notResponding) return existing.worker;
		// A silent worker keeps the turns it has, until it answers or is ended: a new one must not join them.
		existing.worker.retire(notResponding ? "it stopped responding" : "the account's settings changed");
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
		onCatalogError: logCatalogError,
		onHealth: workerHealthLog(),
	});
	const extensionSet = account.extensionSet ?? "";
	// One set per account at a time: the old set is what the user disabled or replaced.
	if (extensionSet) {
		for (const [other, entry] of [...workers]) {
			if (entry.accountId === account.id && entry.extensionSet && entry.extensionSet !== extensionSet) retireEntry(other, "the account's agent extensions changed");
		}
	}
	workers.set(key, { accountId: account.id, extensionSet, worker, config });
	return worker;
}

/**
 * A worker of its own for one sign-in session, never shared with turns: the caller stops it when
 * the session ends. Same gate, paths and env as a turn's worker.
 */
export function harnessSignInWorker(account: HarnessAccount): HarnessAccountWorker {
	if (!isOwnHarnessEnabled()) {
		throw new HarnessUnavailableError("disabled", "dev3 Agent is off (Settings → Advanced Experience)");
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
		onHealth: workerHealthLog(),
	});
}

/** The account's credentials changed on disk: live turns finish, the next turn starts a fresh worker that reads them. */
export function retireHarnessAccountWorker(accountId: string, reason: string): void {
	for (const [key, entry] of accountEntries(accountId)) {
		workers.delete(key);
		entry.worker.retire(reason);
		if (entry.worker.isAlive) retired.add(entry.worker);
	}
}

/** The account is gone (removed): its worker stops at once, live turns end `interrupted`. */
export async function stopHarnessAccountWorker(accountId: string, reason: string): Promise<void> {
	const entries = accountEntries(accountId);
	for (const [key] of entries) workers.delete(key);
	await Promise.all(entries.map(([, entry]) => entry.worker.terminate(reason)));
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

/** Test-only: entries the map still holds, dead workers included, so pruning is observable. */
export function _harnessWorkerEntryCount(): number {
	return workers.size;
}

export function _resetHarnessRuntime(): void {
	paths = null;
	stopWatchingExtensions?.();
	stopWatchingExtensions = null;
	workers.clear();
	retired.clear();
}
