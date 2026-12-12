/**
 * Host side of one account's long-lived harness worker (design D1, option B): spawns it with
 * the account's env, runs turns in it, and turns a dead worker into `interrupted` turns.
 *
 * Never imports pi: the worker loads the chunk by path. Deadlines, heartbeat and recycling
 * arrive with H2a's second slice; this class only exposes what they need (`liveTurnCount`,
 * `abort`, `terminate`).
 */
import { Worker } from "node:worker_threads";
import { PI_PRIVACY_ENV } from "./privacy";
import type {
	HarnessEvent,
	HarnessTurnRequest,
	HarnessTurnResult,
	HarnessWorkerData,
	HostToWorker,
	WorkerToHost,
} from "./protocol";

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
	onStrayError?: (error: string) => void;
}

/** Worker env (design n1): dev3's env, then the account's, then what the harness forces. */
export function harnessWorkerEnv(
	baseEnv: NodeJS.ProcessEnv,
	accountEnv: Record<string, string> | undefined,
	agentDir: string,
): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(baseEnv)) if (value !== undefined) env[key] = value;
	return { ...env, ...accountEnv, PI_CODING_AGENT_DIR: agentDir, ...PI_PRIVACY_ENV };
}

interface LiveTurn {
	onEvent?: (event: HarnessEvent) => void;
	resolve: (result: HarnessTurnResult) => void;
}

function interruptedResult(runId: string, error: string): HarnessTurnResult {
	return {
		runId,
		outcome: "interrupted",
		error,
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
	private readonly worker: Worker;
	private readonly live = new Map<string, LiveTurn>();
	private exited = false;
	private exitReason = "the harness worker exited";

	constructor(options: HarnessAccountWorkerOptions) {
		this.accountId = options.accountId;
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
			if (message.type === "event") this.live.get(message.runId)?.onEvent?.(message.event);
			else if (message.type === "result") this.settle(message.runId, message.result);
			else options.onStrayError?.(message.error);
		});
		this.worker.on("error", (error) => {
			this.exitReason = `the harness worker failed: ${String((error as Error)?.stack ?? error)}`;
		});
		this.worker.on("exit", () => {
			this.exited = true;
			for (const runId of [...this.live.keys()]) this.settle(runId, interruptedResult(runId, this.exitReason));
		});
	}

	get liveTurnCount(): number {
		return this.live.size;
	}

	get isAlive(): boolean {
		return !this.exited;
	}

	runTurn(request: HarnessTurnRequest, onEvent?: (event: HarnessEvent) => void): Promise<HarnessTurnResult> {
		if (this.exited) return Promise.resolve(interruptedResult(request.runId, this.exitReason));
		if (this.live.has(request.runId)) return Promise.reject(new Error(`harness turn ${request.runId} is already running`));
		return new Promise((resolve) => {
			this.live.set(request.runId, { onEvent, resolve });
			this.send({ op: "turn", request });
		});
	}

	/** Asks the turn to stop; its result arrives through `runTurn` as `aborted` or `interrupted`. */
	abort(runId: string, graceMs = 5_000): void {
		if (this.live.has(runId)) this.send({ op: "abort", runId, graceMs });
	}

	/** Ends the worker: every live turn resolves `interrupted` with `reason`. */
	async terminate(reason = "the harness worker was stopped"): Promise<void> {
		if (this.exited) return;
		this.exitReason = reason;
		await this.worker.terminate();
	}

	private send(message: HostToWorker): void {
		this.worker.postMessage(message);
	}

	private settle(runId: string, result: HarnessTurnResult): void {
		const turn = this.live.get(runId);
		if (!turn) return;
		this.live.delete(runId);
		turn.resolve(result);
	}
}
