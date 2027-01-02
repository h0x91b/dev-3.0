/**
 * Messages between the host (main thread, `account-worker.ts`) and one account's harness
 * worker (`src/bun/workers/harness-worker.ts`). Plain data only: they cross `postMessage`.
 * Design: `decisions/2026/12/09/own-harness-design.md`, D1.
 */
import type { GuardLimits } from "./extension-guard";
import type { LaterRules } from "./rules-on-time";
import type { HarnessSubagentRole } from "../../shared/harness-subagent-roles";
import type { TrustedExtensionRef } from "./trusted-extensions";
import type { HarnessQuestionNote } from "./question-note";
import type { HarnessAskCall, HarnessAskReply } from "./ask-user";
import type { HarnessImageGenCall, HarnessImageGenReply } from "./image-gen-tool";
import type { HarnessTerminalCall, HarnessTerminalReply } from "./terminal-tool";
import type { HarnessCardCall, HarnessOfferReply } from "./offer-tool";
import type { HarnessDiscussionCall, HarnessDiscussionReply } from "./discussion-tool";
import type { HarnessTopicCall, HarnessTopicReply } from "./topic-tool";
import type { HarnessSubagentCall, HarnessSubagentReply } from "./subagents";
import type { HarnessCommandCall, HarnessCommandReply } from "./background-bash";
import type { HarnessTaskWatchHostCall, HarnessTaskWatchReply, HarnessTaskWatchTurn } from "./task-watch-tool";
import type { HarnessApprovalDecision, HarnessParkedCall, HarnessPromptImage, HarnessSteerInterruptOutcome, HarnessToolAbortOutcome, HarnessTurnOutcome } from "../../shared/harness-conversation";
import type { HarnessSignInMethod, HarnessSignInPrompt, HarnessSignInProvider } from "../../shared/harness-accounts";
import type { HarnessContextBudget, WindowSource } from "../../shared/harness-context-budget";
import type { HarnessContextLimitsSetting } from "../../shared/harness-context-limits";
import type { HarnessProgressCadence } from "../../shared/harness-progress";
import type { HarnessResponseStyle } from "../../shared/harness-response-style";
import type { HarnessContextPart } from "../../shared/harness-context";
import type { HarnessProviderFailure } from "../../shared/harness-provider-failure";
import type { HarnessContextChoices } from "../../shared/harness-context-choices";

export interface HarnessSystemPart {
	part: HarnessContextPart;
	text: string;
}

/** The worker's event naming what a turn loaded (`HarnessContextManifest`), sent once its session is built. */
export const CONTEXT_MANIFEST_EVENT = "dev3_context_manifest";
/** The worker's event with the list's skills as they are now (`items`), after a step or a compaction changed them. */
export const CONTEXT_SKILLS_EVENT = "dev3_context_skills";
/** The list could not be built; the turn runs on, and the host logs `error`. */
export const CONTEXT_MANIFEST_FAILED_EVENT = "dev3_context_manifest_failed";
/** What the provider said of the paying sign-in's limits in one model call (`usage-meter.ts`): numbers only. */
export const USAGE_LIMITS_EVENT = "dev3_usage_limits";
import type { HarnessMcpProblem, HarnessMcpTestResult } from "../../shared/harness-mcp";
import type { HarnessMcpLaunch } from "./mcp-servers";
import type { StallReport } from "../loop-watch";

