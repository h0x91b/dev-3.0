import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../shared/types";

const home = vi.hoisted(() => ({ dir: "" }));
const push = vi.hoisted(() => vi.fn());
const tmux = vi.hoisted(() => ({ capturePane: vi.fn() }));
const view = vi.hoisted(() => ({ foreground: false, taskId: null as string | null, harness: true }));
vi.mock("../../paths", () => ({ get DEV3_HOME() { return home.dir; } }));
vi.mock("../../project-storage-live", () => ({ liveStorage: (project: unknown) => project }));
vi.mock("../../rpc-handlers/shared-pure", () => ({ getPushMessage: () => push }));
vi.mock("../../rpc-handlers", () => ({ getActiveContext: () => ({ projectId: null, taskId: view.taskId }), isAppForeground: () => view.foreground }));
vi.mock("../../harness-visibility", () => ({ isOwnHarnessEnabled: () => view.harness }));
vi.mock("../../tmux", () => ({ tmux, DEFAULT_TMUX_SOCKET: "dev3" }));
vi.mock("../../task-terminal-backend", () => ({ taskTerminalBackendIdentity: () => "tmux" }));
vi.mock("../../cli-socket/claude-hook-status", () => ({ applyClaudeHookStatus: vi.fn(async () => ({})) }));
vi.mock("../../cli-socket/agent-commands", () => ({ agentHandlers: { "task.agentHook": vi.fn(async () => ({})) } }));
vi.mock("../../data", () => ({
	getProject: vi.fn(async (id: string) => ({ id, name: "Shop", path: `/${id}` })),
	getTask: vi.fn(async (_project: unknown, id: string) => tasks.find((task) => task.id === id) ?? null),
}));
vi.mock("../../cli-socket/task-resolution", async () => {
	const { parseTaskHandle } = await import("../../../shared/task-refs");
	const found = (match: (task: Task) => boolean) => {
		const task = tasks.find(match);
		return task ? { project: { id: "p1", name: "Shop" }, task } : null;
	};
	return {
		parseSeqRef: parseTaskHandle,
		withQualifiedTaskRef: async (params: unknown) => params,
		resolveTaskFromParams: async ({ taskId }: { taskId: string }) => found((task) => task.id === taskId || `seq:${task.seq}` === taskId) ?? Promise.reject(new Error("Task not found")),
		resolveTaskAcrossProjects: async (id: string) => found((task) => task.id === id),
	};
});

import { HIDDEN_MENU_WAIT_MS } from "../../../shared/permission-requests";
import { agentPromptLedger } from "../../agent-prompt-ledger";
import { agentHandlers } from "../../cli-socket/agent-commands";
import { applyClaudeHookStatus } from "../../cli-socket/claude-hook-status";
import { permissionWaitHandlers } from "../../cli-socket/permission-wait-commands";
import { permissionRegistry } from "../registry";
import { answerPermission, createPermissionCard, releasePermission, showNextPermission, viewPermissionCard, waitingPermissions } from "../service";

const codexStatus = vi.mocked(agentHandlers["task.agentHook"]!);
const source = { projectId: "p1", taskId: "chat" };
let tasks: Task[];
let n = 0;
const uuid = () => `11111111-1111-4111-8111-${String(++n).padStart(12, "0")}`;
const wait = (over: Record<string, unknown> = {}, signal?: AbortSignal) => {
	const params = { id: uuid(), harness: "claude", taskId: "t2", sessionId: "s1", toolName: "Bash", toolInput: { command: "tail big.txt", description: "Read it" }, inputDigest: "d1", paneId: "%2", since: new Date().toISOString(), ...over };
	const reply = permissionWaitHandlers["task.permissionWait"]!(params, { signal } as never) as Promise<unknown>;
	return { id: params.id, reply };
};
const waiting = async (over: Record<string, unknown> = {}, signal?: AbortSignal) => {
	const made = wait(over, signal);
	await vi.waitFor(() => expect(permissionRegistry.get(made.id)).not.toBeNull());
	return made;
};
const show = async (...refs: string[]) => {
	const reply = await createPermissionCard(source, { tasks: refs.length ? refs : ["seq:2"] });
	if (!reply.ok) throw new Error(reply.error);
	return reply;
};
const states = async (cardId: string) => (await viewPermissionCard(source, cardId)).items.map(({ state }) => state);
const menu = (command: string) => `${"─".repeat(60)}\n Bash command\n │ ${command}\n │ which is a sensitive file.\n ❯ 1. Yes\n   2. No`;
const stored = () => readdirSync(home.dir, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".json")).map((path) => JSON.parse(readFileSync(join(home.dir, path), "utf8")));

