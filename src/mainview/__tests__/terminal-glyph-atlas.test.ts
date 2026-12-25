/**
 * The glyph atlas, driven through ghostty-web's REAL CanvasRenderer.
 *
 * What matters here is not speed — a happy-dom canvas draws nothing — but that
 * the fast path is exactly as narrow as claimed. Every cell the atlas takes over
 * stops being a `fillText`, and every cell it must not touch has to still reach
 * the vendor: an atlas that swallowed a selected cell, an underlined one, or a
 * powerline cap would silently paint the wrong pixels, and no perf number would
 * ever show it.
 */
import { CanvasRenderer, type GhosttyCell } from "ghostty-web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGlyphAtlas, installGlyphAtlas, glyphAtlasStats, GLYPHS_PER_PAGE, MAX_STYLES, CHURN_WINDOW_CELLS, ATLAS_HOST_ATTR, type AtlasRenderer } from "../terminal-glyph-atlas";
import { cell, recordingCtx, type RecordedOp } from "../terminal-bidi/__tests__/fixtures";

let ops: RecordedOp[];
let getContextSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	const recorder = recordingCtx();
	ops = recorder.ops;
	// happy-dom returns null from getContext, and the atlas builds its own strip
	// canvases, so the stub has to live on the prototype for both.
	getContextSpy = vi
		.spyOn(HTMLCanvasElement.prototype, "getContext")
		.mockImplementation(() => recorder.ctx as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
	getContextSpy.mockRestore();
	// A test that never disposes its atlas leaves strips parked in the hidden host;
	// clearing it here keeps the attachment assertions below counting only their own.
	document.querySelector(`[${ATLAS_HOST_ATTR}]`)?.remove();
});

function newRenderer(): CanvasRenderer {
	return new CanvasRenderer(document.createElement("canvas"), {
		fontSize: 15,
		fontFamily: "monospace",
		cursorBlink: false,
		devicePixelRatio: 1,
	});
}

/** Paint one cell through whatever wrappers are installed. */
function paint(renderer: CanvasRenderer, c: GhosttyCell, col = 0, row = 0): void {
	(renderer as unknown as AtlasRenderer).renderCellText(c, col, row);
	}

const count = (op: string) => ops.filter((o) => o.op === op).length;

describe("the fast path replaces the per-cell fillText", () => {
	it("blits an ordinary glyph instead of shaping it", () => {
		const renderer = newRenderer();
		installGlyphAtlas(renderer as unknown as AtlasRenderer);

		paint(renderer, cell("A"));
		// The FIRST occurrence rasterises once into the strip, then blits.
		expect(count("drawImage")).toBe(1);
		const rasterisingFills = count("fillText");
		expect(rasterisingFills).toBe(1);

		ops.length = 0;
		for (let i = 0; i < 50; i++) paint(renderer, cell("A"), i);

		// Every repeat is a pure blit: 50 more glyphs, zero more shaping.
		expect(count("drawImage")).toBe(50);
		expect(count("fillText")).toBe(0);
		expect(glyphAtlasStats(renderer as unknown as AtlasRenderer)).toMatchObject({ hits: 51, misses: 0 });
	});

	it("keeps one atlas per colour, so the same letter in two colours is two slots", () => {
		const renderer = newRenderer();
		installGlyphAtlas(renderer as unknown as AtlasRenderer);

		paint(renderer, cell("x", { fg_r: 255, fg_g: 0, fg_b: 0 }));
		paint(renderer, cell("x", { fg_r: 0, fg_g: 255, fg_b: 0 }));

		expect(glyphAtlasStats(renderer as unknown as AtlasRenderer)).toMatchObject({ styles: 2, rasterised: 2 });
	});

	it("treats bold and italic as different glyphs, not just different fonts", () => {
		const renderer = newRenderer();
		installGlyphAtlas(renderer as unknown as AtlasRenderer);

		paint(renderer, cell("g"));
		paint(renderer, cell("g", { flags: 1 }));   // BOLD
		paint(renderer, cell("g", { flags: 2 }));   // ITALIC

		expect(glyphAtlasStats(renderer as unknown as AtlasRenderer)).toMatchObject({ rasterised: 3, misses: 0 });
	});
});

describe("what the atlas must NOT take over", () => {
	it("hands a selected cell back, because selection recolours the glyph", () => {
		const renderer = newRenderer();
		const target = renderer as unknown as AtlasRenderer & { isInSelection?: (c: number, r: number) => boolean };
		target.isInSelection = (col: number) => col === 3;
		installGlyphAtlas(target);

		paint(renderer, cell("a"), 2);
		paint(renderer, cell("a"), 3);

		expect(glyphAtlasStats(target)).toMatchObject({ hits: 1, misses: 1 });
	});
});

