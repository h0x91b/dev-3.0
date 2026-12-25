import { act, renderHook } from "@testing-library/react";
import { _resetMixedOrderStore, commitMixedOrder, useMixedPending } from "../mixed-order-store";
import type { SpacesFile } from "../../shared/types";

vi.mock("../rpc", () => ({
	api: { request: { reorderMixedOrder: vi.fn() } },
}));
vi.mock("../toast", () => ({ toast: { error: vi.fn() } }));

import { api } from "../rpc";
import { toast } from "../toast";

const write = vi.mocked(api.request.reorderMixedOrder);
const file = (mixedOrder?: string[]): SpacesFile => ({ version: 1, spaces: [], order: [], ...(mixedOrder ? { mixedOrder } : {}) });

/** One write the test settles by hand, in any order. */
function deferred() {
	let resolve!: (value: SpacesFile) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<SpacesFile>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

async function flush() {
	await act(async () => {
		await Promise.resolve();
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	_resetMixedOrderStore();
});

describe("mixed order store", () => {
	it("runs one write at a time and coalesces moves made meanwhile into one follow-up", async () => {
		const first = deferred();
		const second = deferred();
		write.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
		const { result } = renderHook(() => useMixedPending());
		act(() => commitMixedOrder(["b", "a", "c"]));
		act(() => commitMixedOrder(["b", "c", "a"]));
		act(() => commitMixedOrder(["c", "b", "a"]));
		expect(write).toHaveBeenCalledTimes(1);
		await act(async () => first.resolve(file()));
		await flush();
		// The newest order goes out next; the middle one never does.
		expect(write).toHaveBeenCalledTimes(2);
		expect(write).toHaveBeenLastCalledWith({ ids: ["c", "b", "a"] });
		expect(result.current).toEqual(["c", "b", "a"]);
		await act(async () => second.resolve(file(["c", "b", "a"])));
		expect(result.current).toBeNull();
	});

	it("reverts to the stored order, drops queued moves and toasts when a write fails", async () => {
		const first = deferred();
		write.mockReturnValueOnce(first.promise);
		const { result } = renderHook(() => useMixedPending());
		act(() => commitMixedOrder(["b", "a", "c"]));
		act(() => commitMixedOrder(["b", "c", "a"]));
		await act(async () => first.reject(new Error("boom")));
		expect(result.current).toBeNull();
		expect(write).toHaveBeenCalledTimes(1);
		expect(toast.error).toHaveBeenCalledTimes(1);
	});
});

