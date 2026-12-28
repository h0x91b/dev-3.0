import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { unsentKey } from "../../shared/unsent-text";
import { unsentBox } from "../harness/unsent-box";
import { useAdoptions } from "../unsent-text";

/** A review comment being written: where it points, as its surface puts it, and the words so far. */
interface StoredDraft { place: unknown; body: string }

const marked = (place: unknown): boolean => !!(place as { marks?: unknown[] } | null)?.marks?.length;
const worth = ({ place, body }: StoredDraft): boolean => !!body.trim() || marked(place);
/** On disk as they change, like the chat's own unsent text. A draft with neither words nor markers is not kept. */
const drafts = unsentBox<StoredDraft>("review", ({ body }) => body, undefined, worth);

/** Tests only. */
export function _resetReviewDrafts(): void {
	drafts.clear();
}

/** The task whose review the comments below belong to. */
export const ReviewOwner = createContext<string | undefined>(undefined);

export interface ReviewDraft<P> {
	/** Names the box: a field that shows it is keyed by this, or it would carry its words into another one. */
	id: string;
	place: P | null;
	body: string;
	/** Grows when the draft came from elsewhere: another window, or a comment the host refused. */
	revision: number;
	/** Points the comment at `place`; its words stay. */
	open: (place: P) => void;
	/** Same, with its words, as typed. Draws nothing: the field already shows them. */
	write: (place: P, body: string) => void;
	/** The words of the open draft, as typed. */
	type: (body: string) => void;
	/** `saved`: the comment is on its way; the draft goes once it is stored, and comes back when it was refused. */
	close: (saved?: Promise<boolean>) => void;
}

/** The unfinished comment on `surface` (a file, a picture, a comment being edited); null: none can be written there. */
export function useReviewDraft<P>(taskId: string | undefined, surface: string | null): ReviewDraft<P> {
	const key = taskId && surface ? unsentKey(taskId, "review", surface) : "";
	const adopted = useAdoptions(key);
	const [, redraw] = useState(0);
	const [refused, setRefused] = useState(0);
	useEffect(() => () => {
		const left = key ? drafts.get(key) : undefined;
		if (left && !worth(left)) drafts.delete(key);
	}, [key]);
	const write = useCallback((place: P, body: string) => {
		const held = drafts.get(key);
		if (!key || (held && held.body === body && JSON.stringify(held.place) === JSON.stringify(place))) return;
		drafts.set(key, { place, body });
	}, [key]);
	const open = useCallback((place: P) => {
		write(place, drafts.get(key)?.body ?? "");
		redraw((n) => n + 1);
	}, [key, write]);
	const type = useCallback((body: string) => {
		const held = drafts.get(key);
		if (held) write(held.place as P, body);
	}, [key, write]);
	const close = useCallback((saved?: Promise<boolean>) => {
		drafts.delete(key, saved);
		redraw((n) => n + 1);
		void saved?.then((ok) => { if (!ok) setRefused((n) => n + 1); });
	}, [key]);
	const held = key ? drafts.get(key) : undefined;
	const place = (held?.place as P | undefined) ?? null;
	const body = held?.body ?? "";
	const revision = adopted + refused;
	const id = `${key}#${revision}`;
	return useMemo(() => ({ id, place, body, revision, open, write, type, close }), [id, place, body, revision, open, write, type, close]);
}

/** One text field of a stored comment: its edit, or a reply to it. `null` while nothing is unsaved. */
export function useCommentText(field: "edit" | "reply", commentId: string): { text: string | null; type: (text: string | null) => void; close: (saved?: Promise<boolean>) => void } {
	const draft = useReviewDraft<true>(useContext(ReviewOwner), `${field}:${commentId}`);
	const { write, close } = draft;
	const type = useCallback((text: string | null) => (text === null ? close() : write(true, text)), [write, close]);
	return { text: draft.place ? draft.body : null, type, close };
}
