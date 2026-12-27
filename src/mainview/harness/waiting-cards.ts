import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { HarnessConversationEvent } from "../../shared/harness-conversation";
import type { Task } from "../../shared/types";
import { WAITING_CARD_KINDS, type WaitingCard, type WaitingCardKind } from "../../shared/waiting-cards";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { api } from "../rpc";

/**
 * How often what waits is read again without news. An answer given in a terminal is announced by nothing until the call
 * ends; an offer only runs out of time.
 */
const REFRESH_MS: Record<WaitingCardKind, number> = { permission: 5_000, offer: 60_000 };
/** News comes in bursts. */
const SETTLE_MS = 300;
/** Of the chat itself: a turn that ended or an edit may have stored a card or taken one out. */
const OWN_EVENTS: ReadonlySet<HarnessConversationEvent["kind"]> = new Set(["turn-started", "turn-ended", "restarted"]);
/** Of an offer's recipient: what can make its message fit no longer. */
const RECIPIENT_EVENTS: ReadonlySet<HarnessConversationEvent["kind"]> = new Set(["turn-started", "turn-ended", "steer-delivered", "queued", "restarted", "questions", "approval"]);

const NONE: readonly WaitingCard[] = [];

/** What waits in one chat, read once for every place that shows it. */
class WaitingCards {
	all: readonly WaitingCard[] = NONE;
	private byKind = new Map<WaitingCardKind, readonly WaitingCard[]>();
	private listeners = new Set<() => void>();
	private reads = new Map<WaitingCardKind, number>();
	private timers = new Map<WaitingCardKind, ReturnType<typeof setTimeout>>();
	private polls = new Map<WaitingCardKind, ReturnType<typeof setInterval>>();

	constructor(private readonly projectId: string, private readonly taskId: string, private readonly onIdle: () => void) {}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		if (this.listeners.size === 1) this.start();
		return () => {
			this.listeners.delete(listener);
			if (this.listeners.size === 0) this.stop();
		};
	};

	refresh = async (kind: WaitingCardKind): Promise<readonly WaitingCard[]> => {
		const read = (this.reads.get(kind) ?? 0) + 1;
		this.reads.set(kind, read);
		try {
			const cards = await api.request.getWaitingCards({ projectId: this.projectId, taskId: this.taskId, kind });
			if (this.reads.get(kind) === read) this.apply(kind, cards);
			return cards;
		} catch {
			// Its cards still say what waits; the next read tries again.
			return this.byKind.get(kind) ?? NONE;
		}
	};

	private apply(kind: WaitingCardKind, cards: readonly WaitingCard[]): void {
		const known = this.byKind.get(kind) ?? NONE;
		if (JSON.stringify(known) === JSON.stringify(cards)) return;
		this.byKind.set(kind, cards);
		this.all = WAITING_CARD_KINDS.flatMap((each) => this.byKind.get(each) ?? NONE);
		for (const listener of this.listeners) listener();
	}

	private soon(kind: WaitingCardKind): void {
		if (this.timers.has(kind)) return;
		this.timers.set(kind, setTimeout(() => {
			this.timers.delete(kind);
			void this.refresh(kind);
		}, SETTLE_MS));
	}

	private start(): void {
		window.addEventListener("rpc:permissionCardChanged", this.onPermission);
		window.addEventListener("rpc:messageOfferChanged", this.onOffer);
		window.addEventListener("rpc:harnessConversationEvent", this.onConversation);
		window.addEventListener("rpc:taskUpdated", this.onTask);
		window.addEventListener("focus", this.onFocus);
		window.addEventListener(RPC_STATUS_EVENT, this.onConnection);
		for (const kind of WAITING_CARD_KINDS) {
			void this.refresh(kind);
			this.polls.set(kind, setInterval(() => {
				if (!document.hidden && this.byKind.get(kind)?.length) void this.refresh(kind);
			}, REFRESH_MS[kind]));
		}
	}

	private stop(): void {
		window.removeEventListener("rpc:permissionCardChanged", this.onPermission);
		window.removeEventListener("rpc:messageOfferChanged", this.onOffer);
		window.removeEventListener("rpc:harnessConversationEvent", this.onConversation);
		window.removeEventListener("rpc:taskUpdated", this.onTask);
		window.removeEventListener("focus", this.onFocus);
		window.removeEventListener(RPC_STATUS_EVENT, this.onConnection);
		for (const kind of WAITING_CARD_KINDS) {
			clearTimeout(this.timers.get(kind));
			clearInterval(this.polls.get(kind));
			this.reads.set(kind, (this.reads.get(kind) ?? 0) + 1);
		}
		this.timers.clear();
		this.onIdle();
	}

	private onPermission = (event: Event) => {
		if ((event as CustomEvent<{ taskId: string }>).detail?.taskId === this.taskId) this.soon("permission");
	};
	private onOffer = (event: Event) => {
		if ((event as CustomEvent<{ taskId: string }>).detail?.taskId === this.taskId) this.soon("offer");
	};
	private onConversation = (event: Event) => {
		const detail = (event as CustomEvent<HarnessConversationEvent>).detail;
		if (detail?.taskId === this.taskId) {
			if (OWN_EVENTS.has(detail.kind)) for (const kind of WAITING_CARD_KINDS) this.soon(kind);
		} else if (detail && RECIPIENT_EVENTS.has(detail.kind) && this.offersFor((id) => detail.taskId.startsWith(id))) this.soon("offer");
	};
	private onTask = (event: Event) => {
		const id = (event as CustomEvent<{ task?: Task }>).detail?.task?.id;
		if (id && this.offersFor((recipient) => recipient === id)) this.soon("offer");
	};
	private onFocus = () => {
		for (const kind of WAITING_CARD_KINDS) this.soon(kind);
	};
	/** News said while the page was cut off, by a dev3 that has just started, reaches nobody. */
	private onConnection = (event: Event) => {
		if ((event as CustomEvent<{ state: string }>).detail?.state === "connected") this.onFocus();
	};
	/** Also one that is no longer listed may fit again, but only its own card follows that closely. */
	private offersFor(matches: (taskId: string) => boolean): boolean {
		return this.byKind.get("offer")?.some(({ task }) => matches(task.taskId)) ?? false;
	}
}

