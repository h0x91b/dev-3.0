/**
 * What the meter reads from a session's branch, kept between model calls. A long chat's branch holds tens of thousands
 * of entries and only grows, so each fact about it is a fold: the next call adds the new entries alone. A branch that is
 * not the known one plus new entries (the user edited an earlier message, another session) is folded from the start.
 */
export interface Fold<Entry, State, Params = undefined> {
	start: (params: Params) => State;
	/** Adds `branch[index]`; every entry before it is in `state` already. */
	add: (state: State, entry: Entry, index: number, branch: readonly Entry[], params: Params) => void;
}

interface Progress {
	/** How many entries `state` holds. */
	done: number;
	state: unknown;
}

interface KnownBranch {
	/** The array last seen: pi returns a new one for every branch it hands out. */
	seen: readonly object[];
	entries: object[];
	folds: Map<object, Map<string, Progress>>;
}

/** By a branch's first entry: a session has one, and what is kept goes with it. */
const known = new WeakMap<object, KnownBranch>();
/** Parameters one fold keeps states for: a chat rarely moves between more models than this. */
const MAX_STATES = 4;

function knownBranch(branch: readonly object[]): KnownBranch {
	const kept = known.get(branch[0]);
	// Every entry is compared, by reference: that costs microseconds, and a wrong guess would change what the model is sent.
	if (kept?.seen === branch && kept.entries.length === branch.length) return kept;
	if (kept && kept.entries.length <= branch.length && kept.entries.every((entry, index) => entry === branch[index])) {
		for (let index = kept.entries.length; index < branch.length; index++) kept.entries.push(branch[index]);
		kept.seen = branch;
		return kept;
	}
	const fresh: KnownBranch = { seen: branch, entries: [...branch], folds: new Map() };
	known.set(branch[0], fresh);
	return fresh;
}

/**
 * `fold` over the whole branch. `params`: plain values it depends on beside the entries. The state is shared and goes on
 * growing with the branch: read it at once, never change it, and pass the same `fold` object each time.
 */
export function folded<Entry extends object, State>(branch: readonly Entry[], fold: Fold<Entry, State>): State;
export function folded<Entry extends object, State, Params>(branch: readonly Entry[], fold: Fold<Entry, State, Params>, params: Params): State;
export function folded<Entry extends object, State, Params>(branch: readonly Entry[], fold: Fold<Entry, State, Params>, params?: Params): State {
	const given = params as Params;
	if (branch.length === 0) return fold.start(given);
	const key = JSON.stringify(params) ?? "";
	const { folds } = knownBranch(branch);
	let states = folds.get(fold);
	if (!states) folds.set(fold, (states = new Map()));
	let progress = states.get(key);
	if (!progress) {
		if (states.size >= MAX_STATES) states.delete(states.keys().next().value as string);
		states.set(key, (progress = { done: 0, state: fold.start(given) }));
	}
	const state = progress.state as State;
	for (; progress.done < branch.length; progress.done++) fold.add(state, branch[progress.done], progress.done, branch, given);
	return state;
}
