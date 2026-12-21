import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleTaskWatch, TASK_WATCH_SUBCOMMANDS } from "../commands/task-watch";
import { handleTask } from "../commands/task";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { CliResponse } from "../../shared/types";
import type { TaskWatchSnapshot } from "../../shared/task-watch";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

const SOCKET = "/tmp/test.sock";
const TASK_ID = "aaaaaaaa-1111-2222-3333-444444444444";
const CTX: CliContext = { projectId: "proj-001", taskId: TASK_ID, socketPath: SOCKET };

let stdout: string;
let stderr: string;
const spies: Array<{ mockRestore(): void }> = [];

const args = (positional: string[], flags: Record<string, string> = {}): ParsedArgs => ({ positional, flags });
const ok = (data: unknown): CliResponse => ({ id: "t", ok: true, data });

function snapshot(): TaskWatchSnapshot {
	return {
		v: 1,
		observedAt: "2026-12-21T12:00:00.000Z",
		parent: { taskId: TASK_ID, projectId: "proj-001", projectName: "P", seq: 2916, variantIndex: null, title: "Coordinator" },
		items: [{
			taskId: "c1", projectId: "proj-001", projectName: "P", seq: 3104, variantIndex: null, ref: "seq:3104", title: "Event wake",
			relation: "child", closed: false, manualCompletion: false, taskType: null,
			column: { status: "user-questions", customColumnId: null, label: "Has Questions" },
			agent: { state: "running" }, turn: { state: "idle", since: "2026-12-21T11:48:00.000Z", source: "hooks" },
			lastActivityAt: "2026-12-21T11:48:00.000Z", lastUpdate: null, lastReport: null, waiting: [], pr: null,
			conditions: [{ id: "needs-input", version: "v", kind: "needs-input", actionable: true, reason: "turn ended waiting for input", since: "2026-12-21T11:48:00.000Z" }],
			events: [{ id: "needs-input", version: "v" }],
		}],
		counts: { shown: 1, actionable: 1, closedHidden: 3 },
		limits: [],
	};
}

beforeEach(() => {
	stdout = "";
	stderr = "";
	spies.push(vi.spyOn(process.stdout, "write").mockImplementation((c: string | Uint8Array) => ((stdout += String(c)), true)));
	spies.push(vi.spyOn(process.stderr, "write").mockImplementation((c: string | Uint8Array) => ((stderr += String(c)), true)));
	spies.push(vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
		throw new Error(`EXIT_${code ?? 0}`);
	}) as never);
	mockSend.mockReset();
});

afterEach(() => {
	while (spies.length) spies.pop()!.mockRestore();
});

describe("dev3 task watch list", () => {
	it("asks for the current task's snapshot, open children only, scoped to its board", async () => {
		mockSend.mockResolvedValue(ok(snapshot()));
		await handleTask("watch", args(["list"]), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "taskWatch.snapshot", { parentTaskId: TASK_ID, includeClosed: false, projectId: "proj-001" });
		expect(stdout.split("\n")[0]).toBe("Watching 1 task of <seq:2916> · 1 needs attention · 3 closed hidden (--all)");
		expect(stdout).toContain("! <seq:3104>");
		expect(stdout).toContain("turn ended waiting for input (12m)");
	});

	it("defaults to list, passes --all and --parent, prints JSON with --json", async () => {
		mockSend.mockResolvedValue(ok(snapshot()));
		await handleTaskWatch(args([], { parent: "seq:12", all: "true", json: "true" }), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "taskWatch.snapshot", { parentTaskId: "seq:12", includeClosed: true, projectId: "proj-001" });
		expect(JSON.parse(stdout)).toEqual(snapshot());
	});

	it("needs a parent outside a task worktree", async () => {
		await expect(handleTaskWatch(args(["list"]), SOCKET, null)).rejects.toThrow(/EXIT_/);
		expect(stderr).toContain("--parent");
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("rejects a bad --limit and an unknown subcommand", async () => {
		await expect(handleTaskWatch(args(["list"], { limit: "-1" }), SOCKET, CTX)).rejects.toThrow(/EXIT_/);
		await expect(handleTaskWatch(args(["frobnicate"]), SOCKET, CTX)).rejects.toThrow(/EXIT_/);
		expect(stderr).toContain("task watch list");
	});

	it("exposes a subcommand map other commands extend", () => {
		expect(Object.keys(TASK_WATCH_SUBCOMMANDS)).toEqual(["list", "follow", "unfollow", "set", "snooze", "unsnooze", "ack", "forget", "show", "notify"]);
	});

	it("surfaces a socket error", async () => {
		mockSend.mockResolvedValue({ id: "t", ok: false, error: "Task not found: seq:99" });
		await expect(handleTaskWatch(args(["list"], { parent: "seq:99" }), SOCKET, CTX)).rejects.toThrow(/EXIT_/);
		expect(stderr).toContain("Task not found: seq:99");
	});
});
