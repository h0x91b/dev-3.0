/**
 * End-to-end proof of the Task Watch wake on the real delivery path, offline: a board
 * save → the real engine (fake clock) → the real wake file → `sendMessageImmediately` →
 * the real router → a stand-in harness inbox or a stand-in terminal hold. No live task,
 * pane, provider or account is touched; the disk is redirected.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { rmSync } from "node:fs";

const home = vi.hoisted(() => require("node:fs").mkdtempSync(`${require("node:os").tmpdir()}/dev3-wake-delivery-`) as string);
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../git", () => ({
	projectSlug: (p: string) => p.replace(/^\//, "").replaceAll("/", "-"),
	taskDir: (_p: unknown, t: { id: string }) => `${home}/worktrees/proj/${t.id.slice(0, 8)}`,
}));
const board = vi.hoisted(() => ({ parent: null as unknown, listeners: [] as Array<(projectId: string | null) => void> }));
vi.mock("../data", () => ({
	loadProjects: vi.fn(async () => []),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasks: vi.fn(async () => [board.parent]),
	getProject: vi.fn(async () => project),
	getTask: vi.fn(async () => board.parent),
	onBoardChanged: vi.fn((listener: (projectId: string | null) => void) => {
		board.listeners.push(listener);
		return () => board.listeners.splice(board.listeners.indexOf(listener), 1);
	}),
	updateTaskWith: vi.fn(async (_p: unknown, _id: unknown, mutator: (t: unknown) => unknown) => {
		const { updates } = (await mutator(board.parent)) as { updates: object };
		board.parent = { ...(board.parent as object), ...updates };
		return { task: board.parent, result: undefined };
	}),
}));
// The real one asks tmux which process runs in the pane.
vi.mock("../scheduled-message-author", async (original) => ({ ...(await original<object>()), paneAgentProcess: vi.fn(async () => null) }));
vi.mock("../agent-message-target", () => ({
	resolveMainAgentTarget: vi.fn(async () => ({ ok: true, paneId: "%1", author: null })),
	addressedAgentRefusal: vi.fn(async () => null),
	agentPaneRoles: vi.fn(async () => new Map([["%1", "main"]])),
	isSoleMainAgent: vi.fn(async () => true),
}));
vi.mock("../agent-prompt", () => ({
	sendPromptToAgentPane: vi.fn(async () => ({ deliveryId: "d1", backend: "tmux", paneId: "%1", status: "delivered", acceptedThrough: 1 })),
	sendPromptToPane: vi.fn(async () => ({ deliveryId: "d1", backend: "tmux", paneId: "%1", status: "delivered", acceptedThrough: 1 })),
	holdMessageForPane: vi.fn(async () => ({ status: "held", paneId: "%1" })),
	resolveHandoffPane: vi.fn(async () => "%1"),
}));
vi.mock("../agent-prompt-native", () => ({
	resolveNativeAgentPane: vi.fn(async () => null),
	sendPromptToNativeAgentPane: vi.fn(async () => ({ status: "unconfirmed" })),
	sendPromptToNativePane: vi.fn(async () => ({ status: "unconfirmed" })),
}));
vi.mock("../agent-hooks-refresh", () => ({ refreshClaudeHooksForTask: vi.fn(async () => {}) }));
vi.mock("../coordinator-board", () => ({ coordinatorBoardEpilogue: vi.fn(async () => "") }));
vi.mock("../pty-server", () => ({ DEFAULT_TMUX_SOCKET: "dev3" }));
vi.mock("../rpc-handlers", () => ({
	getPushMessage: vi.fn(() => vi.fn()),
	pushCliToast: vi.fn(),
	pushCliAttention: vi.fn(),
	pushAgentMessage: vi.fn(),
}));
vi.mock("../rpc-handlers/shared", () => ({ pushCliToast: vi.fn() }));
vi.mock("../rpc-handlers/harness-conversation", () => ({ enqueueHarnessPrompt: vi.fn(async () => ({ id: "inbox-1" })) }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

import type { Project, Task } from "../../shared/types";
import type { WakeTargetInput } from "../../shared/task-watch-wake";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { holdMessageForPane, sendPromptToAgentPane, sendPromptToPane } from "../agent-prompt";
import { enqueueHarnessPrompt } from "../rpc-handlers/harness-conversation";
import { messageLogDir, readAgentMessageLog, resetAgentMessageLogPruneState } from "../agent-message-log";
import { readWakeFile, setWakeOptIn, taskWatchDir } from "../task-watch-wake-store";
import { startTaskWatchWake, stopTaskWatchWake, taskWatchWakeEngine, wakeParentStateOf } from "../task-watch-wake-live";
import { addressedAgentRefusal, resolveMainAgentTarget } from "../agent-message-target";
import { WAKE_QUIET_MS, type WakeClock } from "../task-watch-wake";

const project = { id: "a1c9fe4e-8389-4214-9018-4a2580c261f0", name: "Proj", path: "/Users/x/repo" } as unknown as Project;
const PARENT = "9c9f7117-1111-4000-8000-000000000002";
const T0 = Date.parse("2026-12-21T12:00:00.000Z");

const clock = vi.hoisted(() => ({ t: 0, timers: [] as Array<{ at: number; fn: () => void; id: number }>, seq: 0 }));
const fakeClock: WakeClock = {
	now: () => clock.t,
	setTimeout: (fn, ms) => {
		const id = ++clock.seq;
		clock.timers.push({ at: clock.t + ms, fn, id });
		return id;
	},
	clearTimeout: (handle) => {
		clock.timers = clock.timers.filter((timer) => timer.id !== handle);
	},
};

function coordinator(overrides: Partial<Task> = {}): Task {
	return {
		id: PARENT, projectId: project.id, seq: 2916, title: "Coordinator", status: "in-progress", taskType: "coordinator",
		scheduledMessages: [], worktreePath: "/tmp/wt", ...overrides,
	} as unknown as Task;
}

const terminal = { sessionState: { panes: [{ paneId: "%1", agentCmd: "claude", sessionId: null, agentId: null, configId: null }] } } as Partial<Task>;
const native = { agentId: "builtin-dev3" } as Partial<Task>;

const exitedChild: WakeTargetInput = {
	key: `${project.id}:child-1`, ref: "seq:3088", closed: false, status: "in-progress", reviewTask: false, manualCompletion: false, lastReportAt: null, prNumber: null,
	conditions: [{ id: "agent-exited", version: "2026-12-21T11:59:00.000Z", kind: "agent-exited", actionable: true, since: "2026-12-21T11:59:00.000Z" }],
	memory: { hold: false, holdOnUser: false, snoozed: false, snoozeUntil: null, nextCheck: null, acked: new Set(), muted: false },
};

/** Start the live engine with no immediate pass, then drive it by a board save as the app would. */
async function boardSaveAndSettle(): Promise<void> {
	const engine = startTaskWatchWake({ targets: async () => [exitedChild], clock: fakeClock });
	await engine.idle();
	for (const listener of board.listeners) listener(project.id);
	clock.t += WAKE_QUIET_MS;
	for (const timer of clock.timers.filter((t) => t.at <= clock.t)) {
		clock.timers = clock.timers.filter((t) => t !== timer);
		timer.fn();
	}
	await engine.idle();
}

