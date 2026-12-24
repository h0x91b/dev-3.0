/** Where things are on a session's branch: the lookups the meter's cuts and projection share, each a fold of its own. */
import { type Fold, folded } from "./branch-fold";
import type { ProjectionEntry } from "./context-projection";
import { messageKey } from "./context-tokens";

export interface PlacedEdit {
	index: number;
	edit: ProjectionEntry;
}

export interface PlacedReply {
	index: number;
	key: string;
	id?: string;
}

export interface BranchFacts {
	/** The index of each entry by its id. */
	at: Map<string, number>;
	/** The indexes of a message's entries by its key: a key can come back. */
	byKey: Map<string, number[]>;
	/** The edits of each entry, oldest first. */
	edits: Map<string, PlacedEdit[]>;
	/** Keys of the messages an edit changed. */
	edited: Set<string>;
	replies: PlacedReply[];
	systems: { index: number; key: string }[];
	/** The index of the newest compaction; -1 without one. */
	compaction: number;
}

const FACTS: Fold<ProjectionEntry, BranchFacts> = {
	start: () => ({ at: new Map(), byKey: new Map(), edits: new Map(), edited: new Set(), replies: [], systems: [], compaction: -1 }),
	add(facts, entry, index, branch) {
		if (entry.id !== undefined && !facts.at.has(entry.id)) facts.at.set(entry.id, index);
		if (entry.type === "compaction") facts.compaction = index;
		else if (entry.type === "context_edit" && entry.targetId) {
			const edits = facts.edits.get(entry.targetId);
			if (edits) edits.push({ index, edit: entry });
			else facts.edits.set(entry.targetId, [{ index, edit: entry }]);
			const target = branch[facts.at.get(entry.targetId) ?? -1]?.message;
			if (target) facts.edited.add(messageKey(target));
		}
		if (entry.type !== "message" || !entry.message) return;
		const key = messageKey(entry.message);
		const places = facts.byKey.get(key);
		if (places) places.push(index);
		else facts.byKey.set(key, [index]);
		if (entry.message.role === "assistant") facts.replies.push({ index, key, id: entry.id });
		else if (entry.message.role === "system") facts.systems.push({ index, key });
	},
};

export const branchFacts = (branch: readonly ProjectionEntry[]): BranchFacts => folded(branch, FACTS);

/** The first position in `placed`, sorted by index, at or after `index`. */
export function firstFrom(placed: readonly { index: number }[], index: number): number {
	let low = 0;
	let high = placed.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		if (placed[middle].index < index) low = middle + 1;
		else high = middle;
	}
	return low;
}
