import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getBoardViewState: vi.fn(),
			setBoardViewState: vi.fn(async ({ state }) => state),
		},
	},
}));

import { api } from "../../rpc";
import { VIEW_STATE_READ_TIMEOUT_MS, resetBoardViewStateCacheForTests, useBoardViewState, useBoardViewStateReady } from "../useBoardViewState";
import { defaultBoardViewState, withViewType } from "../../../shared/board-view-state";
import { resetBoardUrlForTests } from "../../board-url";

const getState = vi.mocked(api.request.getBoardViewState);
const board = { kind: "project", id: "p1" } as const;
// The view handle plus the readiness the board gate uses.
const useBoth = (b: { kind: "project" | "space"; id: string }) => ({ ...useBoardViewState(b, "wide"), ready: useBoardViewStateReady(b) });
const table = withViewType(defaultBoardViewState(), "wide", "builtin:table");

beforeEach(() => {
	resetBoardViewStateCacheForTests();
	getState.mockReset();
	getState.mockResolvedValue(defaultBoardViewState());
});

afterEach(() => {
	vi.useRealTimers();
});

describe("useBoardViewState readiness", () => {
	it("is not ready until the saved state lands, then shows it", async () => {
		getState.mockResolvedValue(table);
		const { result } = renderHook(() => useBoth(board));
		expect(result.current.ready).toBe(false);
		await waitFor(() => expect(result.current.ready).toBe(true));
		expect(result.current.viewType).toBe("builtin:table");
	});

	it("a background re-read does not override a change the user made", async () => {
		getState.mockResolvedValue(table);
		const first = renderHook(() => useBoth(board));
		await waitFor(() => expect(first.result.current.ready).toBe(true));
		first.unmount();

		let resolveRead!: (v: typeof table) => void;
		getState.mockReturnValue(new Promise((r) => { resolveRead = r; }));
		const again = renderHook(() => useBoth(board));
		act(() => again.result.current.setViewType("builtin:tree"));
		await act(async () => resolveRead(withViewType(defaultBoardViewState(), "wide", "builtin:kanban")));
		expect(again.result.current.viewType).toBe("builtin:tree");
	});

	it("a read that starts while a save is in flight cannot revert the user's view", async () => {
		getState.mockResolvedValue(table);
		const first = renderHook(() => useBoth(board));
		await waitFor(() => expect(first.result.current.ready).toBe(true));
		let finishSave!: () => void;
		vi.mocked(api.request.setBoardViewState).mockImplementationOnce(({ state }) => new Promise((r) => { finishSave = () => r(state); }));
		act(() => first.result.current.setViewType("builtin:tree"));
		first.unmount();

		// The host read does not wait for the save, so it still returns the old file.
		getState.mockResolvedValue(table);
		const again = renderHook(() => useBoth(board));
		await waitFor(() => expect(getState).toHaveBeenCalledTimes(2));
		await act(async () => {});
		expect(again.result.current.viewType).toBe("builtin:tree");
		await act(async () => finishSave());
	});

	it("a timed-out read's late result cannot overwrite a newer read", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		let resolveOld!: (v: typeof table) => void;
		getState.mockReturnValueOnce(new Promise((r) => { resolveOld = r; }));
		const first = renderHook(() => useBoth(board));
		await act(async () => { await vi.advanceTimersByTimeAsync(VIEW_STATE_READ_TIMEOUT_MS); });
		first.unmount();

		getState.mockResolvedValue(withViewType(defaultBoardViewState(), "wide", "builtin:tree"));
		const again = renderHook(() => useBoth(board));
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });
		expect(again.result.current.viewType).toBe("builtin:tree");
		await act(async () => resolveOld(table));
		expect(again.result.current.viewType).toBe("builtin:tree");
		warn.mockRestore();
	});
});

describe("a view named in the window's URL", () => {
	const open = (search: string) => {
		window.history.replaceState(null, "", `/${search}`);
		resetBoardUrlForTests();
	};
	afterEach(() => open(""));

	it("applies to the named project only", async () => {
		open("?project=p1&view=demo%3Amain");
		getState.mockResolvedValue(table);
		const { result } = renderHook(() => useBoth({ kind: "project", id: "p2" }));
		await waitFor(() => expect(result.current.ready).toBe(true));
		expect(result.current.viewType).toBe("builtin:table");
	});
});
