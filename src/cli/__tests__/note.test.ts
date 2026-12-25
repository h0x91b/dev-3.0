import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleNote } from "../commands/note";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { Task, TaskNote, CliResponse } from "../../shared/types";

vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

vi.mock("../stdin", () => ({
	readStdin: vi.fn(),
}));

import { sendRequest } from "../socket-client";
import { readStdin } from "../stdin";
const mockSend = vi.mocked(sendRequest);
const mockReadStdin = vi.mocked(readStdin);

let stdoutOutput: string;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

const SOCKET = "/tmp/test.sock";

const FAKE_NOTE: TaskNote = {
	id: "nnnnnnnn-1111-2222-3333-444444444444",
	content: "Found a race condition in auth",
	source: "ai",
	createdAt: "2026-03-02T10:00:00Z",
	updatedAt: "2026-03-02T10:00:00Z",
};

const FAKE_TASK: Task = {
	id: "aaaaaaaa-1111-2222-3333-444444444444",
	seq: 42,
	projectId: "proj-001",
	title: "Fix the login bug",
	description: "Users report 500 on login",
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
	notes: [FAKE_NOTE],
};

const CTX: CliContext = {
	projectId: "proj-001",
	taskId: "aaaaaaaa-1111-2222-3333-444444444444",
	socketPath: SOCKET,
};

function okResp(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
}

function args(positional: string[] = [], flags: Record<string, string> = {}): ParsedArgs {
	return { positional, flags };
}

beforeEach(() => {
	stdoutOutput = "";
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		stdoutOutput += String(chunk);
		return true;
	});
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	exitSpy = vi.spyOn(process, "exit").mockImplementation((_code?: string | number | null) => {
		throw new Error(`EXIT_${_code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockSend.mockReset();
	mockReadStdin.mockReset();
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

const DELETED = { ...FAKE_TASK, notes: [] };

/** The params of the last request — what every targeting assertion reads. */
function lastParams(): Record<string, unknown> {
	return mockSend.mock.calls[mockSend.mock.calls.length - 1]![2]! as Record<string, unknown>;
}

// ─── note add ─────────────────────────────────────────────────────────────────

describe("note add", () => {
	it("adds a positional note to the context task with source ai, printing its short id, source and task", async () => {
		mockSend.mockResolvedValue(okResp(FAKE_TASK));

		await handleNote("add", args(["Found a race condition"]), SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "note.add", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
			content: "Found a race condition",
			source: "ai",
			sourceTaskId: CTX.taskId,
		});
		expect(stdoutOutput).toContain("Added note");
		expect(stdoutOutput).toContain("nnnnnnnn");
		expect(stdoutOutput).toContain("[ai]");
		expect(stdoutOutput).toContain("aaaaaaaa"); // task short ID
	});

	it("reads --content - from stdin without altering Markdown, honouring --source user", async () => {
		mockSend.mockResolvedValue(okResp(FAKE_TASK));
		const markdown = 'Decision:\n\n- Keep "quoted" Markdown.';
		mockReadStdin.mockResolvedValue(markdown);

		await handleNote("add", args([], { content: "-", source: "user" }), SOCKET, CTX);

		expect(mockReadStdin).toHaveBeenCalledOnce();
		expect(lastParams().content).toBe(markdown);
		expect(lastParams().source).toBe("user");
	});
});

// ─── targeting: context, --task, --task-id, --project ────────────────────────
// Every subcommand resolves its task the same way: context by default, --task /
// --task-id (or a positional for `list`) override it, --project overrides the project.

describe("note task targeting", () => {
	it("add: --project overrides context, --task overrides context, and --task / --task-id work without context", async () => {
		mockSend.mockResolvedValue(okResp(FAKE_TASK));

		await handleNote("add", args(["test"], { project: "other-proj" }), SOCKET, CTX);
		expect(lastParams()).toMatchObject({ taskId: CTX.taskId, projectId: "other-proj" });

		await handleNote("add", args(["cross-task note"], { task: "different-id" }), SOCKET, CTX);
		expect(lastParams().taskId).toBe("different-id");

		await handleNote("add", args(["test"], { task: "bbbbbbbb", project: "proj-001" }), SOCKET, null);
		expect(lastParams().taskId).toBe("bbbbbbbb");
		expect(lastParams()).not.toHaveProperty("sourceTaskId");

		await handleNote("add", args(["test"], { "task-id": "cccccccc", project: "proj-001" }), SOCKET, null);
		expect(lastParams().taskId).toBe("cccccccc");
	});

	it("delete: --task / --task-id work without context, --task overrides context, and --project overrides context", async () => {
		mockSend.mockResolvedValue(okResp(DELETED));

		await handleNote("delete", args(["nnnnnnnn"], { task: "bbbbbbbb", project: "proj-001" }), SOCKET, null);
		expect(lastParams().taskId).toBe("bbbbbbbb");

		await handleNote("delete", args(["nnnnnnnn"], { "task-id": "cccccccc", project: "proj-001" }), SOCKET, null);
		expect(lastParams().taskId).toBe("cccccccc");

		await handleNote("delete", args(["nnnnnnnn"], { task: "different-id" }), SOCKET, CTX);
		expect(lastParams().taskId).toBe("different-id");

		await handleNote("delete", args(["nnnnnnnn"], { project: "other" }), SOCKET, CTX);
		expect(lastParams().projectId).toBe("other");
	});
});

// ─── note list ────────────────────────────────────────────────────────────────

// ─── note show ────────────────────────────────────────────────────────────────

// ─── note delete ──────────────────────────────────────────────────────────────

describe("note delete", () => {
	it("deletes a note by ID from the context task", async () => {
		mockSend.mockResolvedValue(okResp(DELETED));

		await handleNote("delete", args(["nnnnnnnn"]), SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "note.delete", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
			noteId: "nnnnnnnn",
		});
		expect(stdoutOutput).toContain("Deleted note");
		expect(stdoutOutput).toContain("nnnnnnnn");
	});
});

// ─── errors shared by every subcommand ───────────────────────────────────────

