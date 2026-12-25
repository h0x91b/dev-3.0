// Drives ghostty-web's REAL CanvasRenderer through the proxy with a recording
// 2D context, so the assertions are about pixels-worth of geometry rather than
// about our own abstractions. This is the test that would catch a wrong
// assumption about how the vendor consumes the buffer.
import { CanvasRenderer, type GhosttyCell } from "ghostty-web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installBidiRender } from "../proxy";
import { fakeRenderable, padded, recordingCtx, row } from "./fixtures";

// measureText below yields cell width 10, height ceil(12+3)+2 = 17, baseline 13.
const CELL_WIDTH = 10;
const CELL_HEIGHT = 17;
const BASELINE = 13;

let ops: ReturnType<typeof recordingCtx>["ops"];
let getContextSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	const recorder = recordingCtx();
	ops = recorder.ops;
	// happy-dom returns null from getContext, and measureFont() creates its own
	// canvas — so the stub has to live on the prototype.
	getContextSpy = vi
		.spyOn(HTMLCanvasElement.prototype, "getContext")
		.mockImplementation(() => recorder.ctx as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
	getContextSpy.mockRestore();
});

function newRenderer() {
	return new CanvasRenderer(document.createElement("canvas"), {
		fontSize: 15,
		fontFamily: "monospace",
		cursorBlink: false,
		devicePixelRatio: 1,
	});
}

/** Glyphs actually painted, in ascending screen-x order, for one row. */
function glyphsOnRow(rowIndex: number): { x: number; text: string }[] {
	return ops
		.filter((op) => op.op === "fillText" && op.args[2] === rowIndex * CELL_HEIGHT + BASELINE)
		.map((op) => ({ x: op.args[1] as number, text: String(op.args[0]) }))
		.sort((a, b) => a.x - b.x);
}

function paintOnce(rows: GhosttyCell[][], cols: number, bidi: boolean) {
	const renderer = newRenderer();
	if (bidi) installBidiRender(renderer);
	const buffer = fakeRenderable(rows, cols);
	// Frame 1 always resizes the canvas and forces a full redraw; assert on frame 2.
	renderer.render(buffer, true, 0, undefined, 0);
	ops.length = 0;
	renderer.render(buffer, true, 0, undefined, 0);
	return renderer;
}

describe("CanvasRenderer with the bidi proxy installed", () => {
	it("paints a mixed row in visual order at the right columns", () => {
		paintOnce([padded(row("abc שלום def"), 20)], 20, true);

		const glyphs = glyphsOnRow(0);
		expect(glyphs.map((g) => g.text).join("").trimEnd()).toBe("abc םולש def");
		glyphs.forEach((glyph, column) => {
			expect(glyph.x).toBe(column * CELL_WIDTH);
		});
	});

	it("draws the cursor under the glyph the user is actually on", () => {
		const renderer = newRenderer();
		installBidiRender(renderer);
		// Logical column 0 of "שלום" is the rightmost glyph of the run.
		const buffer = fakeRenderable([padded(row("שלום"), 20)], 20, {
			x: 0,
			y: 0,
			visible: true,
		});
		renderer.render(buffer, true, 0, undefined, 0);
		ops.length = 0;
		renderer.render(buffer, true, 0, undefined, 0);

		const cursor = ops.filter(
			(op) => op.op === "fillRect" && op.args[3] === CELL_HEIGHT && op.args[0] === 3 * CELL_WIDTH,
		);
		expect(cursor.length).toBeGreaterThan(0);
	});
});
