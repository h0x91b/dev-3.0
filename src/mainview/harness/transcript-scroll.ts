import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent, type TouchEvent, type WheelEvent } from "react";
import { captureReadingPlace, PAGE_EDGE_ATTR, type ReadingPlace, readingShift } from "./reading-anchor";
import { type ChatExtent, perMessageNow, restingRoom, roomBelow, roomFor, roomMustGo } from "./runway";

/** Within this distance of the bottom new text takes the view along; further up it leaves the reader alone. */
const STICK_PX = 48;
/** The end itself, give or take a fractional position. Short of it nothing but new text moves the view the rest of the way. */
const END_PX = 2;
/** A focused control this far past an edge of the view is out of it. */
const EDGE_PX = 1;
/** What is left to scroll. */
const toEnd = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight;
/** How long an upward wheel or drag keeps the bottom from pulling back: each streamed piece would undo its first pixels. */
const YIELD_MS = 150;
/** Without a scroll event for this long the view rests: momentum sends one every frame, and the next flick comes sooner. */
const REST_MS = 600;
/** A wheel, touch or key this recent explains a scroll its way. */
const INPUT_MS = 400;
/** This long after the end was last written, a move up with no input seen is still the reader's. */
const WRITTEN_MS = 250;
/** An end the view had this recently still counts: new text lands while the reader is on the way down. */
const RECENT_END_MS = 300;
/** How long a `selectionchange` may trail the click that emptied the selection: past it, none is coming. */
const SELECTION_EVENT_MS = 50;
/** Dispatched on the scroller when its rows moved in the content without changing size; `detail` is true inside a commit. */
export const ROWS_MOVED_EVENT = "dev3-chat-rows-moved";
/** How far under the view's top edge a jump to a message puts it. */
export const JUMP_TOP_PX = 16;
const LEAVE_BOTTOM_EVENT = "dev3-chat-leave-bottom";
/** Said before dev3 scrolls to `target` by itself: the transcript that holds it lets go of the bottom. */
export const leaveBottom = (target: Element) => target.dispatchEvent(new CustomEvent(LEAVE_BOTTOM_EVENT, { bubbles: true }));

const UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);
const DOWN_KEYS = new Set(["ArrowDown", "PageDown", "End"]);

/** What the transcript shows: each new value may have moved its rows. */
interface TranscriptContent {
	messages: unknown;
	/** The newest message shown: another one is new text, an older page is not. */
	newest: string | undefined;
	live: unknown;
	tools: unknown;
	ended: unknown;
	textScale: number;
	/** Short of the newest message the bottom is only a page's end: nothing follows it. */
	extent: ChatExtent;
	/** The reader moved the view, up or down, or tried to where nothing scrolls. */
	onMove: (direction: "up" | "down") => void;
}

/** How another part of the chat view reads and moves the scroll position. */
export interface TranscriptScroll {
	isFollowing: () => boolean;
	/** Lets go of the bottom and brings a place to the middle of the view, or near its top. */
	centre: (place: Range | Element, toTop?: boolean) => void;
	/** Puts this message at the view's top once it is in the content, wherever the view is by then. */
	landOn: (entryId: string) => void;
	/** How much of the loaded rows lies above and below the view, negative where it shows none; and the room past them. */
	room: () => { above: number; below: number; older: number; newer: number } | null;
}

/**
 * The transcript's scroll position: it follows the bottom until the reader scrolls up, then holds the line they read;
 * selected text and an open discussion hold it too. Every change of the content is settled here before it paints.
 * While the view moves its position is never written: the room above the rows gives way instead (`runway.ts`).
 */
