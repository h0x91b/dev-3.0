import { type RefObject, useCallback, useEffect, useRef } from "react";
import type { WaitingCard } from "../../shared/waiting-cards";
import { focusCard } from "./DecisionDock";
import { markJumped } from "./user-jump";
import type { ChatView, useChatWindow } from "./useChatWindow";
import { CARD_ID_ATTR, refreshWaitingCards, WAITING_CARD_ATTR } from "./waiting-cards";

/** A card just loaded reads its request first. */
const CONTENT_MS = 4_000;

interface RevealOptions {
	projectId: string;
	taskId: string;
	sessionId: string | undefined;
	paging: Pick<ReturnType<typeof useChatWindow>, "nav" | "onJump">;
	view: RefObject<ChatView | null>;
	onFailed: () => void;
}

const lastOf = (root: Element | null | undefined, selector: string): HTMLElement | null => {
	const drawn = [...(root?.querySelectorAll<HTMLElement>(selector) ?? [])].filter((element) => element.getBoundingClientRect().height > 0);
	return drawn[drawn.length - 1] ?? null;
};

/** Resolves with the first thing `find` returns as `root` changes, or null once the time is up. */
function appears(root: Element, find: () => HTMLElement | null): Promise<HTMLElement | null> {
	const now = find();
	if (now) return Promise.resolve(now);
	return new Promise((resolve) => {
		const finish = (found: HTMLElement | null) => {
			clearTimeout(timer);
			observer.disconnect();
			resolve(found);
		};
		const observer = new MutationObserver(() => {
			const found = find();
			if (found) finish(found);
		});
		const timer = setTimeout(() => finish(null), CONTENT_MS);
		observer.observe(root, { childList: true, subtree: true });
	});
}

/** Brings a waiting card into view, loaded or not, marks it and focuses it: the card, never one of its buttons. */
export function useWaitingCardReveal({ projectId, taskId, sessionId, paging, view, onFailed }: RevealOptions) {
	/** Raised by each reveal and each move of the reader's own: an older answer then moves nothing. */
	const turn = useRef(0);
	const unmark = useRef<(() => void) | null>(null);
	useEffect(() => () => {
		turn.current++;
		unmark.current?.();
	}, []);

	const land = (place: HTMLElement) => {
		unmark.current?.();
		unmark.current = markJumped(place);
		focusCard(place);
	};

	const reveal = async (card: WaitingCard): Promise<void> => {
		const mine = ++turn.current;
		const stream = () => view.current?.stream();
		const request = () => lastOf(stream(), `[${WAITING_CARD_ATTR}="${CSS.escape(card.key)}"]`);
		const whole = (root: Element | null | undefined) => lastOf(root, `[${CARD_ID_ATTR}="${CSS.escape(card.cardId)}"]`);
		const loaded = request();
		if (loaded) {
			const above = loaded.getBoundingClientRect().top < (view.current?.scroller()?.getBoundingClientRect().top ?? 0);
			view.current?.centre(loaded);
			paging.onJump(above ? "up" : "down");
			return land(loaded);
		}
		const entryId = card.entryId ?? (await refreshWaitingCards(projectId, taskId, card.kind)).find(({ key }) => key === card.key)?.entryId;
		if (mine !== turn.current) return;
		if (!entryId || sessionId === undefined) return onFailed();
		const result = await paging.nav.reveal({ sessionId, entryId }, { target: (row) => whole(row) });
		if (mine !== turn.current || result === "superseded") return;
		const root = stream();
		if (result !== "shown" || !root) return onFailed();
		const place = await appears(root, request);
		if (mine !== turn.current) return;
		if (place) view.current?.centre(place);
		const there = place ?? whole(root);
		if (there) land(there);
		else onFailed();
	};
	const latest = useRef(reveal);
	latest.current = reveal;
	return {
		reveal: useCallback((card: WaitingCard) => void latest.current(card), []),
		/** The reader moved the view themselves: a card still on its way no longer takes them there. */
		onMove: useCallback(() => void turn.current++, []),
	};
}
