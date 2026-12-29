import type { Dispatch } from "react";
import { api } from "../rpc";
import { toast } from "../toast";
import { trackEvent } from "../analytics";
import { agentTelemetryId } from "../../shared/telemetry-agent";
import posthog from "../posthog";
import { confirmTaskCompletion } from "./confirmTaskCompletion";
import { confirmTaskReset } from "./confirmTaskReset";
import { isKnownPreparationFailure, preparationFailureMessage } from "./preparationFailureMessage";
import { claimTaskCompletionSound } from "../task-sounds";
import { isNeedsYouSoundStatus } from "../../shared/task-sound-statuses";
import { ACTIVE_STATUSES, isAttachedRepoInTaskFolder, taskNeedsReset, type Task, type Project, type TaskStatus } from "../../shared/types";

/**
 * Starting a To Do card is a launch (agent + variant picker), never a bare column
 * move: the lifecycle refuses a start without an explicit launch. Surfaces that
 * only know "move to status" hand the launch to the app-level launch modal.
 */
export const LAUNCH_REQUESTED_EVENT = "dev3:launchRequested";
export interface LaunchRequestedDetail {
	task: Task;
	project: Project;
	targetStatus: TaskStatus;
	/** `addAttempts` adds variants to a running task instead of starting one. */
	mode?: "spawn" | "addAttempts";
	/** Open with Launch later → After task already picked (the context menu's "Start after…"). */
	startAfter?: boolean;
}

/**
 * `moveTaskToStatus` closed a task (completed, cancelled or back to To Do): App leaves
 * that task's screen if it is the one open.
 */
export const TASK_CLOSED_EVENT = "dev3:taskClosed";
export interface TaskClosedDetail {
	taskId: string;
}

function announceTaskClosed(taskId: string): void {
	window.dispatchEvent(new CustomEvent<TaskClosedDetail>(TASK_CLOSED_EVENT, { detail: { taskId } }));
}

import type { AppAction } from "../state";
import type { TFunction } from "../i18n";

function isTerminalStatus(status: TaskStatus): boolean {
	return status === "completed" || status === "cancelled";
}

export interface MoveTaskToStatusOptions {
	task: Task;
	project: Project;
	newStatus: TaskStatus;
	dispatch: Dispatch<AppAction>;
	t: TFunction;
	/** Open the task from the terminal-state confirmation card. */
	onOpenTask?: () => void;
	/** Run the unpushed/uncommitted confirmation before terminal moves. Default true. */
	confirm?: boolean;
	/**
	 * Always show the terminal-move dialog, even with a clean branch or no
	 * worktree. Set by one-click affordances (the card's quick-complete ✓) where
	 * a mis-click must not silently complete a task.
	 */
	alwaysConfirm?: boolean;
	/** The control the user clicked: the confirmation opens as a popover beside it. */
	anchor?: HTMLElement | null;
	/** Toggle a per-card "moving" spinner while the background RPC is in flight. */
	onMovingChange?: (moving: boolean) => void;
	/** Run right after the optimistic update commits (e.g. close the dialog the move came from). */
	afterOptimistic?: () => void;
	/** Run only after the server confirms the move (after both RPC attempts succeed). Not called on failure. */
	onSuccess?: () => void;
	/**
	 * Run when both RPC attempts failed. For surfaces holding their own list of
	 * tasks (the dashboard's activity rows), this is where a locally-dropped row
	 * comes back — `dispatch` only reverts the shared task state.
	 */
	onFailure?: (err: unknown) => void;
	/**
	 * On total RPC failure (both the normal and forced attempts), revert the
	 * optimistic update and surface a toast. Default true.
	 *
	 * Set false for "fire-and-forget" surfaces on the task's own screen
	 * (terminal toolbar, post-merge auto-complete): there the move is already
	 * committed in the user's mind and bouncing the card back would be jarring,
	 * so the failure is only logged.
	 */
	revertOnFailure?: boolean;
}

/**
 * Hand a launch to the app-level launch modal. A To Do card still owning a
 * worktree from an earlier run is reset (with consent) first — the lifecycle
 * refuses to re-initialise it. Resolves false when the user declined the reset.
 */
