/**
 * Host side of one account's long-lived harness worker (design D1, option B): spawns it with
 * the account's env, runs turns in it, and contains it:
 * - per-turn wall and idle deadlines;
 * - a heartbeat judge that ends a frozen worker (n4);
 * - recycling: after an idle timeout, after `maxTurns`, or once a turn's abort hung (n2).
 * A dead worker turns every live turn into `interrupted`. Never imports pi: the worker loads it.
 */
import type { HarnessMcpTestResult } from "../../shared/harness-mcp";
import type { HarnessSteerInterruptOutcome, HarnessToolAbortOutcome } from "../../shared/harness-conversation";
import type { HarnessMcpLaunch } from "./mcp-servers";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import { isolatesUserCredentials, PI_PRIVACY_ENV, withoutUserCredentials } from "./privacy";
import { AWS_FILE_ENV_KEYS } from "../../shared/aws-profiles";
import type { HarnessSignInMethod, HarnessSignInPrompt, HarnessSignInProvider } from "../../shared/harness-accounts";
import { SUBAGENT_CONFIRM_WAIT } from "./protocol";
import type { HarnessSubagentCall, HarnessSubagentHost, HarnessSubagentReply } from "./subagents";
import type {
	HarnessEvent,
	HarnessSignInEvent,
	HarnessConfirmAnswer,
	HarnessSteer,
	HarnessSteerCancelOutcome,
	HarnessConfirmMessage,
	HarnessModelInfo,
	HarnessStopCause,
	HarnessTurnRequest,
	HarnessTurnResult,
	HarnessWorkerData,
	HarnessWorkerStats,
	HostToWorker,
	WorkerToHost,
} from "./protocol";
import type { HarnessAskCall, HarnessAskReply } from "./ask-user";
import type { HarnessOfferCall, HarnessOfferReply } from "./offer-tool";
import type { HarnessDiscussionCall, HarnessDiscussionHost, HarnessDiscussionReply } from "./discussion-tool";
import type { HarnessTaskWatchHostCall, HarnessTaskWatchReply } from "./task-watch-tool";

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
	/** The ChatGPT model list could not be read; `reason` is already redacted (an HTTP status or an error class). */
	onCatalogError?: (reason: string) => void;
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

function definedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) if (value !== undefined) out[key] = value;
	return out;
}

/**
 * Bedrock streams over HTTP/1.1: Bun's `node:http2` client drops ConverseStream requests in bursts ("http2 request did
 * not get a response"), whatever the profile or thread; HTTP/1.1 never failed. See the `bedrock-http1-transport` record.
 */
export const BEDROCK_TRANSPORT_ENV: Readonly<Record<string, string>> = Object.freeze({ AWS_BEDROCK_FORCE_HTTP1: "1" });

/** Variables pi reads that the agent's own shell must not inherit. */
export function piOnlyEnvKeys(accountEnv: Record<string, string> | undefined): string[] {
	const files = Object.keys(accountEnv ?? {}).filter((key) => (AWS_FILE_ENV_KEYS as readonly string[]).includes(key));
	return [...files, ...Object.keys(BEDROCK_TRANSPORT_ENV)];
}

/**
 * Worker env (design n1): dev3's env without any provider credential, then the account's, then what the harness forces.
 * A dev3 account is exactly its auth.json: a key in the user's shell must never sign a turn in (H8 item 1).
 */
export function harnessWorkerEnv(
	baseEnv: NodeJS.ProcessEnv,
	accountEnv: Record<string, string> | undefined,
	agentDir: string,
): Record<string, string> {
	const env = withoutUserCredentials(definedEnv(baseEnv));
	// jiti would otherwise run its transform cache under $TMPDIR, which nothing hashes, instead of an extension's source.
	return { ...env, ...accountEnv, ...BEDROCK_TRANSPORT_ENV, PI_CODING_AGENT_DIR: agentDir, ...PI_PRIVACY_ENV, JITI_FS_CACHE: "false" };
}

