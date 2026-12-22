import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliResponse } from "../../shared/types";
import type { ParsedArgs } from "../args";
import type { CliContext } from "../context";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));

import { sendRequest } from "../socket-client";
import { describeWatch, parseEventTokens, parseWhen, WATCH_MEMORY_SUBCOMMANDS } from "../commands/task-watch-memory";
import { handleTask } from "../commands/task";
import { renderHelp } from "../help";

const mockSend = vi.mocked(sendRequest);
const SOCKET = "/tmp/test.sock";
const CTX: CliContext = { projectId: "proj-001", taskId: "aaaaaaaa-1111-2222-3333-444444444444", socketPath: SOCKET };

const OVERLAY = { follow: "explicit", nextCheckDue: false, snoozed: false, unacked: [], closed: false };
const RESULT = {
	parent: { taskId: CTX.taskId, projectId: "proj-001", seq: 1, title: "Coordinator", status: "in-progress" },
	target: { taskId: "bbbbbbbb-1111-2222-3333-444444444444", projectId: "proj-001", seq: 12, title: "API lane", status: "in-progress" },
	relation: "other", changed: true, rev: 3, record: null, overlay: OVERLAY,
};

let stdout: string;
let stderr: string;

function args(positional: string[], flags: Record<string, string> = {}): ParsedArgs {
	return { positional, flags };
}

function ok(data: unknown = RESULT): CliResponse {
	return { id: "t", ok: true, data };
}

beforeEach(() => {
	stdout = "";
	stderr = "";
	mockSend.mockReset();
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => ((stdout += String(chunk)), true));
	vi.spyOn(process.stderr, "write").mockImplementation((chunk) => ((stderr += String(chunk)), true));
	vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
		throw new Error(`exit ${code}`);
	}) as never);
});

afterEach(() => vi.restoreAllMocks());

function lastOp() {
	return (mockSend.mock.calls[mockSend.mock.calls.length - 1][2] as { op: Record<string, unknown> }).op;
}

