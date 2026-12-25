import { describe, expect, it, vi } from "vitest";
import { createDeepLinkProvider } from "../terminal-deep-links";
import { DEEP_LINKS } from "../terminal-links/builtins";
import type { TerminalLinkEnv } from "../terminal-links/registry";
import type { CellLine } from "../terminal-file-links";

// Independent QA for owner/repo#N in terminal output: ranges, mixing, touch sheet, hover ref.
vi.mock("../rpc", () => ({ api: { request: { resolveTaskPrRef: vi.fn() } }, isElectrobun: false }));
vi.mock("../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

function makeCellLine(spec: string, cols: number, isWrapped = false): CellLine {
	const codes: number[] = [];
	for (const ch of spec) codes.push(ch.codePointAt(0)!);
	while (codes.length < cols) codes.push(0);
	return {
		isWrapped,
		length: cols,
		getCell: (x) => (x < codes.length ? { getCode: () => codes[x] } : undefined),
		translateToString: () => spec,
	} as CellLine;
}

function makeTerm(rows: Array<{ spec: string; cols: number; isWrapped?: boolean }>) {
	const lines = rows.map((row) => makeCellLine(row.spec, row.cols, row.isWrapped ?? false));
	return { buffer: { active: { getLine: (y: number) => lines[y], length: lines.length } }, rows: lines.length, cols: rows[0].cols } as never;
}

function linksOn(provider: ReturnType<typeof createDeepLinkProvider>, y: number) {
	let links: Array<{ text: string; range: { start: { x: number; y: number }; end: { x: number; y: number } } }> | undefined;
	provider.provideLinks(y, (result) => {
		links = result as never;
	});
	return (links ?? []).map((l) => [l.text, l.range.start.y, l.range.start.x, l.range.end.x]);
}

function deepLinks(rows: Array<{ spec: string; cols: number; isWrapped?: boolean }>) {
	const env = {
		term: makeTerm(rows),
		container: document.createElement("div"),
		taskId: "t1",
		projectId: "p1",
		t: () => ((key: string) => key) as never,
		osc8UriFor: () => undefined,
		requestUnderlineRedraw: vi.fn(),
	} as unknown as TerminalLinkEnv;
	return DEEP_LINKS.create(env);
}

describe("terminal: owner/repo#N ranges", () => {
	it("does not claim part of a plain URL whose query holds owner/repo#N", () => {
		// ghostty links the whole URL; a second link inside it would steal the click and the tap.
		const provider = createDeepLinkProvider({ term: makeTerm([{ spec: "open https://example.com/?ref=o/r#1", cols: 60 }]), onActivate: vi.fn() });
		expect(linksOn(provider, 0)).toEqual([]);
	});
});

describe("terminal: DEEP_LINKS touch sheet and hover ref", () => {
	it("opens the issue in a new tab when the sheet entry is chosen", async () => {
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		const inst = deepLinks([{ spec: "o/r#007", cols: 20 }]);
		inst.touchAt!(0, 2)!.open();
		await vi.waitFor(() => expect(open).toHaveBeenCalledWith("https://github.com/o/r/issues/7", "_blank", "noopener,noreferrer"));
		open.mockRestore();
	});
});
