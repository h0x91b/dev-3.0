import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliContext } from "../context";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
import { AgentPromptLedger } from "../../bun/agent-prompt-ledger";
import { CLAUDE_SAVED_OUTPUT_GUIDANCE, misreadsClaudeSavedOutput } from "../../shared/claude-saved-output";
import { sendRequest } from "../socket-client";
import { handleClaudePermission } from "../commands/claude-permission";
import { handleClaudePreTool } from "../commands/claude-pre-tool";

const context: CliContext = { projectId: "project-1", taskId: "task-1", socketPath: "/tmp/test.sock" };
const ACCOUNT_A = "/Users/u/.dev3.0/agent-accounts/claude/a/projects/-Users-u-wt";
const ACCOUNT_B = "/Users/u/.dev3.0/agent-accounts/claude/b/projects/-Users-u-wt";
const SAVED = `${ACCOUNT_A}/s1/tool-results/b1.txt`;

const hook = (command: string, extra: Record<string, unknown> = {}) => JSON.stringify({
	hook_event_name: "PermissionRequest", session_id: "s1", tool_name: "Bash", transcript_path: `${ACCOUNT_A}/s1.jsonl`, tool_input: { command }, ...extra,
});

let stdout: string;
beforeEach(() => {
	stdout = "";
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { stdout += String(chunk); return true; });
	vi.mocked(sendRequest).mockReset().mockResolvedValue({ id: "1", ok: true, data: {} });
});
afterEach(() => vi.restoreAllMocks());

describe("misreadsClaudeSavedOutput", () => {
	it.each([
		["an open-ended range", `sed -n '/^x$/,$p' "${SAVED}" | tail -n +22`, {}],
		["a conversation resumed on another account", `sed 5q "${SAVED}"`, { transcript_path: `${ACCOUNT_B}/s1.jsonl` }],
		["Windows separators", "sed 5q 'C:\\Users\\u\\.claude\\projects\\C--w\\s1\\tool-results\\b.txt'", { transcript_path: "C:\\Users\\u\\.claude\\projects\\C--w\\s1.jsonl" }],
	])("recognises %s", (_, command, extra) => {
		expect(misreadsClaudeSavedOutput(hook(command, extra))).toBe(true);
	});
});

describe("the hooks on such a call", () => {
	const RAW = hook(`sed -n '42,$p' "${SAVED}"`);

	it.each([["with the app running", "/tmp/test.sock"], ["with the app closed", null]])("refuses it with guidance and moves no card, %s", async (_, socket) => {
		await handleClaudePermission(RAW, socket, context, { TMUX_PANE: "%2" });
		expect(JSON.parse(stdout)).toEqual({
			hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: CLAUDE_SAVED_OUTPUT_GUIDANCE } },
		});
		expect(sendRequest).not.toHaveBeenCalled();
	});

	it("leaves no in-flight call behind that would hold the next real prompt open", async () => {
		const ledger = new AgentPromptLedger();
		const preTool = async (command: string, id: string) => {
			await handleClaudePreTool(hook(command, { hook_event_name: "PreToolUse", tool_use_id: id }), context.socketPath, context, { TMUX_PANE: "%2" });
			ledger.claudePreToolUse(vi.mocked(sendRequest).mock.lastCall![2] as never);
		};
		const call = { taskId: "task-1", sessionId: "s1", toolName: "Bash", paneId: "%2" };
		await preTool(`sed -n '42,$p' "${SAVED}"`, "refused");
		await preTool("git push --force", "real");
		ledger.claudePermissionRequest(call);
		expect(ledger.isPromptOpen("task-1", "%2")).toBe(true);
		ledger.claudePostToolUse({ ...call, toolUseId: "real" });
		expect(ledger.isPromptOpen("task-1", "%2")).toBe(false);
	});
});