beforeEach(async () => {
	vi.clearAllMocks();
	stopTaskWatchWake();
	board.listeners.length = 0;
	clock.t = T0;
	clock.timers = [];
	setOwnHarnessEnabled(true);
	resetAgentMessageLogPruneState();
	rmSync(taskWatchDir(), { recursive: true, force: true });
	rmSync(messageLogDir(project), { recursive: true, force: true });
	await setWakeOptIn(PARENT, project.id, true, new Date(T0 - 60_000));
});

afterAll(() => {
	stopTaskWatchWake();
	setOwnHarnessEnabled(false);
	rmSync(home, { recursive: true, force: true });
});

describe("Task Watch wake reaches a coordinator through dev3 message's own path", () => {
	it("a dev3 conversation gets it in its inbox, recorded as durable and logged as dev3's own message", async () => {
		board.parent = coordinator(native);
		await boardSaveAndSettle();
		expect(enqueueHarnessPrompt).toHaveBeenCalledTimes(1);
		const [, text, opts] = vi.mocked(enqueueHarnessPrompt).mock.calls[0] as unknown as [Task, string, { origin?: unknown }];
		expect(text).toContain("<dev3-task-watch>");
		expect(text).toContain("- <seq:3088> its agent exited while the task is still open [agent-exited@2026-12-21T11:59:00.000Z]");
		// Not an agent-to-agent part: it is never steered into a running turn, and it waits behind a question.
		expect(opts.origin).toBeUndefined();
		expect(holdMessageForPane).not.toHaveBeenCalled();
		const read = await readWakeFile(PARENT);
		expect(read.kind === "ok" && read.file.delivered[exitedChild.key]["agent-exited"]).toMatchObject({ status: "held", durable: true });
		const rows = readAgentMessageLog(project).rows;
		expect(rows[rows.length - 1]).toMatchObject({ origin: "dev3", toTaskId: PARENT });

		// The same state again — another save, a restart pass — says nothing more.
		await boardSaveAndSettle();
		expect(enqueueHarnessPrompt).toHaveBeenCalledTimes(1);
	});

	it("a terminal coordinator gets it through the pane hold, never typed straight in", async () => {
		board.parent = coordinator(terminal);
		await boardSaveAndSettle();
		expect(holdMessageForPane).toHaveBeenCalledTimes(1);
		expect(vi.mocked(holdMessageForPane).mock.calls[0][2]).toContain("[agent-exited@2026-12-21T11:59:00.000Z]");
		expect(sendPromptToPane).not.toHaveBeenCalled();
		expect(sendPromptToAgentPane).not.toHaveBeenCalled();
		expect(enqueueHarnessPrompt).not.toHaveBeenCalled();
		const read = await readWakeFile(PARENT);
		expect(read.kind === "ok" && read.file.delivered[exitedChild.key]["agent-exited"]).toMatchObject({ status: "held", durable: false });
	});

	it.each([
		["hibernated", { ...terminal, hibernated: true }],
		["hibernated dev3 conversation", { ...native, hibernated: true }],
		["waiting on the user", { ...terminal, status: "user-questions" }],
		["agent exited", { ...terminal, agentExitedAt: "2026-12-21T11:00:00.000Z" }],
		["no panes", {}],
		["not a coordinator", { ...terminal, taskType: null }],
		["closed", { ...native, status: "completed" }],
	] as const)("a parent that is %s is never spoken to and nothing is launched", async (_label, overrides) => {
		board.parent = coordinator(overrides as Partial<Task>);
		await boardSaveAndSettle();
		expect(enqueueHarnessPrompt).not.toHaveBeenCalled();
		expect(holdMessageForPane).not.toHaveBeenCalled();
		expect(sendPromptToPane).not.toHaveBeenCalled();
		expect(sendPromptToAgentPane).not.toHaveBeenCalled();
		const read = await readWakeFile(PARENT);
		expect(read.kind === "ok" && read.file.delivered).toEqual({});
	});
});

