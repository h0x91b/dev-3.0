import { noteAgentLaunched, resetAgentSessionRecordsForTests } from "../agent-session-receipts";
import { moveTask, pushCliAttention } from "../rpc-handlers";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types";

const fixtures = vi.hoisted(() => ({ task: {} as Task, requester: null as Task | null }));
vi.mock("../cli-socket/task-resolution", () => ({
	resolveTaskFromParams: async () => ({ project: { id: "project" }, task: fixtures.task }),
	requirePaneTask: async () => ({ project: { id: "project" }, task: fixtures.task }),
	resolveRequesterTask: async () => fixtures.requester,
}));
vi.mock("../data", async (importOriginal) => ({ ...(await importOriginal<typeof import("../data")>()), updateTask: vi.fn(), updateTaskWith: vi.fn() }));
vi.mock("../rpc-handlers", () => ({ getPushMessage: vi.fn(() => vi.fn()), moveTask: vi.fn(async () => fixtures.task), pushCliAttention: vi.fn() }));
vi.mock("../cli-socket/pane-sessions", () => ({ capturePaneSession: vi.fn(async () => {}), taskCodexHomes: vi.fn(async () => ["/codex-home"]) }));
vi.mock("../codex-resume-home", () => ({ isInteractiveCodexConversation: vi.fn(async () => false) }));
vi.mock("../agent-terminal-prompt-log", () => ({ recordTerminalPromptSubmission: vi.fn(() => "suppressed") }));
vi.mock("../rate-limit-monitor", () => ({ forgetClaudeSessionDump: vi.fn() }));
vi.mock("../task-sessions", () => ({ rememberTaskSession: vi.fn() }));
vi.mock("../extra-agent-exit", () => ({ recordAgentTurnEvent: vi.fn(), paneTurnOpen: vi.fn(() => false) }));
vi.mock("../main-agent", () => ({ invalidateMainAgentChoices: vi.fn() }));
vi.mock("../cli-agent-exit", () => ({ exitCliAgent: vi.fn(async () => ({ outcome: "scheduled" })) }));

import { agentHandlers } from "../cli-socket/agent-commands";
import { recordAgentTurnEvent } from "../extra-agent-exit";
import * as data from "../data";
import { capturePaneSession } from "../cli-socket/pane-sessions";
import { isInteractiveCodexConversation } from "../codex-resume-home";

const SESSION = "11111111-2222-4333-8444-555555555555";
const base = { taskId: "task", projectId: "project" };

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(data.updateTaskWith).mockImplementation((async (_p: unknown, _id: string, mutator: (t: Task) => { updates: Partial<Task>; result: unknown }) => {
		const { updates, result } = mutator(fixtures.task);
		return { task: { ...fixtures.task, ...updates }, result };
	}) as never);
	fixtures.requester = null;
	fixtures.task = { id: "task", seq: 4, projectId: "project", status: "in-progress", worktreePath: "/tmp/wt", sessionState: { panes: [] } } as unknown as Task;
});

describe("turn reports that feed `dev3 agent exit`", () => {
	it("preserves terminal receipts and session capture without letting its Stop, failure or exit move the primary chat", async ({ onTestFinished }) => {
		setOwnHarnessEnabled(true);
		onTestFinished(() => setOwnHarnessEnabled(false));
		fixtures.task.primaryChatId = "chat";
		noteAgentLaunched(base.taskId, SESSION, { startReceipts: true });
		onTestFinished(resetAgentSessionRecordsForTests);
		const params = { ...base, sessionId: SESSION, paneId: "%5" };
		await agentHandlers["agent.sessionStarted"]!(params);
		await agentHandlers["task.claudeTurnEnded"]!({ ...params, stopTarget: "review-by-user" });
		expect(recordAgentTurnEvent).toHaveBeenCalledWith(fixtures.task, "%5", "Stop", SESSION);
		await agentHandlers["task.agentHook"]!({ ...params, harness: "codex", event: "Stop", approvalHold: "Approve" });
		expect(capturePaneSession).toHaveBeenCalled();
		await expect(agentHandlers["task.claudeStopFailure"]!({ ...params, error: "rate_limit" })).resolves.toMatchObject({ moved: false });
		await expect(agentHandlers["agent.exited"]!({ ...params, exitCode: 143 })).resolves.toEqual({ moved: false });
		expect(moveTask).not.toHaveBeenCalled();
		expect(pushCliAttention).not.toHaveBeenCalled();
	});

	it("hands a Codex Stop the proof that its conversation is interactive, and never proves a Codex report without a session id", async () => {
		await agentHandlers["task.agentHook"]!({ ...base, harness: "codex", event: "Stop", paneId: "%6", sessionId: "conv-1" });
		const prove = vi.mocked(recordAgentTurnEvent).mock.calls[0]![4]!;
		await expect(prove()).resolves.toBe(false);
		expect(isInteractiveCodexConversation).toHaveBeenCalledWith("conv-1", ["/codex-home"]);
		vi.mocked(isInteractiveCodexConversation).mockResolvedValueOnce(true);
		await expect(prove()).resolves.toBe(true);

		vi.mocked(recordAgentTurnEvent).mockClear();
		await agentHandlers["task.agentHook"]!({ ...base, harness: "codex", event: "Stop", paneId: "%6" });
		await expect(vi.mocked(recordAgentTurnEvent).mock.calls[0]![4]!()).resolves.toBe(false);
	});
});

