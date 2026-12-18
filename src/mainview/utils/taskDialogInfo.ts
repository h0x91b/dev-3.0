import { buildTaskDialogSubject, getTaskTitle, taskSeqLabel } from "../../shared/types";
import type { Project, Task, TaskDialogSubject } from "../../shared/types";
import type { ConfirmOptions } from "../confirm";
import { taskTitleSlot } from "../components/TaskSeqLink";
import type { TFunction } from "../i18n";

type ConfirmInfo = NonNullable<ConfirmOptions["info"]>;

/**
 * Build the `confirm()` info card for a task-lifecycle prompt (completion /
 * cancel / branch-merged) from a wire {@link TaskDialogSubject}. Used by the
 * App-level push handlers, where the full task object is not available — only
 * the subject shipped in the push message. `subject` may be absent when an older
 * push omits it, in which case only the task title is shown.
 */
export function taskDialogInfoFromSubject(taskTitle: string, projectId: string, subject?: TaskDialogSubject, taskId?: string): ConfirmInfo {
	const id = taskId ? { taskId } : {};
	if (!subject) return { title: taskTitle, projectId, ...id };
	return {
		title: taskTitle,
		projectId,
		...id,
		body: subject.overview ?? undefined,
		seqLabel: subject.seqLabel,
		projectName: subject.projectName,
		priority: subject.priority,
		labels: subject.labels,
	};
}

/**
 * Convenience for renderer call sites that already hold the live `task` and
 * `project` (info panel, card, drag-to-complete): resolves the subject and maps
 * it to the confirm info card in one step. Equivalent to the wire path so every
 * worktree-destroying prompt renders the same context card.
 */
export function taskDialogInfo(task: Task, project: Project, onClick?: () => void): ConfirmInfo {
	const info = taskDialogInfoFromSubject(getTaskTitle(task), project.id, buildTaskDialogSubject(task, project), task.id);
	return onClick ? { ...info, onClick } : info;
}

/** The slim card a session prompt shows (title only), with the `#seq` that makes its title open the task behind the dialog. */
export function taskIdentityInfo(task: Task): ConfirmInfo {
	return { title: getTaskTitle(task), projectId: task.projectId, taskId: task.id, seqLabel: taskSeqLabel(task) };
}

/**
 * The message of a confirm that names its task only inside its copy (`Delete task "{title}"?`),
 * with that title as a link that opens the task behind the dialog.
 */
export function messageNamingTask(task: Task, title: string, t: TFunction, message: (title: string) => string): Pick<ConfirmOptions, "message" | "taskLinks"> {
	return {
		message: message(taskTitleSlot("subject", title)),
		taskLinks: { subject: { seq: task.seq, projectId: task.projectId, taskId: task.id, hint: t("taskRef.openBehindDialog") } },
	};
}
