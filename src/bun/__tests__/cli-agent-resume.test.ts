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
	return { ResumeUnavailableError, assertResumeAccountUsable: vi.fn(), resumeTaskSession: vi.fn(), sessionStateOrLostCodexPane: vi.fn(), taskTerminalAlive: vi.fn() };
});
import { resumeCliAgent } from "../cli-agent-resume";
import { getTask } from "../data";
import { getPushMessage } from "../rpc-handlers/shared-pure";
import { assertResumeAccountUsable, ResumeUnavailableError, resumeTaskSession, sessionStateOrLostCodexPane, taskTerminalAlive } from "../rpc-handlers/tmux-pty";
import { _resetAgentRequestsForTests, createAgentRequest, pendingAgentLaunchDialogs, resolveAgentRequest, setAgentRequestLaunchChoice, voidAgentRequest } from "../agent-requests";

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
	vi.mocked(taskTerminalAlive).mockResolvedValue(false);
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

	it("touches nothing and asks nobody when the terminal is already running", async () => {
		vi.mocked(taskTerminalAlive).mockResolvedValue(true);
		await expect(resumeCliAgent({ project, task, requester, allowAgentLatest: false })).resolves.toEqual({ outcome: "already-running", taskId: task.id, seq: 7, backend: "tmux" });
		expect(push).not.toHaveBeenCalled();
		expect(resumeTaskSession).not.toHaveBeenCalled();
	});

	it.each([
		["draft", { draft: true }],
		["not-active", { status: "todo" }],
		["no-worktree", { worktreePath: null }],
	])("refuses a %s task before asking", async (reason, patch) => {
		const outcome = await resumeCliAgent({ project, task: { ...task, ...patch } as Task, requester, allowAgentLatest: false });
		expect(outcome).toMatchObject({ outcome: "unavailable", reason });
		expect(push).not.toHaveBeenCalled();
		expect(resumeTaskSession).not.toHaveBeenCalled();
	});

	it("never falls back to a fresh session or guesses: nothing saved, or a pane with no conversation id, is reported", async () => {
		vi.mocked(sessionStateOrLostCodexPane).mockResolvedValue(null);
		await expect(resumeCliAgent({ project, task, requester, allowAgentLatest: false })).resolves.toMatchObject({ outcome: "unavailable", reason: "no-saved-session" });
		expect(resumeTaskSession).not.toHaveBeenCalled();
		vi.mocked(sessionStateOrLostCodexPane).mockResolvedValue({ panes } as any);
		{
		const report = [{ index: 0, mode: "agent-latest" }];
		vi.mocked(resumeTaskSession).mockRejectedValue(new (ResumeUnavailableError as any)("session-id-unknown", "No conversation id", report));
		await expect(resumeCliAgent({ project, task, requester: null, allowAgentLatest: false })).resolves.toEqual({
			outcome: "unavailable", taskId: task.id, seq: 7, reason: "session-id-unknown", message: "No conversation id", panes: report,
		});
		}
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

	it("names the asker's own board so streamer mode masks it, even when the target sits on another board", async () => {
		const asker = { ...requester, projectId: "project-sensitive" } as Task;
		const pending = resumeCliAgent({ project, task, requester: asker, allowAgentLatest: false });
		await answer(false);
		await pending;
		expect(push.mock.calls[0][1]).toMatchObject({ requesterSeq: 9, requesterProjectId: "project-sensitive", projectId: project.id });
	});

	it("tells the dialog the main agent never started, so it offers a start again instead of a resume", async () => {
		const failed = { ...task, launchFailure: { exitCode: 2, at: "t", output: null, neverStarted: true, sessionId: "s-main" } } as Task;
		const pending = resumeCliAgent({ project, task: failed, requester, allowAgentLatest: false });
		await answer(true);
		await pending;
		const { panes } = push.mock.calls[0][1].resume;
		expect(panes[0].neverStarted).toBe(true);
		expect(panes[1].neverStarted).toBeUndefined();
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
		vi.mocked(taskTerminalAlive).mockResolvedValue(true);
		await answer(true);
		await expect(pending).resolves.toMatchObject({ outcome: "already-running" });
		expect(resumeTaskSession).not.toHaveBeenCalled();
	});

	it("refuses when the task's run changed while the dialog was open", async () => {
		const pending = resumeCliAgent({ project, task, requester, allowAgentLatest: false });
		vi.mocked(getTask).mockResolvedValue({ ...task, lifecycleStartedAt: "start-2" });
		await answer(true);
		await expect(pending).rejects.toThrow("run changed");
		expect(resumeTaskSession).not.toHaveBeenCalled();
	});

	it("joins a retry to the pending request: one dialog, one resume", async () => {
		const first = resumeCliAgent({ project, task, requester, allowAgentLatest: false });
		const retry = resumeCliAgent({ project, task, requester, allowAgentLatest: false });
		await answer(true);
		await expect(Promise.all([first, retry])).resolves.toHaveLength(2);
		expect(push.mock.calls.filter(([event]) => event === "agentLaunchRequested")).toHaveLength(1);
		expect(resumeTaskSession).toHaveBeenCalledTimes(1);
	});

	it("rejects a differing concurrent request (other latest flag or other account) instead of joining it", async () => {
		const first = resumeCliAgent({ project, task, requester, allowAgentLatest: false, accountId: "acct-2" });
		await expect(resumeCliAgent({ project, task, requester, allowAgentLatest: true, accountId: "acct-2" })).rejects.toThrow("Another resume request is pending");
		await expect(resumeCliAgent({ project, task, requester, allowAgentLatest: false, accountId: "acct-3" })).rejects.toThrow("Another resume request is pending");
		await answer(false); await first;
	});

	it("refuses to ask over another pending launch approval or without a connected app window", async () => {
		createAgentRequest("launch", task.id, project.id);
		await expect(resumeCliAgent({ project, task, requester, allowAgentLatest: false })).rejects.toThrow("Another launch approval is pending");
		{
		vi.mocked(getPushMessage).mockReturnValue(null as any);
		await expect(resumeCliAgent({ project, task, requester, allowAgentLatest: false })).rejects.toThrow("No app window is connected");
		expect(resumeTaskSession).not.toHaveBeenCalled();
		}
	});

});

