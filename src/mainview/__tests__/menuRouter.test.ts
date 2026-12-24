import { harnessConversationKey } from "../../shared/harness-chats";
import { startAutoClock } from "../../../test-auto-clock";
import { setTaskDockSeat } from "../task-panels/dock-store";
import { describe, expect, it, vi } from "vitest";
import { BROWSER_HANDLED_ACTIONS, handleMenuAction } from "../menuRouter";
import { registerBoardViewCommandHandler, resetBoardViewCommandsForTests } from "../board-views/view-commands";
import { MENU_ACTIONS } from "../../shared/application-menu";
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

describe("handleMenuAction — palette openers", () => {
	it("dispatches menu:open-project-switch for open-project-switch", async () => {
		const listener = vi.fn();
		window.addEventListener("menu:open-project-switch", listener);
		await handleMenuAction("open-project-switch", ctx);
		window.removeEventListener("menu:open-project-switch", listener);
		expect(listener).toHaveBeenCalledTimes(1);
	});

	it("dispatches menu:open-command-palette for open-command-palette", async () => {
		const listener = vi.fn();
		window.addEventListener("menu:open-command-palette", listener);
		await handleMenuAction("open-command-palette", ctx);
		window.removeEventListener("menu:open-command-palette", listener);
		expect(listener).toHaveBeenCalledTimes(1);
	});
});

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

	it("is a no-op when no task is focused", async () => {
		const listener = vi.fn();
		window.addEventListener("dev3:closePanePicker", listener);
		await handleMenuAction("term-close-pane", ctx);
		window.removeEventListener("dev3:closePanePicker", listener);
		expect(listener).not.toHaveBeenCalled();
	});
});

describe("handleMenuAction — task-sound probes", () => {
	it("plays the client sound through the same call the board moves use", async () => {
		startAutoClock();
		const sounds = await import("../task-sounds");
		const spy = vi.spyOn(sounds, "playTaskCompletionSound").mockReturnValue(true);
		await handleMenuAction("debug-play-sound-completed", ctx);
		await handleMenuAction("debug-play-sound-cancelled", ctx);
		expect(spy.mock.calls).toEqual([["completed"], ["cancelled"]]);
		spy.mockRestore();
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

	it("is a no-op when no task is focused", async () => {
		moveTaskToStatus.mockClear();
		await handleMenuAction("task-mark-completed", ctx);
		expect(moveTaskToStatus).not.toHaveBeenCalled();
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
		["task-move-user-questions", "user-questions"],
		["task-move-todo", "todo"],
	] as const)("%s → moveTaskToStatus(%s)", async (action, newStatus) => {
		moveTaskToStatus.mockClear();
		await handleMenuAction(action, taskCtx);
		expect(moveTaskToStatus).toHaveBeenCalledWith(expect.objectContaining({ task, project, newStatus }));
	});
});

describe("handleMenuAction — view-toggle-file-explorer", () => {
	function routeCtx(route: unknown, kind: "git" | "virtual" = "git") {
		return {
			state: { route, projects: [{ id: "p1", kind }] } as unknown as AppState,
			dispatch: vi.fn(),
			setLocale: vi.fn(),
			t: ((key: string) => key) as never,
		};
	}

	it("on a board opens the Repo screen with the explorer shown", async () => {
		const { _resetFileExplorerPrefs, getFileExplorerPrefs } = await import("../file-explorer-prefs");
		localStorage.removeItem("dev3-file-explorer");
		_resetFileExplorerPrefs();
		const c = routeCtx({ screen: "project", projectId: "p1" });
		await handleMenuAction("view-toggle-file-explorer", c);
		expect(c.dispatch).toHaveBeenCalledWith({ type: "navigate", route: { screen: "project-terminal", projectId: "p1" } });
		expect(getFileExplorerPrefs().mode).toBe("pinned");
	});

	it("toggles in place beside a terminal, and does nothing where there is none", async () => {
		const { _resetFileExplorerPrefs, getFileExplorerPrefs } = await import("../file-explorer-prefs");
		localStorage.removeItem("dev3-file-explorer");
		_resetFileExplorerPrefs();
		const onRepo = routeCtx({ screen: "project-terminal", projectId: "p1" });
		await handleMenuAction("view-toggle-file-explorer", onRepo);
		expect(getFileExplorerPrefs().mode).toBe("pinned");
		expect(onRepo.dispatch).not.toHaveBeenCalled();

		for (const c of [
			routeCtx({ screen: "project", projectId: "p1" }, "virtual"),
			routeCtx({ screen: "project", projectId: "p1", spaceId: "s1" }),
			routeCtx({ screen: "dashboard" }),
		]) {
			await handleMenuAction("view-toggle-file-explorer", c);
			expect(c.dispatch).not.toHaveBeenCalled();
		}
		expect(getFileExplorerPrefs().mode).toBe("pinned");
	});
});

describe("handleMenuAction — board views", () => {
	const routeCtx = (route: unknown) => ({ ...ctx, dispatch: vi.fn(), state: { route, projects: [] } as unknown as AppState });

	it("switches the view in place on a board", async () => {
		resetBoardViewCommandsForTests();
		const handler = vi.fn(() => true);
		const off = registerBoardViewCommandHandler(handler);
		const c = routeCtx({ screen: "project", projectId: "p1" });
		await handleMenuAction("view-board:builtin:table", c);
		off();
		expect(c.dispatch).not.toHaveBeenCalled();
		expect(handler).toHaveBeenCalledWith({ kind: "pick", viewId: "builtin:table" }, false);
	});

	it("opens the board first from a task, keeping the space, then picks the view", async () => {
		resetBoardViewCommandsForTests();
		const c = routeCtx({ screen: "task", projectId: "p1", spaceId: "s1", taskId: "t1" });
		await handleMenuAction("view-board:builtin:tree", c);
		expect(c.dispatch).toHaveBeenCalledWith({ type: "navigate", route: { screen: "project", projectId: "p1", spaceId: "s1" } });
		const handler = vi.fn(() => true);
		registerBoardViewCommandHandler(handler)();
		expect(handler).toHaveBeenCalledWith({ kind: "pick", viewId: "builtin:tree" }, true);
	});

	it("does nothing off a project", async () => {
		resetBoardViewCommandsForTests();
		const c = routeCtx({ screen: "dashboard" });
		await handleMenuAction("view-board:builtin:table", c);
		expect(c.dispatch).not.toHaveBeenCalled();
	});

	it("Show Board keeps the space board", async () => {
		const c = routeCtx({ screen: "project", projectId: "p1", spaceId: "s1", activeTaskId: "t1" });
		await handleMenuAction("view-board", c);
		expect(c.dispatch).toHaveBeenCalledWith({ type: "navigate", route: { screen: "project", projectId: "p1", spaceId: "s1" } });
	});

	it("runs every built-in board-view menu item in the browser too", () => {
		for (const action of [MENU_ACTIONS.viewBoardKanban, MENU_ACTIONS.viewBoardTable, MENU_ACTIONS.viewBoardTree, MENU_ACTIONS.viewBoardAttention]) {
			expect(BROWSER_HANDLED_ACTIONS.has(action)).toBe(true);
		}
	});
});
