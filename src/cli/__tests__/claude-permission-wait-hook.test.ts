import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HIDDEN_MENU_WAIT_MS, PERMISSION_RECONNECT_MS, VISIBLE_MENU_RECONNECT_MS } from "../../shared/permission-requests";
import type { CliContext } from "../context";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
vi.mock("../context", () => ({ resolveSocketPath: vi.fn(() => "/tmp/new.sock") }));
import { handleClaudePermissionWait } from "../commands/claude-permission-wait";
import { finishedCallDigest, toolInputDigest } from "../commands/claude-tool-fields";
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

	it.each([["released", reply({ released: true })], ["refused", reply(undefined, false)], ["answered with something else", reply({ decision: "always" })]])("prints nothing when %s", async (_, answer) => {
		vi.mocked(sendRequest).mockResolvedValue(answer);
		await run();
		expect(stdout).toBe("");
	});

	it.each([
		["nobody sits at the session", payload(), { ...ATTENDED, CLAUDE_CODE_SESSION_ATTENDED: "0" }],
		["claude -p", payload(), { ...ATTENDED, CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }],
		["a Claude that does not say", payload(), { CLAUDE_CODE_ENTRYPOINT: "cli" }],
		["Cursor", payload({ cursor_version: "1" }), ATTENDED],
		["a question picker", payload({ tool_name: "AskUserQuestion" }), ATTENDED],
		["a request too large for a card", payload({ tool_input: { command: "x".repeat(70_000) } }), ATTENDED],
		["an unreadable payload", "{", ATTENDED],
		["a request dev3 itself refuses", payload({ transcript_path: "/c/projects/p/s1.jsonl", tool_input: { command: "sed -n 1p /c/projects/p/s1/tool-results/a.txt" } }), ATTENDED],
	])("never waits for %s", async (_, raw, env) => {
		await run(raw, env as Record<string, string>);
		expect(sendRequest).not.toHaveBeenCalled();
	});

	it("finds a restarted dev3 and registers the same request again", async () => {
		vi.mocked(sendRequest).mockRejectedValueOnce(new Error("closed")).mockResolvedValueOnce(reply({ decision: "allow" }));
		const done = run();
		await vi.advanceTimersByTimeAsync(1_000);
		await done;
		const [first, second] = vi.mocked(sendRequest).mock.calls;
		expect(second).toMatchObject(["/tmp/new.sock", "task.permissionWait", { id: (first[2] as { id: string }).id, reconnected: true }, {}]);
		expect(stdout).toContain("allow");
	});

	it.each([
		["a hidden menu, soon", { agent_id: "a1" }, PERMISSION_RECONNECT_MS],
		["a visible menu, after an update's time", {}, VISIBLE_MENU_RECONNECT_MS],
	])("gives up silently when dev3 stays away: %s", async (_, fields, limit) => {
		vi.mocked(sendRequest).mockRejectedValue(new Error("closed"));
		let ended = false;
		const done = run(payload(fields)).then(() => { ended = true; });
		await vi.advanceTimersByTimeAsync(limit - 2_000);
		expect(ended).toBe(false);
		await vi.advanceTimersByTimeAsync(4_000);
		await done;
		expect(stdout).toBe("");
	});

	it("limits a subagent's wait to ten minutes by its own clock", async () => {
		vi.mocked(sendRequest).mockImplementation((_path, _method, _params, opts) => new Promise((_, reject) => setTimeout(() => reject(new Error("Socket timeout")), opts?.timeoutMs)));
		const done = run(payload({ agent_id: "a1" }));
		await vi.advanceTimersByTimeAsync(HIDDEN_MENU_WAIT_MS + 1_000);
		await done;
		expect(vi.mocked(sendRequest).mock.calls).toHaveLength(1);
		expect(vi.mocked(sendRequest).mock.calls[0]?.[3]?.timeoutMs).toBeLessThanOrEqual(HIDDEN_MENU_WAIT_MS);
		expect(stdout).toBe("");
	});
});

it("names a call by its input whatever the key order", () => {
	expect(finishedCallDigest('{"tool_input":{"b":{"y":1,"x":2},"a":1}}')).toEqual({ inputDigest: toolInputDigest({ a: 1, b: { x: 2, y: 1 } }) });
	expect(toolInputDigest({ a: 1 })).not.toBe(toolInputDigest({ a: 2 }));
	expect(finishedCallDigest("{}")).toEqual({});
});
