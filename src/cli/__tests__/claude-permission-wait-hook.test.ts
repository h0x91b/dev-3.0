import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliContext } from "../context";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
vi.mock("../context", () => ({ resolveSocketPath: vi.fn(() => "/tmp/new.sock") }));
import { handleClaudePermissionWait } from "../commands/claude-permission-wait";
import { toolInputDigest } from "../commands/claude-tool-fields";
import { sendRequest } from "../socket-client";

const context: CliContext = { projectId: "p1", taskId: "t1", socketPath: "/tmp/old.sock" };
const ATTENDED = { CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "1", TMUX_PANE: "%2" };
const payload = (over: Record<string, unknown> = {}) => JSON.stringify({ hook_event_name: "PermissionRequest", session_id: "s1", tool_name: "Bash", tool_input: { command: "ls" }, ...over });
const reply = (data: unknown, ok = true) => ({ id: "1", ok, data }) as never;
const run = (raw = payload(), env: Record<string, string> = ATTENDED) => handleClaudePermissionWait(raw, context.socketPath, context, env);
let stdout = "";

beforeEach(() => {
	stdout = "";
	vi.useFakeTimers();
	vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown, done?: () => void) => { stdout += String(chunk); done?.(); return true; }) as never);
	vi.mocked(sendRequest).mockReset();
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("the hook that waits for the user's click", () => {
	it("sends the whole request, and prints the click as Claude's decision", async () => {
		vi.mocked(sendRequest).mockResolvedValue(reply({ decision: "allow" }));
		await run();
		expect(vi.mocked(sendRequest).mock.calls[0]).toMatchObject([context.socketPath, "task.permissionWait", { harness: "claude", taskId: "t1", projectId: "p1", sessionId: "s1", toolName: "Bash", paneId: "%2", toolInput: { command: "ls" }, inputDigest: toolInputDigest({ command: "ls" }) }, {}]);
		expect(JSON.parse(stdout)).toEqual({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });
	});

	it("denies as the terminal's No does: the agent stops", async () => {
		vi.mocked(sendRequest).mockResolvedValue(reply({ decision: "deny" }));
		await run();
		expect(JSON.parse(stdout).hookSpecificOutput.decision).toMatchObject({ behavior: "deny", interrupt: true });
	});

	it.each([
		["nobody sits at the session", payload(), { ...ATTENDED, CLAUDE_CODE_SESSION_ATTENDED: "0" }],
		["claude -p", payload(), { ...ATTENDED, CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }],
		["an unreadable payload", "{", ATTENDED],
	])("never waits for %s", async (_, raw, env) => {
		await run(raw, env as Record<string, string>);
		expect(sendRequest).not.toHaveBeenCalled();
	});
});