beforeEach(() => {
	home.dir = mkdtempSync(join(tmpdir(), "permission-"));
	Object.assign(view, { foreground: false, taskId: null, harness: true });
	tasks = [
		{ id: "chat", projectId: "p1", seq: 1, title: "Coordinate" },
		{ id: "t2", projectId: "p1", seq: 2, title: "Trim the output" },
		{ id: "t3", projectId: "p1", seq: 3, title: "Release" },
	] as Task[];
	push.mockReset();
	tmux.capturePane.mockReset().mockResolvedValue(menu("tail big.txt"));
	vi.mocked(applyClaudeHookStatus).mockClear();
	codexStatus.mockClear();
});
afterEach(() => {
	permissionRegistry.reset();
	agentPromptLedger.reset();
	rmSync(home.dir, { recursive: true, force: true });
});

describe("the card", () => {
	it("shows what the agent asked, from the hook alone, and the screen as it is now", async () => {
		await waiting();
		const { offerId, text } = await show();
		expect((await viewPermissionCard(source, offerId)).items).toMatchObject([{
			task: { seq: 2, title: "Trim the output", projectName: "Shop" }, agent: "Claude Code", subagent: false, ask: "command", body: "tail big.txt", reason: "Read it",
			state: { kind: "open", screen: expect.stringContaining("which is a sensitive file.") },
		}]);
		expect(text).toContain("seq:2");
		expect(text).not.toContain("tail big.txt");
	});

	it("says so when the menu on screen is not this request's", async () => {
		await waiting();
		tmux.capturePane.mockResolvedValue(menu("rm -rf /"));
		expect(await states((await show()).offerId)).toEqual([{ kind: "open", screen: null }]);
	});

	it("refuses a task with nothing to show, its own task, and another conversation's card", async () => {
		await expect(show("seq:3")).rejects.toThrow("has no permission request dev3 can show now");
		agentPromptLedger.claudePermissionRequest({ taskId: "t3", sessionId: "s", toolName: "AskUserQuestion" });
		await expect(show("seq:3")).rejects.toThrow("only its terminal can answer");
		await expect(show("seq:1")).rejects.toThrow("this very task");
		await waiting();
		const { offerId } = await show();
		await expect(viewPermissionCard({ projectId: "p1", taskId: "other" }, offerId)).rejects.toThrow("does not belong");
		await expect(viewPermissionCard(source, "../x")).rejects.toThrow("does not belong");
	});
});

describe("the user's click", () => {
	it("answers its own hook, is kept on disk, and a second click changes nothing", async () => {
		const first = await waiting();
		const second = await waiting({ taskId: "t3", inputDigest: "d2" });
		const { offerId } = await show("seq:2", "seq:3");
		await answerPermission(source, offerId, first.id, "allow");
		await answerPermission(source, offerId, first.id, "deny");
		// The task leaves Has Questions at the click, once.
		expect(vi.mocked(applyClaudeHookStatus).mock.calls.map(([params]) => (params as { event: string }).event)).toEqual(["PreToolUse"]);
		expect(await first.reply).toEqual({ decision: "allow" });
		expect(await states(offerId)).toMatchObject([{ kind: "allowed" }, { kind: "open" }]);
		await vi.waitFor(() => expect(stored()[0].items[0].outcome).toEqual({ kind: "allowed" }));
		expect(push).toHaveBeenCalledWith("permissionCardChanged", { ...source, cardId: offerId });
		expect(permissionRegistry.get(second.id)?.outcome).toBeNull();
	});

	it.each([
		["a denied subagent", "a1", ["SubagentStop"]],
		["a denied main agent, which waits for the user", null, []],
	])("ends the wait of %s", async (_, agentId, events) => {
		agentPromptLedger.claudePermissionRequest({ taskId: "t2", sessionId: "s1", toolName: "Bash", paneId: "%2", agentId });
		const first = await waiting({ agentId });
		const { offerId } = await show();
		await answerPermission(source, offerId, first.id, "deny");
		expect(await first.reply).toEqual({ decision: "deny" });
		expect(agentPromptLedger.isPromptOpen("t2", "%2")).toBe(false);
		expect(vi.mocked(applyClaudeHookStatus).mock.calls.map(([params]) => (params as { event: string }).event)).toEqual(events);
		await vi.waitFor(() => expect(stored()[0].items[0].outcome).toEqual({ kind: "denied" }));
	});

	it("sends nothing after the agent stopped, and never reaches the prompt that came next", async () => {
		const hook = new AbortController();
		const old = await waiting({}, hook.signal);
		const { offerId } = await show();
		hook.abort();
		const next = await waiting({ inputDigest: "d2", toolInput: { command: "rm x" } });
		const after = await answerPermission(source, offerId, old.id, "allow");
		expect(after.items).toMatchObject([{ state: { kind: "gone" }, hasNext: true, body: "tail big.txt" }]);
		expect(permissionRegistry.get(next.id)?.outcome).toBeNull();
		await expect(answerPermission(source, offerId, next.id, "allow")).rejects.toThrow("not on this card");
	});

	it("does not deny a call already allowed in the terminal: its menu was there and is gone", async () => {
		const { id, reply } = await waiting();
		const { offerId } = await show();
		await states(offerId);
		tmux.capturePane.mockResolvedValue("running…");
		expect((await answerPermission(source, offerId, id, "deny")).items[0].state).toEqual({ kind: "answered-elsewhere" });
		expect(await reply).toEqual({ released: true });
	});

	it("takes the task's next request only when the user asks for it", async () => {
		const first = await waiting();
		const { offerId } = await show();
		const second = await waiting({ inputDigest: "d2", toolInput: { command: "ls" } });
		expect((await showNextPermission(source, offerId, first.id)).items[0].id).toBe(first.id);
		await answerPermission(source, offerId, first.id, "allow");
		expect((await showNextPermission(source, offerId, first.id)).items).toMatchObject([{ id: second.id, body: "ls", state: { kind: "open" } }]);
	});
});

