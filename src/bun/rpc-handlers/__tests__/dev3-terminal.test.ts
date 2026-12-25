import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	find: vi.fn(),
	updateTaskWith: vi.fn(),
	tmuxSessionExists: vi.fn(async () => false),
	createSession: vi.fn(),
	hasSession: vi.fn(() => false),
	destroySessionAwaited: vi.fn(async () => {}),
	getProject: vi.fn(),
	getTask: vi.fn(),
	setEnvironment: vi.fn(async () => {}),
	newWindow: vi.fn(async () => ({ paneId: "%9", stderr: "" })),
	userShellEnv: vi.fn(async () => ({ DEV3_TASK_ID: "t1", CSV_LIMIT: "500" })),
	push: vi.fn(),
	createNative: vi.fn(async () => {}),
	nativeLayout: vi.fn(),
	nativeSplit: vi.fn(),
}));

vi.mock("../tmux-pty/task-state", () => ({ findTaskAcrossProjects: mocks.find }));
vi.mock("../../data", () => ({ updateTaskWith: mocks.updateTaskWith, getProject: mocks.getProject, getTask: mocks.getTask }));
vi.mock("../../pty-server", () => ({ tmuxSessionExists: mocks.tmuxSessionExists, createSession: mocks.createSession, hasSession: mocks.hasSession, destroySessionAwaited: mocks.destroySessionAwaited, createNativeTaskSession: mocks.createNative, isNativeSessionSettling: () => false }));
vi.mock("../../native-task-panes", () => ({ nativeShellLaunch: () => ({ executable: "/bin/sh", argv: [] }), nativeTaskPaneLayout: mocks.nativeLayout, splitNativeTaskPane: mocks.nativeSplit, nativeTaskPanesAlive: async () => !!(await mocks.nativeLayout()) }));
vi.mock("../../tmux", async (original) => ({ ...(await original<typeof import("../../tmux")>()), tmux: { setEnvironment: mocks.setEnvironment, newWindow: mocks.newWindow } }));
vi.mock("../../harness-task-env", () => ({ userShellEnv: mocks.userShellEnv }));
vi.mock("../../shell-env", () => ({ getUserShell: () => "/bin/zsh" }));
vi.mock("../../task-workspace-guard", () => ({ assertTaskWorkspacePresent: vi.fn() }));
vi.mock("../tmux-pty/dev-servers", () => ({ setTmuxSessionPortEnv: vi.fn() }));
vi.mock("../tmux-pty/task-launch", () => ({ waitForTaskTmuxSession: vi.fn() }));
vi.mock("../shared-pure", () => ({ getPushMessage: () => mocks.push, log: { info: vi.fn(), warn: vi.fn() } }));

import { assertCanOpenUserTerminal } from "../../dev3-task-terminal";
import { openTerminalBackend } from "../../task-terminal-backend";
import { attachDev3TerminalSession, forgetEndedDev3Terminal, openUserTerminal } from "../tmux-pty/dev3-terminal";

const project = { id: "p1" };
const joined = { paneId: "%5", main: false, agentCmd: "claude", sessionId: null };
const userTerminal = { backend: "tmux", openedAt: "2026-12-25T10:00:00.000Z" };
const dev3 = { id: "t1", agentId: "builtin-dev3", status: "review-by-user", primaryChatId: undefined, sessionState: { panes: [joined] } };

beforeEach(() => {
	vi.clearAllMocks();
	mocks.find.mockResolvedValue({ project, task: dev3 });
	mocks.tmuxSessionExists.mockResolvedValue(false);
	mocks.hasSession.mockReturnValue(false);
	mocks.getProject.mockResolvedValue(project);
	mocks.getTask.mockResolvedValue({ ...dev3, worktreePath: "/wt", sessionState: null });
	mocks.updateTaskWith.mockImplementation(async (_project: unknown, _id: string, mutate: (task: typeof dev3) => { updates: object; result: boolean }) => {
		const { updates, result } = mutate(dev3);
		return { task: { ...dev3, ...updates }, result };
	});
});

describe("a dev3 task whose terminal ended", () => {
	it("forgets its agents and nothing else: status, agent and primary stay, and the view hears it", async () => {
		await forgetEndedDev3Terminal("t1");
		const mutate = mocks.updateTaskWith.mock.calls[0][2];
		expect(mutate(dev3)).toEqual({ updates: { sessionState: { panes: [] } }, result: true });
		expect(mocks.push).toHaveBeenCalledWith("taskUpdated", { projectId: "p1", task: expect.objectContaining({ status: "review-by-user", agentId: "builtin-dev3", sessionState: { panes: [] } }) });
	});

	it("forgets the user's terminal with it, also when no agent was there", async () => {
		const shell = { ...dev3, sessionState: null, userTerminal };
		mocks.find.mockResolvedValue({ project, task: shell });
		await forgetEndedDev3Terminal("t1");
		expect(mocks.updateTaskWith.mock.calls[0][2](shell)).toEqual({ updates: { sessionState: { panes: [] }, userTerminal: null }, result: true });
	});

	it("keeps agents whose session still runs, and leaves ordinary tasks to their own lifecycle", async () => {
		mocks.tmuxSessionExists.mockResolvedValue(true);
		await forgetEndedDev3Terminal("t1");
		mocks.tmuxSessionExists.mockResolvedValue(false);
		mocks.find.mockResolvedValue({ project, task: { ...dev3, agentId: "builtin-claude" } });
		await forgetEndedDev3Terminal("t1");
		expect(mocks.updateTaskWith).not.toHaveBeenCalled();
		expect(mocks.push).not.toHaveBeenCalled();
	});
});

