import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../native-task-panes", () => ({ nativeTaskPanesState: vi.fn() }));
vi.mock("../native-agent-attribution", () => ({ listNativeTaskAgents: vi.fn() }));
vi.mock("../scheduled-message-author", () => ({
	liveAgentPaneIds: vi.fn(),
	readPaneAgentIdentity: vi.fn(),
	resolveScheduledMessageAuthorPane: vi.fn(),
}));
vi.mock("../task-aux-panes", () => ({ findAuxPanes: vi.fn() }));
vi.mock("../task-terminal-backend", () => ({
	taskTerminalBackendIdentity: (task: { terminalBackend?: string }) => (task.terminalBackend === "native" ? "native" : "tmux"),
}));
vi.mock("../tmux", () => ({
	DEFAULT_TMUX_SOCKET: "dev3",
	PANE_ID_FORMAT: { sentinel: "pane-id-format" },
	taskSessionName: (id: string) => `dev3-${id}`,
	tmux: { listPanes: vi.fn(), activePaneId: vi.fn(), showOption: vi.fn() },
}));

import { listNativeTaskAgents } from "../native-agent-attribution";
import { nativeTaskPanesState } from "../native-task-panes";
import { liveAgentPaneIds, readPaneAgentIdentity, resolveScheduledMessageAuthorPane } from "../scheduled-message-author";
import { findAuxPanes } from "../task-aux-panes";
import { tmux } from "../tmux";
import { addressedAgentRefusal, agentPaneRoles, isSoleMainAgent, mainAgentPaneId, resolveMainAgentTarget } from "../agent-message-target";
import type { PaneSessionEntry, ScheduledMessageAuthor, Task } from "../../shared/types";

function entry(paneId: string | null): PaneSessionEntry {
	return { paneId, agentCmd: "claude", sessionId: null, agentId: null, configId: null };
}

/** Main agent in %1, a `+ Agent` extra in %2, the AI Review agent in %3, a shell split in %4. */
function task(panes: PaneSessionEntry[] | null = [entry("%1"), entry("%2")], extra: Partial<Task> = {}): Task {
	return { id: "task-1234abcd", projectId: "p", ...(panes ? { sessionState: { panes } } : {}), ...extra } as unknown as Task;
}

function author(paneId: string, pid = 101): ScheduledMessageAuthor {
	return { paneId, sessionId: null, paneToken: "gen-1", agentProcess: `${pid}@Mon Oct 26 09:00:00 2026` };
}

let live: string[];

beforeEach(() => {
	vi.clearAllMocks();
	live = ["%1", "%2", "%3", "%4"];
	vi.mocked(tmux.listPanes).mockImplementation(async () => live.map((paneId) => ({ paneId })) as never);
	vi.mocked(findAuxPanes).mockImplementation(async () => (live.includes("%3") ? [{ backend: "tmux", paneId: "%3" }] : []) as never);
	vi.mocked(readPaneAgentIdentity).mockImplementation(async (_t, paneId) => ({ ok: true, author: author(paneId) }));
	vi.mocked(nativeTaskPanesState).mockResolvedValue(null);
	vi.mocked(listNativeTaskAgents).mockResolvedValue([]);
});

