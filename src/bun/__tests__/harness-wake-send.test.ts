import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn(), updateTask: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null }));
vi.mock("../lifecycle/service", () => ({ dispatchLifecycleEvent: vi.fn() }));

import * as data from "../data";
import { dispatchLifecycleEvent } from "../lifecycle/service";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { harnessConversationKey } from "../../shared/harness-chats";
import { INBOX_DIR } from "../harness/inbox";
import { acquireRunLock, markDev3HostThread } from "../harness/lock";
import { appendLedger } from "../harness/ledger";
import { _setHarnessConversationDeps, enqueueHarnessPrompt, harnessConversationHandlers, HARNESS_TASK_HIBERNATED_ERROR, harnessTaskTakesMessages, wakeHarnessTask } from "../rpc-handlers/harness-conversation";
import { conversationTask } from "../harness-chat-store";
import type { HarnessAccountWorker } from "../harness/account-worker";
import type { HarnessTurnRequest } from "../harness/protocol";

markDev3HostThread();

const project = { id: "p1", path: "/projects/app" };
const ids = { projectId: "p1", taskId: "t1" };
const CHAT = "c0000000-0000-4000-8000-000000000000";
const CHAT_KEY = harnessConversationKey("t1", CHAT);
const image = { data: "iVBORw0KGgo=", mimeType: "image/png" as const };

/** The task as stored, the turns the worker got, and what went into a running one. */
let stored: Task;
let turns: HarnessTurnRequest[];
let steers: string[];
let finish: Array<() => void>;
let dev3Home: string;
let signedIn: boolean;
/** What the account lists; undefined is a list that cannot be read. */
let offered: Array<{ provider: string; id: string; name: string }> | undefined;
/** How many times the woken task then fails to open its account. */
let refuseAccount: number;

const send = (over: Record<string, unknown> = {}) => harnessConversationHandlers.sendHarnessMessage({ ...ids, text: "go on", wake: true, ...over } as never);
const dir = (taskId = "t1") => harnessTaskDataDir(dev3Home, project, taskId);
const inbox = (taskId = "t1") => (existsSync(join(dir(taskId), INBOX_DIR)) ? readdirSync(join(dir(taskId), INBOX_DIR)) : []);
const wakes = () => vi.mocked(dispatchLifecycleEvent).mock.calls.filter(([, , event]) => event.type === "wakeRequested").length;
const fromAgent = () => enqueueHarnessPrompt(stored, "from another agent", { origin: { kind: "agent-message", from: { kind: "task", ref: "<seq:9>" }, body: "from another agent" } });
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const mixed = (over: Partial<Task> = {}): Partial<Task> => ({
	agentId: "builtin-claude", primaryChatId: CHAT,
	harnessChats: [{ id: CHAT, accountId: "a1", accountLabel: "A", configId: "dev3-never-ask" }], ...over,
} as Partial<Task>);

function setTask(over: Partial<Task> = {}) {
	const worktree = mkdtempSync(join(tmpdir(), "harness-wake-send-wt-"));
	writeFileSync(join(worktree, ".git"), "gitdir: elsewhere\n");
	stored = { id: "t1", projectId: "p1", agentId: "builtin-dev3", accountId: "a1", accountLabel: "A", status: "user-questions", worktreePath: worktree, hibernated: true, ...over } as Task;
}

// Sending loads the subagent routing without waiting for it: a file that ends first tears that import down half way.
afterAll(() => vi.dynamicImportSettled());