describe("dev3 agent resume --account", () => {
	it("resumes a person's request directly on the requested account", async () => {
		await resumeCliAgent({ project, task, requester: null, allowAgentLatest: false, accountId: "acct-2" });
		expect(push).not.toHaveBeenCalled();
		expect(resumeTaskSession).toHaveBeenCalledWith(task.id, { refuseLive: true, refuseFresh: true, requireSessionIds: true, accountId: "acct-2" });
	});

	it("shows each pane's saved account and command, and preselects the requested one", async () => {
		const legacyMain = { ...panes[0], accountId: undefined };
		vi.mocked(sessionStateOrLostCodexPane).mockResolvedValue({ panes: [legacyMain, panes[1]] } as any);
		const pending = resumeCliAgent({ project, task: { ...task, accountId: "acct-task" }, requester, allowAgentLatest: false, accountId: null });
		await answer(true);
		await pending;
		expect(push.mock.calls[0][1].resume).toEqual({
			accountId: null,
			panes: [
				// An old snapshot's main pane launches on the task's account, so that is what it shows.
				{ agentId: "agent-1", configId: "config-1", sessionId: "s-main", accountId: "acct-task", agentCmd: "claude", agentFamily: undefined },
				{ agentId: "agent-2", configId: "config-2", sessionId: "s-extra", accountId: undefined, agentCmd: "codex", agentFamily: undefined },
			],
		});
		expect(resumeTaskSession).toHaveBeenCalledWith(task.id, expect.objectContaining({ accountId: null }));
	});

	it("resumes on the account picked in the dialog over the requested one, and on the saved accounts when nobody asked", async () => {
		const pending = resumeCliAgent({ project, task, requester, allowAgentLatest: false, accountId: "acct-2" });
		await answer(true, { variants: [], resumeAccountId: "acct-3" });
		await pending;
		expect(resumeTaskSession).toHaveBeenCalledWith(task.id, expect.objectContaining({ accountId: "acct-3" }));
		push.mockClear(); vi.mocked(resumeTaskSession).mockClear();
		{
		const pending = resumeCliAgent({ project, task, requester, allowAgentLatest: false });
		await answer(true, { variants: [] });
		await pending;
		expect(vi.mocked(resumeTaskSession).mock.calls[0][1]?.accountId).toBeUndefined();
		}
	});

	it("replays the dialog's current account pick to a client that connects late", async () => {
		const pending = resumeCliAgent({ project, task, requester, allowAgentLatest: false });
		await vi.waitFor(() => expect(push).toHaveBeenCalled());
		setAgentRequestLaunchChoice(push.mock.calls[0][1].requestId, { variants: [], resumeAccountId: "acct-3" });
		expect(pendingAgentLaunchDialogs()[0].resume?.accountId).toBe("acct-3");
		await answer(false); await pending;
	});

	it("refuses an unusable account before asking anybody", async () => {
		vi.mocked(assertResumeAccountUsable).mockRejectedValue(new ResumeUnavailableError("account-invalid", "Auto picks an account for a new conversation"));
		const outcome = await resumeCliAgent({ project, task, requester, allowAgentLatest: false, accountId: "auto" });
		expect(outcome).toMatchObject({ outcome: "unavailable", reason: "account-invalid" });
		expect(push).not.toHaveBeenCalled();
		expect(resumeTaskSession).not.toHaveBeenCalled();
	});

	it("checks the account picked in the dialog before resuming", async () => {
		vi.mocked(assertResumeAccountUsable).mockImplementation(async (accountId) => {
			if (accountId === "acct-gone") throw new ResumeUnavailableError("account-invalid", "Unknown Claude account: acct-gone");
			return "/dir";
		});
		const pending = resumeCliAgent({ project, task, requester, allowAgentLatest: false, accountId: "acct-2" });
		await answer(true, { variants: [], resumeAccountId: "acct-gone" });
		await expect(pending).resolves.toMatchObject({ outcome: "unavailable", reason: "account-invalid" });
		expect(resumeTaskSession).not.toHaveBeenCalled();
	});

});

describe("dev3 agent resume --as-sender", () => {
	it("asks the user through the same dialog, naming the external sender", async () => {
		const sender = { senderId: "openclaw:home:main", label: "OpenClaw main (home)" };
		const pending = resumeCliAgent({ project, task, requester: sender, allowAgentLatest: false });
		await vi.waitFor(() => expect(push).toHaveBeenCalledWith("agentLaunchRequested", expect.anything()));
		expect(push.mock.calls[0][1]).toMatchObject({ requesterSender: sender, requesterTitle: "OpenClaw main (home)", resume: expect.anything() });
		expect(push.mock.calls[0][1].requesterProjectId).toBeUndefined();
		resolveAgentRequest(push.mock.calls[0][1].requestId, { approved: true } as any);
		await expect(pending).resolves.toEqual({ outcome: "resumed", resume: resumed });
	});
});
