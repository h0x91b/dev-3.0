import { taskOrigin, type Task } from "../shared/types";

/**
 * Whose words the task's agent works on now: the user's own, or those of a coordinator
 * (its authority counts like the user's). dev3's notices and ordinary peers change nothing.
 * In memory: after a restart the task's origin answers. See
 * `decisions/2026/12/24/completion-waits-for-the-users-reaction.md`.
 */
export interface LastWord {
	by: "user" | "coordinator";
	/** Epoch ms; null when only the task's origin is known. */
	at: number | null;
}

const lastWords = new Map<string, LastWord>();

export function noteLastWord(taskId: string, by: LastWord["by"], at = Date.now()): void {
	lastWords.set(taskId, { by, at });
}

export function forgetLastWord(taskId: string): void {
	lastWords.delete(taskId);
}

/** The last word on `task`; for one nobody wrote to yet, whoever opened it. Null: an automation. */
export function lastWordOn(task: Pick<Task, "id" | "origin">): LastWord | null {
	const known = lastWords.get(task.id);
	if (known) return known;
	const { kind } = taskOrigin(task);
	if (kind === "automation") return null;
	return { by: kind === "task" ? "coordinator" : "user", at: null };
}
