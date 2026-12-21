import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	find: vi.fn(),
	updateTaskWith: vi.fn(),
	tmuxSessionExists: vi.fn(async () => false),
	createSession: vi.fn(),
	push: vi.fn(),
}));

vi.mock("../tmux-pty/task-state", () => ({ findTaskAcrossProjects: mocks.find }));
vi.mock("../../data", () => ({ updateTaskWith: mocks.updateTaskWith }));
vi.mock("../../pty-server", () => ({ tmuxSessionExists: mocks.tmuxSessionExists, createSession: mocks.createSession }));
vi.mock("../tmux-pty/dev-servers", () => ({ setTmuxSessionPortEnv: vi.fn() }));
vi.mock("../tmux-pty/task-launch", () => ({ waitForTaskTmuxSession: vi.fn() }));
vi.mock("../shared-pure", () => ({ getPushMessage: () => mocks.push, log: { info: vi.fn(), warn: vi.fn() } }));

import { attachDev3TerminalSession, forgetEndedDev3Terminal } from "../tmux-pty/dev3-terminal";

const project = { id: "p1" };
const joined = { paneId: "%5", main: false, agentCmd: "claude", sessionId: null };
const dev3 = { id: "t1", agentId: "builtin-dev3", status: "review-by-user", primaryChatId: undefined, sessionState: { panes: [joined] } };

beforeEach(() => {
	vi.clearAllMocks();
	mocks.find.mockResolvedValue({ project, task: dev3 });
	mocks.tmuxSessionExists.mockResolvedValue(false);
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

	it("opens nothing once the session is gone or no agent joined", async () => {
		expect(await attachDev3TerminalSession(project as never, task)).toBe(false);
		mocks.tmuxSessionExists.mockResolvedValue(true);
		expect(await attachDev3TerminalSession(project as never, { ...dev3, worktreePath: "/wt", sessionState: { panes: [] } } as never)).toBe(false);
		expect(mocks.createSession).not.toHaveBeenCalled();
	});
});
