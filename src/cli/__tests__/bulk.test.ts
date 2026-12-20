import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleTask } from "../commands/task";
import { handleNote } from "../commands/note";
import { handleLabel } from "../commands/label";
import { bulkExitCode, parseTaskRefList, readBulkTaskRefs, rowArgsFor, type BulkRowResult } from "../bulk";
import { parseArgs, type ParsedArgs } from "../args";
import type { CliContext } from "../context";
import type { CliResponse, Task } from "../../shared/types";
import {
	CLI_EXIT_CODE_BULK_PARTIAL_FAILURE,
	CLI_EXIT_CODE_CANCELLATION_DECLINED,
	CLI_EXIT_CODE_HIBERNATE_NOTHING_TO_FREE,
} from "../../shared/cli-exit-codes";
import { approvalBatchFromParams, approvalQueuePositionFromParams } from "../../shared/approval-batch";

vi.mock("../stdin", () => ({ readStdin: vi.fn() }));
vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));

import { sendRequest } from "../socket-client";
import { readStdin } from "../stdin";
const mockSend = vi.mocked(sendRequest);
const mockReadStdin = vi.mocked(readStdin);

const SOCKET = "/tmp/test.sock";
const CTX: CliContext = { projectId: "proj-001", taskId: "cccccccc-0000-0000-0000-000000000000", socketPath: SOCKET };

let stdout: string;
let stderr: string;
let spies: Array<{ mockRestore: () => void }>;

function task(id: string, seq: number, status: Task["status"] = "in-progress"): Task {
	return {
		id, seq, projectId: "proj-001", title: `Task ${seq}`, description: "", status, baseBranch: "main",
		branchName: null, worktreePath: null, groupId: null, variantIndex: null, agentId: null, configId: null,
		createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", movedAt: "2026-12-01T00:00:00Z",
	} as unknown as Task;
}

const ok = (data: unknown): CliResponse => ({ id: "t", ok: true, data });
const err = (error: string): CliResponse => ({ id: "t", ok: false, error });
const cli = (argv: string[]): ParsedArgs => parseArgs(argv);

function callsOf(method: string) {
	return mockSend.mock.calls.filter((call) => call[1] === method) as Array<[string, string, Record<string, unknown>, unknown]>;
}

beforeEach(() => {
	stdout = "";
	stderr = "";
	mockSend.mockReset();
	mockReadStdin.mockReset();
	spies = [
		vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => { stdout += String(chunk); return true; }),
		vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => { stderr += String(chunk); return true; }),
		vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => { throw new Error(`EXIT_${code ?? 0}`); }),
	];
	vi.stubEnv("TMUX_PANE", "");
	vi.stubEnv("DEV3_PANE_ID", "");
});

afterEach(() => {
	vi.unstubAllEnvs();
	for (const spy of spies) spy.mockRestore();
});

describe("selectors", () => {
	it("splits commas and lines, drops comments and blanks, and keeps the first occurrence", () => {
		expect(parseTaskRefList(["seq:1,seq:2", "seq:3\n# done already\n\nseq:2\nseq:4 # trailing"])).toEqual(["seq:1", "seq:2", "seq:3", "seq:4"]);
	});

	it("leaves one task on the single-task path", async () => {
		expect(await readBulkTaskRefs(cli(["--task", "seq:1"]))).toBeNull();
		expect(await readBulkTaskRefs(cli(["--task", "seq:1,seq:1"]))).toBeNull();
		expect(await readBulkTaskRefs(cli([]))).toBeNull();
	});

	it("takes a repeated --task, a comma list and --tasks-from - together", async () => {
		mockReadStdin.mockResolvedValue("seq:4\nseq:5\n");
		expect(await readBulkTaskRefs(cli(["--task", "seq:1", "--task", "seq:2,seq:3", "--tasks-from", "-"]))).toEqual(["seq:1", "seq:2", "seq:3", "seq:4", "seq:5"]);
	});

	it("reads --tasks-from <file>, and a one-task list still takes the bulk path", async () => {
		const file = join(tmpdir(), `bulk-refs-${process.pid}.txt`);
		writeFileSync(file, "seq:9\n");
		try {
			expect(await readBulkTaskRefs(cli(["--tasks-from", file]))).toEqual(["seq:9"]);
		} finally {
			rmSync(file, { force: true });
		}
	});

	it("gives each row exactly one task and none of the bulk-only flags", () => {
		const row = rowArgsFor(cli(["seq:1", "--task", "seq:1,seq:2", "--tasks-from", "-", "--dry-run", "--json", "--status", "cancelled"]), "seq:2", { positionalIsId: true });
		expect(row.flags).toEqual({ task: "seq:2", status: "cancelled" });
		expect(row.repeated?.task).toEqual(["seq:2"]);
		expect(row.positional).toEqual([]);
	});
});

