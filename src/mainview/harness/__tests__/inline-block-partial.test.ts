import { act, renderHook } from "@testing-library/react";
import { completedPrefixEnd, useStreamingBlock } from "../inline-blocks/partial";
import { MAX_BLOCK_SOURCE_CHARS, type BlockNode } from "../inline-blocks/sanitize";

const closed = (source: string) => source.slice(0, completedPrefixEnd(source));
const text = (nodes: BlockNode[]): string => nodes.map((n) => (n.kind === "text" ? n.text : n.kind === "element" ? text(n.children) : "")).join("");

describe("completedPrefixEnd", () => {
	it.each([
		["<div>a</div><di", "<div>a</div>"],
		["<div>a</div>te", "<div>a</div>"],
		["<p>one</p><p>tw", "<p>one</p>"],
		["<p>one<p>two", "<p>one"],
		["<h2>T</h2>\n<ul><li>a</li><li>b", "<h2>T</h2>\n<ul><li>a</li>"],
		["Intro <div>x</div>\n<table><tr><td>x", "Intro <div>x</div>"],
		["<div>a</div>", "<div>a</div>"],
		['<media src="a.png" />', '<media src="a.png" />'],
		['<media src="a.png" /><media src="b.p', '<media src="a.png" />'],
		['<div><media src="a.png" /><p>half', '<div><media src="a.png" />'],
	])("keeps the closed top-level nodes of %j", (source, expected) => {
		expect(closed(source)).toBe(expected);
	});

	it.each([
		['<div class="card stack"><h2>T</h2><p>one</p><p>tw', '<div class="card stack"><h2>T</h2><p>one</p>'],
		['<div class="stack"><div class="card"><p>a</p><p>b', '<div class="stack"><div class="card"><p>a</p>'],
		["<ul><li>a</li><li>b", "<ul><li>a</li>"],
		["<details><summary>S</summary><p>a</p><p>b", "<details><summary>S</summary><p>a</p>"],
		["<h2>T</h2><section><p>a</p><p>b", "<h2>T</h2><section><p>a</p>"],
	])("keeps the closed children of a still-open last container: %j", (source, expected) => {
		expect(closed(source)).toBe(expected);
	});

	it.each([
		["<div>a</div"],
		["still typing"],
		[""],
		['<div class="stack"><p>a <b>bo'],
		["<table><tr><td>a</td></tr><tr><td>b"],
		["<p>one <b>two</b> thr"],
		["<ul><li><p>a</p><p>b"],
		["<div><div><div><div><p>a</p><p>b"],
	])("keeps nothing of an open table, paragraph, list item, or a container nested past three levels: %j", (source) => {
		expect(completedPrefixEnd(source)).toBe(0);
	});

	it.each([
		['<div class="group">\n  <div class="card"><p>a</p></div>\n  <div class="card">\n    <div class="eyebrow">Opt', '<div class="group">\n  <div class="card"><p>a</p></div>'],
		['<div class="card">\n  <h3>T', ""],
		["<div>a</div>\n  ", "<div>a</div>"],
	])("never draws a container whose only closed content is indentation: %j", (source, expected) => {
		expect(closed(source)).toBe(expected);
	});

	it("never moves back when a formatting element is left open across a closed paragraph", () => {
		expect(closed("<p><b>x</p>")).toBe("<p><b>x</p>");
		expect(closed("<p><b>x</p>y")).toBe("<p><b>x</p>");
	});

	it.each([
		["<p>a</p><table>abc", "<p>a</p>"],
		["<p>a</p><table><tr><td>x</td></tr>junk<tr><td>y", "<p>a</p>"],
	])("never jumps past an open table because of stray text the parser moved before it: %j", (source, expected) => {
		expect(closed(source)).toBe(expected);
	});
});

