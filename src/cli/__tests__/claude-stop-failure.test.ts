import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliContext } from "../context";

vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

import { sendRequest } from "../socket-client";
import { handleClaudeStopFailure } from "../commands/claude-stop-failure";
import { parseClaudeStopFailurePayload } from "../../shared/agent-stop-failure";

const mockSend = vi.mocked(sendRequest);
const SOCKET = "/tmp/test.sock";
const CONTEXT: CliContext = {
	projectId: "project-1",
	taskId: "task-1",
	socketPath: SOCKET,
};

const LIMIT_MESSAGE = "You've hit your session limit · resets 3:40pm (Asia/Jerusalem)\n/usage-credits to request more usage from your admin.";

let stdout = "";
let stderr = "";
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	stdout = "";
	stderr = "";
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		stdout += String(chunk);
		return true;
	});
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
		stderr += String(chunk);
		return true;
	});
	mockSend.mockReset();
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
});

describe("parseClaudeStopFailurePayload", () => {
	it("reads both the shipped error/error_details and the documented stop_reason/error_message pairs", () => {
		expect(parseClaudeStopFailurePayload(JSON.stringify({
			hook_event_name: "StopFailure",
			error: "rate_limit",
			error_details: "429",
			last_assistant_message: LIMIT_MESSAGE,
		}))).toEqual({
			error: "rate_limit",
			errorDetails: "429",
			lastAssistantMessage: LIMIT_MESSAGE,
		});

		// The docs print stop_reason/error_message while the shipped zod schema uses
		// error/error_details. Betting on one spelling would drop every event.
		expect(parseClaudeStopFailurePayload(JSON.stringify({
			hook_event_name: "StopFailure",
			stop_reason: "billing_error",
			error_message: "payment required",
		}))).toEqual({ error: "billing_error", errorDetails: "payment required" });
	});
});

describe("handleClaudeStopFailure", () => {
	it("forwards the failure to one socket handler", async () => {
		mockSend.mockResolvedValue({ id: "1", ok: true, data: {} });

		await handleClaudeStopFailure(
			JSON.stringify({ hook_event_name: "StopFailure", error: "rate_limit", last_assistant_message: LIMIT_MESSAGE }),
			SOCKET,
			CONTEXT,
		);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.claudeStopFailure", {
			taskId: "task-1",
			projectId: "project-1",
			error: "rate_limit",
			lastAssistantMessage: LIMIT_MESSAGE,
		}, { timeoutMs: 3_000, connectAttempts: 2, retryDelayMs: 50 });
		expect(stdout).toBe("");
		expect(stderr).toBe("");
	});
});