export async function requestTaskLaunch({
	task,
	project,
	targetStatus,
	dispatch,
	t,
	onOpenTask,
	mode,
}: Pick<MoveTaskToStatusOptions, "task" | "project" | "dispatch" | "t" | "onOpenTask"> & {
	targetStatus: TaskStatus;
	mode?: LaunchRequestedDetail["mode"];
}): Promise<boolean> {
	let launchTask = task;
	if (mode !== "addAttempts" && task.status === "todo" && task.worktreePath) {
		const outcome = await resetTaskToTodoWithConsent({ task, project, dispatch, t, onOpenTask });
		if (outcome !== "reset") return false;
		launchTask = { ...task, worktreePath: null, branchName: null };
	}
	window.dispatchEvent(new CustomEvent<LaunchRequestedDetail>(LAUNCH_REQUESTED_EVENT, {
		detail: { task: launchTask, project, targetStatus, mode },
	}));
	return true;
}

type ResetOptions = Pick<MoveTaskToStatusOptions,
	"task" | "project" | "dispatch" | "t" | "onOpenTask" | "onMovingChange" | "afterOptimistic" | "onSuccess" | "onFailure" | "revertOnFailure">;

/**
 * Confirm, then reset: decline changes nothing (no optimistic update, no RPC).
 * Exported for the launch paths that meet a To Do card still owning a worktree.
 */
export async function resetTaskToTodoWithConsent({
	task,
	project,
	dispatch,
	t,
	onOpenTask,
	onMovingChange,
	afterOptimistic,
	onSuccess,
	onFailure,
	revertOnFailure = true,
}: ResetOptions): Promise<"declined" | "reset" | "failed"> {
	const consent = await confirmTaskReset(task, project, t, onOpenTask);
	if (!consent) return "declined";
	const movedNow = new Date().toISOString();
	dispatch({
		type: "updateTask",
		task: { ...task, status: "todo", customColumnId: null, movedAt: movedNow, statusEnteredAt: movedNow },
	});
	dispatch({ type: "clearBell", taskId: task.id });
	afterOptimistic?.();
	onMovingChange?.(true);
	try {
		const { task: updated, keptBranches } = await api.request.resetTaskToTodo({ taskId: task.id, projectId: project.id, consent });
		dispatch({ type: "updateTask", task: updated });
		if (keptBranches.length > 0) {
			toast.info(t("task.resetKeptBranches", { branches: keptBranches.map((branch) => branch.name).join(", ") }), { taskId: task.id });
		}
		trackEvent("task_moved", { from_status: task.status, to_status: "todo", agent_name: agentTelemetryId(task.agentId) });
		posthog.capture("task_moved", { from_status: task.status, to_status: "todo" });
		onSuccess?.();
		return "reset";
	} catch (err) {
		onFailure?.(err);
		if (revertOnFailure) dispatch({ type: "updateTask", task });
		toast.error(t("task.resetFailed", { error: String(err) }), { taskId: task.id, projectId: project.id });
		return "failed";
	} finally {
		onMovingChange?.(false);
	}
}

/**
 * Single source of truth for moving a task to a new status from the UI.
 *
 * Every surface — board drag, card status menu, info panel, detail modal,
 * terminal toolbar, auto-complete on branch merge — goes through this so the
 * behaviour is identical everywhere:
 *
 *   1. Optional confirmation for terminal moves with unsaved git state.
 *   2. Optimistic update committed on the SAME tick the user acts, mirroring the
 *      server's end-state, plus — for terminal moves — the completion sound
 *      played instantly (no waiting on the bun round-trip, which can take
 *      seconds while the worktree is cleaned up).
 *   3. Background moveTask RPC with a force-retry fallback; revert + toast on
 *      total failure.
 *
 * Returns true if the move proceeded, false if the user cancelled at the
 * confirmation step.
 */
