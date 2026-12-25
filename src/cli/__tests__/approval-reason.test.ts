/**
 * `--reason`: every approval-gated command forwards it to the app, and the
 * CLI refuses a reason the dialog could not show whole.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleTask } from "../commands/task";
import { handleAgent } from "../commands/agent";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { CliResponse } from "../../shared/types";

vi.mock("../stdin", () => ({ readStdin: vi.fn() }));
vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
vi.mock("../launch-approval", () => ({
	launchApprovalTimeoutMs: vi.fn(async () => 600_000),
	launchAndPrepareTimeoutMs: vi.fn(async () => 600_000),
	withWaitHeartbeat: <T>(wait: Promise<T>) => wait,
}));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

const SOCKET = "/tmp/test.sock";
const OWN_ID = "aaaaaaaa-1111-2222-3333-444444444444";
const OTHER_ID = "bbbbbbbb-1111-2222-3333-444444444444";
const CTX: CliContext = { projectId: "proj-001", taskId: OWN_ID, socketPath: SOCKET };
const REASON = "Moving it off the Claude account that hit its weekly limit.";

function ok(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
}

function args(positional: string[] = [], flags: Record<string, string> = {}): ParsedArgs {
	return { positional, flags };
}

async function exitCode(run: Promise<void>): Promise<string> {
	return run.then(() => "EXIT_0", (err: Error) => err.message);
}

function paramsOf(method: string): Record<string, unknown> | undefined {
	return mockSend.mock.calls.find((call) => call[1] === method)?.[2] as Record<string, unknown> | undefined;
}

let spies: Array<{ mockRestore: () => void }>;

beforeEach(() => {
	spies = [
		vi.spyOn(process.stdout, "write").mockImplementation(() => true),
		vi.spyOn(process.stderr, "write").mockImplementation(() => true),
		vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
			throw new Error(`EXIT_${code ?? 0}`);
		}),
	];
	mockSend.mockReset();
});

afterEach(() => {
	for (const spy of spies) spy.mockRestore();
});

describe("--reason on approval-gated commands", () => {
	it("moving another task to completed/cancelled/todo sends the reason and names the asking task", async () => {
		for (const [status, method] of [["completed", "task.requestCompletion"], ["cancelled", "task.requestCancellation"], ["todo", "task.requestReset"]]) {
			mockSend.mockReset();
			mockSend.mockResolvedValue(ok({ approved: true, task: { id: OTHER_ID, status } }));
			await handleTask("move", args([OTHER_ID], { status, reason: REASON }), SOCKET, CTX);
			expect(paramsOf(method), status).toMatchObject({ taskId: OTHER_ID, projectId: "proj-001", reason: REASON, sourceTaskId: OWN_ID });
		}
		mockSend.mockReset();
		mockSend.mockResolvedValue(ok({ approved: true, task: { id: OTHER_ID, status: "completed" } }));
		await handleTask("move", args([OTHER_ID], { status: "completed" }), SOCKET, CTX);
		expect(paramsOf("task.requestCompletion")).toEqual({ taskId: OTHER_ID, projectId: "proj-001", sourceTaskId: OWN_ID });
	});

	it("launches forward the reason: in-progress move, create --scratch --run, agent spawn and resume", async () => {
		mockSend.mockResolvedValue(ok({ approved: false }));
		await exitCode(handleTask("move", args([OTHER_ID], { status: "in-progress", reason: REASON }), SOCKET, CTX));
		expect(paramsOf("task.move")).toMatchObject({ taskId: OTHER_ID, newStatus: "in-progress", sourceTaskId: OWN_ID, reason: REASON });
		await exitCode(handleTask("create", args([], { scratch: "true", run: "true", reason: REASON }), SOCKET, CTX));
		expect(paramsOf("task.createScratchAndRun")).toMatchObject({ sourceTaskId: OWN_ID, reason: REASON });
		await exitCode(handleAgent("spawn", args([], { task: OTHER_ID, reason: REASON }), SOCKET, CTX));
		expect(paramsOf("agent.spawn")).toMatchObject({ taskId: OTHER_ID, reason: REASON });
		mockSend.mockResolvedValue(ok({ outcome: "declined", taskId: OTHER_ID, seq: 12 }));
		await exitCode(handleAgent("resume", args([], { task: OTHER_ID, reason: REASON }), SOCKET, CTX));
		expect(paramsOf("agent.resume")).toMatchObject({ taskId: OTHER_ID, reason: REASON });
	});
});
