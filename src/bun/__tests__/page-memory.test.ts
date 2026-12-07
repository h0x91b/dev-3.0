import { describe, expect, it, vi } from "vitest";
import { createMacProcessProbe, createPageMemorySampler, type ProcessProbe, type WebKitProcess } from "../page-memory";
import { PAGE_MEMORY_INTERVAL_MS, sanitizePageMemoryCounters, type PageMemoryCounters } from "../../shared/page-memory";

const MB = 1024 * 1024;
// The vm test realm cannot load bun:ffi; the probe is then exercised only by a real Bun run.
const ffiAvailable = await import("bun:ffi").then(() => true, () => false);

function counters(overrides: Partial<PageMemoryCounters> = {}): PageMemoryCounters {
	return {
		screen: "task", pageAgeSec: 600, visible: true, terminals: 1,
		atlases: 1, atlasPages: 12, atlasPageBytes: 3 * MB,
		nativeGlyphs: 400, nativeGlyphBytes: 16 * MB,
		canvases: 14, canvasBytes: 22 * MB, images: 3, imageBytes: 60 * MB,
		videos: 0, iframes: 1, domNodes: 4200, dataUrls: 5, dataUrlChars: 9 * MB,
		...overrides,
	};
}

function fakeProbe(processes: WebKitProcess[], megabytes: Record<number, [number, number]>): ProcessProbe {
	return {
		list: () => processes,
		read: (pid) => megabytes[pid] ? { bytes: megabytes[pid][0] * MB, peakBytes: megabytes[pid][1] * MB } : null,
	};
}

function fakeLog() {
	return { info: vi.fn(), warn: vi.fn() };
}

describe("page memory sampler", () => {
	it("logs each WebKit process next to the counters its page reported", () => {
		const log = fakeLog();
		const sampler = createPageMemorySampler(
			fakeProbe([{ pid: 11, kind: "page" }, { pid: 12, kind: "gpu" }], { 11: [1536, 2703], 12: [287, 404] }), log,
		);
		sampler.recordCounters("client-a", counters(), 1_000);
		sampler.sample(31_000);
		expect(log.info).toHaveBeenCalledWith("sample", {
			processes: [{ kind: "page", pid: 11, mb: 1536, peakMb: 2703 }, { kind: "gpu", pid: 12, mb: 287, peakMb: 404 }],
			pages: [expect.objectContaining({
				reportAgeSec: 30, screen: "task", atlasPageMb: 3, nativeGlyphMb: 16, canvasMb: 22, imageMb: 60, dataUrlChars: 9 * MB,
			})],
		});
		expect(log.warn).not.toHaveBeenCalled();
	});

	// The page WebKit kills for its size is replaced by a fresh one; its last numbers are the evidence.
	it("reports a page process that went away with its last size and peak", () => {
		const log = fakeLog();
		const processes: WebKitProcess[] = [{ pid: 11, kind: "page" }];
		const sampler = createPageMemorySampler(fakeProbe(processes, { 11: [4504, 4600], 21: [300, 300] }), log);
		sampler.sample();
		processes.splice(0, 1, { pid: 21, kind: "page" });
		sampler.sample();
		expect(log.warn).toHaveBeenCalledWith("WebKit process gone", { kind: "page", pid: 11, lastMb: 4504, peakMb: 4600 });
	});

	it("does not call a still-listed process gone when one read fails", () => {
		const log = fakeLog();
		const megabytes: Record<number, [number, number]> = { 11: [900, 900] };
		const sampler = createPageMemorySampler(fakeProbe([{ pid: 11, kind: "page" }], megabytes), log);
		sampler.sample();
		delete megabytes[11];
		sampler.sample();
		megabytes[11] = [950, 950];
		sampler.sample();
		expect(log.warn).not.toHaveBeenCalled();
		expect(log.info.mock.calls[1][1].processes).toEqual([]);
	});

	it("evicts the stalest client past the cap, not the first one registered", () => {
		const log = fakeLog();
		const sampler = createPageMemorySampler(fakeProbe([], {}), log);
		sampler.recordCounters("main", counters({ screen: "dashboard" }), 0);
		for (let i = 0; i < 15; i++) sampler.recordCounters(`window-${i}`, counters(), 1);
		sampler.recordCounters("main", counters({ screen: "dashboard" }), 2);
		sampler.recordCounters("window-new", counters(), 3);
		sampler.sample(3);
		const screens = log.info.mock.calls[0][1].pages.map((page: { screen: string }) => page.screen);
		expect(screens).toHaveLength(16);
		expect(screens).toContain("dashboard");
	});

	it("drops a page that stopped reporting", () => {
		const log = fakeLog();
		const sampler = createPageMemorySampler(fakeProbe([], {}), log);
		sampler.recordCounters("closed", counters(), 0);
		sampler.recordCounters("open", counters({ screen: "project" }), 4 * PAGE_MEMORY_INTERVAL_MS);
		sampler.sample(4 * PAGE_MEMORY_INTERVAL_MS);
		const [, extra] = log.info.mock.calls[0];
		expect(extra.pages).toHaveLength(1);
		expect(extra.pages[0].screen).toBe("project");
	});

	it.skipIf(process.platform !== "darwin" || !ffiAvailable)("reads this process's own footprint on macOS", async () => {
		const probe = await createMacProcessProbe();
		expect(probe).not.toBeNull();
		expect(probe!.read(process.pid)!.bytes).toBeGreaterThan(0);
	});
});

describe("page memory counters from the renderer", () => {
	// The log is meant to be pasted into a public issue: nothing but counts may survive.
	it("keeps only known counters and a screen-shaped name", () => {
		const clean = sanitizePageMemoryCounters({
			...counters(), title: "Fix the secret project", path: "/Users/someone/repo", screen: "/Users/someone",
			terminals: -3, canvases: Number.NaN, domNodes: 12.6,
		});
		expect(clean).not.toHaveProperty("title");
		expect(clean).not.toHaveProperty("path");
		expect(clean).toMatchObject({ screen: "", terminals: 0, canvases: 0, domNodes: 13, visible: true });
		expect(Object.keys(clean!).sort()).toEqual(Object.keys(counters()).sort());
	});

	it("rejects a non-object", () => {
		expect(sanitizePageMemoryCounters("task")).toBeNull();
		expect(sanitizePageMemoryCounters(null)).toBeNull();
	});
});
