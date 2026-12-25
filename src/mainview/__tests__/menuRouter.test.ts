import { harnessConversationKey } from "../../shared/harness-chats";
import { setTaskDockSeat } from "../task-panels/dock-store";
import { describe, expect, it, vi } from "vitest";
import { handleMenuAction } from "../menuRouter";
import { registerBoardViewCommandHandler, resetBoardViewCommandsForTests } from "../board-views/view-commands";
import type { AppState } from "../state";

const { moveTaskToStatus } = vi.hoisted(() => ({ moveTaskToStatus: vi.fn((_opts: unknown) => Promise.resolve(true)) }));
vi.mock("../utils/moveTaskToStatus", () => ({ moveTaskToStatus }));

// These palette actions only dispatch a window CustomEvent (App.tsx opens the
// palette) — they never touch state, dispatch, or locale, so a bare ctx is fine.
const ctx = {
	state: { route: { screen: "dashboard" } } as unknown as AppState,
	dispatch: vi.fn(),
	setLocale: vi.fn(),
	t: ((key: string) => key) as never,
};

describe("handleMenuAction — term-close-pane", () => {
	const taskCtx = {
		state: { route: { screen: "task", projectId: "p1", taskId: "task-42" } } as unknown as AppState,
		dispatch: vi.fn(),
		setLocale: vi.fn(),
		t: ((key: string) => key) as never,
	};

	it("opens the two-step pane picker for the current task", async () => {
		const listener = vi.fn();
		window.addEventListener("dev3:closePanePicker", listener);
		await handleMenuAction("term-close-pane", taskCtx);
		window.removeEventListener("dev3:closePanePicker", listener);
		expect(listener).toHaveBeenCalledTimes(1);
		expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({ taskId: "task-42" });
	});

	it("leaves the hidden tmux layout untouched while a chat has the workspace", async () => {
		const key = harnessConversationKey("task-42", "example");
		const owner = {};
		const listener = vi.fn();
		window.addEventListener("dev3:closePanePicker", listener);
		setTaskDockSeat(key, owner, null);
		try {
			await handleMenuAction("term-close-pane", taskCtx);
			expect(listener).not.toHaveBeenCalled();
		} finally {
			setTaskDockSeat(key, owner, undefined);
			window.removeEventListener("dev3:closePanePicker", listener);
		}
	});
});

describe("handleMenuAction — terminal moves from the menu", () => {
	const task = { id: "task-9", projectId: "p1", status: "in-progress" };
	const terminalCtx = {
		state: {
			route: { screen: "task", projectId: "p1", taskId: "task-9" },
			projects: [{ id: "p1", name: "demo" }],
			currentProjectTasks: [task],
		} as unknown as AppState,
		dispatch: vi.fn(),
		setLocale: vi.fn(),
		t: ((key: string) => key) as never,
	};

	it("routes Mark Completed / Mark Cancelled through the shared move helper, always confirming", async () => {
		moveTaskToStatus.mockClear();
		await handleMenuAction("task-mark-completed", terminalCtx);
		await handleMenuAction("task-mark-cancelled", terminalCtx);
		expect(moveTaskToStatus).toHaveBeenCalledTimes(2);
		expect(moveTaskToStatus.mock.calls[0][0]).toMatchObject({ newStatus: "completed", alwaysConfirm: true });
		expect(moveTaskToStatus.mock.calls[1][0]).toMatchObject({ newStatus: "cancelled", alwaysConfirm: true });
	});
});

// R1 (Seq 2003 review 2003-010): the native menu's task moves go through the same
// helper as the board, so a To Do start opens the launch dialog and a To Do move of
// a running task asks for the reset — neither is a bare moveTask RPC.
describe("handleMenuAction — task-move-* goes through moveTaskToStatus", () => {
	const task = { id: "t1", projectId: "p1", status: "todo" };
	const project = { id: "p1", name: "P" };
	const taskCtx = {
		state: {
			route: { screen: "task", projectId: "p1", taskId: "t1" },
			currentProjectTasks: [task],
			projects: [project],
		} as unknown as AppState,
		dispatch: vi.fn(),
		setLocale: vi.fn(),
		t: ((key: string) => key) as never,
	};

	it.each([
		["task-move-in-progress", "in-progress"],
		["task-move-todo", "todo"],
	] as const)("%s → moveTaskToStatus(%s)", async (action, newStatus) => {
		moveTaskToStatus.mockClear();
		await handleMenuAction(action, taskCtx);
		expect(moveTaskToStatus).toHaveBeenCalledWith(expect.objectContaining({ task, project, newStatus }));
	});
});

describe("handleMenuAction — board views", () => {
	const routeCtx = (route: unknown) => ({ ...ctx, dispatch: vi.fn(), state: { route, projects: [] } as unknown as AppState });

	it("opens the board first from a task, keeping the space, then picks the view", async () => {
		resetBoardViewCommandsForTests();
		const c = routeCtx({ screen: "task", projectId: "p1", spaceId: "s1", taskId: "t1" });
		await handleMenuAction("view-board:builtin:tree", c);
		expect(c.dispatch).toHaveBeenCalledWith({ type: "navigate", route: { screen: "project", projectId: "p1", spaceId: "s1" } });
		const handler = vi.fn(() => true);
		registerBoardViewCommandHandler(handler)();
		expect(handler).toHaveBeenCalledWith({ kind: "pick", viewId: "builtin:tree" }, true);
	});
});
