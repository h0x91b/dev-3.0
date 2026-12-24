import { setOwnHarnessEnabled } from "../harness-visibility";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types";

const H = vi.hoisted(() => ({
	stored: new Map<string, Record<string, unknown>>(),
	push: vi.fn(),
}));

vi.mock("../data", () => ({
	loadProjects: vi.fn(async () => [{ id: "p1", name: "P", path: "/x/repo" }]),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasks: vi.fn(async () => [...H.stored.values()]),
	// Runs the mutator against the stored row, like the real read-modify-write under the lock.
	updateTaskWith: vi.fn(async (_project: unknown, id: string, mutator: (t: unknown) => { updates: Record<string, unknown> }) => {
		const current = H.stored.get(id)!;
		const { updates } = mutator(current);
		const next = { ...current, ...updates };
		H.stored.set(id, next);
		return { task: next, result: null };
	}),
}));
vi.mock("../scheduled-message-author", () => ({
	taskMainAgentLiveness: vi.fn(async () => "exited"),
	processTable: vi.fn(async () => ({ parentOf: new Map(), childrenOf: new Map(), cmdlines: new Map() })),
}));
vi.mock("../agent-loss-live", () => ({ agentLoss: { observe: vi.fn(), wasAlive: vi.fn(() => true) } }));
vi.mock("../agent-session-receipts", () => ({ latestAgentLaunch: vi.fn(() => null) }));
vi.mock("../native-task-panes", () => ({ nativeTaskPanesAlive: vi.fn() }));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: () => "tmux" }));
vi.mock("../tmux", () => ({ DEFAULT_TMUX_SOCKET: "dev3", taskSessionName: (id: string) => `dev3-${id}`, tmux: { hasSession: vi.fn(async () => true) } }));
vi.mock("../rpc-handlers", () => ({ getPushMessage: vi.fn(() => H.push) }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

import * as data from "../data";
import { agentLoss } from "../agent-loss-live";
import { latestAgentLaunch } from "../agent-session-receipts";
import { tmux } from "../tmux";
import { processTable, taskMainAgentLiveness } from "../scheduled-message-author";
import { agentExitDecision, applyDecision, isAgentExitCandidate, probeAgentExitsSoon, startAgentExitProbe, stopAgentExitProbe } from "../agent-exit-probe";

const project = { id: "p1", name: "P", path: "/x/repo" } as never;
const FLAG = "2026-11-13T10:00:00.000Z";

function task(over: Partial<Task> = {}): Task {
	return {
		id: "t1",
		seq: 1,
		title: "T",
		status: "in-progress",
		worktreePath: "/wt/t1",
		sessionState: { panes: [{ paneId: "%1", agentCmd: "claude" }] },
		...over,
	} as unknown as Task;
}

beforeEach(() => {
	H.stored.clear();
	H.push.mockClear();
	vi.mocked(data.updateTaskWith).mockClear();
	vi.mocked(processTable).mockClear();
	vi.mocked(taskMainAgentLiveness).mockReset();
});
afterEach(() => stopAgentExitProbe());

describe("agentExitDecision", () => {
	it("does not mark a promoted chat exited when the former terminal process exits", ({ onTestFinished }) => {
		setOwnHarnessEnabled(true);
		onTestFinished(() => setOwnHarnessEnabled(false));
		expect(agentExitDecision(task({ primaryChatId: "chat" }), "exited")).toBe("keep");
	});

	it("marks, keeps, clears or leaves a task alone according to the probed liveness", () => {
		expect(agentExitDecision(task(), "exited"), "marks a candidate whose agent exited").toBe("mark");
		expect(agentExitDecision(task({ agentExitedAt: FLAG }), "exited"), "keeps an existing mark while the agent stays exited").toBe("keep");
		expect(agentExitDecision(task({ agentExitedAt: FLAG }), "alive"), "clears the mark once the agent runs again").toBe("clear");
		expect(agentExitDecision(task(), "alive"), "leaves a running task unmarked").toBe("keep");
		expect(agentExitDecision(task(), "unknown"), "never changes anything on unknown").toBe("keep");
		expect(agentExitDecision(task({ agentExitedAt: FLAG }), "unknown"), "never changes anything on unknown").toBe("keep");
		expect(agentExitDecision(task({ hibernated: true }), null), "does nothing for a non-candidate without a mark").toBe("keep");
	});

	it.each([
		["hibernated", { hibernated: true }],
		["no longer active", { status: "completed" as const }],
		["runtime idle", { runtimeState: { runtime: "idle", updatedAt: 1 } }],
		["draft", { draft: true }],
		["preparing", { preparing: true }],
		["shutting down", { shuttingDown: true }],
		["no worktree", { worktreePath: null }],
		["no saved panes", { sessionState: { panes: [] } }],
	] as Array<[string, Partial<Task>]>)("clears a stale mark on a non-candidate (%s), even on an exited verdict", (_name, over) => {
		const t = task({ agentExitedAt: FLAG, ...over });
		expect(isAgentExitCandidate(t)).toBe(false);
		expect(agentExitDecision(t, "exited")).toBe("clear");
		expect(agentExitDecision(t, null)).toBe("clear");
	});
});

describe("applyDecision", () => {
	it("writes the mark and pushes the update", async () => {
		H.stored.set("t1", task() as never);
		await applyDecision(project, task(), "exited");
		expect(H.stored.get("t1")?.agentExitedAt).toEqual(expect.any(String));
		expect(H.push).toHaveBeenCalledWith("taskUpdated", expect.objectContaining({ projectId: "p1" }));
	});

	it("removes the mark when the agent is alive again", async () => {
		H.stored.set("t1", task({ agentExitedAt: FLAG }) as never);
		await applyDecision(project, task({ agentExitedAt: FLAG }), "alive");
		expect(H.stored.get("t1")?.agentExitedAt).toBeUndefined();
		expect(H.push).toHaveBeenCalledTimes(1);
	});

	it("does not mark when the fresh row's main pane differs from the probed one", async () => {
		// A restart gave the task a new tmux pane id after the probe read the old one.
		H.stored.set("t1", task({ sessionState: { panes: [{ paneId: "%9", agentCmd: "claude" }] } as never }) as never);
		await applyDecision(project, task(), "exited");
		expect(H.stored.get("t1")?.agentExitedAt).toBeUndefined();
		expect(H.push).not.toHaveBeenCalled();
	});

	it("clears without comparing panes", async () => {
		const fresh = task({ agentExitedAt: FLAG, sessionState: { panes: [{ paneId: "%9", agentCmd: "claude" }] } as never });
		H.stored.set("t1", fresh as never);
		await applyDecision(project, task({ agentExitedAt: FLAG }), "alive");
		expect(H.stored.get("t1")?.agentExitedAt).toBeUndefined();
	});

	it("writes and pushes nothing when the fresh task needs no change", async () => {
		// The stale copy said "mark"; the fresh row was hibernated meanwhile.
		H.stored.set("t1", task({ hibernated: true }) as never);
		await applyDecision(project, task(), "exited");
		expect(H.stored.get("t1")?.agentExitedAt).toBeUndefined();
		expect(H.push).not.toHaveBeenCalled();
	});
});

describe("probe tick", () => {
	it.skipIf(process.platform === "win32")("never asks for liveness of a non-candidate", async () => {
		H.stored.set("t1", task({ id: "t1", hibernated: true }) as never);
		H.stored.set("t2", task({ id: "t2", status: "completed" }) as never);
		H.stored.set("t3", task({ id: "t3", runtimeState: { runtime: "idle", updatedAt: 1 } as never }) as never);
		H.stored.set("t4", task({ id: "t4", sessionState: { panes: [] } as never }) as never);
		startAgentExitProbe();
		await vi.waitFor(() => expect(data.loadTasks).toHaveBeenCalled());
		await new Promise((r) => setTimeout(r, 20));
		expect(taskMainAgentLiveness).not.toHaveBeenCalled();
		expect(processTable).not.toHaveBeenCalled();
	});

	it.skipIf(process.platform === "win32")("does not mark when a fresh process table shows the agent running again", async () => {
		H.stored.set("t1", task({ id: "t1" }) as never);
		// Exited on the shared snapshot; the user started the agent by hand before the confirmation.
		vi.mocked(taskMainAgentLiveness).mockImplementation(async (_t, table) => (table ? "exited" : "alive"));
		startAgentExitProbe();
		await vi.waitFor(() => expect(taskMainAgentLiveness).toHaveBeenCalledTimes(2));
		await new Promise((r) => setTimeout(r, 20));
		expect(H.stored.get("t1")?.agentExitedAt).toBeUndefined();
		expect(data.updateTaskWith).not.toHaveBeenCalled();
	});

	it.skipIf(process.platform === "win32")("builds one process table for the pass and marks only exited tasks", async () => {
		H.stored.set("t1", task({ id: "t1" }) as never);
		H.stored.set("t2", task({ id: "t2" }) as never);
		H.stored.set("t3", task({ id: "t3" }) as never);
		vi.mocked(taskMainAgentLiveness).mockImplementation(async (t) => (t.id === "t1" ? "exited" : t.id === "t2" ? "alive" : "unknown"));
		startAgentExitProbe();
		await vi.waitFor(() => expect(H.stored.get("t1")?.agentExitedAt).toBeDefined());
		// One call per task on the shared table, plus a fresh-table confirmation for the one being marked.
		await vi.waitFor(() => expect(taskMainAgentLiveness).toHaveBeenCalledTimes(4));
		expect(processTable).toHaveBeenCalledTimes(1);
		const shared = await vi.mocked(processTable).mock.results[0].value;
		const calls = vi.mocked(taskMainAgentLiveness).mock.calls;
		expect(calls.filter((call) => call[1] === shared).map((call) => call[0].id)).toEqual(["t1", "t2", "t3"]);
		expect(calls.filter((call) => call[1] === undefined).map((call) => call[0].id)).toEqual(["t1"]);
		expect(H.stored.get("t2")?.agentExitedAt).toBeUndefined();
		expect(H.stored.get("t3")?.agentExitedAt).toBeUndefined();
		expect(data.updateTaskWith).toHaveBeenCalledTimes(1);
	});
});

describe.skipIf(process.platform === "win32")("what the mass-death tracker is told", () => {
	const observe = vi.mocked(agentLoss.observe);
	beforeEach(() => {
		observe.mockClear();
		vi.mocked(tmux.hasSession).mockReset().mockResolvedValue(true);
		vi.mocked(latestAgentLaunch).mockReturnValue(null);
	});
	async function pass() {
		startAgentExitProbe();
		await vi.waitFor(() => expect(observe).toHaveBeenCalled());
		return Object.fromEntries(observe.mock.calls[0][0].map((seen) => [seen.agent.taskId, seen]));
	}

	it("tells a leftover shell, a vanished terminal and a live agent apart", async () => {
		for (const id of ["shell", "gone", "live", "asleep"]) H.stored.set(id, task({ id, hibernated: id === "asleep" }) as never);
		vi.mocked(taskMainAgentLiveness).mockImplementation(async (t) => (t.id === "shell" ? "exited" : t.id === "live" ? "alive" : "unknown"));
		vi.mocked(tmux.hasSession).mockResolvedValue(false);
		vi.mocked(latestAgentLaunch).mockReturnValue({ id: "l", record: { exitedAt: 5, exitCode: 143 } } as never);
		const seen = await pass();
		expect(seen.shell).toMatchObject({ health: "dead", terminalGone: false, exitCode: 143, working: true });
		expect(seen.gone).toMatchObject({ health: "dead", terminalGone: true });
		expect(seen.live).toMatchObject({ health: "alive" });
		expect(seen.asleep).toBeUndefined();
	});

	it("does not take a tmux that fails to answer for dead terminals", async () => {
		H.stored.set("t1", task() as never);
		vi.mocked(taskMainAgentLiveness).mockResolvedValue("unknown");
		vi.mocked(tmux.hasSession).mockRejectedValue(new Error("timeout"));
		expect((await pass()).t1.health).toBe("unknown");
	});

	it("tells nothing from a pass that could not check every task", async () => {
		H.stored.set("t1", task() as never);
		vi.mocked(taskMainAgentLiveness).mockRejectedValue(new Error("ps"));
		startAgentExitProbe();
		await vi.waitFor(() => expect(taskMainAgentLiveness).toHaveBeenCalled());
		await new Promise((r) => setTimeout(r, 20));
		expect(observe).not.toHaveBeenCalled();
	});

	it("looks again seconds after a crash, but only where the probe runs", async () => {
		vi.useFakeTimers();
		try {
			probeAgentExitsSoon();
			await vi.advanceTimersByTimeAsync(6_000);
			expect(observe).not.toHaveBeenCalled();
			startAgentExitProbe();
			await vi.advanceTimersByTimeAsync(0);
			observe.mockClear();
			probeAgentExitsSoon();
			probeAgentExitsSoon();
			await vi.advanceTimersByTimeAsync(6_000);
			expect(observe).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});
