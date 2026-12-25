import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CanvasRenderer } from "ghostty-web";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cell, recordingCtx } from "../terminal-bidi/__tests__/fixtures";
import { installCellLineBox } from "../terminal-cell-metrics";
import type { AtlasRenderer } from "../terminal-glyph-atlas";
import { installNativeTerminalText, prepareTerminalFontRasterizer } from "../terminal-font-rasterizer";

const FAMILY = "Native rasterizer fixture";
const FONT = `"${FAMILY}"`;
const images = new WeakMap<HTMLCanvasElement, ImageData>();
const contexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
const sheet = document.createElement("style");
const fixtureDirectory = dirname(fileURLToPath(import.meta.url));
const nativeErrors = vi.hoisted(() => ({ load: 0, render: 0 }));

vi.mock("@zkl2333/freetype-wasm", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@zkl2333/freetype-wasm")>();
	return {
		...actual,
		default: async (options: Parameters<typeof actual.default>[0]) => {
			const ft = await actual.default(options);
			const wrap = ft.module.cwrap.bind(ft.module);
			ft.module.cwrap = (name: string, ...args: unknown[]) => {
				const fn = wrap(name, ...args);
				if (name === "FT_Load_Glyph") return (...values: number[]) => nativeErrors.load || fn(...values);
				if (name === "FT_Render_Glyph") return (...values: number[]) => nativeErrors.render || fn(...values);
				return fn;
			};
			return ft;
		},
	};
});

beforeAll(async () => {
	vi.stubGlobal("ImageData", class {
		constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
	});
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
		let ctx = contexts.get(this);
		if (!ctx) {
			const canvas = this;
			const recorder = recordingCtx();
			recorder.ctx.putImageData = (image: ImageData) => images.set(canvas, image);
			ctx = recorder.ctx as unknown as CanvasRenderingContext2D;
			contexts.set(this, ctx);
		}
		return ctx;
	});
	vi.stubGlobal("fetch", async (input: string) => {
		let asset: string;
		if (input.endsWith("freetype.wasm")) {
			asset = createRequire(import.meta.url).resolve("@zkl2333/freetype-wasm/freetype.wasm");
		} else if (input.endsWith("native-regular.woff2")) {
			asset = resolve(fixtureDirectory, "../assets/fonts/JetBrainsMonoNerdFontMono-Regular.woff2");
		} else if (input.endsWith("native-bold.woff2")) {
			asset = resolve(fixtureDirectory, "../assets/fonts/JetBrainsMonoNerdFontMono-Bold.woff2");
		} else throw new Error(`Unexpected test asset: ${input}`);
		// A plain object, not a Response: a host-realm Response body does not survive the vm pool.
		const bytes = new Uint8Array(readFileSync(asset));
		return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer };
	});
	sheet.textContent = `
		@font-face { font-family: "${FAMILY}"; font-weight: 400; src: url("/native-regular.woff2"); }
		@font-face { font-family: "${FAMILY}"; font-weight: 700; src: url("/native-bold.woff2"); }
	`;
	document.head.append(sheet);
	await prepareTerminalFontRasterizer(FONT);
});

afterAll(() => {
	sheet.remove();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

// Masks independently reproduced from Windows WezTerm with FreeType 2.13.2,
// the same font bytes, 20 physical pixels, and NO_HINTING.
describe("native terminal rasterization", () => {
	it.each(["load", "render"] as const)("paints browser fallback after a FreeType %s error and continues the frame", (operation) => {
		const renderer = new CanvasRenderer(document.createElement("canvas"), {
			fontFamily: FONT, fontSize: 16, devicePixelRatio: 1.25, cursorBlink: false,
		});
		const ctx = renderer.getCanvas().getContext("2d")!;
		const fallback = vi.fn();
		const painted: ImageData[] = [];
		ctx.fillText = fallback;
		ctx.drawImage = ((source: HTMLCanvasElement) => { painted.push(images.get(source)!); }) as typeof ctx.drawImage;
		const metrics = installCellLineBox(renderer);
		const native = installNativeTerminalText(renderer);
		try {
			nativeErrors[operation] = 6;
			(renderer as unknown as AtlasRenderer).renderCellText(cell("X"), 0, 0);
			nativeErrors[operation] = 0;
			(renderer as unknown as AtlasRenderer).renderCellText(cell("H"), 1, 0);
			expect(fallback.mock.calls.map(([text]) => text)).toEqual(["X"]);
			expect(painted.map(image => [image.width, image.height])).toEqual([[10, 15]]);
		} finally {
			nativeErrors[operation] = 0;
			native.dispose(); metrics.dispose(); renderer.dispose();
		}
	});

	// Each glyph canvas costs ~38 KB in WebKit's GPU process, whatever its pixels.
	it("bounds live glyph canvases by their real cost, not their pixel bytes", async () => {
		vi.resetModules();
		const rasterizer = await import("../terminal-font-rasterizer");
		await rasterizer.prepareTerminalFontRasterizer(FONT);
		const ctx = document.createElement("canvas").getContext("2d")!;
		ctx.font = `16px ${FONT}`;
		const sources = new Set<HTMLCanvasElement>();
		ctx.drawImage = ((source: HTMLCanvasElement) => { sources.add(source); }) as typeof ctx.drawImage;
		for (let i = 0; i < 4000; i++) {
			ctx.fillStyle = `#${(i * 2654435).toString(16).slice(-6).padStart(6, "0")}`;
			rasterizer.drawNativeTerminalText(ctx, "H", 0, 16.8, 1.25);
		}
		const live = [...sources].filter((canvas) => canvas.width > 0 && canvas.height > 0).length;
		expect(live).toBeLessThanOrEqual(Math.floor(rasterizer.MAX_GLYPH_BYTES / rasterizer.GLYPH_CANVAS_OVERHEAD_BYTES));
		expect(rasterizer.nativeGlyphCacheStats()).toEqual({ glyphs: live, bytes: expect.any(Number) });
		expect(rasterizer.nativeGlyphCacheStats().bytes).toBeLessThanOrEqual(rasterizer.MAX_GLYPH_BYTES);
	});
});
