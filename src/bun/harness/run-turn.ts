/**
 * One harness turn for one task, end to end on the host: the task's D2 folder, the run lock, the
 * ledger, the version refusal's input, and the deadlines. H4a's `harness` delivery arm calls this.
 */
import type { PaymentKind } from "../../shared/harness-accounts";
import type { HarnessMcpProblem } from "../../shared/harness-mcp";
import type { HarnessMcpLaunch } from "./mcp-servers";
import { failedAgentExtension } from "./trusted-tier";
import { harnessSkillsDir } from "./skill-catalog";
import { clearInput, recoveryFor, type RetryInput, type RetryPlan, saveInput, untoldDecision } from "./recovery";
import type { LongRetryPlan } from "./long-retry";
import { MAX_RETRIES, waitToRetry } from "./retry";
import { findHarnessSessionFile, readHarnessTranscript } from "./transcript";
import { worktreeIdentity } from "./continuation";
import { noteSubagentsQuit } from "./subagent-running";
import { changedSession, PLANNED_RESUME, sessionDigest, steerDigest, syncFile } from "./planned-restart";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { harnessTaskDataDir, type StorageProject } from "../../shared/project-storage";
import type { HarnessAccountWorker, HarnessTurnDeadlines } from "./account-worker";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { HarnessUnavailableError } from "./runner";
import { returnLostSteers } from "./lost-steers";
import { noteRequeued, promptStored, requeuePrompt, requeueUnsentInput } from "./unsent-prompt";
import { inboxLedgerState, removeInboxMessages } from "./inbox";
import { knownAnswerTopics, type ProfileTopic } from "../../shared/user-profile";
import { levelNote } from "./level-notes";
import { approvedCallId } from "./approvals";
import { LEDGER_FILE, type LedgerWords, type PlannedRestart, appendLedger, harnessSessionId, latestRun, type HarnessStoppedBy, type LedgerRecord, type PromptPiece, newestLedgerPiVersion, readLedger, returnedSteers, unfinishedRuns, accountReplayBoundary, type HarnessRunRoute } from "./ledger";
import { acquireRunLock, DEV3_INSTANCE, LOCK_TOUCH_MS } from "./lock";
import type { HarnessConfirmMessage, HarnessEvent, HarnessSpend, HarnessSystemPart, HarnessTurnDecision, HarnessTurnRequest, HarnessTurnResult } from "./protocol";
import type { TrustedExtensionRef } from "./trusted-extensions";
import type { HarnessTurnStats } from "../../shared/harness-conversation";
import type { HarnessAskCall, HarnessAskReply } from "./ask-user";
import type { HarnessQuestionNote } from "./question-note";
import { adoptLegacyQuestion } from "./questions";
import type { HarnessImageGenHost } from "./image-gen-tool";
import type { HarnessTerminalHost } from "./terminal-tool";
import type { HarnessOfferHost } from "./offer-tool";
import type { HarnessDiscussionCall, HarnessDiscussionReply } from "./discussion-tool";
import type { HarnessCommandCall, HarnessCommandReply } from "./background-bash";
import type { HarnessTopicCall, HarnessTopicReply } from "./topic-tool";
import type { HarnessSubagentCall, HarnessSubagentReply } from "./subagents";
import type { HarnessTaskWatchHost } from "./task-watch-tool";
import type { HarnessResponseStyle } from "../../shared/harness-response-style";
import { createLogger } from "../logger";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";

const log = createLogger("harness");

export class HarnessTaskBusyError extends Error {
	constructor(
		readonly taskId: string,
		readonly holder: { pid: number; runId: string } | null,
	) {
		super(
			holder
				? `Harness task ${taskId} is already running a turn (pid ${holder.pid}, run ${holder.runId})`
				: `Harness task ${taskId} is locked by another dev3`,
		);
		this.name = "HarnessTaskBusyError";
	}
}

/** The error of a turn stopped because another dev3 took its run lock over. */
export const HARNESS_LOCK_TAKEN_OVER = "another dev3 took over this task's run lock";

/** Another turn took these inbox messages between the read and the lock: nothing ran. */
export class HarnessInboxTakenError extends Error {
	constructor(readonly taskId: string) {
		super(`Harness task ${taskId}'s queued messages were already taken by another turn`);
		this.name = "HarnessInboxTakenError";
	}
}

