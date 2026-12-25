/**
 * When the selective context cleanup is on: from a reading at the soft limit until a reading at the target, not until
 * the context merely fell back under the soft limit. A pure function of the session's branch, replayed on every call,
 * so it is one conversation's own, survives a restart, and gives a line already sent the same words again.
 * Host-side it only decides what the meter says: nothing here blocks a call, edits the context or compacts.
 */

/** Batches in a row that lower the reading by less than {@link SMALL_DROP} before the cleanup pauses. */
export const MAX_SMALL_BATCHES = 3;
/** Batches one cleanup may take in all, so work that refills the context cannot keep it on for good. */
export const MAX_BATCHES = 12;
/** Replies in a row that may pass without an edit before the cleanup pauses. */
export const MAX_IDLE_REPLIES = 6;
/** How often a pause that only the next user message lifts may be lifted that way without progress. */
export const MAX_ROUNDS = 3;
/** Replies in a row without a usage reading before the cleanup pauses. */
export const MAX_UNREAD_REPLIES = 3;
/** The share of the window a batch must lower the reading by to count as progress. */
export const SMALL_DROP = 0.02;
/** How far past a pause at or above the soft limit the context must grow before the cleanup is on again. */
export const REARM_GROWTH = 0.05;

/** The limits a stretch of the branch ran with, in tokens of the current window. */
export interface CleanupLimits {
	window: number;
	/** The soft limit, not rounded: a reading at it starts the cleanup. */
	soft: number;
	/** The target: a reading at or under it ends the cleanup. */
	target: number;
}

export type PauseReason =
	/** Batches no longer lower the reading. */
	| "small"
	/** The cleanup used all its batches. */
	| "budget"
	/** Replies passed without an edit. */
	| "idle"
	/** `context_list` showed too little to clear. */
	| "exhausted"
	/** The provider stopped reporting usage. */
	| "unread"
	/** The system text and tool schemas alone reach the target: no edit can get there. */
	| "fixed";

export interface CleanupState {
	phase: "off" | "on" | "paused";
	/** Set only on the first line after the phase changed, so a pause and the end are each told once. */
	news: "done" | "paused" | null;
	reading: number | null;
	/** The highest reading of this cleanup: whether it still counts once the limits change. */
	peak: number;
	/** What the tools estimate was freed since the reading; null when nothing was edited since. */
	edited: number | null;
	exhausted: boolean;
	batches: number;
	small: number;
	idle: number;
	unread: number;
	rounds: number;
	reason: PauseReason | null;
	/** A reading at which a paused cleanup is on again. */
	resumeAt: number;
	/** Whether the next user message lifts the pause. */
	resumeOnMessage: boolean;
	/** What no edit can clear, in tokens, where that alone reaches the target; 0 otherwise. */
	fixed: number;
}

export type CleanupEvent =
	/** A finished reply; null when it reported no usage. */
	| { kind: "reply"; tokens: number | null }
	/** An accepted `context_edit` or `context_fold`, with the tool's estimate of what it freed. */
	| { kind: "edit"; freed: number }
	/** `context_list` ran: an upper estimate of what can still be cleared. */
	| { kind: "listed"; clearable: number }
	/** A call was counted: what of it no edit can clear, 0 while the target is above that. */
	| { kind: "fixed"; tokens: number }
	| { kind: "user" }
	/** Any compaction, pi's own included: it already removed what a cleanup would. */
	| { kind: "compaction" };

export const NO_CLEANUP: CleanupState = {
	phase: "off", news: null, reading: null, peak: 0, edited: null, exhausted: false,
	batches: 0, small: 0, idle: 0, unread: 0, rounds: 0, reason: null, resumeAt: 0, resumeOnMessage: false, fixed: 0,
};

/** The reading at which the soft limit is reached, compared as the meter's own share of the window. */
const atSoft = (tokens: number, limits: CleanupLimits) => tokens / limits.window >= limits.soft;

const start = (reading: number): CleanupState => ({ ...NO_CLEANUP, phase: "on", reading, peak: reading });
const end = (reading: number | null, news: CleanupState["news"] = null): CleanupState => ({ ...NO_CLEANUP, reading, news });

