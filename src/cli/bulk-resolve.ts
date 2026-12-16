import type { Task } from "../shared/types";
import { STATUS_LABELS, getTaskTitle } from "../shared/types";
import { formatTaskRef } from "../shared/task-refs";
import type { ParsedArgs } from "./args";
import type { DryRunTask } from "./bulk";
import { expandShortId, resolveProjectId, type CliContext } from "./context";
import { exitError } from "./output";
import { sendRequest } from "./socket-client";

/** Resolves a task ref the way the real command would, for `--dry-run`. Read-only. */
export function dryRunResolver(socketPath: string, args: ParsedArgs, context: CliContext | null): (ref: string) => Promise<DryRunTask> {
	return async (ref) => {
		const params: Record<string, unknown> = { taskId: expandShortId(ref, context) };
		const projectId = resolveProjectId(args.flags.project, context);
		if (projectId) params.projectId = projectId;
		const resp = await sendRequest(socketPath, "task.show", params);
		if (!resp.ok) exitError(resp.error || `Task not found: ${ref}`);
		const task = resp.data as Task;
		return { id: task.id, seq: task.seq, title: getTaskTitle(task), status: task.customColumnId ? `custom column ${task.customColumnId.slice(0, 8)}` : (STATUS_LABELS[task.status] || task.status) };
	};
}

/** `<seq:12> "Fix the login race" (In Progress)` — one dry-run row's subject. */
export function describeDryRunTask(task: DryRunTask): string {
	return `${formatTaskRef(task.seq)} "${task.title}" (${task.status})`;
}

/**
 * The calling task, if the list names it. A bulk move or hibernate that includes it would
 * end this CLI's own session before the other rows are answered, so their results never
 * print. Refs that do not resolve are left to their own row to report.
 */
export async function findCallerAmong(socketPath: string, args: ParsedArgs, context: CliContext | null, refs: string[]): Promise<DryRunTask | null> {
	if (!context?.taskId) return null;
	const projectId = resolveProjectId(args.flags.project, context);
	const shown = await Promise.all(refs.map(async (ref) => {
		const resp = await sendRequest(socketPath, "task.show", { taskId: expandShortId(ref, context), ...(projectId ? { projectId } : {}) }).catch(() => null);
		return resp?.ok ? resp.data as Task : null;
	}));
	const own = shown.find((task) => task?.id === context.taskId);
	return own ? { id: own.id, seq: own.seq, title: getTaskTitle(own), status: STATUS_LABELS[own.status] || own.status } : null;
}