export async function moveTaskToStatus({
	task,
	project,
	newStatus,
	dispatch,
	t,
	onOpenTask,
	confirm = true,
	alwaysConfirm = false,
	anchor,
	onMovingChange,
	afterOptimistic,
	onSuccess,
	onFailure,
	revertOnFailure = true,
}: MoveTaskToStatusOptions): Promise<boolean> {
	const terminal = isTerminalStatus(newStatus);

	// To Do on a task with a run is a reset: a separate, always-confirmed path with
	// no force retry — `force` must never turn a refused reset into a destructive one.
	if (newStatus === "todo" && taskNeedsReset(task)) {
		const outcome = await resetTaskToTodoWithConsent({ task, project, dispatch, t, onOpenTask, onMovingChange, afterOptimistic, onSuccess, onFailure, revertOnFailure });
		if (outcome === "reset") announceTaskClosed(task.id);
		return outcome !== "declined";
	}

	if (task.status === "todo" && ACTIVE_STATUSES.includes(newStatus)) {
		return requestTaskLaunch({ task, project, targetStatus: newStatus, dispatch, t, onOpenTask });
	}

	// The repo whose unsaved-work check succeeded: the server removes a worktree in the task folder only if it is still this one.
	let approvedAttachedRepo: string | null | undefined;
	if (confirm && terminal && (task.worktreePath || alwaysConfirm)) {
		let checkedAttachedRepo: string | null = null;
		const proceed = await confirmTaskCompletion(task, project, newStatus, t, onOpenTask, {
			alwaysConfirm,
			anchor,
			onAttachedRepoChecked: (repo) => { checkedAttachedRepo = repo; },
		});
		if (!proceed) return false;
		if (isAttachedRepoInTaskFolder(task)) approvedAttachedRepo = checkedAttachedRepo;
	}

	const fromStatus = task.status;

	// Optimistic update mirroring the server's end-state so the card doesn't
	// flicker when the real task comes back. `statusEnteredAt` is stamped on every
	// move, not just terminal ones: it is what both the board and the sidebar sort
	// by, so without it the card would sit in its old slot until the RPC returns.
	const movedNow = new Date().toISOString();
	const optimisticTask: Task = terminal
		? {
			...task,
			status: newStatus,
			worktreePath: null,
			branchName: null,
			customColumnId: null,
			movedAt: movedNow,
			statusEnteredAt: movedNow,
		}
		: { ...task, status: newStatus, customColumnId: null, movedAt: movedNow, statusEnteredAt: movedNow };
	dispatch({ type: "updateTask", task: optimisticTask });
	// When the UI plays the completion sound here, tell the backend to skip its
	// own `taskSound` push — otherwise it comes back to a window and to every
	// attached remote browser, and the chime plays twice.
	// A card the user moved into a needs-you column themselves has nothing to
	// announce, so the UI claims that sound too and plays nothing.
	let clientPlayedSound = isNeedsYouSoundStatus(newStatus);
	let soundBatch: { soundBatchId?: string } = {};
	if (terminal) {
		dispatch({ type: "clearBell", taskId: task.id });
		const claimed = claimTaskCompletionSound(task.id, newStatus as "completed" | "cancelled");
		clientPlayedSound = claimed.clientPlayedSound;
		if (claimed.soundBatchId) soundBatch = { soundBatchId: claimed.soundBatchId };
		// Before the RPC: its worktree teardown must not run under an open task screen.
		// If the move fails and reverts, the error toast links back to the task.
		announceTaskClosed(task.id);
	}
	afterOptimistic?.();

	onMovingChange?.(true);
	try {
		let updated: Task;
		try {
			updated = await api.request.moveTask({ taskId: task.id, projectId: project.id, newStatus, clientPlayedSound, ...soundBatch, approvedAttachedRepo });
		} catch {
			// Environment is likely broken (missing worktree, etc.) — force it through.
			updated = await api.request.moveTask({ taskId: task.id, projectId: project.id, newStatus, force: true, clientPlayedSound, ...soundBatch, approvedAttachedRepo });
		}
		dispatch({ type: "updateTask", task: updated });
		trackEvent("task_moved", { from_status: fromStatus, to_status: newStatus, agent_name: agentTelemetryId(task.agentId) });
		posthog.capture("task_moved", { from_status: fromStatus, to_status: newStatus });
		// A non-terminal move can still be reverted, so it leaves the screen only once confirmed.
		if (!terminal && !ACTIVE_STATUSES.includes(newStatus)) announceTaskClosed(task.id);
		onSuccess?.();
	} catch (err) {
		onFailure?.(err);
		if (revertOnFailure) {
			dispatch({ type: "updateTask", task });
			const known = err instanceof Error && isKnownPreparationFailure(err.message);
			toast.error(t("task.failedMove", { error: known ? preparationFailureMessage(err.message, t) : String(err) }), { taskId: task.id, projectId: project.id });
		} else {
			console.error("moveTaskToStatus failed:", err);
		}
	} finally {
		onMovingChange?.(false);
	}
	return true;
}
