import { useEffect } from "react";
import { type UnsentKey, unsentKey } from "../shared/unsent-text";
import { useT } from "./i18n";
import { toast } from "./toast";
import { forgetUnsent, registerUnsentKind, saveUnsent } from "./unsent-text";
import { randomUUID } from "./uuid";

/**
 * Edits of something that has a Save button: a description, a script, a prompt. Each open editor has a slot of its own,
 * so two windows editing one thing never overwrite each other. Save and Cancel end it; one that a restart or a closing
 * panel cut off is offered to the next editor of the same thing.
 */
export interface UnsentEdit<T> {
	key: UnsentKey;
	/** What an earlier editor left; null: start from what is saved. */
	left: T | null;
}

const kept = new Map<UnsentKey, unknown>();
const open = new Set<UnsentKey>();
registerUnsentKind("saved-edit", {
	adopt: (key, value, leftover) => {
		if (value === null) kept.delete(key);
		else if (leftover) kept.set(key, value);
	},
});

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Starts editing `what` of `owner` (a task's id, or `NEW_TASK_OWNER` for anything else). Reading takes nothing. */
export function openUnsentEdit<T>(owner: string, what: string, saved: T): UnsentEdit<T> {
	const prefix = unsentKey(owner, "saved-edit", `${what}:`);
	const found = [...kept].find(([key, value]) => key.startsWith(prefix) && !open.has(key) && !same(value, saved));
	return found ? { key: found[0], left: found[1] as T } : { key: prefix + randomUUID(), left: null };
}

/** Whether an earlier editor left something here. */
export function hasUnsentEdit<T>(owner: string, what: string, saved: T): boolean {
	return openUnsentEdit(owner, what, saved).left !== null;
}

/** Saved, or thrown away by the user. */
export function forgetUnsentEdit(edit: UnsentEdit<unknown> | null): void {
	if (!edit) return;
	kept.delete(edit.key);
	forgetUnsent(edit.key);
}

/** Keeps `value` while the editor is open and it differs from `saved`; null: nothing is being edited. */
export function useUnsentEdit<T>(edit: UnsentEdit<T> | null, value: T, saved: T): void {
	const t = useT();
	const key = edit?.key;
	const cameBack = !!edit && edit.left !== null;
	useEffect(() => {
		if (!key) return;
		open.add(key);
		if (cameBack) toast.info(t("unsentEdit.cameBack"));
		return () => void open.delete(key);
	}, [key]); // eslint-disable-line react-hooks/exhaustive-deps
	const words = JSON.stringify(value);
	const unchanged = same(value, saved);
	useEffect(() => {
		if (!edit) return;
		if (unchanged) return forgetUnsentEdit(edit);
		kept.set(edit.key, value);
		saveUnsent(edit.key, () => value);
	}, [key, words, unchanged]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Tests only: a new page. */
export function _resetUnsentEdits(): void {
	kept.clear();
	open.clear();
}
