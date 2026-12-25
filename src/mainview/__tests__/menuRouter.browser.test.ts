import { describe, expect, it, vi, beforeEach } from "vitest";

const { getAppVersion, taskPaneAction } = vi.hoisted(() => ({
	getAppVersion: vi.fn(),
	taskPaneAction: vi.fn(() => Promise.resolve(undefined)),
}));

vi.mock("../rpc", () => ({
	isElectrobun: false,
	api: { request: { getAppVersion, taskPaneAction } },
}));

import { handleMenuAction } from "../menuRouter";
import type { AppState } from "../state";

function makeCtx() {
	return {
		state: { route: { screen: "dashboard" } } as unknown as AppState,
		dispatch: vi.fn(),
		setLocale: vi.fn(),
		t: ((key: string) => key) as never,
	};
}

beforeEach(() => {
	getAppVersion.mockReset();
	getAppVersion.mockResolvedValue({ version: "9.9.9", channel: "dev", buildChannel: "dev" });
});

describe("handleMenuAction — pane swap", () => {
	const taskCtx = {
		state: { route: { screen: "task", projectId: "p1", taskId: "task-42" } } as unknown as AppState,
		dispatch: vi.fn(),
		setLocale: vi.fn(),
		t: ((key: string) => key) as never,
	};

	it("sends swapStep for the focused task, in both directions", async () => {
		taskPaneAction.mockClear();
		await handleMenuAction("term-swap-next", taskCtx);
		await handleMenuAction("term-swap-prev", taskCtx);
		expect(taskPaneAction).toHaveBeenNthCalledWith(1, { taskId: "task-42", action: { kind: "swapStep", step: "next" } });
		expect(taskPaneAction).toHaveBeenNthCalledWith(2, { taskId: "task-42", action: { kind: "swapStep", step: "prev" } });
	});

	it("is a no-op with no task focused", async () => {
		taskPaneAction.mockClear();
		await handleMenuAction("term-swap-next", makeCtx());
		expect(taskPaneAction).not.toHaveBeenCalled();
	});
});
