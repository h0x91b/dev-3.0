import { AsyncLocalStorage } from "node:async_hooks";
import type { ApprovalBatch } from "../shared/approval-batch";
import type { AgentLaunchChoice, AgentLaunchRequest, Task, TaskDialogSubject, TaskStatus } from "../shared/types";
import type { PendingApprovalSummary } from "../shared/agent-approval";
import type { ApprovalReason } from "../shared/approval-reason";
import { forgetCompletionRequestsOfTask, isCompletionRequestStored, saveCompletionRequest, type StoredCompletionRequest, updateCompletionRequest } from "./completion-request-store";
import { createLogger } from "./logger";
import { forgetLastWord } from "./task-last-word";
import { getPushMessage } from "./rpc-handlers/shared-pure";
import { hasRendererClient, userAwaySince } from "./renderer-watchdog";

const log = createLogger("agent-requests");

/**
 * Agent-initiated actions that need the user's explicit go-ahead before they
 * happen. Each kind blocks the requesting CLI until the user answers in the app.
 */
export type AgentRequestKind = "complete" | "cancel" | "reset" | "launch";

export interface AgentRequestDecision {
	approved: boolean;
	/** Present only for approved `launch` requests. */
	launch?: AgentLaunchChoice;
	/** Complete/cancel/reset: the attached repo the user's dialog checked; null when it checked none. */
	attachedRepo?: string | null;
	/** Set when nobody answered: the run the request was about ended first, or new work withdrew it. */
	stale?: boolean;
	/** With `stale`: new work for the task withdrew it, and the run goes on. */
	newWork?: boolean;
	/** Launch only: the time limit approved it while the user was around and saw no dialog, so a notice says so. */
	limitPassed?: boolean;
	/** The request moved the task to Has Questions, so a decline moves it back out. */
	parked?: boolean;
	/** Complete only: the task description when the agent asked. */
	description?: string;
	/** Complete only: the task whose agent asked, whoever joined later. */
	sourceTaskId?: string;
}

/**
 * What a renderer needs to draw the completion dialog, beyond the ids it already
 * gets. Kept on the pending entry so a client that arrives AFTER the original
 * push can still be handed the dialog — see {@link listPendingAgentRequests}.
 */
export interface AgentRequestDialog {
	taskTitle: string;
	subject: TaskDialogSubject;
	/** `reset` only: the task's branch survives the reset. */
	branchKept?: boolean;
	/** The task or sender that asked, when it is not the target's own agent; `dev3 approvals list` shows it. */
	requester?: AgentRequestRequester;
	/** Why the agent asks (`--reason`); replayed with the dialog. */
	reason?: ApprovalReason;
	/** `complete` only: the task has no terminal view (To Do), so its ask can only be a dialog. */
	noTaskView?: boolean;
	/** The task is not running (To Do and the like): the dialog says so. */
	notRunning?: boolean;
	/** Not running and no worktree: approving deletes nothing. */
	nothingToDestroy?: boolean;
	/** Asked together with other tasks by one CLI call; replayed so the batch dialog regroups. */
	batch?: ApprovalBatch;
}

/** A task asked (`taskId` set) or a registered external sender did (`senderId` set). */
export interface AgentRequestRequester {
	taskId: string | null;
	seq: number | null;
	title: string | null;
	senderId: string | null;
	/** The asking task's variant index, only when another task shares its seq. */
	variantIndex?: number;
	/** The asking task's board, and whether it is the target's board too. */
	projectId?: string;
	projectName?: string;
	sameBoard?: boolean;
}

export interface PendingAgentRequest {
	requestId: string;
	kind: AgentRequestKind;
	taskId: string;
	projectId: string;
	/** Epoch ms the request was created. */
	createdAt: number;
	decision: Promise<AgentRequestDecision>;
	resolve: (decision: AgentRequestDecision) => void;
	/** Present when the caller supplied one; absent kinds are not replayable. */
	dialog?: AgentRequestDialog;
	launchDialog?: AgentLaunchRequest;
	/** Auto-approval timer, when the request was created with a deadline. */
	autoApproveTimer?: ReturnType<typeof setTimeout>;
	/** Epoch ms the timer fires at; mirrored to the dialog for its countdown. */
	autoApproveAt: number | null;
	/** The configured delay, kept so the countdown can be re-armed on first display. */
	autoApproveMs: number;
	/** Launch only: epoch ms it starts at whatever the user is doing, unless he touched the dialog. Null: no limit. */
	startBy: number | null;
	/** Kept to restart the limit when a new caller joins an abandoned dialog. */
	startWithinMs: number;
	/** When a client first drew this dialog. Undefined until one does. */
	shownAt?: number;
	/** A client held it off screen since the countdown was last armed: the next display re-arms it in full. */
	heldSinceArm?: boolean;
	/** Its deadline came while held; it now waits for the display or the hold to lapse. */
	deadlineDeferred?: boolean;
	/** When the pending auto-approval check is due; a check far later than this ran after a sleep. */
	checkDueAt?: number;
	/** The one extra look a held request gets when its check ran late (wake from sleep). */
	wakeGraceUsed?: boolean;
	/** Set once a user touched the dialog: the request then only ever gets an explicit answer. */
	heldByUser?: boolean;
	/** Launch only: the CLI calls waiting on it; when all have closed the request is withdrawn. */
	callers?: LaunchCallers;
	withdrawTimer?: ReturnType<typeof setTimeout>;
	/** Last agent pick reported by a dialog; used when the timer fires. */
	launchChoice?: AgentLaunchChoice;
	/** What the user composed so far in the dialog, unlike `launchChoice` never what the asker suggested. */
	launchDraft?: AgentLaunchChoice;
	/** Loaded from disk, never checked against the board: no list or ask sees it; new work and a run's end still end it. */
	unconfirmed?: boolean;
	/** The task went to Has Questions for this request, whichever caller it was asked by. */
	parked?: boolean;
	/** Completion only: the task description when the agent asked, saved or not. */
	description?: string;
	/** Completion only: the task whose agent asked; absent when a person typed the command. */
	sourceTaskId?: string;
	/** What is on disk for it; completion requests only. */
	stored?: StoredCompletionRequest;
}