describe("bulkExitCode", () => {
	const row = (ok: boolean, exitCode: number): BulkRowResult => ({ task: "x", ok, exitCode, message: "", stdout: "", stderr: "" });
	it("is success only when every task succeeded", () => {
		expect(bulkExitCode([row(true, 0), row(true, 0)])).toBe(0);
		expect(bulkExitCode([row(true, 0), row(false, 7)])).toBe(CLI_EXIT_CODE_BULK_PARTIAL_FAILURE);
	});
	it("keeps the single command's code when every task failed the same way", () => {
		expect(bulkExitCode([row(false, 7), row(false, 7)])).toBe(7);
		expect(bulkExitCode([row(false, 7), row(false, 1)])).toBe(CLI_EXIT_CODE_BULK_PARTIAL_FAILURE);
	});
});

describe("task move with several tasks", () => {
	it("asks for every cancellation at once as one batch, and one failure never stops the rest", async () => {
		mockSend.mockImplementation(async (_socket, method, params) => {
			if (method !== "task.requestCancellation") throw new Error(`unexpected ${method}`);
			const id = (params as { taskId: string }).taskId;
			if (id === "aaaaaaaa") return ok({ approved: true, task: task("aaaaaaaa-1", 1, "cancelled") });
			if (id === "bbbbbbbb") return ok({ approved: false });
			return err("Task not found: dddddddd");
		});

		await expect(handleTask("move", cli(["--task", "aaaaaaaa,bbbbbbbb", "--task", "dddddddd", "--status", "cancelled"]), SOCKET, null))
			.rejects.toThrow(`EXIT_${CLI_EXIT_CODE_BULK_PARTIAL_FAILURE}`);

		const requests = callsOf("task.requestCancellation");
		expect(requests.map((c) => c[2].taskId)).toEqual(["aaaaaaaa", "bbbbbbbb", "dddddddd"]);
		const batches = requests.map((c) => approvalBatchFromParams(c[2]));
		expect(new Set(batches.map((b) => b?.id)).size).toBe(1);
		expect(batches.map((b) => [b?.size, b?.index])).toEqual([[3, 0], [3, 1], [3, 2]]);
		expect(stdout).toMatch(/ok\s+aaaaaaaa\s+User approved — task aaaaaaaa moved to Cancelled\./);
		expect(stdout).toMatch(new RegExp(`failed\\s+bbbbbbbb\\s+User declined the cancellation request\\s+\\[exit ${CLI_EXIT_CODE_CANCELLATION_DECLINED}\\]`));
		expect(stdout).toMatch(/failed\s+dddddddd\s+Task not found: dddddddd\s+\[exit 1\]/);
		expect(stdout).toContain("1 of 3 succeeded, 2 failed");
		expect(stderr).toContain("in one dialog");
	});

	it("exits with the decline code when the user declined every task", async () => {
		mockSend.mockResolvedValue(ok({ approved: false }));
		await expect(handleTask("move", cli(["--task", "aaaaaaaa,bbbbbbbb", "--status", "cancelled"]), SOCKET, null))
			.rejects.toThrow(`EXIT_${CLI_EXIT_CODE_CANCELLATION_DECLINED}`);
		expect(stdout).toContain("task move: all 2 tasks failed; each was left as it was.");
		expect(stdout).not.toContain("went ahead");
	});

	it("prints one machine-readable row per task with --json and exits 0 when all succeeded", async () => {
		mockSend.mockImplementation(async (_s, _m, params) => ok({ approved: true, task: task(`${(params as { taskId: string }).taskId}-x`, 1, "completed") }));
		await expect(handleTask("move", cli(["--task", "aaaaaaaa,bbbbbbbb", "--status", "completed", "--json"]), SOCKET, null)).rejects.toThrow("EXIT_0");
		const out = JSON.parse(stdout);
		expect(out).toMatchObject({ command: "task move", total: 2, succeeded: 2, failed: 0, exitCode: 0 });
		expect(out.results.map((r: BulkRowResult) => [r.task, r.ok, r.exitCode])).toEqual([["aaaaaaaa", true, 0], ["bbbbbbbb", true, 0]]);
	});

	it("moves a plain status without a batch marker: nothing asks the user", async () => {
		mockSend.mockImplementation(async (_s, _m, params) => ok(task(`${(params as { taskId: string }).taskId}-1111`, 1, "review-by-user")));
		await expect(handleTask("move", cli(["--task", "aaaaaaaa,bbbbbbbb", "--status", "review-by-user"]), SOCKET, null)).rejects.toThrow("EXIT_0");
		const moves = callsOf("task.move");
		expect(moves).toHaveLength(2);
		expect(moves.every((c) => c[2].batch === undefined)).toBe(true);
	});

	// The app chimes once per call: every row of a bulk move, asking or not, shares one sound batch.
	it("gives every row of one bulk move the same sound batch, a new one per call", async () => {
		mockSend.mockImplementation(async (_s, method, params) => method === "task.move"
			? ok(task(`${(params as { taskId: string }).taskId}-1111`, 1, "review-by-user"))
			: ok({ approved: true, task: task(`${(params as { taskId: string }).taskId}-x`, 1, "completed") }));
		const soundBatchesOf = (method: string) => callsOf(method).map((c) => c[2].soundBatchId as string | undefined);

		await expect(handleTask("move", cli(["--task", "aaaaaaaa,bbbbbbbb", "--status", "review-by-user"]), SOCKET, null)).rejects.toThrow("EXIT_0");
		const plain = soundBatchesOf("task.move");
		expect(plain[0]).toMatch(/^[A-Za-z0-9-]{8,64}$/);
		expect(plain).toEqual([plain[0], plain[0]]);

		await expect(handleTask("move", cli(["--task", "aaaaaaaa,bbbbbbbb", "--status", "completed", "--force"]), SOCKET, null)).rejects.toThrow("EXIT_0");
		const forced = soundBatchesOf("task.requestCompletion");
		expect(forced[0]).toMatch(/^[A-Za-z0-9-]{8,64}$/);
		expect(forced).toEqual([forced[0], forced[0]]);
		expect(forced[0]).not.toBe(plain[0]);

		mockSend.mockClear();
		await expect(handleTask("move", cli(["--task", "aaaaaaaa,bbbbbbbb", "--status", "completed"]), SOCKET, null)).rejects.toThrow("EXIT_0");
		const asked = callsOf("task.requestCompletion").map((c) => c[2]);
		expect(asked.map((p) => p.soundBatchId)).toEqual(asked.map((p) => approvalBatchFromParams(p)?.id));

		mockSend.mockClear();
		await handleTask("move", cli(["--task", "aaaaaaaa", "--status", "review-by-user"]), SOCKET, null).catch(() => {});
		expect(callsOf("task.move")[0]?.[2].soundBatchId).toBeUndefined();
	});

	// Each start gets the ordinary launch dialog with its own agent pick, and the user's pace.
	it("asks for agent-asked starts one at a time, never as a batch, and a decline moves on to the next", async () => {
		const pending: Array<(resp: CliResponse) => void> = [];
		mockSend.mockImplementation((_s, method) => method === "task.move"
			? new Promise<CliResponse>((resolve) => pending.push(resolve))
			: Promise.resolve(ok({ autoApproveMs: 60_000 })));
		const run = handleTask("move", cli(["--task", "aaaaaaaa,bbbbbbbb,dddddddd", "--status", "in-progress", "--reason", "triage"]), SOCKET, CTX);
		const nextMove = async (count: number) => {
			await vi.waitFor(() => expect(callsOf("task.move")).toHaveLength(count));
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(callsOf("task.move")).toHaveLength(count);
		};

		await nextMove(1);
		pending[0]!(ok({ approved: true, launched: [{ taskId: "aaaaaaaa-1", seq: 1 }] }));
		await nextMove(2);
		// Each answer is reported as it lands, long before the summary.
		expect(stderr).toMatch(/\[1\/3\] ok\s+aaaaaaaa/);
		expect(stdout).toBe("");
		pending[1]!(ok({ approved: false }));
		await nextMove(3);
		expect(stderr).toMatch(/\[2\/3\] failed\s+bbbbbbbb/);
		pending[2]!(ok({ approved: true, launched: [{ taskId: "dddddddd-1", seq: 3 }] }));
		await expect(run).rejects.toThrow(`EXIT_${CLI_EXIT_CODE_BULK_PARTIAL_FAILURE}`);

		const moves = callsOf("task.move").map((c) => c[2]);
		expect(moves.map((p) => p.taskId)).toEqual(["aaaaaaaa", "bbbbbbbb", "dddddddd"]);
		expect(moves.every((p) => approvalBatchFromParams(p) === null)).toBe(true);
		expect(moves.map((p) => approvalQueuePositionFromParams(p))).toEqual([{ index: 0, size: 3 }, { index: 1, size: 3 }, { index: 2, size: 3 }]);
		expect(moves.every((p) => p.reason === "triage")).toBe(true);
		expect(stdout).toMatch(/failed\s+bbbbbbbb/);
		expect(stderr).toContain("one at a time");
		expect(stderr).toContain("run it in the background");
		expect(stderr).not.toContain("in one dialog");
	});

	it("--dry-run resolves every task and changes nothing", async () => {
		mockSend.mockImplementation(async (_s, method, params) => {
			if (method !== "task.show") throw new Error(`dry run sent ${method}`);
			const id = (params as { taskId: string }).taskId;
			return id === "zzzzzzzz" ? err("Task not found: zzzzzzzz") : ok(task(`${id}-1`, id === "aaaaaaaa" ? 12 : 13));
		});
		await expect(handleTask("move", cli(["--task", "aaaaaaaa,bbbbbbbb,zzzzzzzz", "--status", "cancelled", "--dry-run"]), SOCKET, null))
			.rejects.toThrow(`EXIT_${CLI_EXIT_CODE_BULK_PARTIAL_FAILURE}`);
		expect(stdout).toContain('would move <seq:12> "Task 12" (Agent is Working) → Cancelled — asks the user (one batch dialog)');
		expect(stdout).toMatch(/failed\s+zzzzzzzz\s+Task not found/);
		expect(stdout).toContain("1 of 3 tasks could not be resolved; dry run, nothing was changed.");
	});

	it("refuses a positional id next to a task list, and the hook-only flags", async () => {
		await expect(handleTask("move", cli(["seq:1", "--task", "seq:2,seq:3", "--status", "cancelled"]), SOCKET, null)).rejects.toThrow("EXIT_3");
		await expect(handleTask("move", cli(["--task", "seq:2,seq:3", "--status", "completed", "--codex-stop-hook"]), SOCKET, null)).rejects.toThrow("EXIT_3");
		expect(mockSend).not.toHaveBeenCalled();
	});
});

