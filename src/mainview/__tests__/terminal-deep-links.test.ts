import { describe, expect, it, vi } from "vitest";
import { createDeepLinkProvider } from "../terminal-deep-links";
import type { CellLine } from "../terminal-file-links";

/** Same cell semantics as the file-path provider's fixture: one cell per char, 0 for blanks. */
function makeCellLine(spec: string, cols: number, isWrapped = false): CellLine {
	const codes: number[] = [];
	for (const ch of spec) codes.push(ch.codePointAt(0)!);
	while (codes.length < cols) codes.push(0);
	return {
		isWrapped,
		length: cols,
		getCell: (x) => (x < codes.length ? { getCode: () => codes[x] } : undefined),
	};
}

function makeTerm(rows: Array<{ spec: string; cols: number; isWrapped?: boolean }>) {
	const lines = rows.map((row) => makeCellLine(row.spec, row.cols, row.isWrapped ?? false));
	return { buffer: { active: { getLine: (y: number) => lines[y] } } } as never;
}

function linksOn(provider: ReturnType<typeof createDeepLinkProvider>, y: number) {
	let links: Array<{ text: string; range: { start: { x: number }; end: { x: number } }; activate(e: MouseEvent): void }> | undefined;
	provider.provideLinks(y, (result) => {
		links = result as never;
	});
	return links;
}

const TASK_URL = "dev3://task/a21540d6-4890-426f-81c1-41cfc460715e";

