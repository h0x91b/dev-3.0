import { NEW_TASK_OWNER, type UnsentKey, unsentKey } from "../shared/unsent-text";
import { forgetUnsent, registerUnsentKind, saveUnsent } from "./unsent-text";
import { randomUUID } from "./uuid";

/** What the user wrote in a New Task form that never became a task. */
export interface UnsentTaskForm {
	projectId: string;
	text: string;
	title: string | null;
}

/** Forms a restart cut off. A form open in another window is that window's own: two forms are two tasks. */
const leftovers = new Map<UnsentKey, UnsentTaskForm>();
registerUnsentKind("form", {
	adopt: (key, value, leftover) => {
		if (value === null) leftovers.delete(key);
		else if (leftover) leftovers.set(key, value as UnsentTaskForm);
	},
});

/** The form to open for this project: one a restart cut off, else an empty one. Reading takes nothing. */
export function unsentTaskForm(projectId: string): { key: UnsentKey; form: UnsentTaskForm | null } {
	const found = [...leftovers].find(([, form]) => form.projectId === projectId);
	return found ? { key: found[0], form: found[1] } : { key: unsentKey(NEW_TASK_OWNER, "form", randomUUID()), form: null };
}

export function keepTaskForm(key: UnsentKey, form: UnsentTaskForm): void {
	leftovers.delete(key);
	if (form.text.trim() || form.title?.trim()) saveUnsent(key, () => form);
	else forgetUnsent(key);
}

/** Created or thrown away by the user. */
export function forgetTaskForm(key: UnsentKey): void {
	leftovers.delete(key);
	forgetUnsent(key);
}
