import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The scheduler imports the task-creation pipeline (which transitively pulls in
// Electrobun); stub the heavy modules out and drive ticks via fake timers.
vi.mock("../data", () => ({
	loadProjects: vi.fn(async () => []),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasksUnfiltered: vi.fn(async () => []),
	updateTask: vi.fn(async () => undefined),
}));
vi.mock("../rpc-handlers/task-lifecycle", () => ({ fireScheduledLaunch: vi.fn(async () => undefined) }));
vi.mock("../agent-launch-availability", () => ({
	AgentNotInstalledError: class AgentNotInstalledError extends Error {},
}));
vi.mock("../account-router", () => ({
	NoEligibleAccountError: class NoEligibleAccountError extends Error {},
}));
const pushMessage = vi.fn();
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: () => pushMessage }));
const tickLaunchAfter = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
vi.mock("../launch-after", () => ({ tickLaunchAfter }));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import * as data from "../data";
import { fireScheduledLaunch } from "../rpc-handlers/task-lifecycle";
import { AgentNotInstalledError } from "../agent-launch-availability";
import { NoEligibleAccountError } from "../account-router";
import { startScheduledLaunchScheduler, stopScheduledLaunchScheduler } from "../scheduled-launch-scheduler";

const project = { id: "proj-1" } as never;

function makeTask(overrides: Record<string, unknown> = {}) {
	return {
		id: "task-12345678",
		status: "todo",
		scheduledLaunch: { at: new Date(Date.now() - 1000).toISOString() },
		...overrides,
	};
}

async function flush() {
	// Let the immediate first tick's promise chain settle.
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

beforeEach(() => {
	vi.mocked(data.loadProjects).mockResolvedValue([project]);
	vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
});

afterEach(() => {
	stopScheduledLaunchScheduler();
	vi.clearAllMocks();
	vi.useRealTimers();
});

describe("scheduled-launch scheduler", () => {
	it("fires a due launch on the first (startup) tick — offline catch-up — handing the same task list to the start-after pass", async () => {
		const task = makeTask();
		const tasks = [task];
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue(tasks as never);
		startScheduledLaunchScheduler();
		await flush();
		expect(fireScheduledLaunch).toHaveBeenCalledTimes(1);
		expect(fireScheduledLaunch).toHaveBeenCalledWith(project, task);
		expect(tickLaunchAfter).toHaveBeenCalledWith(project, tasks, expect.any(Number));
		expect(data.loadTasksUnfiltered).toHaveBeenCalledTimes(1);
	});

	it("hands hidden harness tasks to the start-after pass as prerequisites, but never launches one", async () => {
		const visible = makeTask();
		const hidden = makeTask({ id: "harness-1", agentId: "builtin-dev3" });
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue([visible, hidden] as never);
		startScheduledLaunchScheduler();
		await flush();
		expect(tickLaunchAfter).toHaveBeenCalledWith(project, [visible, hidden], expect.any(Number));
		expect(fireScheduledLaunch).toHaveBeenCalledTimes(1);
		expect(fireScheduledLaunch).toHaveBeenCalledWith(project, visible);
	});

	it("still fires a due \"Start in\" launch when the start-after pass throws", async () => {
		tickLaunchAfter.mockRejectedValueOnce(new Error("boom"));
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue([makeTask()] as never);
		startScheduledLaunchScheduler();
		await flush();
		expect(fireScheduledLaunch).toHaveBeenCalledTimes(1);
	});

	it("neither fires nor touches a launch scheduled in the future or a stale one on a non-todo task", async () => {
		const future = makeTask({ id: "future", scheduledLaunch: { at: new Date(Date.now() + 3_600_000).toISOString() } });
		const stale = makeTask({ id: "stale", status: "in-progress" });
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue([future, stale] as never);
		startScheduledLaunchScheduler();
		await flush();
		expect(fireScheduledLaunch).not.toHaveBeenCalled();
		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("clears an unparseable schedule instead of firing", async () => {
		const task = makeTask({ scheduledLaunch: { at: "not-a-date" } });
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue([task] as never);
		startScheduledLaunchScheduler();
		await flush();
		expect(fireScheduledLaunch).not.toHaveBeenCalled();
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, { scheduledLaunch: null });
	});

	it("clears the schedule when firing fails (no retry-forever)", async () => {
		const task = makeTask();
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue([task] as never);
		vi.mocked(fireScheduledLaunch).mockRejectedValueOnce(new Error("boom"));
		startScheduledLaunchScheduler();
		await flush();
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, { scheduledLaunch: null });
	});

	it("leaves a missing-harness refusal on the card instead of failing silently", async () => {
		const task = makeTask();
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue([task] as never);
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, scheduledLaunch: null } as never);
		const refusal = new (AgentNotInstalledError as unknown as new (m: string) => Error)("Oh My Pi is not installed on the machine running dev3");
		vi.mocked(fireScheduledLaunch).mockRejectedValueOnce(refusal);
		startScheduledLaunchScheduler();
		await flush();
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, {
			scheduledLaunch: null,
			preparationError: "Oh My Pi is not installed on the machine running dev3",
		});
		expect(pushMessage).toHaveBeenCalledWith("taskUpdated", expect.objectContaining({ projectId: "proj-1" }));
	});

	it("leaves an Auto launch with no usable account on the card instead of dropping it", async () => {
		const task = makeTask();
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue([task] as never);
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, scheduledLaunch: null } as never);
		const refusal = new (NoEligibleAccountError as unknown as new (m: string) => Error)("No claude subscription account is available for Auto");
		vi.mocked(fireScheduledLaunch).mockRejectedValueOnce(refusal);
		startScheduledLaunchScheduler();
		await flush();
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, {
			scheduledLaunch: null,
			preparationError: "No claude subscription account is available for Auto",
		});
	});

	it("start is idempotent and a failing project does not block others", async () => {
		const project2 = { id: "proj-2" } as never;
		vi.mocked(data.loadProjects).mockResolvedValue([project, project2]);
		const task = makeTask();
		vi.mocked(data.loadTasksUnfiltered)
			.mockRejectedValueOnce(new Error("proj-1 unreadable"))
			.mockResolvedValueOnce([task] as never);
		startScheduledLaunchScheduler();
		startScheduledLaunchScheduler(); // second call must be a no-op
		await flush();
		expect(fireScheduledLaunch).toHaveBeenCalledTimes(1);
		expect(fireScheduledLaunch).toHaveBeenCalledWith(project2, task);
	});
});
