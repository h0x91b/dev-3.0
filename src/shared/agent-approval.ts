import type { TaskStatus } from "./types";

/**
 * An agent's approval dialog opens only after the user has neither typed nor clicked
 * in the app for this long (`src/mainview/unsolicited-dialog-turn.ts`); the CLI's
 * wait says so (`src/cli/launch-approval.ts`).
 */
export const UNSOLICITED_DIALOG_IDLE_MS = 15_000;

/**
 * A launch request's wait is bounded: once it has waited the idle window for a turn,
 * a pause this short is enough, and after {@link LAUNCH_DIALOG_MAX_WAIT_MS} it opens whatever the
 * user is doing, except while Option is held and for the full window after a dictation hold is
 * released, and at the latest after {@link LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS}
 * (`decisions/2026/12/22/host-option-probe-holds-agent-dialogs.md`).
 */
export const LAUNCH_DIALOG_SHORT_PAUSE_MS = 2_000;
export const LAUNCH_DIALOG_MAX_WAIT_MS = 45_000;
/** Counted from the request's arrival; a minute under the CLI's 10 min wait, so the dialog shows before the caller gives up. */
export const LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS = 9 * 60_000;
/** Only an Option hold this long is dictation; shorter ones are Option+Arrow-style editing. */
export const DICTATION_HOLD_MIN_MS = 3_000;

/** The approvals that destroy a worktree, and the status each one moves to. */
export type DestructiveApprovalKind = "complete" | "cancel" | "reset";

export const DESTRUCTIVE_APPROVAL_TARGET: Record<DestructiveApprovalKind, TaskStatus> = {
	complete: "completed",
	cancel: "cancelled",
	reset: "todo",
};

/**
 * The app's own answer to "what happened to that approval request?" — asked by
 * `approval.status`, and returned by an attach-only request that found nothing
 * to join. `none` means the app holds no record: it restarted (only an unanswered
 * completion request survives that), the record aged out, or the request never arrived. It is NOT evidence of a decline, and
 * `taskStatus` is the only thing that says whether the move happened anyway.
 */
export interface AgentApprovalStatus {
	kind: DestructiveApprovalKind;
	state: "pending" | "answered" | "none";
	/** Present only when `state` is `answered`. */
	approved?: boolean;
	taskStatus: TaskStatus;
	/** Present when `answered`: the request was voided because its run ended — nobody answered it. */
	stale?: boolean;
	/** Present with `stale` when new work for the task withdrew the request: the task itself goes on. */
	newWork?: boolean;
	/** `reset` only: whether the task still has a run to reset. */
	resetNeeded?: boolean;
}

/** A request a dev3 conversation asked for without waiting: on disk, so the next start can wait again or say it is gone. */
export interface AwaitedApproval {
	requestId: string;
	kind: DestructiveApprovalKind;
	/** The target as the asker names it. */
	ref: string;
	/** The asker's own task. */
	own: boolean;
	/** The dev3 process that holds the request. */
	pid: number;
	chatId?: string;
}

/** The user was asked; the answer comes to the asking dev3 conversation as a message. */
export interface AgentApprovalPending {
	pending: true;
}

export function isAgentApprovalPending(data: unknown): data is AgentApprovalPending {
	return typeof data === "object" && data !== null && (data as { pending?: unknown }).pending === true;
}

/** Wire shape of an attach-only request that had no live request to join. */
export interface AgentApprovalNotAttached {
	attached: false;
	status: AgentApprovalStatus;
}

export function isAgentApprovalNotAttached(data: unknown): data is AgentApprovalNotAttached {
	return typeof data === "object" && data !== null && (data as { attached?: unknown }).attached === false;
}

/**
 * One request still waiting for the user, as `dev3 approvals list` reports it.
 * Read-only: listing never shows, holds or answers a dialog.
 */
export interface PendingApprovalSummary {
	requestId: string;
	kind: "complete" | "cancel" | "reset" | "launch";
	taskId: string;
	projectId: string;
	/** Null only for a request created without dialog context. */
	taskTitle: string | null;
	seqLabel: string | null;
	projectName: string | null;
	/** `launch` only: the task that asked, when a task asked. Seq is per project, so prefer the id. */
	requesterTaskId: string | null;
	requesterSeq: number | null;
	requesterTitle: string | null;
	/** `launch` only: the registered external sender that asked, if one did. */
	requesterSenderId: string | null;
	/** Why the agent asked (`--reason`), or null when it gave none. */
	reason: string | null;
	/** ISO 8601, like every other time in the CLI's --json output. */
	createdAt: string;
	/** ISO time the request approves itself, or null when it never will. */
	autoApproveAt: string | null;
	/** A user touched the dialog, so only an explicit answer settles it. */
	heldByUser: boolean;
	/** Its dialog reached a screen. */
	shown: boolean;
}
