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
		["<h2>T</h2>\n<ul><li>a</li><li>b", "<h2>T</h2>\n"],
		["Intro <div>x</div>\n<table><tr><td>x", "Intro <div>x</div>\n"],
		["<div>a</div>", "<div>a</div>"],
	])("keeps the closed top-level nodes of %j", (source, expected) => {
		expect(closed(source)).toBe(expected);
	});

	it.each([["<div>a</div"], ["<div><p>a</p>"], ["still typing"], [""]])("keeps nothing while the only top-level node is open: %j", (source) => {
		expect(completedPrefixEnd(source)).toBe(0);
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