/** One harness turn: one user message, run to settle, then everything task-specific is dropped. */
export interface HarnessTurnRequest {
	/** Unique per turn; names the turn in events, abort and the result. */
	runId: string;
	taskId: string;
	/** The task's worktree. */
	cwd: string;
	/** Where pi's session JSONL lives (D2: `<projectDataDir>/harness/<taskId>/`). */
	sessionDir: string;
	/** pi session id; the same id resumes the same session file. */
	sessionId: string;
	prompt: string;
	/** Summarize a terminal retelling in one model call, outside the chat's session and without tools. */
	summarizeHandoff?: true;
	/** The retry budget already spent when this worker took over. */
	retries?: number;
	/** The prompt is already in this session. Continue only from this exact user entry. */
	resumeEntryId?: string;
	planned?: import("./ledger").PlannedRestart & { crashBoundary?: import("./ledger").ContinuationPoint };
	continuation?: import("./ledger").ContinuationPoint;
	worktreeIdentity?: string;
	retrySince?: string;
	/** A long retry: go on from what the session holds of the turn that began at `since` (ISO), with no new message. */
	goOn?: { since: string };
	/** A host-owned checkpoint needs synchronous progress marks before this worker can execute tools. */
	checkpoint?: true;
	/** Images sent with `prompt` (pi's `PromptOptions.images`), checked by the host. */
	images?: HarnessPromptImage[];
	/** Compacts the session (pi's `AgentSession.compact`) instead of sending `prompt`; the user's `/compact`. */
	compact?: { instructions?: string };
	/**
	 * Sends `prompt` in place of the user message `entryId`, the newest one on the active branch: pi's session moves to
	 * that message's parent first, so the old message and its replies stay in the file on a branch of their own.
	 */
	edit?: { entryId: string };
	/** The account's soft and hard context limits, per model too (`limitsForModel`); omitted: the defaults (80 % and 95 %, family token limits first). */
	contextLimits?: HarnessContextLimitsSetting;
	/** The user's own token limits for this chat or for all (`harness-context-budget.ts`); they win over `contextLimits`. */
	contextBudget?: HarnessContextBudget;
	/** Omitted: pi's own default from the account's settings. */
	model?: { provider: string; id: string };
	/** Auto's turn: refused before anything is sent unless a subscription pays for `model`, its subagents' models included. */
	subscriptionOnly?: true;
	/** A chat on an account the user picked, on a subscription as it starts: an API key never takes over, not even during it. */
	keepSubscription?: true;
	/** Reasoning effort for this turn; absent = the account's default, else pi's (never the session's last one). */
	thinkingLevel?: string;
	/**
	 * Epoch ms: assistant messages older than this may come from another account, so their signed or encrypted reasoning
	 * is left out of every request, as pi does for another model. Absent: the conversation never changed account.
	 */
	dropReplayBefore?: number;
	/** Branch code from someone else (a PR review): the project is never trusted. */
	foreignCode: boolean;
	/** The account's saved trust decision for this project; ignored for foreign code. Default false. */
	projectTrusted?: boolean;
	/** Extra env for the agent's bash only (DEV3_TASK_ID and the like). */
	taskEnv: Record<string, string>;
	/** The Claude Code folder for user rules and skills, resolved on the host like the `/skill:` list (`harnessClaudeDir`). Omitted: from `taskEnv`. */
	claudeDir?: string;
	/** Worker env the agent's bash must not inherit (the account's Bedrock AWS file), unless `taskEnv` sets it. */
	taskEnvUnset?: string[];
	/** pi extensions dev3 itself passes, loaded by pi's jiti. Never an installed extension's code. */
	extensionPaths?: string[];
	/** dev3's own harness-only skill dirs (`harnessSkillsDir`), loaded beside the worktree's and `~/.agents/skills` (`turnSkills`). */
	skillPaths?: string[];
	/** What the user changed in this chat's context. Its skill clicks act only on a turn that brings a new message. */
	contextChoices?: HarnessContextChoices;
	/** Installed extensions' agent parts (the trusted tier); the worker drops them on a `foreignCode` turn. */
	trustedExtensions?: TrustedExtensionRef[];
	/** Faults of theirs since the last turn began, for the agent to know. */
	extensionNotes?: string[];
	/** Tests only: shorter waits. */
	extensionLimits?: Partial<GuardLimits>;
	/** The MCP servers the user approved, resolved on the host; the worker drops them on a foreign, compact or subagent turn. */
	mcpServers?: HarnessMcpLaunch[];
	/** Every secret `mcpServers` carries: redacted from the errors the turn reports. */
	mcpSecrets?: string[];
	/** dev3's system prompt sections, each named so the Context tab can say whose it is. */
	appendSystemPrompt?: HarnessSystemPart[];
	/** The chat's agent speaks for its task: it gets the rest of the protocol's rules when they matter (`rules-on-time.ts`). */
	laterRules?: LaterRules;
	handoffSummary?: string;
	/** The user's response style: sent as a conversation message when the context lacks it (`responseStyleExtension`). Omitted: none is sent. */
	responseStyle?: HarnessResponseStyle;
	/** The user's own subagents as the agent is told of them; null: there are none. Omitted: they could not be read, and nothing is said. */
	subagentKinds?: string | null;
	/** How often a long turn tells the user what it is doing (`progress.ts`). Omitted: no rules and no reminder. */
	progress?: HarnessProgressCadence;
	/** The turn keeps the rules, so its prompt stays the same, but its calls remind the agent of nothing. */
	progressReminders?: false;
	/** The agent's open and newly dismissed questions (`questionNoteExtension`). Omitted: no note. */
	questionNote?: HarnessQuestionNote;
	/** What the user's level changes under answers ask of the agent (`level-notes.ts`). Omitted: nothing new. */
	levelNote?: string;
	/** pi's `defaultTools` setting, e.g. `["+codemode"]`. */
	defaultTools?: string[];
	/** The newest pi version the task's ledger names (D2): a newer one than ours refuses the turn. */
	newestLedgerPiVersion?: string;
	/** Fixed for a standalone turn. A chat shares one atomic flag with its worker and children for the duration of a turn. */
	approvals?: boolean | Int32Array;
	/** With approvals on, a gated batch first waits this long for the user's answer inside the turn, then parks (H4b-2b). */
	liveConfirmMs?: number;
	/** What becomes of the batch the last turn parked, as the host decided it after its checks. */
	decision?: HarnessTurnDecision;
	/** Set to 1 by the host once it ended the run itself: from then on the run stores nothing and starts no command. */
	ended?: Int32Array;
	/** Set on a subagent's turn (H9): no `ask_user`, no subagents of its own, its role's tools. */
	subagent?: HarnessSubagentRun;
	/** A coordinator's primary conversation: the `task_watch` tool, answered by the host, and the attention digest. */
	taskWatch?: HarnessTaskWatchTurn;
	/** A dev3 chat's own turn: the `offer_task_message` and `show_permission_requests` tools, answered by the host. */
	messageOffers?: true;
	/** A coordinator's primary conversation: topics, their tools and the `ask_user` fields that go with them. */
	topics?: true;
	/** The user approves every command, so the task's own title, note and labels go through `describe_task`. */
	ownTask?: true;
	/** The coordinator dev3 opened from its first screen: jobs the user asks for go through `start_job`. */
	startsJobs?: true;
	/** The user turned image generation on: the `image_gen` tool, answered by the host. Never set for a scout or on somebody else's code. */
	imageGen?: true;
	/** The task has a terminal as this turn starts: the `read_terminal` tool, answered by the host. Never set for a scout. */
	terminal?: true;
	/** The host runs what `bash` asks for (`command-desk.ts`); set by the worker's host side. Omitted: pi runs it, inside the turn. */
	hostCommands?: true;
	/** What the subagents whose results `prompt` carries spent: kept in the session beside it. */
	spend?: HarnessSpend[];
}

