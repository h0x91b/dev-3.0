import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { harnessTaskDataDir } from "../../shared/project-storage";
import type { Task, TaskStatus } from "../../shared/types";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn(), updateTaskWith: vi.fn() }));
vi.mock("../rpc-handlers", () => ({ moveTaskIf: vi.fn() }));
vi.mock("../turn-attention", () => ({ raiseTurnAttention: vi.fn(async () => {}), withdrawTurnAttention: vi.fn() }));
vi.mock("../task-activity", () => ({ recordTaskActivity: vi.fn() }));
vi.mock("../rpc-handlers/harness-conversation", () => ({ drainHarnessInbox: vi.fn(async () => undefined) }));

import * as data from "../data";
import { appendLedger } from "../harness/ledger";
import { LOCK_FILE } from "../harness/lock";
import { applyHarnessTurnChange, reconcileHarnessTask, recoverHarnessTask } from "../harness-turn-status";
import { drainHarnessInbox } from "../rpc-handlers/harness-conversation";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { moveTaskIf } from "../rpc-handlers";
import { onAgentTurnEnded } from "../turn-end-feed";
import { raiseTurnAttention, withdrawTurnAttention } from "../turn-attention";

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
	it("tells the turn-end feed after the card settled, also when the end moves no card", async () => {
		const seen: TaskStatus[] = [];
		const off = onAgentTurnEnded(() => seen.push(task.status));
		withStatus("user-questions");
		await applyHarnessTurnChange(ids, { kind: "started" });
		expect(seen).toEqual([]);
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "settled" });
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "settled" });
		vi.mocked(data.getTask).mockRejectedValueOnce(new Error("Task not found: t1"));
		vi.mocked(data.updateTaskWith).mockRejectedValueOnce(new Error("Task not found: t1"));
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "settled" });
		off();
		expect(seen).toEqual(["review-by-user", "review-by-user", "review-by-user"]);
	});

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

	it("takes back only the closed question's badge, whatever the card does, and no other turn's", async () => {
		await applyHarnessTurnChange(ids, { kind: "question-closed", question: "Which  database?" });
		expect(withdrawTurnAttention).toHaveBeenCalledWith(expect.objectContaining({ id: "t1" }), "The agent asks: Which database?");
		expect(task.status).toBe("review-by-user");
		// A parked batch still waits: the card stays, the question's badge still goes.
		withStatus("user-questions");
		vi.mocked(withdrawTurnAttention).mockClear();
		await applyHarnessTurnChange(ids, { kind: "question-closed", question: "Which port?", approval: "bash: ls" });
		expect(withdrawTurnAttention).toHaveBeenCalledWith(expect.anything(), "The agent asks: Which port?");
		expect(task.status).toBe("user-questions");
		// Answered while the agent works: the card goes back to it.
		withStatus("user-questions");
		vi.mocked(withdrawTurnAttention).mockClear();
		await applyHarnessTurnChange(ids, { kind: "question-closed", question: "Which database?", running: true });
		expect(withdrawTurnAttention).toHaveBeenCalledWith(expect.anything(), "The agent asks: Which database?");
		expect(task.status).toBe("in-progress");
		expect(raiseTurnAttention).not.toHaveBeenCalled();
		// Nothing closed: nothing is taken back.
		vi.mocked(withdrawTurnAttention).mockClear();
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "settled", open: ["Which database?"] });
		expect(withdrawTurnAttention).not.toHaveBeenCalled();
	});

	it("moves the card to Agent is Working on start, guarded by the status it read, with no questions badge", async () => {
		await applyHarnessTurnChange(ids, { kind: "started" });
		expect(moveTaskIf).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", newStatus: "in-progress", keepCustomColumn: false, ifStatus: "user-questions", skipQuestionsBadge: true }, expect.any(Function));
		expect(raiseTurnAttention).not.toHaveBeenCalled();
	});

	it("sends a cleanly ended turn to Your Review, even with Automatic AI Review on (decision A)", async () => {
		withStatus("in-progress");
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "settled" });
		expect(moveTaskIf).toHaveBeenCalledWith(expect.objectContaining({ newStatus: "review-by-user", ifStatus: "in-progress" }), expect.any(Function));
		expect(raiseTurnAttention).not.toHaveBeenCalled();
	});

	it("leaves a card in the custom column chosen during the turn when the turn ends, and takes it out on the next start", async () => {
		withStatus("in-progress", { customColumnId: "col-pending-review" });
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "settled" });
		expect(task).toMatchObject({ status: "review-by-user", customColumnId: "col-pending-review" });
		await applyHarnessTurnChange(ids, { kind: "started" });
		expect(task).toMatchObject({ status: "in-progress", customColumnId: null });
	});

	it("parks a failed turn in Has Questions and raises attention with the reason", async () => {
		withStatus("in-progress");
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "interrupted", stopCause: "wall-deadline" });
		expect(moveTaskIf).toHaveBeenCalledWith(expect.objectContaining({ newStatus: "user-questions" }), expect.any(Function));
		expect(raiseTurnAttention).toHaveBeenCalledWith(project, expect.objectContaining({ id: "t1" }), expect.stringMatching(/time limit/));
	});

	it("raises attention without a move when the card already sits in Has Questions", async () => {
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "error", error: "boom" });
		expect(moveTaskIf).not.toHaveBeenCalled();
		expect(raiseTurnAttention).toHaveBeenCalledWith(project, task, "The harness turn failed: boom");
	});

	it("tells the user of a failure once, even when the card moved elsewhere before its own move", async () => {
		withStatus("in-progress");
		vi.mocked(moveTaskIf).mockImplementation(async () => (task = { ...task, status: "completed" } as Task));
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "error" });
		expect(raiseTurnAttention).toHaveBeenCalledTimes(1);
		expect(task.status).toBe("completed");
	});

	it("leaves a terminal task and a closed card alone", async () => {
		withStatus("in-progress", { agentId: null });
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "error" });
		withStatus("completed");
		await applyHarnessTurnChange(ids, { kind: "started" });
		expect(moveTaskIf).not.toHaveBeenCalled();
		expect(raiseTurnAttention).not.toHaveBeenCalled();
	});

	it("applies the change once an unreadable project list can be read again", async () => {
		vi.mocked(data.getProject).mockRejectedValueOnce(new Error("projects.json unreadable"));
		await expect(applyHarnessTurnChange(ids, { kind: "started" })).resolves.toBeUndefined();
		expect(task.status).toBe("in-progress");
	});
});