describe("task hibernate / wake / update with several tasks", () => {
	it("hibernates each task and parses each row's own --json", async () => {
		mockSend.mockImplementation(async (_s, _m, params) => {
			const id = (params as { taskId: string }).taskId;
			return ok(id === "aaaaaaaa"
				? { outcome: "hibernated", taskId: "aaaaaaaa-1", seq: 1, freedRssBytes: 0 }
				: { outcome: "nothing-to-free", taskId: "bbbbbbbb-1", seq: 2, reason: "not-running", message: "No live terminal." });
		});
		await expect(handleTask("hibernate", cli(["--task", "aaaaaaaa,bbbbbbbb", "--json"]), SOCKET, null)).rejects.toThrow(`EXIT_${CLI_EXIT_CODE_BULK_PARTIAL_FAILURE}`);
		const out = JSON.parse(stdout);
		expect(out.results[0].data).toMatchObject({ outcome: "hibernated" });
		expect(out.results[1]).toMatchObject({ ok: false, exitCode: CLI_EXIT_CODE_HIBERNATE_NOTHING_TO_FREE });
		// From a terminal outside any task nothing asks, so nothing is batched.
		expect(callsOf("task.hibernate").every((c) => c[2].batch === undefined)).toBe(true);
	});

	it("asks wake requests made from inside a task one at a time, never as a batch", async () => {
		mockSend.mockResolvedValue(ok({ outcome: "woke-shell", taskId: "x", seq: 1, backend: "tmux" }));
		await expect(handleTask("wake", cli(["--task", "aaaaaaaa,bbbbbbbb", "--shell"]), SOCKET, CTX)).rejects.toThrow("EXIT_0");
		const wakes = callsOf("task.wake").map((c) => c[2]);
		expect(wakes.every((p) => approvalBatchFromParams(p) === null)).toBe(true);
		expect(wakes.map((p) => approvalQueuePositionFromParams(p)?.index)).toEqual([0, 1]);
	});

	it("still batches hibernate requests made from inside a task", async () => {
		mockSend.mockResolvedValue(ok({ outcome: "hibernated", taskId: "x", seq: 1, freedRssBytes: 0 }));
		await expect(handleTask("hibernate", cli(["--task", "aaaaaaaa,bbbbbbbb"]), SOCKET, CTX)).rejects.toThrow("EXIT_0");
		const hibernates = callsOf("task.hibernate").map((c) => c[2]);
		expect(hibernates.map((p) => approvalBatchFromParams(p)?.index)).toEqual([0, 1]);
		expect(hibernates.every((p) => approvalQueuePositionFromParams(p) === null)).toBe(true);
	});

	it("updates shared fields on every task but refuses per-task text", async () => {
		mockSend.mockImplementation(async (_s, _m, params) => ok({ ...task(`${(params as { taskId: string }).taskId}-1`, 1), manualCompletion: true }));
		await expect(handleTask("update", cli(["--task", "aaaaaaaa,bbbbbbbb", "--manual-completion", "on"]), SOCKET, null)).rejects.toThrow("EXIT_0");
		expect(callsOf("task.update")).toHaveLength(2);

		mockSend.mockClear();
		await expect(handleTask("update", cli(["--task", "aaaaaaaa,bbbbbbbb", "--title", "Same title"]), SOCKET, null)).rejects.toThrow("EXIT_3");
		expect(mockSend).not.toHaveBeenCalled();
	});
});