export interface HarnessTaskTurn {
	dev3Home: string;
	project: StorageProject;
	task: { id: string; worktreePath: string; foreignCode?: boolean };
	worker: HarnessAccountWorker;
	prompt: string;
	input?: RetryInput;
	/** An edit's new text, kept if the turn dies before pi has it. */
	unsentEdit?: RetryInput;
	binding?: string;
	planned?: PlannedRestart;
	pendingSteers?: () => string[];
	pauseBatch?: (commit: () => void, resume: () => void) => (() => void) | null;
	retry?: RetryPlan;
	/** Goes on with a run that failed on something that passes, from what the session holds (`long-retry.ts`). */
	goOn?: LongRetryPlan;
	cancel?: AbortSignal;
	canRetry?: () => Promise<boolean>;
	/** Images sent with `prompt`, checked by the host. */
	images?: HarnessTurnRequest["images"];
	/** Compacts the session instead of sending `prompt` (the user's `/compact`). */
	compact?: HarnessTurnRequest["compact"];
	/** Replaces the newest user message instead of answering after it (the user's edit). */
	edit?: HarnessTurnRequest["edit"];
	/** How `prompt` was built from typed and pasted text: recorded in `run-start` for the view's split. */
	promptPieces?: readonly PromptPiece[];
	/** The inbox messages `prompt` was built from: named in `run-start`; their files go once pi had the prompt. */
	inboxIds?: readonly string[];
	model?: HarnessTurnRequest["model"];
	thinkingLevel?: HarnessTurnRequest["thinkingLevel"];
	/** The account, model and effort recorded in `run-start`; replies from another account lose their replay-only data. */
	route?: HarnessRunRoute;
	modelPicked?: true;
	subscriptionOnly?: HarnessTurnRequest["subscriptionOnly"];
	keepSubscription?: HarnessTurnRequest["keepSubscription"];
	/** What pays for the model as the turn starts, recorded in `run-start`. */
	payment?: PaymentKind;
	/** The account's context limits, read as the turn starts (H10c). */
	contextLimits?: HarnessTurnRequest["contextLimits"];
	/** The user's own token limits this turn runs on, read as it starts. */
	contextBudget?: HarnessTurnRequest["contextBudget"];
	projectTrusted?: boolean;
	taskEnv?: Record<string, string>;
	claudeDir?: string;
	extensionPaths?: string[];
	/** Installed agent parts (the trusted tier); the worker drops them on someone else's code. */
	trustedExtensions?: TrustedExtensionRef[];
	/** Approved MCP servers resolved for this turn, and those that could not be (a missing variable): noted in its run-end. */
	mcp?: { servers: HarnessMcpLaunch[]; secrets: string[]; problems: HarnessMcpProblem[] };
	/** What the user changed in this chat's context, as this turn goes out with it. */
	contextChoices?: HarnessTurnRequest["contextChoices"];
	appendSystemPrompt?: HarnessSystemPart[];
	/** The user's profile topics as the turn starts: what its answer may name, and the names of the levels it is told of. */
	profileTopics?: readonly ProfileTopic[];
	/** The user wrote this turn's message: what they changed under an answer goes beside it. */
	userWrote?: boolean;
	laterRules?: HarnessTurnRequest["laterRules"];
	handoffSummary?: string;
	responseStyle?: HarnessResponseStyle;
	subagentKinds?: HarnessTurnRequest["subagentKinds"];
	progress?: HarnessTurnRequest["progress"];
	progressReminders?: HarnessTurnRequest["progressReminders"];
	defaultTools?: string[];
	deadlines?: Partial<HarnessTurnDeadlines>;
	onEvent?: (event: HarnessEvent) => void;
	/** Called once the worker has the turn (so `worker.abort(runId)` reaches it); a throw here never breaks the turn. */
	onStarted?: (runId: string) => void;
	/**
	 * What the turn's opening note says about the agent's questions, decided under the lock from the ledger as it is
	 * then: the notices it tells, and the questions an edit leaves behind. A throw starts nothing.
	 */
	question?: (records: readonly LedgerRecord[]) => { note?: HarnessQuestionNote; told?: string[]; dropped?: string[]; droppedDiscussions?: string[]; droppedSubagents?: string[]; droppedCommands?: string[]; spend?: HarnessSpend[]; said?: LedgerWords[] };
	/** The host's answer to the turn's `ask_user` and `withdraw_question` calls. */
	onAskUser?: (runId: string, call: HarnessAskCall) => Promise<HarnessAskReply>;
	/** Stores what the turn's `reply_in_discussion` says. */
	onDiscussion?: (runId: string, call: HarnessDiscussionCall) => Promise<HarnessDiscussionReply>;
	/** A coordinator's primary conversation: its user messages are kept for topics, and the turn gets the topic tools. */
	topics?: true;
	/** The turn gets `describe_task`. */
	ownTask?: true;
	/** The turn gets `start_job`. */
	startsJobs?: true;
	/** Answers the turn's `manage_topic`, `settle_question` and `report_decision` calls. */
	onTopic?: (runId: string, call: HarnessTopicCall) => Promise<HarnessTopicReply>;
	/** Starts what the turn's `subagent` call asks for, beside it, from the turn's own request. */
	onSubagent?: (request: HarnessTurnRequest, call: HarnessSubagentCall) => Promise<HarnessSubagentReply>;
	/** Starts, shows or stops a background command of the chat. */
	onCommand?: (runId: string, call: HarnessCommandCall) => Promise<HarnessCommandReply>;
	/** The turn's numbers as it ends: recorded in its `run-end` for the view's turn footer. Awaited before the run-end is written: the caller may read the session once more for the final numbers. */
	stats?: () => HarnessTurnStats | undefined | Promise<HarnessTurnStats | undefined>;
	/** Who asked the turn to stop, if anyone: recorded in its `run-end`, the one source of a held queue. */
	stoppedBy?: () => HarnessStoppedBy | null;
	/** The steers handed to this run that pi never took, asked once it ended: its `run-end` queues them again. */
	undeliveredSteers?: () => readonly string[];
	/** Park a batch with a call that can change things for the user's approval (H4b-2a). */
	approvals?: HarnessTurnRequest["approvals"];
	/** How long such a batch first waits for the user inside the turn (H4b-2b); 0 or absent parks at once. */
	liveConfirmMs?: number;
	/** The turn's live confirm opening and closing; answers go back through `worker.answerConfirm`. */
	onConfirm?: (message: HarnessConfirmMessage) => void;
	/** A coordinator's primary conversation: the digest the turn carries and the host's answer to its `task_watch` calls. */
	taskWatch?: HarnessTaskWatchHost;
	/** Stores what the turn's `offer_task_message` proposes; absent, the tool does not exist. */
	messageOffers?: HarnessOfferHost;
	/** Image generation as this turn starts; absent, the tool does not exist. */
	imageGen?: HarnessImageGenHost;
	/** The task's terminal, read as this turn starts; absent or without one, the tool does not exist. */
	terminal?: HarnessTerminalHost;
	/**
	 * What becomes of the batch the last turn parked, decided under the task's lock from the ledger as it is then
	 * (review 2577 N1). A throw starts nothing: the lock is released and the caller hears it.
	 */
	decide?: (records: readonly LedgerRecord[]) => Promise<HarnessTurnDecision | undefined>;
	/** The worktree's commit: recorded with a parked batch, which expires once it moves. */
	headSha?: (worktreePath: string) => Promise<string | null>;
}