/**
 * Issue #1786. A detached canvas has no computed style, so WebKit rasterises its
 * text with the platform's own smoothing instead of the app's
 * `-webkit-font-smoothing: antialiased` — measurably heavier glyphs than the
 * terminal canvas they are blitted onto. The strips have to be IN the document.
 *
 * happy-dom cannot rasterise anything, so what is asserted here is the
 * attachment contract, not the pixels; the pixel evidence is a WKWebView
 * measurement recorded in the decision record.
 */
describe("strip canvases live in the document", () => {
	const host = () => document.querySelector(`[${ATLAS_HOST_ATTR}]`);
	const strips = () => document.querySelectorAll(`[${ATLAS_HOST_ATTR}] canvas`);

	it("does not leak nodes across many terminals, each with many pages", () => {
		const handles = Array.from({ length: 8 }, () => {
			const renderer = newRenderer();
			const handle = installGlyphAtlas(renderer as unknown as AtlasRenderer);
			// More glyphs than one page holds, in two colours: several pages, two styles.
			for (let i = 0; i < GLYPHS_PER_PAGE * 2; i++) {
				const ch = String.fromCodePoint(0x21 + (i % 90));
				paint(renderer, cell(ch));
				paint(renderer, cell(ch, { fg_r: 200, fg_g: 30, fg_b: 30 }));
			}
			return handle;
		});
		expect(strips().length).toBeGreaterThan(8);

		for (const handle of handles) handle.dispose();

		expect(strips().length).toBe(0);
		expect(host()).toBe(null);
	});
});

describe("bounds", () => {
	/** A renderer stub, so the caps can be probed without 32 real CanvasRenderers. */
	function stubRenderer(): AtlasRenderer & { vendorCalls: number } {
		const recorder = recordingCtx();
		return {
			vendorCalls: 0,
			renderCellText() { this.vendorCalls += 1; },
			metrics: { width: 8, height: 17, baseline: 13 },
			fontSize: 13,
			fontFamily: "monospace",
			devicePixelRatio: 2,
			ctx: recorder.ctx,
		} as AtlasRenderer & { vendorCalls: number };
	}

	it("stops making atlases past the style cap instead of growing without bound", () => {
		const renderer = stubRenderer();
		const atlas = createGlyphAtlas();
		const ctx = renderer.ctx as never;

		// One distinct colour per cell — the truecolour flood.
		for (let i = 0; i < MAX_STYLES + 10; i++) {
			atlas.draw(renderer, ctx, cell("a", { fg_r: i, fg_g: 0, fg_b: 0 }), 0, 0);
		}

		const stats = atlas.stats();
		expect(stats.styles).toBe(MAX_STYLES);
		// The overflow did not break, it just went the slow way.
		expect(stats.hits).toBe(MAX_STYLES);
		expect(stats.misses).toBe(10);
	});
});

describe("churn detection", () => {
	function stubRenderer(): AtlasRenderer {
		const recorder = recordingCtx();
		return {
			renderCellText() {},
			metrics: { width: 8, height: 17, baseline: 13 },
			fontSize: 13,
			fontFamily: "monospace",
			devicePixelRatio: 2,
			ctx: recorder.ctx,
		} as AtlasRenderer;
	}

	/** A cell whose colour is derived from `n`, so a counter can drive a palette. */
	function colouredCell(n: number) {
		return cell("a", { fg_r: n & 0xff, fg_g: (n >> 8) & 0xff, fg_b: (n >> 16) & 0xff });
	}

	/** Draw `count` cells; `colour(i)` picks the palette entry for cell `i`. */
	function drawCells(
		atlas: ReturnType<typeof createGlyphAtlas>,
		renderer: AtlasRenderer,
		count: number,
		colour: (i: number) => number,
		start = 0,
	): void {
		const ctx = renderer.ctx as never;
		for (let i = start; i < start + count; i++) atlas.draw(renderer, ctx, colouredCell(colour(i)), 0, 0);
	}

	it("hands the pixels back, not just the bookkeeping, when it switches off", () => {
		const renderer = stubRenderer();
		// Real canvas elements, collected: `pageBytes` is a counter and would read
		// zero even if every strip were still holding its backing store.
		const strips: HTMLCanvasElement[] = [];
		const atlas = createGlyphAtlas({
			createCanvas: () => {
				const canvas = document.createElement("canvas");
				strips.push(canvas);
				return canvas;
			},
		});

		drawCells(atlas, renderer, CHURN_WINDOW_CELLS * 2, (i) => i);

		expect(atlas.stats().disabled).toBe(true);
		expect(strips.length).toBeGreaterThan(0);
		// A canvas whose dimensions are zero has released its pixels; one that kept
		// its size is still tens of megabytes the detector claimed to have freed.
		expect(strips.filter((c) => c.width !== 0 || c.height !== 0)).toEqual([]);
		expect(atlas.stats().pageBytes).toBe(0);
	});
});

