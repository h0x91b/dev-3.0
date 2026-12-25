// Drives ghostty-web's REAL CanvasRenderer through the gate with a recording 2D
// context, so "the cursor is hidden" is asserted as pixels not painted rather
// than as our own flag. Bar cursor at cell width 10 is a 2px-wide fillRect,
// which nothing else in a frame produces — that is the marker used below.
import { CanvasRenderer } from "ghostty-web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeRenderable, padded, recordingCtx, row } from "../terminal-bidi/__tests__/fixtures";
import { installCursorVisibilityGate } from "../terminal-cursor-focus";

const CELL_WIDTH = 10;
const CELL_HEIGHT = 17;
const CURSOR_COLOR = "#ff00ff";

let ops: ReturnType<typeof recordingCtx>["ops"];
let getContextSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	const recorder = recordingCtx();
	ops = recorder.ops;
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
		cursorStyle: "bar",
		devicePixelRatio: 1,
		theme: { cursor: CURSOR_COLOR },
	});
}

/** Every bar-cursor rect painted this frame, as {x, y} cell coordinates. */
function cursorRects(): { x: number; y: number }[] {
	return ops
		.filter((op) => op.op === "fillRect" && op.args[2] === 2 && op.fillStyle === CURSOR_COLOR)
		.map((op) => ({
			x: Number(op.args[0]) / CELL_WIDTH,
			y: Number(op.args[1]) / CELL_HEIGHT,
		}));
}

function grid() {
	return fakeRenderable([padded(row("ok"), 4)], 4, { x: 2, y: 0, visible: true });
}

describe("terminal cursor visibility gate", () => {
	it("paints no cursor once input goes elsewhere", () => {
		const renderer = newRenderer();
		const gate = installCursorVisibilityGate(renderer);
		gate.setCursorVisible(false);

		renderer.render(grid(), true, 0);

		expect(cursorRects()).toEqual([]);
	});
});

