import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { harnessChatId, harnessChatNumbers, harnessConversationKey, harnessOwnerTaskId } from "../../shared/harness-chats";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { DEV3_MODE_ASK_CHANGES } from "../../shared/dev3-agent";
import type { Project, Task } from "../../shared/types";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../harness-handoff", () => ({ prepareHarnessHandoff: vi.fn() }));
vi.mock("../handoff-takeover", () => ({ handoffSourceEntry: vi.fn(), sourceExitTarget: vi.fn(), closeHandoffSource: vi.fn(async () => null) }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null, pushCliToast: vi.fn() }));
// Never the live tmux server: the real exit refusal may ask which agents are running.
vi.mock("../agent-graceful-exit", async (importOriginal) => ({ ...await importOriginal<typeof import("../agent-graceful-exit")>(), resolveAgentExitTargets: vi.fn(async () => []) }));
// Never the real one: it asks the live tmux server which panes are alive.
vi.mock("../main-agent", async (importOriginal) => ({ ...await importOriginal<typeof import("../main-agent")>(), setMainAgentPane: vi.fn() }));
const autoPick = vi.hoisted(() => vi.fn());
vi.mock("../harness/auto-account", async (importOriginal) => ({ ...await importOriginal<typeof import("../harness/auto-account")>(), pickHarnessAutoAccount: autoPick }));
vi.mock("../harness-turn-status", () => ({ applyHarnessTurnChange: vi.fn(async () => {}), reconcileHarnessTask: vi.fn(async () => {}), recoverHarnessTask: vi.fn(async () => {}) }));

import * as data from "../data";
import { DEV3_HOME } from "../paths";
import { withAgentPanes } from "../agent-message-target";
import { readInboxLog } from "../harness/inbox";
import { appendLedger } from "../harness/ledger";
import { markDev3HostThread } from "../harness/lock";
import { prepareHarnessHandoff } from "../harness-handoff";
import { closeHandoffSource, handoffSourceEntry, sourceExitTarget } from "../handoff-takeover";
import { agentName } from "../message-offers/recipient";
import { pushCliToast } from "../rpc-handlers/shared";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { harnessChatHandlers } from "../rpc-handlers/harness-chats";
import { _setHarnessConversationDeps, chatSubscriptions, enqueueHarnessPrompt, harnessConversationHandlers } from "../rpc-handlers/harness-conversation";

let task: Task;
let project: Project;
const add = (handoff = false) => harnessChatHandlers.addHarnessChat({ projectId: project.id, taskId: task.id, configId: DEV3_MODE_ASK_CHANGES, handoff });
const migrate = () => harnessChatHandlers.addHarnessChat({ projectId: project.id, taskId: task.id, configId: DEV3_MODE_ASK_CHANGES, handoff: true, migrate: true });
const deferHandoff = () => {
	let finish!: (result: { state: "ready" | "failed"; summary?: string; error?: string }) => void;
	vi.mocked(prepareHarnessHandoff).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }) as never);
	return (result: { state: "ready" | "failed"; summary?: string; error?: string }) => finish(result);
};
const promote = (chatId: string) => harnessChatHandlers.setPrimaryChat({ projectId: project.id, taskId: task.id, chatId });
const key = (id: string) => harnessConversationKey(task.id, id);
const dir = (id: string) => harnessTaskDataDir(DEV3_HOME, project, key(id));
const stored = () => data.getTask(project, task.id);
const request = (id: string) => ({ projectId: project.id, taskId: key(id) });

// Sending loads the subagent routing without waiting for it: a file that ends first tears that import down half way.
afterAll(() => vi.dynamicImportSettled());

