import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { Project, Task } from "../shared/types";
import * as data from "./data";

function samePath(a: string, b: string): boolean {
	if (resolve(a) === resolve(b)) return true;
	// The same directory under another spelling (a symlinked home, /var vs /private/var). Comparing real
	// paths identifies a folder; it does not let a symlink inside it redirect a write (see below).
	try {
		return realpathSync(a) === realpathSync(b);
	} catch {
		return false;
	}
}

/**
 * The folder whose `.dev3/config*.json` a config call reads or writes: the project itself, or the
 * worktree of one of its own tasks, returned as stored. Any other folder is refused, so neither an
 * RPC caller nor the CLI can drop a config file (or an auto-commit) into an arbitrary directory.
 */
export async function projectConfigDir(project: Project, worktreePath: string | undefined, tasks?: readonly Task[]): Promise<string> {
	if (!worktreePath) return project.path;
	if (samePath(worktreePath, project.path)) return project.path;
	tasks ??= await data.loadTasks(project);
	const task = tasks.find((candidate) => candidate.worktreePath && samePath(candidate.worktreePath, worktreePath));
	if (!task?.worktreePath) throw new Error("Not a worktree of this project");
	return task.worktreePath;
}
