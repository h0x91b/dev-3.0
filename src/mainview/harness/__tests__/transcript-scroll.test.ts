import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ChatExtent, restingRoom, roomMustGo } from "../runway";
import { useTranscriptScroll } from "../transcript-scroll";

const VIEW = 400;
const ROW = 100;
let resized = () => {};

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("ResizeObserver", class {
		constructor(callback: () => void) {
			resized = callback;
		}
		observe() {}
		disconnect() {}
	});
});
afterEach(() => {
	document.getSelection()?.removeAllRanges();
	document.body.replaceChildren();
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
	// A selection needs rows that are in the document.
	document.body.append(scroller);
	const px = (value: string) => Number.parseFloat(value) || 0;
	const room = () => px(edge.style.height) + px(edge.style.marginBlockStart);
	let top = 0;
	/** Where the view stands on the screen; a row above it takes its height from it. */
	let view = { top: 0, height: VIEW };
	/** Every position the code wrote; the reader's own scrolling goes around it. */
	const written: number[] = [];
	const rows = () => [...stream.children];
	Object.defineProperties(scroller, {
		clientHeight: { get: () => view.height },
		scrollHeight: { get: () => room() + stream.offsetHeight },
		scrollTop: { get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, scroller.scrollHeight - view.height)); written.push(top); } },
	});
	Object.defineProperty(stream, "offsetHeight", { get: () => rows().length * ROW });
	scroller.getBoundingClientRect = () => new DOMRect(0, view.top, 100, view.height);
	const draw = (from: number, to: number) => {
		stream.replaceChildren(...Array.from({ length: to - from }, (_, index) => {
			const id = `m${from + index}`;
			const known = stream.querySelector(`[data-entry-id="${id}"]`);
			if (known) return known;
			const row = document.createElement("p");
			row.setAttribute("data-entry-id", id);
			row.textContent = id;
			row.getBoundingClientRect = () => new DOMRect(0, view.top + room() + rows().indexOf(row) * ROW - top, 100, ROW);
			return row;
		}));
	};
	draw(100, 140);
	const floor = document.createElement("div");
	const newerEdge = document.createElement("div");
	newerEdge.setAttribute("data-page-edge", "newer");
	const extent = (from: number, to: number, newer: number, older = from): ChatExtent => ({ held: to - from, hasOlder: from > 0, hasNewer: newer > 0, older, newer });
	interface Props {
		from: number;
		to: number;
		newer: number;
		live: number;
		older?: number;
	}
	const initialProps: Props = { from: 100, to: 140, newer: 0, live: 0 };
	const hook = renderHook(({ from, to, newer, live, older }: Props) => {
		const scroll = useTranscriptScroll({ messages: `${from}:${to}`, newest: `m${to - 1}`, live, tools: null, ended: null, textScale: 1, extent: extent(from, to, newer, older), onMove: () => {} });
		if (!scroll.scrollRef.current) {
			(scroll.scrollRef as { current: HTMLDivElement | null }).current = scroller;
			(scroll.floorRef as { current: HTMLDivElement | null }).current = floor;
			scroll.contentRef(stream);
		}
		return scroll;
	}, { initialProps });
	written.length = 0;
	const row = (id: string) => stream.querySelector(`[data-entry-id="${id}"]`)!;
	return {
		written,
		room,
		flick: (by: number) => act(() => {
			top += by;
			hook.result.current.onScroll();
		}),
		/** The view takes another place on the screen; the browser keeps the position within the content. */
		resize: (viewTop: number, height: number) => {
			view = { top: viewTop, height };
			top = Math.min(top, scroller.scrollHeight - view.height);
			act(() => {
				// The browser tells the position it kept before the new size.
				hook.result.current.onScroll();
				resized();
			});
		},
		/** The browser moved the view; its scroll event has yet to come. */
		move: (by: number) => {
			top += by;
		},
		focus: (id: string) => {
			const target = row(id);
			// happy-dom takes `:focus-visible` for `:focus`, and these rows take no focus.
			vi.spyOn(target, "matches").mockReturnValue(true);
			act(() => hook.result.current.onFocus({ target } as never));
		},
		page: (from: number) => {
			draw(from, 140);
			hook.rerender({ from, to: 140, newer: 0, live: 0 });
		},
		/** Rows at the newest end were let go, or are all back. */
		newer: (count: number) => {
			if (count > 0) scroller.append(newerEdge);
			else newerEdge.remove();
			hook.rerender({ from: 100, to: 140, newer: count, live: 0 });
		},
		text: (from: number) => hook.rerender({ from, to: 140, newer: 0, live: 1 }),
		/** The host says how many older messages there are. */
		older: (count: number) => hook.rerender({ from: 100, to: 140, newer: 0, live: 0, older: count }),
		/** Rows the content has and no settle has seen yet. */
		lay: (to: number) => draw(100, to),
		/** New rows land at the newest end. */
		grow: (to: number) => {
			draw(100, to);
			hook.rerender({ from: 100, to, newer: 0, live: 0 });
		},
		select: (id: string | null) => act(() => {
			const selection = document.getSelection()!;
			selection.removeAllRanges();
			if (!id) return;
			const range = document.createRange();
			range.selectNodeContents(row(id));
			selection.addRange(range);
		}),
		hold: (id: string) => act(() => {
			hook.result.current.hold(id);
		}),
		release: (id: string) => act(() => hook.result.current.release(id)),
		keepHolds: (isOpen: (id: string) => boolean) => act(() => hook.result.current.keepHolds(isOpen)),
		/** The selection goes and no `selectionchange` is heard, yet. */
		clearUnheard: () => {
			const silent = vi.spyOn(document, "dispatchEvent").mockReturnValueOnce(true);
			document.getSelection()!.removeAllRanges();
			silent.mockRestore();
		},
		/** The row's element goes; the next draw makes it anew. */
		drop: (id: string) => row(id).remove(),
		click: () => act(() => void document.dispatchEvent(new Event("selectionchange"))),
		centre: (id: string) => act(() => hook.result.current.centre(row(id))),
		following: () => hook.result.current.isFollowing(),
		rest: () => act(() => hook.result.current.rest(false)),
		wheel: (deltaY: number) => act(() => hook.result.current.onWheel({ deltaY } as never)),
		left: () => scroller.scrollHeight - top - view.height,
		latest: () => act(() => hook.result.current.jumpToLatest()),
		floor: () => px(floor.style.height),
		line: (id: string) => row(id).getBoundingClientRect().top,
	};
}

