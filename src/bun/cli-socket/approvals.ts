import { type ApprovalQueuePosition, approvalBatchField, soundBatchField } from "../../shared/approval-batch";
import type { AgentMessageSource, Project, ResetKeptBranch, Task, TaskPriority, TaskResetConsent, TaskResetResult, TaskStatus } from "../../shared/types";
import { agentReplyCommand, seqIsShared } from "../../shared/agent-message-envelope";
import { type ExternalSenderRequester, isExternalSenderRequester } from "../../shared/external-senders";
import { ACTIVE_STATUSES, DEFAULT_PRIORITY, agentLaunchTimes, coordinatorJobLaunchTimes, getPrimaryStopTarget, buildTaskDialogSubject, getTaskTitle, inUsersFolder, isAttachedRepoInTaskFolder, isCoordinatorTask, isOpsWorktreeTask, taskNeedsReset, taskResetConsent, taskUsesWorktree } from "../../shared/types";
import { formatTaskRefFor } from "../../shared/task-refs";
import { coordinatorDev3Default, coordinatorStartDefault, dev3Start } from "../../shared/coordinator-launch";
import { withoutHiddenLogin } from "../../shared/agent-live-models";
import { DEV3_AGENT_ID, DEV3_MODE_NEVER_ASK, dev3ConfigId, isDev3Variant, onDefaultDev3Account, parseDev3ConfigId, savedDev3Config, storedDev3Config } from "../../shared/dev3-agent";
import { isHarnessThinkingLevel } from "../../shared/harness-conversation";
import { getAllAgents } from "../agents";
import { noticeLaunchLimitPassed } from "../launch-limit-notice";
import { agentLaunchDialog, completionRequestsRestored, createAgentRequest, endDeclineSettling, getAgentRequestState, joinAgentRequest, markAgentRequestParked, outdatedCompletionRequest, recordCompletionCalledOff, resolveAgentRequest, restoredSettlement, setAgentLaunchDialog, setAgentRequestLaunchChoice, voidAgentRequest, type AgentRequestDecision, type AgentRequestDialog } from "../agent-requests";
import { assertCompletionNotTooEarly } from "../early-completion";
import * as data from "../data";
import { harnessConversationKey } from "../../shared/harness-chats";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { primaryChat } from "../harness-sender";
import { DEV3_HOME } from "../paths";
import { DESTRUCTIVE_APPROVAL_TARGET, type AgentApprovalNotAttached, type AgentApprovalPending, type AgentApprovalStatus, type DestructiveApprovalKind } from "../../shared/agent-approval";
import type { AgentLaunchChoice, AgentLaunchRequest, LaunchVariant } from "../../shared/types";
import { JOB_CLOSES_ITSELF } from "../first-coordinator";
import { coordinatorStartsOnDev3 } from "../coordinator-dev3-readiness";
import type { SuggestionTarget } from "../dev3-launch-suggestion";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { deliverLaunchHandoff } from "../agent-launch-handoff";
import { settleHandoff } from "../cut-off-start-outcome";
import type { StartRest } from "../../shared/pending-start";
import { getPushMessage, launchTaskWithAgentChoice, moveTask, moveTaskIf, noticeRefusedApproval, resetTaskToTodo } from "../rpc-handlers";
import { loadSettings } from "../settings";
import { isHalfRemovedWorktree, WorktreeHalfRemovedError } from "../worktree-leftover";
import { loadBoardTasks, resolveAgentMessageSource, resolveTaskAcrossProjects, resolveTaskFromParams } from "./task-resolution";
import { type ApprovalReason, approvalReasonFromParams, normalizeApprovalReason, withUserWords } from "../../shared/approval-reason";
import { awaitLaunchPreparation } from "./launch-preparation";
import { answerLater, detachedAsker } from "./approval-answers";
import { announceClosedWithoutDialog } from "./closed-without-dialog";
import type { LaunchPreparationOutcome } from "../../shared/launch-preparation";
import type { ResolvedDependency } from "../../shared/task-dependencies";
import { log } from "./shared";

export function approvalStatusOf(kind: DestructiveApprovalKind, task: Task): AgentApprovalStatus {
	const known = getAgentRequestState(kind, task.id);
	return {
		kind,
		state: known.state,
		...(known.state === "answered" ? { approved: known.approved, ...(known.stale ? { stale: true } : {}), ...(known.newWork ? { newWork: true } : {}) } : {}),
		taskStatus: task.status,
		// A legacy To Do card that owns a worktree is already `todo`: only this
		// says whether the reset actually happened.
		...(kind === "reset" ? { resetNeeded: taskNeedsReset(task) } : {}),
	};
}

/**
 * The task straight from disk: `null` when it no longer exists,
 * `undefined` when the board could not be read (then nothing is concluded).
 */
async function liveTask(project: Project, taskId: string): Promise<Task | null | undefined> {
	try {
		return (await data.loadTasks(project)).find((t) => t.id === taskId) ?? null;
	} catch {
		return undefined;
	}
}

async function liveTaskStatus(project: Project, taskId: string): Promise<TaskStatus | null | undefined> {
	const live = await liveTask(project, taskId);
	return live && live.status;
}

function runEnded(status: TaskStatus | null | undefined): boolean {
	return status === null || status === "completed" || status === "cancelled";
}

