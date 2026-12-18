import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";
import { encodeAgentHandle } from "../../shared/agent-handle";

vi.mock("../settings", () => ({ loadSettings: vi.fn(async () => ({ agentLaunchAutoApproveMinutes: 5 })), loadSettingsSync: vi.fn(() => ({})) }));
vi.mock("../data", () => ({ getTask: vi.fn() }));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: vi.fn() }));
vi.mock("../main-agent", () => ({ mainAgentRefusal: vi.fn(async () => null), setMainAgentPane: vi.fn() }));
vi.mock("../extra-agent-exit", () => ({ extraAgentLabel: vi.fn(async () => "Codex / High") }));
vi.mock("../scheduled-message-author", () => ({
	AGENT_IDENTITY_UNSUPPORTED_DETAIL: "agent identity cannot be verified on Windows yet",
	resolveScheduledMessageAuthorPane: vi.fn(),
}));
import { promoteCliAgent } from "../cli-agent-promote";
import { getTask } from "../data";
import { getPushMessage } from "../rpc-handlers/shared-pure";
import { mainAgentRefusal, setMainAgentPane } from "../main-agent";
import { resolveScheduledMessageAuthorPane } from "../scheduled-message-author";
import { _resetAgentRequestsForTests, resolveAgentRequest } from "../agent-requests";

const project = { id: "project-1", name: "Fixture", path: "/repo" } as Project;
const task = {
	id: "task-1", projectId: project.id, seq: 7, title: "Fixture task", status: "in-progress", worktreePath: "/repo/wt", lifecycleStartedAt: "start-1",
	sessionState: { panes: [{ paneId: "%1", main: true, agentCmd: "claude", sessionId: "s1", agentId: null, configId: null }, { paneId: "%2", main: false, agentCmd: "codex", sessionId: "s2", agentId: null, configId: null }] },
} as unknown as Task;
const push = vi.fn();
const made = { outcome: "made-main", taskId: task.id, seq: 7, paneId: "%2", previousPaneId: "%1", agent: "Codex / High", already: false } as const;

const promote = (overrides: Partial<Parameters<typeof promoteCliAgent>[0]> = {}) =>
	promoteCliAgent({ project, task, requester: task, selfPaneId: "%2", agentHandle: null, ...overrides });

beforeEach(() => {
	vi.clearAllMocks(); _resetAgentRequestsForTests();
	vi.mocked(getPushMessage).mockReturnValue(push);
	vi.mocked(getTask).mockResolvedValue(task);
	vi.mocked(mainAgentRefusal).mockResolvedValue(null);
	vi.mocked(setMainAgentPane).mockResolvedValue(made);
});
afterEach(() => _resetAgentRequestsForTests());

describe("dev3 agent promote", () => {
	it("asks the user before an agent changes the main agent, then applies it", async () => {
		const pending = promote();
		await vi.waitFor(() => expect(push).toHaveBeenCalledWith("agentLaunchRequested", expect.objectContaining({ sessionAction: { kind: "make-main", paneId: "%2", agentLabel: "Codex / High" } })));
		expect(setMainAgentPane).not.toHaveBeenCalled();
		resolveAgentRequest(push.mock.calls[0][1].requestId, { approved: true });
		await expect(pending).resolves.toEqual(made);
		expect(setMainAgentPane).toHaveBeenCalledWith(project, task, "%2");
	});

	it("changes nothing when the user declines", async () => {
		const pending = promote();
		await vi.waitFor(() => expect(push).toHaveBeenCalled());
		resolveAgentRequest(push.mock.calls[0][1].requestId, { approved: false });
		await expect(pending).resolves.toMatchObject({ outcome: "declined" });
		expect(setMainAgentPane).not.toHaveBeenCalled();
	});

	it("acts directly for a person at a terminal, on the pane the handle names", async () => {
		vi.mocked(resolveScheduledMessageAuthorPane).mockResolvedValue({ ok: true, paneId: "%2" } as never);
		const handle = encodeAgentHandle({ paneId: "%2", sessionId: null, paneToken: "token", agentProcess: "77@Mon Jan 1 00:00:00 2024" });
		await expect(promote({ requester: null, selfPaneId: null, agentHandle: handle })).resolves.toEqual(made);
		expect(push).not.toHaveBeenCalled();
		expect(setMainAgentPane).toHaveBeenCalledWith(project, task, "%2");
	});

	it("refuses without asking when the pane cannot be main", async () => {
		vi.mocked(mainAgentRefusal).mockResolvedValue("Pane %2 is a bug hunter");
		await expect(promote()).resolves.toEqual({ outcome: "refused", message: "Pane %2 is a bug hunter" });
		expect(push).not.toHaveBeenCalled();
		expect(setMainAgentPane).not.toHaveBeenCalled();
	});

	it("does not ask about the pane that is already main", async () => {
		await promote({ selfPaneId: "%1" });
		expect(push).not.toHaveBeenCalled();
		expect(setMainAgentPane).toHaveBeenCalledWith(project, task, "%1");
	});

	it("refuses a shell with no pane id, and another task's pane without --agent", async () => {
		await expect(promote({ selfPaneId: null })).resolves.toMatchObject({ outcome: "refused", message: expect.stringContaining("no pane id") });
		await expect(promote({ requester: { ...task, id: "other" } as Task })).resolves.toMatchObject({ outcome: "refused", message: expect.stringContaining("pass --agent") });
	});
});
