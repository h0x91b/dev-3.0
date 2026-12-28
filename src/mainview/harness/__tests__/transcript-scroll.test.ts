import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ChatExtent, restingRoom, roomMustGo } from "../runway";
import { useTranscriptScroll } from "../transcript-scroll";

const VIEW = 400;
const ROW = 100;

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("ResizeObserver", class {
		observe() {}
		disconnect() {}
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

/** The hook over rows of one height, laid out by hand: the room above them, then the rows. */
function chat() {
	const scroller = document.createElement("div");
	const stream = document.createElement("div");
	const edge = document.createElement("div");
	edge.setAttribute("data-page-edge", "older");
	scroller.append(edge, stream);
	const px = (value: string) => Number.parseFloat(value) || 0;
	const room = () => px(edge.style.height) + px(edge.style.marginBlockStart);
	let top = 0;
	/** Every position the code wrote; the reader's own scrolling goes around it. */
	const written: number[] = [];
	const rows = () => [...stream.children];
	Object.defineProperties(scroller, {
		clientHeight: { value: VIEW },
		scrollHeight: { get: () => room() + stream.offsetHeight },
		scrollTop: { get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, scroller.scrollHeight - VIEW)); written.push(top); } },
	});
	Object.defineProperty(stream, "offsetHeight", { get: () => rows().length * ROW });
	scroller.getBoundingClientRect = () => new DOMRect(0, 0, 100, VIEW);
	const draw = (from: number, to: number) => {
		stream.replaceChildren(...Array.from({ length: to - from }, (_, index) => {
			const id = `m${from + index}`;
			const known = stream.querySelector(`[data-entry-id="${id}"]`);
			if (known) return known;
			const row = document.createElement("p");
			row.setAttribute("data-entry-id", id);
			row.textContent = id;
			row.getBoundingClientRect = () => new DOMRect(0, room() + rows().indexOf(row) * ROW - top, 100, ROW);
			return row;
		}));
	};
	draw(100, 140);
	const floor = document.createElement("div");
	const newerEdge = document.createElement("div");
	newerEdge.setAttribute("data-page-edge", "newer");
	const extent = (from: number, newer: number): ChatExtent => ({ held: 140 - from, hasOlder: from > 0, hasNewer: newer > 0, older: from, newer });
	const hook = renderHook(({ from, newer, live }) => {
		const scroll = useTranscriptScroll({ messages: from, newest: "m139", live, tools: null, ended: null, textScale: 1, extent: extent(from, newer), onMove: () => {} });
		if (!scroll.scrollRef.current) {
			(scroll.scrollRef as { current: HTMLDivElement | null }).current = scroller;
			(scroll.floorRef as { current: HTMLDivElement | null }).current = floor;
			scroll.contentRef(stream);
		}
		return scroll;
	}, { initialProps: { from: 100, newer: 0, live: 0 } });
	written.length = 0;
	return {
		written,
		room,
		flick: (by: number) => act(() => {
			top += by;
			hook.result.current.onScroll();
		}),
		page: (from: number) => {
			draw(from, 140);
			hook.rerender({ from, newer: 0, live: 0 });
		},
		/** Rows at the newest end were let go, or are all back. */
		newer: (count: number) => {
			if (count > 0) scroller.append(newerEdge);
			else newerEdge.remove();
			hook.rerender({ from: 100, newer: count, live: 0 });
		},
		text: (from: number) => hook.rerender({ from, newer: 0, live: 1 }),
		rest: () => act(() => hook.result.current.rest(false)),
		wheel: (deltaY: number) => act(() => hook.result.current.onWheel({ deltaY } as never)),
		left: () => scroller.scrollHeight - top - VIEW,
		latest: () => act(() => hook.result.current.jumpToLatest()),
		floor: () => px(floor.style.height),
		line: (id: string) => stream.querySelector(`[data-entry-id="${id}"]`)!.getBoundingClientRect().top,
	};
}

describe("useTranscriptScroll", () => {
	it("keeps the reader's line without writing the position while the view moves, and tops the room up at rest", () => {
		const view = chat();
		view.flick(-1000);
		const before = view.line("m128");
		const room = view.room();
		view.page(80);
		expect(view.line("m128")).toBe(before);
		expect(view.room()).toBe(room - 20 * ROW);
		// The start of the history arrives with room to spare: still nothing is written under the reader's hand.
		view.page(0);
		expect(view.line("m128")).toBe(before);
		expect(view.written).toEqual([]);
		act(() => void vi.advanceTimersByTime(2_000));
		expect(view.line("m128")).toBe(before);
		expect(view.room()).toBe(0);
	});

	it("stays where the reader stopped short of the end until new text comes", () => {
		const view = chat();
		view.wheel(-30);
		view.flick(-30);
		act(() => void vi.advanceTimersByTime(2_000));
		view.rest();
		view.page(80);
		expect(view.left()).toBe(30);
		// Text that comes under the reader's hand takes the view along once they stop.
		view.wheel(-1);
		view.text(80);
		expect(view.left()).toBe(30);
		act(() => void vi.advanceTimersByTime(200));
		expect(view.left()).toBe(0);
	});

	it("leaves no empty room below the newest message once the view is back at it", () => {
		const view = chat();
		view.flick(-1000);
		view.newer(500);
		act(() => void vi.advanceTimersByTime(2_000));
		expect(view.floor()).toBeGreaterThan(view.room() + 40 * ROW);
		view.newer(0);
		view.latest();
		expect(view.floor()).toBe(view.room() + 40 * ROW);
	});

	it("tops the room up only when it runs low or is far off, and takes it away at the chat's start", () => {
		const extent: ChatExtent = { held: 50, hasOlder: true, hasNewer: false, older: 1_000, newer: 0 };
		expect(restingRoom(180_000, extent, 200)).toBe(180_000);
		expect(restingRoom(3_000, extent, 200)).toBe(200_000);
		expect(restingRoom(-900, { ...extent, hasOlder: false, older: 0 }, 200)).toBe(0);
		// Momentum reaches the first message while the estimate still has room left above it.
		expect(roomMustGo(5_000, false, 5_300, VIEW)).toBe(true);
		expect(roomMustGo(5_000, true, 5_300, VIEW)).toBe(false);
	});
});