/**
 * Closes the gap between reading the task and registering its request: a move
 * that lands in between already voided whatever was pending, so it could not
 * void this one. Re-read AFTER registering and void it here instead — before
 * any dialog is pushed for a task that is already done or gone.
 */
async function voidIfRunEndedMeanwhile(
	kind: "complete" | "cancel" | "reset" | "launch",
	project: Project,
	task: Task,
): Promise<void> {
	const status = await liveTaskStatus(project, task.id);
	// A launch may restart a finished task, so for it only a CHANGE into a
	// terminal status (or a deletion) ends what the dialog asked about.
	const ended = kind === "launch" ? status === null || (status !== task.status && runEnded(status)) : runEnded(status);
	if (ended) voidAgentRequest(kind, task.id);
}

/**
 * The agent is blocked on the user's answer, so its task is a question, not work.
 * Guarded moves, so a status someone else set in the meantime is never overwritten.
 * No badge: the ask itself is the cue, and it ends when the user answers.
 */
async function parkWhileAsking(project: Project, task: Task): Promise<void> {
	try {
		await moveTask({ taskId: task.id, projectId: project.id, newStatus: "user-questions", ifStatus: "in-progress", skipQuestionsBadge: true });
	} catch (err) {
		log.warn("Could not park the asking task in Has Questions", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}

/**
 * A waiting agent goes back to work. An agent that stopped waiting may have ended
 * its turn while parked, and its Stop hook (guarded on in-progress) moved nothing,
 * so the task takes the move that hook would have made.
 */
async function unparkAfterDecline(project: Project, task: Task, askerWaiting: boolean): Promise<void> {
	const newStatus = askerWaiting ? "in-progress" : getPrimaryStopTarget(project.autoReviewEnabled, task.taskType);
	try {
		await moveTask({ taskId: task.id, projectId: project.id, newStatus, ifStatus: "user-questions" });
	} catch (err) {
		log.warn("Could not move the declined task out of Has Questions", { taskId: task.id.slice(0, 8), newStatus, error: String(err) });
	}
}

/** A dev3 conversation that did not wait may still be in the turn it asked in. */
async function dev3TurnRuns(project: Project, task: Task): Promise<boolean> {
	if (!isDev3Variant(task) && !task.primaryChatId) return false;
	const { runLockLive } = await import("../harness/lock");
	return runLockLive(harnessTaskDataDir(DEV3_HOME, project, harnessConversationKey(task.id, primaryChat(task) ?? null)));
}

/** An agent's request stays the agent's after the user approves it; without a source task a person typed it. */
const completionActor = (params: Record<string, unknown>) => (params.sourceTaskId ? { launchSource: "agent" as const } : {});

/** Declines whose merge check already started: every waiter of one request runs this path. */
const declineChecksStarted = new Set<string>();

/**
 * The user said the task is not done: the merge that had landed by then gets the same
 * answer instead of asking a second time. Runs in the background, bounded, once per
 * request; the CLI hears the decline without waiting for git or the network.
 */
function settleDeclinedMergeInBackground(project: Project, task: Task, requestId: string): void {
	if (declineChecksStarted.has(requestId)) return;
	declineChecksStarted.add(requestId);
	const known = getAgentRequestState("complete", task.id);
	const declinedAt = known.state === "answered" && known.requestId === requestId ? known.resolvedAt : Date.now();
	void import("../lifecycle/activities")
		.then(({ settleDeclinedCompletionMerge }) => settleDeclinedCompletionMerge(project.id, task.id, requestId, declinedAt))
		.catch((err) => log.warn("Could not judge the merge a declined completion answers", { taskId: task.id.slice(0, 8), error: String(err) }))
		.finally(() => {
			endDeclineSettling(task.id, requestId);
			setTimeout(() => declineChecksStarted.delete(requestId), 60_000);
		});
}

/** Approved completions called off, by the decision every waiter shares: final for all of them, and told to the user once. */
const calledOffCompletions = new WeakSet<Promise<AgentRequestDecision>>();

/** Connections of every CLI waiting on a request: the original ask, retries, re-attaches. */
const waiterSignalsByRequestId = new Map<string, Set<AbortSignal | undefined>>();

function addWaiter(requestId: string, decision: Promise<unknown>, signal: AbortSignal | undefined): void {
	let waiters = waiterSignalsByRequestId.get(requestId);
	if (!waiters) {
		waiters = new Set();
		waiterSignalsByRequestId.set(requestId, waiters);
		// Kept past the answer: a card still moving to Has Questions, or a called-off completion, reads the set later.
		void decision.finally(() => setTimeout(() => waiterSignalsByRequestId.delete(requestId), 60_000));
	}
	waiters.add(signal);
}

/** A caller with no connection (an in-process call) counts as waiting. */
function askerStillWaiting(requestId: string): boolean {
	for (const signal of waiterSignalsByRequestId.get(requestId) ?? []) {
		if (!signal?.aborted) return true;
	}
	return false;
}

function isPendingRequest(kind: "complete" | "cancel" | "reset" | "launch", taskId: string, requestId: string): boolean {
	const state = getAgentRequestState(kind, taskId);
	return state.state === "pending" && state.requestId === requestId;
}

/**
 * Completion and cancellation: one blocking approval each, pushed to every
 * client and settled by the first answer.
 *
 * `attachOnly` is the re-attach a CLI makes after its socket dropped mid-wait.
 * It joins the live request or reports how it ended, and never creates one: only
 * completion requests outlive a restart, and opening a fresh dialog then would be a
 * second ask the agent never made.
 */
/** What each pending reset request asked to destroy, fixed when its dialog opened. */
const resetConsentByRequestId = new Map<string, TaskResetConsent>();

/**
 * One reset per approved request, shared by every waiter joined to it: the
 * original CLI, a retry, a re-attach after a dropped socket. Each must get the
 * same truthful outcome, never a second attempt or a false "nothing happened".
 */
const resetRunByRequestId = new Map<string, Promise<TaskResetResult>>();

export const SELF_COMPLETION_NOT_ALLOWED =
	"This task has not opted in to self-completion, so --force is refused and nothing changed. " +
	"Only the user, or the task that created this one, can grant that. " +
	"Run the command without --force to ask the user for approval.";

export async function requestDestructiveApproval(
	kind: DestructiveApprovalKind,
	params: Record<string, unknown>,
	signal?: AbortSignal,
): Promise<{ approved: boolean; task?: Task; stale?: boolean; newWork?: boolean; taskStatus?: TaskStatus | null; plainMove?: boolean; keptBranches?: ResetKeptBranch[] } | AgentApprovalNotAttached | AgentApprovalPending> {
	// Before the task is read: no ask joins or pushes a request not yet checked against the board.
	if (kind === "complete") await completionRequestsRestored();
	const { project, task } = await resolveTaskFromParams(params);
	// A clean To Do card, a draft, a completed/cancelled task: moving it to To Do
	// destroys nothing, so it stays the ordinary move it always was — no dialog.
	if (kind === "reset" && params.attachOnly !== true && !taskNeedsReset(task)) {
		const moved = await moveTask({ taskId: task.id, projectId: project.id, newStatus: "todo", enforceAllowedTransition: true });
		return { approved: true, task: moved, plainMove: true };
	}
	const targetStatus = DESTRUCTIVE_APPROVAL_TARGET[kind];
	// `--force`: the caller owns the decision, so no dialog and no window is needed.
	if (kind === "complete" && params.force === true && params.attachOnly !== true) {
		if (task.status === "completed" || task.status === "cancelled") {
			throw new Error(`Task is already ${task.status}`);
		}
		if (task.selfCompletion !== true) {
			throw new Error(SELF_COMPLETION_NOT_ALLOWED);
		}
		const forced = await moveTask({ taskId: task.id, projectId: project.id, newStatus: targetStatus, ...soundBatchField(params), ...completionActor(params) });
		await announceClosedWithoutDialog(params, forced);
		return { approved: true, task: forced };
	}
	if (kind === "complete" && params.attachOnly !== true && ACTIVE_STATUSES.includes(task.status)) {
		const closed = await closeJobInUsersFolder(project, task, params);
		if (closed) return { approved: true, task: closed };
	}
	const userAsked = kind === "complete" ? normalizeApprovalReason(params.userAsked) : null;
	if (kind === "complete" && params.attachOnly !== true && params.sourceTaskId === task.id && !runEnded(task.status)
		&& (getAgentRequestState("complete", task.id).state !== "pending" || outdatedCompletionRequest(task))) {
		await assertCompletionNotTooEarly(project, task, !!userAsked);
	}
	const push = getPushMessage();
	// Another task's agent asking: the dialog must name it, not this task's agent.
	const source = await resolveAgentMessageSource(params, task.id);
	// Seqs are per board, so the dialog names the asker's board, and says when it is this one.
	const sameBoard = !!source && (!source.projectId || source.projectId === project.id);
	const sourceBoard = !source ? null : sameBoard ? project.name
		: (await data.getProject(source.projectId!).catch(() => null))?.name ?? null;
	const dialog = {
		taskTitle: getTaskTitle(task),
		// Full read-only context (project, seq, priority, labels, overview)
		// so the user recognizes which task the prompt destroys.
		subject: buildTaskDialogSubject(task, project),
		// An owned Operations worktree is removed on reset, but its branch is kept.
		...(kind === "reset" && isOpsWorktreeTask(task) ? { branchKept: true } : {}),
		// Opening a To Do task shows its detail modal, which has no completion bar.
		...(kind === "complete" && !ACTIVE_STATUSES.includes(task.status) ? { noTaskView: true } : {}),
		// Completion says this through `noTaskView`.
		...(kind !== "complete" && !ACTIVE_STATUSES.includes(task.status) ? { notRunning: true } : {}),
		// No session and no worktree: approving only moves the card, so the dialog must not threaten deletion.
		...(kind !== "reset" && !taskNeedsReset(task) && !isAttachedRepoInTaskFolder(task) ? { nothingToDestroy: true } : {}),
		...(source ? { requester: { taskId: source.taskId, seq: source.seq, title: source.title ?? "", senderId: null, ...(source.variantIndex != null && source.seqShared ? { variantIndex: source.variantIndex } : {}), projectId: source.projectId ?? project.id, ...(sourceBoard ? { projectName: sourceBoard } : {}), ...(sameBoard ? { sameBoard } : {}) } } : {}),
		...approvalReasonFromParams(userAsked ? { reason: withUserWords(userAsked, params.reason) } : params, source ? { seq: source.seq, title: source.title ?? "" } : null),
		...approvalBatchField(params),
	};

	let request: { requestId: string; decision: Promise<AgentRequestDecision>; dialog?: AgentRequestDialog };
	if (params.attachOnly === true) {
		const joined = joinAgentRequest(kind, task.id);
		if (!joined) return { attached: false, status: approvalStatusOf(kind, task) };
		request = joined;
	} else {
		if (task.status === "completed" || task.status === "cancelled") {
			throw new Error(`Task is already ${task.status}`);
		}
		if (!push) {
			throw new Error("No app window is connected — cannot ask the user for approval");
		}
		if (kind === "complete") {
			// Judged on the task as it is now: it may have been rewritten, or asked about by another caller, during the lookups above.
			const live = await liveTask(project, task.id);
			if (live && live.description !== task.description) return { approved: false, stale: true, newWork: true };
			const outdated = live && outdatedCompletionRequest(live);
			if (outdated) resolveAgentRequest(outdated, { approved: false, stale: true, newWork: true });
		}
		// Kept ON the request, not just pushed: the push is a one-shot event, so a
		// renderer that reloads before answering can be handed it again on connect.
		request = createAgentRequest(kind, task.id, project.id, {
			dialog,
			...(kind === "complete" ? { persist: { run: taskResetConsent(task), description: task.description, ...(typeof params.sourceTaskId === "string" ? { sourceTaskId: params.sourceTaskId } : {}) } } : {}),
		});
		if (kind === "reset" && !resetConsentByRequestId.has(request.requestId)) {
			resetConsentByRequestId.set(request.requestId, taskResetConsent(task));
		}
		await voidIfRunEndedMeanwhile(kind, project, task);
	}
	const provenAsker = params.attachOnly !== true ? await detachedAsker(params) : null;
	// Read after the last await: the answer or new work can end a joined request meanwhile.
	const stillAsking = isPendingRequest(kind, task.id, request.requestId);
	const asker = stillAsking ? provenAsker : null;
	if (stillAsking && !asker) addWaiter(request.requestId, request.decision, signal);

	// Pushed on EVERY attempt, joined retries and re-attaches included. A retry
	// used to push nothing, so once a client lost the original dialog the request
	// became unreachable from the CLI side (h0x91b/dev-3.0#1669). Clients dedup by
	// `requestId`, so a dialog already on screen is untouched. A completion shows the
	// request's own dialog, never this caller's: the answer is bound to the text it was asked with.
	if (stillAsking) {
		push?.(kind === "complete" ? "agentCompletionRequested" : kind === "reset" ? "agentResetRequested" : "agentCancellationRequested", {
			requestId: request.requestId, taskId: task.id, projectId: project.id, ...(kind === "complete" && request.dialog ? request.dialog : dialog),
		});
	}

	// Only the task's own agent is blocked by its ask; a peer's ask leaves it working.
	const ownAgentAsks = params.sourceTaskId === task.id;
	if (stillAsking && ownAgentAsks && params.attachOnly !== true && task.status === "in-progress") {
		// Marked first: an answer during the move still moves the card back, since one task's moves run in order.
		markAgentRequestParked(request.requestId);
		await parkWhileAsking(project, task);
	}

	// A restored request is already being settled: joining it must not carry the answer out again.
	const settle = () => restoredSettlement(request.requestId) ?? settleDestructiveRequest({ kind, params, project, task, request });
	if (!asker) return settle();
	const ref = formatTaskRefFor(task.seq, project.id, asker.project.id);
	await answerLater({ asker, kind, ref, own: asker.task.id === task.id, requestId: request.requestId, ...approvalBatchField(params), settle });
	return { pending: true };
}

/** A completion request that outlived a restart is answered like any other. */
export function settleRestoredCompletion(
	project: Project,
	task: Task,
	request: { requestId: string; decision: Promise<AgentRequestDecision> },
) {
	return settleDestructiveRequest({ kind: "complete", params: {}, project, task, request });
}

/** Waits for the user's answer and carries it out. */
async function settleDestructiveRequest({ kind, params, project, task, request }: {
	kind: DestructiveApprovalKind;
	params: Record<string, unknown>;
	project: Project;
	task: Task;
	request: { requestId: string; decision: Promise<AgentRequestDecision> };
}): Promise<{ approved: boolean; task?: Task; stale?: boolean; newWork?: boolean; taskStatus?: TaskStatus | null; keptBranches?: ResetKeptBranch[] }> {
	const targetStatus = DESTRUCTIVE_APPROVAL_TARGET[kind];
	const { approved, stale, newWork, attachedRepo, parked, description, sourceTaskId } = await request.decision;
	const unpark = async () => {
		if (parked) await unparkAfterDecline(project, task, askerStillWaiting(request.requestId) || await dev3TurnRuns(project, task));
	};
	if (!approved) {
		resetConsentByRequestId.delete(request.requestId);
		if (kind === "complete" && !stale) settleDeclinedMergeInBackground(project, task, request.requestId);
		if (!stale || newWork) await unpark();
		if (!stale) return { approved: false };
		if (newWork) return { approved: false, stale: true, newWork: true };
		// Voided: the task finished or vanished by another path. Its live status lets
		// the CLI tell "already where you asked" apart from "ended some other way".
		const taskStatus = await liveTaskStatus(project, task.id);
		return { approved: false, stale: true, ...(taskStatus !== undefined ? { taskStatus } : {}) };
	}
	if (kind === "reset") {
		const { requestId } = request;
		let run = resetRunByRequestId.get(requestId);
		if (!run) {
			// Consent is bound to the run the dialog showed; the machine refuses a
			// different one and deletes nothing.
			const snapshot = resetConsentByRequestId.get(requestId);
			resetConsentByRequestId.delete(requestId);
			// `attachedRepo` stays the one seen when the dialog opened; only the checked one is approved for removal.
			run = snapshot
				? resetTaskToTodo({ taskId: task.id, projectId: project.id, consent: { ...snapshot, approvedAttachedRepo: attachedRepo ?? null } })
				: Promise.reject(new Error("The reset request lost its consent record, so the reset was not run. Ask again."));
			resetRunByRequestId.set(requestId, run);
			void run.catch(() => {}).finally(() => {
				setTimeout(() => resetRunByRequestId.delete(requestId), 60_000);
			});
		}
		const { task: reset, keptBranches } = await run;
		return { approved: true, task: reset, keptBranches };
	}
	// Every caller joined to this request lands here; a repeat move to the same
	// status is a no-op in the lifecycle machine.
	try {
		// Rows of one bulk call are answered together: they share one chime. A completion counts as its first asker's.
		const move = { taskId: task.id, projectId: project.id, newStatus: targetStatus, approvedAttachedRepo: attachedRepo ?? null, ...soundBatchField(params), ...completionActor(kind === "complete" ? { sourceTaskId } : params) };
		let calledOff = false;
		// A description rewritten since the ask is work the yes never saw. A finished task has nothing left to protect.
		const updated = kind === "complete"
			? await moveTaskIf(move, (fresh) => !(calledOff = calledOffCompletions.has(request.decision)
				|| (fresh.status !== "completed" && description !== undefined && fresh.description !== description)))
			: await moveTask(move);
		if (!calledOff) return { approved: true, task: updated };
		recordCompletionCalledOff(task.id, request.requestId);
		if (!calledOffCompletions.has(request.decision)) {
			calledOffCompletions.add(request.decision);
			await noticeRefusedApproval({ taskId: task.id, projectId: project.id })
				.catch((err) => log.warn("notice not shown", { error: String(err) }));
		}
		await unpark();
		return { approved: false, stale: true, newWork: true };
	} catch (err) {
		// The lifecycle hands back only the message, so the leftover is read off disk.
		if (task.worktreePath && taskUsesWorktree(project, task) && isHalfRemovedWorktree(task.worktreePath)) {
			throw new WorktreeHalfRemovedError(task.worktreePath, err instanceof Error ? err.message : String(err));
		}
		throw err;
	}
}

/**
 * The launcher's standing handoff text, as the CLI read it out of `--handoff-file`.
 * Only reaches a child when the request actually turns into a launch — a plain
 * board move carries it and ignores it.
 */
export function launcherHandoffNote(params: Record<string, unknown>): string | null {
	const raw = typeof params.handoffNote === "string" ? params.handoffNote.trim() : "";
	return raw ? raw : null;
}

export function launchSuggestionRequested(params: Record<string, unknown>): boolean {
	return params.agentId != null || params.configId != null;
}

/**
 * The agent/config a launch request suggests (`--agent`/`--config`), validated
 * BEFORE any dialog or placeholder task exists: a bad id must fail loudly, never
 * fall back to the default preset. Null when nothing was suggested.
 */
export async function resolveLaunchSuggestion(params: Record<string, unknown>, target?: SuggestionTarget): Promise<LaunchVariant | null> {
	if ("accountId" in params) throw new Error("Account selection is not supported for launch requests — the user picks the account in the approval dialog.");
	if (!launchSuggestionRequested(params)) return null;
	const { validateLaunchSuggestion } = await import("../cli-agent-spawn");
	return validateLaunchSuggestion({
		agentId: typeof params.agentId === "string" ? params.agentId : null,
		configId: typeof params.configId === "string" ? params.configId : null,
	}, target);
}

/**
 * Result of the agent-initiated launch approval flow.
 *
 * `launched` is one entry per task that actually started, in variant order — a
 * plain launch has exactly one. The seq is shared by the whole group, which is
 * why the address the requester must use lives per entry rather than being
 * derivable from the seq (see `agentReplyRef` and the
 * `address-a-peer-by-seq-unless-the-seq-is-shared` record).
 */
type LaunchApprovalOutcome =
	| { approved: false; stale?: true }
	| {
		approved: true;
		seq: number;
		title: string;
		launched: Array<{ variantIndex: number | null; replyCommand: string; preparation: LaunchPreparationOutcome }>;
		/** Dependencies still open when the launch was approved. */
		startedBlockedBy?: ResolvedDependency[];
	};

/**
 * Priority an agent-initiated launch starts on. A target that never had one set
 * (a scratch peer, or a task created without `--priority`) inherits the
 * requesting task's band, so a P0 agent's helpers do not sink to P3 — issue
 * #1496. An explicit priority on the target always wins, and the user can still
 * override either in the launch dialog. Unreadable requester ⇒ the plain default.
 */
async function resolveLaunchPriority(task: Task, requester: AgentMessageSource | ExternalSenderRequester): Promise<TaskPriority> {
	if (task.priority) return task.priority;
	if (isExternalSenderRequester(requester)) return DEFAULT_PRIORITY;
	try {
		const found = await resolveTaskAcrossProjects(requester.taskId);
		return found?.task.priority ?? DEFAULT_PRIORITY;
	} catch {
		return DEFAULT_PRIORITY;
	}
}

/** The asker's own board. A start-after `armedBy` stored before the field existed has none: read it from the task. */
async function resolveRequesterProjectId(requester: AgentMessageSource): Promise<string | undefined> {
	if (requester.projectId) return requester.projectId;
	try {
		return (await resolveTaskAcrossProjects(requester.taskId))?.project.id;
	} catch (err) {
		log.warn("Could not resolve the launch requester's board", { taskId: requester.taskId, error: String(err) });
		return undefined;
	}
}

/**
 * Ask the user to approve an agent-initiated launch, then perform it with the
 * agent/config/account/priority they picked in the dialog. Blocks until the user
 * answers, exactly like the completion approval — the requesting CLI waits on the
 * socket.
 *
 * The launched task's first message tells it who started it (`deliverLaunchHandoff`),
 * so the two agents can talk over the existing cross-task envelope.
 */
export async function requestAgentLaunchApproval(opts: {
	project: Project;
	task: Task;
	targetStatus: TaskStatus;
	/** A task's agent, or a registered external sender (`--as-sender`). */
	requester: AgentMessageSource | ExternalSenderRequester;
	/** The launcher's standing text, already read from its `--handoff-file`. */
	launcherNote?: string | null;
	/** Validated `--agent`/`--config` suggestion; only preselects the dialog. */
	suggested?: LaunchVariant | null;
	/** False when the requester can no longer take a report, so the launched agent gets no handoff note. */
	handoff?: boolean;
	/** Why the requester asks (`--reason`), already normalized. */
	reason?: ApprovalReason;
	/** The rest of the bulk call this start belongs to: asked about after a restart that cut this one off. */
	rest?: StartRest;
	/** The target's open dependencies: the dialog names them, the start is still the user's call. */
	openDependencies?: ResolvedDependency[];
	/** One CLI call asked to start several tasks: they ask one at a time, the dialog says which. */
	queuePosition?: ApprovalQueuePosition;
	/** The user approved this start ahead of time (a start-after "Start without asking"): no dialog, `suggested` launches. */
	preApproved?: boolean;
}): Promise<LaunchApprovalOutcome> {
	const { task, requester } = opts;
	// Read before any await. A dialog already open for this task is joined: launching beside it would ignore its answer.
	const skipDialog = opts.preApproved === true && getAgentRequestState("launch", task.id).state !== "pending";
	// A coordinator starts on its own setting, whether or not anybody watches the dialog.
	const coordinatorChoice = !opts.suggested && isCoordinatorTask(task) ? await coordinatorStart(task) : null;
	const named = (opts.suggested ? await heldToForeignMode(task, opts.suggested) : coordinatorChoice) ?? storedForeignChoice(task);
	const suggested = named && await onSettingsAccount(task, named);
	if (isExternalSenderRequester(requester) && opts.launcherNote) {
		throw new Error("--handoff-file does not apply with --as-sender: a sender's launch gets no handoff note.");
	}
	const defaultPriority = await resolveLaunchPriority(task, requester);
	let choice: AgentLaunchChoice;
	let limitPassed = false;
	if (skipDialog) {
		choice = { variants: [suggested ?? { agentId: null, configId: null }] };
	} else {
		// Dropped here too, not only in the dialog: an unwatched auto-approval launches this suggestion.
		const shown = suggested && withoutHiddenLogin(suggested, await getAllAgents());
		const answer = await askLaunchApproval({ ...opts, suggested: shown, defaultPriority });
		if (!answer.approved) return answer.stale ? { approved: false, stale: true } : { approved: false };
		// An auto-approval with no client watching carries no launch choice at all —
		// one default variant, and the inherited priority must still apply, so it is
		// resolved here, not in the dialog.
		choice = answer.launch ?? { variants: [{ agentId: null, configId: null }] };
		limitPassed = answer.limitPassed === true;
	}
	return performApprovedLaunch(opts, choice, defaultPriority, limitPassed);
}

/** The dev3 choice a task on someone else's code already holds: a chat being reopened is shown, and restarted, in its real mode. */
function storedForeignChoice(task: Task): LaunchVariant | null {
	const configId = task.foreignCode ? storedDev3Config(task) : null;
	return configId ? { agentId: DEV3_AGENT_ID, configId } : null;
}

/** An agent's suggestion never loosens permissions on someone else's code past what the task, or the Settings default, runs in. */
async function heldToForeignMode(task: Task, suggested: LaunchVariant): Promise<LaunchVariant> {
	const wanted = task.foreignCode && suggested.agentId === DEV3_AGENT_ID ? parseDev3ConfigId(suggested.configId) : null;
	if (wanted?.mode !== DEV3_MODE_NEVER_ASK) return suggested;
	const settings = await loadSettings();
	const held = parseDev3ConfigId(storedDev3Config(task) ?? (isCoordinatorTask(task) ? coordinatorDev3Default(settings, true) : savedDev3Config(settings)));
	return held ? { ...suggested, configId: dev3ConfigId(held.mode, wanted.model) } : suggested;
}

/** A dev3 start with no account of its own takes the one set in Settings, watched or not; a chat being reopened keeps its account. */
async function onSettingsAccount(task: Task, variant: LaunchVariant): Promise<LaunchVariant> {
	if (!isDev3Variant(variant) || task.accountId) return variant;
	return onDefaultDev3Account(variant, dev3Start(await loadSettings(), { coordinator: isCoordinatorTask(task), foreignCode: task.foreignCode }));
}

async function coordinatorStart(task: Task): Promise<LaunchVariant | null> {
	const [agents, settings] = await Promise.all([getAllAgents(), loadSettings()]);
	const usable = isDev3Variant(task) ? isOwnHarnessEnabled() : await coordinatorStartsOnDev3(settings, agents, task);
	return coordinatorStartDefault(agents, settings, usable, task);
}

/** The dialog of a job the user asked its coordinator for. Null: he chose not to start it now. */
export async function askJobLaunch(opts: { project: Project; task: Task; coordinator: Task; suggested: LaunchVariant; job: NonNullable<AgentLaunchRequest["job"]> }): Promise<AgentLaunchChoice | null> {
	const { project, task, coordinator, suggested, job } = opts;
	const answer = await askLaunchApproval({ project, task, suggested, job, targetStatus: "in-progress", defaultPriority: task.priority ?? DEFAULT_PRIORITY, requester: { taskId: coordinator.id, seq: coordinator.seq, title: getTaskTitle(coordinator), projectId: project.id } });
	if (!answer.approved) return null;
	if (answer.limitPassed) noticeLaunchLimitPassed(project, task, "started");
	return answer.launch ?? { variants: [suggested] };
}

/** A job in the user's own folder closes by itself once its answer is delivered: nothing there would be deleted, so nobody is asked. Null: ask as usual. */
async function closeJobInUsersFolder(project: Project, task: Task, params: Record<string, unknown>): Promise<Task | null> {
	const own = params.sourceTaskId === task.id;
	if (!task.coordinatorJob || !inUsersFolder(project, task) || (!own && task.status !== "review-by-user")) return null;
	if (own && isDev3Variant(task)) throw new Error(JOB_CLOSES_ITSELF);
	return moveTask({ taskId: task.id, projectId: project.id, newStatus: "completed", ...soundBatchField(params), ...completionActor(params) });
}

/** Show the launch dialog and wait for the user's answer (or the unwatched auto-approval). */
async function askLaunchApproval(opts: {
	project: Project;
	task: Task;
	targetStatus: TaskStatus;
	requester: AgentMessageSource | ExternalSenderRequester;
	suggested: LaunchVariant | null;
	defaultPriority: TaskPriority;
	reason?: ApprovalReason;
	openDependencies?: ResolvedDependency[];
	queuePosition?: ApprovalQueuePosition;
	job?: AgentLaunchRequest["job"];
}) {
	const { project, task, targetStatus, requester, suggested, defaultPriority } = opts;
	const push = getPushMessage();
	if (!push) {
		throw new Error("No app window is connected — cannot ask the user for approval");
	}

	// A launch is reversible, so an unanswered dialog approves itself rather than
	// pinning the requesting agent to a dead socket. The completion dialog
	// deliberately does not do this — it destroys a worktree.
	const askerProjectId = isExternalSenderRequester(requester) ? undefined : await resolveRequesterProjectId(requester);
	const settings = await loadSettings();
	const launchTimes = opts.job ? coordinatorJobLaunchTimes(settings) : agentLaunchTimes(settings);
	const joining = getAgentRequestState("launch", task.id).state === "pending";
	const subject = buildTaskDialogSubject(task, project);
	const asker = isExternalSenderRequester(requester)
		? { taskId: null, seq: null, title: requester.label, senderId: requester.senderId }
		: { taskId: requester.taskId, seq: requester.seq, title: requester.title ?? null, senderId: null };
	const { requestId, decision, autoApproveAt } = createAgentRequest(
		"launch",
		task.id,
		project.id,
		{ ...launchTimes, dialog: { taskTitle: getTaskTitle(task), subject, requester: asker, ...(opts.reason ? { reason: opts.reason } : {}) } },
	);
	// Seeds what an unwatched auto-approval launches. A joined retry must not
	// overwrite a pick the user may already have made in the open dialog.
	if (suggested && !joining) setAgentRequestLaunchChoice(requestId, { variants: [suggested] });
	await voidIfRunEndedMeanwhile("launch", project, task);
	// Pushed on EVERY attempt, joined retries included — see the note on
	// `task.requestCancellation`. Clients dedup by `requestId`, so a dialog that
	// is already on screen is untouched and nothing here re-arms the countdown.
	setAgentLaunchDialog({
		requestId,
		taskId: task.id,
		projectId: project.id,
		taskTitle: getTaskTitle(task),
		targetStatus,
		scratch: task.scratch === true,
		...(task.foreignCode ? { foreignCode: true } : {}),
		...(isCoordinatorTask(task) ? { coordinator: true } : {}),
		...(isExternalSenderRequester(requester)
			? { requesterSeq: 0, requesterTitle: requester.label, requesterSender: requester }
			: { requesterSeq: requester.seq, requesterTitle: requester.title ?? "", requesterTaskId: requester.taskId, requesterProjectId: askerProjectId }),
		// Same read-only context card as the completion dialog, so the user
		// recognizes which task an agent wants to set running.
		subject,
		defaultPriority,
		...(isHarnessThinkingLevel(task.harnessThinkingLevel) ? { taskThinkingLevel: task.harnessThinkingLevel } : {}),
		canAddVariants: !opts.job && canSpawnAsVariants(task),
		...(opts.job ? { job: opts.job } : {}),
		autoApproveAt,
		...(suggested ? { suggested } : {}),
		...(opts.reason ? { reason: opts.reason } : {}),
		...(opts.openDependencies?.length ? { openDependencies: opts.openDependencies.map((d) => d.seq) } : {}),
		...(opts.queuePosition ? { queuePosition: opts.queuePosition } : {}),
	});
	const dialog = isPendingRequest("launch", task.id, requestId) ? agentLaunchDialog(requestId) : null;
	if (dialog) push("agentLaunchRequested", dialog);

	return decision;
}

/** Start an approved launch, then hand each new agent its "who started you" note. */
async function performApprovedLaunch(
	opts: Parameters<typeof requestAgentLaunchApproval>[0],
	choice: AgentLaunchChoice,
	defaultPriority: TaskPriority,
	limitPassed: boolean,
): Promise<LaunchApprovalOutcome> {
	const { project, task, targetStatus, requester } = opts;
	// The dialog only offers the control when the target can take it, but the
	// choice arrives over RPC from any connected client — clamp rather than let
	// spawnVariants throw and strand the requester.
	const variants = canSpawnAsVariants(task) ? choice.variants : choice.variants.slice(0, 1);
	const launched = await launchTaskWithAgentChoice({
		taskId: task.id,
		projectId: project.id,
		targetStatus,
		choice: { variants, priority: choice.priority ?? defaultPriority },
		asker: {
			source: requester,
			handoff: !isExternalSenderRequester(requester) && opts.handoff !== false,
			note: opts.launcherNote ?? null,
			...(opts.rest ? { rest: opts.rest } : {}),
		},
	});
	if (limitPassed) noticeLaunchLimitPassed(project, launched[0] ?? task, "started");
	// Fire-and-forget: the handoff waits for each child's agent pane, which takes
	// far longer than the requesting agent should sit blocked on a socket. Every
	// variant gets its own note — each one is a separate agent that has to know
	// who started it.
	// A sender gets no handoff note: it has no task to report back to, and its own
	// first `--as-sender` message carries the reply command.
	const taskRequester = isExternalSenderRequester(requester) || opts.handoff === false ? null : requester;
	for (const child of taskRequester ? launched : []) {
		if (!taskRequester) break;
		void deliverLaunchHandoff({
			projectId: project.id,
			childTaskId: child.id,
			source: taskRequester,
			launcherNote: opts.launcherNote ?? null,
			launchRunId: child.runtimeState?.runId ?? null,
		}).finally(() => settleHandoff(project, child.id, child.runtimeState?.runId));
	}

	// Read the board AFTER the launch: launching with variants mints the siblings
	// that decide whether `seq:<N>` is still an unambiguous address.
	const head = launched[0]!;
	// Answer only once preparation settles: replying at dispatch told the
	// requester "started" for runs that then failed (2026-11-01 incident).
	const preparations = await Promise.all(launched.map((child) => awaitLaunchPreparation(project, child.id)));
	const boardTasks = await loadBoardTasks(project);

	return {
		approved: true,
		seq: head.seq,
		title: getTaskTitle(head),
		launched: launched.map((child, i) => ({
			variantIndex: child.variantIndex ?? null,
			preparation: preparations[i]!,
			// The requester may live on another board (it launched a task in a
			// different project), and then the bare `--task` form would resolve
			// against its own.
			replyCommand: launchReplyCommand(child, requester, boardTasks),
		})),
		...(opts.openDependencies?.length ? { startedBlockedBy: opts.openDependencies } : {}),
	};
}

/**
 * How the requester reaches a launched task. A sender has no board of its own, so
 * its command always names the project and speaks as that sender.
 */
function launchReplyCommand(child: Task, requester: AgentMessageSource | ExternalSenderRequester, boardTasks: Task[] | null): string {
	const sender = isExternalSenderRequester(requester) ? requester : null;
	const command = agentReplyCommand({
		target: {
			...child,
			seqShared: boardTasks ? seqIsShared(child, boardTasks) : child.variantIndex != null,
		},
		fromProjectId: sender ? "" : (requester as AgentMessageSource).projectId ?? child.projectId,
		quoted: "your message",
		reminderChoice: !sender && (requester as AgentMessageSource).role === "coordinator",
	});
	return sender ? command.replace("dev3 message ", `dev3 message --as-sender ${sender.senderId} `) : command;
}

/**
 * Can this launch be turned into a variant group? `spawnVariants` mints a fresh
 * group off a `todo` source, so a task that is already running, or already a
 * member of a group, has nothing to spawn from.
 */
function canSpawnAsVariants(task: Task): boolean {
	return task.status === "todo" && task.groupId == null;
}