describe("note add / label add with several tasks", () => {
	it("adds the same note to every task, reading stdin once", async () => {
		mockReadStdin.mockResolvedValue("Superseded by <seq:900>.\n");
		mockSend.mockImplementation(async (_s, _m, params) => ok({ ...task(`${(params as { taskId: string }).taskId}-1`, 1), notes: [{ id: "note-1234", content: "x", source: "ai", createdAt: "" }] }));
		await expect(handleNote("add", cli(["-", "--task", "aaaaaaaa,bbbbbbbb"]), SOCKET, null)).rejects.toThrow("EXIT_0");
		expect(mockReadStdin).toHaveBeenCalledTimes(1);
		expect(callsOf("note.add").map((c) => [c[2].taskId, c[2].content])).toEqual([["aaaaaaaa", "Superseded by <seq:900>."], ["bbbbbbbb", "Superseded by <seq:900>."]]);
	});

	it("adds labels on every task", async () => {
		mockSend.mockImplementation(async (_s, _m, params) => ok({ ...task(`${(params as { taskId: string }).taskId}-1`, 1), labelIds: ["lab12345"] }));
		await expect(handleLabel("add", cli(["lab12345", "--task", "aaaaaaaa,bbbbbbbb", "--project", "proj-001"]), SOCKET, null)).rejects.toThrow("EXIT_0");
		expect(callsOf("task.addLabels").map((c) => c[2].taskId)).toEqual(["aaaaaaaa", "bbbbbbbb"]);
	});

	it("refuses a bulk completion or hibernate that names the calling task, before anything moves", async () => {
		mockSend.mockImplementation(async (_s, method, params) => {
			if (method !== "task.show") throw new Error(`sent ${method}`);
			const id = (params as { taskId: string }).taskId;
			return ok(task(id.startsWith("cccccccc") ? CTX.taskId! : `${id}-1`, id.startsWith("cccccccc") ? 77 : 12));
		});
		await expect(handleTask("move", cli(["--task", "aaaaaaaa,cccccccc", "--status", "completed"]), SOCKET, CTX)).rejects.toThrow("EXIT_3");
		expect(stderr).toContain("cannot include this task itself (<seq:77>)");
		await expect(handleTask("hibernate", cli(["--task", "cccccccc,aaaaaaaa"]), SOCKET, CTX)).rejects.toThrow("EXIT_3");
		expect(callsOf("task.show").length).toBeGreaterThan(0);
		expect(mockSend.mock.calls.every((c) => c[1] === "task.show")).toBe(true);
	});

	it("previews the caller's own task with a bare --dry-run", async () => {
		mockSend.mockImplementation(async (_s, method, params) => {
			if (method !== "task.show") throw new Error(`dry run sent ${method}`);
			return ok(task((params as { taskId: string }).taskId, 77));
		});
		await expect(handleTask("move", cli(["--status", "completed", "--dry-run"]), SOCKET, CTX)).rejects.toThrow("EXIT_0");
		expect(stdout).toContain('would move <seq:77> "Task 77"');
	});
});
