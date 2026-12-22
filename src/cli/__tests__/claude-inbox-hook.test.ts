/** `dev3 hook claude-inbox`: the only program dev3's mod runs. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { claudeInboxDir, ringClaudeInboxBell } from "../../shared/claude-inbox";
import type { CliContext } from "../context";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));

import { handleClaudeInbox } from "../commands/claude-inbox";
import { sendRequest } from "../socket-client";

const mockSend = vi.mocked(sendRequest);
const SESSION = "aaaaaaaa-1111-4111-8111-111111111111";
const CONTEXT: CliContext = { projectId: "p1", taskId: "t1", socketPath: "/tmp/found.sock" };
const message = { id: "m1", origin: "user", sessionId: SESSION, text: "да, пушь" };
const before = process.env.DEV3_HOME;
let home = "";
let stdout = "";
const run = (request: object, context: CliContext | null = CONTEXT) => handleClaudeInbox(JSON.stringify({ sessionId: SESSION, ...request }), "/tmp/found.sock", context, { TMUX_PANE: "%3" });

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "claude-inbox-hook-"));
	process.env.DEV3_HOME = home;
	stdout = "";
	vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string, done?: () => void) => {
		stdout += chunk;
		done?.();
		return true;
	}) as never);
	vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	mockSend.mockReset().mockResolvedValue({ id: "1", ok: true, data: { message } });
});
afterEach(() => {
	vi.restoreAllMocks();
	if (before === undefined) delete process.env.DEV3_HOME;
	else process.env.DEV3_HOME = before;
	rmSync(home, { recursive: true, force: true });
});

it("notes where the session runs from its environment, with no dev3 open", async () => {
	await run({ op: "hello", protocol: 1, taskId: "t9", paneId: "%9" });
	expect(JSON.parse(readFileSync(join(claudeInboxDir(home), `${SESSION}.json`), "utf8"))).toEqual({ version: 1, protocol: 1, taskId: "t1", paneId: "%3" });
	expect(mockSend).not.toHaveBeenCalled();
});

it("asks the very dev3 that rang, and prints the message for the mod", async () => {
	await run({ op: "take" });
	expect(mockSend).not.toHaveBeenCalled();
	ringClaudeInboxBell(SESSION, `${home}/sockets/7.sock`, "1", home);
	await run({ op: "take" });
	expect(mockSend).toHaveBeenCalledExactlyOnceWith(`${home}/sockets/7.sock`, "claude.inboxTake", { taskId: "t1", projectId: "p1", sessionId: SESSION, paneId: "%3" });
	expect(JSON.parse(stdout)).toEqual(message);
});

it("reports an outcome to another dev3 when the one that rang is gone", async () => {
	ringClaudeInboxBell(SESSION, `${home}/sockets/7.sock`, "1", home);
	mockSend.mockRejectedValueOnce(new Error("APP_NOT_RUNNING"));
	await run({ op: "ack", id: "m1", state: "started" });
	expect(mockSend).toHaveBeenLastCalledWith("/tmp/found.sock", "claude.inboxAck", { taskId: "t1", projectId: "p1", sessionId: SESSION, id: "m1", state: "started" });
	expect(stdout).toBe("");
});

it("passes session events to the app the hooks use, stripped to the known words", async () => {
	mockSend.mockResolvedValue({ id: "1", ok: true, data: { ok: true, off: true } });
	const event = { n: 1, at: 5, kind: "state", status: "waiting", waitingFor: "permission prompt" };
	await run({ op: "lifecycle", loadedAt: 4, lost: 0, events: [{ ...event, text: "rm -rf /Users/me" }, { n: 2, at: 6, kind: "tool", tool: "Bash" }] });
	expect(mockSend).toHaveBeenCalledExactlyOnceWith("/tmp/found.sock", "claude.lifecycleShadow", { taskId: "t1", projectId: "p1", sessionId: SESSION, loadedAt: 4, lost: 1, events: [event] }, { timeoutMs: 3_000 });
	expect(JSON.parse(stdout)).toEqual({ ok: true, off: true });
});

it.each([
	["outside a dev3 task", { op: "hello" }, null],
	["for a session id that is a path", { op: "hello", sessionId: "../../x" }, CONTEXT],
	["for an operation it does not have", { op: "send", text: "push it" }, CONTEXT],
])("does nothing %s", async (_what, request, context) => {
	await run(request, context as CliContext | null);
	expect(mockSend).not.toHaveBeenCalled();
	expect(existsSync(claudeInboxDir(home))).toBe(false);
	expect(stdout).toBe("");
});
