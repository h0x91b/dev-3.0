import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { handleAgent } from "../commands/agent";
import { encodeAgentHandle } from "../../shared/agent-handle";
import { sendRequest } from "../socket-client";
import type { CliContext } from "../context";
vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
vi.mock("../stdin", () => ({ readStdin: vi.fn(async () => "instructions from stdin") }));
const context: CliContext = { projectId: "project-1", taskId: "aaaaaaaa-1111-2222-3333-444444444444", socketPath: "/tmp/agent.sock" };
let output = "";
beforeEach(() => {
	vi.clearAllMocks(); output = "";
	vi.spyOn(process.stdout, "write").mockImplementation((s) => { output += s; return true; });
	vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`EXIT_${code}`); });
	vi.mocked(sendRequest).mockImplementation(async (_socket, method) => ({ id: "1", ok: true, data: method === "approval.policy" ? { autoApproveMs: 0 } : { approved: true, spawn: { paneId: "%9", backend: "tmux", agentId: "builtin-codex", configId: "codex-default", handoff: null } } }));
});
afterEach(() => vi.restoreAllMocks());
const spawn = (flags: Record<string, string> = {}, ctx: CliContext | null = context) => handleAgent("spawn", { flags, positional: [] }, "/tmp/agent.sock", ctx);
describe("agent spawn", () => {
	it("targets the current task and attributes the requester", async () => {
		await spawn();
		expect(sendRequest).toHaveBeenLastCalledWith("/tmp/agent.sock", "agent.spawn", { taskId: context.taskId, projectId: context.projectId, sourceTaskId: context.taskId, agentId: null, configId: null, handoff: false }, { timeoutMs: 600000 });
	});
	it("passes the selected model/effort preset, handoff and stdin prompt without an account override", async () => {
		await spawn({ task: "seq:8", agent: "builtin-codex", config: "codex-default", prompt: "-", handoff: "true" });
		expect(sendRequest).toHaveBeenLastCalledWith("/tmp/agent.sock", "agent.spawn", {
			taskId: "seq:8", projectId: context.projectId, sourceTaskId: context.taskId,
			agentId: "builtin-codex", configId: "codex-default", prompt: "instructions from stdin", handoff: true,
		}, { timeoutMs: 600000 });
	});
	it("rejects invalid flags (incl. any --account) and a missing task before sending", async () => {
		const cases: Array<[Record<string, string>, CliContext | null]> = [
			[{ config: "wrong" }, context], [{ prompt: " " }, context], [{ yes: "true" }, context],
			[{ window: "" }, context], [{ window: "   " }, context],
			[{ agent: "builtin-codex", config: "codex-default", account: "slot" }, context],
			[{ agent: "builtin-codex", config: "codex-default", account: "system" }, context],
			[{}, null],
		];
		for (const [flags, ctx] of cases) {
			await expect(spawn(flags, ctx), JSON.stringify(flags)).rejects.toThrow("EXIT_3");
		}
		expect(sendRequest).not.toHaveBeenCalled();
	});
});
describe("agent exit", () => {
	const HANDLE = encodeAgentHandle({ paneId: "%2", sessionId: null, paneToken: "token", agentProcess: "77@Mon Jan 1 00:00:00 2024" });
	const scheduled = { outcome: "scheduled", taskId: context.taskId, seq: 4, paneId: "%2", agent: "Codex / High", self: true, already: false, wait: "turn-end", deadlineSeconds: 300 };
	const respond = (data: unknown) => vi.mocked(sendRequest).mockImplementation(async (_socket, method) => ({ id: "1", ok: true, data: method === "approval.policy" ? { autoApproveMs: 0 } : data }));
	const exit = (flags: Record<string, string> = {}, ctx: CliContext | null = context) => handleAgent("exit", { flags, positional: [] }, "/tmp/agent.sock", ctx);
	let stderr = "";
	beforeEach(() => {
		stderr = "";
		vi.mocked(process.stderr.write).mockImplementation((s) => { stderr += s; return true; });
		vi.stubEnv("TMUX_PANE", "%2");
		vi.stubEnv("DEV3_PANE_ID", "");
		respond(scheduled);
	});
	afterEach(() => vi.unstubAllEnvs());

	it("asks for the calling pane's exit, attributed to its task, and tells the agent to end its turn", async () => {
		await exit();
		expect(sendRequest).toHaveBeenLastCalledWith("/tmp/agent.sock", "agent.exit", { taskId: context.taskId, projectId: context.projectId, sourceTaskId: context.taskId, selfPaneId: "%2" }, { timeoutMs: 600000 });
		expect(output).toBe("Exit scheduled for pane %2 (Codex / High). It closes after your current turn ends. End your turn now.\n");
	});
	it("closes another agent by handle, with a task, a project and a reason, without telling it to end its turn", async () => {
		respond({ ...scheduled, self: false });
		await exit({ agent: HANDLE, task: "seq:8", project: "project-2", reason: "Review done" });
		expect(sendRequest).toHaveBeenLastCalledWith(expect.anything(), "agent.exit", {
			taskId: "seq:8", projectId: "project-2", sourceTaskId: context.taskId, selfPaneId: "%2", agentHandle: HANDLE, reason: "Review done",
		}, expect.anything());
		expect(output).toBe("Exit scheduled for pane %2 (Codex / High). It is mid-turn: it closes when that turn ends, or in 5 min at the latest. --now never cuts a running turn.\n");
	});
	it("maps the main agent to its own exit code and everything else that is not an extra agent to another", async () => {
		respond({ outcome: "refused", reason: "main-agent", message: "This is the task's main agent; dev3 agent exit only closes extra agents. To finish the task, request completion: dev3 task move --status completed" });
		await expect(exit()).rejects.toThrow("EXIT_51");
		expect(stderr).toContain("dev3 task move --status completed");
		respond({ outcome: "refused", reason: "not-extra", message: "Pane %9 is not an agent pane." });
		await expect(exit()).rejects.toThrow("EXIT_52");
	});
});
describe("agent spawn takeover flags", () => {
	const HANDLE = encodeAgentHandle({ paneId: "%1", sessionId: null, paneToken: "token", agentProcess: "77@Mon Jan 1 00:00:00 2024" });
	it("sends the handoff source, the takeover and the close", async () => {
		await spawn({ handoff: "true", from: HANDLE, "as-main": "true", "close-source": "true" });
		expect(vi.mocked(sendRequest).mock.lastCall![2]).toMatchObject({ handoff: true, handoffFrom: HANDLE, asMain: true, closeSource: true });
	});
});
describe("agent promote", () => {
	encodeAgentHandle({ paneId: "%2", sessionId: null, paneToken: "token", agentProcess: "77@Mon Jan 1 00:00:00 2024" });
	const made = { outcome: "made-main", taskId: context.taskId, seq: 4, paneId: "%2", previousPaneId: "%1", agent: "Codex / High", already: false };
	const respond = (data: unknown) => vi.mocked(sendRequest).mockImplementation(async (_socket, method) => ({ id: "1", ok: true, data: method === "approval.policy" ? { autoApproveMs: 0 } : data }));
	const promote = (flags: Record<string, string> = {}, ctx: CliContext | null = context) => handleAgent("promote", { flags, positional: [] }, "/tmp/agent.sock", ctx);
	let stderr = "";
	beforeEach(() => {
		stderr = "";
		vi.mocked(process.stderr.write).mockImplementation((s) => { stderr += s; return true; });
		vi.stubEnv("TMUX_PANE", "%2");
		vi.stubEnv("DEV3_PANE_ID", "");
		respond(made);
	});
	afterEach(() => vi.unstubAllEnvs());

	it("promotes the calling pane, attributed to its task", async () => {
		await promote();
		expect(sendRequest).toHaveBeenLastCalledWith("/tmp/agent.sock", "agent.promote", { taskId: context.taskId, projectId: context.projectId, sourceTaskId: context.taskId, selfPaneId: "%2" }, { timeoutMs: 600000 });
		expect(output).toBe("Pane %2 (Codex / High) is now the main agent of task <seq:4>; pane %1 keeps running as an extra agent.\n");
	});
});
describe("agent resume", () => {
	const resumed = {
		outcome: "resumed",
		resume: {
			taskId: "task-8", seq: 8, projectId: "project-1", backend: "tmux", tmux: { socket: "dev3", session: "dev3-task-8" }, woke: false,
			panes: [
				{ index: 0, agentId: "builtin-claude", configId: "claude-default", accountId: null, agentFamily: "claude", storedSessionId: "s1", sessionId: "s1", mode: "exact", status: "resumed", paneId: "%3" },
				{ index: 1, agentId: "builtin-codex", configId: null, accountId: null, agentFamily: "codex", storedSessionId: "s2", sessionId: "s2", mode: "unverified", status: "failed", paneId: null, detail: "split failed" },
			],
		},
	};
	const respond = (data: unknown) => vi.mocked(sendRequest).mockImplementation(async (_socket, method) => ({ id: "1", ok: true, data: method === "approval.policy" ? { autoApproveMs: 0 } : data }));
	const resume = (flags: Record<string, string> = {}, ctx: CliContext | null = context) => handleAgent("resume", { flags, positional: [] }, "/tmp/agent.sock", ctx);

	it("asks for the managed resume of another task, attributed to the requester", async () => {
		respond(resumed);
		await resume({ task: "seq:8" });
		expect(sendRequest).toHaveBeenLastCalledWith("/tmp/agent.sock", "agent.resume", { taskId: "seq:8", projectId: context.projectId, sourceTaskId: context.taskId, allowAgentLatest: false }, { timeoutMs: 600000 });
		expect(output).toContain("Resumed task <seq:8> on tmux (tmux session dev3-task-8)");
		expect(output).toContain("conversation s1 (exact)  pane %3");
		expect(output).toContain("failed: split failed");
	});
	it("asks as an external sender on agent.resumeAsSender, never on plain agent.resume", async () => {
		respond(resumed);
		await resume({ task: "seq:8", project: "project-1", "as-sender": "openclaw:home:main" }, null);
		expect(sendRequest).toHaveBeenLastCalledWith(expect.anything(), "agent.resumeAsSender", expect.objectContaining({ asSender: "openclaw:home:main" }), expect.anything());
	});
	it("maps each non-resumed outcome to its documented exit code, still printing JSON", async () => {
		for (const [data, exit] of [
		[{ outcome: "already-running", taskId: "task-8", seq: 8, backend: "tmux" }, "EXIT_31"],
		[{ outcome: "unavailable", taskId: "task-8", seq: 8, reason: "no-saved-session", message: "nothing saved" }, "EXIT_32"],
		[{ outcome: "unavailable", taskId: "task-8", seq: 8, reason: "session-id-unknown", message: "no id", panes: [] }, "EXIT_32"],
		[{ outcome: "declined", taskId: "task-8", seq: 8 }, "EXIT_10"],
		[{ outcome: "declined", taskId: "task-8", seq: 8, stale: true }, "EXIT_10"],
		] as const) {
			output = "";
			respond(data);
			await expect(resume({ task: "seq:8", json: "true" }), JSON.stringify(data)).rejects.toThrow(exit);
			expect(JSON.parse(output)).toEqual(data);
		}
	});
});