const pendingByRequestId = new Map<string, PendingAgentRequest>();
const requestIdByKey = new Map<string, string>();

/** How the answer to a restored request was carried out. */
export interface RestoredSettlement {
	approved: boolean;
	stale?: boolean;
	newWork?: boolean;
	taskStatus?: TaskStatus | null;
	task?: Task;
}

/** Restored requests that passed the check, kept after the answer: a chat rehydrated later still gets it. */
const restoredByRequestId = new Map<string, Promise<RestoredSettlement>>();

/**
 * Requests a client has queued but holds off screen — its user is typing, or another
 * dialog is up. Renewed by every renderer heartbeat (2 s), so a closed or frozen page
 * stops holding anything once its lease runs out. See
 * `decisions/2026/12/14/hold-unsolicited-dialogs-until-idle.md`.
 */
export const AGENT_REQUEST_HOLD_LEASE_MS = 10_000;
/** How often a deadline that arrived while held looks again. */
export const AGENT_REQUEST_HOLD_RECHECK_MS = 2_000;
/** A remote tab is untrusted input; nobody queues more than this. */
const MAX_HELD_IDS_PER_CLIENT = 64;
const heldByClient = new Map<string, { ids: Set<string>; at: number }>();

/**
 * How long an answer stays readable after it settled a request. A CLI whose
 * socket dropped mid-wait asks within seconds; the window only has to outlive
 * that re-attach, not become a history.
 */
export const AGENT_REQUEST_OUTCOME_TTL_MS = 15 * 60 * 1000;

interface AgentRequestOutcome {
	requestId: string;
	approved: boolean;
	resolvedAt: number;
	/** Voided because its run ended or new work came — nobody answered. */
	stale?: boolean;
	newWork?: boolean;
}

const recentOutcomeByKey = new Map<string, AgentRequestOutcome>();

/**
 * A declined completion whose merge is still being judged (`settleDeclinedCompletionMerge`):
 * the decline may answer a merge dev3 has not seen yet, so no merge offer asks meanwhile.
 * Bounded, so a check that never reports back cannot hold offers away.
 */
export const DECLINE_MERGE_SETTLE_MAX_MS = 30_000;
const declineSettlingByTask = new Map<string, { requestId: string; until: number }>();

/** The judgement of this decline is over (or never started): merge offers may ask again. */
export function endDeclineSettling(taskId: string, requestId: string): void {
	if (declineSettlingByTask.get(taskId)?.requestId === requestId) declineSettlingByTask.delete(taskId);
}

function declineSettling(taskId: string, now: number): boolean {
	const settling = declineSettlingByTask.get(taskId);
	if (!settling) return false;
	if (now < settling.until) return true;
	declineSettlingByTask.delete(taskId);
	return false;
}

/**
 * What the app knows about a task's request of one kind — the authority a CLI
 * that lost its socket asks instead of guessing. `none` covers both "never
 * asked" and "asked before this app process started": requests live in memory,
 * and only an unanswered completion request survives a restart.
 */
export type AgentRequestState =
	| { state: "pending"; requestId: string }
	| { state: "answered"; requestId: string; approved: boolean; resolvedAt: number; stale?: boolean; newWork?: boolean }
	| { state: "none" };

function dedupKey(kind: AgentRequestKind, taskId: string): string {
	return `${kind}:${taskId}`;
}

/**
 * Register (or join) a pending agent-initiated request for a task.
 * A second request of the same kind for the same task joins the existing
 * decision promise instead of spawning a duplicate dialog — agents may retry
 * after their own tool timeout while the user still has the original dialog open.
 *
 * Callers push the dialog for a joined request too: the entry survives a retry,
 * but nothing guarantees a client still has it on screen, and only the push (or
 * a brand-new client calling {@link listPendingAgentRequests}) puts it back
 * there. Clients dedup on `requestId`, so re-pushing never stacks dialogs.
 */
