import { useCallback, useEffect, useLayoutEffect, useRef, useState, type WheelEvent } from "react";
import { captureReadingPlace, type ReadingPlace, restoreReadingPlace } from "./reading-anchor";

/** Within this distance of the bottom the view follows new text; further up it leaves the reader alone. */
const STICK_PX = 48;
/** How long an upward wheel or drag keeps the bottom from pulling back: each streamed piece would undo its first pixels. */
const YIELD_MS = 150;

/** What the transcript shows: each new value may have moved its rows. */
interface TranscriptContent {
	messages: unknown;
	live: unknown;
	tools: unknown;
	ended: unknown;
	textScale: number;
}

/**
 * The transcript's scroll position: it follows the bottom until the reader scrolls up, then holds the line they read.
 * Only the reader moves away from either; every change of the content is settled here before it paints.
 */
export function useTranscriptScroll({ messages, live, tools, ended, textScale }: TranscriptContent) {
	const scrollRef = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement | null>(null);
	/**
	 * WebKit lays a query container out once before its new children exist, and cuts `scrollTop` to that shorter
	 * content. The floor keeps the last settled height scrollable meanwhile (`transcript-scroll-floor` decision).
	 */
	const floorRef = useRef<HTMLDivElement>(null);
	const [stuck, setStuck] = useState(true);
	const following = useRef(true);
	const place = useRef<ReadingPlace | null>(null);
	/** Where the last settle or scroll left the view: a scroll event that finds it there moved nothing. */
	const settledTop = useRef(0);
	const yielding = useRef<ReturnType<typeof setTimeout> | null>(null);

	const follow = useCallback((next: boolean) => {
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
		if (el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX) follow(true);
		else if (el.scrollTop < settledTop.current) follow(false);
		settledTop.current = el.scrollTop;
		if (!following.current) settle();
	}, [follow, settle]);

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
	}, [yieldToReader]);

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
		follow(true);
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

	return { scrollRef, contentRef, floorRef, stuck, onScroll, onWheel, onTouchMove: yieldToReader, jumpToLatest, rest };
}
