import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import type { ChatExtension } from "../shared/chat-extension";
import type { Task } from "../shared/types";
import * as data from "./data";
import { getExtensionsOverview, inspectExtension } from "./extensions";

const isForeign = (task: Pick<Task, "foreignCode" | "taskType">): boolean => task.foreignCode === true || task.taskType === "pr-review";

const isInside = (dir: string, path: string): boolean => {
	const rest = relative(dir, path);
	return rest === "" || (!rest.startsWith("..") && !isAbsolute(rest));
};

/** Whether the folder lies in the worktree of any task on someone else's code: a chat on its own code may name one too. */
async function isForeignCheckout(path: string): Promise<boolean> {
	for (const project of [...(await data.loadProjects()), ...(await data.loadVirtualProjects())]) {
		for (const task of await data.loadTasksUnfiltered(project)) {
			if (!task.worktreePath || !isForeign(task)) continue;
			const worktree = await realpath(task.worktreePath).catch(() => null);
			if (worktree && isInside(worktree, path)) return true;
		}
	}
	return false;
}

/**
 * What a reply's `<extension path>` may offer. The path is an agent's, so it is resolved here, links included, and the
 * answer names the real folder. Reads and hashes as Settings does; installs nothing and runs nothing.
 */
export async function chatExtension(task: Pick<Task, "foreignCode" | "taskType" | "worktreePath">, path: string): Promise<ChatExtension> {
	if (isForeign(task)) return { state: "foreign" };
	// A network path would sign in to its server just by being looked at.
	if (typeof path !== "string" || !path.trim() || path.includes("\0") || /^[\\/]{2}/.test(path.trim())) return { state: "unusable", reason: "path" };
	const asked = isAbsolute(path.trim()) ? path.trim() : task.worktreePath ? join(task.worktreePath, path.trim()) : null;
	const folder = asked && (await realpath(asked).catch(() => null));
	// A folder only: whose checkout a zip came from cannot be told, so none is offered here.
	if (!folder || !(await stat(folder)).isDirectory()) return { state: "unusable", reason: "missing" };
	if (await isForeignCheckout(folder)) return { state: "foreign" };
	try {
		const inspection = await inspectExtension({ path: folder });
		const present = (await getExtensionsOverview()).extensions.find(({ id }) => id === inspection.manifest.id);
		if (present && present.codeHash === inspection.codeHash && inspection.alreadyTrusted) return { state: "installed", inspection, off: present.status === "disabled" };
		return { state: "offered", inspection, ...(present ? { replaces: present.manifest?.version ?? null } : {}) };
	} catch (error) {
		return { state: "unusable", reason: "invalid", folder, problem: error instanceof Error ? error.message : String(error) };
	}
}