describe("reopening a dev3 task's terminal after the app restarted", () => {
	const task = { ...dev3, worktreePath: "/wt" } as never;

	it("reattaches to agents whose tmux session outlived the app, with a command that starts nothing new", async () => {
		mocks.tmuxSessionExists.mockResolvedValue(true);
		expect(await attachDev3TerminalSession(project as never, task)).toBe(true);
		expect(mocks.createSession).toHaveBeenCalledWith("t1", "p1", "/wt", "true", { DEV3_TASK_ID: "t1", DEV3_WORKTREE_ROOT: "/wt" }, "dev3");
	});

	it("reattaches to the user's own shell with no agent there, once for two views that ask together", async () => {
		mocks.tmuxSessionExists.mockResolvedValue(true);
		mocks.createSession.mockImplementationOnce(() => mocks.hasSession.mockReturnValue(true));
		const shell = { ...dev3, worktreePath: "/wt", sessionState: null, userTerminal } as never;
		expect(await Promise.all([attachDev3TerminalSession(project as never, shell), attachDev3TerminalSession(project as never, shell)])).toEqual([true, true]);
		expect(mocks.createSession).toHaveBeenCalledTimes(1);
	});

	it("opens nothing once the session is gone or no agent joined", async () => {
		expect(await attachDev3TerminalSession(project as never, task)).toBe(false);
		mocks.tmuxSessionExists.mockResolvedValue(true);
		expect(await attachDev3TerminalSession(project as never, { ...dev3, worktreePath: "/wt", sessionState: { panes: [] } } as never)).toBe(false);
		expect(mocks.createSession).not.toHaveBeenCalled();
	});
});

describe("the user's own terminal beside dev3 Agent", () => {
	const ids = { projectId: "p1", taskId: "t1" };
	const recorded = () => mocks.updateTaskWith.mock.calls[0][2]({}).updates;

	it("opens a shell in the worktree with the task's env, records it, and touches nothing about agents", async () => {
		mocks.createSession.mockImplementationOnce(() => mocks.tmuxSessionExists.mockResolvedValue(true));
		await openUserTerminal(ids);
		expect(mocks.createSession).toHaveBeenCalledWith("t1", "p1", "/wt", "/bin/zsh", { DEV3_TASK_ID: "t1", CSV_LIMIT: "500", DEV3_WORKTREE_ROOT: "/wt" }, "dev3");
		expect(recorded()).toEqual({ userTerminal: { backend: "tmux", openedAt: expect.any(String) } });
		expect(mocks.push).toHaveBeenCalledWith("taskUpdated", expect.objectContaining({ projectId: "p1" }));
	});

	it("adds a window to a live session, which gets the env first so its later splits have it too", async () => {
		mocks.tmuxSessionExists.mockResolvedValue(true);
		await openUserTerminal(ids);
		expect(mocks.createSession).not.toHaveBeenCalled();
		expect(mocks.setEnvironment).toHaveBeenCalledWith("dev3-t1", "CSV_LIMIT", "500", { socket: "dev3", bestEffort: true });
		expect(mocks.newWindow).toHaveBeenCalledWith({ target: "dev3-t1:", cwd: "/wt", focus: true, socket: "dev3" });
		expect(mocks.setEnvironment.mock.invocationCallOrder[0]).toBeLessThan(mocks.newWindow.mock.invocationCallOrder[0]);
	});

	it("keeps the first opening's record when another window opens", async () => {
		mocks.tmuxSessionExists.mockResolvedValue(true);
		await openUserTerminal(ids);
		expect(mocks.updateTaskWith.mock.calls[0][2]({ userTerminal }).updates).toEqual({});
	});

	it.each([{ hibernated: true }, { preparing: true }, { status: "completed" }, { worktreePath: null }])("refuses a task that is not running: %o", async (extra) => {
		mocks.getTask.mockResolvedValue({ ...dev3, worktreePath: "/wt", ...extra });
		await expect(openUserTerminal(ids)).rejects.toThrow("not running");
		expect(mocks.createSession).not.toHaveBeenCalled();
	});

	it("refuses a terminal task, which has its own", () => {
		expect(() => assertCanOpenUserTerminal({ ...dev3, agentId: "builtin-claude" } as never)).toThrow("already runs in a terminal");
	});

	it("opens a native terminal for a task on that backend, then splits it, and never asks tmux", async () => {
		mocks.getTask.mockResolvedValue({ ...dev3, terminalBackend: "native", worktreePath: "/wt", sessionState: null });
		await openUserTerminal(ids);
		expect(mocks.createNative).toHaveBeenCalledWith("t1", "p1", "/wt", expect.objectContaining({ executable: expect.any(String) }), expect.objectContaining({ CSV_LIMIT: "500" }));
		expect(recorded()).toEqual({ userTerminal: { backend: "native", openedAt: expect.any(String) } });
		mocks.nativeLayout.mockResolvedValue({ activePaneId: "pane-1" });
		await openUserTerminal(ids);
		expect(mocks.createNative).toHaveBeenCalledOnce();
		expect(mocks.nativeSplit).toHaveBeenCalledWith("t1", "pane-1", "horizontal", expect.objectContaining({ cwd: "/wt" }));
		expect(mocks.tmuxSessionExists).not.toHaveBeenCalled();
	});

	it("takes the backend from the open terminal, and the native one on a Windows host", () => {
		expect(openTerminalBackend(dev3 as never, "win32")).toBe("native");
		expect(openTerminalBackend(dev3 as never, "darwin")).toBe("tmux");
		expect(openTerminalBackend({ ...dev3, userTerminal: { ...userTerminal, backend: "native" } } as never, "darwin")).toBe("native");
	});
});
