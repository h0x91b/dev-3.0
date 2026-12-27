import type { HarnessTranscriptMessage } from "../../shared/harness-conversation";
import { type HarnessHistoryPage, type HarnessRunFacts, MAX_WINDOW_CHARS, MAX_WINDOW_MESSAGES, MAX_WINDOW_ROWS, messageChars } from "../../shared/harness-history";
import { accountDividers, modelDividers } from "./model-dividers";
import { mergedRuns, NO_FOLDED } from "./transcript-rows";

/**
 * The stretch of a stored chat the view holds: never more than `MAX_WINDOW_ROWS` rows, whatever the chat's length.
 * It slides over the history a page at a time and lets go of the end the reader left behind; what it lets go of is
 * read again when they come back (`page-dev3-agent-chat-history` decision).
 */
export interface ChatWindow {
	sessionId: string;
	/** Oldest first, contiguous on the active branch. */
	messages: HarnessTranscriptMessage[];
	hasOlder: boolean;
	/** Newer stored messages are not in it: the running turn is out of sight, and the view cannot follow it. */
	hasNewer: boolean;
	/** How many messages lie past each end, about; the older ones are not counted before the first page. */
	older: number | null;
	newer: number;
	/** The runs that wrote its older pages: the conversation itself names only the newest ones. */
	runs: HarnessRunFacts;
}

/** The newest stored messages, as `getHarnessConversation` last read them. A running turn's own messages may be newer. */
export interface ChatTail {
	sessionId: string;
	messages: HarnessTranscriptMessage[];
	truncated: boolean;
	runs: HarnessRunFacts;
}

export type HistorySide = "older" | "newer";

/** The messages on screen: the first may not go when the window drops its old end, the last when it drops its new end. */
export interface InView {
	first: string;
	last: string;
}

export function openWindow(tail: ChatTail): ChatWindow {
	return { sessionId: tail.sessionId, messages: tail.messages, hasOlder: tail.truncated, hasNewer: false, older: tail.truncated ? null : 0, newer: 0, runs: tail.runs };
}

const newestOf = (messages: readonly HarnessTranscriptMessage[]): string | undefined => messages[messages.length - 1]?.id;

/**
 * A window holding the tail's newest message ends at it: the running turn shows whatever it stored since. One that
 * does not has newer messages to load.
 */
function endAtTail(window: ChatWindow, tail: ChatTail): ChatWindow {
	const newest = newestOf(tail.messages);
	const at = newest === undefined ? -1 : window.messages.findIndex((message) => message.id === newest);
	if (at < 0) return { ...window, hasNewer: true, newer: Math.max(1, window.newer) };
	return { ...window, hasNewer: false, newer: 0, messages: at === window.messages.length - 1 ? window.messages : window.messages.slice(0, at + 1) };
}

/** The window after the newest messages were read again. One the reader took away from the end stays as it is. */
export function withTail(window: ChatWindow | null, tail: ChatTail, following: boolean): ChatWindow {
	if (!window || window.sessionId !== tail.sessionId || window.messages.length === 0) return openWindow(tail);
	if (window.hasNewer) return endAtTail(window, tail);
	const joins = tail.messages.length > 0 ? window.messages.findIndex((message) => message.id === tail.messages[0].id) : -1;
	if (joins >= 0) return { ...withRuns(window, tail.runs), messages: joins === 0 ? tail.messages : [...window.messages.slice(0, joins), ...tail.messages], ...(joins === 0 && !tail.truncated ? { hasOlder: false, older: 0 } : {}) };
	const first = tail.messages.findIndex((message) => message.id === window.messages[0].id);
	if (first >= 0) return { ...withRuns(window, tail.runs), messages: tail.messages.slice(first) };
	// So much was stored meanwhile that the two do not touch.
	return following ? openWindow(tail) : { ...window, hasNewer: true, newer: tail.messages.length };
}

function withRuns(window: ChatWindow, more: HarnessRunFacts): ChatWindow {
	return { ...window, runs: { starts: { ...window.runs.starts, ...more.starts }, accounts: { ...window.runs.accounts, ...more.accounts }, stats: { ...window.runs.stats, ...more.stats }, mcp: { ...window.runs.mcp, ...more.mcp }, topics: { ...window.runs.topics, ...more.topics } } };
}

type StoredPage = Extract<HarnessHistoryPage, { status: "ok" }>;

export function withPage(window: ChatWindow, side: HistorySide, page: StoredPage, tail: ChatTail): ChatWindow {
	const known = new Set(window.messages.map((message) => message.id));
	const fresh = page.messages.filter((message) => !known.has(message.id));
	const joined = side === "older"
		? { ...window, messages: [...fresh, ...window.messages], hasOlder: page.hasOlder, older: page.older }
		: endAtTail({ ...window, newer: page.newer, messages: [...window.messages, ...fresh] }, tail);
	return withRuns(joined, page.runs);
}

export function windowAround(page: StoredPage, tail: ChatTail): ChatWindow {
	return endAtTail({ sessionId: tail.sessionId, messages: page.messages, hasOlder: page.hasOlder, hasNewer: page.hasNewer, older: page.older, newer: page.newer, runs: page.runs }, tail);
}

