/**
 * What the coordinator settled itself, read from the ledger. Its records outlive a restarted conversation, a compaction
 * and the task they were about, so nothing here looks at the current conversation alone.
 * decisions/2026/12/27/human-attention-is-the-scarcest-resource.md
 */
import type { HarnessOwnDecision, HarnessOwnDecisions } from "../../shared/harness-conversation";
import type { LedgerRecord } from "./ledger";

/** Sent with every view; the rest of a longer list is in the history. */
const MAX_PUSHED = 30;

const states = new WeakMap<readonly LedgerRecord[], readonly HarnessOwnDecision[]>();

/** Oldest first. */
export function ownDecisions(records: readonly LedgerRecord[]): readonly HarnessOwnDecision[] {
	const known = states.get(records);
	if (known) return known;
	const list: HarnessOwnDecision[] = [];
	for (const record of records) {
		if (record.type === "decision-made") {
			const { type: _type, runId: _runId, toolCallId: _toolCallId, ...decision } = record;
			list.push(decision);
		} else if (record.type === "decisions-seen") {
			const last = list.findIndex((each) => each.id === record.through);
			for (const each of list.slice(0, last + 1)) each.seen = true;
		} else if (record.type === "decision-undo") {
			const decision = list.find((each) => each.id === record.id);
			if (decision) decision.undoAskedAt ??= record.at;
		}
	}
	states.set(records, list);
	return list;
}

/** For every view; nothing at all for a chat that never settled anything. */
export function decisionsView(records: readonly LedgerRecord[]): { decided?: HarnessOwnDecisions } {
	const all = ownDecisions(records);
	if (!all.length) return {};
	const unseen = all.filter((each) => !each.seen);
	return { decided: { unseen: unseen.slice(-MAX_PUSHED).reverse(), unseenCount: unseen.length, total: all.length, undoAsked: all.filter((each) => each.undoAskedAt).length } };
}

const flat = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/** The user was shown this very question, open or not: it is theirs. */
export function askedBefore(records: readonly LedgerRecord[], question: string): string | null {
	const words = flat(question);
	for (const record of records) {
		if (record.type === "question-asked" && [record.question, ...(record.items ?? []).map((item) => item.question)].some((each) => flat(each) === words)) return record.id;
	}
	return null;
}