const committedRestarts = new Set<string>();
const activeRuns = new Map<string, string>();

/** dev3 is on its way out, on purpose: its turns were not cut off by a fault of their own, and the next start goes on with them. */
export function recordHarnessQuit(): void {
	for (const [runId, dir] of activeRuns) {
		if (committedRestarts.has(runId)) continue;
		try {
			appendLedger(dir, { type: "recovery", runId, state: "quit", at: new Date().toISOString() });
		} catch {
			// Each task has its own ledger. One unavailable directory must not skip the others.
		}
	}
	noteSubagentsQuit();
}

function cancelledTurn(runId: string, piVersion: string): HarnessTurnResult {
	return { runId, piVersion, outcome: "aborted", extensionErrors: [], contextMessages: 0, lastText: "", durationMs: 0, activeTools: [], promptSent: false };
}

/** Runs one turn under the task's lock. Throws `HarnessTaskBusyError` when another turn holds it. */
export async function runHarnessTaskTurn(turn: HarnessTaskTurn): Promise<HarnessTurnResult> {
	// Off means nothing on disk either, whoever handed us a worker.
	if (!isOwnHarnessEnabled()) {
		throw new HarnessUnavailableError("disabled", `${OWN_AGENT_NAME} is off (Settings → Advanced Experience)`);
	}
	const dir = harnessTaskDataDir(turn.dev3Home, turn.project, turn.task.id);
	mkdirSync(dir, { recursive: true });
	const { planned } = turn;
	if (planned && !/^[a-f0-9-]{36}$/.test(planned.runId)) throw new Error("Invalid restart run");
	const runId = planned?.runId ?? randomUUID();
	const acquired = acquireRunLock(dir, runId);
	if (!acquired.ok) throw new HarnessTaskBusyError(turn.task.id, acquired.holder);
	const { lock } = acquired;
	let thaw: (() => void) | null = null;
	const resume = () => thaw?.();
	let lockLost = false;
	let lastPulse = Date.now();
	const cancelled = () => {
		if (!activeRuns.has(runId)) return;
		try {
			appendLedger(dir, { type: "recovery", runId, at: new Date().toISOString(), state: "cancelled" });
		} catch {
			// Stop must reach the worker even if its ledger is full.
			try { clearInput(dir); } catch { /* The ordinary run-end still records stoppedBy. */ }
		}
	};
	// Another dev3 took the lock over (ours went untouched past the stale window): stop writing.
	let over = false;
	const toucher = setInterval(async () => {
		if (lockLost) return;
		const held = await lock.touchLater();
		if (over || lockLost) return;
		if (held) {
			if (activeRuns.has(runId) && turn.input && Date.now() - lastPulse >= 60_000) {
				lastPulse = Date.now();
				try { appendLedger(dir, { type: "run-pulse", runId, at: new Date(lastPulse).toISOString() }); } catch { /* A stale request stays paused. */ }
			}
			return;
		}
		lockLost = true;
		turn.worker.abort(runId);
	}, LOCK_TOUCH_MS);
	try {
		if (!planned) returnLostSteers(dir, turn.task.id);
		let records = readLedger(dir);
		const { retry } = turn;
		const sessionId = harnessSessionId(turn.task.id, records);
		const directory = worktreeIdentity(turn.task.worktreePath);
		const identity = turn.task.foreignCode || !turn.model ? undefined : directory;
		const previous = latestRun(records);
		if (planned) {
			const refused =
				previous?.start.runId !== runId || previous.marked("cancelled") || JSON.stringify(previous.planned?.point) !== JSON.stringify(planned) ? "run-changed"
				: !turn.model || !turn.binding || planned.binding !== turn.binding ? "chat-settings"
				: planned.steerDigest !== steerDigest(dir, planned.steers) ? "waiting-messages"
				: changedSession(planned, findHarnessSessionFile(dir, sessionId) ?? undefined, turn.task.worktreePath) ??
					(!(await turn.canRetry?.()) ? "account-or-approvals" : null);
			if (refused) throw new Error(`The planned restart could not be verified: ${refused}`);
		}
		if (retry) {
			const transcript = await readHarnessTranscript(dir, sessionId);
			const current = recoveryFor(dir, records, transcript.messages, retry.continuation ? findHarnessSessionFile(dir, sessionId) : null);
			const eligible = retry.continuation
				? retry.automatic && identity && identity === retry.continuation.worktree && current?.plan.continuation?.file === retry.continuation.file
				: current?.view.action === "retry";
			const replaced = retry.automatic && retry.checkpoint?.worktree && identity !== retry.checkpoint.worktree;
			if (!current || !eligible || replaced || current.plan.runId !== retry.runId || current.plan.entryId !== retry.entryId ||
				(retry.automatic && (!current.plan.automatic || current.plan.attempt !== retry.attempt || retry.checkpoint?.binding !== turn.binding)) ||
				!(await turn.canRetry?.())) throw new Error("This reply is no longer available to retry");
		}
		const { goOn } = turn;
		if (goOn && (previous?.start.runId !== goOn.runId || !(await turn.canRetry?.()))) throw new Error("This reply is no longer available to retry");
		const inboxIds = planned ? previous?.start.inbox ?? [] : turn.inboxIds ?? [];
		const { taken } = inboxLedgerState(records);
		if (!planned && inboxIds.some((id) => taken.has(id))) throw new HarnessInboxTakenError(turn.task.id);
		const said = planned ? undefined : await turn.decide?.(records);
		const untold = said || planned || turn.edit || !previous?.start.decided ? undefined : untoldDecision(records, (await readHarnessTranscript(dir, sessionId)).messages);
		const decision = said ?? (untold && { decision: untold.decision, calls: untold.calls });
		const clicked = said ? said.decision === "run" || said.decision === "deny" : !!retry && !!untold?.clicked;
		if (!planned) records = adoptLegacyQuestion(dir, records);
		const question = (planned ? undefined : turn.question?.(records)) ?? {};
		if (!planned && !retry && !goOn) await requeueUnsentInput(dir, turn.task.id, turn.input);
		const expected = retry ?? planned ?? goOn;
		if (lockLost || !lock.touch() || (expected && (turn.cancel?.aborted || latestRun(readLedger(dir))?.start.runId !== expected.runId))) throw new Error("This turn no longer owns the conversation");
		const at = new Date().toISOString();
		let checkpoint = planned || goOn ? previous?.start.checkpoint : retry?.checkpoint;
		if (!planned && !retry && !goOn && turn.input && turn.binding) {
			const input = turn.edit || question.note?.dismissed.length ? { ...turn.input, storedOnly: true as const } : turn.input;
			checkpoint = { ...saveInput(dir, input, turn.binding, at), worktree: identity };
		} else if (!retry && !planned && !goOn) clearInput(dir);
		if (acquired.tookOver) {
			appendLedger(dir, { type: "lock-takeover", at: new Date().toISOString(), previous: acquired.tookOver, instance: DEV3_INSTANCE });
		}
		// A planned restart transfers the existing run. Only other unfinished runs died with the old host.
		for (const deadRun of unfinishedRuns(records)) {
			if (deadRun === runId) continue;
			// It never went on after its planned restart, or dev3 died before pi took them: they wait in the queue again.
			const back = [...(previous?.start.runId === deadRun ? previous.planned?.point.steers ?? [] : []), ...returnedSteers(records, deadRun)];
			appendLedger(dir, {
				type: "run-end",
				runId: deadRun,
				at: new Date().toISOString(),
				outcome: "interrupted",
				stopCause: "worker-stopped",
				error: "dev3 exited during this turn",
				piVersion: "",
				...(back.length ? { steersUndelivered: back } : {}),
			});
		}
		const consume = () => {
			committedRestarts.delete(runId);
			appendLedger(dir, { type: "restart-resumed", runId, at: new Date().toISOString() });
			syncFile(join(dir, LEDGER_FILE));
		};
		// A click on Run or Don't run is no message, and a run that goes on has its message behind it already.
		const opens = turn.userWrote && !planned && !goOn && !turn.compact && !retry?.entryId && !retry?.continuation && !clicked;
		const levels = opens ? levelNote(records, turn.profileTopics, { fresh: true, ...(turn.edit || retry ? { resent: previous?.start.runId } : {}) }) : undefined;
		if (planned) consume();
		else appendLedger(dir, {
			type: "run-start",
			runId,
			at,
			...(checkpoint ? { checkpoint } : !retry ? { reviewOnly: true as const } : {}),
			...(goOn ? { longRetry: { attempt: goOn.attempt, origin: goOn.origin } } : {}),
			...(retry?.automatic ? { retries: retry.attempt } : {}),
			...(retry?.continuation ? { continuation: true as const, before: { inbox: previous?.start.before?.inbox ?? previous?.start.inbox ?? [], steers: retry.continuation.steers ?? [] } } : {}),
			...(checkpoint ? { goesOn: true as const } : {}),
			pid: process.pid,
			instance: DEV3_INSTANCE,
			piVersion: turn.worker.piVersion || undefined,
			...(inboxIds.length ? { inbox: [...inboxIds] } : {}),
			...(turn.promptPieces?.length ? { prompt: [...turn.promptPieces] } : {}),
			...(question.told?.length ? { told: question.told } : {}),
			...(levels ? { levels: levels.told } : {}),
			...(question.dropped?.length ? { droppedQuestions: question.dropped } : {}),
			...(question.droppedDiscussions?.length ? { droppedDiscussions: question.droppedDiscussions } : {}),
			...(question.droppedSubagents?.length ? { droppedSubagents: question.droppedSubagents } : {}),
			...(question.droppedCommands?.length ? { droppedCommands: question.droppedCommands } : {}),
			...(question.said?.length ? { said: question.said } : {}),
			...(turn.topics ? { showsTopics: true as const } : {}),
			...(turn.topics && !turn.task.foreignCode && !turn.compact ? { matters: true as const } : {}),
			...(decision ? { decided: { ...decision, at: untold?.at ?? at, ...(clicked ? { clicked: true as const } : {}) } } : {}),
			...(turn.route ? { route: turn.route } : {}),
			...(turn.modelPicked ? { modelPicked: true as const } : {}),
			...(turn.subscriptionOnly ? { subscriptionOnly: true as const } : {}),
			...(turn.payment ? { payment: turn.payment } : {}),
		});
		// Cut off before its first word, it goes on from where the last one stood: the session has not changed since.
		if (retry?.continuation) appendLedger(dir, { type: "continuation-point", runId, at, point: retry.continuation });
		const replayBefore = turn.route ? accountReplayBoundary(records, turn.route.accountId, Date.parse(at)) : null;
		activeRuns.set(runId, dir);
		turn.cancel?.addEventListener("abort", cancelled);
		turn.cancel?.addEventListener("abort", resume);
		if (turn.cancel?.aborted) cancelled();
		let observedWork = false;
		const approvedCalls = new Set(decision?.decision === "run" ? decision.calls.map((call) => approvedCallId(call.toolCallId)) : []);
		// Read as the turn starts; every call checks the setting again. Unreadable is off.
		const imageGen = turn.imageGen && !turn.task.foreignCode && !turn.compact && (await turn.imageGen.enabled().catch(() => false)) ? turn.imageGen : undefined;
		// Every call checks again, so a terminal that closes during the turn is a plain refusal.
		const terminal = turn.terminal && !turn.compact && (await turn.terminal.enabled().catch(() => false)) ? turn.terminal : undefined;
		const request: HarnessTurnRequest = {
			runId,
			taskId: turn.task.id,
			cwd: turn.task.worktreePath,
			sessionDir: dir,
			sessionId,
			...(checkpoint ? { checkpoint: true as const, worktreeIdentity: identity } : {}),
			...(planned ? { planned: { ...planned, crashBoundary: previous?.boundary?.point }, retries: previous?.retries } : {}),
			...(retry?.continuation ? { continuation: retry.continuation } : {}),
			...(retry?.checkpoint ? { retrySince: retry.checkpoint.origin } : {}),
			...(retry?.entryId ? { resumeEntryId: retry.entryId } : {}),
			...(retry?.automatic ? { retries: retry.attempt } : {}),
			// The wait was the retry: one request, and the short retries only once it is answered.
			...(goOn ? { goOn: { since: goOn.origin }, retries: MAX_RETRIES } : {}),
			prompt: retry?.continuation ? "" : turn.prompt,
			...(!retry?.continuation && turn.images?.length ? { images: turn.images } : {}),
			...(turn.compact ? { compact: turn.compact } : {}),
			...(turn.edit ? { edit: turn.edit } : {}),
			model: turn.model,
			...(turn.subscriptionOnly ? { subscriptionOnly: true as const } : {}),
			...(turn.keepSubscription ? { keepSubscription: true as const } : {}),
			...(turn.thinkingLevel ? { thinkingLevel: turn.thinkingLevel } : {}),
			...(replayBefore !== null ? { dropReplayBefore: replayBefore } : {}),
			...(turn.contextLimits ? { contextLimits: turn.contextLimits } : {}),
			...(turn.contextBudget ? { contextBudget: turn.contextBudget } : {}),
			foreignCode: turn.task.foreignCode === true,
			projectTrusted: turn.projectTrusted,
			taskEnv: { DEV3_TASK_ID: turn.task.id, ...turn.taskEnv },
			...(turn.claudeDir ? { claudeDir: turn.claudeDir } : {}),
			extensionPaths: turn.extensionPaths,
			skillPaths: [harnessSkillsDir(turn.dev3Home)],
			...(turn.trustedExtensions?.length ? { trustedExtensions: turn.trustedExtensions } : {}),
			...(turn.mcp?.servers.length ? { mcpServers: turn.mcp.servers, mcpSecrets: turn.mcp.secrets } : {}),
			...(turn.approvals ? { approvals: turn.approvals, ...(turn.liveConfirmMs ? { liveConfirmMs: turn.liveConfirmMs } : {}) } : {}),
			...(turn.contextChoices ? { contextChoices: turn.contextChoices } : {}),
			...(decision ? { decision } : {}),
			appendSystemPrompt: turn.appendSystemPrompt,
			...(turn.laterRules ? { laterRules: turn.laterRules } : {}),
			...(turn.handoffSummary ? { handoffSummary: turn.handoffSummary } : {}),
			...(turn.responseStyle ? { responseStyle: turn.responseStyle } : {}),
			...(turn.subagentKinds !== undefined ? { subagentKinds: turn.subagentKinds } : {}),
			...(turn.progress ? { progress: turn.progress } : {}),
			...(turn.progressReminders === false ? { progressReminders: false as const } : {}),
			...(question.note ? { questionNote: question.note } : {}),
			...(levels ? { levelNote: levels.text } : {}),
			...(turn.taskWatch ? { taskWatch: { digest: true } } : {}),
			...(turn.topics && !turn.task.foreignCode && !turn.compact ? { topics: true as const } : {}),
			...(turn.ownTask && !turn.compact ? { ownTask: true as const } : {}),
			...(turn.startsJobs && !turn.compact ? { startsJobs: true as const } : {}),
			...(turn.messageOffers && !turn.task.foreignCode ? { messageOffers: true as const } : {}),
			...(imageGen ? { imageGen: true as const } : {}),
			...(terminal ? { terminal: true as const } : {}),
			defaultTools: turn.defaultTools,
			newestLedgerPiVersion: newestLedgerPiVersion(records),
			...(question.spend?.length ? { spend: question.spend } : {}),
		};
		const dispatch = () => turn.worker.runTurn(
			request,
			(event) => {
				if (event.type === PLANNED_RESUME) {
					log.warn("A chat did not resume in place after a restart", { taskId: turn.task.id.slice(0, 8), runId: runId.slice(0, 8), how: event.how, why: event.why });
					return;
				}
				// An approved call is the user's decision at work, which the run-start tells: not a step of the agent's.
				if ((event.type === "tool_execution_start" && !approvedCalls.has(String(event.toolCallId))) || (event.type === "message_update" && (event.assistantMessageEvent as { delta?: string })?.delta)) observedWork = true;
				turn.onEvent?.(event);
			},
			turn.deadlines,
			turn.onConfirm,
			turn.taskWatch?.call,
			(leaf, next) => {
				if (!turn.pauseBatch || !directory || !turn.binding || !turn.model || turn.cancel?.aborted || lockLost) return next();
				const binding = turn.binding;
				let committed = false;
				const commit = () => {
					const file = findHarnessSessionFile(dir, sessionId);
					if (!file || !lock.touch() || worktreeIdentity(turn.task.worktreePath) !== directory || !turn.worker.piVersion ||
						turn.cancel?.aborted || latestRun(readLedger(dir))?.start.runId !== runId) throw new Error("Cannot save this chat for restart");
					syncFile(file);
					const steers = turn.pendingSteers?.() ?? [];
					// The worker may write a cache warm-up at any moment, so only these bytes are saved.
					const { size } = statSync(file);
					const point: PlannedRestart = {
						format: 1, runId, leaf, file: sessionDigest(file, size), size, binding, worktree: directory,
						piVersion: turn.worker.piVersion, steers, steerDigest: steerDigest(dir, steers), ...(turn.topics ? { topics: true as const } : {}),
					};
					appendLedger(dir, { type: "planned-restart", runId, at: new Date().toISOString(), point });
					committed = true;
					committedRestarts.add(runId);
					syncFile(join(dir, LEDGER_FILE));
				};
				thaw = turn.pauseBatch(commit, () => {
					thaw = null;
					if (committed) {
						try { consume(); } catch { turn.worker.abort(runId); return; }
					}
					if (!turn.cancel?.aborted) next();
				});
				if (!thaw && !turn.cancel?.aborted) next();
			},
			turn.onAskUser ? (call) => turn.onAskUser!(runId, call) : undefined,
			turn.messageOffers?.call,
			turn.onDiscussion ? (call) => turn.onDiscussion!(runId, call) : undefined,
			turn.onSubagent ? (call) => turn.onSubagent!(request, call) : undefined,
			imageGen ? (call, signal) => imageGen.call({ runId, worktreePath: turn.task.worktreePath, dir, attachments: request.images ?? [] }, call, signal) : undefined,
			turn.onCommand ? (call) => turn.onCommand!(runId, call) : undefined,
			terminal?.call,
			turn.onTopic ? (call) => turn.onTopic!(runId, call) : undefined,
		);
		const delay = retry?.automatic && retry.due ? Math.max(0, retry.due - Date.now()) : 0;
		const delayed = delay && retry && turn.cancel ? { attempt: retry.attempt, due: retry.due, signal: turn.cancel } : null;
		const running = delayed ? null : dispatch();
		// Said before `onStarted`: the worker has no run to steer until the wait is over.
		if (delayed) turn.onEvent?.({ type: "auto_retry_start", attempt: delayed.attempt, maxAttempts: MAX_RETRIES, delayMs: delay });
		try {
			turn.onStarted?.(runId);
		} catch {
			// The turn is the worker's now: a caller's bookkeeping failing must not strand it without its lock.
		}
		let result: HarnessTurnResult;
		if (delayed) {
			const { attempt, due, signal } = delayed;
			appendLedger(dir, { type: "recovery", state: "waiting", runId, at, attempt, due });
			await waitToRetry(delay, signal);
			const allowed = await turn.canRetry?.().catch(() => false);
			if (signal.aborted || !allowed || lockLost || !lock.touch() || !isOwnHarnessEnabled() || latestRun(readLedger(dir))?.start.runId !== runId) result = cancelledTurn(runId, turn.worker.piVersion);
			else {
				appendLedger(dir, { type: "recovery", state: "attempt", runId, at: new Date().toISOString(), attempt });
				const dispatched = dispatch();
				turn.onEvent?.({ type: "retry_dispatched" });
				result = await dispatched;
			}
		} else result = await running!;
		resume();
		if (planned) result = { ...result, promptSent: true };
		const stoppedBy = turn.stoppedBy?.() ?? null;
		const carried = !planned && !goOn && !turn.compact && !decision && !retry?.entryId && !retry?.continuation;
		const lost = carried && result.outcome !== "settled" && result.promptSent !== false && !(await promptStored(dir, sessionId, retry?.checkpoint?.origin ?? at));
		// Steers close first: the last usage read below must not widen the window in which one reaches an ended turn.
		const undelivered = turn.undeliveredSteers?.() ?? [];
		const stats = await Promise.resolve(turn.stats?.()).catch(() => undefined);
		const head = result.parked ? await (turn.headSha?.(turn.task.worktreePath) ?? Promise.resolve(null)).catch(() => null) : null;
		if (lockLost || !lock.touch()) return { ...result, error: HARNESS_LOCK_TAKEN_OVER };
		const mcpProblems = [...(turn.mcp?.problems ?? []), ...(result.mcp ?? [])];
		const topics = result.outcome === "settled" && !stoppedBy ? knownAnswerTopics(result.topics ?? [], turn.profileTopics ?? []) : [];
		const failed = result.outcome === "error" ? failedAgentExtension(result.extensionErrors, turn.trustedExtensions ?? []) : null;
		// Queued messages wait again, and a stopped one returns to the composer. A direct one that failed stays in the
		// saved input, for its Retry. An edit has no saved input: its text goes to the queue.
		if (lost && (inboxIds.length || stoppedBy || result.outcome === "aborted")) result = { ...result, promptSent: false };
		else if (lost && turn.edit && turn.unsentEdit) {
			requeuePrompt(dir, turn.unsentEdit);
			noteRequeued(dir, runId);
		}
		try {
			// A worker can exit with its progress write missing. The host may still have observed output.
			if (observedWork && (result.outcome === "interrupted" || result.outcome === "error") && !latestRun(readLedger(dir))?.marked("partial")) {
				appendLedger(dir, { type: "recovery", state: "partial", runId, at: new Date().toISOString() });
			}
			appendLedger(dir, {
				type: "run-end",
				runId,
				at: new Date().toISOString(),
				outcome: result.outcome,
				stopCause: result.stopCause,
				error: result.error?.slice(0, 2_000),
				...(result.failure ? { failure: result.failure } : {}),
				// A refused turn ran no pi of ours on this session: recording our version would lower nothing, but say so.
				piVersion: result.outcome === "refused" ? "" : result.piVersion,
				sessionHeaderVersion: result.sessionHeaderVersion,
				...(result.promptSent === false ? { promptSent: false } : {}),
				...(stoppedBy ? { stoppedBy } : {}),
				...(result.parked ? { parked: { calls: result.parked, head, worktree: turn.task.worktreePath } } : {}),
				...(failed ? { extension: failed } : {}),
				...(stats ? { stats } : {}),
				...(topics.length ? { topics } : {}),
				...(undelivered.length ? { steersUndelivered: [...undelivered] } : {}),
				// Only a turn that reached pi tried its servers; a refused one says nothing about them.
				...(mcpProblems.length && result.promptSent !== false ? { mcp: mcpProblems } : {}),
			});
		} catch (error) {
			// The turn happened (a full disk, say); its run-end is missing, so the next turn closes it as interrupted.
			result.error ??= `the run ledger could not be written: ${String((error as Error)?.message ?? error)}`;
		}
		try {
			// A turn that never reached the prompt hands its messages back: they wait for the next one.
			if (result.promptSent !== false) removeInboxMessages(dir, inboxIds);
			if (checkpoint && (stoppedBy || result.outcome === "settled" || result.outcome === "aborted")) clearInput(dir);
		} catch {
			// The ledger names them as taken: the next read drops what is left.
		}
		return result;
	} finally {
		resume();
		turn.cancel?.removeEventListener("abort", resume);
		turn.cancel?.removeEventListener("abort", cancelled);
		committedRestarts.delete(runId);
		activeRuns.delete(runId);
		over = true;
		clearInterval(toucher);
		lock.release();
	}
}