describe("a request whose terminal menu is hidden", () => {
	it("says when it moves there, and opening the terminal releases it for good", async () => {
		const { id, reply } = await waiting({ agentId: "a1" });
		const { offerId } = await show();
		const [state] = await states(offerId);
		expect(Date.parse((state as { until: string }).until) - Date.now()).toBeGreaterThan(HIDDEN_MENU_WAIT_MS - 5_000);
		expect((await releasePermission(source, offerId, id)).items[0].state).toEqual({ kind: "moved", reason: "opened" });
		expect(await reply).toEqual({ released: true });
		expect((await answerPermission(source, offerId, id, "allow")).items[0].state).toEqual({ kind: "moved", reason: "opened" });
	});

	it("never waits while the user looks at that terminal", async () => {
		Object.assign(view, { foreground: true, taskId: "t2" });
		expect(await wait({ agentId: "a1" }).reply).toEqual({ released: true });
		await waiting();
	});
});

describe("a Codex request", () => {
	const codex = { harness: "codex", toolInput: { command: "touch x", description: "Need it" } };

	it("is hidden in its terminal for the main agent too, and no other menu there is taken for it", async () => {
		await waiting(codex);
		tmux.capturePane.mockResolvedValue(menu("touch x"));
		expect((await viewPermissionCard(source, (await show()).offerId)).items).toMatchObject([{ agent: "Codex", subagent: false, denyStops: false, body: "touch x", reason: "Need it", state: { kind: "open", screen: null, until: expect.any(String) } }]);
	});

	it.each(["allow", "deny"] as const)("goes on after %s, and so does its task", async (decision) => {
		agentPromptLedger.applyStatusHookGate({ taskId: "t2", sessionId: "s1", event: "PermissionRequest", harness: "codex", paneId: "%2", toolName: "Bash" });
		const { id, reply } = await waiting(codex);
		await answerPermission(source, (await show()).offerId, id, decision);
		expect(await reply).toEqual({ decision });
		expect(codexStatus.mock.calls.map(([params]) => params)).toMatchObject([{ harness: "codex", event: "PreToolUse", taskId: "t2", sessionId: "s1" }]);
		expect(applyClaudeHookStatus).not.toHaveBeenCalled();
		// An allowed call reports its own end.
		expect(agentPromptLedger.isPromptOpen("t2", "%2")).toBe(decision === "allow");
	});

	it("takes no late click once its terminal was opened, from the card or on the board", async () => {
		const first = await waiting(codex);
		const second = await waiting({ ...codex, taskId: "t3" });
		const { offerId } = await show("seq:2", "seq:3");
		await releasePermission(source, offerId, first.id);
		permissionRegistry.taskInView("t3");
		for (const { id, reply } of [first, second]) {
			expect(await reply).toEqual({ released: true });
			await answerPermission(source, offerId, id, "allow");
		}
		expect(await states(offerId)).toEqual([{ kind: "moved", reason: "opened" }, { kind: "moved", reason: "opened" }]);
		expect(codexStatus).not.toHaveBeenCalled();
	});

	it("is waiting again for the board once it found a restarted dev3", async () => {
		await waiting({ ...codex, reconnected: true });
		expect(codexStatus).toHaveBeenCalledWith(expect.objectContaining({ harness: "codex", event: "PermissionRequest", taskId: "t2" }), expect.anything());
	});
});