/**
 * The shell's credential variables `harnessWorkerEnv` hid from pi, handed back to the commands a turn runs, so `gh` or
 * `aws` in the agent's shell work as in a terminal. None on a scoped QA board or in a test; never the user's `PI_*`.
 */
export function harnessToolEnv(baseEnv: NodeJS.ProcessEnv): Record<string, string> {
	if (isolatesUserCredentials(baseEnv)) return {};
	const all = definedEnv(baseEnv);
	const kept = withoutUserCredentials(all);
	return Object.fromEntries(Object.entries(all).filter(([key]) => !(key in kept) && !key.toUpperCase().startsWith("PI_")));
}

interface LiveTurn {
	onBatch?: (leaf: string, resume: () => void) => void;
	suspend?: (paused: boolean) => void;
	onEvent?: (event: HarnessEvent) => void;
	onConfirm?: (message: HarnessConfirmMessage) => void;
	onTaskWatch?: (call: HarnessTaskWatchHostCall) => Promise<HarnessTaskWatchReply>;
	onAskUser?: (call: HarnessAskCall) => Promise<HarnessAskReply>;
	onOffer?: (call: HarnessOfferCall) => Promise<HarnessOfferReply>;
	onDiscussion?: HarnessDiscussionHost;
	onSubagent?: HarnessSubagentHost;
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

/** What a running sign-in reports to whoever started it. */
export interface HarnessSignInHandlers {
	onPrompt(prompt: HarnessSignInPrompt): void;
	onPromptClosed(promptId: string): void;
	onEvent(event: HarnessSignInEvent): void;
}

export interface HarnessSignInResult {
	ok: boolean;
	cancelled?: boolean;
	error?: string;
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
	private readonly requestWaiters = new Map<string, { resolve: (message: WorkerToHost) => void; reject: (error: Error) => void }>();
	private requests = 0;
	private readonly signIns = new Map<string, { handlers: HarnessSignInHandlers; resolve: (result: HarnessSignInResult) => void }>();