/** Model use outside the session's own replies, as pi's `usage` entry records it. */
export interface HarnessSpend {
	provider: string;
	model: string;
	usage: { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h?: number; totalTokens: number; cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number } };
}

/** Worker has the parent's tools; Scout and Vision only read; Reviewer can also run commands. */
export type { HarnessSubagentRole } from "../../shared/harness-subagent-roles";

/** A subagent's own event: it waits for the user (queued or asked) or, with `commands`, for its own commands; or stopped waiting. */
export const SUBAGENT_CONFIRM_WAIT = "dev3_confirm_wait";
/** Stands for a subagent's events the host is not given, at most once a second: it is alive, and nothing more is said. */
export const SUBAGENT_ACTIVITY = "dev3_subagent_activity";

export { SUBAGENT_TOOL } from "../../shared/harness-conversation";
/** A task's subagent sessions live in this folder inside its conversation folder. */
export const SUBAGENT_DIR = "subagents";
/** How much of the task a view gets: enough for a card, never the whole brief. */
export const SUBAGENT_EVENT_TASK_CHARS = 2_000;

export interface HarnessSubagentRun {
	/** Provider cache key only. The child has its own session, including after a restart. */
	fork?: string;
	snapshot?: string;
	role: HarnessSubagentRole;
	/** The parent's session file relative to the child's folder: pi's `parentSession` header. */
	parentSession?: string;
	/** It goes on in the session it already has: one that is gone fails the run, never starts empty. */
	continues?: true;
}