describe("resolveMainAgentTarget — where a task-addressed message goes", () => {
	it("is the task's own agent, bound to its process, whichever pane has focus", async () => {
		await expect(resolveMainAgentTarget(task())).resolves.toEqual({ ok: true, paneId: "%1", author: author("%1") });
		// Focus is never consulted: that is the behaviour #1809 removes for messages.
		expect(tmux.activePaneId).not.toHaveBeenCalled();
		expect(tmux.showOption).not.toHaveBeenCalled();
	});

	it("refuses when the main agent exited, naming who is still running instead of picking one", async () => {
		vi.mocked(readPaneAgentIdentity).mockResolvedValueOnce({ ok: false, reason: "no-agent", detail: "the agent in pane %1 has exited" });
		const target = await resolveMainAgentTarget(task());
		expect(target.ok).toBe(false);
		if (target.ok) return;
		expect(target.detail).toContain("the task's main agent has exited (the agent in pane %1 has exited); not sent to another agent.");
		expect(target.detail).toContain("pane %2 (agent), pane %3 (review)");
		expect(target.detail).not.toContain("%4");
		expect(target.detail).toContain("--agent <handle> from `dev3 pane list --task task-123`");
	});

	it("uses the oldest tmux pane without a registry, even after a swap reorders the list, and refuses with no live pane", async () => {
		live = ["%7", "%8"];
		await expect(resolveMainAgentTarget(task(null)), "legacy task").resolves.toMatchObject({ ok: true, paneId: "%7" });
		await expect(resolveMainAgentTarget(task([entry(null), entry("%8")])), "first entry without a pane id").resolves.toMatchObject({ ok: true, paneId: "%7" });

		// swap-pane turns `0 %7, 1 %8` into `0 %8, 1 %7`; pane ids stay, and %10 sorts after %9.
		live = ["%10", "%8", "%9"];
		expect(mainAgentPaneId(task(null), live)).toBe("%8");
		await expect(resolveMainAgentTarget(task(null)), "after a swap").resolves.toMatchObject({ ok: true, paneId: "%8" });

		live = [];
		await expect(resolveMainAgentTarget(task(null)), "no live pane").resolves.toMatchObject({ ok: false, detail: expect.stringContaining("is not running") });
	});
});

describe("agentPaneRoles — the main flag", () => {
	it("never promotes an extra marked `main: false`, whatever its position, once the main entry is gone", async () => {
		const roles = await agentPaneRoles(task([{ ...entry("%2"), main: false }]));
		expect(roles.get("%2")).toBe("agent");
		expect((await agentPaneRoles(task([{ ...entry("%2"), main: false }, { ...entry("%1"), main: true }]))).get("%1")).toBe("main");
		const parkedMain = { ...entry(null), main: true, parked: true };
		expect([...(await agentPaneRoles(task([{ ...entry("%2"), main: false }, parkedMain])))]).toEqual([["%2", "agent"], ["%3", "review"]]);
	});
});

describe("addressedAgentRefusal — asked again at release", () => {
	it("is null while that agent is still in the pane, and refuses once it is gone or moved", async () => {
		vi.mocked(resolveScheduledMessageAuthorPane).mockResolvedValueOnce({ ok: true, paneId: "%3" });
		await expect(addressedAgentRefusal(task(), author("%3"), "%3"), "still there").resolves.toBeNull();
		vi.mocked(resolveScheduledMessageAuthorPane).mockResolvedValueOnce({ ok: false, detail: "the addressed agent (pane %3) is no longer running" });
		await expect(addressedAgentRefusal(task(), author("%3"), "%3"), "gone").resolves.toBe("the addressed agent (pane %3) is no longer running");
		vi.mocked(resolveScheduledMessageAuthorPane).mockResolvedValueOnce({ ok: true, paneId: "%9" });
		await expect(addressedAgentRefusal(task(), author("%3"), "%3"), "moved").resolves.toContain("moved to pane %9");
	});
});

describe("isSoleMainAgent — may a reply to this agent drop --agent?", () => {
	beforeEach(() => {
		live = ["%1", "%4"];
		vi.mocked(liveAgentPaneIds).mockResolvedValue(["%1"]);
		vi.mocked(resolveScheduledMessageAuthorPane).mockResolvedValue({ ok: true, paneId: "%1" });
	});

	it("no while another agent runs, or for a lone extra or reviewer (a task-addressed reply would reach the main agent)", async () => {
		vi.mocked(liveAgentPaneIds).mockResolvedValue(["%1", "%2"]);
		await expect(isSoleMainAgent(task(), author("%1")), "extra agent beside").resolves.toBe(false);
		vi.mocked(liveAgentPaneIds).mockResolvedValue(["%1"]);
		live = ["%1", "%3"];
		await expect(isSoleMainAgent(task([entry("%1")]), author("%1")), "reviewer beside").resolves.toBe(false);

		vi.mocked(liveAgentPaneIds).mockResolvedValue(["%2"]);
		vi.mocked(resolveScheduledMessageAuthorPane).mockResolvedValue({ ok: true, paneId: "%2" });
		await expect(isSoleMainAgent(task(), author("%2")), "lone extra").resolves.toBe(false);
		vi.mocked(liveAgentPaneIds).mockResolvedValue([]);
		await expect(isSoleMainAgent(task([entry("%1")]), author("%3")), "lone reviewer").resolves.toBe(false);
	});
});
