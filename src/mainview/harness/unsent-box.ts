import { parseUnsentKey, type UnsentKey } from "../../shared/unsent-text";
import { forgetUnsent, registerUnsentKind, saveUnsent } from "../unsent-text";
import { stashKept } from "./composer-stash";

export interface UnsentBox<T> {
	get: (key: UnsentKey) => T | undefined;
	set: (key: UnsentKey, value: T) => void;
	/** `saved`: its words are on their way elsewhere; the disk lets go once they arrived, and they come back when they did not. */
	delete: (key: UnsentKey, saved?: Promise<boolean>) => void;
	/** Tests only. */
	clear: () => void;
}

/**
 * One kind of small text box beside the composer, held in memory and on disk. `words`: what the user typed in a value;
 * one without any is not saved. Words another window lost its box with go to the chat's stash.
 */
export function unsentBox<T extends object>(kind: string, words: (value: T) => string, onChange?: () => void, worth: (value: T) => boolean = (value) => !!words(value).trim()): UnsentBox<T> {
	const held = new Map<UnsentKey, T>();
	registerUnsentKind(kind, {
		adopt: (key, value) => {
			if (value === null) held.delete(key);
			else held.set(key, value as T);
			onChange?.();
		},
		setAside: (key, value) => (value === null ? undefined : stashKept(parseUnsentKey(key).chatKey, { text: words(value as T) })),
	});
	return {
		get: (key) => held.get(key),
		set: (key, value) => {
			held.set(key, value);
			if (worth(value)) saveUnsent(key, () => value);
			else forgetUnsent(key);
			onChange?.();
		},
		delete: (key, saved) => {
			const was = held.get(key);
			held.delete(key);
			onChange?.();
			if (!saved) return forgetUnsent(key);
			void saved.then((ok) => {
				if (held.has(key)) return;
				if (ok) return forgetUnsent(key);
				if (!was) return;
				held.set(key, was);
				onChange?.();
			});
		},
		clear: () => held.clear(),
	};
}
