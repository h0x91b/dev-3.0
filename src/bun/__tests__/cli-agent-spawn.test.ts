import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";
vi.mock("../agents", async (importOriginal) => ({
	...(await importOriginal<typeof import("../agents")>()),
	getAllAgents: vi.fn(),
}));
vi.mock("../settings", () => ({ loadSettings: vi.fn(async () => ({ defaultAgentId: "agent-1", defaultConfigId: "config-1", agentLaunchAutoApproveMinutes: 0 })), loadSettingsSync: vi.fn(() => ({})) }));
vi.mock("../data", () => ({ getTask: vi.fn() }));
vi.mock("../agent-accounts", () => ({ listAgentAccounts: vi.fn(async () => ({ codex: { accounts: [{ id: "slot-1" }] } })) }));
vi.mock("../rpc-handlers/settings-config", () => ({ settingsConfigHandlers: { checkAgentAvailability: vi.fn(async () => [{ agentId: "agent-1", installed: true }]) } }));
vi.mock("../rpc-handlers/tmux-pty", () => ({ tmuxPtyHandlers: { spawnAgentInTask: vi.fn() }, taskTerminalAlive: vi.fn(async () => true) }));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: vi.fn() }));
import { spawnCliAgent } from "../cli-agent-spawn";
import { getAllAgents } from "../agents";
import { getTask } from "../data";
import { taskTerminalAlive, tmuxPtyHandlers } from "../rpc-handlers/tmux-pty";
import { settingsConfigHandlers } from "../rpc-handlers/settings-config";
import { loadSettings } from "../settings";
import { getPushMessage } from "../rpc-handlers/shared-pure";
import { listAgentAccounts } from "../agent-accounts";
import { AGENT_REQUEST_ABANDON_GRACE_MS, _resetAgentRequestsForTests, createAgentRequest, pendingLaunchTarget, resolveAgentRequest, runAsCliCall } from "../agent-requests";
const project = { id: "project-1", name: "Fixture", path: "/repo" } as Project;
const task = { id: "task-1", projectId: project.id, seq: 1, title: "Fixture task", status: "in-progress", worktreePath: "/repo/wt", lifecycleStartedAt: "start-1" } as Task;
const push = vi.fn();
const options = (requester: Task | null = task) => ({ project, task, requester, choice: { agentId: "agent-1", configId: "config-1" }, handoff: false, prompt: "Review only" });
beforeEach(() => {
	vi.clearAllMocks(); _resetAgentRequestsForTests();
	vi.mocked(loadSettings).mockResolvedValue({ defaultAgentId: "agent-1", defaultConfigId: "config-1", agentLaunchAutoApproveMinutes: 0 } as any);
	vi.mocked(listAgentAccounts).mockResolvedValue({ codex: { accounts: [{ id: "slot-1" }] } } as any);
	vi.mocked(getAllAgents).mockResolvedValue([{ id: "agent-1", baseCommand: "codex", name: "Fixture", configurations: [{ id: "config-1" }], defaultConfigId: "config-1" }] as any);
	vi.mocked(getTask).mockResolvedValue(task);
	vi.mocked(getPushMessage).mockReturnValue(push);
	vi.mocked(settingsConfigHandlers.checkAgentAvailability).mockResolvedValue([{ agentId: "agent-1", installed: true }] as any);
	vi.mocked(tmuxPtyHandlers.spawnAgentInTask).mockResolvedValue({ paneId: "%9", backend: "tmux", agentId: "agent-1", configId: "config-1", handoff: null, main: false, closingSource: null });
});
afterEach(() => _resetAgentRequestsForTests());
async function answer(approved: boolean, launch?: any) {
	await vi.waitFor(() => expect(push).toHaveBeenCalledWith("agentLaunchRequested", expect.anything()));
	resolveAgentRequest(push.mock.calls[0][1].requestId, { approved, launch });
}
describe("managed CLI agent spawning", () => {
	it("asks before a terminal agent joins a dev3 task with no terminal yet, saying dev3 stays primary", async () => {
		const dev3 = { ...task, agentId: "builtin-dev3" } as Task;
		vi.mocked(getTask).mockResolvedValue(dev3);
		vi.mocked(taskTerminalAlive).mockResolvedValue(false);
		const pending = spawnCliAgent({ ...options(), task: dev3 });
		await answer(true);
		expect(push.mock.calls[0][1]).toMatchObject({ spawn: { choice: { agentId: "agent-1" }, joinsDev3: true } });
		expect(await pending).toMatchObject({ approved: true, spawn: { paneId: "%9" } });
		expect(tmuxPtyHandlers.spawnAgentInTask).toHaveBeenCalledWith(expect.objectContaining({ taskId: task.id, agentId: "agent-1", handoff: false }));
		vi.mocked(taskTerminalAlive).mockResolvedValue(true);
	});
	it("starts nothing in a dev3 task when the user declines, and never tells an ordinary task it joins dev3", async () => {
		const dev3 = { ...task, agentId: "builtin-dev3" } as Task;
		vi.mocked(getTask).mockResolvedValue(dev3);
		const pending = spawnCliAgent({ ...options(), task: dev3 });
		await answer(false);
		expect(await pending).toEqual({ approved: false });
		expect(tmuxPtyHandlers.spawnAgentInTask).not.toHaveBeenCalled();
		vi.mocked(getTask).mockResolvedValue(task);
		push.mockClear();
		const plain = spawnCliAgent(options());
		await answer(false);
		await plain;
		expect(push.mock.calls[0][1].spawn.joinsDev3).toBeUndefined();
	});
	it("does not reuse a task-start approval for an extra pane", async () => {
		const activation = createAgentRequest("launch", task.id, project.id);
		const outcome = spawnCliAgent(options()).catch((error: unknown) => error);
		await vi.waitFor(() => expect(settingsConfigHandlers.checkAgentAvailability).toHaveBeenCalled());
		resolveAgentRequest(activation.requestId, { approved: true });
		expect(await outcome).toEqual(expect.objectContaining({ message: expect.stringContaining("Another launch approval") }));
		expect(tmuxPtyHandlers.spawnAgentInTask).not.toHaveBeenCalled();
	});
	it("joins retries without opening two panes for one approval, and rejects a different simultaneous spawn", async () => {
		const first = spawnCliAgent(options()); const second = spawnCliAgent(options());
		await expect(spawnCliAgent({ ...options(), prompt: "Different" })).rejects.toThrow("Another agent spawn");
		await answer(true); await Promise.all([first, second]);
		expect(tmuxPtyHandlers.spawnAgentInTask).toHaveBeenCalledTimes(1);
	});
	it("keeps the request when a second identical spawn joined before it existed, and withdraws it once the last caller leaves", async () => {
		const first = new AbortController();
		const second = new AbortController();
		const firstSpawn = runAsCliCall(first.signal, () => spawnCliAgent(options()));
		const joinedSpawn = runAsCliCall(second.signal, () => spawnCliAgent(options()));
		await vi.waitFor(() => expect(push).toHaveBeenCalledWith("agentLaunchRequested", expect.anything()));
		const requestId = push.mock.calls[0][1].requestId;
		vi.useFakeTimers();
		try {
			first.abort();
			vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS * 3);
			expect(pendingLaunchTarget(requestId)).not.toBeNull();

			second.abort();
			vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS);
			expect(pendingLaunchTarget(requestId)).toBeNull();
			expect(push).toHaveBeenCalledWith("agentRequestResolved", expect.objectContaining({ requestId }));
		} finally {
			vi.useRealTimers();
		}
		await Promise.allSettled([firstSpawn, joinedSpawn]);
		expect(tmuxPtyHandlers.spawnAgentInTask).not.toHaveBeenCalled();
	});
	it("does not turn a reset task into a launch on an unapproved new run", async () => {
		const pending = spawnCliAgent(options());
		vi.mocked(getTask).mockResolvedValue({ ...task, lifecycleStartedAt: "start-2" });
		const assertion = expect(pending).rejects.toThrow("run changed"); await answer(true); await assertion;
		expect(tmuxPtyHandlers.spawnAgentInTask).not.toHaveBeenCalled();
	});
	it("runs a human CLI launch directly and preserves the native result", async () => {
		vi.mocked(tmuxPtyHandlers.spawnAgentInTask).mockResolvedValue({ paneId: "native-9", backend: "native", agentId: "agent-1", configId: "config-1", handoff: null, main: false, closingSource: null });
		expect(await spawnCliAgent(options(null))).toMatchObject({ spawn: { backend: "native" } });
		expect(push).not.toHaveBeenCalled();
	});
});