/** A turn's token use and cost, as pi totals its session; `cost` is a plain USD total. */
export interface HarnessTurnUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	/** USD at the model's list prices; only the user's bill when `priced` and billed per token. */
	cost: number;
	/** The model has list prices at all: a custom endpoint's model may have none. */
	priced: boolean;
	/** How the provider's sign-in pays: a subscription's list price is not what the user pays. */
	billing: "subscription" | "api";
}

/** A gated batch shown to the user while the turn waits: every call with the arguments it would run with. */
export interface HarnessLiveCall extends HarnessParkedCall {
	arguments: unknown;
}

/** How a live confirm ended: the user's Run or Don't run, or no answer in time (an abort included), so it parked. */
export type HarnessLiveOutcome = "run" | "deny" | "parked";

/** The turn's live confirm, worker to host; one `confirm-closed` follows every `confirm`. */
export type HarnessConfirmMessage =
	| { type: "confirm"; confirmId: string; calls: HarnessLiveCall[] }
	| { type: "confirm-closed"; confirmId: string; outcome: HarnessLiveOutcome };

/** The user's answer to a live confirm, bound to its id and the ordered argument hashes it showed. */
export interface HarnessConfirmAnswer {
	confirmId: string;
	argsHashes: string[];
	run: boolean;
}

/** The host's verdict on a parked batch: only `run` runs it, and only once the session's calls still match. */
export interface HarnessTurnDecision {
	decision: HarnessApprovalDecision;
	calls: HarnessParkedCall[];
}

export type { HarnessTurnOutcome } from "../../shared/harness-conversation";

/** Why a turn ended early, when the host or a deadline ended it. */
export type HarnessStopCause = "wall-deadline" | "idle-deadline" | "unresponsive-worker" | "worker-stopped";

export interface HarnessTurnResult {
	runId: string;
	outcome: HarnessTurnOutcome;
	error?: string;
	/** Why the provider did not answer, when that is what `error` is about. */
	failure?: HarnessProviderFailure;
	/** Extensions that failed to load. A non-empty list fails the turn before it prompts. */
	extensionErrors: string[];
	piVersion: string;
	/** `version` of the session file header, for D2's version refusal. */
	sessionHeaderVersion?: number;
	sessionFile?: string;
	/** Messages in the session's context after the turn. */
	contextMessages: number;
	lastStopReason?: string;
	/** Without the hidden topic line. */
	lastText: string;
	/** The names that line held, when the turn ended on an answer long enough for a label. */
	topics?: string[];
	activeTools: string[];
	durationMs: number;
	stopCause?: HarnessStopCause;
	/** False when the turn ended before pi had the prompt; absent when nobody knows (the worker died). */
	promptSent?: boolean;
	/** The batch the turn parked for the user's approval. */
	parked?: HarnessParkedCall[];
	/** The session's token use and cost after the turn. */
	usage?: HarnessTurnUsage;
	/** MCP servers that offered no tool by the turn's end, and why (redacted). */
	mcp?: HarnessMcpProblem[];
}

/**
 * A message the user steers a running turn with. The worker emits `{ type: "steer_delivered", steerId }` when pi takes
 * it into the conversation; one the turn ends without taking was never sent, and the host queues it again.
 */
export interface HarnessSteer {
	id: string;
	text: string;
	images?: HarnessPromptImage[];
	/** Not typed by the user (another agent's message, a question notice): never let in once the turn waits for their decision. */
	from?: "agent";
	/** What the subagents whose results it carries spent: kept in the session as pi takes it. */
	spend?: HarnessSpend[];
	/** Told right before it, as a run's opening `levelNote` is. */
	levelNote?: string;
}