describe("createDeepLinkProvider", () => {
	it("linkifies <seq:N> and <pr:N> references, and the bare seq:N markdown leaves behind", () => {
		const provider = createDeepLinkProvider({
			term: makeTerm([{ spec: "ask <seq:12> about <pr:7>, then seq:9", cols: 80 }]),
			onActivate: vi.fn(),
		});
		const links = linksOn(provider, 0)!;
		expect(links.map((l) => [l.text, l.range.start.x, l.range.end.x])).toEqual([
			["<seq:12>", 4, 11],
			["<pr:7>", 19, 24],
			["seq:9", 32, 36],
		]);
	});

	it("linkifies an owner/repo#N mention, also when it wraps", () => {
		const onActivate = vi.fn();
		const provider = createDeepLinkProvider({
			term: makeTerm([{ spec: "fixed in h0x91b/dev-", cols: 20 }, { spec: "3.0#2451 today", cols: 20, isWrapped: true }]),
			onActivate,
		});
		const links = linksOn(provider, 0)!;
		expect(links.map((l) => [l.text, l.range.start.x, l.range.end.x])).toEqual([
			["h0x91b/dev-3.0#2451", 9, 19],
			["h0x91b/dev-3.0#2451", 0, 7],
		]);
		links[0].activate({ metaKey: true } as MouseEvent);
		expect(onActivate).toHaveBeenCalledWith("h0x91b/dev-3.0#2451", expect.anything());
	});

	it("linkifies a cross-project path token, bracketed or bare", () => {
		const provider = createDeepLinkProvider({
			term: makeTerm([{ spec: "see <path:a1c9fe4e/todo/x.md> and path:a1c9fe4e/src/a.ts:3.", cols: 80 }]),
			onActivate: vi.fn(),
		});
		expect(linksOn(provider, 0)!.map((l) => [l.text, l.range.start.x, l.range.end.x])).toEqual([
			["<path:a1c9fe4e/todo/x.md>", 4, 28],
			["path:a1c9fe4e/src/a.ts:3", 34, 57],
		]);
	});

	it("leaves the legacy #N form alone", () => {
		const provider = createDeepLinkProvider({
			term: makeTerm([{ spec: "see #115 and task 115", cols: 80 }]),
			onActivate: vi.fn(),
		});
		expect(linksOn(provider, 0)).toBeUndefined();
	});

	it("linkifies a bare task link and covers exactly its columns", () => {
		const provider = createDeepLinkProvider({
			term: makeTerm([{ spec: `see ${TASK_URL} now`, cols: 80 }]),
			onActivate: vi.fn(),
		});
		const links = linksOn(provider, 0);
		expect(links).toHaveLength(1);
		expect(links![0].text).toBe(TASK_URL);
		expect(links![0].range.start.x).toBe(4);
		expect(links![0].range.end.x).toBe(4 + TASK_URL.length - 1);
	});

	it("activates only with Cmd/Ctrl held", () => {
		const onActivate = vi.fn();
		const provider = createDeepLinkProvider({
			term: makeTerm([{ spec: TASK_URL, cols: 60 }]),
			onActivate,
		});
		const links = linksOn(provider, 0)!;
		links[0].activate({ ctrlKey: false, metaKey: false } as MouseEvent);
		expect(onActivate).not.toHaveBeenCalled();
		links[0].activate({ ctrlKey: false, metaKey: true } as MouseEvent);
		expect(onActivate).toHaveBeenCalledWith(TASK_URL, expect.anything());
	});

	it("activates the ref under the cursor, not the ILink it was handed", () => {
		// ghostty-web caches links by hyperlink id; Claude Code's `<seq:…>` OSC 8
		// links share one, so a click on row 1 can arrive with row 0's ILink.
		const onActivate = vi.fn();
		const provider = createDeepLinkProvider({
			term: makeTerm([
				{ spec: "proxy seq:8f2351b7/31", cols: 40 },
				{ spec: "ui    seq:c9903992/2", cols: 40 },
			]),
			cellFromEvent: () => ({ y: 1, x: 8 }),
			onActivate,
		});
		const links = linksOn(provider, 0)!;
		expect(links[0].text).toBe("seq:8f2351b7/31");
		links[0].activate({ ctrlKey: false, metaKey: true } as MouseEvent);
		expect(onActivate).toHaveBeenCalledWith("seq:c9903992/2", expect.anything());
	});

	it("keeps its own URI when the click cell resolves to no link", () => {
		const onActivate = vi.fn();
		const provider = createDeepLinkProvider({
			term: makeTerm([{ spec: "see seq:4", cols: 20 }]),
			cellFromEvent: () => ({ y: 0, x: 0 }),
			onActivate,
		});
		linksOn(provider, 0)![0].activate({ ctrlKey: false, metaKey: true } as MouseEvent);
		expect(onActivate).toHaveBeenCalledWith("seq:4", expect.anything());
	});

	it("linkAt returns the deep link under a cell, nothing beside it", () => {
		const provider = createDeepLinkProvider({
			term: makeTerm([{ spec: `see ${TASK_URL} now`, cols: 80 }]),
			onActivate: vi.fn(),
		});
		expect(provider.linkAt(0, 4)).toBe(TASK_URL);
		expect(provider.linkAt(0, 4 + TASK_URL.length - 1)).toBe(TASK_URL);
		expect(provider.linkAt(0, 3)).toBeUndefined();
		expect(provider.linkAt(0, 4 + TASK_URL.length)).toBeUndefined();
	});

	it("stitches a link wrapped across two rows into one target", () => {
		const provider = createDeepLinkProvider({
			term: makeTerm([
				{ spec: "dev3://task/a21540d6", cols: 20 },
				{ spec: "-4890-426f-81c1-41cf", cols: 20, isWrapped: true },
				{ spec: "c460715e", cols: 20, isWrapped: true },
			]),
			onActivate: vi.fn(),
		});
		// One ILink per row the link covers, all pointing at the whole URL.
		const links = linksOn(provider, 0)!;
		expect(links.map((l) => l.text)).toEqual([TASK_URL, TASK_URL, TASK_URL]);
	});

	it("ignores an unknown kind and any other scheme", () => {
		const provider = createDeepLinkProvider({
			term: makeTerm([{ spec: "dev3://bogus/x https://example.com file:///tmp/a.ts", cols: 80 }]),
			onActivate: vi.fn(),
		});
		expect(linksOn(provider, 0)).toBeUndefined();
	});

	it("linksForRows dedupes the ranges a wrapped link contributes per row", () => {
		const provider = createDeepLinkProvider({
			term: makeTerm([
				{ spec: "dev3://task/abcdefgh", cols: 20 },
				{ spec: "ijkl", cols: 20, isWrapped: true },
			]),
			onActivate: vi.fn(),
		});
		const ranges = provider.linksForRows([0, 1]);
		expect(ranges.map((r) => [r.start.y, r.start.x, r.end.x])).toEqual([
			[0, 0, 19],
			[1, 0, 3],
		]);
	});
});
