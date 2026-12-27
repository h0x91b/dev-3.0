import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { HarnessConversation } from "../../shared/harness-conversation";
import { type ChatHistoryNav, type ChatLocator, HISTORY_PAGE_MESSAGES, type HistoryAnchor, type RevealOptions, type RevealResult } from "../../shared/harness-history";
import { api } from "../rpc";
import { type ChatTail, type ChatWindow, fitWindow, hasRoom, type HistorySide, type InView, longerEnd, openWindow, windowAround, withPage, withTail } from "./chat-window";
import { callsOf, messagesInView, rowsOf } from "./chat-window-view";
import type { TranscriptScroll } from "./transcript-scroll";

/** Another page loads once less than this is left ahead of the reader: a hard flick covers it in most of a second. */
const AHEAD_PX = 9_000;
const AHEAD_SCREENS = 4;
/** This many screens past the loaded rows the pages between are skipped, once the view stays there for a moment. */
const FAR_SCREENS = 2;
const FAR_REST_MS = 90;

export type EdgeStatus = "idle" | "loading" | "failed";

interface Held {
	window: ChatWindow;
	tail: ChatTail;
	taken: number;
}

interface PendingReveal {
	locator: ChatLocator;
	options: RevealOptions;
	resolve: (result: RevealResult) => void;
	/** Its folded step was opened: the place shows on this commit or not at all. */
	opened?: true;
}

interface ChatWindowOptions {
	projectId: string;
	taskId: string;
	conversation: HarnessConversation | null;
	/** Rows the running turn takes from the window's limit while it is on screen. */
	liveRows: number;
	/** Reads the newest stored messages again; the running turn then shows only what is newer than them. */
	refreshTail: () => Promise<void>;
	/** The transcript's elements and scroll position, filled in by the view that owns them. */
	view: RefObject<ChatView | null>;
	/** Opens the folded step that holds these calls of one message. */
	openStep: (messageId: string) => void;
}

export interface ChatView extends TranscriptScroll {
	scroller: () => HTMLElement | null;
	stream: () => HTMLElement | null;
	jumpToLatest: () => void;
}

const endOf = ({ messages }: ChatWindow, side: HistorySide) => (side === "older" ? messages[0] : messages[messages.length - 1])?.id;
const blockedBy = (side: HistorySide, seen: InView | null) => `${side} ${seen?.first} ${seen?.last}`;

/**
 * The window of stored messages a chat view shows (`chat-window.ts`), and what moves it: the reader coming near an
 * end, a search hit or another link to one message, and the way back to the newest.
 */
