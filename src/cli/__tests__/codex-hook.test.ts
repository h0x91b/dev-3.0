import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliContext } from "../context";

vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

import { sendRequest } from "../socket-client";
import { handleCodexHook } from "../commands/codex-hook";

const mockSend = vi.mocked(sendRequest);
const SOCKET = "/tmp/test.sock";
const CONTEXT: CliContext = {
	projectId: "project-1",
	taskId: "task-1",
	socketPath: SOCKET,
};

let stdout = "";
let stderr = "";
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let originalTmuxPane: string | undefined;
let originalNativePane: string | undefined;

beforeEach(() => {
	stdout = "";
	stderr = "";
	// Tests may run inside tmux (TMUX_PANE set); clear it so cases control it explicitly.
	originalTmuxPane = process.env.TMUX_PANE;
	delete process.env.TMUX_PANE;
	originalNativePane = process.env.DEV3_PANE_ID;
	delete process.env.DEV3_PANE_ID;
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
	if (originalTmuxPane === undefined) delete process.env.TMUX_PANE;
	else process.env.TMUX_PANE = originalTmuxPane;
	if (originalNativePane === undefined) delete process.env.DEV3_PANE_ID;
	else process.env.DEV3_PANE_ID = originalNativePane;
});

describe("handleCodexHook", () => {
	it("forwards a supported lifecycle event to one atomic socket handler", async () => {
		mockSend.mockResolvedValue({ id: "1", ok: true, data: {} });

		await handleCodexHook(
			JSON.stringify({ hook_event_name: "PermissionRequest", session_id: "session-1" }),
			SOCKET,
			CONTEXT,
		);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.agentHook", {
			taskId: "task-1",
			projectId: "project-1",
			event: "PermissionRequest",
			sessionId: "session-1",
		}, { timeoutMs: 3_000, connectAttempts: 2, retryDelayMs: 50 });
		expect(stdout).toBe("{}");
		expect(stderr).toBe("");
	});

	it("names a stopped subagent by its own rollout, and its parent's apart", async () => {
		mockSend.mockResolvedValue({ id: "1", ok: true, data: {} });

		await handleCodexHook(JSON.stringify({
			hook_event_name: "SubagentStop", session_id: "session-1", agent_id: "agent-1",
			transcript_path: "/s/rollout-session-1.jsonl", agent_transcript_path: "/s/rollout-agent-1.jsonl",
		}), SOCKET, CONTEXT);

		expect(mockSend.mock.calls[0]![2]).toMatchObject({
			event: "SubagentStop", sessionId: "session-1", agentId: "agent-1",
			transcriptPath: "/s/rollout-agent-1.jsonl", parentTranscriptPath: "/s/rollout-session-1.jsonl",
		});
		expect(stdout).toBe("{}");
	});

	it("forwards question identity without its text or answers", async () => {
		mockSend.mockResolvedValue({ id: "1", ok: true, data: {} });
		await handleCodexHook(JSON.stringify({
			hook_event_name: "PreToolUse", tool_name: "request_user_input", tool_use_id: "q-1",
			tool_input: { questions: [{ question: "private question" }] },
			tool_response: "private answer",
		}), SOCKET, CONTEXT);
		expect(mockSend.mock.calls[0]![2]).toEqual({
			taskId: "task-1", projectId: "project-1", event: "PreToolUse",
			toolName: "request_user_input", toolUseId: "q-1",
		});
		expect(stdout).toBe("{}");
	});

	it("correlates async answers with bounded Unicode titles without forwarding question text", async () => {
		mockSend.mockResolvedValue({ id: "1", ok: true, data: {} });
		const title = "é".repeat(256) + "truncated";
		await handleCodexHook(JSON.stringify({
			hook_event_name: "PostToolUse", tool_name: "request_user_input_async", tool_use_id: "batch-1",
			tool_input: { questions: [{ title }, { title: "Second?\nChoose" }] },
		}), SOCKET, CONTEXT);
		const ids = mockSend.mock.calls[0]![2]!.questionIds as string[];
		expect(ids).toHaveLength(2);
		expect(JSON.stringify(mockSend.mock.calls[0]![2])).not.toContain("truncated");
		await handleCodexHook(JSON.stringify({
			hook_event_name: "UserPromptSubmit", prompt: `> ${"é".repeat(256)}\n\nMy answer`,
		}), SOCKET, CONTEXT);
		expect(mockSend.mock.calls[1]![2]!.answeredQuestionId).toBe(ids[0]);
		await handleCodexHook(JSON.stringify({
			hook_event_name: "UserPromptSubmit", prompt: "> Second? Choose\n\nAnother answer",
		}), SOCKET, CONTEXT);
		expect(mockSend.mock.calls[2]![2]!.answeredQuestionId).toBe(ids[1]);
	});

	it("forwards the pane id from $TMUX_PANE for per-pane Codex session capture", async () => {
		mockSend.mockResolvedValue({ id: "1", ok: true, data: {} });
		process.env.TMUX_PANE = "%42";

		await handleCodexHook(
			JSON.stringify({ hook_event_name: "SessionStart", session_id: "session-9" }),
			SOCKET,
			CONTEXT,
		);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.agentHook", {
			taskId: "task-1",
			projectId: "project-1",
			event: "SessionStart",
			sessionId: "session-9",
			paneId: "%42",
		}, { timeoutMs: 3_000, connectAttempts: 2, retryDelayMs: 50 });
		expect(stdout).toBe("{}");
	});

	it("forwards a native pane's id from $DEV3_PANE_ID when there is no $TMUX_PANE (#1847)", async () => {
		mockSend.mockResolvedValue({ id: "1", ok: true, data: {} });
		process.env.DEV3_PANE_ID = "pane-1";

		await handleCodexHook(JSON.stringify({ hook_event_name: "SessionStart", session_id: "session-9" }), SOCKET, CONTEXT);

		expect(mockSend.mock.calls[0]![2]).toMatchObject({ sessionId: "session-9", paneId: "pane-1" });

		// $DEV3_PANE_ID wins when both are set: TMUX_PANE can leak into a native pane.
		process.env.TMUX_PANE = "%42";
		await handleCodexHook(JSON.stringify({ hook_event_name: "SessionStart", session_id: "session-9" }), SOCKET, CONTEXT);
		expect(mockSend.mock.calls[1]![2]).toMatchObject({ paneId: "pane-1" });
	});

	it("carries the submitted prompt and its turn id on UserPromptSubmit", async () => {
		mockSend.mockResolvedValue({ id: "1", ok: true, data: {} });

		await handleCodexHook(
			JSON.stringify({
				hook_event_name: "UserPromptSubmit",
				session_id: "session-3",
				turn_id: "turn-8",
				prompt: "rebase and push",
				transcript_path: "/tmp/rollout.jsonl",
			}),
			SOCKET,
			CONTEXT,
		);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.agentHook", {
			taskId: "task-1",
			projectId: "project-1",
			event: "UserPromptSubmit",
			sessionId: "session-3",
			prompt: "rebase and push",
			turnId: "turn-8",
			// Only the path travels; the app tails it for an errored turn end.
			transcriptPath: "/tmp/rollout.jsonl",
		}, { timeoutMs: 3_000, connectAttempts: 2, retryDelayMs: 50 });
	});

	it("flags a Stop whose final message asks the user to type an approval reply, also phrased as 'reply with'", async () => {
		mockSend.mockResolvedValue({ id: "1", ok: true, data: {} });
		const stop = (message: string) => handleCodexHook(
			JSON.stringify({ hook_event_name: "Stop", session_id: "s", last_assistant_message: message }),
			SOCKET,
			CONTEXT,
		);

		await stop("A security hook blocked the write.\n\nReply **`Approved 0123456789ab`** to allow it.");
		expect(mockSend.mock.calls[0]![2]).toMatchObject({ event: "Stop", approvalHold: "Approved 0123456789ab" });
		expect(stdout).toBe("{}");

		await stop("Blocked. Please reply with: Approved 0123456789ab");
		expect(mockSend.mock.calls[1]![2]).toMatchObject({ approvalHold: "Approved 0123456789ab" });
	});

	it("sends no approval hold for an ordinary message or a summary quoting an approval already given, and no stray prompt", async () => {
		mockSend.mockResolvedValue({ id: "1", ok: true, data: {} });
		const messages = [
			"Done; the change is approved by CI.",
			"Done — the write went through after you replied `Approved 0123456789ab`.",
			"I'll send the summary next; your `Approved 0123456789ab` unblocked the write.",
		];
		for (const message of messages) {
			await handleCodexHook(
				JSON.stringify({ hook_event_name: "Stop", session_id: "s", last_assistant_message: message, prompt: "leftover" }),
				SOCKET,
				CONTEXT,
			);
			const params = mockSend.mock.calls[mockSend.mock.calls.length - 1]![2];
			expect(params, message).not.toHaveProperty("approvalHold");
			expect(params, "only UserPromptSubmit carries a prompt").not.toHaveProperty("prompt");
		}
	});

	it("is a successful no-op outside a dev3 task or with the app offline", async () => {
		await handleCodexHook(JSON.stringify({ hook_event_name: "Stop" }), SOCKET, null);
		await handleCodexHook(JSON.stringify({ hook_event_name: "Stop" }), null, CONTEXT);

		expect(mockSend).not.toHaveBeenCalled();
		expect(stdout).toBe("{}{}");
	});

	it("reports a socket error without failing the hook", async () => {
		mockSend.mockResolvedValue({ id: "1", ok: false, error: "status update failed" });

		await handleCodexHook(
			JSON.stringify({ hook_event_name: "Stop" }),
			SOCKET,
			CONTEXT,
		);

		expect(stdout).toBe("{}");
		expect(stderr).toContain("status update failed");
	});

	it("ignores malformed and unknown hook payloads", async () => {
		await handleCodexHook("not-json", SOCKET, CONTEXT);
		await handleCodexHook(JSON.stringify({ hook_event_name: "FutureEvent" }), SOCKET, CONTEXT);

		expect(mockSend).not.toHaveBeenCalled();
		expect(stdout).toBe("{}{}");
	});
});
