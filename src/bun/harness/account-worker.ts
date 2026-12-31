/**
 * Host side of one account's long-lived harness worker (design D1, option B): spawns it with
 * the account's env, runs turns in it, and contains it:
 * - per-turn wall and idle deadlines;
 * - a heartbeat judge that says when a worker is silent and ends a frozen one, with its commands (n4);
 * - recycling: after an idle timeout, after `maxTurns`, or once a turn's abort hung (n2).
 * A dead worker turns every live turn into `interrupted`. Never imports pi: the worker loads it.
 */
import type { HarnessMcpTestResult } from "../../shared/harness-mcp";
import type { HarnessSteerInterruptOutcome, HarnessToolAbortOutcome } from "../../shared/harness-conversation";
import type { HarnessMcpLaunch } from "./mcp-servers";
import { AwakeTime } from "./awake-time";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import type { StallReport } from "../loop-watch";
import { isolatesUserCredentials, PI_PRIVACY_ENV, withoutUserCredentials } from "./privacy";
import { AWS_FILE_ENV_KEYS } from "../../shared/aws-profiles";
import type { HarnessSignInMethod, HarnessSignInPrompt, HarnessSignInProvider } from "../../shared/harness-accounts";
import { SUBAGENT_CONFIRM_WAIT, WORKER_ANSWERS, WORKER_SILENT } from "./protocol";
import { traceBlocking } from "../stall-breadcrumbs";
import { startHarnessThread } from "./harness-thread";
import type { HarnessThread } from "./process-protocol";
import { newFlag, setFlag } from "./shared-flag";
import { WorkerCommands } from "./worker-commands";
import { forgetStartedProcess, noteStartedProcess } from "../started-processes";
import type { HarnessSubagentCall, HarnessSubagentHost, HarnessSubagentReply } from "./subagents";
import type {
	HarnessEvent,
	HarnessSignInEvent,
	HarnessConfirmAnswer,
	HarnessSteer,
	HarnessSteerCancelOutcome,
	HarnessConfirmMessage,
	HarnessModelInfo,
	HarnessSessionCost,
	HarnessStopCause,
	HarnessTurnRequest,
	HarnessTurnResult,
	HarnessWorkerData,
	HarnessWorkerStats,
	HostToWorker,
	WorkerToHost,
} from "./protocol";
import type { HarnessAskCall, HarnessAskReply } from "./ask-user";
import type { HarnessImageGenCall, HarnessImageGenReply } from "./image-gen-tool";
import type { HarnessTerminalCall, HarnessTerminalHost, HarnessTerminalReply } from "./terminal-tool";
import type { HarnessCardCall, HarnessOfferReply } from "./offer-tool";
import type { HarnessDiscussionCall, HarnessDiscussionHost, HarnessDiscussionReply } from "./discussion-tool";
import type { HarnessCommandCall, HarnessCommandHost, HarnessCommandReply } from "./background-bash";
import type { HarnessTopicCall, HarnessTopicHost, HarnessTopicReply } from "./topic-tool";
import type { HarnessTaskWatchHostCall, HarnessTaskWatchReply } from "./task-watch-tool";

export interface HarnessWorkerPolicy {
	/** A worker with no live turn is stopped after this long; memory returns to the floor. */
	idleTimeoutMs: number;
	/** Recycled at its next idle moment after serving this many turns (bun keeps native high water). */
	maxTurns: number;
	/** How often the host judges the heartbeat. */
	heartbeatCheckMs: number;
	/** Silent this long, the worker's chats are shown as not responding, and a Stop no longer waits for its thread. */
	notRespondingMs: number;
	/**
	 * Silent this long, the worker is ended with every chat in it. One minute is three times the longest block measured
	 * in a healthy worker (20.7 s, load near 250), and under the load window.
	 */
	silenceLimitMs: number;
	/**
	 * While the worker loads code (the pi chunk, a turn's extensions), it may block for seconds: jiti
	 * compiles TypeScript on its thread. Silence then ends the worker only after this long.
	 */
	loadWindowMs: number;
	/** A turn still open this long after its Stop ran out of grace is ended by the host: something in the worker lost its end. */
	stopOverdueMs: number;
}