export function useChatWindow({ projectId, taskId, conversation, liveRows, refreshTail, view, openStep }: ChatWindowOptions) {
	const { sessionId, messages, truncated, runStarts, runAccounts, runStats, runMcp, runTopics } = conversation ?? {};
	const tail = useMemo<ChatTail | null>(
		() => (sessionId !== undefined && messages ? { sessionId, messages, truncated: truncated === true, runs: { starts: runStarts ?? {}, accounts: runAccounts, stats: runStats ?? {}, mcp: runMcp, topics: runTopics } } : null),
		// The run facts are read with the messages: they change together.
		[sessionId, messages],
	);
	const [held, setHeld] = useState<Held | null>(null);
	const [edges, setEdges] = useState<Record<HistorySide, EdgeStatus>>({ older: "idle", newer: "idle" });
	const [pending, setPending] = useState<PendingReveal | null>(null);

	const inView = useCallback((): InView | null => {
		const scroller = view.current?.scroller();
		const stream = view.current?.stream();
		return scroller && stream ? messagesInView(scroller, stream) : null;
	}, [view]);

	// Settled while rendering, so no commit ever holds more than the limit or a turn's messages twice.
	let shown = tail ? held : null;
	if (tail && (!held || held.tail !== tail || held.taken !== liveRows)) {
		const following = view.current?.isFollowing() ?? true;
		const next = held?.tail === tail ? held.window : withTail(held?.window ?? null, tail, following);
		const seen = following && !next.hasNewer ? null : inView();
		shown = { tail, taken: liveRows, window: fitWindow(next, next.hasNewer ? 0 : liveRows, seen, next.hasNewer ? "newer" : longerEnd(next, seen)) };
		setHeld(shown);
	}
	const current = useRef<Held | null>(null);
	useLayoutEffect(() => {
		current.current = shown;
	});

	/** The way the reader last went; null until they move, and after a jump. */
	const heading = useRef<HistorySide | null>(null);
	/** Counts the reader's own moves: a sent message brings the view to it only if there was none since. */
	const moves = useRef(0);
	/** Raised by whatever replaces the window: a page asked for before it is dropped. */
	const epoch = useRef(0);
	const loading = useRef(false);
	/** What was on screen when a page found no room: asking again waits until something else is. */
	const blocked = useRef<string | null>(null);
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => { mounted.current = false; };
	}, []);

	const settleEdge = useCallback((side: HistorySide, status: EdgeStatus) => {
		setEdges((edge) => (edge[side] === status ? edge : { ...edge, [side]: status }));
	}, []);

	const replaceWindow = useCallback((next: (now: Held) => ChatWindow) => {
		epoch.current++;
		loading.current = false;
		heading.current = null;
		blocked.current = null;
		setEdges({ older: "idle", newer: "idle" });
		setHeld((now) => (now ? { ...now, window: next(now) } : now));
	}, []);

	const superseded = useRef<((result: RevealResult) => void) | null>(null);
	/** The one reveal in flight, from its read to its scroll: a newer one, a jump or a restart ends it. */
	const startReveal = useCallback((resolve: ((result: RevealResult) => void) | null) => {
		superseded.current?.("superseded");
		superseded.current = resolve;
		setPending(null);
	}, []);
	useEffect(() => () => {
		superseded.current?.("superseded");
		superseded.current = null;
	}, []);

	/** Shows the newest messages, already read, and follows them. */
	const toLatest = useCallback((discard = false) => {
		startReveal(null);
		if (discard || current.current?.window.hasNewer) replaceWindow((now) => fitWindow(openWindow(now.tail), now.taken, null, "older"));
		else heading.current = null;
		view.current?.jumpToLatest();
	}, [replaceWindow, startReveal, view]);

	const page = useCallback(
		(session: string, anchor: HistoryAnchor, limit: number) => api.request.getHarnessHistoryPage({ projectId, taskId, sessionId: session, anchor, limit }),
		[projectId, taskId],
	);

	/** The end a refresh of the newest messages was last asked for: twice for one end means they never meet. */
	const stranded = useRef<string | null>(null);
	const load = useCallback(async (side: HistorySide) => {
		const now = current.current;
		if (!now || loading.current) return;
		const { window: from } = now;
		const edge = endOf(from, side);
		if (edge === undefined) return;
		loading.current = true;
		settleEdge(side, "loading");
		const mine = epoch.current;
		try {
			const got = await page(from.sessionId, side === "older" ? { before: edge } : { after: edge }, HISTORY_PAGE_MESSAGES);
			if (mine !== epoch.current || !mounted.current) return;
			loading.current = false;
			settleEdge(side, "idle");
			if (got.status === "gone") {
				// The conversation was edited or restarted elsewhere: what this window held is no longer its history.
				await refreshTail();
				if (mine === epoch.current && mounted.current && current.current?.window.sessionId === from.sessionId) toLatest(true);
				return;
			}
			const seen = inView();
			blocked.current = null;
			setHeld((held) => {
				const at = held?.window.messages;
				if (!held || !at || held.window.sessionId !== from.sessionId || endOf(held.window, side) !== edge) return held;
				const next = withPage(held.window, side, got, held.tail);
				const loaded = next.messages.length - at.length;
				const taken = next.hasNewer ? 0 : held.taken;
				// Before the reader moves, a page only fills the screen: nothing goes for it.
				const filling = heading.current === null;
				const keep = filling ? { first: at[0].id, last: at[at.length - 1].id } : seen;
				const fitted = fitWindow(next, taken, keep, side === "older" ? "newer" : "older", filling ? 0 : loaded);
				if (loaded > 0 && endOf(fitted, side) === edge) {
					blocked.current = blockedBy(side, seen);
					// No room for them, but now it is known how many there are.
					return side === "older" ? { ...held, window: { ...held.window, older: got.older + loaded } } : held;
				}
				return { ...held, window: fitted };
			});
			// Stored past the newest messages this view knows: read those, and the running turn moves on after them.
			const newest = got.messages[got.messages.length - 1]?.id ?? edge;
			if (side === "newer" && !got.hasNewer && !now.tail.messages.some((message) => message.id === newest)) {
				if (stranded.current === newest) return toLatest(true);
				stranded.current = newest;
				await refreshTail();
			}
		} catch {
			if (mine !== epoch.current || !mounted.current) return;
			loading.current = false;
			settleEdge(side, "failed");
		}
	}, [inView, page, refreshTail, settleEdge, toLatest, view]);

	const status = useRef(edges);
	status.current = edges;
	/** Opens the history where the view stands in the room past the loaded rows, by its share of that room. */
	const leap = useCallback(async () => {
		const now = current.current;
		const at = view.current?.room();
		const height = view.current?.scroller()?.clientHeight ?? 0;
		if (!now || !at || !height) return;
		const { window: from } = now;
		const up = at.above < -height * FAR_SCREENS;
		if (!up && at.below >= -height * FAR_SCREENS) return;
		const known = from.older ?? 0;
		const place = up ? known * (1 + at.above / Math.max(1, at.older)) : known + from.messages.length + from.newer * Math.min(1, -at.below / Math.max(1, at.newer));
		const mine = ++epoch.current;
		loading.current = true;
		settleEdge(up ? "older" : "newer", "loading");
		try {
			const got = await page(from.sessionId, { at: Math.max(0, Math.round(place)) }, HISTORY_PAGE_MESSAGES * 3);
			if (mine !== epoch.current || !mounted.current) return;
			if (got.status === "gone" || !got.target) return toLatest(true);
			const { target } = got;
			const way = heading.current;
			view.current?.landOn(target);
			replaceWindow((held) => fitWindow(windowAround(got, held.tail), held.taken, { first: target, last: target }, "older"));
			heading.current = way;
		} catch {
			if (mine !== epoch.current || !mounted.current) return;
			loading.current = false;
			settleEdge(up ? "older" : "newer", "failed");
		}
	}, [page, replaceWindow, settleEdge, toLatest, view]);
	const leaping = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(() => () => {
		if (leaping.current !== null) clearTimeout(leaping.current);
	}, []);
	/** Loads the next page when the reader is near an end they are heading for, or the screen is not full yet. */
	const check = useCallback(() => {
		const now = current.current;
		const scroller = view.current?.scroller();
		const room = view.current?.room();
		if (leaping.current !== null) clearTimeout(leaping.current);
		leaping.current = null;
		if (!now || !scroller || !room || scroller.clientHeight === 0) return;
		const { window: at } = now;
		const { above, below } = room;
		const far = -scroller.clientHeight * FAR_SCREENS;
		if ((at.hasOlder && above < far && status.current.older !== "failed") || (at.hasNewer && below < far && status.current.newer !== "failed")) {
			leaping.current = setTimeout(() => void leap(), FAR_REST_MS);
			return;
		}
		if (loading.current) return;
		const ahead = Math.max(AHEAD_PX, scroller.clientHeight * AHEAD_SCREENS);
		const to = heading.current;
		// Before the reader moves: the page that says how long the history is, and what the screen has room for.
		if (to === null && at.older !== null && !hasRoom(at, at.hasNewer ? 0 : now.taken)) return;
		if (blocked.current !== null && to !== null && blocked.current === blockedBy(to, inView())) return;
		if (to !== "newer" && at.hasOlder && (above < ahead || at.older === null) && status.current.older === "idle") void load("older");
		else if (to !== "older" && at.hasNewer && below < ahead && status.current.newer === "idle") void load("newer");
	}, [inView, leap, load, view]);

	const window = shown?.window ?? null;
	// After the scroll position settled on the new rows; a page that added nothing changes no window, and ends here.
	useEffect(() => {
		check();
	}, [window, check]);

	const onMove = useCallback((direction: "up" | "down") => {
		moves.current++;
		heading.current = direction === "up" ? "older" : "newer";
		check();
	}, [check]);

	/** The view was moved for the reader to a row on this page: like their own move, it ends a reveal in flight. */
	const onJump = useCallback((direction: "up" | "down") => {
		startReveal(null);
		onMove(direction);
	}, [onMove, startReveal]);

	const reveal = useCallback((locator: ChatLocator, options: RevealOptions = {}) => new Promise<RevealResult>((settle) => {
		const resolve = (result: RevealResult) => {
			if (superseded.current === resolve) superseded.current = null;
			settle(result);
		};
		moves.current++;
		startReveal(resolve);
		const isMine = () => superseded.current === resolve;
		const show = () => setPending({ locator, options, resolve });
		const now = current.current;
		if (!now) return resolve("failed");
		if (now.window.sessionId !== locator.sessionId) return resolve("gone");
		if (now.window.messages.some((message) => message.id === locator.entryId)) return show();
		void (async () => {
			try {
				// The running turn's stored messages are in no page's tail until the newest are read again.
				if (now.taken > 0) await refreshTail();
				const got = await page(locator.sessionId, { around: locator.entryId }, HISTORY_PAGE_MESSAGES * 3);
				if (!isMine()) return;
				if (got.status === "gone" || current.current?.window.sessionId !== locator.sessionId) return resolve("gone");
				const target = got.target ?? locator.entryId;
				replaceWindow((held) => fitWindow(windowAround(got, held.tail), held.taken, { first: target, last: target }, "older"));
				setPending({ locator: { ...locator, entryId: target }, options, resolve });
			} catch {
				if (isMine()) resolve("failed");
			}
		})();
	}), [page, refreshTail, replaceWindow, startReveal]);

	useLayoutEffect(() => {
		if (!pending || !window) return;
		const stream = view.current?.stream();
		if (!stream) return;
		const finish = (result: RevealResult) => {
			setPending(null);
			pending.resolve(result);
		};
		const { entryId } = pending.locator;
		const at = window.messages.findIndex((message) => message.id === entryId);
		if (at < 0) return finish("failed");
		let rows = rowsOf(stream, entryId);
		// A failed attempt a later reply replaced has no row: the nearest one stands for it.
		for (let index = at + 1; rows.length === 0 && index < window.messages.length; index++) rows = rowsOf(stream, window.messages[index].id);
		if (rows.length === 0) return finish("failed");
		const visible = (place: Range | Element | null | undefined) => (place && place.getBoundingClientRect().height > 0 ? place : null);
		let place: Range | Element | null = null;
		for (const row of rows) place ??= visible(pending.options.target?.(row));
		if (!place) {
			const call = rows.flatMap(callsOf).find((candidate) => candidate.id === entryId)?.element;
			const joined = !(rows[0].getAttribute("data-entry-id") ?? "").startsWith(entryId);
			if (call && !visible(call) && (joined || pending.options.target) && !pending.opened) {
				// Shown on the next commit, once the step is open.
				openStep(entryId);
				setPending({ ...pending, opened: true });
				return;
			}
			place = (joined ? visible(call) : null) ?? rows[0];
		}
		view.current?.centre(place, pending.options.toTop);
		finish("shown");
	}, [pending, window, view, openStep]);

	const nav = useMemo<ChatHistoryNav>(() => ({ reveal }), [reveal]);
	const retry = useCallback((side: HistorySide) => {
		moves.current++;
		heading.current = side;
		void load(side);
	}, [load]);
	/** The user sends a message: once it is in the conversation the view goes to it, unless they moved on meanwhile. */
	const onSending = useCallback(() => {
		const from = moves.current;
		return () => {
			if (moves.current === from) toLatest();
		};
	}, [toLatest]);
	/** The first message to read the tail from, while the window holds the newest ones. */
	const readFrom = useCallback(() => (current.current && !current.current.window.hasNewer ? current.current.window.messages[0]?.id : undefined), []);

	return { window, edges, nav, onMove, onJump, load: retry, toLatest, onSending, readFrom };
}