/** The event a turn emits when pi took steer `steerId` into its conversation, just before that user message's own events. */
export const STEER_DELIVERED = "steer_delivered";
/** pi wrote the assistant message that just ended to its session, as entry `entryId`. */
export const MESSAGE_STORED = "message_stored";
/** The host's own events: the worker of this turn has sent nothing for `silentMs`, and it sends again. */
export const WORKER_SILENT = "dev3_worker_silent";
export const WORKER_ANSWERS = "dev3_worker_answers";
/** A call left old meter lines out of its request, and its stamp, in the file by now, says how much they held. */
export const METER_CUT = "dev3_meter_cut";
/** An installed extension's agent part had a fault and the turn goes on without it (`extension-guard.ts`): `fault` says which. */
export const EXTENSION_FAULT = "dev3_extension_fault";

/**
 * A recall's answer: `cancelled` once pi can no longer take that steer (it left pi's queue, or never reached it), `taken`
 * once pi drained it at a step boundary, `not-running` when the worker runs no such turn any more.
 */
export type HarnessSteerCancelOutcome = "cancelled" | "taken" | "not-running";

/** A pi session event, as `host-event.ts` lets it out. */
export type HarnessEvent = { type: string } & Record<string, unknown>;

export type HostToWorker =
	| { op: "next-step"; runId: string }
	| { op: "turn"; request: HarnessTurnRequest }
	| { op: "abort"; runId: string; graceMs: number }
	/** The user's message for the running turn, delivered at its next step; ignored once the turn has ended. */
	| { op: "steer"; runId: string; steer: HarnessSteer }
	/** The user takes steer `steerId` back: answered with `steer-cancelled`, decided atomically with pi's next drain. */
	| { op: "cancel-steer"; requestId: string; runId: string; steerId: string }
	/** Stops the foreground step of turn `runId` for the user's pending steers `steerIds`: answered with `steer-interrupted`. */
	| { op: "interrupt-steer"; requestId: string; runId: string; steerIds: string[] }
	/** The user's Abort of one running call of turn `runId`: answered with `tool-aborted`. */
	| { op: "abort-tool"; requestId: string; runId: string; toolCallId: string }
	/** Ignored unless it names the confirm the turn is waiting on, with the same hashes in the same order. */
	| ({ op: "confirm-answer"; runId: string } & HarnessConfirmAnswer)
	/** The user sees that confirm now, or something else of the chat asks first: its time runs only while it is shown. */
	| { op: "confirm-shown"; runId: string; confirmId: string; shown: boolean }
	/** Memory and turn counters, for the recycle policy and the memory regression check. */
	| { op: "stats" }
	/** Load the pi chunk now; `loading-code` 0 says it is done, loaded or not. */
	| { op: "load" }
	/** The models this account can run: pi's built-in list and its `models.json`, narrowed to signed-in providers. */
	| { op: "models"; requestId: string }
	/** The providers this runtime can sign in to, and how. */
	| { op: "sign-in-providers"; requestId: string }
	/** Runs one provider sign-in into the account's auth.json; its prompts and events come back with `loginId`. */
	| { op: "sign-in"; loginId: string; providerId: string; method: HarnessSignInMethod; deviceId: string }
	/** The user's answer to a prompt; `cancel` rejects it, which ends the sign-in. `env`: an AWS profile prompt's extras. */
	| { op: "sign-in-answer"; loginId: string; promptId: string; value?: string; cancel?: boolean; env?: Record<string, string> }
	| { op: "sign-in-cancel"; loginId: string }
	/** Removes one provider's credential from the account. */
	| { op: "sign-out"; requestId: string; providerId: string }
	/** Renews one provider's sign-in when it is about to run out; the host then reads auth.json itself, no token is sent. */
	| { op: "renew-sign-in"; requestId: string; providerId: string }
	/** The user's Test connection of one approved MCP server: connect, list tools, close. */
	| { op: "mcp-probe"; requestId: string; server: HarnessMcpLaunch; secrets: string[] }
	/** The host's answer to the turn's `task-watch` call `callId`. */
	| { op: "task-watch-reply"; callId: string; reply: HarnessTaskWatchReply }
	/** The host's answer to the turn's `ask-user` call `callId`; for a blocking question, once its wait is over. */
	| { op: "ask-user-reply"; callId: string; reply: HarnessAskReply }
	/** The host's answer to the turn's `message-offer` call `callId`. */
	| { op: "message-offer-reply"; callId: string; reply: HarnessOfferReply }
	/** The host's answer to the turn's `image-gen` call `callId`: never a credential. */
	| { op: "image-gen-reply"; callId: string; reply: HarnessImageGenReply }
	/** The host's answer to the turn's `terminal` call `callId`. */
	| { op: "terminal-reply"; callId: string; reply: HarnessTerminalReply }
	/** The host's answer to the turn's `discussion` call `callId`. */
	| { op: "discussion-reply"; callId: string; reply: HarnessDiscussionReply }
	/** The host's answer to the turn's `topic` call `callId`. */
	| { op: "topic-reply"; callId: string; reply: HarnessTopicReply }
	/** The host's answer to the turn's `subagent` call `callId`: started, never finished. */
	| { op: "subagent-reply"; callId: string; reply: HarnessSubagentReply }
	/** The host's answer to the turn's `background-command` call `callId`. */
	| { op: "background-command-reply"; callId: string; reply: HarnessCommandReply };

