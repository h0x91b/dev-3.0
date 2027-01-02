import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CODEX_PERMISSION_HOOK_TIMEOUT_S, HIDDEN_MENU_WAIT_MS, PERMISSION_RECONNECT_MS } from "../../shared/permission-requests";
import type { CliContext } from "../context";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
vi.mock("../context", () => ({ resolveSocketPath: vi.fn(() => "/tmp/new.sock") }));
/** The process list and Codex's `hooks/list`, as they look from inside a hook. */
const codex = vi.hoisted(() => ({ hooks: [] as object[] }));
vi.mock("../../bun/spawn", () => ({
	spawnSync: (cmd: string[]) => ({ exitCode: 0, stdout: cmd.includes("ppid=,comm=") ? "1 /bin/codex\n" : "C:\\bin\\codex.exe\ncodex -p dev3-dark -a on-request\n" }),
	spawn: () => ({
		stdin: { write: () => {}, flush: () => {} },
		stdout: (async function* () { yield new TextEncoder().encode(`${JSON.stringify({ id: 2, result: { data: [{ errors: [], hooks: codex.hooks }] } })}\n`); })(),
		kill: () => {},
	}),
}));
import { codexPermissionWaitCommand } from "../../shared/agent-hooks";
import { handleCodexPermissionWait } from "../commands/codex-permission-wait";
import { sendRequest } from "../socket-client";

const context: CliContext = { projectId: "p1", taskId: "t1", socketPath: "/tmp/old.sock" };
const reply = (data: unknown, ok = true) => ({ id: "1", ok, data }) as never;
let dir = "";
let stdout = "";

const line = (type: string, payload: Record<string, unknown>) => `${JSON.stringify({ type, payload })}\n`;
const meta = (originator: string) => line("session_meta", { originator, base_instructions: "é".repeat(200_000) });
const context_ = (reviewer: string | undefined) => line("turn_context", { approval_policy: "on-request", ...(reviewer ? { approvals_reviewer: reviewer } : {}) });
/** More than one read of the file, so the turn's own line is found further back. */
const noise = line("response_item", { text: "ж\"turn_context\"".repeat(60_000) });
const rollout = (text: string) => {
	const path = join(dir, "rollout.jsonl");
	writeFileSync(path, text);
	return path;
};
const ASKS = () => rollout(meta("codex-tui") + context_("auto_review") + context_("user") + noise);
const payload = (over: Record<string, unknown> = {}) => JSON.stringify({
	hook_event_name: "PermissionRequest", cwd: dir, session_id: "s1", transcript_path: "transcript_path" in over ? null : ASKS(), tool_name: "Bash", tool_input: { command: "touch x", description: "Need it" }, ...over,
});
const run = (raw = payload()) => handleCodexPermissionWait(raw, context.socketPath, context, { TMUX_PANE: "%2", CODEX_HOME: dir });

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "codex-wait-"));
	stdout = "";
	writeFileSync(join(dir, "dev3-dark.config.toml"), 'model = "test"\n');
	codex.hooks = [{ eventName: "permissionRequest", command: codexPermissionWaitCommand(), enabled: true }];
	vi.useFakeTimers();
	vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown, done?: () => void) => { stdout += String(chunk); done?.(); return true; }) as never);
	vi.mocked(sendRequest).mockReset();
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	rmSync(dir, { recursive: true, force: true });
});

describe("the Codex hook that waits for the user's click", () => {
	it.each([
		["allow", { behavior: "allow" }],
		// Codex rejects `interrupt` and shows its menu instead of the denial.
		["deny", { behavior: "deny", message: "The user denied this request." }],
	])("prints %s in the form Codex takes", async (decision, printed) => {
		vi.mocked(sendRequest).mockResolvedValue(reply({ decision }));
		await run(payload({ agent_id: "a1" }));
		expect(vi.mocked(sendRequest).mock.calls[0]).toMatchObject([context.socketPath, "task.permissionWait", { harness: "codex", taskId: "t1", sessionId: "s1", agentId: "a1", toolName: "Bash", paneId: "%2", toolInput: { command: "touch x", description: "Need it" } }, {}]);
		expect(JSON.parse(stdout)).toEqual({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: printed } });
	});

	it("holds nothing while another PermissionRequest handler is configured", async () => {
		vi.mocked(sendRequest).mockResolvedValue(reply({ released: true }));
		const own = codex.hooks;
		codex.hooks = [...own, { eventName: "permissionRequest", command: "guard.sh", enabled: true }];
		await run();
		// `hooks/list` never sees the profile the TUI was started with.
		codex.hooks = own;
		writeFileSync(join(dir, "dev3-dark.config.toml"), '[[hooks.PermissionRequest]]\n[[hooks.PermissionRequest.hooks]]\ntype = "command"\ncommand = "guard.sh"\n');
		await run();
		expect(vi.mocked(sendRequest).mock.calls.map((call) => call[1])).toEqual(["task.permissionWithHooks", "task.permissionWithHooks"]);
		vi.mocked(sendRequest).mockResolvedValueOnce(reply({ wait: true })).mockResolvedValueOnce(reply({ decision: "allow" }));
		await run();
		expect(JSON.parse(stdout).hookSpecificOutput.decision.behavior).toBe("allow");
	});

	it("leaves by itself before Codex stops it, and soon after dev3 is gone", async () => {
		vi.mocked(sendRequest).mockResolvedValue(reply({ released: true }));
		await run();
		const { timeoutMs } = vi.mocked(sendRequest).mock.calls[0][3] as { timeoutMs: number };
		expect(timeoutMs).toBeLessThanOrEqual(HIDDEN_MENU_WAIT_MS);
		expect(HIDDEN_MENU_WAIT_MS).toBeLessThan(CODEX_PERMISSION_HOOK_TIMEOUT_S * 1_000);

		vi.mocked(sendRequest).mockRejectedValue(new Error("connect ENOENT"));
		const lost = run();
		await vi.advanceTimersByTimeAsync(PERMISSION_RECONNECT_MS + 2_000);
		await lost;
		expect(stdout).toBe("");
	});
});