beforeEach(() => {
	dev3Home = mkdtempSync(join(tmpdir(), "harness-wake-send-"));
	turns = [];
	steers = [];
	finish = [];
	signedIn = true;
	refuseAccount = 0;
	offered = undefined;
	setTask();
	vi.mocked(data.getProject).mockResolvedValue(project as never);
	vi.mocked(data.getTask).mockImplementation(async () => ({ ...stored }));
	// As the executor's `liftHarnessHoldOnWake` does once the flag is stored.
	vi.mocked(dispatchLifecycleEvent).mockReset().mockImplementation((async () => {
		if (!stored.hibernated) return {};
		stored = { ...stored, hibernated: false };
		if (stored.agentId === "builtin-dev3") wakeHarnessTask(ids);
		for (const chat of stored.harnessChats ?? []) wakeHarnessTask({ ...ids, taskId: harnessConversationKey("t1", chat.id) });
		await settle();
		return {};
	}) as never);
	const live = new Set<string>();
	const worker = {
		piVersion: "1.7.0",
		abort: () => true,
		models: async () => {
			if (!offered) throw new Error("list unavailable");
			return offered;
		},
		steer: (runId: string, steer: { text: string }) => live.has(runId) && steers.push(steer.text) > 0,
		runTurn: async (request: HarnessTurnRequest) => {
			turns.push(request);
			live.add(request.runId);
			await new Promise<void>((resolve) => finish.push(resolve));
			live.delete(request.runId);
			return { runId: request.runId, outcome: "settled", piVersion: "1.7.0" };
		},
	} as unknown as HarnessAccountWorker;
	_setHarnessConversationDeps({
		dev3Home,
		push: () => {},
		harnessAccounts: async () => ({ accounts: [{ id: "a1", label: "A", email: null, signedIn }], activeId: "a1" }),
		account: async (id) => {
			if (!stored.hibernated && refuseAccount-- > 0) throw new Error("keychain is locked");
			return { id, agentDir: "/accounts/a1" };
		},
		defaultModel: () => null, contextLimits: () => null, signIns: () => [], effortDefaults: undefined,
		worker: () => worker,
		agentExtensions: async () => [],
		mcpServers: undefined,
		turnContext: async () => ({}),
		bundledPiVersion: () => null,
		turnStatus: async () => {},
		reconcile: async () => {},
		liveTask: async ({ taskId }) => {
			const task = taskId === CHAT_KEY ? conversationTask(stored, CHAT) : stored;
			return harnessTaskTakesMessages(task) ? task : null;
		},
		saveAccount: async () => {},
	});
	setOwnHarnessEnabled(true);
});

afterEach(async () => {
	for (const end of finish) end();
	await settle();
	setOwnHarnessEnabled(false);
});

describe("the user's Send in a sleeping dev3 chat", () => {
	it("wakes the task once and starts one turn on exactly that message, attachments included", async () => {
		await expect(send({ text: "go on", images: [image] })).resolves.toEqual({ runId: expect.any(String) });
		expect(wakes()).toBe(1);
		await vi.waitFor(() => expect(turns).toHaveLength(1));
		expect(turns[0]).toMatchObject({ prompt: "go on", images: [image] });
		await settle();
		expect(turns).toHaveLength(1);
		expect(steers).toEqual([]);
		expect(inbox()).toEqual([]);
	});

	it("goes first: an agent message that waited joins that turn instead of taking it", async () => {
		await fromAgent();
		await expect(send()).resolves.toEqual({ runId: expect.any(String) });
		await vi.waitFor(() => expect(steers).toHaveLength(1));
		expect(turns.map((turn) => turn.prompt)).toEqual(["go on"]);
		expect(steers[0]).toContain("from another agent");
	});

	it("delivers two windows' messages once each, in one wake and one turn", async () => {
		const results = await Promise.all([send({ text: "first" }), send({ text: "second" })]);
		expect(results[0]).toEqual({ runId: expect.any(String) });
		expect(results[1]).toEqual({ queued: expect.any(String) });
		expect(wakes()).toBe(1);
		expect(turns.map((turn) => turn.prompt)).toEqual(["first"]);
		expect(steers).toEqual(["second"]);
	});

	it("joins the turn a manual wake already gave to the queue, never refused and never twice", async () => {
		await fromAgent();
		await harnessConversationHandlers.wakeDev3Task(ids);
		await vi.waitFor(() => expect(turns).toHaveLength(1));
		await expect(send()).resolves.toEqual({ queued: expect.any(String) });
		expect(turns).toHaveLength(1);
		expect(steers).toEqual(["go on"]);
	});

	it("survives a manual wake landing at the same moment", async () => {
		await fromAgent();
		await Promise.all([send(), harnessConversationHandlers.wakeDev3Task(ids)]);
		await settle();
		const all = [...turns.map((turn) => turn.prompt), ...steers];
		expect(all.filter((text) => text === "go on")).toHaveLength(1);
		expect(all.filter((text) => text.includes("from another agent"))).toHaveLength(1);
	});

	it("waits in the queue when another dev3 already runs a turn of this chat", async () => {
		mkdirSync(dir(), { recursive: true });
		const lock = acquireRunLock(dir(), "elsewhere");
		if (!lock.ok) throw new Error("no lock");
		await expect(send()).resolves.toEqual({ queued: expect.any(String) });
		expect(inbox()).toHaveLength(1);
		expect(turns).toEqual([]);
		lock.lock.release();
	});

	it("declines a parked approval, as the same message to an awake chat does", async () => {
		mkdirSync(dir(), { recursive: true });
		const at = new Date().toISOString();
		appendLedger(dir(), { type: "run-start", runId: "r1", at, pid: 2147483640, instance: "old" });
		appendLedger(dir(), { type: "run-end", runId: "r1", at, outcome: "settled", piVersion: "1.7.0", steersUndelivered: [], parked: { calls: [{ toolCallId: "c1", toolName: "bash", argsHash: "h", args: {} }], headSha: null } } as never);
		await send();
		await vi.waitFor(() => expect(turns).toHaveLength(1));
		expect(turns[0].prompt).toBe("go on");
	});
});