/** Each message's row, counted from the first: a run of work shown as one story is one row. */
function rowNumbers(window: ChatWindow): number[] {
	const { messages, runs } = window;
	const switches = new Set([...modelDividers(messages).keys(), ...accountDividers(messages, new Map(Object.entries(runs.starts)), runs.accounts).keys()]);
	const { runs: merged } = mergedRuns(messages, NO_FOLDED, switches);
	const rows: number[] = [];
	let joinedUntil = -1;
	messages.forEach((_, index) => {
		if (index > 0) rows.push(rows[index - 1] + (index <= joinedUntil ? 0 : 1));
		else rows.push(0);
		joinedUntil = Math.max(joinedUntil, merged.get(index)?.last ?? -1);
	});
	return rows;
}

export function rowCount(window: ChatWindow): number {
	const rows = rowNumbers(window);
	return rows.length === 0 ? 0 : rows[rows.length - 1] + 1;
}

/** Whether another page fits without letting go of anything. */
export function hasRoom(window: ChatWindow, taken: number): boolean {
	return rowCount(window) + taken < MAX_WINDOW_ROWS && window.messages.length < MAX_WINDOW_MESSAGES && window.messages.reduce((sum, message) => sum + messageChars(message), 0) < MAX_WINDOW_CHARS / 2;
}

/**
 * The window within its limits. It lets go of `farther`'s end first, up to what is on screen, then of the other;
 * only the row limit may cut into the screen itself. `taken`: rows the running turn takes. `loaded`: how many
 * messages a page just brought to the other end; a row on screen that reaches them must not keep them all out.
 */
export function fitWindow(window: ChatWindow, taken: number, inView: InView | null, farther: HistorySide, loaded = 0): ChatWindow {
	const { messages } = window;
	if (messages.length === 0) return window;
	const rows = rowNumbers(window);
	const limit = Math.max(1, MAX_WINDOW_ROWS - taken);
	const sizes = messages.map(messageChars);
	let chars = sizes.reduce((sum, size) => sum + size, 0);
	let start = 0;
	let end = messages.length - 1;
	const overRows = () => rows[end] - rows[start] + 1 > limit;
	const over = () => overRows() || end - start + 1 > MAX_WINDOW_MESSAGES || chars > MAX_WINDOW_CHARS;
	const placeOf = (id: string | undefined, missing: number) => {
		const at = id === undefined ? -1 : messages.findIndex((message) => message.id === id);
		return at < 0 ? missing : at;
	};
	const first = placeOf(inView?.first, end);
	const last = placeOf(inView?.last, end);
	const drop = (side: HistorySide, more: () => boolean, bound: number) => {
		if (side === "older") while (start < bound && more()) chars -= sizes[start++];
		else while (end > bound && more()) chars -= sizes[end--];
	};
	const nearer: HistorySide = farther === "older" ? "newer" : "older";
	drop(farther, over, farther === "older" ? first : last);
	let kept = farther === "older" ? last : first;
	if (loaded > 0 && over()) {
		const row = rows[kept];
		const rowStart = rows.indexOf(row);
		const rowEnd = rows.lastIndexOf(row);
		if (farther === "newer" ? rowStart <= loaded : rowEnd >= messages.length - 1 - loaded) {
			// A folded step of more calls than fit reaches the page: the window slides along it, and what is on screen
			// past it goes. A single message too long for the limit stays, and lets one more in.
			drop(farther, over, farther === "older" ? rowEnd : rowStart);
			kept = farther === "newer" ? Math.min(kept, Math.max(0, loaded - 1)) : Math.max(kept, messages.length - loaded);
		}
	}
	drop(nearer, over, kept);
	drop(farther, overRows, farther === "older" ? end : start);
	if (start === 0 && end === messages.length - 1) return pruneRuns(window);
	return pruneRuns({ ...window, messages: messages.slice(start, end + 1), hasOlder: window.hasOlder || start > 0, hasNewer: window.hasNewer || end < messages.length - 1, older: window.older === null ? null : window.older + start, newer: window.newer + messages.length - 1 - end });
}

/** Forgets the runs that wrote none of its messages, all but the one started next: it says where the last one ends. */
function pruneRuns(window: ChatWindow): ChatWindow {
	const { runs, messages } = window;
	const from = messages[0].at;
	const to = messages[messages.length - 1].at;
	const ordered = Object.entries(runs.starts).sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
	const kept = new Set(ordered.filter(([, at], index) => (at <= to || (ordered[index - 1]?.[1] ?? "") <= to) && (ordered[index + 1] === undefined || ordered[index + 1][1] > from)).map(([id]) => id));
	if (kept.size === ordered.length) return window;
	const only = <T,>(record: Record<string, T> | undefined) => Object.fromEntries(Object.entries(record ?? {}).filter(([id]) => kept.has(id)));
	return { ...window, runs: { starts: only(runs.starts), accounts: only(runs.accounts), stats: only(runs.stats), mcp: only(runs.mcp), topics: only(runs.topics) } };
}

/** Which end of the window holds more rows off screen: the one to let go of when the running turn needs room. */
export function longerEnd(window: ChatWindow, inView: InView | null): HistorySide {
	if (!inView) return "older";
	const at = (id: string) => window.messages.findIndex((message) => message.id === id);
	return at(inView.first) >= window.messages.length - 1 - at(inView.last) ? "older" : "newer";
}
