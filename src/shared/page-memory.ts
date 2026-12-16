/**
 * What a desktop page reports about the memory it is holding, for the host's
 * page-memory log (h0x91b/dev-3.0#2370). Counts and byte estimates only — the
 * log is meant to be pasted into a public issue, so nothing here may identify a
 * project, task, path or person.
 */
export interface PageMemoryCounters {
	/** `Route.screen` — a fixed set of names such as `task` or `project`. */
	screen: string;
	/** Seconds since this page loaded. */
	pageAgeSec: number;
	visible: boolean;
	/** Mounted terminal views. */
	terminals: number;
	/** Glyph atlases installed and the strip canvases they hold. */
	atlases: number;
	atlasPages: number;
	atlasPageBytes: number;
	/** Native rasterizer glyph canvases, and their budgeted bytes including per-canvas overhead. */
	nativeGlyphs: number;
	nativeGlyphBytes: number;
	/** Canvases in the document, and their backing stores at 4 bytes a pixel. */
	canvases: number;
	canvasBytes: number;
	/** Images in the document, and their decoded size at 4 bytes a pixel. */
	images: number;
	imageBytes: number;
	videos: number;
	iframes: number;
	domNodes: number;
	/** Shared image data URL cache: entries and characters. */
	dataUrls: number;
	dataUrlChars: number;
}

/** How often a page reports, and how often the host samples its processes. */
export const PAGE_MEMORY_INTERVAL_MS = 5 * 60_000;

const COUNTER_KEYS = [
	"pageAgeSec", "terminals", "atlases", "atlasPages", "atlasPageBytes", "nativeGlyphs", "nativeGlyphBytes",
	"canvases", "canvasBytes", "images", "imageBytes", "videos", "iframes", "domNodes", "dataUrls", "dataUrlChars",
] as const satisfies ReadonlyArray<keyof PageMemoryCounters>;

/**
 * Keep only the known numeric counters, a boolean and a screen name that looks
 * like one. The RPC is reachable by any authenticated client, and this record
 * ends up in a log users are asked to paste publicly.
 */
export function sanitizePageMemoryCounters(input: unknown): PageMemoryCounters | null {
	if (!input || typeof input !== "object") return null;
	const raw = input as Record<string, unknown>;
	const out = {
		screen: typeof raw.screen === "string" && /^[a-z][a-z-]{0,39}$/.test(raw.screen) ? raw.screen : "",
		visible: raw.visible === true,
	} as PageMemoryCounters;
	for (const key of COUNTER_KEYS) {
		const value = raw[key];
		out[key] = typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
	}
	return out;
}