describe("a held terminal wake is checked again when it is released", () => {
	const author = { paneId: "%1", sessionId: "s1", paneToken: "tok", agentProcess: { pid: 42, startedAt: "x" } };
	/** Deliver into the hold, then return the release check the hold would run before typing. */
	async function heldVerify(): Promise<() => Promise<string | null>> {
		// Read twice: to choose the way (terminal or Claude's mod), then to hold it.
		const target = { ok: true, paneId: "%1", author } as never;
		vi.mocked(resolveMainAgentTarget).mockResolvedValueOnce(target).mockResolvedValueOnce(target);
		board.parent = coordinator(terminal);
		await boardSaveAndSettle();
		expect(holdMessageForPane).toHaveBeenCalledTimes(1);
		const verify = vi.mocked(holdMessageForPane).mock.calls[0][4] as (() => Promise<string | null>) | undefined;
		if (!verify) throw new Error("the hold got no release check");
		return verify;
	}
	const ledger = async () => {
		await taskWatchWakeEngine()?.idle();
		const read = await readWakeFile(PARENT);
		return read.kind === "ok" ? read.file.delivered : null;
	};

	it("lets it through while nothing changed", async () => {
		const verify = await heldVerify();
		await expect(verify()).resolves.toBeNull();
		expect(addressedAgentRefusal).toHaveBeenCalledWith(expect.anything(), author, "%1");
		expect(Object.keys((await ledger()) ?? {})).toHaveLength(1);
	});

	it("drops it after notices were turned off, and forgets it was sent", async () => {
		const verify = await heldVerify();
		await setWakeOptIn(PARENT, project.id, false, new Date(T0));
		await expect(verify()).resolves.toMatch(/turned off/);
		expect(await ledger()).toEqual({});
	});

	it("drops it once the coordinator closed, went to Has Questions or hibernated", async () => {
		for (const change of [{ status: "completed" }, { status: "user-questions" }, { hibernated: true }] as const) {
			vi.clearAllMocks();
			stopTaskWatchWake();
			board.listeners.length = 0;
			rmSync(taskWatchDir(), { recursive: true, force: true });
			await setWakeOptIn(PARENT, project.id, true, new Date(T0 - 60_000));
			const verify = await heldVerify();
			board.parent = { ...(board.parent as object), ...change };
			await expect(verify()).resolves.toMatch(/can no longer take it/);
			expect(await ledger()).toEqual({});
		}
	});

	it("drops it when another agent now runs in the coordinator's pane, then wakes the new one", async () => {
		const verify = await heldVerify();
		vi.mocked(addressedAgentRefusal).mockResolvedValueOnce("the addressed agent moved to pane %9; not typed into pane %1");
		await expect(verify()).resolves.toMatch(/moved to pane %9/);
		expect(await ledger()).toEqual({});
		// Judged again after the per-parent gap: the replacement agent hears about it once.
		clock.t += 60_000;
		for (const timer of clock.timers.filter((t) => t.at <= clock.t)) {
			clock.timers = clock.timers.filter((t) => t !== timer);
			timer.fn();
		}
		await taskWatchWakeEngine()?.idle();
		expect(holdMessageForPane).toHaveBeenCalledTimes(2);
	});
});

describe("wakeParentStateOf", () => {
	it("is receivable only with a provably live agent", () => {
		expect(wakeParentStateOf(coordinator(terminal))).toBe("receivable");
		expect(wakeParentStateOf(coordinator(native))).toBe("receivable");
		expect(wakeParentStateOf(coordinator({ ...terminal, runtimeState: { runtime: "idle", updatedAt: 0 } } as Partial<Task>))).toBe("no-live-agent");
		expect(wakeParentStateOf(coordinator({ ...terminal, draft: true }))).toBe("no-live-agent");
		expect(wakeParentStateOf(coordinator({ ...terminal, status: "todo" }))).toBe("no-live-agent");
		expect(wakeParentStateOf(coordinator({ ...terminal, status: "user-questions" }))).toBe("waiting-on-user");
		// Its open question holds nothing back; `wakeParentLiveState` reads what does from its ledger.
		expect(wakeParentStateOf(coordinator({ ...native, status: "user-questions" }))).toBe("receivable");
	});
});
