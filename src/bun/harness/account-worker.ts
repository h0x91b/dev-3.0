/**
 * Host side of one account's long-lived harness worker (design D1, option B): spawns it with
 * the account's env, runs turns in it, and contains it:
 * - per-turn wall and idle deadlines;
 * - a heartbeat judge that ends a frozen worker (n4);
 * - recycling: after an idle timeout, after `maxTurns`, or once a turn's abort hung (n2).
 * A dead worker turns every live turn into `interrupted`. Never imports pi: the worker loads it.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import { isolatesUserCredentials, PI_PRIVACY_ENV, withoutUserCredentials } from "./privacy";
import type {
	HarnessEvent,
	HarnessModelInfo,
	HarnessStopCause,
	HarnessTurnRequest,
	HarnessTurnResult,
	HarnessWorkerData,
	HarnessWorkerStats,
	HostToWorker,
	WorkerToHost,
} from "./protocol";

export interface HarnessWorkerPolicy {
	/** A worker with no live turn is stopped after this long; memory returns to the floor. */
	idleTimeoutMs: number;
	/** Recycled at its next idle moment after serving this many turns (bun keeps native high water). */
	maxTurns: number;
	/** How often the host judges the heartbeat; two silent checks in a row end the worker. */
	heartbeatCheckMs: number;
	/**
	 * While the worker loads code (the pi chunk, a turn's extensions), it may block for seconds: jiti
	 * compiles TypeScript on its thread. Silence then ends the worker only after this long.
	 */
	loadWindowMs: number;
}

export const DEFAULT_WORKER_POLICY: HarnessWorkerPolicy = {
	idleTimeoutMs: 5 * 60_000,
	maxTurns: 200,
	heartbeatCheckMs: 5_000,
	loadWindowMs: 120_000,
};

const GONE_STATS: HarnessWorkerStats = { heapUsedMb: -1, turnsServed: -1, liveSessions: -1, liveObjects: -1 };

export interface HarnessTurnDeadlines {
	/** The whole turn, tools included. */
	wallMs: number;
	/** Counts only while no tool runs and no event arrives (DW5): a blocking CLI call is activity. */
	idleMs: number;
	/** How long `abort()` gets before the turn is dropped as `interrupted`. */
	abortGraceMs: number;
}

export const DEFAULT_TURN_DEADLINES: HarnessTurnDeadlines = {
	wallMs: 4 * 60 * 60_000,
	idleMs: 10 * 60_000,
	abortGraceMs: 10_000,
};

export interface HarnessAccountWorkerOptions {
	accountId: string;
	/** The account's pi config dir; becomes the worker's `PI_CODING_AGENT_DIR`. */
	agentDir: string;
	/** The account's own variables (provider keys, proxy). The worker passes them to every spawn pi makes (`worker-spawn-env.ts`). */
	accountEnv?: Record<string, string>;
	workerPath: string;
	chunkPath: string;
	quickjsWasmPath?: string;
	/** dev3's patched `process.env` (the PATH `src/bun/spawn.ts` relies on) by default. */
	baseEnv?: NodeJS.ProcessEnv;
	policy?: Partial<HarnessWorkerPolicy>;
	onStrayError?: (error: string) => void;
}

/** The bundled pi's version, from the package.json the chunk build writes beside it; empty when unreadable. */
export function chunkPiVersion(chunkPath: string): string {
	try {
		const pkg = JSON.parse(readFileSync(join(dirname(chunkPath), "package.json"), "utf8")) as { version?: unknown };
		return typeof pkg.version === "string" ? pkg.version : "";
	} catch {
		return "";
	}
}

/**
 * Worker env (design n1): dev3's env, then the account's, then what the harness forces. Like terminal pi,
 * a turn sees the user's own shell keys; a scoped QA board or a test sees only the account's.
 */
export function harnessWorkerEnv(
	baseEnv: NodeJS.ProcessEnv,
	accountEnv: Record<string, string> | undefined,
	agentDir: string,
): Record<string, string> {
	let env: Record<string, string> = {};
	for (const [key, value] of Object.entries(baseEnv)) if (value !== undefined) env[key] = value;
	if (isolatesUserCredentials(baseEnv)) env = withoutUserCredentials(env);
	return { ...env, ...accountEnv, PI_CODING_AGENT_DIR: agentDir, ...PI_PRIVACY_ENV };
}

interface LiveTurn {
	onEvent?: (event: HarnessEvent) => void;
	resolve: (result: HarnessTurnResult) => void;
	stopCause?: HarnessStopCause;
	clearDeadlines: () => void;
}

function interruptedResult(runId: string, error: string, stopCause: HarnessStopCause): HarnessTurnResult {
	return {
		runId,
		outcome: "interrupted",
		error,
		stopCause,
		extensionErrors: [],
		piVersion: "",
		contextMessages: 0,
		lastText: "",
		activeTools: [],
		durationMs: 0,
	};
}

