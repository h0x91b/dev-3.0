import { describe, expect, it } from "vitest";
import { captureReadingAnchor, restoreReadingAnchor } from "../reading-anchor";

type Box = { top: number; height: number };
function place(el: Element, box: () => Box) {
	el.getBoundingClientRect = () => {
		const { top, height } = box();
		return { top, bottom: top + height, height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
	};
}

/** A scroller at y=100 scrolled 300px into two rows; the second row holds a paragraph across the fold. */
function stream() {
	const scroller = document.createElement("div");
	const content = document.createElement("div");
	const first = document.createElement("article");
	const second = document.createElement("article");
	const paragraph = document.createElement("p");
	second.append(paragraph);
	content.append(first, second);
	scroller.append(content);
	document.body.append(scroller);
	const state = { scale: 1 };
	// Document coordinates grow with the text scale; the scroller shows from scrollTop down.
	Object.defineProperty(scroller, "scrollTop", { value: 300, writable: true });
	const at = (docTop: number, height: number) => () => ({ top: 100 + docTop * state.scale - scroller.scrollTop, height: height * state.scale });
	place(scroller, () => ({ top: 100, height: 400 }));
	place(first, at(0, 280));
	place(second, at(280, 600));
	place(paragraph, at(290, 40));
	return { scroller, content, paragraph, state };
}

describe("reading anchor", () => {
	it("anchors on the smallest block under the top line", () => {
		const { scroller, content, paragraph } = stream();
		expect(captureReadingAnchor(scroller, content)?.element).toBe(paragraph);
	});

	it("keeps the same share of that block above the fold after the text grows", () => {
		const { scroller, content, paragraph, state } = stream();
		const anchor = captureReadingAnchor(scroller, content);
		state.scale = 1.5;
		restoreReadingAnchor(scroller, anchor!);
		expect(paragraph.getBoundingClientRect().top - 100).toBeCloseTo(-15);
	});

	it("does nothing for a block that is gone", () => {
		const { scroller, content, paragraph } = stream();
		const anchor = captureReadingAnchor(scroller, content);
		paragraph.remove();
		restoreReadingAnchor(scroller, anchor!);
		expect(scroller.scrollTop).toBe(300);
	});
});
