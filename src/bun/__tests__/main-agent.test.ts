import { setOwnHarnessEnabled } from "../harness-visibility";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaneSessionEntry, Project, Task } from "../../shared/types";
import { MAIN_AGENT_NATIVE_REFUSAL } from "../../shared/main-agent";

let stored: Task;
vi.mock("../data", () => ({
	updateTaskWith: vi.fn(async (_project: unknown, _taskId: string, mutator: (task: Task) => { updates: Partial<Task>; result: unknown }) => {
		const { updates, result } = mutator(stored);
		stored = { ...stored, ...updates };
		return { task: stored, result };
	}),
}));
vi.mock("../tmux", () => ({
	DEFAULT_TMUX_SOCKET: "dev3",
	PANE_ID_FORMAT: "#{pane_id}",
	taskSessionName: (id: string) => `dev3-${id}`,
	tmux: { listPanes: vi.fn() },
}));
vi.mock("../scheduled-message-author", () => ({ readPaneAgentIdentity: vi.fn(), exitedAgentPaneIds: vi.fn(async () => []) }));
vi.mock("../extra-agent-exit", () => ({
	agentLabelFrom: vi.fn(() => "Claude"),
	extraAgentLabel: vi.fn(async () => "Claude"),
	scheduledExtraAgentExitWait: vi.fn(() => null),
}));
vi.mock("../agents", () => ({ getAllAgents: vi.fn(async () => []) }));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: vi.fn() }));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: vi.fn(() => "tmux") }));

import { tmux } from "../tmux";
import { exitedAgentPaneIds, readPaneAgentIdentity } from "../scheduled-message-author";
import { scheduledExtraAgentExitWait } from "../extra-agent-exit";
import { getAllAgents } from "../agents";
import { getPushMessage } from "../rpc-handlers/shared-pure";
import { taskTerminalBackendIdentity } from "../task-terminal-backend";
import { MAIN_AGENT_CHOICES_TTL_MS, _resetMainAgentChoicesCacheForTests, mainAgentChoices, invalidateMainAgentChoices, mainAgentRefusal, setMainAgentPane } from "../main-agent";

const project = { id: "p1", name: "Fixture", path: "/repo" } as Project;
const pane = (paneId: string, extra: Partial<PaneSessionEntry> = {}): PaneSessionEntry => ({
	paneId, agentCmd: "claude", sessionId: `s-${paneId}`, agentId: `agent-${paneId}`, configId: `config-${paneId}`, main: false, ...extra,
});
const baseTask = (panes: PaneSessionEntry[]) => ({ id: "task-1", projectId: "p1", seq: 4, agentId: "agent-%1", configId: "config-%1", sessionState: { panes } }) as unknown as Task;
const push = vi.fn();

beforeEach(() => {
	vi.clearAllMocks();
	_resetMainAgentChoicesCacheForTests();
	vi.mocked(exitedAgentPaneIds).mockResolvedValue([]);
	vi.mocked(scheduledExtraAgentExitWait).mockReturnValue(null);
	vi.mocked(getPushMessage).mockReturnValue(push);
	vi.mocked(taskTerminalBackendIdentity).mockReturnValue("tmux");
	vi.mocked(tmux.listPanes).mockResolvedValue([{ paneId: "%1" }, { paneId: "%4" }, { paneId: "%6" }] as never);
	vi.mocked(readPaneAgentIdentity).mockResolvedValue({ ok: true } as never);
	stored = baseTask([pane("%1", { main: true }), pane("%4"), pane("%6", { hunter: true })]);
});

