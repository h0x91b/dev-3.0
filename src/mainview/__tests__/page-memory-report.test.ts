import { describe, expect, it, vi } from "vitest";
import { collectPageMemoryCounters, pageScreen } from "../page-memory-report";
import { installGlyphAtlas, liveGlyphAtlasTotals, type AtlasRenderer } from "../terminal-glyph-atlas";
import { cacheSet, clearDataUrlCache } from "../utils/imageDataUrlCache";

vi.mock("../rpc", () => ({ api: { request: {} }, isElectrobun: false }));

describe("page memory counters", () => {
	it("counts canvases, images and their pixel bytes in the document", () => {
		const doc = document.implementation.createHTMLDocument("probe");
		const canvas = doc.createElement("canvas");
		canvas.width = 100;
		canvas.height = 50;
		doc.body.append(canvas, doc.createElement("canvas"), doc.createElement("img"), doc.createElement("iframe"));
		pageScreen.name = "task";
		clearDataUrlCache();
		cacheSet("/a.png", "data:image/png;base64,AAAA");
		const counters = collectPageMemoryCounters(doc);
		expect(counters).toMatchObject({
			screen: "task", canvases: 2, canvasBytes: 100 * 50 * 4 + 300 * 150 * 4,
			images: 1, iframes: 1, videos: 0, dataUrls: 1, dataUrlChars: 26,
		});
	});

	it("sums installed glyph atlases and forgets uninstalled ones", () => {
		const before = liveGlyphAtlasTotals().atlases;
		const renderer = { renderCellText() {} } as unknown as AtlasRenderer;
		const handle = installGlyphAtlas(renderer);
		expect(liveGlyphAtlasTotals().atlases).toBe(before + 1);
		handle.dispose();
		expect(liveGlyphAtlasTotals().atlases).toBe(before);
	});

	// A renderer dropped without dispose must still be collectable: the report may not pin it.
	it("does not keep an atlas alive once the page drops it", () => {
		const before = liveGlyphAtlasTotals().atlases;
		vi.stubGlobal("WeakRef", class { deref() { return undefined; } });
		try {
			installGlyphAtlas({ renderCellText() {} } as unknown as AtlasRenderer);
		} finally {
			vi.unstubAllGlobals();
		}
		expect(liveGlyphAtlasTotals().atlases).toBe(before);
	});
});