beforeEach(async () => {
	setOwnHarnessEnabled(true);
	const path = mkdtempSync(join(tmpdir(), "dev3-test-chats-"));
	mkdirSync(join(path, ".git"));
	project = { id: path.split(/[\\/]/).pop(), path, name: "chat fixture", defaultBaseBranch: "main" } as Project;
	vi.spyOn(data, "getProject").mockResolvedValue(project);
	const row = await data.addTask(project, "Shared worktree", "in-progress", { agentId: "builtin-claude", configId: "original" });
	task = await data.updateTask(project, row.id, {
		worktreePath: path,
		sessionState: { panes: [{ paneId: "%1", main: true, agentCmd: "claude", agentId: row.agentId, configId: row.configId, sessionId: "original" }] },
	});
	_setHarnessConversationDeps({
		harnessAccounts: async () => ({ accounts: [{ id: "qa", label: "Sample", signedIn: true }], activeId: "qa" }),
		liveTask: async () => null, push: () => {}, reconcile: async () => {},
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	setOwnHarnessEnabled(false);
});

describe("a tmux task's native conversations", () => {
	it("preserves the original terminal, stores per-chat choices and never creates a second task", async () => {
		const [first, second] = await Promise.all([add(), add()]);
		await harnessConversationHandlers.setHarnessThinkingLevel({ ...request(first.chatId), level: "high" });
		const record = await stored();
		expect(record.harnessChats).toHaveLength(2);
		expect(record.harnessChats?.find((chat) => chat.id === first.chatId)?.harnessThinkingLevel).toBe("high");
		expect(record.harnessChats?.find((chat) => chat.id === second.chatId)?.harnessThinkingLevel).toBeNull();
		expect(record).toMatchObject({ agentId: task.agentId, configId: task.configId, sessionState: task.sessionState, worktreePath: task.worktreePath });
		expect(record.primaryChatId).toBeUndefined();
		expect(await data.loadTasks(project)).toHaveLength(1);
	});

	it("refuses terminal and invalid mode writes, and drops bypass when the code turns out to be someone else's", async () => {
		const ids = { projectId: project.id, taskId: task.id };
		const mode = "dev3-never-ask";
		await expect(harnessConversationHandlers.setHarnessMode({ ...ids, mode })).rejects.toThrow(/Only a harness/);
		task = await data.addTask(project, "Native conversation", "in-progress", { agentId: "builtin-dev3", configId: "dev3-ask-changes|model=fake/one" });
		ids.taskId = task.id;
		await expect(harnessConversationHandlers.setHarnessMode({ ...ids, mode: "invalid" as never })).rejects.toThrow(/Unknown permission/);
		await harnessConversationHandlers.setHarnessMode({ ...ids, mode });
		expect((await stored()).configId).toBe("dev3-never-ask|model=fake/one");
		await data.updateTask(project, task.id, { foreignCode: true });
		const shown = async () => (await harnessConversationHandlers.getHarnessConversation(ids)).composer;
		expect(await shown()).toMatchObject({ mode: DEV3_MODE_ASK_CHANGES, foreignCode: true });
		// The person's own pick turns it on, and a model change keeps it.
		await expect(harnessConversationHandlers.setHarnessMode({ ...ids, mode })).resolves.toMatchObject({ mode, foreignCode: true });
		await harnessConversationHandlers.setHarnessModel({ ...ids, model: { provider: "fake", id: "two" } });
		expect(await stored()).toMatchObject({ configId: "dev3-never-ask|model=fake/two", foreignBypass: true });
		expect((await shown()).mode).toBe(mode);
		await expect(harnessConversationHandlers.setHarnessMode({ ...ids, mode: DEV3_MODE_ASK_CHANGES })).resolves.toMatchObject({ mode: DEV3_MODE_ASK_CHANGES });
		expect((await stored()).foreignBypass).toBeUndefined();
	});

	it("keeps the mode of chats on someone else's code apart, and never turns on a bypass hidden in an old one", async () => {
		const mode = "dev3-never-ask" as const;
		await data.updateTask(project, task.id, { foreignCode: true });
		const start = async (configId: string) => (await harnessChatHandlers.addHarnessChat({ projectId: project.id, taskId: task.id, configId, handoff: false })).chatId;
		const [bypass, ask] = [await start(mode), await start(DEV3_MODE_ASK_CHANGES)];
		// As a build from before the mark left it: Never ask stored, Ask enforced.
		const old = await start(mode);
		const marks = async () => Object.fromEntries((await stored()).harnessChats!.map((chat) => [chat.id, chat.foreignBypass]));
		await data.updateTaskWith(project, task.id, (current) => ({ updates: { harnessChats: current.harnessChats!.map(({ foreignBypass, ...chat }) => chat.id === old ? chat : { ...chat, foreignBypass }) }, result: null }));
		const shown = async (id: string) => (await harnessConversationHandlers.getHarnessConversation(request(id))).composer.mode;
		expect([await shown(bypass), await shown(ask), await shown(old)]).toEqual([mode, DEV3_MODE_ASK_CHANGES, DEV3_MODE_ASK_CHANGES]);
		// Picking a model or an effort in the old chat is not picking a mode.
		await harnessConversationHandlers.setHarnessModel({ ...request(old), model: { provider: "fake", id: "two" } });
		await harnessConversationHandlers.setHarnessThinkingLevel({ ...request(old), level: "high" });
		expect(await shown(old)).toBe(DEV3_MODE_ASK_CHANGES);
		await harnessConversationHandlers.setHarnessMode({ ...request(ask), mode });
		expect(await marks()).toEqual({ [bypass]: true, [ask]: true, [old]: undefined });
		expect([await shown(ask), await shown(old)]).toEqual([mode, DEV3_MODE_ASK_CHANGES]);
		expect((await stored()).foreignBypass).toBeUndefined();
	});

	describe("moving a chat to an account that keys the same model under another provider", () => {
		const astra = (provider: string) => ({ provider, id: "gpt-6.3-astra" });
		const listsByAccount: Record<string, Array<{ provider: string; id: string; name: string }>> = {
			qa: [{ ...astra("openai"), name: "GPT-6.3 Astra" }],
			qb: [{ ...astra("openai-codex"), name: "GPT-6.3 Astra" }],
		};
		beforeEach(() => {
			_setHarnessConversationDeps({
				harnessAccounts: async () => ({ accounts: [{ id: "qa", label: "ChatGPT (OpenAI)", signedIn: true }, { id: "qb", label: "ChatGPT (Codex)", signedIn: true }], activeId: "qa" }),
				account: async (id) => ({ id, agentDir: `/accounts/${id}` }),
				worker: (account) => ({ models: async () => listsByAccount[account.id] ?? [] }) as never,
				defaultModel: () => null,
				liveTask: async () => null, push: () => {}, reconcile: async () => {},
			});
		});
		const chatOn = async (accountId: string, provider: string, primary: boolean) => {
			const chat = { id: `c-${provider}`, configId: `dev3-never-ask|model=${provider}/gpt-6.3-astra`, accountId, accountLabel: "x", harnessThinkingLevel: "medium" as const };
			await data.updateTask(project, task.id, { harnessChats: [chat], ...(primary ? { primaryChatId: chat.id } : {}) });
			return chat.id;
		};

		it("sends a message typed right after the switch on the new account and its key, never the old one", async () => {
			markDev3HostThread();
			const turns: Array<{ account: string; model: unknown; thinkingLevel: unknown }> = [];
			let listed!: () => void;
			const slowList = new Promise<void>((resolve) => (listed = resolve));
			_setHarnessConversationDeps({
				harnessAccounts: async () => ({ accounts: [{ id: "qa", label: "ChatGPT (OpenAI)", signedIn: true }, { id: "qb", label: "ChatGPT (Codex)", signedIn: true }], activeId: "qa" }),
				account: async (id) => ({ id, agentDir: `/accounts/${id}` }),
				worker: (account) => ({
					piVersion: "1.7.0",
					models: async () => {
						if (account.id === "qb") await slowList;
						return listsByAccount[account.id] ?? [];
					},
					runTurn: async (turn: { model?: unknown; thinkingLevel?: unknown }) => {
						turns.push({ account: account.id, model: turn.model, thinkingLevel: turn.thinkingLevel });
						return new Promise(() => {});
					},
					abort: () => false,
				}) as never,
				defaultModel: () => null,
				liveTask: async () => null, push: () => {}, reconcile: async () => {}, turnStatus: async () => {}, turnContext: async () => ({}),
			});
			const chatId = await chatOn("qa", "openai", true);
			const switched = harnessConversationHandlers.setHarnessAccount({ ...request(chatId), accountId: "qb", model: astra("openai-codex"), level: "medium" });
			const sent = harnessConversationHandlers.sendHarnessMessage({ ...request(chatId), text: "right after the switch" });
			listed();
			await switched;
			await sent;
			await vi.waitFor(() => expect(turns).toHaveLength(1));
			expect(turns[0]).toEqual({ account: "qb", model: astra("openai-codex"), thinkingLevel: "medium" });
		});
	});

	it("continues once per explicit change even with concurrent requests, keeping addressed inboxes separate", async () => {
		const first = await add();
		const second = await add();
		await Promise.all([promote(first.chatId), promote(first.chatId)]);
		await enqueueHarnessPrompt(task, "direct", { chatId: second.chatId });
		const log = readInboxLog(dir(first.chatId));
		expect(log.size).toBe(1);
		expect([...log.values()][0].origin?.from).toMatchObject({ label: "dev3" });
		expect(readInboxLog(dir(second.chatId)).size).toBe(1);
		await promote(second.chatId);
		expect(readInboxLog(dir(second.chatId)).size).toBe(2);
		expect((await stored()).primaryChatId).toBe(second.chatId);
	});

	it("starts one more chat on what the task uses now, and keeps a pick made in one chat out of the other", async () => {
		const signIns = [{ provider: "openai", type: "oauth" as const }];
		_setHarnessConversationDeps({
			harnessAccounts: async () => ({ accounts: ["a", "b", "c"].map((id) => ({ id, label: id.toUpperCase(), signedIn: true, signIns })), activeId: "c" }),
			liveTask: async () => null, push: () => {}, reconcile: async () => {},
		});
		const configId = "dev3-never-ask|model=openai/sol";
		await data.updateTask(project, task.id, { harnessChats: [{ id: "one", configId, accountId: "a", accountLabel: "A", harnessSubscriptions: { openai: { mode: "picked", accountId: "a" }, anthropic: { mode: "picked", accountId: "claude-b" } } }] });
		const { chatId } = await harnessChatHandlers.addHarnessChat({ projectId: project.id, taskId: task.id, configId, handoff: false });
		const uses = async () => Object.fromEntries((await stored()).harnessChats!.map((chat) => [chat.id === chatId ? "two" : "one", [chat.accountId, chat.harnessSubscriptions?.openai.accountId, chat.harnessSubscriptions?.anthropic.accountId]]));
		expect(await uses()).toEqual({ one: ["a", "a", "claude-b"], two: ["a", "a", "claude-b"] });
		await chatSubscriptions.bind(request(chatId), "openai", { mode: "picked", accountId: "b", label: "B" });
		expect(await uses()).toEqual({ one: ["a", "a", "claude-b"], two: ["b", "b", "claude-b"] });
		const taken = async (id: string) => chatSubscriptions.take(request(id), { model: { provider: "openai", id: "sol" } });
		expect([await taken("one"), await taken(chatId)]).toMatchObject([{ accountId: "a" }, { accountId: "b" }]);
	});

	it("fails closed on missing, unrelated, or malformed conversations", async () => {
		await expect(promote("absent")).rejects.toThrow(/belong/);
		await expect(harnessConversationHandlers.getHarnessConversation(request("unknown"))).rejects.toThrow(/belong/);
		expect(() => key("../other")).toThrow();
		expect(() => harnessChatId("task_chat_a_chat_b")).toThrow();
		expect(harnessOwnerTaskId(key("abc"))).toBe(task.id);
		expect(harnessConversationKey(task.id)).toBe(task.id);
	});
});

describe("closing an added chat", () => {
	const close = (chatId: string, force?: boolean) => harnessChatHandlers.closeHarnessChat({ projectId: project.id, taskId: task.id, chatId, force });
	const ids = async () => (await stored()).harnessChats?.map(({ id }) => id);
	const running = async (id: string) => (await harnessConversationHandlers.getHarnessConversation(request(id))).runningRunId;
	const send = (id: string, text: string) => harnessConversationHandlers.sendHarnessMessage({ ...request(id), text });
	/** With an account and a model, so its first message starts a turn. */
	const addReady = async () => {
		const { chatId } = await add();
		const ready = { configId: `${DEV3_MODE_ASK_CHANGES}|model=fake/one`, accountId: "qa", accountLabel: "Sample", accountPick: undefined, harnessSubscriptions: undefined };
		await data.updateTask(project, task.id, { harnessChats: (await stored()).harnessChats!.map((chat) => (chat.id === chatId ? { ...chat, ...ready } : chat)) });
		return { chatId };
	};
	/** Turns that run until they are aborted; `slow`: an abort is heard, and `ends` ends the turn. */
	const liveTurns = (slow = false) => {
		markDev3HostThread();
		const ends = new Map<string, () => void>();
		const abort = vi.fn();
		_setHarnessConversationDeps({
			harnessAccounts: async () => ({ accounts: [{ id: "qa", label: "Sample", signedIn: true }], activeId: "qa" }),
			account: async (id) => ({ id, agentDir: `/accounts/${id}` }),
			worker: () => {
				let end = () => {};
				return {
					piVersion: "1.7.0", models: async () => [],
					runTurn: (turn: { taskId: string }) => new Promise((resolve) => { end = () => resolve({ outcome: "aborted", lastText: "" }); ends.set(turn.taskId, end); }),
					abort: () => { abort(); if (!slow) end(); return true; },
				} as never;
			},
			defaultModel: () => ({ provider: "fake", id: "one" }),
			liveTask: async () => null, push: () => {}, reconcile: async () => {}, turnStatus: async () => {}, turnContext: async () => ({}),
		});
		return { ends, abort };
	};

	it("asks before it cuts a turn off, then ends that turn only; the chat takes no more messages and its files stay", async () => {
		const { ends } = liveTurns();
		const [first, second] = [(await addReady()).chatId, (await addReady()).chatId];
		for (const id of [first, second]) await harnessConversationHandlers.sendHarnessMessage({ ...request(id), text: "work" });
		await vi.waitFor(() => expect(ends.size).toBe(2));
		const watch = { id: "w", until: "ci", prNumber: null };
		await data.updateTask(project, task.id, { prWatches: [{ ...watch, chatId: first }, { ...watch, id: "own" }] as never });

		await expect(close(first)).resolves.toEqual({ closed: false });
		expect(await running(first)).toBeTruthy();
		await expect(close(first, true)).resolves.toMatchObject({ closed: true });

		expect(await ids()).toEqual([second]);
		expect(await running(second)).toBeTruthy();
		await expect(enqueueHarnessPrompt(task, "late", { chatId: first })).rejects.toThrow(/belong/);
		await expect(harnessConversationHandlers.sendHarnessMessage({ ...request(first), text: "late" })).rejects.toThrow(/belong/);
		const record = await stored();
		expect(record.prWatches?.map(({ id }) => id)).toEqual(["own"]);
		expect(record).toMatchObject({ sessionState: task.sessionState, worktreePath: task.worktreePath, status: task.status });
		expect(existsSync(dir(first))).toBe(true);
		// A second window's click on the same tab changes nothing.
		await expect(close(first)).resolves.toMatchObject({ closed: true });
		await close(second, true);
		await data.deleteTask(project, task.id);
		expect(existsSync(dir(first))).toBe(false);
	});

	it("takes nothing in while it closes, and settles a promotion first: the chat that won the role keeps its turn", async () => {
		const { ends, abort } = liveTurns(true);
		const [first, second] = [(await addReady()).chatId, (await addReady()).chatId];
		for (const id of [first, second]) await send(id, "work");
		await vi.waitFor(() => expect(ends.size).toBe(2));

		const [promoted, refused] = await Promise.allSettled([promote(first), close(first, true)]);
		expect(promoted.status).toBe("fulfilled");
		expect(refused).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/primary/) }) });
		expect(abort).not.toHaveBeenCalled();
		expect(await running(first)).toBeTruthy();

		const closing = close(second, true);
		await vi.waitFor(() => expect(abort).toHaveBeenCalledOnce());
		const late = promote(second);
		await expect(send(second, "late")).rejects.toThrow(/stopped or closed/);
		await expect(enqueueHarnessPrompt(task, "late", { chatId: second })).rejects.toThrow(/stopped or closed/);
		expect(readInboxLog(dir(second)).size).toBe(0);
		ends.get(key(second))!();
		await expect(closing).resolves.toMatchObject({ closed: true });
		await expect(late).rejects.toThrow(/belong/);
		expect(await stored()).toMatchObject({ primaryChatId: first, harnessChats: [{ id: first }] });
		await harnessConversationHandlers.abortHarnessTurn(request(first) as never);
		ends.get(key(first))!();
	});

	it("leaves a chat alone whose background command another dev3 runs, even when confirmed, and its own turn goes on", async () => {
		const { ends, abort } = liveTurns();
		const { chatId } = await addReady();
		await send(chatId, "work");
		await vi.waitFor(() => expect(ends.size).toBe(1));
		appendLedger(dir(chatId), { type: "command-started", at: new Date().toISOString(), id: "c", runId: "r", toolCallId: "t", handle: "cmd-c", command: "serve", log: "/none", pid: process.ppid, instance: "other", service: true });
		await expect(close(chatId, true)).rejects.toThrow(/Another dev3/);
		expect(abort).not.toHaveBeenCalled();
		expect(await ids()).toEqual([chatId]);
		expect(await running(chatId)).toBeTruthy();
		ends.get(key(chatId))!();
	});

	it("never closes the primary, closes an idle chat unasked, and keeps the other chats' numbers", async () => {
		const [first, second] = [(await add()).chatId, (await add()).chatId];
		await promote(second);
		await expect(close(second, true)).rejects.toThrow(/primary/);
		await expect(close(first)).resolves.toMatchObject({ closed: true });
		const third = (await add()).chatId;
		expect([...harnessChatNumbers((await stored()).harnessChats!)]).toEqual([[second, 2], [third, 3]]);
		const left = await stored();
		expect(left.primaryChatId).toBe(second);
		// A message card and the CLI name the chat the tab shows.
		expect(agentName(left, { kind: "dev3", conversationId: key(third) } as never)).toMatch(/ 3$/);
		const listing = await withAgentPanes({ ...left, sessionState: null } as never, { backend: "tmux", screenReadable: true, screenReadableDetail: "", selfPaneId: null, panes: [], runs: [] });
		expect(listing.chats?.map(({ number }) => number)).toEqual([2, 3]);
	});

	it("cancels a handoff: a summary that ends late neither brings the chat back nor makes it primary", async () => {
		const finish = deferHandoff();
		const { chatId } = await migrate();
		await expect(close(chatId)).resolves.toEqual({ closed: false });
		await close(chatId, true);
		expect(vi.mocked(prepareHarnessHandoff).mock.lastCall?.[4]?.aborted).toBe(true);
		finish({ state: "ready", summary: "late" });
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(await ids()).toEqual([]);
		expect((await stored()).primaryChatId).toBeUndefined();
	});
});

