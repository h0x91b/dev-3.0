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
vi.mock("../task-lifecycle", () => ({ hibernateTask: mocks.hibernateTask }));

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

const resumed = (taskId: string) => ({ kind: "resumed", url: "ws://x", result: { taskId, panes: [{ index: 0, status: "resumed" }] } });

async function restart() {
	const { settingsConfigHandlers } = await import("../settings-config");
	return settingsConfigHandlers.restartTmuxServer();
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.calls.length = 0;
	mocks.loadTasks.mockResolvedValue([live, failing, alsoLive, hibernated, draft]);
	mocks.listSessions.mockImplementation(async () => {
		mocks.calls.push("list");
		return [live, failing, alsoLive, hibernated, draft].map((t) => ({ name: `dev3-${t.id.slice(0, 8)}` }));
	});
	mocks.stopServer.mockImplementation(async () => {
		mocks.calls.push("stop");
	});
	mocks.hibernateTask.mockImplementation(async ({ taskId }: { taskId: string }) => {
		mocks.calls.push(`hibernate:${taskId}`);
		return { task: { id: taskId }, freedRssBytes: null };
	});
	mocks.resumeTaskSession.mockImplementation(async (taskId: string) => {
		mocks.calls.push(`resume:${taskId}`);
		if (taskId === failing.id) throw new Error("The task has no saved agent session.");
		return resumed(taskId);
	});
});

describe("restartTmuxServer", () => {
	it("hibernates every live task, restarts, then wakes them; leaves already-hibernated and draft ones alone and reports one failure without stopping the rest", async () => {
		await expect(restart()).resolves.toEqual({ ok: true, restoring: 3 });
		// Three sessions, two at a time: the third waits out one stagger pause.
		await vi.waitFor(() => expect(mocks.pushCliToast).toHaveBeenCalledTimes(1), { timeout: 5_000 });

		const liveIds = [live.id, failing.id, alsoLive.id];
		expect(mocks.calls.slice(0, 5)).toEqual(["list", ...liveIds.map((id) => `hibernate:${id}`), "stop"]);
		for (const [params] of mocks.hibernateTask.mock.calls) expect(params.projectId).toBe("p1");
		const resumedIds = mocks.resumeTaskSession.mock.calls.map(([id]) => id);
		expect(resumedIds.sort()).toEqual([live.id, failing.id, alsoLive.id].sort());
		for (const [, opts] of mocks.resumeTaskSession.mock.calls) expect(opts).toEqual({ refuseLive: true, refuseFresh: true });

		expect(mocks.pushCliToast).toHaveBeenCalledWith(expect.objectContaining({
			level: "error",
			messageKey: "terminal.restorePartial",
			messageParams: { resumed: 2, total: 3, failed: "#2: The task has no saved agent session." },
		}));
	});

	it("reports success when every session came back", async () => {
		mocks.loadTasks.mockResolvedValue([live, alsoLive, hibernated]);
		await restart();
		await vi.waitFor(() => expect(mocks.pushCliToast).toHaveBeenCalledTimes(1));
		expect(mocks.pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ level: "success", messageKey: "terminal.restoreDone", messageParams: { resumed: 2, total: 2 } }));
	});

	it("still stops the server and wakes every task when one refuses to hibernate", async () => {
		mocks.loadTasks.mockResolvedValue([live, alsoLive]);
		mocks.hibernateTask.mockImplementation(async ({ taskId }: { taskId: string }) => {
			if (taskId === live.id) throw new Error("Task is busy");
			return { task: { id: taskId }, freedRssBytes: null };
		});
		await expect(restart()).resolves.toEqual({ ok: true, restoring: 2 });
		await vi.waitFor(() => expect(mocks.pushCliToast).toHaveBeenCalledTimes(1));
		expect(mocks.stopServer).toHaveBeenCalledTimes(1);
		expect(mocks.resumeTaskSession.mock.calls.map(([id]) => id).sort()).toEqual([live.id, alsoLive.id].sort());
	});

	it("hibernates and resumes nothing when no agent was running", async () => {
		mocks.loadTasks.mockResolvedValue([hibernated, draft]);
		await expect(restart()).resolves.toEqual({ ok: true, restoring: 0 });
		expect(mocks.stopServer).toHaveBeenCalledTimes(1);
		expect(mocks.hibernateTask).not.toHaveBeenCalled();
		expect(mocks.resumeTaskSession).not.toHaveBeenCalled();
	});

	it("resumes nothing when the server could not be stopped", async () => {
		mocks.stopServer.mockRejectedValueOnce(new Error("kill-server failed"));
		await expect(restart()).rejects.toThrow("kill-server failed");
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(mocks.resumeTaskSession).not.toHaveBeenCalled();
		expect(mocks.pushCliToast).not.toHaveBeenCalled();
	});
});
