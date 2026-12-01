import { taskUsesWorktree, type Project, type Task } from "../shared/types";
import { virtualWorkDir } from "./git";
import { OPS_DIR } from "./paths";

/**
 * Where a task without a worktree runs: an Operations task's own folder, or the
 * project folder itself when the project's git workflow is off and the task did
 * not ask for a worktree of its own. Null for a task that gets a worktree.
 */
export function folderWorkDir(project: Project, task: Task): string | null {
	if (project.kind === "virtual") return task.opsWorkDir?.trim() || virtualWorkDir(project, task);
	return taskUsesWorktree(project, task) ? null : project.path;
}

/**
 * The folder whose every process may be killed with the task, or null. A chosen
 * Operations folder or a gitless project folder is shared with the user and with
 * other tasks, so only a worktree or a managed Operations folder qualifies.
 */
export function taskOwnedFolder(project: Project, task: Task, folder: string | null): string | null {
	if (!folder) return null;
	if (taskUsesWorktree(project, task)) return folder;
	return folder.startsWith(`${OPS_DIR}/`) ? folder : null;
}