export const DEFAULT_WORKER_POLICY: HarnessWorkerPolicy = {
	idleTimeoutMs: 5 * 60_000,
	maxTurns: 200,
	heartbeatCheckMs: 5_000,
	notRespondingMs: 10_000,
	silenceLimitMs: 60_000,
	loadWindowMs: 120_000,
	stopOverdueMs: 10_000,
};

/** A thread stuck in native code ignores its end until that code returns: the host then goes on without it. */
const TERMINATE_GRACE_MS = 2_000;
/** A turn that has not started this long after its worker was picked, or never will, stops counting as one of its turns. */
const HOLD_MS = 60_000;
/** A synchronous command's share of the silence its worker is allowed. */
const SYNC_COMMAND_SHARE = 5 / 6;

/** One chat of a worker, as its host last heard of it. Never a prompt, an argument or an account name. */
export interface HarnessChatNote {
	taskId: string;
	runId: string;
	/** The last event's type, with the tool it named; null before the first. */
	lastStep: string | null;
	lastStepAgoMs: number;
	runningForMs: number;
}

/** A worker's thread was held up for a moment: only its own chats waited. */
export interface HarnessWorkerStall {
	accountId: string;
	report: StallReport;
	from: number;
	to: number;
	loadingCode: boolean;
	chats: { taskId: string; runId: string; lastStep: string | null }[];
}

