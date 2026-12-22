import { afterEach, describe, expect, it } from "vitest";
import { captureReadingPlace, restoreReadingPlace } from "../reading-anchor";

const VIEW = { top: 100, height: 400 };

/** A column of paragraphs laid out one under another; each row is one element, its height and text in the list. */
function chat(rows: [string, number][], scrollTop: number) {
	const scroller = document.createElement("div");
	const content = document.createElement("div");
	scroller.append(content);
	document.body.append(scroller);
	const heights = new Map<Element, number>();
	const row = (text: string, height: number) => {
		const p = document.createElement("p");
		p.textContent = text;
		heights.set(p, height);
		const rect = () => {
			const above = [...content.children].slice(0, [...content.children].indexOf(p)).reduce((sum, el) => sum + (heights.get(el) ?? 0), 0);
			const h = p.isConnected ? (heights.get(p) ?? 0) : 0;
			return new DOMRect(0, VIEW.top + above - scroller.scrollTop, 100, h);
		};
		p.getBoundingClientRect = rect;
		return p;
	};
	content.append(...rows.map(([text, height]) => row(text, height)));
	scroller.getBoundingClientRect = () => new DOMRect(0, VIEW.top, 100, VIEW.height);
	Object.defineProperty(scroller, "scrollTop", { value: scrollTop, writable: true });
	const find = (text: string) => [...content.children].find((el) => el.textContent === text)!;
	return { scroller, content, row, heights, find, y: (text: string) => find(text).getBoundingClientRect().top - VIEW.top };
}

const ROWS: [string, number][] = [["old", 300], ["tools", 200], ["reading", 200], ["next", 200], ["last", 900]];

afterEach(() => document.body.replaceChildren());

describe("reading place", () => {
	it("holds the line when rows above it are dropped", () => {
		const { scroller, content, find, y } = chat(ROWS, 550);
		const place = captureReadingPlace(scroller, content);
		find("old").remove();
		restoreReadingPlace(scroller, content, place);
		expect(y("reading")).toBe(-50);
	});

	it("holds the line when a block above it folds", () => {
		const { scroller, content, heights, find, y } = chat(ROWS, 550);
		const place = captureReadingPlace(scroller, content);
		heights.set(find("tools"), 30);
		restoreReadingPlace(scroller, content, place);
		expect(y("reading")).toBe(-50);
	});

	it("holds the next line when the one at the top folds away", () => {
		const { scroller, content, heights, find, y } = chat(ROWS, 350);
		const place = captureReadingPlace(scroller, content);
		heights.set(find("tools"), 0);
		restoreReadingPlace(scroller, content, place);
		expect(y("reading")).toBe(150);
	});

	it("finds the line again by its text when every row was replaced", () => {
		const { scroller, content, row, y } = chat(ROWS, 550);
		const place = captureReadingPlace(scroller, content);
		content.replaceChildren(row("reading", 200), row("next", 200), row("last", 900));
		restoreReadingPlace(scroller, content, place);
		expect(y("reading")).toBe(-50);
	});

	it("skips a repeated line when another in view is unique", () => {
		const { scroller, content, row, y } = chat([["same", 200], ["other", 300], ["same", 200], ["unique", 600]], 550);
		const place = captureReadingPlace(scroller, content);
		content.replaceChildren(row("same", 200), row("new", 600), row("same", 200), row("unique", 600));
		restoreReadingPlace(scroller, content, place);
		expect(y("unique")).toBe(150);
	});

	it("takes a repeated line from its own message, not the same text a page brought closer", () => {
		const { scroller, content, row, y } = chat([["ok", 500]], 50);
		content.children[0].setAttribute("data-entry-id", "m9");
		const place = captureReadingPlace(scroller, content);
		const [copy, own] = [row("ok", 500), row("ok", 500)];
		copy.setAttribute("data-entry-id", "m8");
		own.setAttribute("data-entry-id", "m9");
		// The row itself carries the id here, so its text is looked for inside it first and the row stands for it.
		content.replaceChildren(copy, own);
		restoreReadingPlace(scroller, content, place);
		expect(own.getBoundingClientRect().top - VIEW.top).toBe(-50);
		expect(y("ok")).toBe(-550);
	});

	it("holds a step's row by its messages when its label changed with the calls it stands for", () => {
		const { scroller, content, row, y } = chat([["200 tool calls", 40], ["after", 900]], 0);
		content.children[0].setAttribute("data-entry-id", "m5 m6 m7");
		scroller.scrollTop = -10;
		const place = captureReadingPlace(scroller, content);
		const step = row("166 tool calls", 40);
		step.setAttribute("data-entry-id", "m4 m5 m6");
		content.replaceChildren(row("before", 700), step);
		restoreReadingPlace(scroller, content, place);
		expect(y("166 tool calls")).toBe(10);
	});

	it("never holds the row that loads more messages", () => {
		const { scroller, content, row, y } = chat([["Load earlier", 40], ["reading", 900]], 0);
		content.children[0].setAttribute("data-page-edge", "older");
		const place = captureReadingPlace(scroller, content);
		content.children[0].after(row("before", 700));
		restoreReadingPlace(scroller, content, place);
		expect(y("reading")).toBe(40);
	});

	it("keeps the reader's own scrolling since the line was held", () => {
		const { scroller, content, heights, find, y } = chat(ROWS, 550);
		const place = captureReadingPlace(scroller, content);
		scroller.scrollTop -= 40;
		heights.set(find("old"), 500);
		restoreReadingPlace(scroller, content, place);
		expect(y("reading")).toBe(-10);
	});

	it("lets a line still being written grow downwards", () => {
		const { scroller, content, heights, find, y } = chat(ROWS, 550);
		const place = captureReadingPlace(scroller, content);
		heights.set(find("reading"), 400);
		restoreReadingPlace(scroller, content, place);
		expect(y("reading")).toBe(-50);
	});

	it("keeps the same share of a cut line above the top edge after the text grows", () => {
		const { scroller, content, heights, find, y } = chat(ROWS, 550);
		const place = captureReadingPlace(scroller, content);
		for (const [text, height] of ROWS) heights.set(find(text), height * 1.5);
		restoreReadingPlace(scroller, content, place, true);
		expect(y("reading")).toBe(-75);
	});

	it("does nothing when no held line is left", () => {
		const { scroller, content, row } = chat(ROWS, 550);
		const place = captureReadingPlace(scroller, content);
		content.replaceChildren(row("another chat", 900));
		restoreReadingPlace(scroller, content, place);
		expect(scroller.scrollTop).toBe(550);
	});
});