describe("setMainAgentPane", () => {
	it("moves the role to the chosen pane, puts it first for resume, and makes its agent the task's", async () => {
		const outcome = await setMainAgentPane(project, stored, "%4");

		expect(outcome).toMatchObject({ outcome: "made-main", paneId: "%4", previousPaneId: "%1", already: false });
		expect(stored.sessionState?.panes.map((p) => [p.paneId, p.main])).toEqual([["%4", true], ["%1", false], ["%6", false]]);
		expect(stored).toMatchObject({ agentId: "agent-%4", configId: "config-%4" });
		expect(push).toHaveBeenCalledWith("taskUpdated", expect.objectContaining({ projectId: "p1" }));
	});

	it("promotes the original terminal back from a chat even when the pane already has main set", async ({ onTestFinished }) => {
		setOwnHarnessEnabled(true);
		onTestFinished(() => setOwnHarnessEnabled(false));
		stored = { ...stored, primaryChatId: "chat" };
		const panes = stored.sessionState;
		vi.mocked(readPaneAgentIdentity).mockResolvedValueOnce({ ok: false, reason: "unknown", detail: "missing" });
		await expect(setMainAgentPane(project, stored, "%1")).resolves.toMatchObject({ outcome: "refused" });
		expect(stored.primaryChatId).toBe("chat");
		await expect(setMainAgentPane(project, stored, "%1")).resolves.toMatchObject({ outcome: "made-main", previousPaneId: null, already: false });
		expect(stored.primaryChatId).toBeNull();
		expect(stored.sessionState).toEqual(panes);
		expect(push).toHaveBeenCalledTimes(1);
	});

	it.each(["%4", "%1"])("drops a chat's pending promotion when the user picks %s", async (paneId) => {
		stored = { ...stored, harnessChats: [{ id: "c", configId: "x", accountId: "a", accountLabel: "A", promoteOnHandoff: { from: null } }] };
		await expect(setMainAgentPane(project, stored, paneId)).resolves.toMatchObject({ outcome: "made-main" });
		expect(stored.harnessChats?.[0]).not.toHaveProperty("promoteOnHandoff");
		expect(push).toHaveBeenCalledWith("taskUpdated", expect.anything());
	});

	it("refuses a pane whose exit was scheduled while its agent was being identified", async () => {
		vi.mocked(readPaneAgentIdentity).mockImplementationOnce(async () => {
			vi.mocked(scheduledExtraAgentExitWait).mockReturnValue("turn-end");
			return { ok: true } as never;
		});
		const before = stored.sessionState;
		await expect(setMainAgentPane(project, stored, "%4")).resolves.toMatchObject({ outcome: "refused" });
		expect(stored.sessionState).toEqual(before);
	});

	it("changes nothing for the pane that is already main", async () => {
		const before = stored;
		await expect(setMainAgentPane(project, stored, "%1")).resolves.toMatchObject({ outcome: "made-main", already: true });
		expect(stored.sessionState).toEqual(before.sessionState);
		expect(push).not.toHaveBeenCalled();
	});

	it("refuses a bug hunter, an unknown pane, a dead pane and a pane whose agent exited", async () => {
		expect(await mainAgentRefusal(stored, "%6")).toMatch(/bug hunter/);
		expect(await mainAgentRefusal(stored, "%9")).toMatch(/not an agent pane/);
		vi.mocked(tmux.listPanes).mockResolvedValue([{ paneId: "%1" }] as never);
		expect(await mainAgentRefusal(stored, "%4")).toMatch(/no longer running/);
		vi.mocked(tmux.listPanes).mockResolvedValue([{ paneId: "%1" }, { paneId: "%4" }] as never);
		vi.mocked(readPaneAgentIdentity).mockResolvedValue({ ok: false, reason: "no-agent", detail: "gone" } as never);
		expect(await mainAgentRefusal(stored, "%4")).toMatch(/has exited/);
		await expect(setMainAgentPane(project, stored, "%4")).resolves.toMatchObject({ outcome: "refused" });
		expect(stored.sessionState?.panes[0].paneId).toBe("%1");
	});

	it("refuses a pane whose exit is already scheduled", async () => {
		vi.mocked(scheduledExtraAgentExitWait).mockImplementation((_taskId, paneId) => (paneId === "%4" ? "turn-end" : null));
		expect(await mainAgentRefusal(stored, "%4")).toMatch(/closing after its current turn/);
		await expect(setMainAgentPane(project, stored, "%4")).resolves.toMatchObject({ outcome: "refused" });
		expect(stored.sessionState?.panes[0].paneId).toBe("%1");
	});

	it("re-checks the pane under the update lock", async () => {
		const read = stored;
		stored = baseTask([pane("%1", { main: true }), pane("%4", { parked: true }), pane("%6", { hunter: true })]);
		await expect(setMainAgentPane(project, read, "%4")).resolves.toMatchObject({ outcome: "refused", message: expect.stringMatching(/changed while it was being chosen/) });
		expect(stored.sessionState?.panes[0].paneId).toBe("%1");
		expect(push).not.toHaveBeenCalled();
	});

	it("refuses the AI Review agent and the native backend", async () => {
		stored = baseTask([pane("%1", { main: true }), pane("%4", { columnAgent: true })]);
		expect(await mainAgentRefusal(stored, "%4")).toMatch(/AI Review/);
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		expect(await mainAgentRefusal(stored, "%1")).toBe(MAIN_AGENT_NATIVE_REFUSAL);
	});
});

