import { ACTIVE_STATUSES } from "./task-status";
import { priorityRank } from "./task-priority";
import type { Task } from "./task";
import { isDev3Variant } from "../dev3-agent";

// ---- Task type ----

/** Named agent roles; only coordinators receive a sort lift. */
export const TASK_TYPES = ["coordinator", "pr-review", "board-cleanup"] as const;

export type TaskType = (typeof TASK_TYPES)[number];

/** Narrows free-form input (CLI, older data file) to a known task type. */
export function normalizeTaskType(input: string): TaskType | null {
	const value = input.trim().toLowerCase();
	return (TASK_TYPES as readonly string[]).includes(value) ? (value as TaskType) : null;
}

export function isCoordinatorTask(task: { taskType?: TaskType | null }): boolean {
	return task.taskType === "coordinator";
}

/** Derived so no writer can accidentally enable merge completion for an audit or coordinator. */
export function taskCompletesManually(
	task: { manualCompletion?: boolean; taskType?: TaskType | null },
): boolean {
	return task.manualCompletion === true || isCoordinatorTask(task) || task.taskType === "board-cleanup";
}

/** Who decides that a task is finished. `agent` = opted in to `task move --status completed --force`. */
export type TaskCompletionOwner = "dev3" | "user" | "agent";

export function taskCompletionOwner(
	task: { manualCompletion?: boolean; selfCompletion?: boolean; taskType?: TaskType | null },
): TaskCompletionOwner {
	if (task.selfCompletion === true) return "agent";
	return taskCompletesManually(task) ? "user" : "dev3";
}

/** A merge is reported without suggesting completion: someone other than dev3 owns that call. */
export function taskSkipsMergeSuggestion(
	task: { manualCompletion?: boolean; selfCompletion?: boolean; taskType?: TaskType | null },
): boolean {
	return taskCompletionOwner(task) !== "dev3";
}

/**
 * Rank offset added to a hibernated task so it sinks below every live P4 while
 * hibernated tasks stay internally ordered by their own priority. Any value
 * above the highest priority rank works; 10 keeps the two bands readable in a
 * debugger.
 */
export const HIBERNATED_SORT_OFFSET = 10;

/**
 * Rank offset added to a task with no agent. Sits between the live band and the
 * hibernated one: a task without an agent is not running, but unlike hibernation nobody
 * chose it, so it stays the first thing under the live work.
 */
export const NO_AGENT_SORT_OFFSET = 5;

/**
 * Rank offset lifting a live coordinator above every live priority band: it is
 * the task the user talks to in order to reach all the others, so it must never
 * be scrolled to. Negative and wider than the P0–P4 spread, so the coordinator
 * band (−10…−6) cannot collide with the live band (0…4).
 *
 * Deliberately applied ONLY while the coordinator is live — a hibernated or
 * no-agent coordinator sinks like any other task, because a lift would
 * advertise an agent that is not there.
 */
export const COORDINATOR_SORT_OFFSET = -10;

/**
 * The subset of a task the shared sort comparator reads. Every field is
 * optional: a caller ranking a stub (a test, a CLI row) only has to supply what
 * it actually knows, and a missing field simply keeps the task in the live band.
 */
export type TaskSortFields = Partial<
	Pick<
		Task,
		| "priority"
		| "hibernated"
		| "status"
		| "worktreePath"
		| "runtimeState"
		| "agentExitedAt"
		| "draft"
		| "preparing"
		| "shuttingDown"
		| "taskType"
		| "agentId"
		| "primaryChatId"
	>
>;

/**
 * Is this task's agent session gone? True for a task still parked in an active
 * column with its worktree intact, whose runtime the boot probe found dead —
 * the app was force-quit or the machine restarted, and tmux/the native host did
 * not survive it. Derived, never stored: attaching a terminal writes the runtime
 * hint back to `running` and the task rejoins the live band. Never true for a
 * dev3 task: it has no terminal to lose, yet an older build's boot probe marks it idle.
 */
export function isTaskDisconnected(task: TaskSortFields): boolean {
	if (isDev3Variant(task)) return false;
	if (task.hibernated || task.draft || task.preparing || task.shuttingDown) return false;
	if (!task.worktreePath) return false;
	if (!task.status || !ACTIVE_STATUSES.includes(task.status)) return false;
	return task.runtimeState?.runtime === "idle";
}