export class HarnessAccountWorker {
	readonly accountId: string;
	/** The embedded pi, from the chunk's package.json; known before the chunk is ever loaded. */
	readonly piVersion: string;
	private readonly worker: Worker;
	private readonly policy: HarnessWorkerPolicy;
	private readonly live = new Map<string, LiveTurn>();
	private exited = false;
	private stopping = false;
	private stopped: Promise<void> | null = null;
	private exitReason = "the harness worker exited";
	private exitCause: HarnessStopCause = "worker-stopped";
	private turnsStarted = 0;
	/** A turn's abort hung: its session may still hold resources, so the worker goes once idle. */
	private tainted = false;
	/** Set by `retire()`: finish the live turns, then stop. */
	private retireReason: string | null = null;
	private beatsSinceCheck = 0;
	private silentChecks = 0;
	private codeLoads = 0;
	private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	private statsWaiters: ((stats: HarnessWorkerStats) => void)[] = [];
	private modelWaiters = new Map<string, { resolve: (models: HarnessModelInfo[]) => void; reject: (error: Error) => void }>();
	private modelRequests = 0;

	constructor(options: HarnessAccountWorkerOptions) {
		this.accountId = options.accountId;
		this.piVersion = chunkPiVersion(options.chunkPath);
		this.policy = { ...DEFAULT_WORKER_POLICY, ...options.policy };
		const workerData: HarnessWorkerData = {
			chunkPath: options.chunkPath,
			agentDir: options.agentDir,
			quickjsWasmPath: options.quickjsWasmPath,
		};
		this.worker = new Worker(options.workerPath, {
			workerData,
			env: harnessWorkerEnv(options.baseEnv ?? process.env, options.accountEnv, options.agentDir),
		});
		this.worker.on("message", (message: WorkerToHost) => {
			this.beatsSinceCheck += 1;
			if (message.type === "event") this.onWorkerEvent(message.runId, message.event);
			else if (message.type === "result") this.settle(message.runId, message.result);
			else if (message.type === "stats") for (const waiter of this.statsWaiters.splice(0)) waiter(message.stats);
			else if (message.type === "models") this.settleModels(message.requestId, message.models, message.error);
			else if (message.type === "stray-error") options.onStrayError?.(message.error);
			else if (message.type === "loading-code") this.codeLoads = message.depth;
		});
		this.worker.on("error", (error) => {
			this.exitReason = `the harness worker failed: ${String((error as Error)?.stack ?? error)}`;
		});
		this.worker.on("exit", () => {
			this.exited = true;
			this.stopTimers();
			for (const waiter of this.statsWaiters.splice(0)) waiter(GONE_STATS);
			for (const requestId of [...this.modelWaiters.keys()]) this.settleModels(requestId, undefined, this.exitReason);
			for (const runId of [...this.live.keys()]) {
				this.settle(runId, interruptedResult(runId, this.exitReason, this.live.get(runId)?.stopCause ?? this.exitCause));
			}
		});
		this.heartbeatTimer = setInterval(() => this.judgeHeartbeat(), this.policy.heartbeatCheckMs);
		this.armIdleTimer();
	}

	get liveTurnCount(): number {
		return this.live.size;
	}

	/** False from the moment it starts stopping: its `exit` event comes later, and a turn sent meanwhile is lost. */
	get isAlive(): boolean {
		return !this.exited && !this.stopping;
	}

	runTurn(
		request: HarnessTurnRequest,
		onEvent?: (event: HarnessEvent) => void,
		deadlines: Partial<HarnessTurnDeadlines> = {},
	): Promise<HarnessTurnResult> {
		if (this.exited || this.stopping) {
			return Promise.resolve(interruptedResult(request.runId, this.exitReason, this.exitCause));
		}
		if (this.retireReason) return Promise.resolve(interruptedResult(request.runId, this.retireReason, "worker-stopped"));
		if (this.live.has(request.runId)) return Promise.reject(new Error(`harness turn ${request.runId} is already running`));
		this.clearIdleTimer();
		this.turnsStarted += 1;
		const limits = { ...DEFAULT_TURN_DEADLINES, ...deadlines };
		return new Promise((resolve) => {
			const turn: LiveTurn = { onEvent, resolve, clearDeadlines: () => {} };
			this.live.set(request.runId, turn);
			this.armDeadlines(request.runId, turn, limits);
			this.send({ op: "turn", request });
		});
	}

	/** Asks the turn to stop; its result arrives through `runTurn` as `aborted` or `interrupted`. */
	abort(runId: string, graceMs = DEFAULT_TURN_DEADLINES.abortGraceMs): void {
		if (this.live.has(runId)) this.send({ op: "abort", runId, graceMs });
	}

	/** The models this account can run, as the worker's own pi sees them. */
	models(): Promise<HarnessModelInfo[]> {
		if (this.exited || this.stopping) return Promise.reject(new Error(this.exitReason));
		const requestId = `models-${++this.modelRequests}`;
		return new Promise((resolve, reject) => {
			this.modelWaiters.set(requestId, { resolve, reject });
			this.send({ op: "models", requestId });
		});
	}

