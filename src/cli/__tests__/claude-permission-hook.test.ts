import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliContext } from "../context";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
import { sendRequest } from "../socket-client";
import { handleClaudePermission } from "../commands/claude-permission";

const context: CliContext = { projectId: "project-1", taskId: "task-1", socketPath: "/tmp/test.sock" };
// Verified on Claude Code 2.1.330: a PermissionRequest carries no tool_use_id.
const PAYLOAD = JSON.stringify({ hook_event_name: "PermissionRequest", session_id: "s1", tool_name: "Bash", tool_input: { command: "ls" } });
let stdout: string;

beforeEach(() => {
	stdout = "";
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { stdout += String(chunk); return true; });
	vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	vi.mocked(sendRequest).mockReset().mockResolvedValue({ id: "1", ok: true, data: {} });
});
afterEach(() => vi.restoreAllMocks());

describe("handleClaudePermission", () => {
	it("tells dev3 which pane shows the prompt, and prints no permission decision", async () => {
		await handleClaudePermission(PAYLOAD, context.socketPath, context, { TMUX_PANE: "%2" });
		expect(sendRequest).toHaveBeenCalledWith(context.socketPath, "task.claudePermissionRequest", {
			taskId: "task-1", projectId: "project-1", sessionId: "s1", toolName: "Bash", paneId: "%2",
		}, expect.objectContaining({ timeoutMs: 3_000 }));
		expect(stdout).toBe("");
	});
});
