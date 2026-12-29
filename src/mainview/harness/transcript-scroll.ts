import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type TouchEvent, type WheelEvent } from "react";
import { captureReadingPlace, PAGE_EDGE_ATTR, type ReadingPlace, readingShift } from "./reading-anchor";
import { type ChatExtent, perMessageNow, restingRoom, roomBelow, roomFor, roomMustGo } from "./runway";

/** Within this distance of the bottom new text takes the view along; further up it leaves the reader alone. */
const STICK_PX = 48;
/** The end itself, give or take a fractional position. Short of it nothing but new text moves the view the rest of the way. */
const END_PX = 2;
/** What is left to scroll. */
const toEnd = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight;
/** How long an upward wheel or drag keeps the bottom from pulling back: each streamed piece would undo its first pixels. */
const YIELD_MS = 150;
/** Without a scroll event for this long the view rests: momentum sends one every frame, and the next flick comes sooner. */
const REST_MS = 600;
/** Dispatched on the scroller when its rows moved in the content without changing size; `detail` is true inside a commit. */
export const ROWS_MOVED_EVENT = "dev3-chat-rows-moved";
/** How far under the view's top edge a jump to a message puts it. */
export const JUMP_TOP_PX = 16;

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
 * The transcript's scroll position: it follows the bottom until the reader scrolls up, then holds the line they read.
 * Only the reader moves away from either; every change of the content is settled here before it paints. While the view
 * moves its position is never written: the room above the rows gives way instead (`runway.ts`).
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
	const touching = useRef(false);
	const frozen = useRef(false);

	const setNear = useCallback((next: boolean) => {
		near.current = next;
		late.current &&= next;
		setNearEnd(next);
	}, []);
	const follow = useCallback((wanted: boolean) => {
		const next = wanted && end.current;
		following.current = next;
		setNear(false);
		setStuck(next);
	}, [setNear]);
	const markNear = useCallback((el: HTMLElement) => setNear(end.current && !following.current && toEnd(el) <= STICK_PX), [setNear]);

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

	/** `pushed`: how far down the screen the view itself was just moved; the reader's line goes up in it by as much. */
	const settle = useCallback((rescaled = false, committing = false, pushed = 0) => {
		const el = scrollRef.current;
		const stream = content.current;
		if (!el) return;
		if (following.current && yielding.current === null) {
			// Nobody moves the view here, so what is above the newest message may be put right at once.
			const room = wantedAbove(above.current);
			if (room !== above.current) setAbove(room);
			// The end follows nothing but the newest message: room left below it would show as an empty screen.
			setBelow(0);
			settled();
			el.scrollTop = el.scrollHeight;
			place.current = null;
		} else if (stream) {
			const target = landing.current === null ? null : stream.querySelector<HTMLElement>(`[data-entry-id~="${CSS.escape(landing.current)}"]`) ?? (committing ? stream.querySelector<HTMLElement>("[data-entry-id]") : null);
			const shift = target ? target.getBoundingClientRect().top - el.getBoundingClientRect().top - JUMP_TOP_PX : place.current ? readingShift(el, stream, place.current, rescaled) + pushed : 0;
			if (target) landing.current = null;
			const moved = Math.abs(shift) > 0.1;
			if (moved) setAbove(above.current - shift);
			// What is left of the change lies below the reader's line.
			setBelow(roomBelow(below.current, height.current, above.current + stream.offsetHeight));
			settled();
			place.current = captureReadingPlace(el, stream);
			if (moved) el.dispatchEvent(new CustomEvent(ROWS_MOVED_EVENT, { detail: committing }));
		}
		settledTop.current = el.scrollTop;
	}, [setAbove, setBelow, settled, wantedAbove]);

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
		place.current = captureReadingPlace(el, stream);
		el.dispatchEvent(new CustomEvent(ROWS_MOVED_EVENT, { detail: false }));
	}, [setAbove, settled, wantedAbove]);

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

	const onScroll = useCallback(() => {
		const el = scrollRef.current;
		if (!el || el.scrollTop === settledTop.current) return;
		stirred();
		onMove(el.scrollTop < settledTop.current ? "up" : "down");
		if (toEnd(el) <= END_PX) follow(true);
		else if (el.scrollTop < settledTop.current) follow(false);
		markNear(el);
		settledTop.current = el.scrollTop;
		if (following.current) return;
		// Measuring every block in view on every event is what made WebKit drop frames: a line a little out of view holds as well.
		if (!place.current || Math.abs(el.scrollTop - place.current.scrollTop) > el.clientHeight / 3) settle();
		if (roomMustGo(above.current, reach.current.hasOlder, el.scrollTop, el.clientHeight)) rebase();
	}, [follow, markNear, settle, onMove, stirred, rebase]);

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
	useEffect(() => () => {
		if (yielding.current !== null) clearTimeout(yielding.current);
		yielding.current = null;
	}, []);
	const onWheel = useCallback((event: WheelEvent) => {
		stirred();
		if (event.deltaY < 0) yieldToReader();
		if (event.deltaY !== 0) onMove(event.deltaY < 0 ? "up" : "down");
	}, [yieldToReader, onMove, stirred]);
	const touchY = useRef<number | null>(null);
	const onTouchMove = useCallback((event: TouchEvent) => {
		const y = event.touches[0]?.clientY ?? null;
		const from = touchY.current;
		touchY.current = y;
		yieldToReader();
		if (y !== null && from !== null && y !== from) onMove(y > from ? "up" : "down");
	}, [yieldToReader, onMove]);
	const onTouchStart = useCallback((event: TouchEvent) => {
		touchY.current = event.touches[0]?.clientY ?? null;
		touching.current = true;
	}, []);
	const onTouchEnd = useCallback((event: TouchEvent) => {
		touching.current = event.touches.length > 0;
		stirred();
	}, [stirred]);
	const onKeyDown = useCallback((event: KeyboardEvent) => {
		// ⌥ with ⌘ or Ctrl is a shortcut, not a scroll.
		if (event.altKey && (event.metaKey || event.ctrlKey)) return;
		if (UP_KEYS.has(event.key)) onMove("up");
		else if (DOWN_KEYS.has(event.key)) onMove("down");
	}, [onMove]);

	const observer = useRef<ResizeObserver | null>(null);
	/** Where the view stood on the screen, and its height, when it last changed size. */
	const frame = useRef<{ top: number; height: number } | null>(null);
	const contentRef = useCallback((node: HTMLDivElement | null) => {
		observer.current?.disconnect();
		observer.current = null;
		content.current = node;
		place.current = null;
		above.current = 0;
		below.current = 0;
		height.current = 0;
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
			frame.current = shown;
			settle(false, false, pushed);
			if (pushed && !following.current) stirred();
			// What the reader opened may have put the end far away.
			if (near.current && !late.current) markNear(el);
			// A wider layout can fit the whole reply without firing a scroll event.
			if (!following.current && el.scrollHeight <= el.clientHeight) follow(true);
		});
		observer.current.observe(node);
		if (node.parentElement) observer.current.observe(node.parentElement);
	}, [follow, markNear, settle, stirred]);

	useLayoutEffect(() => {
		if (!near.current) return;
		if (yielding.current !== null) late.current = true;
		else follow(true);
	}, [newest, live, tools, ended, follow]);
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
		if (yielding.current !== null) clearTimeout(yielding.current);
		yielding.current = null;
		landing.current = null;
		// The newest messages are being put in: the view is at the end once they are.
		end.current = true;
		follow(true);
		settle();
	}, [follow, settle]);

	const isFollowing = useCallback(() => following.current, []);
	const landOn = useCallback((entryId: string) => {
		landing.current = entryId;
		follow(false);
	}, [follow]);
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
		follow(false);
		place.current = null;
		landing.current = null;
		// A place taller than the view starts at its top.
		el.scrollTop = top - (toTop ? JUMP_TOP_PX : Math.max(0, (el.clientHeight - rect.height) / 2));
		settle();
		stirred();
	}, [follow, settle, stirred]);

	/** The content is about to grow at the reader's own request: their line stays, and the bottom lets go. */
	const hold = useCallback(() => {
		setNear(false);
		if (!following.current) return;
		follow(false);
		settle();
	}, [follow, setNear, settle]);

	/** Moves the view for the reader, to the top or where it is, and follows only if that is the bottom. */
	const rest = useCallback((toTop: boolean) => {
		const el = scrollRef.current;
		if (!el) return;
		if (toTop) el.scrollTop = 0;
		place.current = null;
		follow(toEnd(el) <= END_PX);
		markNear(el);
		settle();
	}, [follow, markNear, settle]);

	return { scrollRef, contentRef, floorRef, stuck, nearEnd, onScroll, onWheel, onTouchStart, onTouchMove, onTouchEnd, onKeyDown, jumpToLatest, rest, hold, isFollowing, centre, landOn, room };
}
