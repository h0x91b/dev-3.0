/**
 * `restartTmuxServer` brings back what it ends: every task whose agent ran on the
 * stopped server is hibernated first, then woken through the resume path once the
 * server is gone. Nothing else is touched, and one failure never stops the others.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../../shared/types";

const mocks = vi.hoisted(() => ({
	listSessions: vi.fn(),
	stopServer: vi.fn(),
	loadTasks: vi.fn(),
	resumeTaskSession: vi.fn(),
	hibernateTask: vi.fn(),
	moveTask: vi.fn(),
	pushCliToast: vi.fn(),
	calls: [] as string[],
}));

vi.mock("electrobun/bun", () => ({
	PATHS: { VIEWS_FOLDER: "/fake-bundle/Resources/app/views/" },
	Utils: { showNotification: vi.fn(), quit: vi.fn() },
	Updater: { localInfo: { version: vi.fn(), hash: vi.fn(), channel: vi.fn() }, checkForUpdate: vi.fn(), downloadUpdate: vi.fn(), updateInfo: vi.fn(), applyUpdate: vi.fn() },
}));

vi.mock("../../tmux", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../tmux")>()),
	tmux: { listSessions: mocks.listSessions, stopServer: mocks.stopServer, serverPredatesLaunchd: () => false, serverBinaryStale: () => null },
}));

vi.mock("../../data", () => ({
	loadProjects: vi.fn(async () => [{ id: "p1", name: "dev-3.0" } as Project]),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasks: mocks.loadTasks,
}));

vi.mock("../tmux-pty/resume", () => ({ resumeTaskSession: mocks.resumeTaskSession }));
vi.mock("../task-lifecycle", () => ({ hibernateTask: mocks.hibernateTask, moveTask: mocks.moveTask }));

// The pause between wake-ups is covered in tmux-restart-restore.test.ts; here it only slows the suite.
vi.mock("../../tmux-restart-restore", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../tmux-restart-restore")>()),
	RESTORE_STAGGER_MS: 0,
}));

vi.mock("../shared", () => ({
	extractConfigFromParams: () => ({}),
	getPushMessage: () => vi.fn(),
	getSystemRequirements: vi.fn(),
	pushCliToast: mocks.pushCliToast,
	resolveBinaryPath: vi.fn(),
	setFocusMode: vi.fn(),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const panes = { panes: [{ main: true, agentCmd: "claude", sessionId: "s", agentId: "builtin-claude", configId: null }] };
function task(id: string, seq: number, extra: Partial<Task> = {}): Task {
	return { id, seq, variantIndex: null, title: id, status: "in-progress", worktreePath: `/wt/${id}`, sessionState: panes, ...extra } as Task;
}

const live = task("aaaaaaaa-1", 1);
const failing = task("bbbbbbbb-2", 2);
const alsoLive = task("cccccccc-3", 3, { status: "user-questions" });
const hibernated = task("dddddddd-4", 4, { hibernated: true });
const draft = task("eeeeeeee-5", 5, { draft: true });
const reviewing = task("ffffffff-6", 6, { status: "review-by-ai" });

const resumed = (taskId: string) => ({ kind: "resumed", url: "ws://x", result: { taskId, panes: [{ index: 0, status: "resumed" }] } });

async function restart() {
	const { settingsConfigHandlers } = await import("../settings-config");
	return settingsConfigHandlers.restartTmuxServer();
}

function board(tasks: Task[]) {
	mocks.loadTasks.mockResolvedValue(tasks);
	mocks.listSessions.mockImplementation(async () => {
		mocks.calls.push("list");
		return tasks.map((t) => ({ name: `dev3-${t.id.slice(0, 8)}` }));
	});
}

/** The wake-ups run in the background; the next restart is refused until they finish. */
async function restoreFinished() {
	await vi.waitFor(() => expect(mocks.pushCliToast).toHaveBeenCalledTimes(1), { timeout: 2_000 });
	await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
	// A fresh handler module each time: a test that fails mid-restore must not leave the next one "already restarting".
	vi.resetModules();
	vi.clearAllMocks();
	mocks.calls.length = 0;
	board([live, failing, alsoLive, hibernated, draft]);
	mocks.stopServer.mockImplementation(async () => {
		mocks.calls.push("stop");
	});
	mocks.hibernateTask.mockImplementation(async ({ taskId }: { taskId: string }) => {
		mocks.calls.push(`hibernate:${taskId}`);
		return { task: { id: taskId }, freedRssBytes: null };
	});
	mocks.moveTask.mockResolvedValue({});
	mocks.resumeTaskSession.mockImplementation(async (taskId: string) => {
		mocks.calls.push(`resume:${taskId}`);
		if (taskId === failing.id) throw new Error("The task has no saved agent session.");
		return resumed(taskId);
	});
});

