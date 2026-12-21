import { act, renderHook } from "@testing-library/react";
import {
	MAX_REMEMBERED_QUERY_LENGTH,
	forgetRememberedFiltersInMemoryForTests,
	rememberFilter,
	rememberedFilterStorageKey,
	useRememberedFilter,
} from "../useRememberedFilter";

const stored = (key: string) => localStorage.getItem(rememberedFilterStorageKey(key));
const store = (key: string, raw: string) => localStorage.setItem(rememberedFilterStorageKey(key), raw);

describe("useRememberedFilter", () => {
	it("restores each key's own filter after a reload", () => {
		const a = renderHook(() => useRememberedFilter("board:p1"));
		act(() => a.result.current[1]("priority:P0 login"));
		const b = renderHook(() => useRememberedFilter("board:p2"));
		act(() => b.result.current[1]("label:Bug"));
		a.unmount();
		b.unmount();

		forgetRememberedFiltersInMemoryForTests();
		expect(renderHook(() => useRememberedFilter("board:p1")).result.current[0]).toBe("priority:P0 login");
		expect(renderHook(() => useRememberedFilter("board:p2")).result.current[0]).toBe("label:Bug");
		expect(renderHook(() => useRememberedFilter("board:p3")).result.current[0]).toBe("");
	});

	it("forgets a cleared filter for good", () => {
		const { result } = renderHook(() => useRememberedFilter("active-tasks"));
		act(() => result.current[1]("agent:Codex"));
		expect(stored("active-tasks")).not.toBeNull();
		act(() => result.current[1](""));
		expect(stored("active-tasks")).toBeNull();
		forgetRememberedFiltersInMemoryForTests();
		expect(renderHook(() => useRememberedFilter("active-tasks")).result.current[0]).toBe("");
	});

	it("persists a preset set before navigating to a board", () => {
		rememberFilter("board:p1", "epic:Payments");
		forgetRememberedFiltersInMemoryForTests();
		expect(renderHook(() => useRememberedFilter("board:p1")).result.current[0]).toBe("epic:Payments");
	});

	it.each([
		["not JSON", "{oops"],
		["a bare string", JSON.stringify("label:Bug")],
		["an unknown version", JSON.stringify({ v: 99, q: "label:Bug" })],
		["a non-string query", JSON.stringify({ v: 1, q: { label: "Bug" } })],
		["null", "null"],
		["an oversized query", JSON.stringify({ v: 1, q: "x".repeat(MAX_REMEMBERED_QUERY_LENGTH + 1) })],
	])("falls back to no filter and drops the entry when storage holds %s", (_name, raw) => {
		store("board:p1", raw);
		expect(renderHook(() => useRememberedFilter("board:p1")).result.current[0]).toBe("");
		expect(stored("board:p1")).toBeNull();
	});

	it("drops tokens no task can match any more and keeps the rest", () => {
		store("board:p1", JSON.stringify({ v: 1, q: "is:retired login\n has:port label:\"\" fix:typo" }));
		expect(renderHook(() => useRememberedFilter("board:p1")).result.current[0]).toBe("login has:port fix:typo");
		expect(JSON.parse(stored("board:p1")!)).toEqual({ v: 1, q: "login has:port fix:typo" });
	});

	it("reconciles a restored filter once its data is ready, and saves the result", () => {
		store("board:p1", JSON.stringify({ v: 1, q: "label:Gone label:Bug" }));
		const reconcile = vi.fn((q: string) => q.replace("label:Gone", "").trim());
		const { result, rerender } = renderHook(({ fn }) => useRememberedFilter("board:p1", fn), {
			initialProps: { fn: null as ((q: string) => string) | null },
		});
		expect(result.current[0]).toBe("label:Gone label:Bug");

		rerender({ fn: reconcile });
		expect(result.current[0]).toBe("label:Bug");
		expect(JSON.parse(stored("board:p1")!)).toEqual({ v: 1, q: "label:Bug" });

		rerender({ fn: (q: string) => `${q} x` });
		expect(result.current[0]).toBe("label:Bug");
		expect(reconcile).toHaveBeenCalledTimes(1);
	});

	it("never reconciles a filter the user typed this run", () => {
		const reconcile = vi.fn(() => "");
		const { result } = renderHook(() => useRememberedFilter("board:p1", reconcile));
		act(() => result.current[1]("label:New"));
		expect(result.current[0]).toBe("label:New");
		expect(reconcile).not.toHaveBeenCalled();
	});

	it("keeps working in memory when storage throws", () => {
		const setItem = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
		try {
			const { result } = renderHook(() => useRememberedFilter("board:p1"));
			act(() => result.current[1]("label:Bug"));
			expect(result.current[0]).toBe("label:Bug");
		} finally {
			setItem.mockRestore();
		}
	});
});
