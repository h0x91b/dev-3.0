import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type TouchEvent, type WheelEvent } from "react";
import { captureReadingPlace, type ReadingPlace, restoreReadingPlace } from "./reading-anchor";

/** Within this distance of the bottom the view follows new text; further up it leaves the reader alone. */
const STICK_PX = 48;
/** How long an upward wheel or drag keeps the bottom from pulling back: each streamed piece would undo its first pixels. */
const YIELD_MS = 150;
/** How far under the view's top edge a jump to a message puts it. */
export const JUMP_TOP_PX = 16;

const UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);
const DOWN_KEYS = new Set(["ArrowDown", "PageDown", "End"]);

/** What the transcript shows: each new value may have moved its rows. */
interface TranscriptContent {
	messages: unknown;
	live: unknown;
	tools: unknown;
	ended: unknown;
	textScale: number;
	/** The content ends at the newest message. Short of it the bottom is only a page's end: nothing follows it. */
	atEnd: boolean;
	/** The reader moved the view, up or down, or tried to where nothing scrolls. */
	onMove: (direction: "up" | "down") => void;
}

/** How another part of the chat view reads and moves the scroll position. */
export interface TranscriptScroll {
	isFollowing: () => boolean;
	/** Lets go of the bottom and brings a place to the middle of the view, or near its top. */
	centre: (place: Range | Element, toTop?: boolean) => void;
}

/**
 * The transcript's scroll position: it follows the bottom until the reader scrolls up, then holds the line they read.
 * Only the reader moves away from either; every change of the content is settled here before it paints.
 */
export function useTranscriptScroll({ messages, live, tools, ended, textScale, atEnd, onMove }: TranscriptContent) {
	const scrollRef = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement | null>(null);
	/**
	 * WebKit lays a query container out once before its new children exist, and cuts `scrollTop` to that shorter
	 * content. The floor keeps the last settled height scrollable meanwhile (`transcript-scroll-floor` decision).
	 */
	const floorRef = useRef<HTMLDivElement>(null);
	const [stuck, setStuck] = useState(true);
	const following = useRef(true);
	const end = useRef(atEnd);
	end.current = atEnd;
	const place = useRef<ReadingPlace | null>(null);
	/** Where the last settle or scroll left the view: a scroll event that finds it there moved nothing. */
	const settledTop = useRef(0);
	const yielding = useRef<ReturnType<typeof setTimeout> | null>(null);

	const follow = useCallback((wanted: boolean) => {
		const next = wanted && end.current;
		following.current = next;
		setStuck(next);
	}, []);

	const settle = useCallback((rescaled = false) => {
		const el = scrollRef.current;
		const stream = content.current;
		if (!el) return;
		const raiseFloor = () => {
			if (floorRef.current && stream) floorRef.current.style.height = `${stream.offsetHeight}px`;
		};
		if (following.current) {
			raiseFloor();
			if (yielding.current !== null) return;
			el.scrollTop = el.scrollHeight;
			place.current = null;
		} else if (stream) {
			if (place.current) restoreReadingPlace(el, stream, place.current, rescaled);
			raiseFloor();
			place.current = captureReadingPlace(el, stream);
		}
		settledTop.current = el.scrollTop;
	}, []);

	const onScroll = useCallback(() => {
		const el = scrollRef.current;
		if (!el || el.scrollTop === settledTop.current) return;
		onMove(el.scrollTop < settledTop.current ? "up" : "down");
		if (el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX) follow(true);
		else if (el.scrollTop < settledTop.current) follow(false);
		settledTop.current = el.scrollTop;
		if (!following.current) settle();
	}, [follow, settle, onMove]);

	/** The reader is pulling the view up: their scroll lands before anything follows the bottom again. */
	const yieldToReader = useCallback(() => {
		if (yielding.current !== null) clearTimeout(yielding.current);
		yielding.current = setTimeout(() => {
			yielding.current = null;
			if (following.current) settle();
		}, YIELD_MS);
	}, [settle]);
	useEffect(() => () => {
		if (yielding.current !== null) clearTimeout(yielding.current);
		yielding.current = null;
	}, []);
	const onWheel = useCallback((event: WheelEvent) => {
		if (event.deltaY < 0) yieldToReader();
		if (event.deltaY !== 0) onMove(event.deltaY < 0 ? "up" : "down");
	}, [yieldToReader, onMove]);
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
	}, []);
	const onKeyDown = useCallback((event: KeyboardEvent) => {
		// ⌥ with ⌘ or Ctrl is a shortcut, not a scroll.
		if (event.altKey && (event.metaKey || event.ctrlKey)) return;
		if (UP_KEYS.has(event.key)) onMove("up");
		else if (DOWN_KEYS.has(event.key)) onMove("down");
	}, [onMove]);

	const observer = useRef<ResizeObserver | null>(null);
	const contentRef = useCallback((node: HTMLDivElement | null) => {
		observer.current?.disconnect();
		observer.current = null;
		content.current = node;
		place.current = null;
		if (!node) {
			if (floorRef.current) floorRef.current.style.height = "0px";
			return;
		}
		observer.current = new ResizeObserver(() => {
			const el = scrollRef.current;
			if (!el || !el.clientHeight) return;
			settle();
			// A wider layout can fit the whole reply without firing a scroll event.
			if (!following.current && el.scrollHeight <= el.clientHeight) follow(true);
		});
		observer.current.observe(node);
		if (node.parentElement) observer.current.observe(node.parentElement);
	}, [follow, settle]);

	useLayoutEffect(() => {
		if (following.current) settle();
	}, [live, tools, ended, stuck, settle]);

	const shownScale = useRef(textScale);
	useLayoutEffect(() => {
		settle(textScale !== shownScale.current);
		shownScale.current = textScale;
	}, [messages, textScale, settle]);

	const jumpToLatest = useCallback(() => {
		if (yielding.current !== null) clearTimeout(yielding.current);
		yielding.current = null;
		// The newest messages are being put in: the view is at the end once they are.
		end.current = true;
		follow(true);
		settle();
	}, [follow, settle]);

	const isFollowing = useCallback(() => following.current, []);
	const centre = useCallback((target: Range | Element, toTop = false) => {
		const el = scrollRef.current;
		if (!el) return;
		const rect = target.getBoundingClientRect();
		const top = rect.top - el.getBoundingClientRect().top + el.scrollTop;
		follow(false);
		place.current = null;
		// A place taller than the view starts at its top.
		el.scrollTop = top - (toTop ? JUMP_TOP_PX : Math.max(0, (el.clientHeight - rect.height) / 2));
		settle();
	}, [follow, settle]);

	/** The content is about to grow at the reader's own request: their line stays, and the bottom lets go. */
	const hold = useCallback(() => {
		if (!following.current) return;
		follow(false);
		settle();
	}, [follow, settle]);

	/** Moves the view for the reader, to the top or where it is, and follows only if that is the bottom. */
	const rest = useCallback((toTop: boolean) => {
		const el = scrollRef.current;
		if (!el) return;
		if (toTop) el.scrollTop = 0;
		place.current = null;
		follow(el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX);
		settle();
	}, [follow, settle]);

	return { scrollRef, contentRef, floorRef, stuck, onScroll, onWheel, onTouchStart, onTouchMove, onKeyDown, jumpToLatest, rest, hold, isFollowing, centre };
}
