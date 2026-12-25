// Drives ghostty-web's REAL CanvasRenderer, so "an idle history frame paints
// nothing" is asserted against the vendor's own repaint rule (every row, every
// frame, once viewportY > 0) rather than against our own flag.
import { CanvasRenderer } from "ghostty-web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeRenderable, padded, recordingCtx, row } from "../terminal-bidi/__tests__/fixtures";
import { installHistoryFrameSkip } from "../terminal-history-frame-skip";

const COLS = 6;
const ROWS = 4;

let getContextSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	const recorder = recordingCtx();
	getContextSpy = vi
		.spyOn(HTMLCanvasElement.prototype, "getContext")
		.mockImplementation(() => recorder.ctx as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
	getContextSpy.mockRestore();
});

function setup() {
	const renderer = new CanvasRenderer(document.createElement("canvas"), {
		fontSize: 15,
		fontFamily: "monospace",
		cursorBlink: false,
		devicePixelRatio: 1,
	});
	const buffer = fakeRenderable(
		Array.from({ length: ROWS }, (_, i) => padded(row(`live${i}`), COLS)),
		COLS,
	);
	const history = Array.from({ length: 20 }, (_, i) => padded(row(`old${i}`), COLS));
	const scrollback = {
		getScrollbackLength: () => history.length,
		getScrollbackLine: (offset: number) => history[offset] ?? null,
	};
	const state = { dirty: false };
	const skip = installHistoryFrameSkip(renderer, {
		isDirty: () => state.dirty,
		scrollbackLength: () => scrollback.getScrollbackLength(),
	});
	const renderLine = vi.spyOn(renderer as unknown as { renderLine: () => void }, "renderLine");
	/** Rows the vendor repainted in one loop frame. */
	const frame = (viewportY: number, opacity = 0) => {
		renderLine.mockClear();
		renderer.render(buffer, false, viewportY, scrollback, opacity);
		return renderLine.mock.calls.length;
	};
	// The first frame resizes the canvas and forces a full paint.
	renderer.render(buffer, true, 0, scrollback, 0);
	return { renderer, skip, state, frame, history, buffer, scrollback, renderLine };
}

describe("terminal history frame skip", () => {
	it("paints new output, then settles again", () => {
		const { frame, state } = setup();
		frame(5);
		state.dirty = true;
		expect(frame(5)).toBe(ROWS);
		state.dirty = false;
		expect(frame(5)).toBe(0);
	});

	// The frame key reads CanvasRenderer private fields. Each case changes one through
	// the vendor's PUBLIC setter, so a ghostty-web rename turns the key into a constant
	// and fails here instead of silently leaving stale pixels.
	describe("tracks every vendor field the frame key reads", () => {
		const changes: [string, (renderer: CanvasRenderer) => void][] = [
			["selectionManager", (renderer) => {
				let coords = { startRow: 0, endRow: 0, startCol: 0, endCol: 1 };
				renderer.setSelectionManager({
					hasSelection: () => true,
					getSelectionCoords: () => coords,
					getDirtySelectionRows: () => new Set<number>(),
					clearDirtySelectionRows: () => {},
				} as never);
				coords = { ...coords, endCol: 2 };
			}],
			["hoveredHyperlinkId", (renderer) => renderer.setHoveredHyperlinkId(9)],
			["hoveredLinkRange", (renderer) => renderer.setHoveredLinkRange({ startX: 0, startY: 1, endX: 2, endY: 1 })],
			["theme", (renderer) => renderer.setTheme({ background: "#123456" })],
			["fontSize + metrics", (renderer) => renderer.setFontSize(21)],
			["fontFamily + metrics", (renderer) => renderer.setFontFamily("serif")],
			// What the cell line box does: new cell metrics at the same font size.
			["metrics", (renderer) => {
				const vendor = renderer as unknown as { metrics: { height: number } };
				vendor.metrics = { ...vendor.metrics, height: vendor.metrics.height + 2 };
			}],
			["canvas", (renderer) => {
				(renderer as unknown as { canvas: HTMLCanvasElement }).canvas.width += 10;
			}],
		];
		for (const [field, change] of changes) {
			it(`repaints after a change to ${field}`, () => {
				const { frame, renderer } = setup();
				frame(5);
				expect(frame(5)).toBe(0);
				change(renderer);
				expect(frame(5)).toBeGreaterThan(0);
			});
		}
	});

	it("never skips a forced frame", () => {
		const { frame, renderer, buffer, scrollback, renderLine } = setup();
		frame(5);
		frame(5);
		renderLine.mockClear();
		renderer.render(buffer, true, 5, scrollback, 0);
		expect(renderLine).toHaveBeenCalledTimes(ROWS);
	});
});
