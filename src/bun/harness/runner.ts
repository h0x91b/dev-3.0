/**
 * The only door to the harness: a pool of workers (`worker-pool.ts`), and none at all while
 * `experimentalOwnHarness` is off. While off, nothing here spawns a worker, so the pi chunk is
 * never imported and costs only its bytes on disk (design D1, "Packaging and version").
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { HarnessAccountWorker, type HarnessWorkerPolicy } from "./account-worker";
import { onExtensionsStateChanged } from "../extensions";
import { configureHarnessProcess } from "./harness-thread";
import { markDev3HostThread } from "./lock";
import { createLogger } from "../logger";
import { noteOutputFile } from "../leftover-sweep";
import { logSessionOpened, logWorkerStall, workerHealthLog } from "./worker-health-log";
import { HarnessWorkerPool, MAX_HARNESS_WORKERS, MAX_STARTING_WORKERS } from "./worker-pool";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";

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
	/** The agent extensions its turns load (`TurnAgentExtensions.set`): sets never share a worker. */
	extensionSet?: string;
	/** The conversation the worker is for: decides which one it gets, and holds it for the turn. Absent: any will do. */
	chat?: string;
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
let pool = new HarnessWorkerPool();
let stopWatchingExtensions: (() => void) | null = null;

/**
 * Every worker that loaded agent extensions: their live turns finish, then they stop, so code the user disabled or
 * replaced does not idle on (review 2594 W2). The empty-set workers, a foreign turn's included, are not touched.
 */
export function retireHarnessExtensionWorkers(reason: string): void {
	pool.retire(({ extensionSet }) => extensionSet !== "", reason);
}

/** What a worker was spawned with: a rotated key or a moved agent dir needs a new worker. */
function accountConfig(account: HarnessAccount): string {
	const env = Object.entries(account.env ?? {}).sort(([a], [b]) => a.localeCompare(b));
	return JSON.stringify([account.agentDir, env]);
}

/** `appRoot` holds `workers/` and `harness/`: the packaged `Resources/app`, or `dist/` beside the headless binary. */
export function configureHarnessRuntime(appRoot: string, { maxWorkers = MAX_HARNESS_WORKERS, maxStartingWorkers = MAX_STARTING_WORKERS, ...policy }: Partial<HarnessWorkerPolicy> & { maxWorkers?: number; maxStartingWorkers?: number } = {}): void {
	// Every dev3 entry (desktop, headless) configures the harness at boot; no harness worker ever does.
	markDev3HostThread();
	workerPolicy = policy;
	pool.setMax(maxWorkers, maxStartingWorkers);
	stopWatchingExtensions?.();
	stopWatchingExtensions = onExtensionsStateChanged(() => retireHarnessExtensionWorkers("the installed agent extensions changed"));
	configureHarnessProcess(join(appRoot, "workers"));
	paths = {
		workerPath: join(appRoot, "workers", "harness-worker.js"),
		chunkPath: join(appRoot, "harness", "pi-sdk.js"),
	};
}

export function harnessRuntimePaths(): HarnessRuntimePaths | null {
	return paths;
}

/** A live worker for `account`, spawned when none will do. Throws while the harness is unavailable. */
export function harnessAccountWorker(account: HarnessAccount): HarnessAccountWorker {
	if (!isOwnHarnessEnabled()) {
		throw new HarnessUnavailableError("disabled", `${OWN_AGENT_NAME} is off (Settings → Advanced Experience)`);
	}
	if (!paths) throw new HarnessUnavailableError("not-configured", "The harness runtime paths were never configured");
	const kind = { accountId: account.id, extensionSet: account.extensionSet ?? "", config: accountConfig(account) };
	return pool.place(kind, account.chat, () => spawnWorker(account));
}

function spawnWorker(account: HarnessAccount): HarnessAccountWorker {
	const { chunkPath, workerPath } = paths as HarnessRuntimePaths;
	// An install without pi (the optional chunk did not build) ships an empty harness/ dir.
	if (!existsSync(chunkPath) || !existsSync(workerPath)) {
		throw new HarnessUnavailableError("chunk-missing", `The pi chunk is not in this build (${chunkPath})`);
	}
	const quickjs = join(dirname(chunkPath), "quickjs.wasm");
	return new HarnessAccountWorker({
		accountId: account.id,
		agentDir: account.agentDir,
		accountEnv: account.env,
		workerPath,
		chunkPath,
		quickjsWasmPath: existsSync(quickjs) ? quickjs : undefined,
		policy: workerPolicy,
		pool,
		onCatalogError: logCatalogError,
		onHealth: workerHealthLog(),
		onStall: logWorkerStall,
		onSessionOpened: logSessionOpened,
		onOutputFile: (path) => void noteOutputFile(path),
	});
}

/**
 * A worker of its own for one sign-in session, never shared with turns: the caller stops it when
 * the session ends. Same gate, paths and env as a turn's worker.
 */
export function harnessSignInWorker(account: HarnessAccount): HarnessAccountWorker {
	if (!isOwnHarnessEnabled()) {
		throw new HarnessUnavailableError("disabled", `${OWN_AGENT_NAME} is off (Settings → Advanced Experience)`);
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
	pool.retire((kind) => kind.accountId === accountId, reason);
}

/** The account is gone (removed): its workers stop at once, live turns end `interrupted`. */
export async function stopHarnessAccountWorker(accountId: string, reason: string): Promise<void> {
	await pool.stop((kind) => kind.accountId === accountId, reason);
}

export function liveHarnessWorkerCount(): number {
	return pool.size;
}

export const harnessWorkerHeapsMb = (): number[] => pool.heapsMb();

/** Of the workers in dev3's own process: none while they run in the harness process. */
export const harnessWorkerHeapsHereMb = (): number[] => pool.heapsMb(true);

/** Ends every account worker; their live turns resolve `interrupted` with `reason`. */
export async function stopAllHarnessWorkers(reason: string): Promise<void> {
	await pool.stopAll(reason);
}

/** Test-only: entries the pool still holds, dead workers included, so pruning is observable. */
export function _harnessWorkerEntryCount(): number {
	return pool.entries;
}

export function _resetHarnessRuntime(): void {
	paths = null;
	stopWatchingExtensions?.();
	stopWatchingExtensions = null;
	pool = new HarnessWorkerPool();
}
