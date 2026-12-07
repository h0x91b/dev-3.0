import { api, isElectrobun } from "./rpc";
import { PAGE_MEMORY_INTERVAL_MS, type PageMemoryCounters } from "../shared/page-memory";
import { session } from "./terminal-session-stats";
import { liveGlyphAtlasTotals } from "./terminal-glyph-atlas";
import { nativeGlyphCacheStats } from "./terminal-font-rasterizer";
import { cacheChars, cacheSize } from "./utils/imageDataUrlCache";

/**
 * Report what this page holds to the host's page-memory log, so a page that grows
 * to gigabytes leaves a trail of which counter grew with it (h0x91b/dev-3.0#2370).
 * The host reads the process footprints itself; only the page can count these.
 */

/** The screen this page shows, kept current by App.tsx. */
export const pageScreen = { name: "" };

export function collectPageMemoryCounters(doc: Document = document): PageMemoryCounters {
	let canvasBytes = 0;
	const canvases = doc.getElementsByTagName("canvas");
	for (const canvas of canvases) canvasBytes += canvas.width * canvas.height * 4;
	let imageBytes = 0;
	const images = doc.getElementsByTagName("img");
	for (const image of images) imageBytes += image.naturalWidth * image.naturalHeight * 4;
	const atlas = liveGlyphAtlasTotals();
	const glyphs = nativeGlyphCacheStats();
	return {
		screen: pageScreen.name,
		pageAgeSec: Math.round(performance.now() / 1000),
		visible: doc.visibilityState === "visible",
		terminals: session.liveTerminals,
		atlases: atlas.atlases,
		atlasPages: atlas.pages,
		atlasPageBytes: atlas.pageBytes,
		nativeGlyphs: glyphs.glyphs,
		nativeGlyphBytes: glyphs.bytes,
		canvases: canvases.length,
		canvasBytes,
		images: images.length,
		imageBytes,
		videos: doc.getElementsByTagName("video").length,
		iframes: doc.getElementsByTagName("iframe").length,
		domNodes: doc.getElementsByTagName("*").length,
		dataUrls: cacheSize(),
		dataUrlChars: cacheChars(),
	};
}

/**
 * Desktop only: the host samples its own WebKit processes, so a remote browser's
 * counters would sit next to footprints that are not its own.
 */
export function startPageMemoryReports(clientId = Math.random().toString(36).slice(2, 10)): () => void {
	if (!isElectrobun) return () => {};
	const report = () => {
		try {
			void api.request.reportPageMemoryCounters({ clientId, counters: collectPageMemoryCounters() })?.catch(() => {});
		} catch {
			/* diagnostics only — never break the app */
		}
	};
	// After the app has mounted, and before the host's first sample a minute in.
	const first = setTimeout(report, 30_000);
	const timer = setInterval(report, PAGE_MEMORY_INTERVAL_MS);
	return () => { clearTimeout(first); clearInterval(timer); };
}