it("nothing waits while dev3 Agent is off, and a malformed request is refused", async () => {
	view.harness = false;
	expect(await wait().reply).toEqual({ released: true });
	await expect(wait({ toolInput: [] }).reply).rejects.toThrow("Not a permission request");
	await expect(wait({ harness: "omp" }).reply).rejects.toThrow("Not a permission request");
	await expect(wait({ id: "x" }).reply).rejects.toThrow("Not a permission request");
});

it("a hook that found a restarted dev3 is waiting again for the board and the message hold", async () => {
	await waiting({ reconnected: true });
	expect(applyClaudeHookStatus).toHaveBeenCalledWith(expect.objectContaining({ event: "PermissionRequest", taskId: "t2" }), expect.anything());
	expect(agentPromptLedger.isPromptOpen("t2", "%2")).toBe(true);
});

it("the main agent's Stop keeps a subagent's prompt in the message hold while it waits", () => {
	agentPromptLedger.claudePermissionRequest({ taskId: "t2", sessionId: "s1", toolName: "Bash", paneId: "%2", agentId: "a1" });
	agentPromptLedger.claudeSessionReturned("t2", "s1", (agentId) => agentId === "a1");
	expect(agentPromptLedger.isPromptOpen("t2", "%2")).toBe(true);
	agentPromptLedger.claudeSessionReturned("t2", "s1", () => false);
	expect(agentPromptLedger.isPromptOpen("t2", "%2")).toBe(false);
});

describe("what still waits in the chat", () => {
	const keys = async () => (await waitingPermissions(source)).map(({ card }) => card.key);

	it("lists each open request once, on its newest card, until it is answered", async () => {
		const first = await waiting();
		const second = await waiting({ taskId: "t3", inputDigest: "d2", agentId: "a1" });
		await show("seq:2");
		await new Promise((resolve) => setTimeout(resolve, 2));
		const { offerId } = await show("seq:2", "seq:3");
		const found = (await waitingPermissions(source)).map(({ card }) => card);
		expect(found).toHaveLength(2);
		expect(found.find(({ key }) => key === `permission:${first.id}`)).toMatchObject({ kind: "permission", cardId: offerId, ask: "command", task: { seq: 2, title: "Trim the output" } });
		expect(found.find(({ key }) => key === `permission:${first.id}`)).not.toHaveProperty("until");
		expect(found.find(({ key }) => key === `permission:${second.id}`)).toHaveProperty("until");
		await answerPermission(source, offerId, first.id, "allow");
		expect(await keys()).toEqual([`permission:${second.id}`]);
		expect(await waitingPermissions({ projectId: "p1", taskId: "other" })).toEqual([]);
	});

	it("drops one the agent withdrew, one that moved to its terminal and one answered on its menu", async () => {
		const stop = new AbortController();
		await waiting({}, stop.signal);
		const moved = await waiting({ taskId: "t3", inputDigest: "d2", agentId: "a1" });
		const { offerId } = await show("seq:2", "seq:3");
		stop.abort();
		await releasePermission(source, offerId, moved.id);
		expect(await keys()).toEqual([]);
		await waiting({ inputDigest: "d3" });
		await show("seq:2");
		expect(await keys()).toHaveLength(1);
		tmux.capturePane.mockResolvedValue("Running…");
		expect(await keys()).toEqual([]);
	});

	it("lists it again, and says so, once its hook found the restarted dev3", async () => {
		const id = uuid();
		await waiting({ id });
		const { offerId } = await show();
		permissionRegistry.reset();
		expect(await keys()).toEqual([]);
		push.mockReset();
		await waiting({ id, reconnected: true });
		await vi.waitFor(() => expect(push).toHaveBeenCalledWith("permissionCardChanged", { ...source, cardId: offerId }));
		expect(await keys()).toEqual([`permission:${id}`]);
	});
});
