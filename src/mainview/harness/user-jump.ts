import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { HarnessUserMessagePlace } from "../../shared/harness-history";
import { api } from "../rpc";
import { rowsOf } from "./chat-window-view";
import { JUMP_TOP_PX } from "./transcript-scroll";
import type { ChatView, useChatWindow } from "./useChatWindow";

/** Marks what the human wrote in the transcript: a row of theirs, or a question's record holding their answer. */
export const USER_WORDS_ATTR = "data-user-words";
/** The message a jump landed on, while its highlight fades. */
export const JUMPED_ATTR = "data-chat-jumped";
const MARK_MS = 1600;
/** A place this close to where a jump puts it counts as there, not above or below. */
const SLACK_PX = 4;

/** Highlights where a jump landed, for a moment or until the returned function is called. */
export function markJumped(place: HTMLElement): () => void {
	place.setAttribute(JUMPED_ATTR, "");
	const unmark = () => {
		clearTimeout(timer);
		place.removeAttribute(JUMPED_ATTR);
	};
	const timer = setTimeout(unmark, MARK_MS);
	return unmark;
}

export type JumpSide = "previous" | "next";

/** The human's messages in the transcript, in reading order. */
export function userWordsIn(stream: Element): HTMLElement[] {
	return [...stream.querySelectorAll<HTMLElement>(`[${USER_WORDS_ATTR}]`)].filter((element) => element.getBoundingClientRect().height > 0);
}

/**
 * The human's message a jump goes to among those on the page, from what is on screen now. `current`: where the last jump
 * landed and the reader still is, since a message near the chat's end cannot reach the top. `atEnd`: the newest row shows.
 */
export function nearestUserWords(places: readonly HTMLElement[], scroller: HTMLElement, side: JumpSide, { current, atEnd }: { current: HTMLElement | null; atEnd: boolean }): HTMLElement | null {
	const at = current ? places.indexOf(current) : -1;
	if (at >= 0) return places[side === "previous" ? at - 1 : at + 1] ?? null;
	if (atEnd) return side === "previous" ? (places[places.length - 1] ?? null) : null;
	const line = scroller.getBoundingClientRect().top + JUMP_TOP_PX;
	const topOf = (place: HTMLElement) => place.getBoundingClientRect().top;
	return side === "previous" ? (places.filter((place) => topOf(place) < line - SLACK_PX).pop() ?? null) : (places.find((place) => topOf(place) > line + SLACK_PX) ?? null);
}

interface UserJumpOptions {
	projectId: string;
	taskId: string;
	paging: ReturnType<typeof useChatWindow>;
	view: RefObject<ChatView | null>;
	/** The view is at the end of the chat, or just short of it. */
	atEnd: boolean;
	onFailed: (side: JumpSide) => void;
	onLanded: (place: HTMLElement) => void;
}

/** Moves the chat between the human's own messages, loaded or not: the page's rows first, then the host's index. */
export function useUserJump({ projectId, taskId, paging, view, atEnd, onFailed, onLanded }: UserJumpOptions) {
	const [busy, setBusy] = useState<JumpSide | null>(null);
	const [canGoBack, setCanGoBack] = useState(false);
	const current = useRef<HTMLElement | null>(null);
	/** A stored message the human wrote nothing before. */
	const first = useRef<string | null>(null);
	/** Raised by each jump and each move of the reader's own: an older answer then moves nothing. */
	const turn = useRef(0);
	const unmark = useRef<(() => void) | null>(null);
	useEffect(() => () => {
		turn.current++;
		unmark.current?.();
	}, []);

	const nearest = (side: JumpSide): HTMLElement | null => {
		const scroller = view.current?.scroller();
		const stream = view.current?.stream();
		return scroller && stream ? nearestUserWords(userWordsIn(stream), scroller, side, { current: current.current, atEnd }) : null;
	};

	// Use the same destination as a click, without paging or copying hidden attachment and control text.
	const preview = (side: JumpSide) => {
		const text = nearest(side)?.querySelector<HTMLElement>("[data-jump-text]");
		if (!text || text.closest(".streamer-private") || text.querySelector(".streamer-private")) return;
		return text.innerText.trim().split(/\r?\n/, 1)[0]?.slice(0, 120);
	};

	/** Settled from the page after each render and scroll: only a change renders again. */
	const refresh = () => {
		const { window } = paging;
		setCanGoBack(!!window && (nearest("previous") !== null || (window.hasOlder && !window.messages.some((message) => message.id === first.current))));
	};
	const latestRefresh = useRef(refresh);
	latestRefresh.current = refresh;
	useEffect(() => latestRefresh.current());
	useEffect(() => {
		const scroller = view.current?.scroller();
		if (!scroller) return;
		let frame = 0;
		const onScroll = () => {
			frame ||= requestAnimationFrame(() => {
				frame = 0;
				latestRefresh.current();
			});
		};
		scroller.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			scroller.removeEventListener("scroll", onScroll);
			cancelAnimationFrame(frame);
		};
	}, [view, paging.window === null]);

	const land = (place: HTMLElement) => {
		current.current = place;
		unmark.current?.();
		unmark.current = markJumped(place.querySelector("article") ?? place);
		onLanded(place);
		latestRefresh.current();
	};

	const jump = async (side: JumpSide) => {
		const { window } = paging;
		if (!window || busy || (side === "previous" ? !canGoBack : atEnd)) return;
		const mine = ++turn.current;
		const place = nearest(side);
		if (place) {
			view.current?.centre(place, true);
			paging.onJump(side === "previous" ? "up" : "down");
			return land(place);
		}
		const edge = side === "previous" ? window.messages[0] : window.messages[window.messages.length - 1];
		if (!edge || !(side === "previous" ? window.hasOlder : window.hasNewer)) {
			current.current = null;
			if (side === "next") paging.toLatest();
			return;
		}
		setBusy(side);
		try {
			const { sessionId } = window;
			const found: HarnessUserMessagePlace = await api.request.findHarnessUserMessage({ projectId, taskId, sessionId, anchor: side === "previous" ? { before: edge.id } : { after: edge.id } });
			if (mine !== turn.current) return;
			if (found.status === "gone") return onFailed(side);
			const { target } = found;
			if (side === "previous" && !found.more) first.current = target ?? edge.id;
			if (target === null) {
				current.current = null;
				if (side === "next") paging.toLatest();
				return;
			}
			const chosen = (): HTMLElement | null => {
				const stream = view.current?.stream();
				const rows = stream ? rowsOf(stream, target) : [];
				const places = stream ? userWordsIn(stream).filter((element) => rows.some((row) => row.contains(element))) : [];
				return places[side === "previous" ? places.length - 1 : 0] ?? null;
			};
			const result = await paging.nav.reveal({ sessionId, entryId: target }, { target: (row) => { const own = chosen(); return own && row.contains(own) ? own : null; }, toTop: true });
			if (result === "shown") {
				const own = chosen();
				if (own) land(own);
			} else if (result !== "superseded") onFailed(side);
		} catch {
			if (mine === turn.current) onFailed(side);
		} finally {
			setBusy(null);
			latestRefresh.current();
		}
	};
	const latestJump = useRef(jump);
	latestJump.current = jump;

	/** The reader moved the view themselves: the next jump starts from what they see. */
	const onMove = useCallback(() => {
		turn.current++;
		current.current = null;
	}, []);

	const toLatest = () => {
		onMove();
		unmark.current?.();
		paging.toLatest();
	};

	return { busy, canGoBack, canGoForward: !atEnd, preview, toLatest, jump: useCallback((side: JumpSide) => void latestJump.current(side), []), onMove };
}
