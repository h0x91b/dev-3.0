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
});
