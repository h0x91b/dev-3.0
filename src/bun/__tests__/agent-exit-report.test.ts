import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types";

const fixtures = vi.hoisted(() => ({ task: {} as Task }));
const pushMessage = vi.hoisted(() => vi.fn());
vi.mock("../cli-socket/task-resolution", () => ({
	resolveTaskFromParams: async () => ({ project: { id: "project" }, task: fixtures.task }),
}));
vi.mock("../data", async (importOriginal) => ({ ...(await importOriginal<typeof import("../data")>()), updateTask: vi.fn(), updateTaskWith: vi.fn() }));
vi.mock("../rpc-handlers", () => ({
	getPushMessage: vi.fn(() => pushMessage),
	moveTask: vi.fn(async (params) => {
		if (fixtures.task.status === params.ifStatus) fixtures.task = { ...fixtures.task, status: params.newStatus };
		return fixtures.task;
	}),
	pushCliAttention: vi.fn(),
}));
vi.mock("../cli-socket/pane-sessions", () => ({ capturePaneSession: vi.fn(async () => {}) }));
vi.mock("../agent-terminal-prompt-log", () => ({ recordTerminalPromptSubmission: vi.fn(() => "suppressed") }));
vi.mock("../rate-limit-monitor", () => ({ forgetClaudeSessionDump: vi.fn() }));

import { agentHandlers } from "../cli-socket/agent-commands";
import { moveTask, pushCliAttention } from "../rpc-handlers";
import * as data from "../data";
import { tmux } from "../tmux";
import { agentSessionRecord, noteAgentLaunched, resetAgentSessionRecordsForTests } from "../agent-session-receipts";
import { agentApprovals } from "../agent-approval-state";

const SESSION = "11111111-2222-4333-8444-555555555555";

const exited = (exitCode: number) =>
	agentHandlers["agent.exited"]!({ taskId: "task", projectId: "project", sessionId: SESSION, exitCode });
const sessionStarted = (paneId = "%1") =>
	agentHandlers["agent.sessionStarted"]!({ taskId: "task", projectId: "project", sessionId: SESSION, source: "startup", paneId });

beforeEach(() => {
	vi.clearAllMocks();
	vi.spyOn(tmux, "capturePane").mockResolvedValue("");
	vi.mocked(data.updateTaskWith).mockImplementation((async (_p: unknown, _id: string, mutator: (t: Task) => { updates: Partial<Task>; result: unknown }) => {
		const { updates, result } = mutator(fixtures.task);
		return { task: { ...fixtures.task, ...updates }, result };
	}) as never);
	resetAgentSessionRecordsForTests();
	fixtures.task = {
		id: "task", projectId: "project", status: "in-progress", worktreePath: "/tmp/wt",
		sessionState: { panes: [{ paneId: "%1", sessionId: SESSION, agentCmd: "claude", agentId: null, configId: null }] },
	} as Task;
});

describe("the launch wrapper's exit report (#2034)", () => {
	it.each([1, 0])("takes the card off Agent is Working when a launched agent exits %i before its session started", async (code) => {
		noteAgentLaunched("task", SESSION, { startReceipts: true });
		await expect(exited(code)).resolves.toEqual({ moved: true });

		expect(fixtures.task.status).toBe("user-questions");
		expect(moveTask).toHaveBeenCalledWith(expect.objectContaining({ newStatus: "user-questions", ifStatus: "in-progress", skipQuestionsBadge: true }));
		expect(pushCliAttention).toHaveBeenCalledTimes(1);
		expect(pushCliAttention).toHaveBeenCalledWith(expect.objectContaining({
			taskId: "task",
			reason: expect.stringContaining(`exit code ${code}`),
		}));
	});

	it("leaves a session that reported SessionStart alone — a graceful /exit at hibernate or completion", async () => {
		noteAgentLaunched("task", SESSION, { startReceipts: true });
		await sessionStarted();
		await expect(exited(0)).resolves.toEqual({ moved: false });
		expect(moveTask).not.toHaveBeenCalled();
		expect(fixtures.task.status).toBe("in-progress");
	});

	it("drops the exited session's approval waits, so the next session is not pinned in Has Questions", async () => {
		fixtures.task = { ...fixtures.task, status: "user-questions" };
		agentApprovals.apply("task", "in-progress", "PermissionRequest", { sessionId: SESSION });
		await exited(0);
		expect(agentApprovals.apply("task", "user-questions", "PreToolUse", { sessionId: "next-session" })).toBe("in-progress");
		agentApprovals.forgetTask("task");
	});

	it("counts SessionEnd as proof of start too", async () => {
		noteAgentLaunched("task", SESSION, { startReceipts: true });
		await agentHandlers["task.claudeTurnEnded"]!({ taskId: "task", projectId: "project", sessionId: SESSION, paneId: "%1" });
		await exited(0);
		expect(moveTask).not.toHaveBeenCalled();
	});

	it("does nothing for an agent this app process did not launch: app restart, reattach, manual resume", async () => {
		await expect(exited(1)).resolves.toEqual({ moved: false });
		expect(moveTask).not.toHaveBeenCalled();
		expect(pushCliAttention).not.toHaveBeenCalled();
		expect(agentSessionRecord("task", SESSION)?.exitCode).toBe(1);
	});
});

describe("exit report of a harness without start receipts (Codex, Gemini, …)", () => {
	const LAUNCH = "launch-1";
	const exitedLaunch = (exitCode: number) =>
		agentHandlers["agent.exited"]!({ taskId: "task", projectId: "project", sessionId: LAUNCH, exitCode });

	it("takes the card to Has Questions with the exit code when the agent dies non-zero", async () => {
		noteAgentLaunched("task", LAUNCH, { startReceipts: false });
		await expect(exitedLaunch(1)).resolves.toEqual({ moved: true });

		expect(fixtures.task.status).toBe("user-questions");
		expect(pushCliAttention).toHaveBeenCalledWith(expect.objectContaining({
			taskId: "task",
			reason: "The agent exited (exit code 1). Its terminal shows why.",
		}));
	});
});

describe("the failed launch's cause is kept on the task", () => {
	const savedFailure = () => {
		const mutator = vi.mocked(data.updateTaskWith).mock.calls[0]?.[2] as ((t: Task) => { updates: Partial<Task> }) | undefined;
		return mutator?.(fixtures.task).updates.launchFailure;
	};

	it("saves the pane's last lines for an agent that never started, and pushes the task", async () => {
		const screen = [...Array.from({ length: 60 }, (_, i) => `line ${i}`), "", "  ", ""].join("\n");
		const capture = vi.spyOn(tmux, "capturePane").mockResolvedValue(screen);
		noteAgentLaunched("task", SESSION, { startReceipts: true });
		await exited(2);

		expect(capture).toHaveBeenCalledWith(expect.objectContaining({ target: "%1" }));
		expect(capture.mock.calls[0][0]).not.toHaveProperty("escapes", true);
		const failure = savedFailure();
		expect(failure).toMatchObject({ exitCode: 2, neverStarted: true, sessionId: SESSION });
		expect(failure?.output?.split("\n")).toHaveLength(40);
		expect(failure?.output?.endsWith("line 59")).toBe(true);
		expect(pushMessage).toHaveBeenCalledWith("taskUpdated", expect.objectContaining({ projectId: "project" }));
	});
});

