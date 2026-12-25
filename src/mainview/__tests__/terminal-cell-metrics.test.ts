// Drives ghostty-web's REAL CanvasRenderer, so the cell the terminal actually
// grids on is what is asserted — not our own abstraction over it.
//
// The stub font in `recordingCtx` carries the vendor's bug: an "M" whose ink is
// 12 + 3 = 15 tall inside a line box of 14 + 4 = 18. The vendor's formula
// (`ceil(ink) + 2`) therefore gives a 17px cell with the baseline at 13, and the
// font's designed 18px line box never enters it.
import { CanvasRenderer } from "ghostty-web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordingCtx } from "../terminal-bidi/__tests__/fixtures";
import { clearCellMetricsCache, deviceGridWidth, installCellLineBox, isCellLineBoxInstalled } from "../terminal-cell-metrics";

const VENDOR_HEIGHT = 17;
const VENDOR_BASELINE = 13;

let getContextSpy: ReturnType<typeof vi.spyOn>;

function stubContext(ctx: Record<string, unknown>) {
	getContextSpy = vi
		.spyOn(HTMLCanvasElement.prototype, "getContext")
		.mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
}

beforeEach(() => {
	clearCellMetricsCache();
	stubContext(recordingCtx().ctx);
});

afterEach(() => {
	getContextSpy.mockRestore();
});

function newRenderer(devicePixelRatio = 1) {
	return new CanvasRenderer(document.createElement("canvas"), {
		fontSize: 15,
		fontFamily: "monospace",
		cursorBlink: false,
		devicePixelRatio,
	});
}

describe("deviceGridWidth", () => {
	it("never collapses a cell to zero", () => {
		expect(deviceGridWidth(0.2, 1)).toBe(1);
		expect(deviceGridWidth(0.1, 2)).toBe(0.5);
	});
});

describe("installCellLineBox", () => {
	it("restores the vendor's cell on dispose, and survives a second dispose", () => {
		const renderer = newRenderer();
		const handle = installCellLineBox(renderer);
		expect(isCellLineBoxInstalled(renderer)).toBe(true);
		handle.dispose();
		expect(isCellLineBoxInstalled(renderer)).toBe(false);
		expect(renderer.getMetrics().height).toBe(VENDOR_HEIGHT);
		expect(renderer.getMetrics().baseline).toBe(VENDOR_BASELINE);
		handle.dispose();
		expect(renderer.getMetrics().height).toBe(VENDOR_HEIGHT);
	});
});
