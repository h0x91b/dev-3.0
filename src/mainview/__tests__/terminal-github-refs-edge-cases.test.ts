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
	it("links a mention and a seq ref on the same line, each with its own exact range", () => {
		const provider = createDeepLinkProvider({ term: makeTerm([{ spec: "see <seq:12> and o/r#5 now", cols: 40 }]), onActivate: vi.fn() });
		expect(linksOn(provider, 0)).toEqual([
			["<seq:12>", 0, 4, 11],
			["o/r#5", 0, 17, 21],
		]);
	});

	it("links a mention that wraps onto a third row, from every row it touches", () => {
		const provider = createDeepLinkProvider({
			term: makeTerm([
				{ spec: "xxxxxxxx ab", cols: 11 },
				{ spec: "c/defghijkl", cols: 11, isWrapped: true },
				{ spec: "#42 tail", cols: 11, isWrapped: true },
			]),
			onActivate: vi.fn(),
		});
		const expected = [["abc/defghijkl#42", 0, 9, 10], ["abc/defghijkl#42", 1, 0, 10], ["abc/defghijkl#42", 2, 0, 2]];
		expect(linksOn(provider, 0)).toEqual(expected);
		expect(linksOn(provider, 2)).toEqual(expected);
		expect(provider.linkAt(1, 5)).toBe("abc/defghijkl#42");
	});

	it("does not link a path with a numeric anchor or a mention glued to a URL", () => {
		const provider = createDeepLinkProvider({ term: makeTerm([{ spec: "src/a/b#1 docs/guide.md#3 https://github.com/o/r#1", cols: 60 }]), onActivate: vi.fn() });
		expect(linksOn(provider, 0)).toEqual([]);
	});

	it("does not claim part of a plain URL whose query holds owner/repo#N", () => {
		// ghostty links the whole URL; a second link inside it would steal the click and the tap.
		const provider = createDeepLinkProvider({ term: makeTerm([{ spec: "open https://example.com/?ref=o/r#1", cols: 60 }]), onActivate: vi.fn() });
		expect(linksOn(provider, 0)).toEqual([]);
	});

	it("only activates on Cmd/Ctrl+click", () => {
		const onActivate = vi.fn();
		const provider = createDeepLinkProvider({ term: makeTerm([{ spec: "o/r#5", cols: 10 }]), onActivate });
		let links: Array<{ activate(e: MouseEvent): void }> = [];
		provider.provideLinks(0, (r) => { links = r as never; });
		links[0].activate({ metaKey: false, ctrlKey: false } as MouseEvent);
		expect(onActivate).not.toHaveBeenCalled();
		links[0].activate({ ctrlKey: true } as MouseEvent);
		expect(onActivate).toHaveBeenCalledWith("o/r#5", expect.anything());
	});
});

describe("terminal: DEEP_LINKS touch sheet and hover ref", () => {
	it("offers a mention as a web link with the https issues URL", () => {
		const inst = deepLinks([{ spec: "fixed h0x91b/dev-3.0#2451 ok", cols: 40 }]);
		const hit = inst.touchAt!(0, 10);
		expect(hit).toMatchObject({ kind: "web", target: "https://github.com/h0x91b/dev-3.0/issues/2451" });
	});

	it("opens the issue in a new tab when the sheet entry is chosen", async () => {
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		const inst = deepLinks([{ spec: "o/r#007", cols: 20 }]);
		inst.touchAt!(0, 2)!.open();
		await vi.waitFor(() => expect(open).toHaveBeenCalledWith("https://github.com/o/r/issues/7", "_blank", "noopener,noreferrer"));
		open.mockRestore();
	});

	it("keeps a seq ref as an app link next to a mention on the same row", () => {
		const inst = deepLinks([{ spec: "<seq:3> o/r#4", cols: 20 }]);
		expect(inst.touchAt!(0, 2)).toMatchObject({ kind: "app", target: "<seq:3>" });
		expect(inst.touchAt!(0, 9)).toMatchObject({ kind: "web", target: "https://github.com/o/r/issues/4" });
		expect(inst.touchAt!(0, 7)).toBeUndefined();
	});

	it("feeds the hover card both refs, and nothing for a dev3:// deep link", () => {
		const inst = deepLinks([{ spec: "<seq:3> o/r#4 dev3://task/abc", cols: 40 }]);
		expect(inst.refAt!(0, 1)).toBe("<seq:3>");
		expect(inst.refAt!(0, 10)).toBe("o/r#4");
		expect(inst.refAt!(0, 20)).toBeUndefined();
	});
});
