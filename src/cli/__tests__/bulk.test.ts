import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleNote } from "../commands/note";
import { handleTask } from "../commands/task";
import { readBulkTaskRefs } from "../bulk";
import { parseArgs, type ParsedArgs } from "../args";
import type { CliContext } from "../context";
import type { CliResponse, Task } from "../../shared/types";
import {
	CLI_EXIT_CODE_BULK_PARTIAL_FAILURE,
	CLI_EXIT_CODE_CANCELLATION_DECLINED,
	CLI_EXIT_CODE_HIBERNATE_NOTHING_TO_FREE,
	CLI_EXIT_CODE_USAGE_ERROR,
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
	it("rejects single-task note JSON instead of previewing a command that cannot run", async () => {
		mockSend.mockResolvedValue(ok(task(CTX.taskId!, 1)));
		for (const flags of [[], ["--dry-run"]]) {
			await expect(handleNote("add", cli(["text", "--json", ...flags]), SOCKET, CTX))
				.rejects.toThrow(`EXIT_${CLI_EXIT_CODE_USAGE_ERROR}`);
		}
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("takes a repeated --task, a comma list and --tasks-from - together", async () => {
		mockReadStdin.mockResolvedValue("seq:4\nseq:5\n");
		expect(await readBulkTaskRefs(cli(["--task", "seq:1", "--task", "seq:2,seq:3", "--tasks-from", "-"]))).toEqual(["seq:1", "seq:2", "seq:3", "seq:4", "seq:5"]);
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
		expect(moves.map((p) => approvalQueuePositionFromParams(p))).toEqual([
			// What dev3 asks about itself when a restart cuts this start off.
			{ index: 0, size: 3, rest: ["bbbbbbbb", "dddddddd"] }, { index: 1, size: 3, rest: ["dddddddd"] }, { index: 2, size: 3 },
		]);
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
});

describe("note add / label add with several tasks", () => {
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
});