/** What the app log says of a worker that fell silent, and of how that ended. */
export interface HarnessWorkerNote {
	/** `chat-stopped`: the user's Stop, or a deadline, ended one chat of a silent worker. */
	kind: "silent" | "answers" | "killed" | "crashed" | "chat-stopped" | "commands-ended";
	accountId: string;
	silentMs: number;
	loadingCode: boolean;
	chats: HarnessChatNote[];
	/** `commands-ended` only. */
	commands?: number;
}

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
	onHealth?: (note: HarnessWorkerNote) => void;
	onStall?: (stall: HarnessWorkerStall) => void;
	onSessionOpened?: (chat: { taskId: string; runId: string }, cost: HarnessSessionCost) => void;
	/** pi kept a command's full output in this file. */
	onOutputFile?: (path: string) => void;
	/** Asked when it falls idle: `surplus` ends it at once, `keep` lets it outlive its idle time. */
	pool?: { surplus: () => boolean; keep: () => boolean };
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
	onOffer?: (call: HarnessCardCall) => Promise<HarnessOfferReply>;
	onDiscussion?: HarnessDiscussionHost;
	onTopic?: HarnessTopicHost;
	onSubagent?: HarnessSubagentHost;
	onImageGen?: (call: HarnessImageGenCall, signal: AbortSignal) => Promise<HarnessImageGenReply>;
	/** Its image requests under way, by call: the user's Abort, or the turn's end, stops them. */
	imageGen: Map<string, AbortController>;
	onCommand?: HarnessCommandHost;
	onTerminal?: HarnessTerminalHost["call"];
	resolve: (result: HarnessTurnResult) => void;
	stopCause?: HarnessStopCause;
	clearDeadlines: () => void;
	taskId: string;
	startedAt: number;
	lastStep: string | null;
	lastStepAt: number;
	/** Someone asked it to stop: a silent worker does not get to answer that. */
	stopAsked?: true;
	/** Shared with the worker (`HarnessTurnRequest.ended`). */
	ended: Int32Array;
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
	private readonly worker: HarnessThread;
	private readonly policy: HarnessWorkerPolicy;
	private readonly live = new Map<string, LiveTurn>();
	/** Its JS heap at the last heartbeat, garbage included. */
	heapMb = 0;
	/** In dev3's own process, not in the harness process. */
	readonly runsHere: boolean;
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
	private takesHeld = false;
	/** By chat, the turns given to this worker that have not started. */
	private readonly holds = new Map<string, ReturnType<typeof setTimeout>[]>();
	private readonly pool: HarnessAccountWorkerOptions["pool"];
	private beatsSinceCheck = 0;
	private silentChecks = 0;
	private lastMessageAt = performance.now();
	private readonly awake: AwakeTime;
	private silent = false;
	private readonly commands = new WorkerCommands();
	private readonly onHealth: HarnessAccountWorkerOptions["onHealth"];
	private readonly onOutputFile: HarnessAccountWorkerOptions["onOutputFile"];
	private graceTimer: ReturnType<typeof setTimeout> | null = null;
	private readonly gone = Promise.withResolvers<void>();
	private codeLoads = 0;
	/** Set while the pi chunk of a `warmUp` loads. */
	private onWarm: (() => void) | null = null;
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
		this.awake = new AwakeTime(this.policy.heartbeatCheckMs);
		this.onHealth = options.onHealth;
		this.onOutputFile = options.onOutputFile;
		this.pool = options.pool;
		const workerData: HarnessWorkerData = {
			chunkPath: options.chunkPath,
			agentDir: options.agentDir,
			quickjsWasmPath: options.quickjsWasmPath,
			toolEnv: harnessToolEnv(options.baseEnv ?? process.env),
			piOnlyEnvKeys: piOnlyEnvKeys(options.accountEnv),
			syncCommandLimitMs: { usual: this.policy.silenceLimitMs * SYNC_COMMAND_SHARE, loading: this.policy.loadWindowMs * SYNC_COMMAND_SHARE },
		};
		this.worker = startHarnessThread(options.workerPath, {
			name: "dev3-harness",
			workerData,
			env: harnessWorkerEnv(options.baseEnv ?? process.env, options.accountEnv, options.agentDir),
		});
		this.runsHere = this.worker instanceof Worker;
		this.worker.on("message", (message: WorkerToHost) => traceBlocking(message.type === "event" ? "harness event" : "harness message", () => {
			this.heard();
			if (message.type === "heartbeat") this.heapMb = message.heapMb;
			else if (message.type === "command") {
				this.commands.note(message);
				const taskId = message.runId && this.live.get(message.runId)?.taskId;
				if (message.state !== "started") forgetStartedProcess(message.pid);
				else if (taskId) noteStartedProcess(message.pid, taskId);
			}
			else if (message.type === "stall") {
				const { type: _type, ...stall } = message;
				options.onStall?.({ ...stall, accountId: this.accountId, loadingCode: this.codeLoads > 0, chats: [...this.live].map(([runId, turn]) => ({ taskId: turn.taskId, runId, lastStep: turn.lastStep })) });
			}
			else if (message.type === "session-opened") {
				const { type: _type, runId, ...cost } = message;
				const taskId = this.live.get(runId)?.taskId;
				if (taskId) options.onSessionOpened?.({ taskId, runId }, cost);
			}
			else if (message.type === "event") this.onWorkerEvent(message.runId, message.event);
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
			else if (message.type === "image-gen") this.answerImageGen(message.runId, message.callId, message.call);
			else if (message.type === "image-gen-cancel") this.live.get(message.runId)?.imageGen.get(message.callId)?.abort();
			else if (message.type === "terminal") this.answerTerminal(message.runId, message.callId, message.call);
			else if (message.type === "discussion") this.answerDiscussion(message.runId, message.callId, message.call);
			else if (message.type === "topic") this.answerTopic(message.runId, message.callId, message.call);
			else if (message.type === "subagent") this.answerSubagent(message.runId, message.callId, message.call);
			else if (message.type === "background-command") this.answerCommand(message.runId, message.callId, message.call);
			else if (message.type === "result") this.settle(message.runId, message.result);
			else if (message.type === "stats") for (const waiter of this.statsWaiters.splice(0)) waiter(message.stats);
			else if (message.type === "models") this.settleModels(message.requestId, message.models, message.error);
			else if (message.type === "stray-error") options.onStrayError?.(message.error);
			else if (message.type === "catalog-error") options.onCatalogError?.(message.reason);
			else if (message.type === "loading-code") {
				this.codeLoads = message.depth;
				if (message.depth === 0) this.warmed();
			}
			else if (message.type === "sign-in-providers" || message.type === "sign-out" || message.type === "steer-cancelled" || message.type === "steer-interrupted" || message.type === "tool-aborted" || message.type === "mcp-probe" || message.type === "renew-sign-in") this.settleRequest(message.requestId, message);
			else if (message.type === "sign-in-prompt") this.signIns.get(message.loginId)?.handlers.onPrompt(message.prompt);
			else if (message.type === "sign-in-prompt-closed") this.signIns.get(message.loginId)?.handlers.onPromptClosed(message.promptId);
			else if (message.type === "sign-in-event") this.signIns.get(message.loginId)?.handlers.onEvent(message.event);
			else if (message.type === "sign-in-done") this.settleSignIn(message.loginId, { ok: message.ok, cancelled: message.cancelled, error: message.error });
		}));
		this.worker.on("error", (error) => {
			this.exitReason = `the harness worker failed: ${String((error as Error)?.stack ?? error)}`;
		});
		this.worker.on("exit", () => void this.onGone());
		this.heartbeatTimer = setInterval(() => this.judgeHeartbeat(), this.policy.heartbeatCheckMs);
		this.armIdleTimer();
	}

	get liveTurnCount(): number {
		return this.live.size;
	}

	/** Its turns, those given to it and not started yet included. */
	get load(): number {
		let held = 0;
		for (const each of this.holds.values()) held += each.length;
		return this.live.size + held;
	}

	/** The chats behind `load`: one with its subagents counts once, since they cannot be split over workers. */
	get chatCount(): number {
		return new Set([...this.holds.keys(), ...[...this.live.values()].map(({ taskId }) => taskId)]).size;
	}

	/** Nothing waits for it, not even a model list. */
	get idle(): boolean {
		return this.unused && this.modelWaiters.size === 0 && this.requestWaiters.size === 0;
	}

	private get unused(): boolean {
		return this.live.size === 0 && this.signIns.size === 0 && this.holds.size === 0;
	}

	/** Whether a turn of `chat`, or one of its subagents, runs here or is about to. */
	serves(chat: string): boolean {
		if (this.holds.has(chat)) return true;
		for (const turn of this.live.values()) if (turn.taskId === chat) return true;
		return false;
	}

	/** Counts a turn of `chat` from the moment its worker is picked: its model is still to be settled before it starts. */
	hold(chat: string): void {
		this.clearIdleTimer();
		const timer = setTimeout(() => {
			this.dropHold(chat, timer);
			if (this.unused && !this.exited && !this.stopping) this.onIdle();
		}, HOLD_MS);
		this.holds.set(chat, [...(this.holds.get(chat) ?? []), timer]);
	}

	private clearHolds(): void {
		for (const timers of this.holds.values()) for (const timer of timers) clearTimeout(timer);
		this.holds.clear();
	}

	/** Whether `chat` had one. */
	private dropHold(chat: string, timer = this.holds.get(chat)?.[0]): boolean {
		if (!timer) return false;
		clearTimeout(timer);
		const rest = (this.holds.get(chat) ?? []).filter((each) => each !== timer);
		if (rest.length) this.holds.set(chat, rest);
		else this.holds.delete(chat);
		return true;
	}

	/** Loads pi before a turn asks for it; `done` is not called when the worker ends first. */
	warmUp(done: () => void): void {
		this.onWarm = done;
		this.send({ op: "load" });
	}

	/** Still loading pi after `warmUp`. */
	get starting(): boolean {
		return this.onWarm !== null && this.isAlive;
	}

	private warmed(): void {
		const done = this.onWarm;
		this.onWarm = null;
		if (this.isAlive) done?.();
	}

	/** Its thread has said nothing for `notRespondingMs`: a new turn is better off in another worker. */
	get notResponding(): boolean {
		return this.silent;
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
		onImageGen?: LiveTurn["onImageGen"],
		onCommand?: LiveTurn["onCommand"],
		onTerminal?: LiveTurn["onTerminal"],
		onTopic?: LiveTurn["onTopic"],
	): Promise<HarnessTurnResult> {
		const held = this.dropHold(request.taskId);
		// Never handed to the worker: the prompt provably did not reach pi.
		if (this.exited || this.stopping) {
			return Promise.resolve({ ...interruptedResult(request.runId, this.exitReason, this.exitCause), promptSent: false });
		}
		if (this.retireReason && !(held && this.takesHeld)) return Promise.resolve({ ...interruptedResult(request.runId, this.retireReason, "worker-stopped"), promptSent: false });
		if (this.live.has(request.runId)) return Promise.reject(new Error(`harness turn ${request.runId} is already running`));
		this.clearIdleTimer();
		this.turnsStarted += 1;
		const limits = { ...DEFAULT_TURN_DEADLINES, ...deadlines };
		return new Promise((resolve) => {
			const now = performance.now();
			const ended = newFlag();
			const turn: LiveTurn = { onEvent, onConfirm, onTaskWatch, onBatch, onAskUser, onOffer, onDiscussion, onSubagent, onImageGen, onCommand, onTerminal, onTopic, imageGen: new Map(), resolve, clearDeadlines: () => {}, taskId: request.taskId, startedAt: now, lastStep: null, lastStepAt: now, ended };
			this.live.set(request.runId, turn);
			this.armDeadlines(request.runId, turn, limits);
			this.send({ op: "turn", request: { ...request, ended, ...(onCommand ? { hostCommands: true as const } : {}) } });
		});
	}

	/** Stops a turn's time limits while it waits for a restart outside a batch, or lets them go on. */
	suspend(runId: string, paused: boolean): void {
		this.live.get(runId)?.suspend?.(paused);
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

	/** A turn's `offer_task_message` or `show_permission_requests` call; a turn without a handler is refused, never hung. */
	private answerOffer(runId: string, callId: string, call: HarnessCardCall): void {
		const handler = this.live.get(runId)?.onOffer;
		const reply = handler
			? handler(call).catch((error: unknown): HarnessOfferReply => ({ ok: false, error: String((error as Error)?.message ?? error) }))
			: Promise.resolve<HarnessOfferReply>({ ok: false, error: "not available in this conversation" });
		void reply.then((answer) => {
			if (!this.exited) this.send({ op: "message-offer-reply", callId, reply: answer });
		});
	}

	/** A turn's `image_gen` call; a turn without a handler is refused, never hung. */
	private answerImageGen(runId: string, callId: string, call: HarnessImageGenCall): void {
		const turn = this.live.get(runId);
		const controller = new AbortController();
		turn?.imageGen.set(callId, controller);
		const failed = (text: string, sent: boolean): HarnessImageGenReply => ({ result: { state: "failed", reason: sent ? "unknown" : "off", sent }, text: `No image: ${text}` });
		const reply = turn?.onImageGen
			? turn.onImageGen(call, controller.signal).catch((error: unknown) => failed(`dev3 failed (${String((error as Error)?.message ?? error).slice(0, 200)}). Do not repeat the call: tell the user.`, true))
			: Promise.resolve(failed("not available in this conversation", false));
		void reply.then((answer) => {
			turn?.imageGen.delete(callId);
			if (!this.exited) this.send({ op: "image-gen-reply", callId, reply: answer });
		});
	}

	/** A turn's `read_terminal` call; a turn without a handler is refused, never hung. */
	private answerTerminal(runId: string, callId: string, call: HarnessTerminalCall): void {
		const handler = this.live.get(runId)?.onTerminal;
		const reply = handler
			? handler(call).catch((error: unknown): HarnessTerminalReply => ({ ok: false, error: String((error as Error)?.message ?? error) }))
			: Promise.resolve<HarnessTerminalReply>({ ok: false, error: "not available in this conversation" });
		void reply.then((answer) => {
			if (!this.exited) this.send({ op: "terminal-reply", callId, reply: answer });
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

	/** A turn's `manage_topic`, `settle_question` or `report_decision` call; a turn without a handler is refused, never hung. */
	private answerTopic(runId: string, callId: string, call: HarnessTopicCall): void {
		const handler = this.live.get(runId)?.onTopic;
		const reply = handler
			? handler(call).catch((error: unknown): HarnessTopicReply => ({ ok: false, error: `Nothing was stored: ${String((error as Error)?.message ?? error)}` }))
			: Promise.resolve<HarnessTopicReply>({ ok: false, error: "not available in this conversation" });
		void reply.then((answer) => {
			if (!this.exited) this.send({ op: "topic-reply", callId, reply: answer });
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

	/** A turn's `bash` or `background_command`; a turn without a handler is refused. */
	private answerCommand(runId: string, callId: string, call: HarnessCommandCall): void {
		const handler = this.live.get(runId)?.onCommand;
		const reply = handler
			? handler(call).catch((error: unknown): HarnessCommandReply => ({ ok: false, error: String((error as Error)?.message ?? error) }))
			: Promise.resolve<HarnessCommandReply>({ ok: false, error: "not available in this conversation" });
		void reply.then((answer) => {
			if (!this.exited) this.send({ op: "background-command-reply", callId, reply: answer });
		});
	}

	/** Asks the turn to stop; its result arrives through `runTurn` as `aborted` or `interrupted`, a silent worker or not. */
	abort(runId: string, graceMs = DEFAULT_TURN_DEADLINES.abortGraceMs): void {
		const turn = this.live.get(runId);
		if (!turn) return;
		turn.stopAsked = true;
		if (!this.exited) this.send({ op: "abort", runId, graceMs });
		if (this.silent) void this.endSilently(runId, turn);
		else setTimeout(() => void (this.live.get(runId) === turn && this.endSilently(runId, turn)), graceMs + this.policy.stopOverdueMs).unref?.();
	}

	/**
	 * Ends one turn from here, of a silent worker or of one that lost its end; its neighbours keep their chance. The thread may come back, so the turn
	 * is fenced first (`ended`): it stores nothing more in a session its chat may already be using again.
	 */
	private async endSilently(runId: string, turn: LiveTurn): Promise<void> {
		if (Atomics.load(turn.ended, 0) !== 0) return;
		setFlag(turn.ended, 1);
		this.report("chat-stopped", [[runId, turn]]);
		const commands = await this.commands.end(runId);
		if (commands) this.report("commands-ended", [[runId, turn]], commands);
		await turn.onCommand?.({ action: "end" }).catch(() => {});
		if (this.exited || this.live.get(runId) !== turn) return;
		// Its remains are still in the thread: the worker goes once idle.
		this.tainted = true;
		this.settle(runId, { ...interruptedResult(runId, "", "worker-stopped"), outcome: "aborted", error: undefined, stopCause: undefined });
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

	/** Whether the provider's stored sign-in is good to send with, renewed under pi's own lock when it was about to run out. */
	async renewSignIn(providerId: string): Promise<boolean> {
		const reply = await this.request((requestId) => ({ op: "renew-sign-in", requestId, providerId }));
		return reply.type === "renew-sign-in" && reply.ready;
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
		if (this.unused && !this.exited) this.onIdle();
	}

	/** The worker's JS heap after a full GC, and the turns it has finished. */
	stats(): Promise<HarnessWorkerStats> {
		if (this.exited) return Promise.resolve(GONE_STATS);
		return new Promise((resolve) => {
			this.statsWaiters.push(resolve);
			this.send({ op: "stats" });
		});
	}

	/**
	 * Stops the worker once its live turns finish (at once if it has none); it takes no new turn meanwhile, except one
	 * it was picked for already when `takesHeld`.
	 */
	retire(reason: string, takesHeld = false): void {
		this.retireReason = reason;
		this.takesHeld = takesHeld;
		if (!takesHeld) this.clearHolds();
		if (takesHeld ? this.idle : this.live.size === 0 && this.signIns.size === 0) void this.terminate(reason);
		else if (this.unused) this.armIdleTimer();
	}

	/** Ends the worker: every live turn resolves `interrupted` with `reason`. */
	terminate(reason = "the harness worker was stopped", cause: HarnessStopCause = "worker-stopped"): Promise<void> {
		// A second call waits for the same exit, so "all stopped" means exited, not just asked to.
		if (this.stopped) return this.stopped;
		if (this.exited) return this.gone.promise;
		this.stopping = true;
		this.exitReason = reason;
		this.exitCause = cause;
		this.stopTimers();
		for (const turn of this.live.values()) setFlag(turn.ended, 1);
		void this.worker.terminate();
		this.graceTimer = setTimeout(() => void this.onGone(), TERMINATE_GRACE_MS);
		this.stopped = this.gone.promise;
		return this.stopped;
	}

	/** Its thread exited, or did not in time. A turn's commands end before its result is out: a retry must not meet them. */
	private async onGone(): Promise<void> {
		if (this.exited) return;
		this.exited = true;
		this.stopTimers();
		if (this.graceTimer) clearTimeout(this.graceTimer);
		for (const waiter of this.statsWaiters.splice(0)) waiter(GONE_STATS);
		for (const requestId of [...this.modelWaiters.keys()]) this.settleModels(requestId, undefined, this.exitReason);
		for (const waiter of this.requestWaiters.values()) waiter.reject(new Error(this.exitReason));
		this.requestWaiters.clear();
		for (const loginId of [...this.signIns.keys()]) this.settleSignIn(loginId, { ok: false, error: this.exitReason });
		const chats = [...this.live];
		if (chats.length && !this.stopping) this.report("crashed", chats);
		// With no turn left, and none dropped, whatever still runs was left there on purpose.
		if (chats.length || this.tainted) {
			const commands = await this.commands.end();
			if (commands) this.report("commands-ended", chats, commands);
		}
		await Promise.all(chats.map(([, turn]) => turn.onCommand?.({ action: "end" }).catch(() => {})));
		for (const [runId, turn] of chats) this.settle(runId, interruptedResult(runId, this.exitReason, turn.stopCause ?? this.exitCause));
		this.gone.resolve();
	}

	private report(kind: HarnessWorkerNote["kind"], turns: Iterable<[string, LiveTurn]> = this.live, commands?: number): void {
		const now = performance.now();
		const chats = [...turns].map(([runId, turn]) => ({
			taskId: turn.taskId, runId, lastStep: turn.lastStep, lastStepAgoMs: Math.round(now - turn.lastStepAt), runningForMs: Math.round(now - turn.startedAt),
		}));
		this.onHealth?.({ kind, accountId: this.accountId, silentMs: Math.round(now - this.lastMessageAt), loadingCode: this.codeLoads > 0, chats, ...(commands === undefined ? {} : { commands }) });
	}

	private tellTurns(event: HarnessEvent): void {
		for (const turn of this.live.values()) turn.onEvent?.(event);
	}

	/** Any message proves the thread runs. */
	private heard(): void {
		this.beatsSinceCheck += 1;
		if (this.silent) {
			this.silent = false;
			this.report("answers");
			this.tellTurns({ type: WORKER_ANSWERS });
		}
		this.lastMessageAt = performance.now();
	}

	private armDeadlines(runId: string, turn: LiveTurn, limits: HarnessTurnDeadlines): void {
		let toolsRunning = 0;
		// A turn waiting for the user's live answer is not idle: the confirm has its own window (H4b-2b).
		let confirming = false;
		const deadline = (cause: HarnessStopCause) => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			let due = 0;
			const check = () => {
				if (turn.stopCause || this.live.get(runId) !== turn) return;
				const left = due - this.awake.read();
				if (left > 0) {
					timer = setTimeout(check, Math.ceil(left));
					return;
				}
				turn.stopCause = cause;
				this.abort(runId, limits.abortGraceMs);
			};
			return {
				arm: (ms: number) => {
					clearTimeout(timer);
					due = this.awake.read() + ms;
					timer = setTimeout(check, ms);
				},
				clear: () => clearTimeout(timer),
				left: () => due - this.awake.read(),
			};
		};
		const idle = deadline("idle-deadline");
		const wall = deadline("wall-deadline");
		let remaining: number | undefined;
		const rearmIdle = () => {
			if (toolsRunning > 0 || confirming || remaining !== undefined) idle.clear();
			else idle.arm(limits.idleMs);
		};
		wall.arm(limits.wallMs);
		turn.suspend = (paused) => {
			if (paused && remaining === undefined) {
				remaining = wall.left();
				wall.clear();
				idle.clear();
			} else if (!paused && remaining !== undefined) {
				wall.arm(remaining);
				remaining = undefined;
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
			wall.clear();
			idle.clear();
		};
		rearmIdle();
	}

	/**
	 * Judged by arrivals, not wall time: messages that queued while dev3's own main thread was
	 * frozen arrive before the next check, so a host freeze cannot convict a healthy worker.
	 */
	private judgeHeartbeat(): void {
		// Sample here and on expiry: either callback can be the first after sleep.
		this.awake.read();
		const beats = this.beatsSinceCheck;
		this.beatsSinceCheck = 0;
		this.silentChecks = beats > 0 ? 0 : this.silentChecks + 1;
		const silentMs = this.silentChecks * this.policy.heartbeatCheckMs;
		const limitMs = this.codeLoads > 0 ? this.policy.loadWindowMs : this.policy.silenceLimitMs;
		// Two checks at least: one alone may be a message that was only just late.
		if (this.silentChecks < 2 || silentMs < Math.min(this.policy.notRespondingMs, limitMs)) return;
		if (!this.silent) {
			this.silent = true;
			this.report("silent");
			this.tellTurns({ type: WORKER_SILENT, silentMs });
			for (const [runId, turn] of [...this.live]) if (turn.stopAsked) void this.endSilently(runId, turn);
		}
		if (silentMs >= limitMs) {
			const during = this.codeLoads > 0 ? " while loading code" : "";
			this.report("killed");
			void this.terminate(`the harness worker stopped responding: silent for ${silentMs} ms${during}`, "unresponsive-worker");
		}
	}

	private onWorkerEvent(runId: string, event: HarnessEvent): void {
		if (event.type === "tool_execution_end") {
			const path = (event.result as { details?: { fullOutputPath?: unknown } } | undefined)?.details?.fullOutputPath;
			if (typeof path === "string") this.onOutputFile?.(path);
		}
		const turn = this.live.get(runId);
		if (!turn) return;
		turn.lastStep = typeof event.toolName === "string" ? `${event.type}:${event.toolName}` : event.type;
		turn.lastStepAt = performance.now();
		// The host has ended it: what the thread still says of it is history.
		if (Atomics.load(turn.ended, 0) === 0) turn.onEvent?.(event);
	}

	private settle(runId: string, result: HarnessTurnResult): void {
		const turn = this.live.get(runId);
		if (!turn) return;
		this.live.delete(runId);
		for (const request of turn.imageGen.values()) request.abort();
		turn.clearDeadlines();
		if (result.outcome === "interrupted" && !this.exited) this.tainted = true;
		turn.resolve(turn.stopCause && !result.stopCause ? { ...result, stopCause: turn.stopCause } : result);
		if (this.unused && !this.exited) this.onIdle();
	}

	private onIdle(): void {
		if (this.retireReason) {
			void this.terminate(this.retireReason);
		} else if (this.tainted) {
			void this.terminate("recycled after a turn whose abort hung");
		} else if (this.turnsStarted >= this.policy.maxTurns) {
			void this.terminate(`recycled after ${this.turnsStarted} turns`);
		} else if (this.pool?.surplus() && this.idle) {
			void this.terminate("the pool is over its maximum");
		} else {
			this.armIdleTimer();
		}
	}

	private armIdleTimer(): void {
		this.clearIdleTimer();
		this.idleTimer = setTimeout(() => {
			if (!this.unused) return;
			if (this.pool?.keep() && !this.retireReason) this.armIdleTimer();
			else void this.terminate("stopped after its idle timeout");
		}, this.policy.idleTimeoutMs);
	}

	private clearIdleTimer(): void {
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = null;
	}

	private stopTimers(): void {
		this.clearIdleTimer();
		this.clearHolds();
		if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
		this.heartbeatTimer = null;
	}

	private send(message: HostToWorker): void {
		this.worker.postMessage(message);
	}
}
