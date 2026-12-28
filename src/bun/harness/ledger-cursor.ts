/**
 * Folds a conversation's records from the state as it stood before the newest run, so a grown ledger costs its tail.
 * The result is the one a fold of the whole array gives.
 */
import type { LedgerRecord } from "./ledger";

/** `base` null folds from empty. A step never changes `base`, nor anything reachable from it. */
type FoldStep<S> = (base: S | null, records: readonly LedgerRecord[]) => S;

const needsFullFold = new WeakSet<readonly LedgerRecord[]>();

/** An array whose records differ from the ones a kept state may come from. */
export function requireFullFold(current: readonly LedgerRecord[]): void {
	needsFullFold.add(current);
}

/** Written by an older dev3: these are read across the whole conversation. */
function isLegacy(record: LedgerRecord): boolean {
	if (record.type === "run-start") return !!record.question || !!record.dismissalTold;
	if (record.type === "run-end") return !!record.question || !!record.questionWithdrawn;
	return record.type === "question-dismissed";
}

/** Whether a record in `span` changes what earlier records mean. */
function reachesBack(span: readonly LedgerRecord[]): boolean {
	const runs = new Set(span.flatMap((record) => (record.type === "run-start" ? [record.runId] : [])));
	return span.some((record) => {
		if (isLegacy(record)) return true;
		// It also takes the topic from an earlier run of the same words, which its run id does not name.
		if (record.type === "input-requeued") return true;
		if (record.type === "run-end" || record.type === "steer" || record.type === "steers-returned") return !runs.has(record.runId);
		return record.type === "run-start" && !!(record.droppedQuestions?.length || record.droppedDiscussions?.length);
	});
}

export function ledgerCursor<S>(step: FoldStep<S>): (current: readonly LedgerRecord[]) => S {
	/** One slot per conversation, by its first record: the state before the run-start `start`. */
	const slots = new WeakMap<LedgerRecord, { start: LedgerRecord; state: S }>();
	return (current) => {
		let newest = current.length - 1;
		while (newest >= 0 && current[newest].type !== "run-start") newest--;
		if (newest <= 0 || needsFullFold.has(current)) return step(null, current);
		const tail = current.slice(newest);
		if (reachesBack(tail)) return step(null, current);
		const slot = slots.get(current[0]);
		if (slot && slot.start === current[newest]) return step(slot.state, tail);
		const from = slot ? current.lastIndexOf(slot.start, newest) : -1;
		const span = from >= 0 ? current.slice(from, newest) : null;
		let before: S;
		if (slot && span && !reachesBack(span)) before = step(slot.state, span);
		else {
			const prefix = current.slice(0, newest);
			if (prefix.some(isLegacy)) return step(null, current);
			before = step(null, prefix);
		}
		slots.set(current[0], { start: current[newest], state: before });
		return step(before, tail);
	};
}