describe("reconcileHarnessTask", () => {
	const dir = () => harnessTaskDataDir(dev3Home, project, "t1");

	it("sends a card whose failed end never landed to Has Questions, with why", async () => {
		withStatus("in-progress");
		mkdirSync(dir(), { recursive: true });
		appendLedger(dir(), { type: "run-start", runId: "r1", at: "x", pid: 1, instance: "gone" });
		appendLedger(dir(), { type: "run-end", runId: "r1", at: "x", outcome: "error", error: "boom", piVersion: "1.7.0" });
		await reconcileHarnessTask(ids, dev3Home);
		expect(task.status).toBe("user-questions");
		expect(raiseTurnAttention).toHaveBeenCalledWith(project, expect.anything(), "The harness turn failed: boom");
	});

	it("parks a card dev3 left in Agent is Working mid-turn, with attention", async () => {
		withStatus("in-progress");
		mkdirSync(dir(), { recursive: true });
		appendLedger(dir(), { type: "run-start", runId: "r1", at: "x", pid: 1, instance: "gone" });
		await reconcileHarnessTask(ids, dev3Home);
		expect(moveTaskIf).toHaveBeenCalledWith(expect.objectContaining({ newStatus: "user-questions", ifStatus: "in-progress" }), expect.any(Function));
		expect(raiseTurnAttention).toHaveBeenCalledWith(project, expect.anything(), expect.stringMatching(/dev3 stopped/));
	});

	it("sends a card whose last turn ended to Your Review, and one that never ran to Has Questions", async () => {
		withStatus("in-progress");
		mkdirSync(dir(), { recursive: true });
		await reconcileHarnessTask(ids, dev3Home);
		expect(moveTaskIf).toHaveBeenLastCalledWith(expect.objectContaining({ newStatus: "user-questions" }), expect.any(Function));
		withStatus("in-progress");
		appendLedger(dir(), { type: "run-start", runId: "r1", at: "x", pid: 1, instance: "gone" });
		appendLedger(dir(), { type: "run-end", runId: "r1", at: "x", outcome: "settled", piVersion: "1.7.0" });
		await reconcileHarnessTask(ids, dev3Home);
		expect(moveTaskIf).toHaveBeenLastCalledWith(expect.objectContaining({ newStatus: "review-by-user" }), expect.any(Function));
		expect(raiseTurnAttention).not.toHaveBeenCalled();
	});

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

	it("puts right a card that never heard of its last turn, and leaves one that moved since", async () => {
		const dir = harnessTaskDataDir(dev3Home, project, "t1");
		mkdirSync(dir, { recursive: true });
		appendLedger(dir, { type: "run-start", runId: "r1", at: "2026-12-24T10:00:00.000Z", pid: 1, instance: "gone" });
		withStatus("review-by-user", { movedAt: "2026-12-24T10:00:01.000Z" });
		await recoverHarnessTask(ids, dev3Home);
		await reconcileHarnessTask(ids, dev3Home);
		expect(moveTaskIf).not.toHaveBeenCalled();
		withStatus("review-by-user", { movedAt: "2026-12-24T09:00:00.000Z" });
		await reconcileHarnessTask(ids, dev3Home);
		expect(moveTaskIf).not.toHaveBeenCalled();
		await recoverHarnessTask(ids, dev3Home);
		await vi.waitFor(() => expect(task.status).toBe("user-questions"));
		expect(raiseTurnAttention).toHaveBeenCalledTimes(1);
		// The next start finds the card where it belongs and stays silent.
		await recoverHarnessTask(ids, dev3Home);
		expect(raiseTurnAttention).toHaveBeenCalledTimes(1);
	});

	it("does not hold boot on the send (review 2574 N5), and swallows one that fails", async () => {
		let fail: (error: Error) => void = () => {};
		vi.mocked(drainHarnessInbox).mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
		await expect(recoverHarnessTask(ids, dev3Home)).resolves.toBeUndefined();
		await vi.waitFor(() => expect(drainHarnessInbox).toHaveBeenCalled());
		fail(new Error("task gone"));
	});
});
