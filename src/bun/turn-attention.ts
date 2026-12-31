import { parentTaskIdOf, type Project, type Task } from "../shared/types";
import { onItsWay } from "./card-delivery";
import { loadSettings } from "./settings";
import { moveTerminalCard } from "./terminal-card-move";
import { dropQueuedAttentionReason, getActiveContext, getPushMessage, isAppForeground, isNotificationSuppressed, notifyFromCliDesktop, pushCliAttention, setFocusMode } from "./rpc-handlers";

const onItsCoordinator = (task: Task): boolean => !!task.coordinatorJob && isAppForeground() && getActiveContext().taskId === parentTaskIdOf(task);

/** A turn that stopped on the user: badge it and tell the OS, since they have likely walked away. */
export async function raiseTurnAttention(project: Project, task: Task, reason: string): Promise<void> {
	if ((await loadSettings()).focusMode) setFocusMode(true);
	if (isNotificationSuppressed()) {
		pushCliAttention({ taskId: task.id, projectId: task.projectId, reason });
	} else {
		getPushMessage()?.("cliAttention", { taskId: task.id, reason });
	}
	// The coordinator's chat on screen already shows a job's question or failure on its card.
	if (!onItsCoordinator(task)) notifyFromCliDesktop({ task, body: reason, projectName: project.name });
}

/**
 * Takes back the one badge reason whose cause went away (a question closed unanswered), leaving every other reason lit.
 * Never queued or silenced: like a clear, a stale badge has to go down even while Focus Mode holds new ones back.
 */
export function withdrawTurnAttention(task: Task, reason: string): void {
	dropQueuedAttentionReason(task.id, reason);
	getPushMessage()?.("cliAttention", { taskId: task.id, reason, withdraw: true });
}

/** Raises the attention of a task whose turn failed, then parks it in Has Questions: a busy board must not eat the alert. */
export async function parkFailedTurn(
	project: Project,
	stored: Task,
	reason: string,
	usageLimit: Task["usageLimit"],
	turnFailure?: Task["turnFailure"],
): Promise<Task> {
	const task = onItsWay(stored);
	await raiseTurnAttention(project, task, reason);
	if (usageLimit || turnFailure || task.status !== "user-questions" || task.customColumnId != null) {
		return moveTerminalCard(stored, { newStatus: "user-questions", ifStatus: task.status, skipQuestionsBadge: true, usageLimit, turnFailure });
	}
	return task;
}
