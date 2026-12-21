import type { Project, Task } from "../shared/types";
import { loadSettings } from "./settings";
import { dropQueuedAttentionReason, getPushMessage, isNotificationSuppressed, moveTask, notifyFromCliDesktop, pushCliAttention, setFocusMode } from "./rpc-handlers";

/** A turn that stopped on the user: badge it and tell the OS, since they have likely walked away. */
export async function raiseTurnAttention(project: Project, task: Task, reason: string): Promise<void> {
	if ((await loadSettings()).focusMode) setFocusMode(true);
	if (isNotificationSuppressed()) {
		pushCliAttention({ taskId: task.id, projectId: task.projectId, reason });
	} else {
		getPushMessage()?.("cliAttention", { taskId: task.id, reason });
	}
	notifyFromCliDesktop({ task, body: reason, projectName: project.name });
}

/**
 * Takes back the one badge reason whose cause went away (a question closed unanswered), leaving every other reason lit.
 * Never queued or silenced: like a clear, a stale badge has to go down even while Focus Mode holds new ones back.
 */
export function withdrawTurnAttention(task: Task, reason: string): void {
	dropQueuedAttentionReason(task.id, reason);
	getPushMessage()?.("cliAttention", { taskId: task.id, reason, withdraw: true });
}

/** Parks a task whose turn failed in Has Questions and raises its attention. */
export async function parkFailedTurn(project: Project, task: Task, reason: string, usageLimit: Task["usageLimit"]): Promise<Task> {
	let updated = task;
	if (usageLimit || task.status !== "user-questions" || task.customColumnId != null) {
		updated = await moveTask({ taskId: task.id, projectId: project.id, newStatus: "user-questions", ifStatus: task.status, skipQuestionsBadge: true, usageLimit });
	}
	await raiseTurnAttention(project, updated, reason);
	return updated;
}
