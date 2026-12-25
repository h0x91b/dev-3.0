import { describe, expect, it, vi } from "vitest";
import { createFilePathLinkProvider, getLogicalLines, mapRangeToBuffer, type CellLine } from "../terminal-file-links";
import type { ResolvedTerminalPath } from "../../shared/types";
import { findPathCandidates } from "../../shared/path-candidates";

describe("findPathCandidates", () => {
	it("keeps :line:col in raw, strips it from cleanPath, and parses the line", () => {
		const found = findPathCandidates("error at src/foo.ts:12:5 in build");
		expect(found).toHaveLength(1);
		expect(found[0].raw).toBe("src/foo.ts:12:5");
		expect(found[0].cleanPath).toBe("src/foo.ts");
		expect(found[0].line).toBe(12);
		expect(found[0].end).toBe(found[0].start + "src/foo.ts:12:5".length - 1);
	});

	it("does not match inside URLs", () => {
		const found = findPathCandidates("open https://foo.com/bar/baz.html now");
		expect(found.filter((c) => c.cleanPath.includes("foo.com"))).toHaveLength(0);
	});
});

/**
 * Real ghostty cell semantics: a row is exactly `cols` cells; unwritten cells
 * have codepoint 0. `spec` maps each character to one cell; "␀" marks an
 * explicit codepoint-0 gap and astral chars occupy TWO cells (glyph + spacer 0).
 */
function makeCellLine(spec: string, cols: number, isWrapped = false): CellLine {
	const codes: number[] = [];
	for (const ch of spec) {
		const code = ch === "␀" ? 0 : ch.codePointAt(0)!;
		codes.push(code);
		if (code > 0xffff) codes.push(0); // wide-char spacer cell
	}
	while (codes.length < cols) codes.push(0);
	return {
		isWrapped,
		length: cols,
		getCell: (x) => (x < codes.length ? { getCode: () => codes[x] } : undefined),
	};
}

function fakeBuffer(rows: Array<{ spec: string; cols: number; isWrapped?: boolean }>) {
	const lines = rows.map((row) => makeCellLine(row.spec, row.cols, row.isWrapped ?? false));
	return (y: number) => lines[y];
}

describe("getLogicalLines", () => {
	it("stitches wrapped rows and maps offsets to exact cells", () => {
		// A path soft-wrapped across two 20-col rows.
		const getLine = fakeBuffer([
			{ spec: "saved kb-playbook-dr", cols: 20 },
			{ spec: "afts/waf.md ok", cols: 20, isWrapped: true },
		]);
		const [logical] = getLogicalLines(getLine, 1);
		expect(logical?.text.startsWith("saved kb-playbook-drafts/waf.md ok")).toBe(true);
		expect(logical?.rows.map((r) => r.offset)).toEqual([0, 20]);

		const candidates = findPathCandidates(logical!.text);
		expect(candidates[0].cleanPath).toBe("kb-playbook-drafts/waf.md");
		// One segment per row, so hit-testing and underlines stay column-exact.
		expect(mapRangeToBuffer(logical!.rows, candidates[0].start, candidates[0].end)).toEqual([
			{ start: { x: 6, y: 0 }, end: { x: 19, y: 0 } },
			{ start: { x: 0, y: 1 }, end: { x: 10, y: 1 } },
		]);
	});

	it("keeps each tmux pane in its own band and stitches inside it", () => {
		// 41 cols: left pane 0-19, border at 20, right pane 21-40.
		const gap = (n: number) => "␀".repeat(n);
		const getLine = fakeBuffer([
			{ spec: `left a/one.ts here${gap(2)}│right /tmp/deep/dirs`, cols: 41 },
			{ spec: `left tail${gap(11)}│/notes.md done`, cols: 41 },
		]);
		const lines = getLogicalLines(getLine, 0);
		expect(lines).toHaveLength(2);
		expect(lines[0].rows).toHaveLength(1); // left pane row does not fill its band
		expect(lines[1].text).toBe("right /tmp/deep/dirs/notes.md done      ");
		const [candidate] = findPathCandidates(lines[1].text);
		expect(candidate.cleanPath).toBe("/tmp/deep/dirs/notes.md");
		expect(mapRangeToBuffer(lines[1].rows, candidate.start, candidate.end)).toEqual([
			{ start: { x: 27, y: 0 }, end: { x: 40, y: 0 } },
			{ start: { x: 21, y: 1 }, end: { x: 29, y: 1 } },
		]);
	});
});

function makeTerm(rows: Array<{ spec: string; cols: number; isWrapped?: boolean }>) {
	const getLine = fakeBuffer(rows);
	return { buffer: { active: { getLine } } } as never;
}

async function settle() {
	// Background resolve flushes on a 16ms timer.
	await new Promise((resolve) => setTimeout(resolve, 40));
}

describe("createFilePathLinkProvider", () => {
	it("activates only with Cmd/Ctrl held and passes the resolved target + line", async () => {
		const onActivate = vi.fn();
		const target: ResolvedTerminalPath = { path: "/wt/a/b.md", kind: "file" };
		const provider = createFilePathLinkProvider({
			term: makeTerm([{ spec: "open a/b.md:7 now", cols: 30 }]),
			resolvePaths: async () => ({ "a/b.md": target }),
			onActivate,
		});
		provider.provideLinks(0, () => {});
		await settle();
		let links: Array<{ activate(e: MouseEvent): void }> | undefined;
		provider.provideLinks(0, (result) => {
			links = result as never;
		});
		links![0].activate({ ctrlKey: false, metaKey: false } as MouseEvent);
		expect(onActivate).not.toHaveBeenCalled();
		links![0].activate({ ctrlKey: false, metaKey: true } as MouseEvent);
		expect(onActivate).toHaveBeenCalledWith(target, expect.anything(), 7);
		provider.dispose();
	});

	it("keeps each row's own link when a wrong stitch would swallow both", async () => {
		// Two full-width rows that are NOT one wrapped path: the merged token
		// resolves to nothing, so both real paths must still surface per row.
		const resolvePaths = vi.fn(async (paths: string[]) => {
			const out: Record<string, ResolvedTerminalPath | null> = {};
			for (const p of paths) {
				out[p] = p === "src/alpha.ts" || p === "src/omega.ts" ? { path: `/wt/${p}`, kind: "file" } : null;
			}
			return out;
		});
		const provider = createFilePathLinkProvider({
			term: makeTerm([
				{ spec: "run src/alpha.ts", cols: 16 },
				{ spec: "run src/omega.ts", cols: 16 },
			]),
			resolvePaths,
			onActivate: vi.fn(),
		});
		provider.linksForRows([0, 1]);
		await settle();
		const ranges = provider.linksForRows([0, 1]);
		expect(ranges.map((r) => `${r.start.y}:${r.start.x}-${r.end.x}`).sort()).toEqual(["0:4-15", "1:4-15"]);
		provider.dispose();
	});
});
