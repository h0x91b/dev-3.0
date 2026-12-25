import { init, Terminal } from "ghostty-web";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { recordingCtx } from "../terminal-bidi/__tests__/fixtures";
import { writeHoldingViewport } from "../terminal-scroll-hold";

beforeAll(() => init());

beforeEach(() => {
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(recordingCtx().ctx as never);
	vi.stubGlobal("requestAnimationFrame", () => 1);
	vi.stubGlobal("cancelAnimationFrame", () => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	document.body.replaceChildren();
});

function filledTerminal(): Terminal {
	const term = new Terminal({ rows: 10, cols: 40, scrollback: 50_000_000 });
	term.open(document.body.appendChild(document.createElement("div")));
	for (let i = 0; i < 100; i++) term.write(`line ${i}\r\n`);
	return term;
}

function topRow(term: Terminal): string | undefined {
	const buffer = term.buffer.active;
	return buffer.getLine(buffer.length - term.rows - Math.floor(term.getViewportY()))?.translateToString(true);
}

describe("writeHoldingViewport", () => {
	it("keeps the same rows on screen while output arrives", () => {
		const term = filledTerminal();
		term.scrollToLine(30);
		const before = topRow(term);
		writeHoldingViewport(term, "\rspinner");
		expect(term.getViewportY()).toBe(30);
		writeHoldingViewport(term, "more 1\r\nmore 2\r\nmore 3\r\n");
		expect(term.getViewportY()).toBe(33);
		expect(topRow(term)).toBe(before);
	});

	it("stays with live output when a write clears the scrollback", () => {
		const term = filledTerminal();
		term.scrollToLine(30);
		writeHoldingViewport(term, "\x1b[2J\x1b[3J\x1b[H");
		writeHoldingViewport(term, Array.from({ length: 80 }, (_, i) => `redraw ${i}\r\n`).join(""));
		expect(term.getViewportY()).toBe(0);
	});
});
