import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handlePeek } from "../commands/peek";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { CliResponse } from "../../shared/types";
import type { TaskPeekSnapshot } from "../../shared/task-peek";

vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

let stdoutOutput: string;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

const SOCKET = "/tmp/test.sock";
const TASK_ID = "aaaaaaaa-1111-2222-3333-444444444444";

const CTX: CliContext = { projectId: "proj-001", taskId: TASK_ID, socketPath: SOCKET };

function args(flags: Record<string, string> = {}): ParsedArgs {
	return { positional: [], flags };
}

function snapshot(extra: Partial<TaskPeekSnapshot> = {}): TaskPeekSnapshot {
	return {
		taskId: TASK_ID,
		seq: 42,
		title: "Fix auth race",
		status: "in-progress",
		backend: "tmux",
		observedAt: new Date().toISOString(),
		sessionPresent: true,
		unavailable: null,
		panes: [
			{ index: 1, paneId: "%1", label: "claude", alive: true, focused: true, lastOutputAt: new Date().toISOString(), lastOutputAgeMs: 0, granularity: "window" },
		],
		tail: { paneIndex: 1, paneId: "%1", lines: 1, text: "waiting for approval" },
		...extra,
	};
}

function okResp(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
}

beforeEach(() => {
	stdoutOutput = "";
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		stdoutOutput += String(chunk);
		return true;
	});
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	exitSpy = vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
		throw new Error(`EXIT_${code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockSend.mockReset();
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

describe("dev3 peek", () => {
	it("peeks at the worktree's own task when no --task is given", async () => {
		mockSend.mockResolvedValue(okResp(snapshot()));

		await handlePeek(args(), SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.peek", expect.objectContaining({ taskId: TASK_ID }));
		expect(stdoutOutput).toContain("<seq:42> · Fix auth race");
		expect(stdoutOutput).toContain("waiting for approval");
		const params = mockSend.mock.calls[0][2] as Record<string, unknown>;
		expect(params, "no pane/lines unless passed").not.toHaveProperty("pane");
		expect(params).not.toHaveProperty("lines");
	});

	it("passes a seq reference through untouched, scoped to the caller's board unless --project says otherwise", async () => {
		// A bare seq is scoped to the caller's own board, since every board counts from 1.
		mockSend.mockResolvedValue(okResp(snapshot()));

		await handlePeek(args({ task: "seq:7" }), SOCKET, CTX);
		expect(mockSend.mock.calls[0][2]).toMatchObject({ taskId: "seq:7", projectId: "proj-001" });

		await handlePeek(args({ task: "seq:7", project: "proj-002" }), SOCKET, CTX);
		expect(mockSend.mock.calls[1][2]).toMatchObject({ taskId: "seq:7", projectId: "proj-002" });
	});
});

describe("dev3 peek --follow", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	/** Serve `screens` one per sample, then Ctrl-C during the sample after them (which is dropped). */
	function serveScreens(screens: string[]): void {
		let call = 0;
		mockSend.mockImplementation(async () => {
			const text = screens[Math.min(call, screens.length - 1)];
			call++;
			if (call > screens.length) process.emit("SIGINT");
			return okResp(snapshot({ tail: { paneIndex: 1, paneId: "%1", lines: 1, text } }));
		});
	}

	async function followFor(flags: Record<string, string>, samples: number, intervalMs: number): Promise<void> {
		const run = handlePeek(args(flags), SOCKET, CTX);
		for (let i = 1; i < samples; i++) await vi.advanceTimersByTimeAsync(intervalMs);
		await run;
	}

	it("emits the first snapshot at once and then only changed ones, as NDJSON", async () => {
		serveScreens(["building 1/3", "building 1/3", "building 2/3", "building 2/3", "done"]);

		await followFor({ follow: "true", interval: "5", json: "true" }, 6, 5000);

		const lines = stdoutOutput.trimEnd().split("\n");
		expect(lines.map((l) => (JSON.parse(l) as TaskPeekSnapshot).tail?.text)).toEqual(["building 1/3", "building 2/3", "done"]);
		expect(mockSend).toHaveBeenCalledTimes(6);
		expect(exitSpy).not.toHaveBeenCalled();
	});

	it("removes its signal handlers after Ctrl-C", async () => {
		const before = process.listenerCount("SIGINT");
		serveScreens(["only"]);

		await followFor({ follow: "true", interval: "1" }, 2, 1000);

		expect(process.listenerCount("SIGINT")).toBe(before);
		expect(vi.getTimerCount()).toBe(0);
	});
});