	constructor(options: HarnessAccountWorkerOptions) {
		this.accountId = options.accountId;
		this.piVersion = chunkPiVersion(options.chunkPath);
		this.policy = { ...DEFAULT_WORKER_POLICY, ...options.policy };
		const workerData: HarnessWorkerData = {
			chunkPath: options.chunkPath,
			agentDir: options.agentDir,
			quickjsWasmPath: options.quickjsWasmPath,
			toolEnv: harnessToolEnv(options.baseEnv ?? process.env),
			piOnlyEnvKeys: piOnlyEnvKeys(options.accountEnv),
		};
		this.worker = new Worker(options.workerPath, {
			name: "dev3-harness",
			workerData,
			env: harnessWorkerEnv(options.baseEnv ?? process.env, options.accountEnv, options.agentDir),
		});
		this.worker.on("message", (message: WorkerToHost) => {
			this.beatsSinceCheck += 1;
			if (message.type === "event") this.onWorkerEvent(message.runId, message.event);
			else if (message.type === "batch-complete") {
				const { runId, leaf } = message;
				const turn = this.live.get(runId);
				if (!turn) return;
				const resume = () => {
					if (this.live.get(runId) !== turn) return;
					turn.suspend?.(false);
					this.send({ op: "next-step", runId });
				};
				turn.suspend?.(true);
				if (turn.onBatch) turn.onBatch(leaf, resume);
				else resume();
			} else if (message.type === "confirm" || message.type === "confirm-closed") this.live.get(message.runId)?.onConfirm?.(message);
			else if (message.type === "task-watch") this.answerTaskWatch(message.runId, message.callId, message.call);
			else if (message.type === "ask-user") this.answerAskUser(message.runId, message.callId, message.call);
			else if (message.type === "message-offer") this.answerOffer(message.runId, message.callId, message.call);
			else if (message.type === "discussion") this.answerDiscussion(message.runId, message.callId, message.call);
			else if (message.type === "subagent") this.answerSubagent(message.runId, message.callId, message.call);
			else if (message.type === "result") this.settle(message.runId, message.result);
			else if (message.type === "stats") for (const waiter of this.statsWaiters.splice(0)) waiter(message.stats);
			else if (message.type === "models") this.settleModels(message.requestId, message.models, message.error);
			else if (message.type === "stray-error") options.onStrayError?.(message.error);
			else if (message.type === "catalog-error") options.onCatalogError?.(message.reason);
			else if (message.type === "loading-code") this.codeLoads = message.depth;
			else if (message.type === "sign-in-providers" || message.type === "sign-out" || message.type === "steer-cancelled" || message.type === "steer-interrupted" || message.type === "tool-aborted" || message.type === "mcp-probe") this.settleRequest(message.requestId, message);
			else if (message.type === "sign-in-prompt") this.signIns.get(message.loginId)?.handlers.onPrompt(message.prompt);
			else if (message.type === "sign-in-prompt-closed") this.signIns.get(message.loginId)?.handlers.onPromptClosed(message.promptId);
			else if (message.type === "sign-in-event") this.signIns.get(message.loginId)?.handlers.onEvent(message.event);
			else if (message.type === "sign-in-done") this.settleSignIn(message.loginId, { ok: message.ok, cancelled: message.cancelled, error: message.error });
		});
		this.worker.on("error", (error) => {
			this.exitReason = `the harness worker failed: ${String((error as Error)?.stack ?? error)}`;
		});
		this.worker.on("exit", () => {
			this.exited = true;
			this.stopTimers();
			for (const waiter of this.statsWaiters.splice(0)) waiter(GONE_STATS);
			for (const requestId of [...this.modelWaiters.keys()]) this.settleModels(requestId, undefined, this.exitReason);
			for (const waiter of this.requestWaiters.values()) waiter.reject(new Error(this.exitReason));
			this.requestWaiters.clear();
			for (const loginId of [...this.signIns.keys()]) this.settleSignIn(loginId, { ok: false, error: this.exitReason });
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

	/** Heartbeat checks in a row that saw no beat; the worker is ended when this reaches its limit. */
	get silentHeartbeatChecks(): number {
		return this.silentChecks;
	}

	/** False from the moment it starts stopping: its `exit` event comes later, and a turn sent meanwhile is lost. */
	get isAlive(): boolean {
		return !this.exited && !this.stopping;
	}

	runTurn(
		request: HarnessTurnRequest,
		onEvent?: (event: HarnessEvent) => void,
		deadlines: Partial<HarnessTurnDeadlines> = {},
		onConfirm?: (message: HarnessConfirmMessage) => void,
		onTaskWatch?: (call: HarnessTaskWatchHostCall) => Promise<HarnessTaskWatchReply>,
		onBatch?: LiveTurn["onBatch"],
		onAskUser?: LiveTurn["onAskUser"],
		onOffer?: LiveTurn["onOffer"],
		onDiscussion?: LiveTurn["onDiscussion"],
		onSubagent?: LiveTurn["onSubagent"],
	): Promise<HarnessTurnResult> {
		// Never handed to the worker: the prompt provably did not reach pi.
		if (this.exited || this.stopping) {
			return Promise.resolve({ ...interruptedResult(request.runId, this.exitReason, this.exitCause), promptSent: false });
		}
		if (this.retireReason) return Promise.resolve({ ...interruptedResult(request.runId, this.retireReason, "worker-stopped"), promptSent: false });
		if (this.live.has(request.runId)) return Promise.reject(new Error(`harness turn ${request.runId} is already running`));
		this.clearIdleTimer();
		this.turnsStarted += 1;
		const limits = { ...DEFAULT_TURN_DEADLINES, ...deadlines };
		return new Promise((resolve) => {
			const turn: LiveTurn = { onEvent, onConfirm, onTaskWatch, onBatch, onAskUser, onOffer, onDiscussion, onSubagent, resolve, clearDeadlines: () => {} };
			this.live.set(request.runId, turn);
			this.armDeadlines(request.runId, turn, limits);
			this.send({ op: "turn", request });
		});
	}

	/** Answers a turn's `task_watch` call through the handler its caller gave; a turn without one is refused, never hung. */
	private answerTaskWatch(runId: string, callId: string, call: HarnessTaskWatchHostCall): void {
		const handler = this.live.get(runId)?.onTaskWatch;
		const reply = handler
			? handler(call).catch((error: unknown): HarnessTaskWatchReply => ({ ok: false, error: String((error as Error)?.message ?? error) }))
			: Promise.resolve<HarnessTaskWatchReply>({ ok: false, error: "task_watch is not available in this conversation" });
		void reply.then((answer) => {
			if (!this.exited) this.send({ op: "task-watch-reply", callId, reply: answer });
		});
	}

	/** A turn's `ask_user` or `withdraw_question` call; a turn with nobody to ask is refused, never hung. */
	private answerAskUser(runId: string, callId: string, call: HarnessAskCall): void {
		const handler = this.live.get(runId)?.onAskUser;
		const reply = handler
			? handler(call).catch((error: unknown): HarnessAskReply => ({ ok: false, error: `The question could not be stored: ${String((error as Error)?.message ?? error)}` }))
			: Promise.resolve<HarnessAskReply>({ ok: false, error: "Nobody can be asked in this conversation" });
		void reply.then((answer) => {
			if (!this.exited) this.send({ op: "ask-user-reply", callId, reply: answer });
		});
	}

	/** A turn's `offer_task_message` call; a turn without a handler is refused, never hung. */
	private answerOffer(runId: string, callId: string, call: HarnessOfferCall): void {
		const handler = this.live.get(runId)?.onOffer;
		const reply = handler
			? handler(call).catch((error: unknown): HarnessOfferReply => ({ ok: false, error: String((error as Error)?.message ?? error) }))
			: Promise.resolve<HarnessOfferReply>({ ok: false, error: "not available in this conversation" });
		void reply.then((answer) => {
			if (!this.exited) this.send({ op: "message-offer-reply", callId, reply: answer });
		});
	}

	/** A turn's `reply_in_discussion` call; a turn without a handler is refused, never hung. */
	private answerDiscussion(runId: string, callId: string, call: HarnessDiscussionCall): void {
		const handler = this.live.get(runId)?.onDiscussion;
		const reply = handler
			? handler(call).catch((error: unknown): HarnessDiscussionReply => ({ ok: false, error: `The answer could not be stored: ${String((error as Error)?.message ?? error)}` }))
			: Promise.resolve<HarnessDiscussionReply>({ ok: false, error: "not available in this conversation" });
		void reply.then((answer) => {
			if (!this.exited) this.send({ op: "discussion-reply", callId, reply: answer });
		});
	}

	/** A turn's `subagent` call: answered as the child is on record, never as it ends. A turn without a handler is refused. */
	private answerSubagent(runId: string, callId: string, call: HarnessSubagentCall): void {
		const handler = this.live.get(runId)?.onSubagent;
		const reply = handler
			? handler(call).catch((error: unknown): HarnessSubagentReply => ({ ok: false, error: `not started: ${String((error as Error)?.message ?? error)}` }))
			: Promise.resolve<HarnessSubagentReply>({ ok: false, error: "not available in this conversation" });
		void reply.then((answer) => {
			if (!this.exited) this.send({ op: "subagent-reply", callId, reply: answer });
		});
	}

	/** Asks the turn to stop; its result arrives through `runTurn` as `aborted` or `interrupted`. */
	abort(runId: string, graceMs = DEFAULT_TURN_DEADLINES.abortGraceMs): void {
		if (this.live.has(runId)) this.send({ op: "abort", runId, graceMs });
	}

	/** Hands the running turn a steer; false when the turn is not running here, so the caller queues it instead. */
	steer(runId: string, steer: HarnessSteer): boolean {
		if (!this.live.has(runId)) return false;
		this.send({ op: "steer", runId, steer });
		return true;
	}

	/**
	 * Takes the running turn's steer back. `taken` can land before that steer's `steer_delivered`; `not-running` lands after
	 * every event of the ended turn, on the same channel. A worker that dies meanwhile rejects.
	 */
	async cancelSteer(runId: string, steerId: string): Promise<HarnessSteerCancelOutcome> {
		if (!this.live.has(runId)) return "not-running";
		const reply = await this.request((requestId) => ({ op: "cancel-steer", requestId, runId, steerId }));
		return reply.type === "steer-cancelled" ? reply.outcome : "not-running";
	}

	/** Stops the running turn's foreground step for the user's pending steers; a worker that dies meanwhile rejects. */
	async interruptForSteer(runId: string, steerIds: string[]): Promise<HarnessSteerInterruptOutcome> {
		if (!this.live.has(runId)) return "not-running";
		const reply = await this.request((requestId) => ({ op: "interrupt-steer", requestId, runId, steerIds }));
		return reply.type === "steer-interrupted" ? reply.outcome : "not-running";
	}

	/** The user's Abort of one running call of turn `runId`; a worker that dies meanwhile rejects. */
	async abortToolCall(runId: string, toolCallId: string): Promise<HarnessToolAbortOutcome> {
		if (!this.live.has(runId)) return "not-running";
		const reply = await this.request((requestId) => ({ op: "abort-tool", requestId, runId, toolCallId }));
		return reply.type === "tool-aborted" ? reply.outcome : "not-running";
	}

	/** The user's answer to the turn's live confirm; the worker ignores one that does not match what it asked. */
	answerConfirm(runId: string, answer: HarnessConfirmAnswer): void {
		if (this.live.has(runId)) this.send({ op: "confirm-answer", runId, ...answer });
	}

	/** Runs or holds the time a live confirm waits for its answer: only one of a chat's is shown, whatever worker asked it. */
	showConfirm(runId: string, confirmId: string, shown: boolean): void {
		if (this.live.has(runId)) this.send({ op: "confirm-shown", runId, confirmId, shown });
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

	/** The user's Test connection of one approved MCP server; the error in the result is already redacted. */
	async probeMcp(server: HarnessMcpLaunch, secrets: string[]): Promise<HarnessMcpTestResult> {
		const reply = await this.request((requestId) => ({ op: "mcp-probe", requestId, server, secrets }));
		if (reply.type !== "mcp-probe") throw new Error("the harness worker did not test the server");
		return reply.result;
	}

	/** The providers this account's runtime can sign in to. */
	async signInProviders(): Promise<HarnessSignInProvider[]> {
		const reply = await this.request((requestId) => ({ op: "sign-in-providers", requestId }));
		if (reply.type !== "sign-in-providers" || !reply.providers) throw new Error((reply as { error?: string }).error ?? "the harness worker listed no providers");
		return reply.providers;
	}

	/** Removes one provider's credential from the account. */
	async signOut(providerId: string): Promise<void> {
		const reply = await this.request((requestId) => ({ op: "sign-out", requestId, providerId }));
		if (reply.type === "sign-out" && reply.error) throw new Error(reply.error);
	}

	/** Runs one sign-in; resolves when it ends. A live sign-in keeps the worker from its idle stop. */
	signIn(
		loginId: string,
		request: { providerId: string; method: HarnessSignInMethod; deviceId: string },
		handlers: HarnessSignInHandlers,
	): Promise<HarnessSignInResult> {
		if (this.exited || this.stopping) return Promise.resolve({ ok: false, error: this.exitReason });
		if (this.signIns.has(loginId)) return Promise.reject(new Error(`sign-in ${loginId} is already running`));
		this.clearIdleTimer();
		return new Promise((resolve) => {
			this.signIns.set(loginId, { handlers, resolve });
			this.send({ op: "sign-in", loginId, ...request });
		});
	}

	answerSignIn(loginId: string, promptId: string, answer: { value: string; env?: Record<string, string> } | { cancel: true }): void {
		if (!this.signIns.has(loginId)) return;
		this.send({
			op: "sign-in-answer",
			loginId,
			promptId,
			...("cancel" in answer ? { cancel: true } : { value: answer.value, ...(answer.env ? { env: answer.env } : {}) }),
		});
	}

	cancelSignIn(loginId: string): void {
		if (this.signIns.has(loginId)) this.send({ op: "sign-in-cancel", loginId });
	}

	private request(build: (requestId: string) => HostToWorker): Promise<WorkerToHost> {
		if (this.exited || this.stopping) return Promise.reject(new Error(this.exitReason));
		const requestId = `req-${++this.requests}`;
		return new Promise((resolve, reject) => {
			this.requestWaiters.set(requestId, { resolve, reject });
			this.send(build(requestId));
		});
	}

	private settleRequest(requestId: string, message: WorkerToHost): void {
		const waiter = this.requestWaiters.get(requestId);
		if (!waiter) return;
		this.requestWaiters.delete(requestId);
		waiter.resolve(message);
	}

	private settleSignIn(loginId: string, result: HarnessSignInResult): void {
		const entry = this.signIns.get(loginId);
		if (!entry) return;
		this.signIns.delete(loginId);
		entry.resolve(result);
		if (this.live.size === 0 && this.signIns.size === 0 && !this.exited) this.onIdle();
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
		if (this.live.size === 0 && this.signIns.size === 0) void this.terminate(reason);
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
		// A turn waiting for the user's live answer is not idle: the confirm has its own window (H4b-2b).
		let confirming = false;
		let idleTimer: ReturnType<typeof setTimeout> | null = null;
		const expire = (cause: HarnessStopCause) => {
			if (turn.stopCause || !this.live.has(runId)) return;
			turn.stopCause = cause;
			this.abort(runId, limits.abortGraceMs);
		};
		const rearmIdle = () => {
			if (idleTimer) clearTimeout(idleTimer);
			idleTimer = toolsRunning > 0 || confirming ? null : setTimeout(() => expire("idle-deadline"), limits.idleMs);
		};
		let remaining = limits.wallMs;
		let started = performance.now();
		let wallTimer = setTimeout(() => expire("wall-deadline"), remaining);
		turn.suspend = (paused) => {
			if (paused) {
				clearTimeout(wallTimer);
				if (idleTimer) clearTimeout(idleTimer);
				remaining -= performance.now() - started;
			} else {
				started = performance.now();
				wallTimer = setTimeout(() => expire("wall-deadline"), remaining);
				rearmIdle();
			}
		};
		const userOnEvent = turn.onEvent;
		turn.onEvent = (event) => {
			if (event.type === "tool_execution_start") toolsRunning += 1;
			else if (event.type === "tool_execution_end") toolsRunning = Math.max(0, toolsRunning - 1);
			// A subagent's confirm may first wait for another run's to close (review 2674 N2).
			else if (event.type === SUBAGENT_CONFIRM_WAIT) confirming = event.waiting === true;
			rearmIdle();
			userOnEvent?.(event);
		};
		const userOnConfirm = turn.onConfirm;
		turn.onConfirm = (message) => {
			confirming = message.type === "confirm";
			rearmIdle();
			userOnConfirm?.(message);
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
		if (this.live.size === 0 && this.signIns.size === 0 && !this.exited) this.onIdle();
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
			if (this.live.size === 0 && this.signIns.size === 0) void this.terminate("stopped after its idle timeout");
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
