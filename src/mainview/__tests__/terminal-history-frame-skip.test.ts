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

type Vendor = {
	hoveredHyperlinkId: number;
	hoveredLinkRange: unknown;
};

describe("terminal history frame skip", () => {
	it("stops repainting every row on idle frames while scrolled into history", () => {
		const { frame, skip } = setup();
		expect(frame(5)).toBe(ROWS);
		// Nothing changed: the vendor alone would repaint all ROWS again, every frame.
		expect(frame(5)).toBe(0);
		expect(frame(5)).toBe(0);
		expect(skip.framesSkipped()).toBe(2);
	});

	it("leaves the live screen to the vendor's own dirty-row rule", () => {
		const { frame, skip } = setup();
		frame(0);
		frame(0);
		expect(skip.framesSkipped()).toBe(0);
	});

	it("paints when the view scrolls", () => {
		const { frame } = setup();
		frame(5);
		expect(frame(6)).toBe(ROWS);
		expect(frame(6)).toBe(0);
	});

	it("paints new output, then settles again", () => {
		const { frame, state } = setup();
		frame(5);
		state.dirty = true;
		expect(frame(5)).toBe(ROWS);
		state.dirty = false;
		expect(frame(5)).toBe(0);
	});

	it("paints when the scrollback grows under a held view", () => {
		const { frame, history } = setup();
		frame(5);
		history.push(padded(row("new"), COLS));
		expect(frame(5)).toBe(ROWS);
	});

	it("paints a scrollbar fade frame by frame", () => {
		const { frame } = setup();
		frame(5, 1);
		expect(frame(5, 0.5)).toBe(ROWS);
		expect(frame(5, 0.5)).toBe(0);
	});

	it("paints a hovered link change", () => {
		const { frame, renderer } = setup();
		frame(5);
		(renderer as unknown as Vendor).hoveredHyperlinkId = 7;
		expect(frame(5)).toBeGreaterThan(0);
		(renderer as unknown as Vendor).hoveredLinkRange = { startX: 0, startY: 1, endX: 3, endY: 1 };
		expect(frame(5)).toBeGreaterThan(0);
		expect(frame(5)).toBe(0);
	});

	it("paints while the selection has pending rows", () => {
		const { frame, renderer } = setup();
		const dirtyRows = new Set<number>();
		renderer.setSelectionManager({
			hasSelection: () => true,
			getSelectionCoords: () => ({ startRow: 1, endRow: 1, startCol: 0, endCol: 2 }),
			getDirtySelectionRows: () => dirtyRows,
			clearDirtySelectionRows: () => dirtyRows.clear(),
		} as never);
		frame(5);
		frame(5);
		dirtyRows.add(1);
		expect(frame(5)).toBe(ROWS);
		dirtyRows.clear();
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

		it("reads fields the vendor actually has", () => {
			const { renderer } = setup();
			renderer.setSelectionManager({} as never);
			const vendor = renderer as unknown as Record<string, unknown>;
			for (const field of ["canvas", "theme", "fontSize", "fontFamily", "devicePixelRatio", "metrics", "hoveredHyperlinkId", "hoveredLinkRange", "selectionManager"]) {
				expect(field in vendor, field).toBe(true);
			}
			expect(typeof (vendor.metrics as { width: unknown }).width).toBe("number");
			expect(typeof (vendor.canvas as { width: unknown }).width).toBe("number");
		});
	});

	it("never skips a forced frame", () => {
		const { frame, renderer, buffer, scrollback, renderLine } = setup();
		frame(5);
		frame(5);
		renderLine.mockClear();
		renderer.render(buffer, true, 5, scrollback, 0);
		expect(renderLine).toHaveBeenCalledTimes(ROWS);
	});

	it("paints as before when the terminal state cannot be read", () => {
		const renderer = new CanvasRenderer(document.createElement("canvas"), { fontSize: 15, devicePixelRatio: 1 });
		const skip = installHistoryFrameSkip(renderer, {
			isDirty: () => {
				throw new Error("disposed");
			},
			scrollbackLength: () => 0,
		});
		const buffer = fakeRenderable([padded(row("x"), COLS)], COLS);
		renderer.render(buffer, true, 0, undefined, 0);
		renderer.render(buffer, false, 1, undefined, 0);
		renderer.render(buffer, false, 1, undefined, 0);
		expect(skip.framesSkipped()).toBe(0);
	});

	it("restores the wrapped render on dispose", () => {
		const { renderer, skip, frame } = setup();
		const wrapped = renderer.render;
		skip.dispose();
		expect(renderer.render).not.toBe(wrapped);
		frame(5);
		expect(frame(5)).toBe(ROWS);
		skip.dispose();
	});
});