export function createAgentRequest(
	kind: AgentRequestKind,
	taskId: string,
	projectId: string,
	opts: {
		/** Approve the request automatically after this many ms. 0/omitted ⇒ never. */
		autoApproveAfterMs?: number;
		/** Launch only: the most it may wait for the user, counted from now. 0/omitted ⇒ no limit. */
		startWithinMs?: number;
		/** Lets a renderer that connects later be handed this dialog. */
		dialog?: AgentRequestDialog;
		/** `complete` with a `dialog` only: the request is kept on disk, so it survives a restart. */
		persist?: Pick<StoredCompletionRequest, "run" | "description" | "sourceTaskId">;
	} = {},
): { requestId: string; decision: Promise<AgentRequestDecision>; autoApproveAt: number | null; dialog?: AgentRequestDialog } {
	const key = dedupKey(kind, taskId);
	const existingId = requestIdByKey.get(key);
	if (existingId) {
		const existing = pendingByRequestId.get(existingId);
		if (existing?.unconfirmed) {
			// Never checked, so never joined: the new ask takes its place.
			forgetCompletionRequestsOfTask(taskId, existing.createdAt);
			pendingByRequestId.delete(existingId);
			requestIdByKey.delete(key);
		} else if (existing) {
			log.info("Joining existing agent request", { kind, taskId: taskId.slice(0, 8), requestId: existingId });
			if (existing.callers) addCaller(existing.callers);
			// A retry joins a running deadline instead of extending it — otherwise
			// an agent that re-asks every few minutes would postpone the launch forever.
			return { requestId: existingId, decision: existing.decision, autoApproveAt: existing.autoApproveAt, dialog: existing.dialog };
		}
	}

	recentOutcomeByKey.delete(key);
	const requestId = crypto.randomUUID();
	let resolve!: (decision: AgentRequestDecision) => void;
	const decision = new Promise<AgentRequestDecision>((r) => {
		resolve = r;
	});

	const autoApproveAfterMs = opts.autoApproveAfterMs ?? 0;
	const autoApproveAt = autoApproveAfterMs > 0 ? Date.now() + autoApproveAfterMs : null;
	const startWithinMs = kind === "launch" && autoApproveAfterMs > 0 ? opts.startWithinMs ?? 0 : 0;
	const entry: PendingAgentRequest = {
		requestId, kind, taskId, projectId, createdAt: Date.now(), decision, resolve, autoApproveAt,
		autoApproveMs: autoApproveAfterMs,
		startWithinMs,
		startBy: startWithinMs > 0 ? Date.now() + startWithinMs : null,
		...(opts.dialog ? { dialog: opts.dialog } : {}),
		...(opts.persist ? { description: opts.persist.description, sourceTaskId: opts.persist.sourceTaskId } : {}),
	};
	pendingByRequestId.set(requestId, entry);
	requestIdByKey.set(key, requestId);
	if (kind === "complete" && opts.dialog && opts.persist) {
		const record = { requestId, taskId, projectId, createdAt: entry.createdAt, dialog: opts.dialog, ...opts.persist, parked: false };
		// Kept only when saved: a request with no file has nothing to check and stays approvable.
		if (saveCompletionRequest(record)) entry.stored = record;
	}
	if (kind === "launch") bindCallers(entry);

	if (autoApproveAt !== null) {
		// The timer lives here, not in the dialog: the requesting CLI is blocked on
		// this promise, and a window that closes (or a remote browser that walks
		// away) must not leave it waiting for the full client-side timeout.
		scheduleAutoApproveCheck(entry, autoApproveAfterMs);
	}

	log.info("Created agent request", { kind, taskId: taskId.slice(0, 8), requestId, autoApproveAt });
	return { requestId, decision, autoApproveAt, dialog: entry.dialog };
}

/**
 * Puts a stored completion request back under its own id, unlisted until {@link confirmRestoredRequest}.
 * Null when the task already has one: newest come first, and the end of that one removes this older file too.
 */
export function registerStoredCompletionRequest(record: StoredCompletionRequest): Promise<AgentRequestDecision> | null {
	const { requestId, taskId, projectId, createdAt, dialog } = record;
	const key = dedupKey("complete", taskId);
	if (requestIdByKey.has(key)) return null;
	let resolve!: (decision: AgentRequestDecision) => void;
	const decision = new Promise<AgentRequestDecision>((r) => {
		resolve = r;
	});
	pendingByRequestId.set(requestId, {
		requestId, kind: "complete", taskId, projectId, createdAt, dialog, decision, resolve,
		autoApproveAt: null, autoApproveMs: 0, startBy: null, startWithinMs: 0, unconfirmed: true, parked: record.parked, description: record.description, sourceTaskId: record.sourceTaskId, stored: record,
	});
	requestIdByKey.set(key, requestId);
	return decision;
}

/** The task went to Has Questions for this request. A no-op once it is answered. */
export function markAgentRequestParked(requestId: string): void {
	const entry = pendingByRequestId.get(requestId);
	if (!entry) return;
	entry.parked = true;
	if (!entry.stored) return;
	entry.stored = { ...entry.stored, parked: true };
	updateCompletionRequest(entry.stored);
}

/** The request passed the check; it may have been withdrawn or answered in the meantime. */
export function confirmRestoredRequest(requestId: string, settled: Promise<RestoredSettlement>): void {
	const entry = pendingByRequestId.get(requestId);
	if (entry) entry.unconfirmed = false;
	restoredByRequestId.set(requestId, settled);
}

export function restoredSettlement(requestId: string): Promise<RestoredSettlement> | undefined {
	return restoredByRequestId.get(requestId);
}

let restoring: Promise<void> = Promise.resolve();

export function setCompletionRequestsRestoring(check: Promise<void>): void {
	restoring = check;
}

/** Settles once the stored completion requests were checked against the board. */
export function completionRequestsRestored(): Promise<void> {
	return restoring;
}

