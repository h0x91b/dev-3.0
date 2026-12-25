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
import { processTable, taskMainAgentLiveness } from "../scheduled-message-author";
import { agentExitDecision, applyDecision, startAgentExitProbe, stopAgentExitProbe } from "../agent-exit-probe";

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
	it("marks, keeps, clears or leaves a task alone according to the probed liveness", () => {
		expect(agentExitDecision(task(), "exited"), "marks a candidate whose agent exited").toBe("mark");
		expect(agentExitDecision(task({ agentExitedAt: FLAG }), "exited"), "keeps an existing mark while the agent stays exited").toBe("keep");
		expect(agentExitDecision(task({ agentExitedAt: FLAG }), "alive"), "clears the mark once the agent runs again").toBe("clear");
		expect(agentExitDecision(task(), "alive"), "leaves a running task unmarked").toBe("keep");
		expect(agentExitDecision(task(), "unknown"), "never changes anything on unknown").toBe("keep");
		expect(agentExitDecision(task({ agentExitedAt: FLAG }), "unknown"), "never changes anything on unknown").toBe("keep");
		expect(agentExitDecision(task({ hibernated: true }), null), "does nothing for a non-candidate without a mark").toBe("keep");
	});
});

describe("applyDecision", () => {
	it("does not mark when the fresh row's main pane differs from the probed one", async () => {
		// A restart gave the task a new tmux pane id after the probe read the old one.
		H.stored.set("t1", task({ sessionState: { panes: [{ paneId: "%9", agentCmd: "claude" }] } as never }) as never);
		await applyDecision(project, task(), "exited");
		expect(H.stored.get("t1")?.agentExitedAt).toBeUndefined();
		expect(H.push).not.toHaveBeenCalled();
	});
});

describe("probe tick", () => {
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