/** What a running sign-in shows the user; the provider's own words, relayed as they come. */
export type HarnessSignInEvent =
	| { type: "info"; message: string; links: { url: string; label?: string }[] }
	| { type: "auth_url"; url: string; instructions?: string }
	| { type: "device_code"; userCode: string; verificationUri: string }
	| { type: "progress"; message: string };

export interface HarnessModelInfo {
	provider: string;
	id: string;
	name: string;
	contextWindow?: number;
	/** pi's `getSupportedThinkingLevels`, only for a model with reasoning. */
	thinkingLevels?: string[];
	/** The model takes image input (pi's `input` names "image"). */
	images?: true;
	/** GPT-6.3 Astra on a ChatGPT sign-in: it runs dev3's own window and token limits (`CHATGPT_ASTRA_LIMITS`). */
	chatgptAstra?: true;
	/** The Claude account's own model list was read and lacks it: never what a chat with no model runs. */
	unlisted?: true;
	/** The account's own model list could not be read: this is pi's catalog, so the account may lack the model. */
	unconfirmed?: true;
	/** dev3 reads no live list for this sign-in (an OpenAI API key, say): pi's catalog names the model, not the account. */
	catalogOnly?: true;
	/** The most the model may be given, where it is not its `contextWindow`, and who says so. */
	most?: { tokens: number; from: WindowSource };
}

/** Taken after a full GC. `heapUsedMb` is informational: JIT code makes it swing by tens of MB. */
export interface HarnessWorkerStats {
	heapUsedMb: number;
	turnsServed: number;
	/** Sessions created and not yet collected: one that outlives its turn is a leak. */
	liveSessions: number;
	/** Live JS objects, arrays and functions: flat across turns when nothing is retained. */
	liveObjects: number;
}

/** What opening a chat's stored session cost the worker's thread. Sizes only: never a name or a word of it. */
export interface HarnessSessionCost {
	bytes: number;
	entries: number;
	openMs: number;
	/** The worker's JS heap right after, its other chats and garbage included. */
	heapMb: number;
}

/** A process one of the worker's turns started; `exited` once it is gone itself, `closed` once nothing holds its output. */
export interface HarnessCommandNote {
	pid: number;
	state: "started" | "exited" | "closed";
	runId?: string;
}