/**
 * Restart the countdown at the moment a client first puts this request on screen.
 *
 * Dialogs are queued, not stacked, so request #2 can wait behind #1 for minutes.
 * Its timer started when it was created, so a user who thought about #1 for the
 * whole delay would find #2 already approved without ever having seen it — the
 * countdown has to measure time the user was actually given.
 *
 * Only the FIRST display re-arms it: a window that reloads and re-draws the queue
 * must not be able to postpone a launch indefinitely, and never past its time limit.
 * A launch nobody ever shows: see {@link autoApproveWhenDue}.
 */
export function markAgentRequestShown(requestId: string): number | null {
	const entry = pendingByRequestId.get(requestId);
	if (!entry) return null;
	const firstDisplay = entry.shownAt === undefined;
	entry.shownAt ??= Date.now();
	// Nobody waits for it any more: shown now, it stays for an explicit answer instead of counting down.
	if (entry.callers && abandoned(entry.callers)) disarmAutoApprove(entry);
	if (entry.heldByUser || !entry.autoApproveTimer || entry.autoApproveMs <= 0) return entry.autoApproveAt;
	// A client held it off screen since the last arm: that time was not given to anybody either.
	if (!firstDisplay && !entry.heldSinceArm) return entry.autoApproveAt;
	entry.shownAt = Date.now();
	entry.heldSinceArm = false;
	entry.deadlineDeferred = false;
	clearTimeout(entry.autoApproveTimer);
	armCountdown(entry);
	log.info("Countdown restarted when the dialog reached the screen", { requestId, autoApproveAt: entry.autoApproveAt });
	return entry.autoApproveAt;
}

/** Start the countdown in full, cut short by the launch's time limit. */
function armCountdown(entry: PendingAgentRequest): void {
	entry.autoApproveAt = Math.min(Date.now() + entry.autoApproveMs, entry.startBy ?? Number.POSITIVE_INFINITY);
	scheduleAutoApproveCheck(entry, Math.max(0, entry.autoApproveAt - Date.now()));
}

function scheduleAutoApproveCheck(entry: PendingAgentRequest, delayMs: number): void {
	entry.checkDueAt = Date.now() + delayMs;
	entry.autoApproveTimer = setTimeout(() => autoApproveWhenDue(entry), delayMs);
}

/** Nobody has been at dev3 for the whole auto-approve time this request has waited. */
function waitedOutAnAbsentUser(entry: PendingAgentRequest, awaySince: number | null): boolean {
	return awaySince !== null && Date.now() >= Math.max(entry.createdAt, awaySince) + entry.autoApproveMs;
}

/**
 * The deadline arrived. A launch starts when its time limit passed, or when nobody was there to see it
 * for the whole delay: a hidden page draws no dialog, and a viewer left open holds one for good.
 * Otherwise a request some live client holds off screen, or a launch none ever drew while a client is
 * connected, waits: the display re-arms it in full ({@link markAgentRequestShown}).
 * See `decisions/2026/12/27/launches-start-without-the-user.md`.
 */
function autoApproveWhenDue(entry: PendingAgentRequest): void {
	if (!pendingByRequestId.has(entry.requestId)) return;
	// Nobody waits for it any more: it is withdrawn or stopped, never approved.
	if (entry.callers && abandoned(entry.callers)) {
		entry.deadlineDeferred = true;
		scheduleAutoApproveCheck(entry, AGENT_REQUEST_HOLD_RECHECK_MS);
		return;
	}
	if (entry.kind === "launch") {
		const awaySince = userAwaySince();
		if (waitedOutAnAbsentUser(entry, awaySince)) return autoApprove(entry, "away");
		if (entry.startBy !== null && Date.now() >= entry.startBy) {
			return autoApprove(entry, "limit", entry.shownAt === undefined && awaySince === null && hasRendererClient());
		}
	}
	if (isAgentRequestHeld(entry.requestId)) {
		if (!entry.deadlineDeferred) log.info("Auto-approval waits — a client holds the dialog off screen", { requestId: entry.requestId, kind: entry.kind });
		entry.deadlineDeferred = true;
		entry.heldSinceArm = true;
		scheduleAutoApproveCheck(entry, AGENT_REQUEST_HOLD_RECHECK_MS);
		return;
	}
	// With a client connected, an unseen launch waits for the display, which restarts the countdown.
	if (entry.kind === "launch" && entry.shownAt === undefined && hasRendererClient()) {
		entry.deadlineDeferred = true;
		scheduleAutoApproveCheck(entry, AGENT_REQUEST_HOLD_RECHECK_MS);
		return;
	}
	// A check that ran a lease late slept with the machine: the holding page has not
	// beaten since the wake yet, so its lease only looks lapsed. Give it one lease to renew.
	const late = Date.now() - (entry.checkDueAt ?? Date.now());
	if (entry.heldSinceArm && !entry.wakeGraceUsed && late > AGENT_REQUEST_HOLD_LEASE_MS) {
		entry.wakeGraceUsed = true;
		log.info("Auto-approval check ran late (sleep?) — one lease for the holding page to renew", { requestId: entry.requestId, lateMs: late });
		scheduleAutoApproveCheck(entry, AGENT_REQUEST_HOLD_LEASE_MS);
		return;
	}
	autoApprove(entry, "countdown");
}