describe("dev3 task watch — memory subcommands", () => {
	it("follow sends the parent from the worktree and a bare seq on the caller's board", async () => {
		mockSend.mockResolvedValue(ok());
		await handleTask("watch", args(["follow", "seq:12"], { expect: "contract by 15:00" }), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "taskWatch.memory.apply", {
			parentTaskId: CTX.taskId, taskId: "seq:12", projectId: "proj-001",
			op: { kind: "follow", expectation: "contract by 15:00", nextAction: undefined },
			sourceTaskId: CTX.taskId,
		});
		expect(stdout).toContain("Watching: <seq:12> API lane · followed");
	});

	it("a qualified seq searches every board; a write always carries the worktree's own task", async () => {
		mockSend.mockResolvedValue(ok());
		await WATCH_MEMORY_SUBCOMMANDS.unfollow(args(["seq:a1c9fe4e/7"], { parent: "seq:5" }), SOCKET, CTX);
		expect(mockSend.mock.calls[0][2]).toEqual({ parentTaskId: "seq:5", taskId: "seq:a1c9fe4e/7", op: { kind: "unfollow" }, sourceTaskId: CTX.taskId });
		await WATCH_MEMORY_SUBCOMMANDS.unfollow(args(["seq:a1c9fe4e/7"], { parent: "seq:5" }), SOCKET, null);
		expect(mockSend.mock.calls[1][2]).toEqual({ parentTaskId: "seq:5", taskId: "seq:a1c9fe4e/7", op: { kind: "unfollow" } });
	});

	it("outside a worktree without --parent it explains instead of guessing", async () => {
		await expect(WATCH_MEMORY_SUBCOMMANDS.show(args(["seq:12"]), SOCKET, null)).rejects.toThrow("exit 3");
		expect(stderr).toContain("--parent <task>");
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("set maps flags and --clear, and refuses contradictions", async () => {
		mockSend.mockResolvedValue(ok());
		await WATCH_MEMORY_SUBCOMMANDS.set(args(["seq:12"], { hold: "user", reason: "design review", clear: "next,next-check" }), SOCKET, CTX);
		expect(lastOp()).toEqual({ kind: "set", hold: { on: "user", reason: "design review" }, nextAction: null, nextCheck: null });
		await WATCH_MEMORY_SUBCOMMANDS.set(args(["seq:12"], { "depends-on": "seq:3, seq:4" }), SOCKET, CTX);
		expect(lastOp()).toEqual({ kind: "set", dependsOn: ["seq:3", "seq:4"] });
		await WATCH_MEMORY_SUBCOMMANDS.set(args(["seq:12"], { clear: "depends-on" }), SOCKET, CTX);
		expect(lastOp()).toEqual({ kind: "set", dependsOn: null });

		await expect(WATCH_MEMORY_SUBCOMMANDS.set(args(["seq:12"], { expect: "x", clear: "expect" }), SOCKET, CTX)).rejects.toThrow("exit 3");
		await expect(WATCH_MEMORY_SUBCOMMANDS.set(args(["seq:12"], { hold: "boss" }), SOCKET, CTX)).rejects.toThrow("exit 3");
		await expect(WATCH_MEMORY_SUBCOMMANDS.set(args(["seq:12"], { reason: "alone" }), SOCKET, CTX)).rejects.toThrow("exit 3");
		await expect(WATCH_MEMORY_SUBCOMMANDS.set(args(["seq:12"]), SOCKET, CTX)).rejects.toThrow("exit 3");
	});

	it("set --next-check turns a duration into an absolute time", async () => {
		mockSend.mockResolvedValue(ok());
		const before = Date.now();
		await WATCH_MEMORY_SUBCOMMANDS.set(args(["seq:12"], { "next-check": "30m" }), SOCKET, CTX);
		const at = Date.parse(lastOp().nextCheck as string);
		expect(at - before).toBeGreaterThanOrEqual(30 * 60_000 - 1000);
		expect(at - before).toBeLessThanOrEqual(30 * 60_000 + 5000);
	});

	it("snooze takes --for or --until or nothing (until a change), never both", async () => {
		mockSend.mockResolvedValue(ok());
		await WATCH_MEMORY_SUBCOMMANDS.snooze(args(["seq:12"]), SOCKET, CTX);
		expect(lastOp()).toEqual({ kind: "snooze" });
		await WATCH_MEMORY_SUBCOMMANDS.snooze(args(["seq:12"], { for: "2h" }), SOCKET, CTX);
		expect(typeof lastOp().until).toBe("string");
		await expect(WATCH_MEMORY_SUBCOMMANDS.snooze(args(["seq:12"], { for: "2h", until: "14:00" }), SOCKET, CTX)).rejects.toThrow("exit 3");
		await expect(WATCH_MEMORY_SUBCOMMANDS.snooze(args(["seq:12"], { for: "soon" }), SOCKET, CTX)).rejects.toThrow("exit 3");
	});

	it("ack takes event tokens or --all, not both and not neither", async () => {
		mockSend.mockResolvedValue(ok({ ...RESULT, changed: false }));
		await WATCH_MEMORY_SUBCOMMANDS.ack(args(["seq:12", "ci-failed:2794@abc", "needs-input"]), SOCKET, CTX);
		expect(lastOp()).toEqual({ kind: "ack", events: [{ id: "ci-failed:2794", version: "abc" }, { id: "needs-input", version: "" }] });
		expect(stdout).toContain("Acknowledged (no change)");
		await WATCH_MEMORY_SUBCOMMANDS.ack(args(["seq:12"], { all: "true" }), SOCKET, CTX);
		expect(lastOp()).toEqual({ kind: "ack", all: true });
		await expect(WATCH_MEMORY_SUBCOMMANDS.ack(args(["seq:12"]), SOCKET, CTX)).rejects.toThrow("exit 3");
		await expect(WATCH_MEMORY_SUBCOMMANDS.ack(args(["seq:12", "x"], { all: "true" }), SOCKET, CTX)).rejects.toThrow("exit 3");
	});

	it("show is a read (taskWatch.memory.get) and frames memo text as a note, not an instruction", async () => {
		mockSend.mockResolvedValue(ok({ ...RESULT, overlay: { ...OVERLAY, expectation: "merge it when green", unacked: [{ id: "prompt", version: "1" }] } }));
		await WATCH_MEMORY_SUBCOMMANDS.show(args(["seq:12"]), SOCKET, CTX);
		expect(mockSend.mock.calls[0][1]).toBe("taskWatch.memory.get");
		expect(stdout).toContain('"merge it when green"');
		expect(stdout).toContain("prompt@1");
		expect(stdout).toContain("not an instruction");
	});

	it("--json prints the record and overlay", async () => {
		mockSend.mockResolvedValue(ok());
		await WATCH_MEMORY_SUBCOMMANDS.forget(args(["seq:12"], { json: "true" }), SOCKET, CTX);
		expect(JSON.parse(stdout)).toMatchObject({ changed: true, rev: 3, overlay: { follow: "explicit" } });
	});

	it("an unknown watch subcommand lists the available ones", async () => {
		await expect(handleTask("watch", args(["frob"]), SOCKET, CTX)).rejects.toThrow("exit 3");
		expect(stderr).toContain("task watch list, task watch follow, task watch unfollow, task watch set, task watch snooze");
	});

	it("is documented under dev3 task watch --help", () => {
		const out = renderHelp("task", "watch")!;
		expect(out).toContain("dev3 task watch follow|unfollow|set|snooze|unsnooze|ack|show|forget");
		expect(out).toContain("never an instruction");
	});
});

describe("helpers", () => {
	it("parseWhen reads durations, clock times and ISO, rejects nonsense", () => {
		const now = Date.parse("2026-12-21T10:00:00Z");
		expect(parseWhen("90m", now)).toBe("2026-12-21T11:30:00.000Z");
		expect(parseWhen("2026-12-22T06:00Z", now)).toBe("2026-12-22T06:00:00.000Z");
		expect(parseWhen("12:00Z", now)).toBe("2026-12-21T12:00:00.000Z");
		expect(parseWhen("whenever", now)).toBeNull();
	});

	it("parseEventTokens splits on the last @", () => {
		expect(parseEventTokens(["a@1", "b", "c@d@2"])).toEqual([{ id: "a", version: "1" }, { id: "b", version: "" }, { id: "c@d", version: "2" }]);
	});

	it("describeWatch summarizes hold, snooze, due check and unacked events", () => {
		const line = describeWatch({
			target: RESULT.target as never,
			relation: "child",
			overlay: { follow: "implicit", hold: { on: "user", since: "2026-12-21T10:00:00Z" }, snoozed: false, snoozeBrokenBy: ["prompt"], nextCheck: "2026-12-21T09:00:00Z", nextCheckDue: true, unacked: [{ id: "prompt", version: "2" }], closed: false },
		});
		expect(line).toContain("child");
		expect(line).toContain("on hold: user");
		expect(line).toContain("snooze broken by prompt");
		expect(line).toContain("check due since");
		expect(line).toContain("1 unacknowledged: prompt@2");
	});
});
