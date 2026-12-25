import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getBoardFilterState: vi.fn(),
			setBoardFilterState: vi.fn(async ({ state }) => state),
		},
	},
}));

import { api } from "../../rpc";
import { VISIBILITY_READ_TIMEOUT_MS, resetTaskVisibilityForTests, useTaskVisibility } from "../useTaskVisibility";
import type { TaskVisibility } from "../../../shared/board-filter-state";

const getState = vi.mocked(api.request.getBoardFilterState);
const setState = vi.mocked(api.request.setBoardFilterState);

beforeEach(() => {
	resetTaskVisibilityForTests();
	getState.mockReset();
	getState.mockResolvedValue({ visibility: "all" });
	setState.mockClear();
});

describe("useTaskVisibility", () => {
	it("keeps each board's visibility apart", async () => {
		getState.mockImplementation(async ({ board }) => ({ visibility: board.kind === "project" ? "active" : "all" }));
		const a = renderHook(() => useTaskVisibility({ kind: "project", id: "p1" }));
		const b = renderHook(() => useTaskVisibility({ kind: "space", id: "sp1" }));
		await waitFor(() => expect(a.result.current.visibility).toBe("active"));
		await waitFor(() => expect(b.result.current.ready).toBe(true));
		expect(b.result.current.visibility).toBe("all");
		act(() => b.result.current.setVisibility("active"));
		expect(a.result.current.visibility).toBe("active");
		await waitFor(() => expect(setState).toHaveBeenCalledTimes(1));
		expect(setState.mock.calls[0][0]).toEqual({ board: { kind: "space", id: "sp1" }, state: { visibility: "active" } });
	});

	it("lets a set during a pending read win over the read", async () => {
		let resolveRead!: (v: { visibility: TaskVisibility }) => void;
		getState.mockReturnValue(new Promise((r) => { resolveRead = r; }));
		const { result } = renderHook(() => useTaskVisibility({ kind: "project", id: "p1" }));
		act(() => result.current.setVisibility("all"));
		await act(async () => resolveRead({ visibility: "active" }));
		expect(result.current.visibility).toBe("all");
		expect(result.current.ready).toBe(true);
	});

	it("never lets a late read overwrite the user's own choice", async () => {
		vi.useFakeTimers();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			let resolveRead!: (v: { visibility: TaskVisibility }) => void;
			getState.mockReturnValue(new Promise((r) => { resolveRead = r; }));
			const { result } = renderHook(() => useTaskVisibility({ kind: "project", id: "p1" }));
			await act(async () => { await vi.advanceTimersByTimeAsync(VISIBILITY_READ_TIMEOUT_MS); });
			act(() => result.current.setVisibility("all"));
			await act(async () => resolveRead({ visibility: "active" }));
			expect(result.current.visibility).toBe("all");
		} finally {
			warn.mockRestore();
			vi.useRealTimers();
		}
	});
});
