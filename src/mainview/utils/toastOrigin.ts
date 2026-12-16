import { getTaskTitle, type Project, type Task } from "../../shared/types";
import { taskToastContext, type ResolvedToastOrigin, type ToastOrigin } from "../toast";

/**
 * The source line and click of a toast that names a task or a project. A task on the open
 * board reads `#seq · project · title`. A task on another board is named by its board and
 * looked up when clicked (`open.taskElsewhere`): it may be finished or deleted by then.
 * An unknown id resolves to nothing rather than to a made-up source line.
 */
export function resolveToastOriginFrom(
	{ taskId, projectId }: ToastOrigin,
	boardTasks: readonly Task[],
	projects: readonly Project[],
	open: {
		task: (taskId: string, projectId: string) => void;
		taskElsewhere: (taskId: string, projectId: string) => void;
		project: (projectId: string) => void;
	},
): ResolvedToastOrigin | undefined {
	const task = taskId ? boardTasks.find((candidate) => candidate.id === taskId) : undefined;
	if (task) {
		const projectName = projects.find((p) => p.id === task.projectId)?.name;
		// getTaskTitle, not task.title — the push path composes the same line through it.
		return { context: taskToastContext(task.seq, projectName, getTaskTitle(task)), onClick: () => open.task(task.id, task.projectId) };
	}
	const project = projectId ? projects.find((p) => p.id === projectId) : undefined;
	if (!project) return undefined;
	if (taskId) return { context: project.name, onClick: () => open.taskElsewhere(taskId, project.id) };
	return { context: project.name, onClick: () => open.project(project.id) };
}
