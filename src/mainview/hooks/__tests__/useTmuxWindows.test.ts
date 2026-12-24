import { act, renderHook } from "@testing-library/react";
import type { TmuxWindowEntry } from "../../../shared/types";
import { _resetPaneStateBus, runPaneAction } from "../../pane-state-bus";
import { api } from "../../rpc";
import { useTmuxWindows } from "../useTmuxWindows";

vi.mock("../../rpc", () => ({
	api: { request: { tmuxWindowNavigate: vi.fn(), taskPaneAction: vi.fn() } },
	isElectrobun: false,
}));

const entry = (sideBySide: boolean): TmuxWindowEntry => ({
	windowId: "@1", index: 0, label: "", active: true, home: true, paneIds: [], panes: 1, sideBySide, activity: 0, bell: false,
});

/** Each read waits until the test answers it. */
let pending: ((sideBySide: boolean) => void)[] = [];
const reads = () => vi.mocked(api.request.tmuxWindowNavigate).mock.calls.length;
const answer = (index: number, sideBySide: boolean) => act(async () => { pending[index]({ windows: [entry(sideBySide)] } as never); });
const split = () => act(async () => { await runPaneAction("t1", { kind: "splitH" }); });

beforeEach(() => {
	vi.clearAllMocks();
	_resetPaneStateBus();
	pending = [];
	vi.mocked(api.request.tmuxWindowNavigate).mockImplementation(() => new Promise((resolve) => { pending.push(resolve as never); }));
	vi.mocked(api.request.taskPaneAction).mockResolvedValue({} as never);
});

describe("useTmuxWindows after a pane action", () => {
	it("reads the windows again at once", async () => {
		const { result } = renderHook(() => useTmuxWindows("t1"));
		await answer(0, false);
		await split();
		expect(reads()).toBe(2);
		await answer(1, true);
		expect(result.current.active?.sideBySide).toBe(true);
	});

	it("reads once more after the read that was in flight, however many actions landed", async () => {
		const { result } = renderHook(() => useTmuxWindows("t1"));
		await split();
		await split();
		expect(reads()).toBe(1);

		await answer(0, false);
		expect(reads()).toBe(2);
		await answer(1, true);
		expect(result.current.active?.sideBySide).toBe(true);
		expect(reads()).toBe(2);
	});

	it("keeps the repeat across a switch between the chat and the terminal", async () => {
		const hook = renderHook(({ viewing }) => useTmuxWindows("t1", true, { viewing }), { initialProps: { viewing: true } });
		await split();
		hook.rerender({ viewing: false });
		expect(reads()).toBe(1);

		await answer(0, false);
		expect(reads()).toBe(2);
	});

	it.each([["unmount"], ["a task change"]])("drops the repeat on %s", async (how) => {
		const hook = renderHook(({ taskId }) => useTmuxWindows(taskId), { initialProps: { taskId: "t1" } });
		await split();
		if (how === "unmount") hook.unmount();
		else hook.rerender({ taskId: "t2" });
		const before = reads();
		await answer(0, false);
		expect(reads()).toBe(before);
	});
});