/**
 * Is the terminal alive but the main agent gone? True for an active task whose
 * runtime is not `idle` and whose agent-exit probe left {@link Task.agentExitedAt}:
 * the pane now runs only a shell. Derived from the persisted flag, never probed here.
 */
export function isTaskAgentExited(task: TaskSortFields): boolean {
	if (task.hibernated || task.draft || task.preparing || task.shuttingDown) return false;
	if (!task.worktreePath) return false;
	if (!task.status || !ACTIVE_STATUSES.includes(task.status)) return false;
	return task.runtimeState?.runtime !== "idle" && !!task.agentExitedAt;
}

/**
 * No agent is running: the terminal is gone ({@link isTaskDisconnected}) or only a shell is left ({@link isTaskAgentExited}).
 * Never true while a dev3 chat is primary: the terminal is then optional and its end leaves the chat working.
 */
export function isTaskAgentless(task: TaskSortFields): boolean {
	if (task.primaryChatId) return false;
	return isTaskDisconnected(task) || isTaskAgentExited(task);
}

/**
 * Is an agent working on this task right now? A working status alone is not enough:
 * a parked, hibernated, agentless or shutting-down task has nobody working on it.
 */
export function isTaskWorking(task: TaskSortFields): boolean {
	if (task.draft || task.hibernated || task.shuttingDown) return false;
	if (task.status !== "in-progress" && task.status !== "review-by-ai") return false;
	return !isTaskAgentless(task);
}

/**
 * Does this task look like it has an agent session running right now? Derived
 * from persisted state only — nothing is probed — so it may only decide whether
 * to TELL the user something, never whether a delivery happened. A launch that
 * has not happened yet (`todo`, draft, preparing) reads false on purpose: such a
 * task still gets its description as the agent's first prompt.
 */
export function taskAgentSessionLooksLive(task: TaskSortFields): boolean {
	if (task.hibernated || task.draft || task.preparing || task.shuttingDown) return false;
	if (!task.worktreePath) return false;
	if (!task.status || !ACTIVE_STATUSES.includes(task.status)) return false;
	return !isTaskAgentless(task);
}

/** A coordinator that earns the lift: live, not parked and with an agent. */
export function isLiftedCoordinator(task: TaskSortFields): boolean {
	return isCoordinatorTask(task) && !task.hibernated && !isTaskAgentless(task);
}

/**
 * A coordinator board lists pin on top: not hibernated and still in an active column.
 * One with no agent stays pinned, as in the sidebar: after a restart it is the task to resume.
 */
export function isPinnedCoordinator(task: TaskSortFields): boolean {
	return isCoordinatorTask(task) && !task.hibernated && !!task.status && ACTIVE_STATUSES.includes(task.status);
}

/**
 * Sort rank of a task: its {@link priorityRank}, plus {@link HIBERNATED_SORT_OFFSET}
 * when hibernated, {@link NO_AGENT_SORT_OFFSET} when it has no agent, or
 * {@link COORDINATOR_SORT_OFFSET} when it is a live coordinator. None of the
 * three writes `priority`, so a woken, resumed or demoted task returns to its
 * rightful place in the queue.
 *
 * The sink bands are tested first on purpose: a parked coordinator is not the
 * thing to look at, so it loses the lift for as long as it is parked.
 */
export function taskSortRank(task: TaskSortFields): number {
	const rank = priorityRank(task.priority);
	if (task.hibernated) return rank + HIBERNATED_SORT_OFFSET;
	if (isTaskAgentless(task)) return rank + NO_AGENT_SORT_OFFSET;
	if (isLiftedCoordinator(task)) return rank + COORDINATOR_SORT_OFFSET;
	return rank;
}

/**
 * The one comparator every task list sorts by: strict priority bands, then a
 * no-agent band, then a hibernated sink band. Deliberately splits a variant
 * group when one variant is parked — the board should show honestly how many
 * attempts are still alive.
 */
export function compareTaskSortRank(a: TaskSortFields, b: TaskSortFields): number {
	return taskSortRank(a) - taskSortRank(b);
}