	private settleModels(requestId: string, models: HarnessModelInfo[] | undefined, error: string | undefined): void {
		const waiter = this.modelWaiters.get(requestId);
		if (!waiter) return;
		this.modelWaiters.delete(requestId);
		if (models) waiter.resolve(models);
		else waiter.reject(new Error(error ?? "the harness worker listed no models"));
	}

	/** The worker's JS heap after a full GC, and the turns it has finished. */
	stats(): Promise<HarnessWorkerStats> {
		if (this.exited) return Promise.resolve(GONE_STATS);
		return new Promise((resolve) => {
			this.statsWaiters.push(resolve);
			this.send({ op: "stats" });
		});
	}

	/** Stops the worker once its live turns finish (at once if it has none); it takes no new turn meanwhile. */
	retire(reason: string): void {
		this.retireReason = reason;
		if (this.live.size === 0) void this.terminate(reason);
	}

	/** Ends the worker: every live turn resolves `interrupted` with `reason`. */
	terminate(reason = "the harness worker was stopped", cause: HarnessStopCause = "worker-stopped"): Promise<void> {
		// A second call waits for the same exit, so "all stopped" means exited, not just asked to.
		if (this.stopped) return this.stopped;
		if (this.exited) return Promise.resolve();
		this.stopping = true;
		this.exitReason = reason;
		this.exitCause = cause;
		this.stopTimers();
		this.stopped = this.worker.terminate().then(() => undefined);
		return this.stopped;
	}

	private armDeadlines(runId: string, turn: LiveTurn, limits: HarnessTurnDeadlines): void {
		let toolsRunning = 0;
		let idleTimer: ReturnType<typeof setTimeout> | null = null;
		const expire = (cause: HarnessStopCause) => {
			if (turn.stopCause || !this.live.has(runId)) return;
			turn.stopCause = cause;
			this.abort(runId, limits.abortGraceMs);
		};
		const rearmIdle = () => {
			if (idleTimer) clearTimeout(idleTimer);
			idleTimer = toolsRunning > 0 ? null : setTimeout(() => expire("idle-deadline"), limits.idleMs);
		};
		const wallTimer = setTimeout(() => expire("wall-deadline"), limits.wallMs);
		const userOnEvent = turn.onEvent;
		turn.onEvent = (event) => {
			if (event.type === "tool_execution_start") toolsRunning += 1;
			else if (event.type === "tool_execution_end") toolsRunning = Math.max(0, toolsRunning - 1);
			rearmIdle();
			userOnEvent?.(event);
		};
		turn.clearDeadlines = () => {
			clearTimeout(wallTimer);
			if (idleTimer) clearTimeout(idleTimer);
		};
		rearmIdle();
	}

	/**
	 * Judged by arrivals, not wall time: messages that queued while dev3's own main thread was
	 * frozen arrive before the next check, so a host freeze cannot convict a healthy worker.
	 */
	private judgeHeartbeat(): void {
		const beats = this.beatsSinceCheck;
		this.beatsSinceCheck = 0;
		this.silentChecks = beats > 0 ? 0 : this.silentChecks + 1;
		const limit =
			this.codeLoads > 0 ? Math.max(2, Math.ceil(this.policy.loadWindowMs / this.policy.heartbeatCheckMs)) : 2;
		if (this.silentChecks >= limit) {
			const silentMs = this.silentChecks * this.policy.heartbeatCheckMs;
			const during = this.codeLoads > 0 ? " while loading code" : "";
			void this.terminate(`the harness worker stopped responding: silent for ${silentMs} ms${during}`, "unresponsive-worker");
		}
	}

	private onWorkerEvent(runId: string, event: HarnessEvent): void {
		this.live.get(runId)?.onEvent?.(event);
	}

	private settle(runId: string, result: HarnessTurnResult): void {
		const turn = this.live.get(runId);
		if (!turn) return;
		this.live.delete(runId);
		turn.clearDeadlines();
		if (result.outcome === "interrupted" && !this.exited) this.tainted = true;
		turn.resolve(turn.stopCause && !result.stopCause ? { ...result, stopCause: turn.stopCause } : result);
		if (this.live.size === 0 && !this.exited) this.onIdle();
	}

	private onIdle(): void {
		if (this.retireReason) {
			void this.terminate(this.retireReason);
		} else if (this.tainted) {
			void this.terminate("recycled after a turn whose abort hung");
		} else if (this.turnsStarted >= this.policy.maxTurns) {
			void this.terminate(`recycled after ${this.turnsStarted} turns`);
		} else {
			this.armIdleTimer();
		}
	}

	private armIdleTimer(): void {
		this.clearIdleTimer();
		this.idleTimer = setTimeout(() => {
			if (this.live.size === 0) void this.terminate("stopped after its idle timeout");
		}, this.policy.idleTimeoutMs);
	}

	private clearIdleTimer(): void {
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = null;
	}

	private stopTimers(): void {
		this.clearIdleTimer();
		if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
		this.heartbeatTimer = null;
	}

	private send(message: HostToWorker): void {
		this.worker.postMessage(message);
	}
}
