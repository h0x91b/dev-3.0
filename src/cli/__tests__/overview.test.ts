import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleOverview } from "../commands/overview";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { Task, CliResponse } from "../../shared/types";

vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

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
	description: "Users report 500 on login",
	overview: "Login flow returns 500 after cookie refresh; root cause traced to JWT expiry handling.",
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
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

// ─── overview set ────────────────────────────────────────────────────────────

describe("overview set", () => {
	it("sets overview with positional text", async () => {
		mockSend.mockResolvedValue(okResp(FAKE_TASK));

		await handleOverview("set", args(["Short summary of the task"]), SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "overview.set", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
			overview: "Short summary of the task",
			sourceTaskId: CTX.taskId,
		});
		expect(stdoutOutput).toContain("Overview set");
		expect(stdoutOutput).toContain("aaaaaaaa");
	});

	it("--task / --task-id override the context, and an 8-char --task resolves to the full UUID", async () => {
		mockSend.mockResolvedValue(okResp(FAKE_TASK));

		await handleOverview("set", args(["summary"], { task: "bbbbbbbb-2222-3333-4444-555555555555" }), SOCKET, CTX);
		await handleOverview("set", args(["summary"], { "task-id": "cccccccc-2222-3333-4444-555555555555" }), SOCKET, CTX);
		await handleOverview("set", args(["summary"], { task: FAKE_TASK.id.slice(0, 8) }), SOCKET, CTX);

		expect(mockSend.mock.calls.map((c) => (c[2] as Record<string, unknown>).taskId)).toEqual([
			"bbbbbbbb-2222-3333-4444-555555555555",
			"cccccccc-2222-3333-4444-555555555555",
			FAKE_TASK.id,
		]);
		// The writer is the task the CLI runs in, not the one it writes to.
		expect((mockSend.mock.calls[0]![2] as Record<string, unknown>).sourceTaskId).toBe(CTX.taskId);
	});
});

// ─── overview show ───────────────────────────────────────────────────────────

// ─── overview clear ──────────────────────────────────────────────────────────

// ─── unknown subcommand ──────────────────────────────────────────────────────