function autoApprove(entry: PendingAgentRequest, why: "countdown" | "away" | "limit", limitPassed = false): void {
	log.info("Auto-approving agent request after timeout", {
		kind: entry.kind, taskId: entry.taskId.slice(0, 8), requestId: entry.requestId, why, afterMs: entry.autoApproveMs, waitedMs: Date.now() - entry.createdAt,
	});
	resolveAgentRequest(entry.requestId, { approved: true, launch: entry.launchChoice, ...(limitPassed ? { limitPassed } : {}) });
}

/**
 * A renderer heartbeat's list of requests it holds off screen. Replaces that client's
 * previous list; an empty or malformed one releases everything it held.
 */
export function recordHeldAgentRequests(clientId: unknown, ids: unknown, at: number = Date.now()): void {
	if (typeof clientId !== "string") return;
	const held = Array.isArray(ids)
		? ids.filter((id): id is string => typeof id === "string" && id.length <= 64).slice(0, MAX_HELD_IDS_PER_CLIENT)
		: [];
	pruneLapsedHolds(at);
	if (held.length === 0) {
		heldByClient.delete(clientId);
		return;
	}
	heldByClient.set(clientId, { ids: new Set(held), at });
	for (const id of held) {
		const entry = pendingByRequestId.get(id);
		if (entry) entry.heldSinceArm = true;
	}
}

/** Drop holds of pages that closed, reloaded or died: the lease outlives the page on purpose. */
function pruneLapsedHolds(now: number): void {
	for (const [clientId, { at }] of heldByClient) {
		if (now - at > AGENT_REQUEST_HOLD_LEASE_MS) heldByClient.delete(clientId);
	}
}

/** Some client renewed a hold on this request within the lease. */
export function isAgentRequestHeld(requestId: string, now: number = Date.now()): boolean {
	pruneLapsedHolds(now);
	for (const { ids } of heldByClient.values()) {
		if (ids.has(requestId)) return true;
	}
	return false;
}

/**
 * A user took this dialog over — cancel its auto-approval permanently.
 *
 * The countdown exists for an absent user; the moment somebody touches the
 * dialog it would be launching a task behind the back of the person reading it.
 * The flag outlives the timer on purpose: a re-display, a second window, or a
 * retry that joins this request must not be able to re-arm it. Only an explicit
 * Launch/Decline resolves it from here.
 *
 * Returns false for a request that is unknown or had no deadline to begin with.
 */
export function holdAgentRequestAutoApprove(requestId: string): boolean {
	const entry = pendingByRequestId.get(requestId);
	if (!entry) return false;
	const wasArmed = entry.autoApproveTimer !== undefined || entry.autoApproveAt !== null;
	entry.heldByUser = true;
	if (entry.autoApproveTimer) clearTimeout(entry.autoApproveTimer);
	entry.autoApproveTimer = undefined;
	entry.autoApproveAt = null;
	if (wasArmed) {
		log.info("Auto-approval held — the user took the dialog over", { requestId, kind: entry.kind });
		// Every client drew this dialog; the copies elsewhere must stop counting
		// down to a launch that can no longer fire on its own.
		getPushMessage()?.("agentLaunchAutoApproveHeld", { requestId });
	}
	return wasArmed;
}

/**
 * Remember the variants/priority a dialog currently shows, so an auto-approval
 * launches with the user's pick rather than the global default. Last writer wins:
 * the dialog is broadcast to every client, and only one of them can be right.
 */
export function setAgentRequestLaunchChoice(requestId: string, launch: AgentLaunchChoice): boolean {
	const entry = pendingByRequestId.get(requestId);
	if (!entry) return false;
	entry.launchChoice = launch;
	return true;
}

/** The dialog reports its pick: an auto-approval launches it, and a dialog drawn again starts from it. */
export function setAgentRequestLaunchDraft(requestId: string, launch: AgentLaunchChoice): void {
	if (setAgentRequestLaunchChoice(requestId, launch)) pendingByRequestId.get(requestId)!.launchDraft = launch;
}

/** The open request that another dev3 withdrew, or that is about another description than `task` has. */
export function outdatedCompletionRequest(task: Pick<Task, "id" | "description">): string | null {
	const pendingId = requestIdByKey.get(dedupKey("complete", task.id));
	const entry = pendingId ? pendingByRequestId.get(pendingId) : undefined;
	if (!entry) return null;
	const rewritten = entry.description !== undefined && entry.description !== task.description;
	return rewritten || (entry.stored && !isCompletionRequestStored(entry.stored)) ? entry.requestId : null;
}

/** An approved completion whose move was called off: its recorded outcome must not say approved. */
export function recordCompletionCalledOff(taskId: string, requestId: string): void {
	const outcome = recentOutcomeByKey.get(dedupKey("complete", taskId));
	if (outcome?.requestId === requestId) Object.assign(outcome, { approved: false, stale: true, newWork: true });
}

/** The task a pending completion request is about; null once it is answered. */
export function pendingCompletionTarget(requestId: string): { taskId: string; projectId: string } | null {
	const entry = pendingByRequestId.get(requestId);
	return entry?.kind === "complete" ? { taskId: entry.taskId, projectId: entry.projectId } : null;
}

/** The task a pending launch request is about; null once it is answered. */
export function pendingLaunchTarget(requestId: string): { taskId: string; projectId: string } | null {
	const entry = pendingByRequestId.get(requestId);
	return entry?.kind === "launch" ? { taskId: entry.taskId, projectId: entry.projectId } : null;
}

