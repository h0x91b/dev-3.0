import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";
vi.mock("../settings", () => ({ loadSettings: vi.fn(async () => ({ agentLaunchAutoApproveMinutes: 0 })), loadSettingsSync: vi.fn(() => ({})) }));
vi.mock("../data", () => ({ getTask: vi.fn() }));
vi.mock("../task-workspace-guard", () => ({ assertTaskWorkspacePresent: vi.fn() }));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: vi.fn() }));
vi.mock("../rpc-handlers/tmux-pty", () => {
	class ResumeUnavailableError extends Error {
		constructor(readonly reason: string, message: string, readonly panes?: unknown[]) { super(message); }
	}
	return { ResumeUnavailableError, assertResumeAccountUsable: vi.fn(), forgetClosedAgentPanes: vi.fn(), resumeTaskSession: vi.fn(), sessionStateOrLostCodexPane: vi.fn(), taskTerminalInUse: vi.fn() };
});
import { resumeCliAgent } from "../cli-agent-resume";
import { getTask } from "../data";
import { getPushMessage } from "../rpc-handlers/shared-pure";
import { assertResumeAccountUsable, resumeTaskSession, sessionStateOrLostCodexPane, taskTerminalInUse } from "../rpc-handlers/tmux-pty";
import { _resetAgentRequestsForTests, resolveAgentRequest, voidAgentRequest } from "../agent-requests";

const project = { id: "project-1", name: "Fixture", path: "/repo" } as Project;
const panes = [
	{ agentCmd: "claude", agentId: "agent-1", configId: "config-1", sessionId: "s-main", accountId: "acct-1" },
	{ agentCmd: "codex", agentId: "agent-2", configId: "config-2", sessionId: "s-extra" },
];
const task = { id: "task-1", projectId: project.id, seq: 7, title: "Fixture task", status: "in-progress", worktreePath: "/repo/wt", lifecycleStartedAt: "start-1", sessionState: { panes } } as Task;
const requester = { ...task, id: "task-2", seq: 9, title: "Coordinator" } as Task;
const resumed = { taskId: task.id, seq: 7, projectId: project.id, backend: "tmux" as const, tmux: { socket: "dev3", session: "dev3-task-1" }, woke: false, panes: [] };
const push = vi.fn();

beforeEach(() => {
	vi.clearAllMocks(); _resetAgentRequestsForTests();
	vi.mocked(getPushMessage).mockReturnValue(push);
	vi.mocked(getTask).mockResolvedValue(task);
	vi.mocked(taskTerminalInUse).mockResolvedValue(false);
	vi.mocked(assertResumeAccountUsable).mockResolvedValue("/claude-config");
	vi.mocked(sessionStateOrLostCodexPane).mockResolvedValue({ panes } as any);
	vi.mocked(resumeTaskSession).mockResolvedValue({ kind: "resumed", url: "ws://x", result: resumed });
});
afterEach(() => _resetAgentRequestsForTests());

async function answer(approved: boolean, launch?: unknown) {
	await vi.waitFor(() => expect(push).toHaveBeenCalledWith("agentLaunchRequested", expect.anything()));
	resolveAgentRequest(push.mock.calls[0][1].requestId, { approved, launch } as any);
}

describe("dev3 agent resume", () => {
	it("resumes directly through the managed path when a person runs it, letting the harness pick its latest only when asked", async () => {
		await expect(resumeCliAgent({ project, task, requester: null, allowAgentLatest: false })).resolves.toEqual({ outcome: "resumed", resume: resumed });
		expect(push).not.toHaveBeenCalled();
		expect(resumeTaskSession).toHaveBeenCalledWith(task.id, { refuseLive: true, refuseFresh: true, requireSessionIds: true });
		await resumeCliAgent({ project, task, requester: null, allowAgentLatest: true });
		expect(resumeTaskSession).toHaveBeenLastCalledWith(task.id, { refuseLive: true, refuseFresh: true, requireSessionIds: false });
	});

	it("asks another task's agent's request through the launch dialog with the saved panes and no agent choice", async () => {
		const pending = resumeCliAgent({ project, task, requester, allowAgentLatest: false });
		await answer(true, { variants: [{ agentId: "other", configId: "other" }] });
		await expect(pending).resolves.toEqual({ outcome: "resumed", resume: resumed });
		const request = push.mock.calls[0][1];
		expect(request).toMatchObject({ requesterSeq: 9, canAddVariants: false, resume: { panes: [
			{ agentId: "agent-1", configId: "config-1", sessionId: "s-main" },
			{ agentId: "agent-2", configId: "config-2", sessionId: "s-extra" },
		] } });
		expect(request.spawn).toBeUndefined();
		// The dialog's agent pick never reaches the resume.
		expect(resumeTaskSession).toHaveBeenCalledWith(task.id, { refuseLive: true, refuseFresh: true, requireSessionIds: true });
	});

	it("resumes nothing when declined, or when the run ended before an answer", async () => {
		const declined = resumeCliAgent({ project, task, requester, allowAgentLatest: false });
		await answer(false);
		await expect(declined).resolves.toEqual({ outcome: "declined", taskId: task.id, seq: 7 });
		push.mockClear();
		const voided = resumeCliAgent({ project, task, requester, allowAgentLatest: false });
		await vi.waitFor(() => expect(push).toHaveBeenCalled());
		voidAgentRequest("launch", task.id);
		await expect(voided).resolves.toEqual({ outcome: "declined", taskId: task.id, seq: 7, stale: true });
		expect(resumeTaskSession).not.toHaveBeenCalled();
	});

	it("re-checks after approval: a session resumed from the app meanwhile is left alone", async () => {
		const pending = resumeCliAgent({ project, task, requester, allowAgentLatest: false });
		await vi.waitFor(() => expect(push).toHaveBeenCalled());
		vi.mocked(taskTerminalInUse).mockResolvedValue(true);
		await answer(true);
		await expect(pending).resolves.toMatchObject({ outcome: "already-running" });
		expect(resumeTaskSession).not.toHaveBeenCalled();
	});
});

