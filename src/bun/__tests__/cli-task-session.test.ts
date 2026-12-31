import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";
vi.mock("../settings", () => ({ loadSettings: vi.fn(async () => ({ agentLaunchAutoApproveMinutes: 5 })), loadSettingsSync: vi.fn(() => ({})) }));
vi.mock("../data", () => ({ getTask: vi.fn() }));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: vi.fn() }));
vi.mock("../rpc-handlers/task-lifecycle", () => ({ hibernateTask: vi.fn() }));
vi.mock("../rpc-handlers/tmux-pty", () => ({ taskTerminalAlive: vi.fn(), wakeTaskShell: vi.fn() }));
vi.mock("../cli-agent-resume", () => ({ resumeCliAgent: vi.fn() }));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: vi.fn(() => "tmux") }));
vi.mock("../task-workspace-guard", () => ({ assertTaskWorkspacePresent: vi.fn() }));
vi.mock("../rpc-handlers/harness-conversation", () => ({ harnessConversationHandlers: { wakeDev3Task: vi.fn(async () => ({})) } }));
import { hibernateCliTask, wakeCliTask } from "../cli-task-session";
import { getTask } from "../data";
import { getPushMessage } from "../rpc-handlers/shared-pure";
import { hibernateTask } from "../rpc-handlers/task-lifecycle";
import { taskTerminalAlive, wakeTaskShell } from "../rpc-handlers/tmux-pty";
import { _resetAgentRequestsForTests, listPendingApprovalSummaries, resolveAgentRequest, voidAgentRequest } from "../agent-requests";

const project = { id: "project-1", name: "Fixture", path: "/repo" } as Project;
const panes = [
	{ agentCmd: "claude", agentId: "agent-1", configId: "config-1", sessionId: "s-main" },
	{ agentCmd: "codex", agentId: "agent-2", configId: "config-2", sessionId: "s-extra" },
];
const task = { id: "task-1", projectId: project.id, seq: 7, title: "Fixture task", status: "review-by-user", worktreePath: "/repo/wt", lifecycleStartedAt: "start-1", sessionState: { panes } } as Task;
const hibernated = { ...task, hibernated: true } as Task;
const requester = { ...task, id: "task-2", seq: 9, title: "Coordinator" } as Task;
const push = vi.fn();

beforeEach(() => {
	vi.clearAllMocks(); _resetAgentRequestsForTests();
	vi.mocked(getPushMessage).mockReturnValue(push);
	vi.mocked(getTask).mockResolvedValue(task);
	vi.mocked(taskTerminalAlive).mockResolvedValue(true);
	vi.mocked(hibernateTask).mockResolvedValue({ task: hibernated, freedRssBytes: 512 * 1024 * 1024 });
	vi.mocked(wakeTaskShell).mockResolvedValue("ws://x");
});
afterEach(() => _resetAgentRequestsForTests());

async function answer(approved: boolean) {
	await vi.waitFor(() => expect(push).toHaveBeenCalledWith("agentLaunchRequested", expect.anything()));
	resolveAgentRequest(push.mock.calls[0][1].requestId, { approved });
}

describe("dev3 task hibernate", () => {
	it("hibernates directly, through the same handler as the button, when a person runs it", async () => {
		await expect(hibernateCliTask({ project, task, requester: null })).resolves.toEqual({
			outcome: "hibernated", taskId: task.id, seq: 7, freedRssBytes: 512 * 1024 * 1024,
		});
		expect(push).not.toHaveBeenCalled();
		expect(hibernateTask).toHaveBeenCalledWith({ taskId: task.id, projectId: project.id });
	});

	it("asks an agent's request through the launch dialog with its countdown and --reason, then hibernates", async () => {
		const reason = { text: "Moving it off the exhausted Claude account." };
		const pending = hibernateCliTask({ project, task, requester, reason });
		await vi.waitFor(() => expect(push).toHaveBeenCalledWith("agentLaunchRequested", expect.anything()));
		expect(push.mock.calls[0][1].reason).toEqual(reason);
		expect(listPendingApprovalSummaries()[0]?.reason).toBe(reason.text);
		await answer(true);
		await expect(pending).resolves.toMatchObject({ outcome: "hibernated" });
		const request = push.mock.calls[0][1];
		expect(request).toMatchObject({ requesterSeq: 9, taskId: task.id, sessionAction: { kind: "hibernate", paneCount: 2 }, canAddVariants: false });
		expect(request.autoApproveAt).toBeGreaterThan(Date.now());
		expect(request.resume).toBeUndefined();
		expect(request.spawn).toBeUndefined();
	});

	it("asks to stop chats and hibernates a non-variant task without a live terminal", async () => {
		const chatTask = { ...task, harnessChats: [{ id: "c1", configId: "dev3-never-ask", accountId: "qa", accountLabel: "Sample" }] };
		vi.mocked(taskTerminalAlive).mockResolvedValue(false);
		vi.mocked(getTask).mockResolvedValue(chatTask);
		const pending = hibernateCliTask({ project, task: chatTask, requester });
		await answer(true);
		await expect(pending).resolves.toMatchObject({ outcome: "hibernated" });
		expect(push.mock.calls[0][1].sessionAction).toMatchObject({ kind: "hibernate", dev3: true });
	});

	it("stops nothing when declined, or when the run ended before an answer", async () => {
		const declined = hibernateCliTask({ project, task, requester });
		await answer(false);
		await expect(declined).resolves.toEqual({ outcome: "declined", taskId: task.id, seq: 7 });
		push.mockClear();
		const voided = hibernateCliTask({ project, task, requester });
		await vi.waitFor(() => expect(push).toHaveBeenCalled());
		voidAgentRequest("launch", task.id);
		await expect(voided).resolves.toEqual({ outcome: "declined", taskId: task.id, seq: 7, stale: true });
		expect(hibernateTask).not.toHaveBeenCalled();
	});
});

describe("dev3 task wake", () => {
	it("--shell from another task asks first, and a decline wakes nothing", async () => {
		vi.mocked(getTask).mockResolvedValue(hibernated);
		const declined = wakeCliTask({ project, task: hibernated, requester, mode: "shell", allowAgentLatest: false });
		await answer(false);
		await expect(declined).resolves.toEqual({ outcome: "declined", taskId: task.id, seq: 7 });
		expect(push.mock.calls[0][1]).toMatchObject({ sessionAction: { kind: "wake-shell" } });
		expect(wakeTaskShell).not.toHaveBeenCalled();
		push.mockClear();
		const approved = wakeCliTask({ project, task: hibernated, requester, mode: "shell", allowAgentLatest: false });
		await answer(true);
		await expect(approved).resolves.toMatchObject({ outcome: "woke-shell" });
		expect(wakeTaskShell).toHaveBeenCalledTimes(1);
	});
});