export type WorkerToHost =
	| ({ type: "command" } & HarnessCommandNote)
	| { type: "batch-complete"; runId: string; leaf: string }
	| { type: "event"; runId: string; event: HarnessEvent }
	| { type: "result"; runId: string; result: HarnessTurnResult }
	| (HarnessConfirmMessage & { runId: string })
	/** An error outside any turn (an extension's stray timer). The worker keeps running. */
	| { type: "stray-error"; error: string }
	/** The ChatGPT model list could not be read (`catalogFailureReason`): the listing fell back to cache or the floor. */
	| { type: "catalog-error"; reason: string }
	/** How many code loads (the pi chunk, a turn's extensions) are running; they block the thread. */
	| { type: "loading-code"; depth: number }
	/** Sent every `HEARTBEAT_INTERVAL_MS` with the worker's own clock (design n4) and its JS heap, garbage included. */
	| { type: "heartbeat"; at: number; heapMb: number }
	| ({ type: "session-opened"; runId: string } & HarnessSessionCost)
	/** The worker's thread was held up; `from` and `to` by the clock. */
	| { type: "stall"; report: StallReport; from: number; to: number }
	| { type: "stats"; stats: HarnessWorkerStats }
	| { type: "models"; requestId: string; models?: HarnessModelInfo[]; error?: string }
	| { type: "sign-in-providers"; requestId: string; providers?: HarnessSignInProvider[]; error?: string }
	| { type: "sign-in-prompt"; loginId: string; prompt: HarnessSignInPrompt }
	/** The prompt is no longer wanted: the browser callback finished that step first. */
	| { type: "sign-in-prompt-closed"; loginId: string; promptId: string }
	| { type: "sign-in-event"; loginId: string; event: HarnessSignInEvent }
	| { type: "sign-in-done"; loginId: string; ok: boolean; cancelled?: boolean; error?: string }
	| { type: "sign-out"; requestId: string; error?: string }
	| { type: "steer-cancelled"; requestId: string; outcome: HarnessSteerCancelOutcome }
	| { type: "steer-interrupted"; requestId: string; outcome: HarnessSteerInterruptOutcome }
	| { type: "tool-aborted"; requestId: string; outcome: HarnessToolAbortOutcome }
	| { type: "renew-sign-in"; requestId: string; ready: boolean }
	| { type: "mcp-probe"; requestId: string; result: HarnessMcpTestResult }
	/** A `task_watch` call the running turn's model made; the host answers with `task-watch-reply`. */
	| { type: "task-watch"; runId: string; callId: string; call: HarnessTaskWatchHostCall }
	/** The running turn's model asks the user, or withdraws a question; answered with `ask-user-reply`. */
	| { type: "ask-user"; runId: string; callId: string; call: HarnessAskCall }
	/** An `image_gen` call; the host answers with `image-gen-reply`. `image-gen-cancel` stops the one still open. */
	| { type: "image-gen"; runId: string; callId: string; call: HarnessImageGenCall }
	| { type: "image-gen-cancel"; runId: string; callId: string }
	/** A `read_terminal` call; the host answers with `terminal-reply`. */
	| { type: "terminal"; runId: string; callId: string; call: HarnessTerminalCall }
	/** An `offer_task_message` or `show_permission_requests` call; the host answers with `message-offer-reply`. */
	| { type: "message-offer"; runId: string; callId: string; call: HarnessCardCall }
	/** A `reply_in_discussion` call; the host answers with `discussion-reply`. */
	| { type: "discussion"; runId: string; callId: string; call: HarnessDiscussionCall }
	/** A `manage_topic`, `settle_question` or `report_decision` call; the host answers with `topic-reply`. */
	| { type: "topic"; runId: string; callId: string; call: HarnessTopicCall }
	/** A `subagent` call: the host starts the child as a run of its own and answers with `subagent-reply`. */
	| { type: "subagent"; runId: string; callId: string; call: HarnessSubagentCall }
	/** A `bash` call for the background, or a `background_command` one; the host answers with `background-command-reply`. */
	| { type: "background-command"; runId: string; callId: string; call: HarnessCommandCall };

export const HEARTBEAT_INTERVAL_MS = 1_000;

/** The worker's static configuration, passed once as `workerData`. */
export interface HarnessWorkerData {
	/** Absolute path of the bundled pi chunk (`harness/pi-sdk.js`), or of pi-entry.ts in tests. */
	chunkPath: string;
	/** The account's pi config dir (`PI_CODING_AGENT_DIR`). */
	agentDir: string;
	/** The chunk's own copy of QuickJS (codemode); absent when pi runs from node_modules. */
	quickjsWasmPath?: string;
	/** The shell credentials pi must not see, for the commands a turn runs (`harnessToolEnv`). */
	toolEnv?: Record<string, string>;
	/** How long a synchronous command may hold the thread, normally and while code loads: it ends before its worker would. */
	syncCommandLimitMs?: { usual: number; loading: number };
	/** Account env pi alone needs (the AWS SDK reads its files from process.env): kept from the commands a turn runs. */
	piOnlyEnvKeys?: string[];
}
