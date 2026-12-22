import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types";

const fixtures = vi.hoisted(() => ({ task: {} as Task }));
vi.mock("../cli-socket/task-resolution", () => ({
	requirePaneTask: async () => ({ project: { id: "project" }, task: fixtures.task }),
	resolveRequesterTask: async () => null,
	resolveTaskFromParams: async () => ({ project: { id: "project" }, task: fixtures.task }),
	resumeAccountParam: () => undefined,
	senderRequester: () => null,
}));
vi.mock("../task-pane-runs", () => ({
	startPaneRun: vi.fn(async () => ({ runId: "r1" })),
	readPaneRun: vi.fn(async () => ({})),
	paneRunListing: vi.fn(async () => ({ panes: [] })),
	closePaneRun: vi.fn(async () => ({})),
}));
vi.mock("../agent-message-target", () => ({ withAgentPanes: vi.fn(async (_task: Task, listing: unknown) => listing) }));
vi.mock("../task-workspace-guard", () => ({ assertTaskWorkspacePresent: vi.fn() }));
vi.mock("../rpc-handlers/shared-pure", async (importOriginal) => ({ ...(await importOriginal<object>()), buildTaskLifecycleEnv: vi.fn(() => ({})) }));
vi.mock("../data", async (importOriginal) => ({ ...(await importOriginal<typeof import("../data")>()), updateTask: vi.fn(), updateTaskWith: vi.fn() }));
vi.mock("../rpc-handlers", () => ({ getPushMessage: vi.fn(() => vi.fn()), moveTask: vi.fn(), pushCliAttention: vi.fn() }));
vi.mock("../cli-socket/pane-sessions", () => ({ capturePaneSession: vi.fn(async () => {}), taskCodexHomes: vi.fn(async () => []) }));
vi.mock("../cli-task-session", () => ({ wakeCliTask: vi.fn(async () => ({ outcome: "woke-dev3" })), hibernateCliTask: vi.fn() }));
vi.mock("../cli-agent-resume", () => ({ resumeCliAgent: vi.fn(async () => ({ outcome: "resumed" })) }));

import { paneHandlers } from "../cli-socket/pane-commands";
import { agentHandlers } from "../cli-socket/agent-commands";
import { paneRunListing, startPaneRun } from "../task-pane-runs";
import { resumeCliAgent } from "../cli-agent-resume";

const terminalTask = { id: "aaaa1111-task", projectId: "project", agentId: "builtin-claude", worktreePath: "/wt", status: "in-progress" } as Task;
const dev3Task = { ...terminalTask, agentId: "builtin-dev3" } as Task;
const base = { taskId: "aaaa1111-task", projectId: "project" };

beforeEach(() => vi.clearAllMocks());

describe("terminal-only commands on a dev3 task", () => {
	it.each(["pane.run", "pane.logs", "pane.list", "pane.close"])("%s says the task has no panes instead of failing at the split", async (command) => {
		fixtures.task = dev3Task;
		await expect(paneHandlers[command]({ ...base, command: "ls", runId: "r1" })).rejects.toThrow("Task aaaa1111 runs in dev3's own harness and has no terminal: it has no panes");
		expect(startPaneRun).not.toHaveBeenCalled();
		expect(paneRunListing).not.toHaveBeenCalled();
	});

	it("lists a dev3 task's panes while a terminal agent that joined it runs", async () => {
		fixtures.task = { ...dev3Task, sessionState: { panes: [{ paneId: "%5", main: false, agentCmd: "claude", sessionId: null }] } } as Task;
		await paneHandlers["pane.list"]({ ...base });
		expect(paneRunListing).toHaveBeenCalledOnce();
	});

	it("a terminal task still runs its pane command", async () => {
		fixtures.task = terminalTask;
		await paneHandlers["pane.run"]({ ...base, command: "ls" });
		expect(startPaneRun).toHaveBeenCalledOnce();
	});

	it("agent resume points a dev3 task at dev3 message and task wake, not at a terminal", async () => {
		fixtures.task = dev3Task;
		await expect(agentHandlers["agent.resume"]({ ...base })).rejects.toThrow("`dev3 task wake`");
		expect(resumeCliAgent).not.toHaveBeenCalled();
		fixtures.task = terminalTask;
		await agentHandlers["agent.resume"]({ ...base });
		expect(resumeCliAgent).toHaveBeenCalledOnce();
	});
});

describe("task.wake without a mode", () => {
	it("wakes a dev3 task and still asks a terminal task for --resume or --shell", async () => {
		const { taskHandlers } = await import("../cli-socket/task-commands");
		const { wakeCliTask } = await import("../cli-task-session");
		fixtures.task = dev3Task;
		await taskHandlers["task.wake"]({ ...base });
		expect(wakeCliTask).toHaveBeenCalledOnce();
		fixtures.task = terminalTask;
		await expect(taskHandlers["task.wake"]({ ...base })).rejects.toThrow("Pass exactly one of --resume or --shell.");
		expect(wakeCliTask).toHaveBeenCalledOnce();
	});
});
