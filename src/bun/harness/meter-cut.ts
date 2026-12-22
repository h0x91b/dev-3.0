/**
 * Which past meter lines a request leaves out. A committed `context_edit` or `context_fold` makes the provider re-read
 * everything after the earliest entry it changed, so the old lines in that part go with it at no further cost; a line
 * before that entry stays, as the cached prefix does. The first call after an edit pins where its cut starts in its
 * stamp: every later request, a retry and a restart leave out the same lines, and an edit from before this rule cuts none.
 */
import { contentAfter, failedReply, type ProjectionEntry } from "./context-projection";
import { messageKey } from "./context-tokens";

/** What a call's stamp keeps of its cut. */
export interface MeterCut {
	/** The earliest entry changed since the request before: lines after it, up to this call's own, are out. */
	from: string;
	/** What those lines held, by dev3's count. */
	tokens: number;
}

export interface CutEntry extends ProjectionEntry {
	/** On a compaction: where the entries it keeps begin. */
	firstKeptEntryId?: string;
}

type CutOf = (entry: CutEntry) => Pick<MeterCut, "from"> | null;

/** Index of the first entry the newest compaction left in the context. */
function keptFrom(branch: readonly CutEntry[]): number {
	const compaction = branch.filter((entry) => entry.type === "compaction").pop();
	return compaction ? branch.findIndex((entry) => entry === compaction || entry.id === compaction.firstKeptEntryId) : 0;
}

/**
 * The earliest entry of the last request whose content the edits committed since then really changed; null when there is
 * none. pi's own omission of a failed attempt is no such edit, nor is one that leaves its target as it was.
 * `isStamp`: whether an entry is a call's stamp, the last thing written before its request.
 */
export function editedSinceRequest(branch: readonly CutEntry[], isStamp: (entry: CutEntry) => boolean): string | null {
	let sent = branch.length - 1;
	while (sent >= 0 && !isStamp(branch[sent]) && !(branch[sent].type === "message" && branch[sent].message?.role === "assistant")) sent--;
	const targets = new Set(branch.slice(sent + 1).flatMap((entry) => (entry.type === "context_edit" && entry.targetId ? [entry.targetId] : [])));
	if (sent < 0 || targets.size === 0) return null;
	const earliest = branch.slice(keptFrom(branch), sent + 1).find((entry) => {
		if (!entry.id || !targets.has(entry.id) || failedReply(entry.message)) return false;
		const edits = branch.flatMap((edit, index) => (edit.type === "context_edit" && edit.targetId === entry.id ? [{ edit, index }] : []));
		const before = edits.filter(({ index }) => index <= sent).pop()?.edit;
		return contentAfter(entry, before) !== contentAfter(entry, edits[edits.length - 1].edit);
	});
	return earliest?.id ?? null;
}

/** Keys of the replies whose line is out: each stamp's cut takes those between the entry it names and itself. `pending`: the cut of the call being made. */
export function cutReplies(branch: readonly CutEntry[], cutOf: CutOf, pending: string | null = null): Set<string> {
	const out = new Set<string>();
	const cut = (from: string, end: number) => {
		const start = branch.findIndex((entry) => entry.id === from);
		if (start < 0) return;
		for (const { type, message } of branch.slice(start + 1, end)) if (type === "message" && message?.role === "assistant") out.add(messageKey(message));
	};
	branch.forEach((entry, index) => {
		const from = cutOf(entry)?.from;
		if (from !== undefined) cut(from, index);
	});
	if (pending !== null) cut(pending, branch.length);
	return out;
}
