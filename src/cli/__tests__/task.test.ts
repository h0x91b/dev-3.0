import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleTask } from "../commands/task";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { Task, CliResponse } from "../../shared/types";
import { CLI_EXIT_CODE_LAUNCH_DECLINED } from "../../shared/cli-exit-codes";
import { LAUNCH_PREPARATION_REPORT_BUDGET_MS } from "../../shared/launch-preparation";

vi.mock("../context", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../context")>();
	return { ...actual, readProjectDirect: vi.fn(actual.readProjectDirect) };
});

vi.mock("../stdin", () => ({
	readStdin: vi.fn(),
}));

// Its own test is in pr-watch.test.ts; here a GH_TOKEN in the environment must not reach the real gh.
vi.mock("../gh-login", async (importOriginal) => ({
	...(await importOriginal<typeof import("../gh-login")>()),
	callerGitHubLoginParams: vi.fn(() => ({})),
}));

// Mock sendRequest so we never hit a real socket
vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

import { sendRequest } from "../socket-client";
import { readStdin } from "../stdin";
import { callerGitHubLoginParams } from "../gh-login";
const mockSend = vi.mocked(sendRequest);
const mockReadStdin = vi.mocked(readStdin);

let stdoutOutput: string;
let stderrOutput: string;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

const SOCKET = "/tmp/test.sock";

const FAKE_TASK: Task = {
	id: "aaaaaaaa-1111-2222-3333-444444444444",
	seq: 42,
	projectId: "proj-001",
	title: "Fix the login bug",
	description: "Users report 500 on login with SSO enabled",
	status: "in-progress",
	baseBranch: "main",
	branchName: "dev3/task-aaaaaaaa",
	worktreePath: "/tmp/worktrees/proj/aaaaaaaa/worktree",
	groupId: null,
	variantIndex: null,
	agentId: null,
	configId: null,
	createdAt: "2026-03-01T10:00:00Z",
	updatedAt: "2026-03-01T12:00:00Z",
	movedAt: "2026-03-01T11:00:00Z",
};

const CTX: CliContext = {
	projectId: "proj-001",
	taskId: "aaaaaaaa-1111-2222-3333-444444444444",
	socketPath: SOCKET,
};

function okResp(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
}

function errResp(error: string): CliResponse {
	return { id: "test-id", ok: false, error };
}

function args(positional: string[] = [], flags: Record<string, string> = {}): ParsedArgs {
	return { positional, flags };
}

