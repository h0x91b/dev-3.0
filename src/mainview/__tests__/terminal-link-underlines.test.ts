import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFilePathUnderlines, viewportRowToAbsolute } from "../terminal-link-underlines";

describe("viewportRowToAbsolute", () => {
	it("maps rows while scrolled up into scrollback", () => {
		// Scrolled up 10: top 10 viewport rows show scrollback lines 90..99.
		expect(viewportRowToAbsolute(0, 10, 100)).toBe(90);
		expect(viewportRowToAbsolute(9, 10, 100)).toBe(99);
		// Rows below the scrollback window show the screen from its top.
		expect(viewportRowToAbsolute(10, 10, 100)).toBe(100);
		expect(viewportRowToAbsolute(15, 10, 100)).toBe(105);
	});
});

describe("installFilePathUnderlines redraw scheduling", () => {
	let ops: string[];
	let frames: FrameRequestCallback[];
	let getContextSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		ops = [];
		frames = [];
		const ctx = {
			setTransform: () => ops.push("setTransform"),
			clearRect: () => ops.push("clearRect"),
			beginPath: () => ops.push("beginPath"),
			moveTo: () => ops.push("moveTo"),
			lineTo: () => ops.push("lineTo"),
			stroke: () => ops.push("stroke"),
			strokeStyle: "",
			lineWidth: 0,
		};
		getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
		vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
		vi.stubGlobal("cancelAnimationFrame", () => {});
	});

	afterEach(() => {
		getContextSpy.mockRestore();
		vi.unstubAllGlobals();
	});

	/** Run every frame callback queued so far, the way the browser would. */
	function flushFrames(): void {
		const queued = frames;
		frames = [];
		for (const cb of queued) cb(0);
	}

	function install(linksForRows = () => [{ start: { x: 2, y: 0 }, end: { x: 9, y: 0 } }]) {
		const container = document.createElement("div");
		const termCanvas = document.createElement("canvas");
		container.appendChild(termCanvas);
		document.body.appendChild(container);
		const term = {
			renderer: { charWidth: 9, charHeight: 17 },
			buffer: { active: { length: 24 } },
			rows: 24,
			cols: 80,
			viewportY: 0,
			onScroll: () => ({ dispose: () => {} }),
		} as never;
		return installFilePathUnderlines({ term, container, linksForRows });
	}

	it("never leaves the overlay cleared without restroking in the same pass", () => {
		const handle = install();
		handle.requestRedraw();
		flushFrames();
		expect(ops.lastIndexOf("stroke")).toBeGreaterThan(ops.lastIndexOf("clearRect"));
		handle.dispose();
	});
});