describe("mainAgentChoices", () => {
	it("lists live agent panes, main marked, without hunters", async () => {
		const choices = await mainAgentChoices(stored, ["%1", "%4", "%6"]);
		expect(choices?.map((c) => [c.paneId, c.main])).toEqual([["%1", true], ["%4", false]]);
	});

	it("offers nothing with a single live agent", async () => {
		expect(await mainAgentChoices(stored, ["%1", "%6"])).toBeUndefined();
	});

	it("leaves out an extra whose agent exited, and offers nothing when only the main is left", async () => {
		vi.mocked(exitedAgentPaneIds).mockResolvedValue(["%4"]);
		expect(await mainAgentChoices(stored, ["%1", "%4", "%6"])).toBeUndefined();
		expect(exitedAgentPaneIds).toHaveBeenCalledWith(stored, ["%4"]);
	});

	it("keeps the answer while the panes stay the same, and asks again when they change or it expires", async () => {
		vi.useFakeTimers();
		try {
			await mainAgentChoices(stored, ["%1", "%4"]);
			await mainAgentChoices(stored, ["%1", "%4"]);
			expect(getAllAgents).toHaveBeenCalledTimes(1);
			expect(exitedAgentPaneIds).toHaveBeenCalledTimes(1);

			const promoted = baseTask([pane("%4", { main: true }), pane("%1"), pane("%6", { hunter: true })]);
			const choices = await mainAgentChoices(promoted, ["%1", "%4"]);
			expect(choices?.map((c) => [c.paneId, c.main])).toEqual([["%4", true], ["%1", false]]);
			expect(getAllAgents).toHaveBeenCalledTimes(2);

			vi.advanceTimersByTime(MAIN_AGENT_CHOICES_TTL_MS);
			await mainAgentChoices(promoted, ["%1", "%4"]);
			expect(getAllAgents).toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});
});

it("reports a sole terminal and then its exit as long as a dev3 chat is primary", async ({ onTestFinished }) => {
	setOwnHarnessEnabled(true);
	onTestFinished(() => setOwnHarnessEnabled(false));
	stored = { ...stored, primaryChatId: "chat" };
	expect(await mainAgentChoices(stored, ["%1"])).toEqual([{ paneId: "%1", main: false, agent: "Claude" }]);
	vi.mocked(exitedAgentPaneIds).mockResolvedValue(["%1"]);
	invalidateMainAgentChoices(stored.id);
	expect(await mainAgentChoices(stored, ["%1"])).toEqual([]);
	expect(await mainAgentChoices(stored, [])).toEqual([]);
});
