/**
 * `dev3 task terminal-backend` (seq 1292): read-only without `--to`, an explicit
 * opt-in with it, and a refusal for anything else — the CLI never guesses a
 * backend on the user's behalf.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleTask } from "../commands/task";
import type { ParsedArgs } from "../args";
import type { CliResponse } from "../../shared/types";

vi.mock("../stdin", () => ({ readStdin: vi.fn() }));

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

const SOCKET = "/tmp/test.sock";
const TASK_ID = "aaaaaaaa-1111-2222-3333-444444444444";

let stdoutOutput: string;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

function report(overrides: Record<string, unknown> = {}): CliResponse {
	return {
		id: "test-id",
		ok: true,
		data: { taskId: TASK_ID, backend: "tmux", explicit: false, liveBackend: null, ...overrides },
	};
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
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

describe("task terminal-backend --to", () => {
	it("sends the requested native switch and says it applies to the next launch", async () => {
		mockSend.mockResolvedValue(report({ backend: "native", explicit: true }));

		await handleTask("terminal-backend", args([TASK_ID], { to: "native" }), SOCKET, null);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.terminalBackend", { taskId: TASK_ID, to: "native" });
		expect(stdoutOutput).toContain("terminal backend → native");
		expect(stdoutOutput).toContain("next launch");
	});
});

