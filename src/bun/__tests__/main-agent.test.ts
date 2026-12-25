import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaneSessionEntry, Project, Task } from "../../shared/types";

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
import { getPushMessage } from "../rpc-handlers/shared-pure";
import { taskTerminalBackendIdentity } from "../task-terminal-backend";
import { _resetMainAgentChoicesCacheForTests, mainAgentRefusal, setMainAgentPane } from "../main-agent";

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

	it("refuses a pane whose exit was scheduled while its agent was being identified", async () => {
		vi.mocked(readPaneAgentIdentity).mockImplementationOnce(async () => {
			vi.mocked(scheduledExtraAgentExitWait).mockReturnValue("turn-end");
			return { ok: true } as never;
		});
		const before = stored.sessionState;
		await expect(setMainAgentPane(project, stored, "%4")).resolves.toMatchObject({ outcome: "refused" });
		expect(stored.sessionState).toEqual(before);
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
});