beforeEach(() => {
	stdoutOutput = "";
	stderrOutput = "";
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		stdoutOutput += String(chunk);
		return true;
	});
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
		stderrOutput += String(chunk);
		return true;
	});
	exitSpy = vi.spyOn(process, "exit").mockImplementation((_code?: string | number | null) => {
		throw new Error(`EXIT_${_code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockSend.mockReset();
	mockReadStdin.mockReset();
	// The suite may itself run inside a tmux pane; only the tests about panes set one.
	vi.stubEnv("TMUX_PANE", "");
	vi.stubEnv("DEV3_PANE_ID", "");
});

afterEach(() => {
	vi.unstubAllEnvs();
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

/** The `task.move` call, skipping the `approval.policy` pre-flight in front of it. */
function moveCall(mock: { mock: { calls: unknown[][] } }) {
	return mock.mock.calls.find((call) => call[1] === "task.move") as
		[string, string, Record<string, unknown>, Record<string, unknown>] | undefined;
}

function lastParams(): Record<string, unknown> {
	return mockSend.mock.calls[mockSend.mock.calls.length - 1]![2] as Record<string, unknown>;
}

function resetIO(): void {
	stdoutOutput = "";
	stderrOutput = "";
	mockSend.mockReset();
	mockReadStdin.mockReset();
}

type Refusal = { label: string; sub: string; a: ParsedArgs; ctx?: CliContext | null; stderr?: string[]; exit?: string };

/** Each case must fail with a usage-style exit before anything reaches the app. */
async function expectRefusedBeforeSending(cases: Refusal[]): Promise<void> {
	for (const c of cases) {
		resetIO();
		await expect(handleTask(c.sub, c.a, SOCKET, c.ctx ?? null), c.label).rejects.toThrow(c.exit ?? "EXIT_3");
		for (const snippet of c.stderr ?? []) expect(stderrOutput, c.label).toContain(snippet);
		expect(mockSend, c.label).not.toHaveBeenCalled();
	}
}

// ─── task show ───────────────────────────────────────────────────────────────

describe("task show", () => {
	it("shows a task by explicit ID with its default fields", async () => {
		mockSend.mockResolvedValue(okResp(FAKE_TASK));

		await handleTask("show", args(["aaaaaaaa"]), SOCKET, null);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.show", { taskId: "aaaaaaaa" });
		expect(stdoutOutput).toContain("Fix the login bug");
		expect(stdoutOutput).toContain("Agent is Working");
		expect(stdoutOutput).toMatch(/Priority:\s*P3/);
		expect(stdoutOutput).toContain("Description:");
		expect(stdoutOutput).toContain("Users report 500");
		for (const absent of ["Created by", "Draft:", "Overview:"]) expect(stdoutOutput, absent).not.toContain(absent);
	});

	it("takes task and project from context unless --project overrides it", async () => {
		mockSend.mockResolvedValue(okResp(FAKE_TASK));

		await handleTask("show", args(), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.show", { taskId: CTX.taskId, projectId: CTX.projectId });

		await handleTask("show", args(["aaaaaaaa"]), SOCKET, CTX);
		expect(lastParams().projectId).toBe(CTX.projectId);

		await handleTask("show", args(["aaaaaaaa"], { project: "other-proj" }), SOCKET, CTX);
		expect(lastParams().projectId).toBe("other-proj");
	});
});

// ─── task create ─────────────────────────────────────────────────────────────

describe("task create", () => {
	const createdTask: Task = { ...FAKE_TASK, status: "todo", seq: 43, title: "New task" };

	it("creates task with explicit --project and --title and prints its seq and short ID", async () => {
		mockSend.mockResolvedValue(okResp(createdTask));

		await handleTask("create", args([], { project: "proj-001", title: "New task" }), SOCKET, null);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.create", {
			projectId: "proj-001",
			title: "New task",
		});
		expect(stdoutOutput).toContain("Created task");
		expect(stdoutOutput).toContain("New task");
		expect(stdoutOutput).toContain("(<seq:proj-001/43>)");
		expect(stdoutOutput).toContain("aaaaaaaa"); // first 8 chars
	});

	it("takes the project from context and names the task it runs inside as the creator, even for another project", async () => {
		mockSend.mockResolvedValue(okResp(createdTask));

		await handleTask("create", args([], { title: "New task" }), SOCKET, CTX);
		expect(lastParams().projectId).toBe(CTX.projectId);

		await handleTask("create", args([], { project: "proj-other", title: "New task" }), SOCKET, CTX);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "task.create", {
			projectId: "proj-other",
			title: "New task",
			sourceTaskId: CTX.taskId,
		});
	});

	describe("--pr / --branch", () => {
		it("sends --pr, implies pr-review, says where the worktree starts, and yields to an explicit --type", async () => {
			mockSend.mockResolvedValue(okResp({
				...createdTask,
				taskType: "pr-review",
				existingBranch: "arditti/fix/ctrl-o",
				foreignCode: true,
			}));

			await handleTask("create", args([], { project: "proj-001", title: "Review of #1512", pr: "1512" }), SOCKET, null);

			expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.create", {
				projectId: "proj-001",
				title: "Review of #1512",
				taskType: "pr-review",
				pr: "1512",
			}, { timeoutMs: expect.any(Number) });
			expect(mockSend.mock.calls[0]![3]?.timeoutMs).toBeGreaterThan(60_000);
			expect(stderrOutput).toContain("Starts on: arditti/fix/ctrl-o");
			expect(stderrOutput).toContain("someone else's code");

			resetIO();
			mockSend.mockResolvedValue(okResp(createdTask));
			await handleTask("create", args([], { project: "proj-001", title: "X", pr: "5", type: "standard" }), SOCKET, null);
			expect(lastParams()).not.toHaveProperty("taskType");
			expect(lastParams().pr).toBe("5");

			resetIO();
			mockSend.mockResolvedValue(okResp(createdTask));
			vi.mocked(callerGitHubLoginParams).mockReturnValueOnce({ githubLogin: "home" });
			await handleTask("create", args([], { project: "proj-001", title: "X", pr: "5" }), SOCKET, null);
			expect(lastParams().githubLogin).toBe("home");
		});
	});
});

// ─── task create: description sources ───────────────────────────────────────
// With @file syntax the file content lands in positional[0] after
// resolveFileArgs. Bug once: createTask ignored positional args entirely and the
// file content was lost.

describe("task create description sources", () => {
	it("reads --description - from stdin without altering Markdown, using its first line when --title is omitted", async () => {
		mockSend.mockResolvedValue(okResp(FAKE_TASK));
		const markdown = '# Release notes\n\nUse **bold** and quote: "quoted".\n';
		mockReadStdin.mockResolvedValue(markdown);

		await handleTask("create", args([], { project: "proj-001", title: "Release notes", description: "-" }), SOCKET, null);

		expect(mockReadStdin).toHaveBeenCalledOnce();
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.create", {
			projectId: "proj-001",
			title: "Release notes",
			description: markdown,
		});

		resetIO();
		mockSend.mockResolvedValue(okResp(FAKE_TASK));
		const untitled = "Release notes\n\n- Preserve this line exactly.\n";
		mockReadStdin.mockResolvedValue(untitled);
		await handleTask("create", args([], { project: "proj-001", description: "-" }), SOCKET, null);
		expect(lastParams().title).toBe("Release notes");
		expect(lastParams().description).toBe(untitled);
	});

	it("refuses a positional description together with --description instead of dropping one", async () => {
		await expectRefusedBeforeSending([
			{ label: "--description text", sub: "create", a: args(["positional text"], { project: "proj-001", title: "T", description: "flag text" }) },
			{ label: "--description -", sub: "create", a: args(["positional text"], { project: "proj-001", title: "T", description: "-" }) },
		]);
		expect(mockReadStdin).not.toHaveBeenCalled();
	});
});

// ─── task update ─────────────────────────────────────────────────────────────

describe("task update", () => {
	it("updates title and description with explicit task ID", async () => {
		mockSend.mockResolvedValue(okResp({ ...FAKE_TASK, title: "Updated title" }));

		await handleTask("update", args(["aaaaaaaa"], { title: "Updated title", description: "D" }), SOCKET, null);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.update", {
			taskId: "aaaaaaaa",
			title: "Updated title",
			description: "D",
		});
		expect(stdoutOutput).toContain("Updated task");
		expect(stdoutOutput).toContain("Updated title");
	});

	it("takes task and project from context, lets --project override it, and injects no project without one", async () => {
		mockSend.mockResolvedValue(okResp(FAKE_TASK));

		await handleTask("update", args([], { title: "New title" }), SOCKET, CTX);
		expect(lastParams().taskId).toBe(CTX.taskId);
		expect(lastParams().projectId).toBe(CTX.projectId);

		await handleTask("update", args([], { title: "T", project: "other" }), SOCKET, CTX);
		expect(lastParams().projectId).toBe("other");

		// A foreign task by explicit ID, no context: the server resolves it by ID alone.
		await handleTask("update", args(["bbbbbbbb"], { title: "Foreign update" }), SOCKET, null);
		expect(lastParams().taskId).toBe("bbbbbbbb");
		expect(lastParams()).not.toHaveProperty("projectId");
	});

	it("clears the description when --description is empty or whitespace-only", async () => {
		// Tri-state: a present flag (even empty/whitespace) means set, absent means leave alone.
		mockSend.mockResolvedValue(okResp({ ...FAKE_TASK, description: "" }));
		for (const value of ["   ", ""]) {
			await handleTask("update", args(["aaaaaaaa"], { description: value }), SOCKET, null);
			expect(lastParams(), JSON.stringify(value)).toHaveProperty("description", "");
		}
	});

	it("never reports an undelivered role change as a success, and says a held one is still coming", async () => {
		const respond = (roleDelivery: string) =>
			mockSend.mockResolvedValue(okResp({ task: { ...FAKE_TASK, taskType: "coordinator" }, titlePreserved: false, roleDelivery }));

		respond("not-delivered");
		await handleTask("update", args(["aaaaaaaa"], { type: "coordinator" }), SOCKET, null);
		expect(stderrOutput).toContain("could NOT tell the running agent");

		// Held behind the agent's open prompt: it will arrive, so pasting it too would double it.
		stderrOutput = "";
		respond("held");
		await handleTask("update", args(["aaaaaaaa"], { type: "coordinator" }), SOCKET, null);
		expect(stderrOutput).toContain("sent after it is answered");
		expect(stderrOutput).not.toContain("paste the new role in yourself");
	});
});

// ─── explicit target flags (--id / --task / --task-id) ───────────────────────
// They let agents show/update/move ANY task, not just the current one, and must
// never silently fall back to the context task.

describe("explicit task target flags", () => {
	type Target = { label: string; positional?: string[]; flags: Record<string, string>; ctx: CliContext | null; expected: string };
	const targets: Target[] = [
		{ label: "--id without a positional", flags: { id: "bbbbbbbb" }, ctx: null, expected: "bbbbbbbb" },
		{ label: "--id over context", flags: { id: "bbbbbbbb" }, ctx: CTX, expected: "bbbbbbbb" },
		{ label: "positional over --id", positional: ["cccccccc"], flags: { id: "bbbbbbbb" }, ctx: null, expected: "cccccccc" },
		{ label: "--task over context", flags: { task: "bbbbbbbb" }, ctx: CTX, expected: "bbbbbbbb" },
		{ label: "--task-id over context", flags: { "task-id": "cccccccc" }, ctx: CTX, expected: "cccccccc" },
	];

	it.each<{ sub: string; method: string; extra: Record<string, string> }>([
		{ sub: "show", method: "task.show", extra: {} },
		{ sub: "update", method: "task.update", extra: { title: "T" } },
		{ sub: "move", method: "task.move", extra: { status: "review-by-user" } },
	])("task $sub resolves the target in the right order", async ({ sub, method, extra }) => {
		for (const t of targets) {
			resetIO();
			mockSend.mockResolvedValue(okResp(FAKE_TASK));
			await handleTask(sub, args(t.positional ?? [], { ...t.flags, ...extra }), SOCKET, t.ctx);
			const call = mockSend.mock.calls.find((c) => c[1] === method);
			expect(call?.[2]?.taskId, t.label).toBe(t.expected);
		}
	});

	it("rejects unknown flags instead of falling back to context", async () => {
		await expectRefusedBeforeSending([
			{ label: "--taskk", sub: "update", a: args([], { taskk: "bbbbbbbb", description: "D" }), ctx: CTX, stderr: ["Unknown option", "--taskk"] },
		]);
	});
});

// ─── task move ───────────────────────────────────────────────────────────────

describe("task move", () => {
	it("moves task to new status with explicit ID and prints arrow notation", async () => {
		mockSend.mockResolvedValue(okResp({ ...FAKE_TASK, status: "review-by-ai" as const }));

		await handleTask("move", args(["aaaaaaaa"], { status: "review-by-ai" }), SOCKET, null);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.move", {
			taskId: "aaaaaaaa",
			newStatus: "review-by-ai",
		});
		expect(stdoutOutput).toContain("Moved task");
		expect(stdoutOutput).toMatch(/→.*AI Review/);
	});

	it("keeps hook flags off the wire: --tolerate-app-offline changes nothing, --codex-stop-hook prints minimal JSON", async () => {
		// --tolerate-app-offline only softens the app-offline exit code (decided before
		// dispatch, in main.ts); a reachable app must behave exactly as without it.
		mockSend.mockResolvedValue(okResp({ ...FAKE_TASK, status: "in-progress" as const }));
		await handleTask("move", args(["aaaaaaaa"], { status: "in-progress", "tolerate-app-offline": "true" }), SOCKET, null);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.move", { taskId: "aaaaaaaa", newStatus: "in-progress" });
		expect(stderrOutput).not.toContain("Unknown flag");

		resetIO();
		mockSend.mockResolvedValue(okResp({ ...FAKE_TASK, status: "review-by-user" as const }));
		await handleTask("move", args(["aaaaaaaa"], { status: "review-by-user", "codex-stop-hook": "true" }), SOCKET, null);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.move", { taskId: "aaaaaaaa", newStatus: "review-by-user" });
		expect(stdoutOutput).toBe("{}");
	});
});

// ─── task move --status completed (agent completion request) ────────────────
// "completed" is not a direct move: the CLI sends task.requestCompletion and
// blocks until the user answers the approval dialog in the app.

describe("task move --status completed", () => {
	it("sends task.requestCompletion with the long approval timeout, and prints minimal JSON for Codex stop hooks", async () => {
		mockSend.mockResolvedValue(okResp({ approved: true, task: { ...FAKE_TASK, status: "completed" } }));

		await handleTask("move", args(["aaaaaaaa"], { status: "completed" }), SOCKET, null);

		expect(mockSend).toHaveBeenCalledWith(
			SOCKET,
			"task.requestCompletion",
			{ taskId: "aaaaaaaa" },
			{ timeoutMs: 10 * 60 * 1000 },
		);
		expect(stderrOutput).toContain("requires user approval");
		expect(stdoutOutput).toContain("User approved");
		expect(stdoutOutput).toContain("moved to Completed");

		stdoutOutput = "";
		await handleTask("move", args(["aaaaaaaa"], { status: "completed", "codex-stop-hook": "true" }), SOCKET, null);
		expect(stdoutOutput).toBe("{}");
	});

	it("sends force with --force without waiting on a dialog, and surfaces the app's refusal when the task never opted in", async () => {
		mockSend.mockResolvedValue(okResp({ approved: true, task: { ...FAKE_TASK, status: "completed" } }));
		await handleTask("move", args(["aaaaaaaa"], { status: "completed", force: "true" }), SOCKET, null);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.requestCompletion", { taskId: "aaaaaaaa", force: true }, { timeoutMs: 2 * 60 * 1000 });
		expect(stderrOutput).not.toContain("requires user approval");
		expect(stdoutOutput).toContain("Completed without asking (--force)");

		mockSend.mockResolvedValue(errResp("This task has not opted in to self-completion"));
		await expect(
			handleTask("move", args(["aaaaaaaa"], { status: "completed", force: "true" }), SOCKET, null),
		).rejects.toThrow();
		expect(stderrOutput).toContain("has not opted in to self-completion");
	});

	it("exits 6 with the voided wording or the user's decline, and 1 on a server error", async () => {
		mockSend.mockResolvedValue(okResp({ approved: false, stale: true, taskStatus: "cancelled" }));
		await expect(handleTask("move", args(["aaaaaaaa"], { status: "completed" }), SOCKET, null)).rejects.toThrow("EXIT_6");
		expect(stderrOutput).toContain("voided before anyone answered");
		expect(stderrOutput).not.toContain("User declined");

		stderrOutput = "";
		mockSend.mockResolvedValue(okResp({ approved: false, stale: true, taskStatus: null }));
		await expect(handleTask("move", args(["aaaaaaaa"], { status: "completed" }), SOCKET, null)).rejects.toThrow("EXIT_6");
		expect(stderrOutput).toContain("was deleted");
		stderrOutput = "";
		mockSend.mockResolvedValue(okResp({ approved: false }));

		await expect(
			handleTask("move", args(["aaaaaaaa"], { status: "completed" }), SOCKET, null),
		).rejects.toThrow("EXIT_6");
		expect(stderrOutput).toContain("User declined the completion request");
		expect(stderrOutput).toContain("session stays alive");
		stderrOutput = "";
		mockSend.mockResolvedValue(errResp("Task is already completed"));

		await expect(
			handleTask("move", args(["aaaaaaaa"], { status: "completed" }), SOCKET, null),
		).rejects.toThrow("EXIT_1");
		expect(stderrOutput).toContain("Task is already completed");
	});
});

// A reset: `todo` on a task with a run. The user approves it in the app, whoever
// asks — no task context grants consent (T17, T17b).
describe("task move --status todo", () => {
	it("always goes through task.requestReset with the long approval timeout, with or without a task context", async () => {
		for (const ctx of [null, CTX]) {
			mockSend.mockReset();
			mockSend.mockResolvedValue(okResp({ approved: true, task: { ...FAKE_TASK, status: "todo" } }));
			await handleTask("move", args(["aaaaaaaa"], { status: "todo" }), SOCKET, ctx);
			expect(mockSend.mock.calls.map((call) => call[1])).toEqual(["task.requestReset"]);
			expect(mockSend.mock.calls[0]![3]).toEqual({ timeoutMs: 10 * 60 * 1000 });
		}
		expect(stderrOutput).toContain("resets it");
		expect(stdoutOutput).toContain("moved to To Do");
	});
});

// ─── task move --status cancelled (agent cancellation request) ──────────────
// Same approval contract as `completed`, its own method and its own exit code:
// "the work landed" and "the work is garbage" must not be one answer.

describe("task move --status cancelled", () => {
	it("sends task.requestCancellation with the long approval timeout", async () => {
		mockSend.mockResolvedValue(okResp({ approved: true, task: { ...FAKE_TASK, status: "cancelled" } }));

		await handleTask("move", args(["aaaaaaaa"], { status: "cancelled" }), SOCKET, null);

		expect(mockSend).toHaveBeenCalledWith(
			SOCKET,
			"task.requestCancellation",
			{ taskId: "aaaaaaaa" },
			{ timeoutMs: 10 * 60 * 1000 },
		);
		expect(stderrOutput).toContain("requires user approval");
		expect(stdoutOutput).toContain("User approved");
		expect(stdoutOutput).toContain("moved to Cancelled");
	});

	it("exits with code 22 when the user declines", async () => {
		mockSend.mockResolvedValue(okResp({ approved: false }));

		await expect(
			handleTask("move", args(["aaaaaaaa"], { status: "cancelled" }), SOCKET, null),
		).rejects.toThrow("EXIT_22");
		expect(stderrOutput).toContain("User declined the cancellation request");
		expect(stderrOutput).toContain("session stays alive");
	});
});

// ─── approval after a dropped socket ────────────────────────────────────────
// The request lives in the app, not on the connection. When the socket drops
// mid-wait the CLI asks the SAME app where it stands (approval.status) and only
// re-attaches (attachOnly) to a request it confirmed is pending — so neither a
// retry nor a restart can ever open a second dialog. Pending, declined,
// approved and unknown each get their own exit.

function emptyResponse(): Error {
	const err = new Error("Empty response from server");
	err.name = "EmptyResponseError";
	return err;
}

type Step = CliResponse | Error;

/** Script sendRequest per method; each call consumes the next step (the last one repeats). */
function script(steps: Record<string, Step[]>): void {
	mockSend.mockImplementation(async (_socket, method) => {
		const queue = steps[method];
		if (!queue || queue.length === 0) throw new Error(`unexpected ${method}`);
		const step = queue.length > 1 ? queue.shift()! : queue[0];
		if (step instanceof Error) throw step;
		return step;
	});
}

function status(state: "pending" | "answered" | "none", taskStatus: string, approved?: boolean) {
	return okResp({ kind: "cancel", state, taskStatus, ...(approved === undefined ? {} : { approved }) });
}

function callsOf(method: string) {
	return mockSend.mock.calls.filter((call) => call[1] === method);
}

// S4/S6 (Seq 2003 review 2003-010): a legacy To Do card that owns a worktree is
// ALREADY `todo`, so for a reset the status alone proves nothing.
describe("task move --status todo after the socket drops", () => {
	const method = "task.requestReset";
	const reset = (state: "pending" | "answered" | "none", resetNeeded: boolean, extra: Record<string, unknown> = {}) =>
		okResp({ kind: "reset", state, taskStatus: "todo", resetNeeded, ...extra });

	it("a pending request on a todo card is still pending (exit 25), not a false success", async () => {
		script({ [method]: [new Error("Socket timeout (600s)")], "approval.status": [reset("pending", true)] });
		await expect(handleTask("move", args(["aaaaaaaa"], { status: "todo" }), SOCKET, null)).rejects.toThrow("EXIT_25");
		expect(stdoutOutput).not.toContain("now To Do");
	});
});

// Completion and cancellation share one re-attach loop (waitForDestructiveApproval),
// so only the per-kind outcomes run for both; the loop mechanics run once, for cancel.
describe.each([
	{ status: "cancelled", method: "task.requestCancellation", declineExit: "EXIT_22" },
	{ status: "completed", method: "task.requestCompletion", declineExit: "EXIT_6" },
] as const)("task move --status $status after the socket drops", ({ status: target, method, declineExit }) => {
	it("re-attaches to a request the app confirms is pending, and reports the user's answer", async () => {
		script({
			[method]: [emptyResponse(), okResp({ approved: true, task: { ...FAKE_TASK, status: target } })],
			"approval.status": [status("pending", "in-progress")],
		});

		await handleTask("move", args(["aaaaaaaa"], { status: target }), SOCKET, null);

		const requests = callsOf(method);
		expect(requests).toHaveLength(2);
		expect(requests[0][2]).toEqual({ taskId: "aaaaaaaa" });
		expect(requests[1][2]).toEqual({ taskId: "aaaaaaaa", attachOnly: true });
		expect(stderrOutput).toContain("still pending there");
		expect(stdoutOutput).toContain("User approved");
	});

	it("never re-sends the request when the app says the user already declined", async () => {
		script({ [method]: [emptyResponse()], "approval.status": [status("answered", "in-progress", false)] });

		await expect(handleTask("move", args(["aaaaaaaa"], { status: target }), SOCKET, null)).rejects.toThrow(declineExit);
		expect(callsOf(method)).toHaveLength(1);
		expect(stderrOutput).toContain("User declined");
	});
});

describe("task move --status cancelled: re-attach loop after the socket drops", () => {
	const target = "cancelled";
	const method = "task.requestCancellation";

	it("exits 26 without re-asking when the app has no record and the task has not moved", async () => {
		script({ [method]: [emptyResponse()], "approval.status": [status("none", "in-progress")] });

		await expect(handleTask("move", args(["aaaaaaaa"], { status: target }), SOCKET, null)).rejects.toThrow("EXIT_26");
		expect(callsOf(method)).toHaveLength(1);
		expect(stderrOutput).toContain("outcome is unknown");
		// No record is not evidence either way.
		expect(stderrOutput).toContain("not evidence");
		expect(stderrOutput).not.toContain("User declined");
		expect(stderrOutput).not.toMatch(/nothing was approved/i);
	});

	it("never re-attaches through an app that does not know approval.status", async () => {
		vi.useFakeTimers();
		try {
			// An old app would read attachOnly as a fresh ask and answer it; the CLI
			// must never get that far.
			script({
				[method]: [emptyResponse(), okResp({ approved: true, task: { ...FAKE_TASK, status: target } })],
				"approval.status": [errResp("Unknown method: approval.status")],
			});

			const run = expect(handleTask("move", args(["aaaaaaaa"], { status: target }), SOCKET, null)).rejects.toThrow("EXIT_26");
			await vi.advanceTimersByTimeAsync(61_000);
			await run;
			expect(callsOf(method)).toHaveLength(1);
			expect(stderrOutput).toContain("could not be reached again");
		} finally {
			vi.useRealTimers();
		}
	});
});

// ─── task (unknown subcommand) / task list ──────────────────────────────────

// ─── agent-initiated launch approval ─────────────────────────────────────────

describe("task move — agent asking to start another task", () => {
	const OTHER = "bbbbbbbb-1111-2222-3333-444444444444";
	const BASELINE_MS = 10 * 60 * 1000 + LAUNCH_PREPARATION_REPORT_BUDGET_MS;
	const launch = () => handleTask("move", args([], { task: OTHER, status: "in-progress" }), SOCKET, CTX);

	it("tells the app which task is asking, waits the baseline, and prints the new task's seq and how to talk to it", async () => {
		mockSend.mockResolvedValue(okResp({ approved: true, seq: 77, title: "Other task", launched: [{ variantIndex: null, replyCommand: 'dev3 message --task seq:77 "your message"' }] }));

		await launch();

		// A cheap `approval.policy` read comes first so the CLI can size its own
		// timeout to the configured delay — the move itself is the second call.
		expect(mockSend.mock.calls[0]![1]).toBe("approval.policy");
		const move = moveCall(mockSend)!;
		expect(move[2]!.sourceTaskId).toBe(CTX.taskId);
		// The dialog can sit open for minutes, so this call waits far longer than
		// the default socket timeout.
		expect(move[3]).toEqual({ timeoutMs: BASELINE_MS });
		expect(stdoutOutput).toContain("seq:77");
		expect(stdoutOutput).toContain("dev3 message --task seq:77");
	});

	it("exits with the launch-declined code when the user says no, and says voided when the target went away mid-dialog", async () => {
		mockSend.mockResolvedValue(okResp({ approved: false }));
		await expect(launch()).rejects.toThrow(`EXIT_${CLI_EXIT_CODE_LAUNCH_DECLINED}`);
		expect(stderrOutput).toContain("declined the launch request");

		stderrOutput = "";
		mockSend.mockResolvedValue(okResp({ approved: false, stale: true }));
		await expect(launch()).rejects.toThrow(`EXIT_${CLI_EXIT_CODE_LAUNCH_DECLINED}`);
		expect(stderrOutput).toContain("voided before anyone answered");
		expect(stderrOutput).not.toContain("User declined");
	});

	describe("--handoff-file", () => {
		it("sends the file's text so the launched agent gets it without a second message, and nothing without the flag", async () => {
			const path = join(tmpdir(), `dev3-handoff-${Date.now()}.md`);
			writeFileSync(path, "  Report to Seq 1141 only.\n", "utf8");
			mockSend.mockResolvedValue(okResp({ approved: true, seq: 77, title: "Other", launched: [{ variantIndex: null, replyCommand: "x" }] }));

			try {
				await handleTask("move", args([], { task: OTHER, status: "in-progress", "handoff-file": path }), SOCKET, CTX);
				expect(moveCall(mockSend)![2]!.handoffNote).toBe("Report to Seq 1141 only.");
			} finally {
				rmSync(path, { force: true });
			}

			mockSend.mockClear();
			await launch();
			expect(moveCall(mockSend)![2]!).not.toHaveProperty("handoffNote");
		});
	});
});

describe("task create --scratch --run", () => {
	it("requests the scratch launch, reports the approved peer, and passes --agent/--config as the suggested choice", async () => {
		mockSend.mockResolvedValue(okResp({ approved: true, seq: 91, title: "Scratch — 14:32", replyCommand: 'dev3 message --task seq:91 "your message"' }));

		await handleTask("create", args([], { scratch: "true", run: "true" }), SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(
			SOCKET,
			"task.createScratchAndRun",
			{ projectId: "proj-001", sourceTaskId: CTX.taskId },
			{ timeoutMs: 10 * 60 * 1000 + LAUNCH_PREPARATION_REPORT_BUDGET_MS },
		);
		expect(stdoutOutput).toContain("seq:91");

		await handleTask("create", args([], { scratch: "true", run: "true", agent: "builtin-codex", config: "codex-low" }), SOCKET, CTX);
		expect(mockSend).toHaveBeenLastCalledWith(
			SOCKET,
			"task.createScratchAndRun",
			{ projectId: "proj-001", sourceTaskId: CTX.taskId, agentId: "builtin-codex", configId: "codex-low" },
			{ timeoutMs: 10 * 60 * 1000 + LAUNCH_PREPARATION_REPORT_BUDGET_MS },
		);
	});
});

describe("task open", () => {
	it("sends task.open with the explicit id and reports focused, reopened and undelivered outcomes", async () => {
		mockSend.mockResolvedValue(okResp({ taskId: FAKE_TASK.id, projectId: "proj-001", delivered: true }));
		await handleTask("open", args(["aaaaaaaa"]), SOCKET, null);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.open", { taskId: "aaaaaaaa" });
		expect(stdoutOutput).toContain("Opened task aaaaaaaa in the app.");

		stdoutOutput = "";
		mockSend.mockResolvedValue(okResp({ taskId: FAKE_TASK.id, delivered: true, reopened: true }));
		await handleTask("open", args(["aaaaaaaa"]), SOCKET, null);
		expect(stdoutOutput).toContain("Opening a window on task aaaaaaaa.");

		// No renderer to navigate: nothing was opened.
		stdoutOutput = "";
		mockSend.mockResolvedValue(okResp({ taskId: FAKE_TASK.id, delivered: false }));
		await handleTask("open", args(["aaaaaaaa"]), SOCKET, null);
		expect(stdoutOutput).toContain("nothing was opened");
	});
});

describe("--start-after", () => {
	const waiting: Task = {
		...FAKE_TASK,
		status: "todo",
		seq: 44,
		launchAfter: { taskId: "bbbbbbbb", seq: 12, until: "merged", armedAt: "2026-11-04T10:00:00Z" },
	};

	it("task create sends the prerequisite, --until and a launch agent, and says what it waits for", async () => {
		mockSend.mockResolvedValue(okResp(waiting));
		await handleTask("create", args([], { project: "proj-001", title: "Next", "start-after": "seq:12", until: "merged", agent: "claude" }), SOCKET, null);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.create", expect.objectContaining({
			startAfter: "seq:12",
			until: "merged",
			agentId: "claude",
			configId: null,
		}));
		expect(stderrOutput).toContain("Starts after: #12, when its PR merges");
	});
});