describe("Migrate to dev3", () => {
	it("makes the chat primary only once its summary is ready, continues once, and keeps the terminal", async () => {
		const finish = deferHandoff();
		const [first, again] = await Promise.all([migrate(), migrate()]);
		expect([first, again]).toEqual(expect.arrayContaining([{ chatId: first.chatId }, { chatId: first.chatId, existing: true }]));
		expect((await stored()).harnessChats).toHaveLength(1);
		expect((await stored()).primaryChatId).toBeUndefined();
		finish({ state: "ready", summary: "Brief and progress so far." });
		await vi.waitFor(async () => expect((await stored()).primaryChatId).toBe(first.chatId));
		await vi.waitFor(() => expect(readInboxLog(dir(first.chatId)).size).toBe(1));
		const record = await stored();
		expect(record.harnessChats?.[0].promoteOnHandoff).toBeUndefined();
		expect(record).toMatchObject({ sessionState: task.sessionState, worktreePath: task.worktreePath });
		await expect(migrate()).rejects.toThrow(/already primary/);
	});
});

describe("make main and close source on a dev3 Agent handoff", () => {
	const source = (paneId: string) => ({ paneId, entry: {}, binding: {} });
	const handoffAdd = (extra: { asMain?: boolean; closeSource?: boolean; handoffFromPaneId?: string; prompt?: string }) =>
		harnessChatHandlers.addHarnessChat({ projectId: project.id, taskId: task.id, configId: DEV3_MODE_ASK_CHANGES, handoff: true, ...extra });
	const settled = (id: string) => vi.waitFor(async () => expect((await stored()).harnessChats?.find((chat) => chat.id === id)?.handoff?.state).not.toBe("preparing"));

	beforeEach(async () => {
		vi.mocked(closeHandoffSource).mockClear();
		vi.mocked(pushCliToast).mockReset();
		vi.mocked(prepareHarnessHandoff).mockReset();
		vi.mocked(handoffSourceEntry).mockReset().mockImplementation((panes, paneId) => panes.find((pane) => pane.paneId === paneId)!);
		vi.mocked(sourceExitTarget).mockReset().mockImplementation(async (_task, entry) => source(entry.paneId!) as never);
		task = await data.updateTask(project, task.id, {
			sessionState: { panes: [...task.sessionState!.panes, { paneId: "%4", main: false, agentCmd: "codex", agentId: null, configId: null, sessionId: "extra" }] },
		});
	});

	it("both choices: the chat becomes primary once summarized, continues, and only then the source is closed", async () => {
		const finish = deferHandoff();
		const { chatId } = await handoffAdd({ asMain: true, closeSource: true, handoffFromPaneId: "%1" });
		expect((await stored()).primaryChatId).toBeUndefined();
		expect(closeHandoffSource).not.toHaveBeenCalled();
		vi.mocked(closeHandoffSource).mockImplementationOnce(async () => {
			expect((await stored()).primaryChatId).toBe(chatId);
			return null;
		});
		finish({ state: "ready", summary: "Goal: ship it" });
		await vi.waitFor(() => expect(closeHandoffSource).toHaveBeenCalledWith(expect.objectContaining({ id: project.id }), task.id, source("%1")));
		await settled(chatId);
		await vi.waitFor(async () => expect(readInboxLog(dir(chatId)).size).toBe(1));
		expect((await stored()).primaryChatId).toBe(chatId);
	});

	it("a failed summary changes no primary and closes nothing", async () => {
		const finish = deferHandoff();
		const { chatId } = await handoffAdd({ asMain: true, closeSource: true, handoffFromPaneId: "%1" });
		finish({ state: "failed", error: "model" });
		await settled(chatId);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect((await stored()).primaryChatId).toBeUndefined();
		expect(closeHandoffSource).not.toHaveBeenCalled();
		expect(pushCliToast).not.toHaveBeenCalled();
	});

	it("says the source is still running when the close is declined, and leaves it running", async () => {
		// The real refusal: after a newer choice nothing took the role from the source.
		const real = await vi.importActual<typeof import("../handoff-takeover")>("../handoff-takeover");
		const outcomes: unknown[] = [];
		vi.mocked(closeHandoffSource).mockImplementationOnce(async (...args) => {
			const outcome = await real.closeHandoffSource(...args);
			outcomes.push(outcome);
			return outcome;
		});
		const finishClosingChat = deferHandoff();
		const closingChat = await handoffAdd({ closeSource: true, handoffFromPaneId: "%1" });
		const finishMainChat = deferHandoff();
		const mainChat = await handoffAdd({ asMain: true, handoffFromPaneId: "%1" });
		finishClosingChat({ state: "ready", summary: "s" });
		await vi.waitFor(() => expect(pushCliToast).toHaveBeenCalled());
		expect(outcomes).toEqual([null]);
		await settled(closingChat.chatId);
		finishMainChat({ state: "ready", summary: "s" });
		await vi.waitFor(async () => expect((await stored()).primaryChatId).toBe(mainChat.chatId));
		expect(pushCliToast).toHaveBeenCalledOnce();
		expect(pushCliToast).toHaveBeenCalledWith({
			taskId: task.id, projectId: project.id, level: "info",
			messageKey: "spawnAgent.sourceNotClosed", message: "dev3 did not close the agent you handed off from. It may still be running.",
			taskSeq: task.seq, taskTitle: "Shared worktree", projectName: project.name,
		});
	});

	it("starts nothing when the source cannot be closed", async () => {
		vi.mocked(sourceExitTarget).mockRejectedValueOnce(new Error("no longer running"));
		await expect(handoffAdd({ closeSource: true, handoffFromPaneId: "%1" })).rejects.toThrow(/no longer running/);
		expect((await stored()).harnessChats).toBeUndefined();
		expect(prepareHarnessHandoff).not.toHaveBeenCalled();
	});
});