/**
 * Every pending request of a kind that still has nobody to answer it.
 *
 * A dialog lives only as a promise inside a renderer, and the push that created
 * it is a one-shot event. So a renderer that reloads — a remote browser tab
 * refresh is the cheap case — leaves the entry alive with no dialog behind it,
 * and because a retry JOINS instead of re-pushing, the request could never be
 * drawn again. A connecting renderer asks for this list and re-draws what it
 * finds, which is what makes the entry reachable again.
 */
export function listPendingAgentRequests(
	kind: AgentRequestKind,
): Array<{ requestId: string; taskId: string; projectId: string; dialog: AgentRequestDialog }> {
	const out: Array<{ requestId: string; taskId: string; projectId: string; dialog: AgentRequestDialog }> = [];
	for (const entry of pendingByRequestId.values()) {
		if (entry.kind !== kind || !entry.dialog || entry.unconfirmed) continue;
		out.push({ requestId: entry.requestId, taskId: entry.taskId, projectId: entry.projectId, dialog: entry.dialog });
	}
	return out;
}

/** Every pending request of every kind, oldest first, for `dev3 approvals list`. */
export function listPendingApprovalSummaries(): PendingApprovalSummary[] {
	return [...pendingByRequestId.values()].filter((entry) => !entry.unconfirmed).map((entry) => {
		const { dialog } = entry;
		return {
			requestId: entry.requestId,
			kind: entry.kind,
			taskId: entry.taskId,
			projectId: entry.projectId,
			taskTitle: dialog?.taskTitle ?? null,
			seqLabel: dialog?.subject.seqLabel ?? null,
			projectName: dialog?.subject.projectName ?? null,
			requesterTaskId: dialog?.requester?.taskId ?? null,
			requesterSeq: dialog?.requester?.seq ?? null,
			requesterTitle: dialog?.requester?.title ?? null,
			requesterSenderId: dialog?.requester?.senderId ?? null,
			reason: dialog?.reason?.text ?? null,
			createdAt: new Date(entry.createdAt).toISOString(),
			autoApproveAt: entry.autoApproveAt === null ? null : new Date(entry.autoApproveAt).toISOString(),
			heldByUser: entry.heldByUser === true,
			shown: entry.shownAt !== undefined,
		};
	}).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function setAgentLaunchDialog(request: AgentLaunchRequest): void {
	const entry = pendingByRequestId.get(request.requestId);
	if (entry?.kind === "launch") entry.launchDialog = request;
}

/** The dialog as a client that has none must draw it now: its deadline and what the user composed included. */
export function agentLaunchDialog(requestId: string): AgentLaunchRequest | null {
	const entry = pendingByRequestId.get(requestId);
	if (!entry?.launchDialog) return null;
	return { ...entry.launchDialog, autoApproveAt: entry.autoApproveAt, ...(entry.launchDraft ? { draft: entry.launchDraft } : {}) };
}

export function pendingAgentLaunchDialogs(): AgentLaunchRequest[] {
	return [...pendingByRequestId.values()].flatMap((entry) => {
		const request = agentLaunchDialog(entry.requestId);
		if (!request) return [];
		if (request.spawn && entry.launchChoice?.variants[0]) request.spawn = { ...request.spawn, choice: entry.launchChoice.variants[0] };
		const resumeAccountId = entry.launchChoice?.resumeAccountId;
		if (request.resume && resumeAccountId !== undefined) request.resume = { ...request.resume, accountId: resumeAccountId };
		return [request];
	});
}

/** The pending request, or the answer that settled it recently, for one task and kind. */
export function getAgentRequestState(kind: AgentRequestKind, taskId: string, now = Date.now()): AgentRequestState {
	const key = dedupKey(kind, taskId);
	const pendingId = requestIdByKey.get(key);
	const pending = pendingId ? pendingByRequestId.get(pendingId) : undefined;
	if (pending && !pending.unconfirmed) return { state: "pending", requestId: pending.requestId };
	const outcome = recentOutcomeByKey.get(key);
	if (outcome && now - outcome.resolvedAt <= AGENT_REQUEST_OUTCOME_TTL_MS) return { state: "answered", ...outcome };
	if (outcome) recentOutcomeByKey.delete(key);
	return { state: "none" };
}

/**
 * The agent's completion ask already asks the question a merge offer would: while it
 * waits, or right after it was approved, a merge offer for the task would be a second
 * dialog for one decision. A cancel ask is a different question and absorbs nothing.
 * See `decisions/2026/12/21/agent-completion-ask-absorbs-merge-offer.md`.
 */
export function completionAskAbsorbsMergeOffer(taskId: string, now = Date.now()): boolean {
	const known = getAgentRequestState("complete", taskId, now);
	return known.state === "pending" || (known.state === "answered" && known.approved) || declineSettling(taskId, now);
}

/** The CLI calls waiting on one launch operation, counted from its start, so a call that joins before its request exists counts. */
export interface LaunchCallers {
	signals: Set<AbortSignal>;
	/** A caller with no connection (an in-process one) never gives up. */
	unwatched: boolean;
	request?: PendingAgentRequest;
}

const cliCall = new AsyncLocalStorage<{ signal: AbortSignal | undefined; callers?: LaunchCallers }>();

/** Runs a CLI call's handler: the launch requests it creates or joins learn when its connection closes. */
export function runAsCliCall<T>(signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
	return cliCall.run({ signal }, fn);
}

/** How long a launch whose callers have all gone is kept: a CLI re-attaching after a dropped socket must still find it. */
export const AGENT_REQUEST_ABANDON_GRACE_MS = 10_000;

/** A new operation's callers, with the current call counted. */
export function newLaunchCallers(): LaunchCallers {
	const callers: LaunchCallers = { signals: new Set(), unwatched: false };
	addCaller(callers);
	return callers;
}

/** Runs one operation so the launch request it creates is tied to `callers`. */
export function runWithLaunchCallers<T>(callers: LaunchCallers, run: () => Promise<T>): Promise<T> {
	return cliCall.run({ signal: cliCall.getStore()?.signal, callers }, run);
}

/** A call joined to an operation already running (a retry, a re-attach) waits on its request too. */
export function addCaller(callers: LaunchCallers): void {
	const signal = cliCall.getStore()?.signal;
	if (callers.request) clearTimeout(callers.request.withdrawTimer);
	if (!signal) {
		callers.unwatched = true;
		resumeAutoApprove(callers.request);
		return;
	}
	callers.signals.add(signal);
	if (signal.aborted) {
		withdrawIfAbandoned(callers);
		return;
	}
	signal.addEventListener("abort", () => withdrawIfAbandoned(callers), { once: true });
	resumeAutoApprove(callers.request);
}

/** The request is created: it belongs to the operation's callers, or to the current call alone. */
function bindCallers(entry: PendingAgentRequest): void {
	const callers = cliCall.getStore()?.callers ?? newLaunchCallers();
	callers.request = entry;
	entry.callers = callers;
	withdrawIfAbandoned(callers);
}

/** Nobody has drawn or touched the dialog: only then is a request nobody waits for any more worth dropping. */
function unseen(request: PendingAgentRequest): boolean {
	return request.shownAt === undefined && !request.heldByUser;
}

/** A shown dialog nobody waits for stays for an explicit answer: its countdown stops until a caller joins, the clients are told. */
function disarmAutoApprove(request: PendingAgentRequest): void {
	if (!request.autoApproveTimer) return;
	clearTimeout(request.autoApproveTimer);
	request.autoApproveTimer = undefined;
	request.autoApproveAt = null;
	log.info("Auto-approval stopped — every CLI waiting on the shown dialog has gone", { requestId: request.requestId });
	getPushMessage()?.("agentLaunchCountdownChanged", { requestId: request.requestId, autoApproveAt: null });
}

/** A caller joined a dialog whose countdown {@link disarmAutoApprove} stopped: it starts again in full, unless a user touched it. */
function resumeAutoApprove(request: PendingAgentRequest | undefined): void {
	if (!request || !pendingByRequestId.has(request.requestId)) return;
	if (request.heldByUser || request.autoApproveTimer || request.autoApproveMs <= 0) return;
	request.heldSinceArm = false;
	request.deadlineDeferred = false;
	if (request.startWithinMs > 0) request.startBy = Date.now() + request.startWithinMs;
	armCountdown(request);
	log.info("Countdown restarted — a new caller joined the dialog", { requestId: request.requestId, autoApproveAt: request.autoApproveAt });
	getPushMessage()?.("agentLaunchCountdownChanged", { requestId: request.requestId, autoApproveAt: request.autoApproveAt });
}

function abandoned({ signals, unwatched }: LaunchCallers): boolean {
	return !unwatched && [...signals].every((signal) => signal.aborted);
}

/** A shown request stops counting down at once; an unseen one is withdrawn after a grace for a CLI that re-attaches. */
function withdrawIfAbandoned(callers: LaunchCallers): void {
	const { request } = callers;
	// An answered request's CLI closes its socket too: nothing is left to withdraw or stop.
	if (!request || !pendingByRequestId.has(request.requestId) || !abandoned(callers)) return;
	if (!unseen(request)) {
		disarmAutoApprove(request);
		return;
	}
	clearTimeout(request.withdrawTimer);
	request.withdrawTimer = setTimeout(() => {
		if (!unseen(request)) {
			disarmAutoApprove(request);
			return;
		}
		log.info("Withdrawing agent request — every CLI waiting on it has gone", { requestId: request.requestId, taskId: request.taskId.slice(0, 8) });
		resolveAgentRequest(request.requestId, { approved: false, stale: true });
	}, AGENT_REQUEST_ABANDON_GRACE_MS);
}

/**
 * Join the live request for a task without ever creating one. A CLI re-attaching
 * after a dropped socket must not turn "the app restarted" into a brand-new
 * dialog the agent never decided to open — that is a second ask, not a retry.
 */
export function joinAgentRequest(
	kind: AgentRequestKind,
	taskId: string,
): { requestId: string; decision: Promise<AgentRequestDecision>; dialog?: AgentRequestDialog } | null {
	const pendingId = requestIdByKey.get(dedupKey(kind, taskId));
	const entry = pendingId ? pendingByRequestId.get(pendingId) : undefined;
	if (!entry || entry.unconfirmed) return null;
	log.info("Re-attaching to agent request", { kind, taskId: taskId.slice(0, 8), requestId: entry.requestId });
	return { requestId: entry.requestId, decision: entry.decision, dialog: entry.dialog };
}

/**
 * Resolve a pending request with the user's decision. Returns false if the
 * request is unknown/expired — or of another kind than the dialog answering it,
 * so a "yes" drawn for one dialog can never settle a different request.
 */
export function resolveAgentRequest(requestId: string, decision: AgentRequestDecision, expectedKind?: AgentRequestKind): boolean {
	const entry = pendingByRequestId.get(requestId);
	if (!entry) {
		log.debug("resolveAgentRequest: unknown requestId", { requestId });
		return false;
	}
	// Not checked against the board, so nothing would carry out the answer: the request stays for the next start.
	if (entry.unconfirmed && !decision.stale) {
		log.warn("resolveAgentRequest: answer to an unchecked request ignored", { requestId });
		return false;
	}
	if (expectedKind && entry.kind !== expectedKind) {
		log.warn("resolveAgentRequest: answer for the wrong kind ignored", { requestId, kind: entry.kind, expectedKind });
		return false;
	}
	// Another dev3 withdrew it while this dialog stayed open: a late yes must complete nothing.
	if (entry.kind === "complete" && decision.approved && entry.stored && !isCompletionRequestStored(entry.stored)) {
		log.info("Approval refused — another dev3 withdrew this completion request", { taskId: entry.taskId.slice(0, 8), requestId });
		decision = { approved: false, stale: true, newWork: true };
	}
	pendingByRequestId.delete(requestId);
	requestIdByKey.delete(dedupKey(entry.kind, entry.taskId));
	recentOutcomeByKey.set(dedupKey(entry.kind, entry.taskId), {
		requestId,
		approved: decision.approved,
		resolvedAt: Date.now(),
		...(decision.stale ? { stale: true } : {}),
		...(decision.newWork ? { newWork: true } : {}),
	});
	if (entry.autoApproveTimer) clearTimeout(entry.autoApproveTimer);
	clearTimeout(entry.withdrawTimer);
	// Off disk before anyone hears the answer, so an answered request cannot come back.
	// Older files of other owners go too; a newer request is another dev3's to end.
	if (entry.kind === "complete") forgetCompletionRequestsOfTask(entry.taskId, entry.createdAt);
	// Set in the same tick as the answer, so no merge poll slips in before the check starts.
	if (entry.kind === "complete" && !decision.approved && !decision.stale) {
		declineSettlingByTask.set(entry.taskId, { requestId, until: Date.now() + DECLINE_MERGE_SETTLE_MAX_MS });
	}
	entry.resolve({
		...decision,
		...(entry.parked ? { parked: true } : {}),
		...(entry.description !== undefined ? { description: entry.description } : {}),
		...(entry.sourceTaskId !== undefined ? { sourceTaskId: entry.sourceTaskId } : {}),
	});
	// The dialog was broadcast to every connected client (windows + remote
	// browsers); whoever answered first owns the decision, so tell the rest to
	// close theirs instead of leaving a dialog nobody can act on any more.
	getPushMessage()?.("agentRequestResolved", {
		requestId,
		kind: entry.kind,
		taskId: entry.taskId,
		projectId: entry.projectId,
	});
	log.info("Agent request resolved", {
		kind: entry.kind,
		taskId: entry.taskId.slice(0, 8),
		requestId,
		approved: decision.approved,
	});
	return true;
}

/**
 * The task's run ended (reset, completed, cancelled), so a pending request about
 * THAT run must not be answerable any more — an approval arriving later would
 * apply to a different run. Resolved as declined + stale, never approved.
 */
export function voidAgentRequest(kind: AgentRequestKind, taskId: string): boolean {
	const pendingId = requestIdByKey.get(dedupKey(kind, taskId));
	if (!pendingId) return false;
	log.info("Voiding agent request — its run ended", { kind, taskId: taskId.slice(0, 8), requestId: pendingId });
	return resolveAgentRequest(pendingId, { approved: false, stale: true });
}

/**
 * New work reached the task's agent: a completion it asked for earlier is about work that
 * is no longer all there is, so a later click must not close the task on it.
 */
export function withdrawCompletionRequest(taskId: string): boolean {
	forgetCompletionRequestsOfTask(taskId);
	const pendingId = requestIdByKey.get(dedupKey("complete", taskId));
	if (!pendingId) return false;
	log.info("Withdrawing completion request — new work arrived", { taskId: taskId.slice(0, 8), requestId: pendingId });
	return resolveAgentRequest(pendingId, { approved: false, stale: true, newWork: true });
}

const AGENT_REQUEST_KINDS: readonly AgentRequestKind[] = ["reset", "complete", "cancel", "launch"];

/**
 * The task reached Completed/Cancelled, was reset, or was deleted — by ANY path:
 * the board, a merged PR, another agent. Every request still asking about it is
 * voided, so its dialog closes on every client and the blocked CLI gets an answer
 * instead of waiting out its timeout. A request this run's own approval already
 * settled is gone from the map, so voiding it again is a no-op.
 */
export function voidAgentRequestsForTask(taskId: string): void {
	forgetLastWord(taskId);
	forgetCompletionRequestsOfTask(taskId);
	for (const kind of AGENT_REQUEST_KINDS) voidAgentRequest(kind, taskId);
}

export function _resetAgentRequestsForTests(): void {
	for (const entry of pendingByRequestId.values()) {
		if (entry.autoApproveTimer) clearTimeout(entry.autoApproveTimer);
		clearTimeout(entry.withdrawTimer);
	}
	pendingByRequestId.clear();
	requestIdByKey.clear();
	recentOutcomeByKey.clear();
	declineSettlingByTask.clear();
	heldByClient.clear();
	restoredByRequestId.clear();
	restoring = Promise.resolve();
}
