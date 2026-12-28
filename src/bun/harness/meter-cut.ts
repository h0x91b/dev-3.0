/**
 * Which past meter lines a request leaves out. A committed `context_edit` or `context_fold` makes the provider re-read
 * everything after the earliest entry it changed, so the old lines in that part go with it at no further cost; a line
 * before that entry stays, as the cached prefix does. After a pause that outlived the cache the same holds from the
 * chat's first entry on (`meterExtension`). The first call after an edit pins where its cut starts in its
 * stamp: every later request, a retry and a restart leave out the same lines, and an edit from before this rule cuts none.
 */
import { branchFacts, firstFrom } from "./branch-facts";
import { type Fold, folded } from "./branch-fold";
import { contentAfter, failedReply, type ProjectionEntry } from "./context-projection";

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
	const { at, compaction } = branchFacts(branch);
	return compaction < 0 ? 0 : Math.min(compaction, at.get(branch[compaction].firstKeptEntryId ?? "") ?? compaction);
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
	const { at, edits } = branchFacts(branch);
	const from = keptFrom(branch);
	const places = [...targets].flatMap((id) => at.get(id) ?? []).filter((index) => index >= from && index <= sent).sort((a, b) => a - b);
	const earliest = places.map((index) => branch[index]).find((entry) => {
		const made = edits.get(entry.id ?? "");
		if (!made || failedReply(entry.message)) return false;
		const before = made.filter(({ index }) => index <= sent).pop()?.edit;
		return contentAfter(entry, before) !== contentAfter(entry, made[made.length - 1].edit);
	});
	return earliest?.id ?? null;
}

/** By the reply's key, the index of the stamp that first cut the line before it. */
type CutLines = Map<string, number>;
const cutFolds = new WeakMap<CutOf, Fold<CutEntry, CutLines>>();

function cutFold(cutOf: CutOf): Fold<CutEntry, CutLines> {
	let fold = cutFolds.get(cutOf);
	if (!fold) {
		fold = {
			start: () => new Map(),
			add(cut, entry, end, branch) {
				const from = cutOf(entry)?.from;
				if (from === undefined) return;
				const { at, replies } = branchFacts(branch);
				const start = at.get(from);
				if (start === undefined) return;
				for (let next = firstFrom(replies, start + 1); next < replies.length && replies[next].index < end; next++) if (!cut.has(replies[next].key)) cut.set(replies[next].key, end);
			},
		};
		cutFolds.set(cutOf, fold);
	}
	return fold;
}

export interface CutReplies {
	/** Whether the line before the reply with this key is out. */
	has: (key: string) => boolean;
	/** The same as the branch stood once it held the entry at `index`. */
	hadAt: (key: string, index: number) => boolean;
}

/** Which replies' lines are out: each stamp's cut takes those between the entry it names and itself. `pending`: the cut of the call being made. `cutOf`: one function, not a new one each time. */
export function cutReplies(branch: readonly CutEntry[], cutOf: CutOf, pending: string | null = null): CutReplies {
	const cut = folded(branch, cutFold(cutOf));
	const { at, byKey } = branchFacts(branch);
	const start = pending === null ? undefined : at.get(pending);
	return {
		has: (key) => cut.has(key) || (start !== undefined && (byKey.get(key)?.some((index) => index > start) ?? false)),
		hadAt: (key, index) => (cut.get(key) ?? Number.POSITIVE_INFINITY) <= index,
	};
}
