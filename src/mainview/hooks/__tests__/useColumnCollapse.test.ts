import { renderHook, act } from "@testing-library/react";
import { useColumnCollapse } from "../useColumnCollapse";

beforeEach(() => {
	localStorage.clear();
});

describe("useColumnCollapse", () => {
	it("persists collapse state in localStorage", () => {
		const { result, unmount } = renderHook(() => useColumnCollapse("proj-1"));
		act(() => result.current.toggle("todo")); // collapse todo
		unmount();

		// Re-mount and check persisted state
		const { result: result2 } = renderHook(() => useColumnCollapse("proj-1"));
		expect(result2.current.isCollapsed("todo")).toBe(true); // persisted as collapsed
		expect(result2.current.isCollapsed("completed")).toBe(true); // still collapsed
	});

	it("per-project isolation", () => {
		const { result: r1 } = renderHook(() => useColumnCollapse("proj-1"));
		act(() => r1.current.toggle("todo")); // collapse in proj-1

		const { result: r2 } = renderHook(() => useColumnCollapse("proj-2"));
		expect(r2.current.isCollapsed("todo")).toBe(false); // proj-2 has defaults (expanded)
	});

	it("records user-collapse on default-collapsed columns and syncs sibling hooks", () => {
		const { result: board } = renderHook(() => useColumnCollapse("proj-1"));
		const { result: options } = renderHook(() => useColumnCollapse("proj-1"));
		expect(board.current.isCollapsed("cancelled")).toBe(true);
		expect(board.current.isUserCollapsed("cancelled")).toBe(false);

		act(() => options.current.setCollapsed("cancelled", true));
		expect(board.current.isUserCollapsed("cancelled")).toBe(true);

		act(() => options.current.setCollapsed("cancelled", false));
		expect(board.current.isCollapsed("cancelled")).toBe(false);
		expect(board.current.isUserCollapsed("cancelled")).toBe(false);

		act(() => {
			options.current.setCollapsed("todo", true);
			options.current.setCollapsed("in-progress", true);
		});
		expect(board.current.isCollapsed("todo")).toBe(true);
		expect(board.current.isCollapsed("in-progress")).toBe(true);
	});
});
