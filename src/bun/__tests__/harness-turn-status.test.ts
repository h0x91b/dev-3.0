import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { harnessTaskDataDir } from "../../shared/project-storage";
import type { Task, TaskStatus } from "../../shared/types";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn(), updateTaskWith: vi.fn() }));
vi.mock("../rpc-handlers", () => ({ moveTaskIf: vi.fn() }));
vi.mock("../agent-requests", () => ({ getAgentRequestState: vi.fn(() => ({ state: "none" })) }));
vi.mock("../turn-attention", () => ({ raiseTurnAttention: vi.fn(async () => {}), withdrawTurnAttention: vi.fn() }));
vi.mock("../task-activity", () => ({ recordTaskActivity: vi.fn() }));
vi.mock("../rpc-handlers/harness-conversation", () => ({ drainHarnessInbox: vi.fn(async () => undefined) }));

import { getAgentRequestState } from "../agent-requests";
import * as data from "../data";
import { appendLedger } from "../harness/ledger";
import { LOCK_FILE } from "../harness/lock";
import { applyHarnessTurnChange, reconcileHarnessTask, recoverHarnessTask } from "../harness-turn-status";
import { drainHarnessInbox } from "../rpc-handlers/harness-conversation";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { moveTaskIf } from "../rpc-handlers";
import { raiseTurnAttention } from "../turn-attention";

const project = { id: "p1", path: "/projects/app", name: "app" };
const ids = { projectId: "p1", taskId: "t1" };
let task: Task;
let dev3Home: string;

function withStatus(status: TaskStatus, over: Partial<Task> = {}): void {
	task = { id: "t1", projectId: "p1", agentId: "builtin-dev3", status, ...over } as Task;
}

beforeEach(() => {
	vi.clearAllMocks();
	dev3Home = mkdtempSync(join(tmpdir(), "harness-turn-status-"));
	withStatus("user-questions");
	vi.mocked(data.getProject).mockResolvedValue(project as never);
	vi.mocked(data.getTask).mockImplementation(async () => task);
	vi.mocked(moveTaskIf).mockImplementation(async ({ newStatus, keepCustomColumn }, guard) => {
		if (!guard(task)) return task;
		if (!newStatus) throw new Error("a status move only");
		task = { ...task, status: newStatus, customColumnId: keepCustomColumn ? task.customColumnId : null };
		return task;
	});
	setOwnHarnessEnabled(true);
});

afterEach(() => setOwnHarnessEnabled(false));

describe("applyHarnessTurnChange", () => {
	it("only lets the current chat primary move a shared task, even on a late stop", async () => {
		const chats = ["a", "b"].map((id) => ({ id, configId: "dev3-never-ask", accountId: "qa", accountLabel: "QA" }));
		withStatus("user-questions", { agentId: "builtin-claude", primaryChatId: "a", harnessChats: chats });
		const first = { ...ids, taskId: "t1_chat_a" };
		await applyHarnessTurnChange(first, { kind: "started" });
		expect(task.status).toBe("in-progress");
		task.primaryChatId = "b";
		await applyHarnessTurnChange(first, { kind: "ended", outcome: "settled" });
		expect(task.status).toBe("in-progress");
		await applyHarnessTurnChange({ ...ids, taskId: "t1_chat_b" }, { kind: "ended", outcome: "settled" });
		expect(task.status).toBe("review-by-user");
		expect(moveTaskIf).toHaveBeenCalledTimes(2);
		expect(moveTaskIf).toHaveBeenLastCalledWith(expect.objectContaining({ taskId: "t1" }), expect.any(Function));
	});

	it("sends a cleanly ended turn to Your Review, even with Automatic AI Review on (decision A)", async () => {
		withStatus("in-progress");
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "settled" });
		expect(moveTaskIf).toHaveBeenCalledWith(expect.objectContaining({ newStatus: "review-by-user", ifStatus: "in-progress" }), expect.any(Function));
		expect(raiseTurnAttention).not.toHaveBeenCalled();
	});

	it("keeps the card working for work beside the turn, unless the agent asked to close the task", async () => {
		withStatus("in-progress");
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "settled", beside: true });
		expect(task.status).toBe("in-progress");
		vi.mocked(getAgentRequestState).mockReturnValueOnce({ state: "pending", requestId: "r1" });
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "settled", beside: true });
		expect(task.status).toBe("review-by-user");
	});

	it("parks a failed turn in Has Questions and raises attention with the reason", async () => {
		withStatus("in-progress");
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "interrupted", stopCause: "wall-deadline" });
		expect(moveTaskIf).toHaveBeenCalledWith(expect.objectContaining({ newStatus: "user-questions" }), expect.any(Function));
		expect(raiseTurnAttention).toHaveBeenCalledWith(project, expect.objectContaining({ id: "t1" }), expect.stringMatching(/time limit/));
	});
});

describe("reconcileHarnessTask", () => {
	const dir = () => harnessTaskDataDir(dev3Home, project, "t1");

	it("leaves the card while the setting is off, outside Agent is Working, and while another live dev3 runs the turn", async () => {
		withStatus("in-progress");
		mkdirSync(dir(), { recursive: true });
		appendLedger(dir(), { type: "run-start", runId: "r1", at: "x", pid: 1, instance: "gone" });
		setOwnHarnessEnabled(false);
		await reconcileHarnessTask(ids, dev3Home);
		setOwnHarnessEnabled(true);
		withStatus("review-by-user");
		await reconcileHarnessTask(ids, dev3Home);
		withStatus("in-progress");
		writeFileSync(join(dir(), LOCK_FILE), JSON.stringify({ pid: process.ppid, instance: "another-dev3", runId: "r1", startedAt: "x" }));
		await reconcileHarnessTask(ids, dev3Home);
		expect(moveTaskIf).not.toHaveBeenCalled();
	});
});

describe("recoverHarnessTask", () => {
	it("puts the card right and sends what dev3 left queued (H4a-2)", async () => {
		withStatus("in-progress");
		const order: string[] = [];
		vi.mocked(moveTaskIf).mockImplementationOnce(async ({ newStatus }) => {
			order.push("reconcile");
			return { ...task, status: newStatus } as Task;
		});
		vi.mocked(drainHarnessInbox).mockImplementationOnce(async () => void order.push("drain"));
		await recoverHarnessTask(ids, dev3Home);
		await vi.waitFor(() => expect(order.sort()).toEqual(["drain", "reconcile"]));
		expect(drainHarnessInbox).toHaveBeenCalledWith(ids, true);
	});

	it("keeps the card for a command that died with dev3 while its result starts a turn, and never leaves it there without one", async () => {
		withStatus("in-progress");
		const dir = harnessTaskDataDir(dev3Home, project, "t1");
		mkdirSync(dir, { recursive: true });
		const at = new Date().toISOString();
		appendLedger(dir, { type: "run-start", runId: "r1", at, pid: 1, instance: "gone" });
		appendLedger(dir, { type: "command-started", at, id: "c1", runId: "r1", toolCallId: "b1", handle: "cmd-1", command: "render", log: "/none", pid: process.pid, instance: "gone" });
		appendLedger(dir, { type: "run-end", runId: "r1", at, outcome: "settled", piVersion: "1", steersUndelivered: [] });
		let during: TaskStatus | undefined;
		vi.mocked(drainHarnessInbox).mockImplementationOnce(async () => {
			await new Promise((resolve) => setTimeout(resolve, 30));
			during = task.status;
		});
		await recoverHarnessTask(ids, dev3Home);
		await vi.waitFor(() => expect(task.status).toBe("review-by-user"));
		expect(during).toBe("in-progress");
	});
});