describe("useTranscriptScroll", () => {
	it("keeps the reader's line without writing the position while the view moves, and tops the room up at rest", () => {
		const view = chat();
		view.wheel(-1000);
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
		view.wheel(-1000);
		view.flick(-1000);
		view.newer(500);
		act(() => void vi.advanceTimersByTime(2_000));
		expect(view.floor()).toBeGreaterThan(view.room() + 40 * ROW);
		view.newer(0);
		view.latest();
		expect(view.floor()).toBe(view.room() + 40 * ROW);
	});

	it("keeps following through a jump back nobody asked for, and lets go on a wheel up", () => {
		const view = chat();
		view.flick(-140);
		expect(view.left()).toBe(0);
		expect(view.following()).toBe(true);
		view.wheel(-30);
		view.flick(-30);
		expect(view.left()).toBe(30);
		expect(view.following()).toBe(false);
	});

	it("counts the end as it was before new text landed as the end", () => {
		const view = chat();
		view.wheel(-300);
		view.flick(-300);
		view.wheel(200);
		view.flick(200);
		view.grow(141);
		view.wheel(104);
		view.flick(104);
		// The wheel up a moment ago still holds the write back.
		act(() => void vi.advanceTimersByTime(200));
		expect(view.left()).toBe(0);
		expect(view.following()).toBe(true);
		view.wheel(-300);
		view.flick(-300);
		// The scroll event comes before anything saw these rows.
		view.lay(143);
		view.wheel(300);
		view.flick(300);
		act(() => void vi.advanceTimersByTime(200));
		expect(view.left()).toBe(0);
	});

	it("stays put while text is selected, and follows again once it is not", () => {
		const view = chat();
		view.select("m139");
		view.grow(141);
		expect(view.left()).toBe(ROW);
		view.select(null);
		expect(view.left()).toBe(0);
		expect(view.following()).toBe(true);
	});

	it.each(["selected at the end", "a little above it"])("keeps the line read on the screen when a row above the chat goes, %s", (place) => {
		const view = chat();
		view.resize(36, VIEW - 36);
		if (place === "selected at the end") view.select("m138");
		else {
			view.wheel(-20);
			view.flick(-20);
		}
		const line = view.line("m138");
		view.resize(0, VIEW);
		expect(view.line("m138")).toBe(line);
	});

	it.each([["and the browser moves it back to the end", 150], ["to exactly the end, with no scroll", 100]])("follows again when the view grows %s", (_, by) => {
		const view = chat();
		view.resize(0, VIEW - 150);
		view.wheel(-100);
		view.flick(-100);
		expect(view.following()).toBe(false);
		view.resize(0, VIEW - 150 + by);
		expect(view.following()).toBe(true);
	});

	it("stays in place when the selected row is replaced without an event, and follows again from the end", () => {
		const view = chat();
		view.select("m139");
		view.clearUnheard();
		view.drop("m139");
		view.grow(141);
		act(() => void vi.advanceTimersByTime(1_000));
		view.click();
		expect(view.left()).toBe(ROW);
		view.wheel(ROW);
		view.flick(ROW);
		expect(view.left()).toBe(0);
		expect(view.following()).toBe(true);
	});

	it("follows again when the reader's own clear is heard only after new rows settled", () => {
		const view = chat();
		view.select("m139");
		view.clearUnheard();
		view.grow(141);
		view.click();
		expect(view.left()).toBe(0);
		expect(view.following()).toBe(true);
	});

	it("waits anew for the event of a second selection cleared right after the first", () => {
		const view = chat();
		view.select("m139");
		view.clearUnheard();
		view.grow(141);
		act(() => void vi.advanceTimersByTime(30));
		view.click();
		view.select("m140");
		view.clearUnheard();
		view.grow(142);
		act(() => void vi.advanceTimersByTime(30));
		view.click();
		expect(view.left()).toBe(0);
		expect(view.following()).toBe(true);
	});

	it("follows a reader who reaches the end just as the selection is lost unheard", () => {
		const view = chat();
		view.select("m139");
		view.clearUnheard();
		view.drop("m139");
		view.grow(141);
		view.wheel(1);
		act(() => void vi.advanceTimersByTime(1_000));
		expect(view.left()).toBe(0);
		expect(view.following()).toBe(true);
	});

	it("stays held by a discussion after the selection it started from is cleared, until release", () => {
		const view = chat();
		view.select("m139");
		view.hold("a");
		view.select(null);
		view.grow(141);
		expect(view.left()).toBe(ROW);
		view.release("a");
		expect(view.left()).toBe(0);
		expect(view.following()).toBe(true);
	});

	it("follows on one more scroll down at the stop, where no scroll event comes", () => {
		const view = chat();
		view.centre("m139");
		expect(view.left()).toBe(0);
		expect(view.following()).toBe(false);
		view.wheel(30);
		expect(view.following()).toBe(true);
	});

	it("is not pulled back by new text after a jump that lands near the end", () => {
		const view = chat();
		view.centre("m139");
		// The rest of a smooth scroll.
		view.flick(-30);
		view.text(100);
		expect(view.left()).toBe(30);
		expect(view.following()).toBe(false);
	});

	it("does not go to the end on one wheel down in the history after the room above was put right", () => {
		const view = chat();
		view.wheel(-300);
		view.flick(-300);
		view.older(1_000);
		act(() => void vi.advanceTimersByTime(2_000));
		view.wheel(100);
		view.flick(100);
		expect(view.left()).toBe(200);
	});

	it("stays held by one discussion card while another is put away", () => {
		const view = chat();
		view.hold("a");
		view.hold("b");
		view.release("b");
		view.grow(141);
		expect(view.left()).toBe(ROW);
		view.release("a");
		expect(view.left()).toBe(0);
	});

	it("does not owe the bottom to a reader whose held view something else took to the end", () => {
		const view = chat();
		view.wheel(-30);
		view.flick(-30);
		view.hold("a");
		// A card scrolled into view, not the reader.
		view.flick(30);
		view.rest();
		view.release("a");
		expect(view.following()).toBe(false);
	});

	it("follows again once the card that held it is gone", () => {
		const view = chat();
		view.hold("a");
		view.grow(141);
		view.keepHolds(() => false);
		expect(view.left()).toBe(0);
	});

	it.each(["Chromium", "WebKit"])("stays on the control keyboard focus went to above the view, in %s's order", (order) => {
		const view = chat();
		// The browser brings the row to the view's top.
		const scroll = () => view.move(-2_600);
		if (order === "Chromium") scroll();
		view.focus("m110");
		if (order === "WebKit") {
			// Its scroll comes from a timer: a frame can be drawn before it.
			act(() => void vi.advanceTimersToNextFrame());
			scroll();
		}
		view.grow(141);
		view.flick(0);
		act(() => void vi.advanceTimersByTime(200));
		expect(view.line("m110")).toBe(0);
		expect(view.following()).toBe(false);
	});

	it("keeps following when the focus lands above the view without a scroll", () => {
		const view = chat();
		view.focus("m110");
		view.grow(141);
		act(() => void vi.advanceTimersByTime(20));
		expect(view.left()).toBe(0);
		expect(view.following()).toBe(true);
	});

	it("follows again when the keyboard focus comes back down to the end", () => {
		const view = chat();
		view.focus("m110");
		view.move(-2_600);
		view.flick(0);
		view.focus("m139");
		view.move(2_600);
		view.grow(141);
		view.flick(0);
		expect(view.left()).toBe(0);
	});

	it("keeps a step up whose scroll event comes after new rows were settled", () => {
		const view = chat();
		view.wheel(-100);
		view.move(-100);
		view.grow(141);
		view.flick(0);
		act(() => void vi.advanceTimersByTime(200));
		expect(view.left()).toBe(200);
		expect(view.following()).toBe(false);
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
