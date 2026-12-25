import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleTask } from "../commands/task";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { CliResponse } from "../../shared/types";
import { CLI_EXIT_CODE_HIBERNATE_DECLINED, CLI_EXIT_CODE_HIBERNATE_NOTHING_TO_FREE } from "../../shared/cli-exit-codes";

vi.mock("../stdin", () => ({ readStdin: vi.fn() }));
vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
vi.mock("../launch-approval", () => ({ launchApprovalTimeoutMs: vi.fn(async () => 600_000), withWaitHeartbeat: <T>(wait: Promise<T>) => wait }));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

const SOCKET = "/tmp/test.sock";
const OWN_ID = "aaaaaaaa-1111-2222-3333-444444444444";
const OTHER_ID = "bbbbbbbb-1111-2222-3333-444444444444";
const CTX: CliContext = { projectId: "proj-001", taskId: OWN_ID, socketPath: SOCKET };

let stdoutOutput: string;
let stderrOutput: string;
let spies: Array<{ mockRestore: () => void }>;

function ok(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
}

function args(positional: string[] = [], flags: Record<string, string> = {}): ParsedArgs {
	return { positional, flags };
}

async function exitCode(run: Promise<void>): Promise<string> {
	return run.then(() => "EXIT_0", (err: Error) => err.message);
}

beforeEach(() => {
	stdoutOutput = "";
	stderrOutput = "";
	spies = [
		vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
			stdoutOutput += String(chunk);
			return true;
		}),
		vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
			stderrOutput += String(chunk);
			return true;
		}),
		vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
			throw new Error(`EXIT_${code ?? 0}`);
		}),
	];
	mockSend.mockReset();
});

afterEach(() => {
	for (const spy of spies) spy.mockRestore();
});

describe("task hibernate", () => {
	it("names the asking task from a worktree, and warns when it is this session", async () => {
		mockSend.mockResolvedValue(ok({ outcome: "hibernated", taskId: OWN_ID, seq: 3, freedRssBytes: null }));
		await handleTask("hibernate", args(), SOCKET, CTX);
		expect(mockSend.mock.calls[0][2]).toEqual({ taskId: OWN_ID, projectId: "proj-001", sourceTaskId: OWN_ID });
		expect(stderrOutput).toContain("THIS task");
	});

	it("exits with its own codes when there is nothing to free or the user declines", async () => {
		mockSend.mockResolvedValue(ok({ outcome: "nothing-to-free", taskId: OTHER_ID, seq: 12, reason: "already-hibernated", message: "The task is already hibernated." }));
		expect(await exitCode(handleTask("hibernate", args([OTHER_ID]), SOCKET, CTX))).toBe(`EXIT_${CLI_EXIT_CODE_HIBERNATE_NOTHING_TO_FREE}`);
		expect(stderrOutput).toContain("already hibernated");

		mockSend.mockResolvedValue(ok({ outcome: "declined", taskId: OTHER_ID, seq: 12 }));
		expect(await exitCode(handleTask("hibernate", args([OTHER_ID]), SOCKET, CTX))).toBe(`EXIT_${CLI_EXIT_CODE_HIBERNATE_DECLINED}`);
		expect(stderrOutput).toContain("Nothing was stopped");
	});
});

describe("task wake", () => {
	it("sends no mode without a flag, which the app accepts only for a dev3 task, and says what woke", async () => {
		mockSend.mockResolvedValue(ok({ outcome: "woke-dev3", taskId: OTHER_ID, seq: 12 }));
		await handleTask("wake", args([OTHER_ID]), SOCKET, null);
		expect(mockSend.mock.calls[0][2]).toEqual({ taskId: OTHER_ID });
		expect(stdoutOutput).toContain("Woke task <seq:12>; its agent now answers what waited in its inbox.");
	});

	it("wakes with a plain shell", async () => {
		mockSend.mockResolvedValue(ok({ outcome: "woke-shell", taskId: OTHER_ID, seq: 12, backend: "tmux" }));
		await handleTask("wake", args([OTHER_ID], { shell: "true" }), SOCKET, CTX);
		expect(mockSend.mock.calls[0][2]).toEqual({ taskId: OTHER_ID, projectId: "proj-001", sourceTaskId: OWN_ID, mode: "shell" });
		expect(stdoutOutput).toContain("Woke task <seq:12> with a plain shell");
	});
});