const stores = new Map<string, WaitingCards>();

function storeOf(projectId: string, taskId: string): WaitingCards {
	const id = `${projectId}/${taskId}`;
	let store = stores.get(id);
	if (!store) {
		const made = new WaitingCards(projectId, taskId, () => {
			if (stores.get(id) === made) stores.delete(id);
		});
		stores.set(id, (store = made));
	}
	return store;
}

/** The chat's cards that wait for the user's click, on screen or not, most urgent first. */
export function useWaitingCards(projectId: string, taskId: string): readonly WaitingCard[] {
	const subscribe = useCallback((listener: () => void) => storeOf(projectId, taskId).subscribe(listener), [projectId, taskId]);
	return useSyncExternalStore(subscribe, () => storeOf(projectId, taskId).all);
}

export const refreshWaitingCards = (projectId: string, taskId: string, kind: WaitingCardKind): Promise<readonly WaitingCard[]> => storeOf(projectId, taskId).refresh(kind);

/** Marks where a card's request is drawn, so it can be found and its presence on screen told. */
export const WAITING_CARD_ATTR = "data-waiting-card";

/** The whole card, there before its requests are. */
export const CARD_ID_ATTR = "data-card-id";

/** Half of a request, or this much of a long one, is on screen: the user sees it. */
const SEEN_SHARE = 0.5;
const SEEN_PX = 200;
const STEPS = Array.from({ length: 21 }, (_, step) => step / 20);

const inView = new Map<string, Set<Element>>();
let seen: ReadonlySet<string> = new Set();
const seenListeners = new Set<() => void>();

function setInView(key: string, element: Element, shown: boolean): void {
	const elements = inView.get(key) ?? new Set();
	if (shown === elements.has(element)) return;
	if (shown) inView.set(key, elements.add(element));
	else if (elements.delete(element) && elements.size === 0) inView.delete(key);
	seen = new Set(inView.keys());
	for (const listener of seenListeners) listener();
}

const subscribeSeen = (listener: () => void) => {
	seenListeners.add(listener);
	return () => void seenListeners.delete(listener);
};

/** The requests on screen now, by their keys. */
export const useSeenCards = (): ReadonlySet<string> => useSyncExternalStore(subscribeSeen, () => seen);

/** Props for the element that draws the request `key`. */
export function useWaitingCardPlace(key: string): { ref: (element: HTMLElement | null) => (() => void) | undefined; [WAITING_CARD_ATTR]: string } {
	return useMemo(() => ({
		[WAITING_CARD_ATTR]: key,
		ref: (element: HTMLElement | null) => {
			if (!element || typeof IntersectionObserver === "undefined") return undefined;
			const observer = new IntersectionObserver((entries) => {
				const { intersectionRatio, intersectionRect } = entries[entries.length - 1];
				setInView(key, element, intersectionRatio >= SEEN_SHARE || intersectionRect.height >= SEEN_PX);
			}, { threshold: STEPS });
			observer.observe(element);
			return () => {
				observer.disconnect();
				setInView(key, element, false);
			};
		},
	}), [key]);
}

const reveals = new Map<string, (card: WaitingCard) => void>();

/** The chat view on screen takes the reader to its cards, whoever asks. */
export function registerCardReveal(taskId: string, reveal: (card: WaitingCard) => void): () => void {
	reveals.set(taskId, reveal);
	return () => {
		if (reveals.get(taskId) === reveal) reveals.delete(taskId);
	};
}

export const revealWaitingCard = (taskId: string, card: WaitingCard): void => reveals.get(taskId)?.(card);