function pause(state: CleanupState, reason: PauseReason, limits: CleanupLimits): CleanupState {
	const waits = reason === "idle" || reason === "exhausted";
	const rounds = waits ? state.rounds + 1 : state.rounds;
	const reading = state.reading ?? 0;
	return {
		...state,
		phase: "paused",
		news: "paused",
		reason,
		rounds,
		resumeOnMessage: waits && rounds < MAX_ROUNDS,
		resumeAt: Math.max(Math.ceil(limits.soft * limits.window - 1e-6), Math.round(reading + REARM_GROWTH * limits.window)),
	};
}

/** The state under new limits: a crossing stays one only if the cleanup's highest reading reaches the new soft limit. */
export function cleanupUnder(before: CleanupState, limits: CleanupLimits): CleanupState {
	return { ...under(before, limits), fixed: before.fixed };
}

function under(state: CleanupState, limits: CleanupLimits): CleanupState {
	const { reading } = state;
	if (reading === null) return state;
	const crossed = atSoft(reading, limits) || (state.phase !== "off" && atSoft(state.peak, limits) && reading > limits.target);
	return crossed ? { ...start(reading), peak: Math.max(state.peak, reading), edited: state.edited } : end(reading);
}

export function cleanupAfter(before: CleanupState, event: CleanupEvent, limits: CleanupLimits): CleanupState {
	if (event.kind === "fixed") {
		const lifted = event.tokens === 0 && before.phase === "paused" && before.reason === "fixed";
		return { ...before, fixed: event.tokens, ...(lifted ? { phase: "on" as const, reason: null, news: null } : {}) };
	}
	const next = { ...after(before, event, limits), fixed: before.fixed };
	// Asking for batches that cannot reach the target would only cost useful history: say so once, then stand back.
	return next.phase === "on" && next.fixed > 0 ? pause(next, "fixed", limits) : next;
}

function after(before: CleanupState, event: Exclude<CleanupEvent, { kind: "fixed" }>, limits: CleanupLimits): CleanupState {
	switch (event.kind) {
		case "compaction":
			return NO_CLEANUP;
		case "user":
			return before.phase === "paused" && before.resumeOnMessage ? { ...before, phase: "on", news: null, reason: null, idle: 0, exhausted: false } : before;
		case "edit":
			return { ...before, edited: (before.edited ?? 0) + event.freed };
		case "listed":
			return before.phase === "on" && event.clearable < Math.min(SMALL_DROP * limits.window, (before.reading ?? 0) - limits.target) ? { ...before, exhausted: true } : before;
		case "reply":
			return event.tokens === null ? unread({ ...before, news: null }, limits) : read({ ...before, news: null }, event.tokens, limits);
	}
}

/** A reply without usage: whatever was edited stays unmeasured, and a cleanup that cannot be measured pauses. */
function unread(state: CleanupState, limits: CleanupLimits): CleanupState {
	if (state.phase !== "on") return state;
	const next = { ...state, unread: state.unread + 1 };
	return next.unread >= MAX_UNREAD_REPLIES ? pause(next, "unread", limits) : next;
}

function read(state: CleanupState, tokens: number, limits: CleanupLimits): CleanupState {
	if (state.phase === "off") return atSoft(tokens, limits) ? start(tokens) : { ...NO_CLEANUP, reading: tokens };
	if (tokens <= limits.target) return end(tokens, "done");
	const next: CleanupState = { ...state, reading: tokens, peak: Math.max(state.peak, tokens), edited: null, exhausted: false, unread: 0 };
	if (state.phase === "paused") {
		if (state.reason === "unread") return { ...next, phase: "on", reason: null };
		return tokens >= state.resumeAt ? start(tokens) : next;
	}
	if (state.edited === null) next.idle += 1;
	else {
		const progress = (state.reading ?? tokens) - tokens >= SMALL_DROP * limits.window;
		next.batches += 1;
		next.idle = 0;
		next.small = progress ? 0 : state.small + 1;
		if (progress) next.rounds = 0;
	}
	if (state.exhausted) return pause(next, "exhausted", limits);
	if (next.small >= MAX_SMALL_BATCHES) return pause(next, "small", limits);
	if (next.batches >= MAX_BATCHES) return pause(next, "budget", limits);
	if (next.idle >= MAX_IDLE_REPLIES) return pause(next, "idle", limits);
	return next;
}