describe("restartTmuxServer", () => {
	it("hibernates every live task, restarts, then wakes them; leaves already-hibernated and draft ones alone and reports one failure without stopping the rest", async () => {
		await expect(restart()).resolves.toEqual({ ok: true, restoring: 3 });
		await restoreFinished();

		const liveIds = [live.id, failing.id, alsoLive.id];
		expect(mocks.calls.slice(0, 5)).toEqual(["list", ...liveIds.map((id) => `hibernate:${id}`), "stop"]);
		const resumedIds = mocks.resumeTaskSession.mock.calls.map(([id]) => id);
		expect(resumedIds.sort()).toEqual([...liveIds].sort());
		for (const [, opts] of mocks.resumeTaskSession.mock.calls) expect(opts).toEqual({ refuseLive: true, refuseFresh: true });

		expect(mocks.pushCliToast).toHaveBeenCalledWith(expect.objectContaining({
			level: "error",
			messageKey: "terminal.restorePartial",
			messageParams: { resumed: 2, total: 3, failed: "#2: The task has no saved agent session." },
		}));
	});

	it("hibernates without the worktree reaper: an IDE terminal or a hand-started dev server must survive", async () => {
		await restart();
		await restoreFinished();
		expect(mocks.hibernateTask).toHaveBeenCalledTimes(3);
		for (const [params] of mocks.hibernateTask.mock.calls) expect(params).toEqual({ taskId: expect.any(String), projectId: "p1", forTerminalRestart: true });
	});

	it("puts a woken AI Review card back, restarting its reviewer, and leaves an interrupted In Progress agent in Has Questions", async () => {
		board([live, alsoLive, reviewing]);
		await restart();
		await restoreFinished();
		// Re-entering AI Review restarts the review agent a resume does not bring back. The In Progress
		// agent wakes idle at a prompt: moving it back would show "Agent is Working" for an agent that is not.
		expect(mocks.moveTask.mock.calls.map(([params]) => params)).toEqual([
			{ taskId: reviewing.id, projectId: "p1", newStatus: "review-by-ai", customColumnId: null, ifStatus: "user-questions", skipQuestionsBadge: true },
		]);
	});

	it("leaves the column of a task whose wake failed: it stays parked, Hibernated, with its Wake button", async () => {
		board([{ ...failing, status: "review-by-ai" } as Task]);
		await restart();
		await restoreFinished();
		expect(mocks.moveTask).not.toHaveBeenCalled();
	});

	it("reports success when every session came back", async () => {
		board([live, alsoLive, hibernated]);
		await restart();
		await restoreFinished();
		expect(mocks.pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ level: "success", messageKey: "terminal.restoreDone", messageParams: { resumed: 2, total: 2 } }));
	});

	it("still stops the server and wakes every task when one refuses to hibernate", async () => {
		board([live, alsoLive]);
		mocks.hibernateTask.mockImplementation(async ({ taskId }: { taskId: string }) => {
			if (taskId === live.id) throw new Error("Task is busy");
			return { task: { id: taskId }, freedRssBytes: null };
		});
		await expect(restart()).resolves.toEqual({ ok: true, restoring: 2 });
		await restoreFinished();
		expect(mocks.stopServer).toHaveBeenCalledTimes(1);
		expect(mocks.resumeTaskSession.mock.calls.map(([id]) => id).sort()).toEqual([live.id, alsoLive.id].sort());
	});

	it("hibernates and resumes nothing when no agent was running", async () => {
		board([hibernated, draft]);
		await expect(restart()).resolves.toEqual({ ok: true, restoring: 0 });
		expect(mocks.stopServer).toHaveBeenCalledTimes(1);
		expect(mocks.hibernateTask).not.toHaveBeenCalled();
		expect(mocks.resumeTaskSession).not.toHaveBeenCalled();
	});

	it("wakes the hibernated tasks again when the server could not be stopped, and still reports the failure", async () => {
		board([live, alsoLive]);
		mocks.stopServer.mockRejectedValueOnce(new Error("kill-server failed"));
		await expect(restart()).rejects.toThrow("kill-server failed");
		await restoreFinished();
		expect(mocks.resumeTaskSession.mock.calls.map(([id]) => id).sort()).toEqual([live.id, alsoLive.id].sort());
	});

	it("runs one restart at a time, until its last wake-up is done", async () => {
		board([live]);
		let release!: () => void;
		mocks.resumeTaskSession.mockImplementationOnce(() => new Promise((resolve) => {
			release = () => resolve(resumed(live.id));
		}));
		await expect(restart()).resolves.toEqual({ ok: true, restoring: 1 });
		await vi.waitFor(() => expect(mocks.resumeTaskSession).toHaveBeenCalledTimes(1));
		await expect(restart()).rejects.toThrow(/already restarting/);
		expect(mocks.stopServer).toHaveBeenCalledTimes(1);

		release();
		await restoreFinished();
		board([]);
		await expect(restart()).resolves.toEqual({ ok: true, restoring: 0 });
	});

	it("lets the next restart through once a hung wake-up outlives the guard", async () => {
		board([live]);
		mocks.resumeTaskSession.mockImplementationOnce(() => new Promise(() => {}));
		await expect(restart()).resolves.toEqual({ ok: true, restoring: 1 });
		await vi.waitFor(() => expect(mocks.resumeTaskSession).toHaveBeenCalledTimes(1));
		await expect(restart()).rejects.toThrow(/already restarting/);

		const { RESTART_GUARD_MS } = await import("../settings-config");
		const now = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(now + RESTART_GUARD_MS + 1);
		try {
			board([]);
			await expect(restart()).resolves.toEqual({ ok: true, restoring: 0 });
		} finally {
			clock.mockRestore();
		}
	});
});