describe("what never wakes a sleeping task", () => {
	it("refuses a message sent without the user's wake", async () => {
		await expect(send({ wake: undefined })).rejects.toThrow(HARNESS_TASK_HIBERNATED_ERROR);
		await expect(harnessConversationHandlers.steerHarnessMessage({ ...ids, text: "x" })).rejects.toThrow(HARNESS_TASK_HIBERNATED_ERROR);
		await expect(harnessConversationHandlers.compactHarnessConversation({ ...ids, instructions: "" })).rejects.toThrow(HARNESS_TASK_HIBERNATED_ERROR);
		expect(wakes()).toBe(0);
	});

	it("keeps another agent's message waiting", async () => {
		await fromAgent();
		await settle();
		expect(wakes()).toBe(0);
		expect(turns).toEqual([]);
		expect(inbox()).toHaveLength(1);
	});

	it("joins a turn already running when it carries wake, while an ordinary Send is told busy and sends nothing", async () => {
		await send({ text: "first" });
		await expect(send({ text: "unaware", wake: undefined })).resolves.toEqual({ busy: true });
		expect(steers).toEqual([]);
		expect(inbox()).toEqual([]);
		await expect(send({ text: "second" })).resolves.toEqual({ queued: expect.any(String) });
		expect(steers).toEqual(["second"]);
		expect(turns).toHaveLength(1);
	});

	it.each([
		["an empty message", { text: "  " }, () => {}, /empty message/],
		["no signed-in account", {}, () => (signedIn = false), /account/],
		["an account with no default model", {}, () => (offered = [{ provider: "anthropic", id: "claude-fable-5-2", name: "Fable" }]), /pick a model/],
		["a worktree that is gone", {}, () => (stored.worktreePath = "/nowhere/at/all"), /./],
		["a finished task", {}, () => (stored.status = "completed"), /not ready/],
	])("refuses %s and leaves it asleep, the queue untouched", async (_case, over, arrange, message) => {
		await fromAgent();
		arrange();
		await expect(send(over)).rejects.toThrow(message);
		await settle();
		expect(wakes()).toBe(0);
		expect(stored.hibernated).toBe(true);
		expect(turns).toEqual([]);
		expect(inbox()).toHaveLength(1);
	});
});

it("sends what waited when the woken task then fails to start the message", async () => {
	await fromAgent();
	refuseAccount = 1;
	await expect(send()).rejects.toThrow("keychain is locked");
	expect(stored.hibernated).toBe(false);
	await vi.waitFor(() => expect(turns).toHaveLength(1));
	expect(turns[0].prompt).toContain("from another agent");
	expect(turns[0].prompt).not.toContain("go on");
});

describe("a terminal agent's task", () => {
	it("wakes for its main dev3 chat and delivers to that chat only", async () => {
		setTask(mixed());
		await expect(send({ taskId: CHAT_KEY })).resolves.toEqual({ runId: expect.any(String) });
		expect(wakes()).toBe(1);
		await vi.waitFor(() => expect(turns).toHaveLength(1));
		expect(turns[0]).toMatchObject({ taskId: CHAT_KEY, prompt: "go on" });
	});

	it("stays asleep when the terminal agent leads, or took the lead back since the chat was opened", async () => {
		setTask(mixed({ primaryChatId: undefined }));
		await expect(send({ taskId: CHAT_KEY })).rejects.toThrow(/no longer the task's main one/);
		await expect(harnessConversationHandlers.wakeDev3Task(ids)).rejects.toThrow();
		expect(wakes()).toBe(0);
		expect(turns).toEqual([]);
	});

	it("wakes by hand from its main dev3 chat", async () => {
		setTask(mixed());
		await expect(harnessConversationHandlers.wakeDev3Task(ids)).resolves.toMatchObject({ hibernated: false });
		expect(turns).toEqual([]);
	});
});