describe("useStreamingBlock", () => {
	afterEach(() => vi.useRealTimers());

	it("draws only closed elements, sanitized, and nothing once the fence closed", () => {
		const { result, rerender } = renderHook(({ source }: { source: string | null }) => useStreamingBlock(source), {
			initialProps: { source: '<div onclick="x()">ok<script>alert(1)</script></div><p>half' as string | null },
		});
		expect(result.current?.nodes).toEqual([{ kind: "element", tag: "div", attrs: {}, children: [{ kind: "text", text: "ok" }] }]);
		expect(result.current?.stripped).toBe(2);
		rerender({ source: null });
		expect(result.current).toBeNull();
	});

	it("draws nothing before the first element closes, or once the stream is past the size cap", () => {
		vi.useFakeTimers();
		const { result, rerender } = renderHook(({ source }: { source: string }) => useStreamingBlock(source), { initialProps: { source: "<div>half" } });
		expect(result.current).toBeNull();
		rerender({ source: `<p>x</p>${"y".repeat(MAX_BLOCK_SOURCE_CHARS)}` });
		act(() => void vi.advanceTimersByTime(200));
		expect(result.current).toBeNull();
	});

	it("never takes back what it drew while the stream only appends", () => {
		const { result, rerender } = renderHook(({ source }: { source: string }) => useStreamingBlock(source), { initialProps: { source: "<p>a</p><p><b>x</p>" } });
		expect(text(result.current!.nodes)).toBe("ax");
		for (const more of ["y", "y z", "y z</b>", "y z</b><p>c"]) {
			rerender({ source: `<p>a</p><p><b>x</p>${more}` });
			expect(text(result.current!.nodes)).toMatch(/^ax/);
		}
	});

	it("draws a single open wrapper's closed children, keeping the wrapper as the one top-level node", () => {
		const { result, rerender } = renderHook(({ source }: { source: string }) => useStreamingBlock(source), {
			initialProps: { source: '<div class="card stack"><h2>Release</h2><p>one</p><p>tw' },
		});
		expect(result.current?.nodes).toHaveLength(1);
		expect(text(result.current!.nodes)).toBe("Releaseone");
		rerender({ source: '<div class="card stack"><h2>Release</h2><p>one</p><p>two</p><p>th' });
		expect(result.current?.nodes).toHaveLength(1);
		expect(text(result.current!.nodes)).toBe("Releaseonetwo");
	});

	it("draws each card of a streaming group once it closes, inside the one group, never half a paragraph", () => {
		const card = (n: number) => `<div class="card"><h3>Option ${n}</h3><p>Body ${n}.</p></div>`;
		const { result, rerender } = renderHook(({ source }: { source: string }) => useStreamingBlock(source), {
			initialProps: { source: `<div class="group">${card(1)}<div class="card"><h3>Option 2</h3><p>Bo` },
		});
		const group = () => result.current!.nodes[0] as Extract<BlockNode, { kind: "element" }>;
		expect(result.current?.nodes).toHaveLength(1);
		expect(group().attrs.className).toBe("group");
		expect(text(group().children)).toBe("Option 1Body 1.Option 2");
		rerender({ source: `<div class="group">${card(1)}${card(2)}<div class="card"><h3>Opt` });
		expect(group().children).toHaveLength(2);
		expect(text(group().children)).toBe("Option 1Body 1.Option 2Body 2.");
		rerender({ source: `<div class="group">${card(1)}${card(2)}${card(3)}</div>\n<p>Aft` });
		expect(group().children).toHaveLength(3);
		expect(text(result.current!.nodes).trim()).toBe("Option 1Body 1.Option 2Body 2.Option 3Body 3.");
	});

	it("draws a pair's first card already inside `group pair`, so the layout is known before the second arrives", () => {
		const { result } = renderHook(() => useStreamingBlock('<div class="group pair">\n  <div class="card"><h3>For</h3><p>a</p></div>\n  <div class="card">\n    <h3>Aga'));
		const group = result.current!.nodes[0] as Extract<BlockNode, { kind: "element" }>;
		expect(group.attrs.className).toBe("group pair");
		expect(text(group.children).trim()).toBe("Fora");
	});

	it("re-parses a long stream at most every 200 ms, always ending on the latest chunk", () => {
		vi.useFakeTimers();
		const row = (n: number) => `<p>row ${n} ${"z".repeat(60)}</p>`;
		let source = Array.from({ length: 80 }, (_, n) => row(n)).join("");
		expect(source.length).toBeGreaterThan(4 * 1024);
		const { result, rerender } = renderHook(({ source }: { source: string }) => useStreamingBlock(source), { initialProps: { source } });
		expect(result.current).toBeNull();
		act(() => void vi.advanceTimersByTime(200));
		expect(result.current?.nodes).toHaveLength(80);

		source += row(80);
		rerender({ source });
		source += row(81);
		rerender({ source });
		act(() => void vi.advanceTimersByTime(150));
		expect(result.current?.nodes).toHaveLength(80);
		act(() => void vi.advanceTimersByTime(50));
		expect(result.current?.nodes).toHaveLength(82);
		expect(text(result.current!.nodes)).toContain("row 81");
	});
});