export function useTranscriptScroll({ messages, newest, live, tools, ended, textScale, extent, onMove }: TranscriptContent) {
	const scrollRef = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement | null>(null);
	/**
	 * WebKit lays a query container out once before its new children exist, and cuts `scrollTop` to that shorter
	 * content. The floor keeps the last settled height scrollable meanwhile (`transcript-scroll-floor` decision).
	 */
	const floorRef = useRef<HTMLDivElement>(null);
	const [stuck, setStuck] = useState(true);
	const following = useRef(true);
	/** The reader stopped just short of the end: their line is held until new text comes. */
	const near = useRef(false);
	const [nearEnd, setNearEnd] = useState(false);
	/** New text came while the reader was pulling near the end: it takes the view along once they stop. */
	const late = useRef(false);
	const end = useRef(!extent.hasNewer);
	end.current = !extent.hasNewer;
	const reach = useRef(extent);
	reach.current = extent;
	const place = useRef<ReadingPlace | null>(null);
	/** Where the last settle or scroll left the view: a scroll event that finds it there moved nothing. */
	const settledTop = useRef(0);
	const yielding = useRef<ReturnType<typeof setTimeout> | null>(null);
	/** The room above the rows in px. Below zero, that much of the rows is out of reach above the top until the view rests. */
	const above = useRef(0);
	const below = useRef(0);
	/** Where the rows ended in the content when it was last settled. */
	const height = useRef(0);
	const perMessage = useRef<number | null>(null);
	const landing = useRef<string | null>(null);
	const resting = useRef<ReturnType<typeof setTimeout> | null>(null);
	/** Where the view stood on the screen, and its height, when it last changed size; `from`: its position before the browser clamped a taller one. */
	const frame = useRef<{ top: number; height: number; from?: number } | null>(null);
	const touching = useRef(false);
	const frozen = useRef(false);
	/** The reader's last scroll input, and until when a pointer on the scroller itself (its scrollbar) speaks for a scroll. */
	const input = useRef({ up: false, at: 0, pressedUntil: 0 });
	/** The keyboard focus went out of view, and the browser's scroll to it may still be to come. */
	const seeking = useRef(false);
	/** The view was scrolled under the pointer now down on the scroller. */
	const dragged = useRef(false);
	const writtenAt = useRef(0);
	/** The end the last settle saw, and the ones before it with the time each stopped being the end. */
	const seenEnd = useRef(0);
	const pastEnds = useRef<{ top: number; until: number }[]>([]);
	/** What keeps the view from following (`cards`: open discussions), and whether there is a bottom to go back to after. */
	const held = useRef({ selection: false, cards: new Set<string>(), resume: false });
	/** A jump took the reader elsewhere: only their own scroll or "Latest" lets the bottom come back. */
	const jumped = useRef(false);
	/** The selected words `jumpToLatest` overrode: they hold nothing until the selection is another. */
	const dropped = useRef("");
	/** Running while a held selection is found empty and its `selectionchange` may still be on the way. */
	const unheard = useRef<ReturnType<typeof setTimeout> | null>(null);

	const setNear = useCallback((next: boolean) => {
		near.current = next;
		late.current &&= next;
		setNearEnd(next);
	}, []);
	const holding = useCallback(() => held.current.selection || held.current.cards.size > 0, []);
	const follow = useCallback((wanted: boolean) => {
		if (wanted && (jumped.current || holding())) return;
		const next = wanted && end.current;
		following.current = next;
		setNear(false);
		setStuck(next);
	}, [holding, setNear]);
	/** A released scrollbar speaks for nothing more; a pointer still down does. */
	const endPress = useCallback(() => {
		if (input.current.pressedUntil !== Infinity) input.current.pressedUntil = 0;
	}, []);
	/** Input from before must not speak for what moves the view from here on. */
	const forgetInput = useCallback(() => {
		input.current.at = 0;
		seeking.current = false;
		endPress();
	}, [endPress]);
	/** Ends the reader's last pull: a move of dev3's own, or a jump, is recorded as it is written. */
	const stopYielding = useCallback(() => {
		if (yielding.current !== null) clearTimeout(yielding.current);
		yielding.current = null;
	}, []);
	const leave = useCallback(() => {
		jumped.current = true;
		stopYielding();
		forgetInput();
		held.current.resume = false;
		follow(false);
	}, [follow, forgetInput, stopYielding]);
	const markNear = useCallback((el: HTMLElement) => setNear(!jumped.current && end.current && !following.current && toEnd(el) <= STICK_PX), [setNear]);

	const edge = (side: "older" | "newer") => scrollRef.current?.querySelector<HTMLElement>(`:scope > [${PAGE_EDGE_ATTR}="${side}"]`) ?? null;
	const setAbove = useCallback((room: number) => {
		const element = edge("older");
		if (!element) return;
		above.current = room;
		element.style.height = `${Math.max(0, room)}px`;
		element.style.marginBlockStart = `${Math.min(0, room)}px`;
	}, []);
	const setBelow = useCallback((room: number) => {
		const element = edge("newer");
		below.current = element ? room : 0;
		if (element) element.style.height = `${room}px`;
	}, []);
	const wantedAbove = useCallback((room: number) => restingRoom(room, reach.current, perMessage.current ?? 0), []);
	const settled = useCallback(() => {
		const stream = content.current;
		if (!stream) return;
		height.current = above.current + stream.offsetHeight;
		if (floorRef.current) floorRef.current.style.height = `${height.current + below.current}px`;
	}, []);

	/** The words selected in the transcript; a field's or a card's are not the transcript's. */
	const selectedText = useCallback(() => {
		const selection = document.getSelection();
		const stream = content.current;
		if (!selection || selection.isCollapsed || !selection.rangeCount || !stream || !selection.getRangeAt(0).intersectsNode(stream)) return "";
		return selection.toString();
	}, []);

	/** Remembers the end as it stands. Rows that moved under the view leave every earlier one somewhere else. */
	const noteEnd = useCallback((el: HTMLElement, moved: boolean) => {
		// Short of the newest message there is no end: nothing seen there is on the way to the chat's.
		const last = end.current ? el.scrollHeight - el.clientHeight : 0;
		const now = Date.now();
		if (moved || !last) pastEnds.current = [];
		else if (seenEnd.current && seenEnd.current !== last) pastEnds.current = [...pastEnds.current.filter((each) => each.until > now - RECENT_END_MS), { top: seenEnd.current, until: now }];
		seenEnd.current = last;
	}, []);

	/** `pushed`: how far down the screen the view itself was just moved; the reader's line goes up in it by as much. */
	const settle = useCallback((rescaled = false, committing = false, pushed = 0) => {
		const el = scrollRef.current;
		const stream = content.current;
		if (!el) return;
		// A replaced element takes the selection with it, and WebKit sends no event: the reader did nothing, so stay.
		if (held.current.selection && unheard.current === null && !selectedText()) {
			unheard.current = setTimeout(() => {
				unheard.current = null;
				if (!held.current.selection || selectedText()) return;
				held.current.selection = false;
				if (!held.current.cards.size) held.current.resume = false;
			}, SELECTION_EVENT_MS);
		}
		let shifted = rescaled;
		// While the view is the reader's, the end is not written over them and their scroll event has yet to tell the move.
		const theirs = yielding.current !== null || seeking.current;
		if (following.current && !theirs) {
			// Nobody moves the view here, so what is above the newest message may be put right at once.
			const room = wantedAbove(above.current);
			if (room !== above.current) {
				setAbove(room);
				shifted = true;
			}
			// The end follows nothing but the newest message: room left below it would show as an empty screen.
			setBelow(0);
			settled();
			el.scrollTop = el.scrollHeight;
			writtenAt.current = Date.now();
			place.current = null;
		} else if (stream) {
			const target = landing.current === null ? null : stream.querySelector<HTMLElement>(`[data-entry-id~="${CSS.escape(landing.current)}"]`) ?? (committing ? stream.querySelector<HTMLElement>("[data-entry-id]") : null);
			const shift = target ? target.getBoundingClientRect().top - el.getBoundingClientRect().top - JUMP_TOP_PX : place.current ? readingShift(el, stream, place.current, rescaled) + pushed : 0;
			if (target) {
				landing.current = null;
				shifted = true;
			}
			const moved = Math.abs(shift) > 0.1;
			if (moved) setAbove(above.current - shift);
			// What is left of the change lies below the reader's line.
			setBelow(roomBelow(below.current, height.current, above.current + stream.offsetHeight));
			settled();
			place.current = captureReadingPlace(el, stream);
			if (moved) el.dispatchEvent(new CustomEvent(ROWS_MOVED_EVENT, { detail: committing }));
		}
		if (!theirs) settledTop.current = el.scrollTop;
		noteEnd(el, shifted);
	}, [noteEnd, selectedText, setAbove, setBelow, settled, wantedAbove]);

	const roomIsOff = useCallback(() => Math.abs(wantedAbove(above.current) - above.current) >= 1, [wantedAbove]);
	/** Puts the room above the rows right, and the view with it. */
	const putRight = useCallback(() => {
		const el = scrollRef.current;
		const stream = content.current;
		if (!el || !stream) return;
		const room = wantedAbove(above.current);
		const top = el.scrollTop + room - above.current;
		setAbove(room);
		settled();
		el.scrollTop = top;
		settledTop.current = el.scrollTop;
		seeking.current = false;
		noteEnd(el, true);
		place.current = captureReadingPlace(el, stream);
		el.dispatchEvent(new CustomEvent(ROWS_MOVED_EVENT, { detail: false }));
	}, [noteEnd, setAbove, settled, wantedAbove]);

	/** The position is written to a scroller that cannot scroll: WebKit has no momentum of its own to put over it. */
	const rebase = useCallback(() => {
		const el = scrollRef.current;
		if (!el || frozen.current || following.current || !roomIsOff()) return;
		frozen.current = true;
		const width = el.clientWidth;
		el.style.overflowY = "hidden";
		// The scrollbar's place stays empty: a wider column would wrap the text anew.
		el.style.paddingInlineEnd = `${el.clientWidth - width}px`;
		putRight();
		requestAnimationFrame(() => requestAnimationFrame(() => {
			frozen.current = false;
			el.style.overflowY = "";
			el.style.paddingInlineEnd = "";
		}));
	}, [putRight, roomIsOff]);

	const stirred = useCallback(() => {
		if (resting.current !== null) clearTimeout(resting.current);
		resting.current = setTimeout(() => {
			resting.current = null;
			const el = scrollRef.current;
			if (touching.current || following.current || !el) return;
			settle();
			// Nothing on screen depends on the room below.
			const room = roomFor(reach.current.newer, perMessage.current ?? 0);
			if (reach.current.hasNewer && Math.abs(room - below.current) > Math.max(el.clientHeight, room / 4)) {
				setBelow(room);
				settled();
			}
			rebase();
		}, REST_MS);
	}, [rebase, setBelow, settle, settled]);
	useEffect(() => () => {
		if (resting.current !== null) clearTimeout(resting.current);
		resting.current = null;
	}, []);

	/** The reader is on the way down: at the end, or past where it was a moment ago, they have reached it. */
	const arrive = useCallback(() => {
		const el = scrollRef.current;
		if (!el || !end.current || following.current) return;
		const since = Date.now() - RECENT_END_MS;
		// The end settle last saw counts too: text can land before the ResizeObserver, and the scroll event comes first.
		const ends = [seenEnd.current, ...pastEnds.current.filter((each) => each.until > since).map((each) => each.top)];
		if (toEnd(el) > END_PX && !ends.some((top) => top > 0 && el.scrollTop >= top - END_PX)) return;
		// A jump back right after a drag to the bottom is not the reader going up.
		endPress();
		held.current.cards.clear();
		// Emptied, its event still to come or never coming, a selection holds nothing against the reader.
		held.current.selection &&= !!selectedText();
		// A selection still holds: the bottom they reached is owed to them.
		held.current.resume = held.current.selection;
		follow(true);
		settle();
	}, [endPress, follow, selectedText, settle]);

	const onScroll = useCallback(() => {
		const el = scrollRef.current;
		if (!el) return;
		const moved = el.scrollTop - settledTop.current;
		// This event comes before the ResizeObserver, which needs the position from before the clamp.
		if (frame.current && el.clientHeight > frame.current.height) frame.current.from ??= settledTop.current;
		const { up, at, pressedUntil } = input.current;
		const fresh = Date.now() - at < INPUT_MS;
		const pressed = Date.now() < pressedUntil;
		if (pressedUntil === Infinity && moved !== 0) dragged.current = true;
		if ((pressed && moved !== 0) || (fresh && !up && moved > 0)) jumped.current = false;
		// The browser's scroll to the keyboard focus. Up is a jump; content that shrank only clamps the view to its end.
		const sought = moved !== 0 && seeking.current;
		if (sought) seeking.current = false;
		if (sought && moved > 0) jumped.current = false;
		const soughtUp = sought && moved < 0 && toEnd(el) > END_PX;
		if (soughtUp) leave();
		// Asked before the early return: settle may have recorded the position before this event.
		// Tab inside an open card moves the view too, and keeps the card's hold.
		if (sought ? moved > 0 && !held.current.cards.size : moved >= 0 && ((fresh && !up) || (pressed && moved > 0))) arrive();
		if (moved === 0) return;
		const byReader = moved < 0 && (soughtUp || pressed || (fresh && up) || Date.now() - writtenAt.current > WRITTEN_MS);
		// WebKit puts its older position back over a write of the end: nobody went up.
		if (moved < 0 && !byReader && following.current && toEnd(el) > END_PX) {
			settle();
			return;
		}
		// Momentum after a touch sends no input of its own: its events keep the last one fresh.
		if (!soughtUp && fresh && (moved < 0) === up) input.current.at = Date.now();
		stirred();
		onMove(moved < 0 ? "up" : "down");
		if (toEnd(el) <= END_PX) follow(true);
		else if (moved < 0) {
			if (byReader) {
				held.current.resume = false;
				pastEnds.current = [];
			}
			follow(false);
		}
		markNear(el);
		settledTop.current = el.scrollTop;
		if (following.current) return;
		// Measuring every block in view on every event is what made WebKit drop frames: a line a little out of view holds as well.
		if (!place.current || Math.abs(el.scrollTop - place.current.scrollTop) > el.clientHeight / 3) settle();
		if (roomMustGo(above.current, reach.current.hasOlder, el.scrollTop, el.clientHeight)) rebase();
	}, [arrive, follow, leave, markNear, settle, onMove, stirred, rebase]);

	/** The reader is pulling the view up: their scroll lands before anything follows the bottom again. */
	const yieldToReader = useCallback(() => {
		if (following.current && !place.current && scrollRef.current && content.current) place.current = captureReadingPlace(scrollRef.current, content.current);
		if (yielding.current !== null) clearTimeout(yielding.current);
		yielding.current = setTimeout(() => {
			yielding.current = null;
			if (late.current) follow(true);
			if (following.current) settle();
		}, YIELD_MS);
	}, [follow, settle]);
	useEffect(() => stopYielding, [stopYielding]);
	/** The reader's own input. On the way down no scroll event comes if they are at the stop already. */
	const steer = useCallback((up: boolean, target: EventTarget | null) => {
		input.current = { up, at: Date.now(), pressedUntil: 0 };
		seeking.current = false;
		// An end from before the reader turned back is no longer on their way.
		if (up) pastEnds.current = [];
		// Down over a discussion card may only read the card: the chat's own scroll event tells if it moved.
		if (up || !(target instanceof Element && target.closest(".harness-discussions"))) {
			jumped.current = false;
			if (!up) arrive();
		}
		onMove(up ? "up" : "down");
	}, [arrive, onMove]);
	const onWheel = useCallback((event: WheelEvent) => {
		stirred();
		if (event.deltaY < 0) yieldToReader();
		if (event.deltaY !== 0) steer(event.deltaY < 0, event.target);
	}, [yieldToReader, steer, stirred]);
	const touchY = useRef<number | null>(null);
	const onTouchMove = useCallback((event: TouchEvent) => {
		const y = event.touches[0]?.clientY ?? null;
		const from = touchY.current;
		touchY.current = y;
		yieldToReader();
		if (y !== null && from !== null && y !== from) steer(y > from, event.target);
	}, [yieldToReader, steer]);
	const onTouchStart = useCallback((event: TouchEvent) => {
		touchY.current = event.touches[0]?.clientY ?? null;
		touching.current = true;
	}, []);
	const onTouchEnd = useCallback((event: TouchEvent) => {
		touching.current = event.touches.length > 0;
		stirred();
	}, [stirred]);
	/** A scroll key of this chat, wherever in it the focus rests (`isKeyInChat`). */
	const onScrollKey = useCallback((event: KeyboardEvent) => {
		// ⌥ with ⌘ or Ctrl is a shortcut, not a scroll.
		if (event.altKey && (event.metaKey || event.ctrlKey)) return;
		const target = event.target as Element;
		const space = event.key === " ";
		// Typing is not scrolling, and Space on a control presses it.
		if (target.closest("input, textarea, select, [contenteditable]") || (space && target.closest("button, summary, [role=button]"))) return;
		const up = UP_KEYS.has(event.key) || (space && event.shiftKey);
		if (up) yieldToReader();
		if (up || space || DOWN_KEYS.has(event.key)) steer(up, target);
	}, [yieldToReader, steer]);
	const onPointerDown = useCallback((event: PointerEvent) => {
		input.current.pressedUntil = event.target === scrollRef.current ? Infinity : 0;
		dragged.current = false;
		seeking.current = false;
	}, []);

	/** Keyboard focus on a control outside the view: the browser's scroll to it, if one comes, is the reader going there. */
	const onFocus = useCallback((event: FocusEvent) => {
		const el = scrollRef.current;
		const target = event.target as Element;
		// React's focus events bubble from portals too.
		if (!el || !el.contains(target) || !target.matches(":focus-visible")) return;
		// Chromium scrolls before this event and WebKit after: both give its place in the view as last settled.
		const box = target.getBoundingClientRect();
		const offset = el.scrollTop - settledTop.current - el.getBoundingClientRect().top;
		if (box.top + offset >= -EDGE_PX && box.bottom + offset <= el.clientHeight + EDGE_PX) return;
		seeking.current = true;
		// WebKit scrolls in a zero timer of its own, set before this one: by then it has scrolled, or never will (`preventScroll`).
		requestAnimationFrame(() => setTimeout(() => {
			if (!seeking.current || el.scrollTop !== settledTop.current) return;
			seeking.current = false;
			if (following.current) settle();
		}));
	}, [settle]);

	/** Something keeps the view where it is from now on: the line stays, and a followed bottom is owed back. */
	const stay = useCallback(() => {
		if (following.current) {
			held.current.resume = true;
			follow(false);
			settle();
		}
		if (scrollRef.current) markNear(scrollRef.current);
	}, [follow, markNear, settle]);
	const resume = useCallback(() => {
		if (!held.current.resume || holding()) return;
		held.current.resume = false;
		follow(true);
		settle();
	}, [follow, holding, settle]);
	/** The reader is in this discussion: the bottom lets go while its card is open. True for a hold that is new. */
	const hold = useCallback((id: string) => {
		// The trailing scroll of a wheel just before must not count as reaching the end.
		forgetInput();
		const added = !held.current.cards.has(id);
		held.current.cards.add(id);
		stay();
		return added;
	}, [forgetInput, stay]);
	/** `nextId` takes the hold over: the same discussion under its real id. */
	const release = useCallback((id: string, nextId?: string) => {
		if (!held.current.cards.delete(id)) return;
		if (nextId) held.current.cards.add(nextId);
		else resume();
	}, [resume]);
	/** Drops the holds of cards no longer open: a card can go without its own controls. */
	const keepHolds = useCallback((isOpen: (id: string) => boolean) => {
		const { cards } = held.current;
		if (!cards.size) return;
		for (const id of cards) if (!isOpen(id)) cards.delete(id);
		if (!cards.size) resume();
	}, [resume]);

	useEffect(() => {
		const stopWaiting = () => {
			if (unheard.current !== null) clearTimeout(unheard.current);
			unheard.current = null;
		};
		const onSelection = () => {
			stopWaiting();
			const text = selectedText();
			if (text && text === dropped.current) return;
			dropped.current = "";
			if (!!text === held.current.selection) return;
			held.current.selection = !!text;
			if (text) stay();
			else resume();
		};
		const onLeave = (event: Event) => {
			if (scrollRef.current?.contains(event.target as Node)) leave();
		};
		const lift = () => {
			if (input.current.pressedUntil !== Infinity) return;
			// A click on the track, or a quick drag, scrolls only after the release. A drag that ended following has nothing left.
			input.current.pressedUntil = dragged.current && following.current ? 0 : Date.now() + INPUT_MS;
		};
		document.addEventListener("selectionchange", onSelection);
		document.addEventListener(LEAVE_BOTTOM_EVENT, onLeave);
		window.addEventListener("pointerup", lift);
		window.addEventListener("pointercancel", lift);
		return () => {
			document.removeEventListener("selectionchange", onSelection);
			document.removeEventListener(LEAVE_BOTTOM_EVENT, onLeave);
			window.removeEventListener("pointerup", lift);
			window.removeEventListener("pointercancel", lift);
			stopWaiting();
		};
	}, [leave, resume, selectedText, stay]);

	const observer = useRef<ResizeObserver | null>(null);
	const contentRef = useCallback((node: HTMLDivElement | null) => {
		observer.current?.disconnect();
		observer.current = null;
		content.current = node;
		place.current = null;
		above.current = 0;
		below.current = 0;
		height.current = 0;
		seenEnd.current = 0;
		pastEnds.current = [];
		frame.current = null;
		if (!node) {
			if (floorRef.current) floorRef.current.style.height = "0px";
			return;
		}
		observer.current = new ResizeObserver(() => {
			const el = scrollRef.current;
			if (!el || !el.clientHeight) return;
			const { top } = el.getBoundingClientRect();
			const shown = { top, height: el.clientHeight };
			// A row that came or went above took its height from the view: the line read stays where it is on the screen.
			const pushed = frame.current && Math.abs(shown.height - frame.current.height + top - frame.current.top) < 1 ? top - frame.current.top : 0;
			const from = frame.current?.from ?? settledTop.current;
			frame.current = shown;
			// A taller view near the end is scrolled back by the browser itself: that much of the way is made already.
			const made = pushed < 0 && toEnd(el) <= END_PX ? Math.min(-pushed, Math.max(0, from - el.scrollTop)) : 0;
			settle(false, false, pushed + made);
			if (pushed && !following.current) stirred();
			// What the reader opened may have put the end far away.
			if (near.current && !late.current) markNear(el);
			// A new size can put the view at its end without a scroll event that tells it.
			if (!following.current && toEnd(el) <= END_PX) follow(true);
		});
		observer.current.observe(node);
		if (node.parentElement) observer.current.observe(node.parentElement);
	}, [follow, markNear, settle, stirred]);

	useLayoutEffect(() => {
		// Held, the reader being near the end is no reason to go back to it later.
		if (!near.current || holding()) return;
		if (yielding.current !== null) late.current = true;
		else follow(true);
	}, [newest, live, tools, ended, follow, holding]);
	useLayoutEffect(() => {
		if (following.current) settle();
	}, [live, tools, ended, stuck, settle]);

	const shownScale = useRef(textScale);
	useLayoutEffect(() => {
		const stream = content.current;
		if (stream) perMessage.current = perMessageNow(perMessage.current, stream.offsetHeight, reach.current.held);
		settle(textScale !== shownScale.current, true);
		shownScale.current = textScale;
	}, [messages, textScale, settle]);

	const jumpToLatest = useCallback(() => {
		stopYielding();
		landing.current = null;
		held.current = { selection: false, cards: new Set(), resume: false };
		jumped.current = false;
		// An upward flick just before must not end the following this starts.
		forgetInput();
		dropped.current = selectedText();
		// The newest messages are being put in: the view is at the end once they are.
		end.current = true;
		follow(true);
		settle();
	}, [follow, forgetInput, selectedText, settle, stopYielding]);

	const isFollowing = useCallback(() => following.current, []);
	const landOn = useCallback((entryId: string) => {
		landing.current = entryId;
		leave();
	}, [leave]);
	const room = useCallback(() => {
		const el = scrollRef.current;
		if (!el || !content.current) return null;
		return { above: el.scrollTop - Math.max(0, above.current), below: el.scrollHeight - below.current - el.scrollTop - el.clientHeight, older: Math.max(0, above.current), newer: below.current };
	}, []);
	const centre = useCallback((target: Range | Element, toTop = false) => {
		const el = scrollRef.current;
		if (!el) return;
		const rect = target.getBoundingClientRect();
		const top = rect.top - el.getBoundingClientRect().top + el.scrollTop;
		leave();
		place.current = null;
		landing.current = null;
		// A place taller than the view starts at its top.
		el.scrollTop = top - (toTop ? JUMP_TOP_PX : Math.max(0, (el.clientHeight - rect.height) / 2));
		settle();
		stirred();
	}, [leave, settle, stirred]);

	/** Moves the view for the reader, to the top or where it is, and follows only if that is the bottom. */
	const rest = useCallback((toTop: boolean) => {
		const el = scrollRef.current;
		if (!el) return;
		// dev3 moved the view here: a wheel just before, inside a card perhaps, must not speak for that scroll.
		stopYielding();
		forgetInput();
		if (toTop) {
			el.scrollTop = 0;
			held.current.resume = false;
		}
		place.current = null;
		follow(toEnd(el) <= END_PX);
		markNear(el);
		settle();
	}, [follow, forgetInput, markNear, settle, stopYielding]);

	return { scrollRef, contentRef, floorRef, stuck, nearEnd, onScroll, onWheel, onTouchStart, onTouchMove, onTouchEnd, onScrollKey, onPointerDown, onFocus, jumpToLatest, rest, hold, release, keepHolds, isFollowing, centre, landOn, room };
}
