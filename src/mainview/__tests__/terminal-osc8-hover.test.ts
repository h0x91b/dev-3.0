import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { installOsc8HoverTooltip } from "../terminal-osc8-hover";
import type { Terminal } from "ghostty-web";

function fakeTerm(): Terminal {
	const canvas = document.createElement("canvas");
	return {
		renderer: { charWidth: 10, charHeight: 20, getCanvas: () => canvas },
		buffer: { active: { length: 24 } },
		rows: 24,
		cols: 80,
		viewportY: 0,
		onScroll: () => ({ dispose: () => {} }),
	} as unknown as Terminal;
}

let frames: FrameRequestCallback[] = [];

function mouseMove(target: HTMLElement, x: number, y: number): void {
	target.dispatchEvent(new MouseEvent("mousemove", { clientX: x, clientY: y, bubbles: true }));
	const pending = frames;
	frames = [];
	for (const cb of pending) cb(0);
}

describe("installOsc8HoverTooltip", () => {
	let container: HTMLElement;

	beforeEach(() => {
		frames = [];
		vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
		vi.stubGlobal("cancelAnimationFrame", () => {});
		container = document.createElement("div");
		document.body.appendChild(container);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		container.remove();
	});

	it("maps a scrolled viewport row to the right absolute buffer row", () => {
		const term = fakeTerm();
		Object.assign(term, { viewportY: 10 });
		(term.buffer.active as { length: number }).length = 124; // 100 rows of scrollback
		const linkAt = vi.fn(() => undefined);
		const handle = installOsc8HoverTooltip({ term, container, linkAt });
		// viewport row 3 while scrolled up 10 rows → absolute row 100 - 10 + 3 = 93.
		mouseMove(container, 5, 70);
		expect(linkAt).toHaveBeenCalledWith(93, 0);
		handle.dispose();
	});
});
