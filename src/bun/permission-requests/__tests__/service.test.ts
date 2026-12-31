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
vi.mock("../../settings", () => ({ loadSettings: async () => ({ codexChatWithPermissionHooks: true }) }));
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

import { agentPromptLedger } from "../../agent-prompt-ledger";
import { agentHandlers } from "../../cli-socket/agent-commands";
import { applyClaudeHookStatus } from "../../cli-socket/claude-hook-status";
import { permissionWaitHandlers } from "../../cli-socket/permission-wait-commands";
import { permissionRegistry } from "../registry";
import { answerPermission, createPermissionCard, releasePermission, viewPermissionCard } from "../service";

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
	it("refuses a task with nothing to show, its own task, and another conversation's card", async () => {
		await expect(show("seq:3")).rejects.toThrow("has no permission request dev3 can show now");
		agentPromptLedger.claudePermissionRequest({ taskId: "t3", sessionId: "s", toolName: "AskUserQuestion" });
		await expect(show("seq:3")).rejects.toThrow("only its terminal can answer");
		const params = { id: uuid(), taskId: "t3", harness: "claude", sessionId: "s", toolName: "Bash", toolInput: { command: "touch x" }, inputDigest: "d" };
		const check = permissionWaitHandlers["task.permissionWithHooks"]!;
		expect(await check({ ...params, harness: "codex" }, {} as never)).toEqual({ wait: true });
		expect(await check(params, {} as never)).toEqual({ released: true });
		agentPromptLedger.claudePermissionRequest(params);
		const terminal = await show("seq:3");
		const after = await answerPermission(source, terminal.offerId, params.id, "allow");
		expect(after.items[0].state).toEqual({ kind: "moved", reason: "other-hook" });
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
});

describe("a Codex request", () => {
	const codex = { harness: "codex", toolInput: { command: "touch x", description: "Need it" } };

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
});

it("nothing waits while dev3 Agent is off, and a malformed request is refused", async () => {
	view.harness = false;
	expect(await wait().reply).toEqual({ released: true });
	await expect(wait({ toolInput: [] }).reply).rejects.toThrow("Not a permission request");
	await expect(wait({ harness: "omp" }).reply).rejects.toThrow("Not a permission request");
	await expect(wait({ id: "x" }).reply).rejects.toThrow("Not a permission request");
});

