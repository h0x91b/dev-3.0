import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { harnessChatId, harnessConversationKey, harnessOwnerTaskId } from "../../shared/harness-chats";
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
import { readInboxLog } from "../harness/inbox";
import { markDev3HostThread } from "../harness/lock";
import { prepareHarnessHandoff } from "../harness-handoff";
import { closeHandoffSource, handoffSourceEntry, sourceExitTarget } from "../handoff-takeover";
import { setMainAgentPane } from "../main-agent";
import { pushCliToast } from "../rpc-handlers/shared";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { cancelChatHandoff, harnessChatHandlers, recoverAddedChats } from "../rpc-handlers/harness-chats";
import { _setHarnessConversationDeps, enqueueHarnessPrompt, harnessConversationHandlers } from "../rpc-handlers/harness-conversation";
import { chatHandoff, conversationTask } from "../harness-chat-store";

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

	it("settles Auto before the chat exists, and starts none when Auto finds nobody", async () => {
		const auto = () => harnessChatHandlers.addHarnessChat({ projectId: project.id, taskId: task.id, configId: `${DEV3_MODE_ASK_CHANGES}|model=mock/x`, accountId: "auto", handoff: false });
		autoPick.mockResolvedValueOnce({ ok: true, accountId: "qa", label: "Sample", basis: "only", reason: { code: "only", short: null } });
		const { chatId } = await auto();
		expect((await stored()).harnessChats?.find((chat) => chat.id === chatId)).toMatchObject({ accountId: "qa" });
		autoPick.mockResolvedValueOnce({ ok: false, why: "limits", message: "at its limit", earliestResetAt: null });
		await expect(auto()).rejects.toThrow("at its limit");
		expect((await stored()).harnessChats).toHaveLength(1);
	});

	it("saves the mode on just the addressed chat and merges a concurrent model edit", async () => {
		const first = await add();
		const second = await add();
		const ids = request(first.chatId);
		const model = { provider: "fake", id: "family/model" };
		await harnessConversationHandlers.setHarnessThinkingLevel({ ...ids, level: "high" });
		await Promise.all([
			harnessConversationHandlers.setHarnessMode({ ...ids, mode: "dev3-never-ask" }),
			harnessConversationHandlers.setHarnessModel({ ...ids, model }),
		]);
		const row = await stored();
		expect(row.harnessChats?.find((chat) => chat.id === first.chatId)).toMatchObject({
			configId: "dev3-never-ask|model=fake/family/model", harnessThinkingLevel: "high", accountId: "qa",
		});
		expect(row.harnessChats?.find((chat) => chat.id === second.chatId)?.configId).toBe(DEV3_MODE_ASK_CHANGES);
		expect(row.configId).toBe(task.configId);
		await expect(harnessConversationHandlers.setHarnessMode({ ...ids, mode: DEV3_MODE_ASK_CHANGES })).resolves.toMatchObject({
			mode: DEV3_MODE_ASK_CHANGES, choice: { model, thinkingLevel: "high" },
		});
	});

	it("keeps token limits for every chat in one file and a chat's exception on its own record, over a reload", async () => {
		const shared = { target: 100_000, cleanup: 200_000, compact: 300_000, ceiling: 600_000 };
		const own = { ...shared, compact: 250_000 };
		const [first, second] = [await add(), await add()];
		const budgets = async (id: string) => (await harnessConversationHandlers.getHarnessConversation(request(id))).composer.contextBudgets;
		const save = (id: string, expected: object, next: object) => harnessConversationHandlers.setHarnessContextBudget({ ...request(id), expected: expected as never, next: next as never });
		const file = join(DEV3_HOME, "harness-context-budget.json");
		try {
			await save(first.chatId, { shared: null, chat: null }, { shared, chat: null });
			await save(second.chatId, { shared, chat: null }, { shared, chat: own });
			expect(await budgets(first.chatId)).toEqual({ shared, chat: null });
			expect(await budgets(second.chatId)).toEqual({ shared, chat: own });
			expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ budget: shared });
			const record = await stored();
			expect(record.harnessContextBudget).toBeUndefined();
			expect(record.harnessChats?.map((chat) => chat.harnessContextBudget)).toEqual([undefined, own]);
			// A window that still shows the old exception saves nothing.
			expect((await save(second.chatId, { shared, chat: null }, { shared: null, chat: null })).changed).toBe(true);
			expect(await budgets(second.chatId)).toEqual({ shared, chat: own });
			await save(second.chatId, { shared, chat: own }, { shared, chat: null });
			expect(await budgets(second.chatId)).toEqual({ shared, chat: null });
			writeFileSync(file, "{ damaged");
			expect(await budgets(first.chatId)).toEqual({ shared: null, chat: null });
		} finally {
			rmSync(file, { force: true });
		}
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

	it("drops every mark when a task's own code turns out to be someone else's", async () => {
		const { chatId } = await add();
		await data.updateTaskWith(project, task.id, (current) => ({ updates: { foreignBypass: true, harnessChats: current.harnessChats!.map((chat) => ({ ...chat, foreignBypass: true })) }, result: null }));
		await data.updateTask(project, task.id, { foreignCode: true });
		const row = await stored();
		expect([row.foreignBypass, row.harnessChats![0]]).toEqual([undefined, expect.not.objectContaining({ foreignBypass: true })]);
		await harnessConversationHandlers.setHarnessMode({ ...request(chatId), mode: "dev3-never-ask" });
		// Already foreign: a later write of the same fact, such as another commit pulled in, keeps the person's pick.
		await data.updateTask(project, task.id, { foreignCode: true, branchName: "someone/new-branch" });
		expect((await stored()).harnessChats![0].foreignBypass).toBe(true);
	});

	it("switches one chat's account, keeping the other chats and the terminal on theirs, and reads it back after a reload", async () => {
		_setHarnessConversationDeps({
			harnessAccounts: async () => ({ accounts: [{ id: "qa", label: "Sample", signedIn: true }, { id: "qb", label: "Second", signedIn: true }], activeId: "qa" }),
			liveTask: async () => null, push: () => {}, reconcile: async () => {},
		});
		const [first, second] = await Promise.all([add(), add()]);
		const composer = await harnessConversationHandlers.setHarnessAccount({ ...request(first.chatId), accountId: "qb", model: null, level: "low" });
		expect(composer.choice).toMatchObject({ accountId: "qb", thinkingLevel: "low" });
		const record = await stored();
		expect(record.harnessChats?.find((chat) => chat.id === first.chatId)).toMatchObject({ accountId: "qb", accountLabel: "Second", harnessThinkingLevel: "low", configId: DEV3_MODE_ASK_CHANGES });
		expect(record.harnessChats?.find((chat) => chat.id === second.chatId)).toMatchObject({ accountId: "qa" });
		expect(record).toMatchObject({ agentId: task.agentId, configId: task.configId, sessionState: task.sessionState });
		// A reload reads the chat's own choice back, the switch recorded in its own ledger only.
		expect((await harnessConversationHandlers.getHarnessConversation(request(first.chatId))).composer.account).toMatchObject({ id: "qb", label: "Second" });
		expect((await harnessConversationHandlers.getHarnessConversation(request(second.chatId))).composer.account).toMatchObject({ id: "qa" });
		expect(existsSync(join(dir(second.chatId), "runs.jsonl"))).toBe(false);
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

		for (const [from, to, fromProvider, toProvider] of [["qa", "qb", "openai", "openai-codex"], ["qb", "qa", "openai-codex", "openai"]] as const) {
			for (const primary of [true, false]) {
				it(`stores ${toProvider} on ${to} for a ${primary ? "migrated primary" : "secondary"} chat, keeping mode and effort`, async () => {
					const chatId = await chatOn(from, fromProvider, primary);
					const composer = await harnessConversationHandlers.setHarnessAccount({ ...request(chatId), accountId: to, model: astra(toProvider), level: "medium" });
					expect(composer.choice).toMatchObject({ accountId: to, model: astra(toProvider), thinkingLevel: "medium" });
					expect((await stored()).harnessChats?.[0]).toMatchObject({ accountId: to, configId: `dev3-never-ask|model=${toProvider}/gpt-6.3-astra`, harnessThinkingLevel: "medium" });
					// A reload reads the same pair back: never the new account beside the old provider key.
					expect((await harnessConversationHandlers.getHarnessConversation(request(chatId))).composer.choice).toMatchObject({ accountId: to, model: astra(toProvider) });
				});
			}

			it(`stores ${toProvider} on ${to} for an ordinary dev3 Agent task too, without Auto's reason for ${from}`, async () => {
				const own = await data.addTask(project, "Native task", "in-progress", { agentId: "builtin-dev3", configId: `dev3-never-ask|model=${fromProvider}/gpt-6.3-astra` });
				await data.updateTask(project, own.id, { accountId: from, accountLabel: "x", harnessThinkingLevel: "medium", accountPick: { reason: { code: "only", short: null }, at: "2026-12-07T10:00:00.000Z" } });
				const ids = { projectId: project.id, taskId: own.id };
				await harnessConversationHandlers.setHarnessAccount({ ...ids, accountId: to, model: astra(toProvider), level: "medium" });
				expect((await data.getTask(project, own.id)).accountPick ?? null).toBeNull();
				expect(await data.getTask(project, own.id)).toMatchObject({ accountId: to, configId: `dev3-never-ask|model=${toProvider}/gpt-6.3-astra`, harnessThinkingLevel: "medium" });
				expect((await harnessConversationHandlers.getHarnessConversation(ids)).composer.choice).toMatchObject({ accountId: to, model: astra(toProvider), thinkingLevel: "medium" });
			});
		}

		it("ends Auto's promise only when its user picks an API key model by hand, and never holds another chat to it", async () => {
			const subscriptionPick = { reason: { code: "only" as const, short: null }, at: "2026-12-07T10:00:00.000Z", subscriptionAccountId: "qa" };
			const signedInWith = (type: "oauth" | "api_key") => _setHarnessConversationDeps({
				harnessAccounts: async () => ({ accounts: [{ id: "qa", label: "x", signedIn: true, signIns: [{ provider: "openai", type }] }], activeId: "qa" }),
				account: async (id) => ({ id, agentDir: `/accounts/${id}` }),
				worker: (account) => ({ models: async () => listsByAccount[account.id] ?? [] }) as never,
				defaultModel: () => null, liveTask: async () => null, push: () => {}, reconcile: async () => {},
			});
			const own = await data.addTask(project, "Auto task", "in-progress", { agentId: "builtin-dev3", configId: "dev3-ask-changes|model=openai/gpt-6.3-astra" });
			const chat = { id: "c-own", configId: "dev3-never-ask|model=openai/gpt-6.3-astra", accountId: "qa", accountLabel: "x" };
			await data.updateTask(project, own.id, { accountId: "qa", accountLabel: "x", accountPick: subscriptionPick, harnessChats: [chat] });
			const ids = { projectId: project.id, taskId: own.id };
			const pick = async () => (await data.getTask(project, own.id)).accountPick ?? null;
			signedInWith("oauth");
			await harnessConversationHandlers.setHarnessModel({ ...ids, model: astra("openai") });
			signedInWith("api_key");
			await harnessConversationHandlers.setHarnessMode({ ...ids, mode: "dev3-ask-changes" });
			expect(await pick()).toEqual(subscriptionPick);
			expect(conversationTask(await data.getTask(project, own.id), chat.id).accountPick).toBeNull();
			await harnessConversationHandlers.setHarnessModel({ ...ids, model: astra("openai") });
			expect(await pick()).toBeNull();
			expect((await data.getTask(project, own.id)).configId).toBe("dev3-ask-changes|model=openai/gpt-6.3-astra");
		});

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

		it("stores the account's default (no model) on a chat when the switch drops a model the account lacks", async () => {
			const chatId = await chatOn("qa", "openai", true);
			await harnessConversationHandlers.setHarnessAccount({ ...request(chatId), accountId: "qb", model: null, level: null });
			expect((await stored()).harnessChats?.[0]).toMatchObject({ accountId: "qb", configId: "dev3-never-ask" });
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

	it("switches authority while the summary runs, then continues once with the full partial summary", async () => {
		let finish!: (result: { state: "partial"; summary: string }) => void;
		vi.mocked(prepareHarnessHandoff).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
		const { chatId } = await add(true);
		await promote(chatId);
		expect((await stored()).primaryChatId).toBe(chatId);
		expect(readInboxLog(dir(chatId)).size).toBe(0);
		await expect(harnessConversationHandlers.sendHarnessMessage({ ...request(chatId), text: "too soon" })).rejects.toThrow(/ready/);
		const summary = "Review notes. ".repeat(500);
		finish({ state: "partial", summary });
		await vi.waitFor(() => expect(readInboxLog(dir(chatId)).size).toBe(1));
		const view = await harnessConversationHandlers.getHarnessConversation(request(chatId));
		expect(view.handoff).toEqual({ state: "partial", summary });
		expect(view.messages).toEqual([]);
		expect(JSON.stringify(await stored())).not.toContain(summary);
		await promote(chatId);
		expect(readInboxLog(dir(chatId)).size).toBe(1);
		await data.deleteTask(project, task.id);
		expect(existsSync(dir(chatId))).toBe(false);
	});

	it("records when a summary started, so a reopened view shows the true wait", async () => {
		deferHandoff();
		const before = Date.now();
		const { chatId } = await add(true);
		const handoff = (await stored()).harnessChats?.find((chat) => chat.id === chatId)?.handoff;
		expect(handoff?.state).toBe("preparing");
		expect(Date.parse(handoff?.startedAt ?? "")).toBeGreaterThanOrEqual(before);
		expect(chatHandoff(project, await stored(), key(chatId))?.startedAt).toBe(handoff?.startedAt);
	});

	it("surfaces an unavailable summary and never silently starts without it", async () => {
		vi.mocked(prepareHarnessHandoff).mockResolvedValueOnce({ state: "failed", error: "source" });
		const { chatId } = await add(true);
		await promote(chatId);
		await vi.waitFor(async () => expect((await stored()).harnessChats?.[0].continuationError).toBeTruthy());
		expect(chatHandoff(project, await stored(), key(chatId))?.state).toBe("failed");
		expect(readInboxLog(dir(chatId)).size).toBe(0);
	});

	it("fails closed on missing, unrelated, or malformed conversations", async () => {
		await expect(promote("absent")).rejects.toThrow(/belong/);
		await expect(harnessConversationHandlers.getHarnessConversation(request("unknown"))).rejects.toThrow(/belong/);
		expect(() => key("../other")).toThrow();
		expect(() => harnessChatId("task_chat_a_chat_b")).toThrow();
		expect(harnessOwnerTaskId(key("abc"))).toBe(task.id);
		expect(harnessConversationKey(task.id)).toBe(task.id);
	});

	it("stores what paid for a chat's or a task's account, and the user's answer once a key would pay there", async () => {
		const signedIn = (type: "oauth" | "api_key") => _setHarnessConversationDeps({
			harnessAccounts: async () => ({ accounts: [{ id: "qa", label: "Sample", signedIn: true, signIns: [{ provider: "anthropic", type }] }], activeId: "qa" }),
			liveTask: async () => null, push: () => {}, reconcile: async () => {}, defaultModel: () => null, effortDefaults: undefined, contextBudget: undefined,
		});
		signedIn("oauth");
		const configId = `${DEV3_MODE_ASK_CHANGES}|model=anthropic/opus`;
		const { chatId } = await harnessChatHandlers.addHarnessChat({ projectId: project.id, taskId: task.id, configId, handoff: false });
		const chat = async () => (await stored()).harnessChats?.find((entry) => entry.id === chatId);
		expect((await chat())?.harnessPayment).toMatchObject({ accountId: "qa", provider: "anthropic", kind: "subscription" });
		const own = await data.addTask(project, "Own chat", "in-progress", { agentId: "builtin-dev3", configId, accountId: "qa", harnessPayment: (await chat())?.harnessPayment });
		signedIn("api_key");
		for (const taskId of [key(chatId), own.id]) {
			const answer = (useKey: boolean) => harnessConversationHandlers.answerHarnessPayment({ projectId: project.id, taskId, accountId: "qa", provider: "anthropic", useKey });
			expect((await answer(false)).payment).toMatchObject({ label: "Sample", wasSubscription: true, declined: true });
			expect((await answer(true)).payment).toBeUndefined();
		}
		expect((await chat())?.harnessPayment).toMatchObject({ kind: "api" });
		expect((await data.getTask(project, own.id)).harnessPayment).toMatchObject({ kind: "api" });
	});

	it("refuses disabled, signed-out, sleeping and non-tmux launches", async () => {
		const { chatId } = await add();
		setOwnHarnessEnabled(false);
		await expect(add()).rejects.toThrow(/off/);
		await expect(harnessConversationHandlers.getHarnessConversation(request(chatId))).rejects.toThrow(/off/);
		setOwnHarnessEnabled(true);
		await expect(harnessChatHandlers.addHarnessChat({ taskId: task.id, projectId: project.id, accountId: "missing", configId: DEV3_MODE_ASK_CHANGES, handoff: false })).rejects.toThrow(/was removed/);
		await data.updateTask(project, task.id, { shuttingDown: true });
		await expect(add()).rejects.toThrow(/active/);
		await data.updateTask(project, task.id, { shuttingDown: false, hibernated: true });
		await expect(add()).rejects.toThrow(/active/);
		await data.updateTask(project, task.id, { hibernated: false, terminalBackend: "native" });
		await expect(add()).rejects.toThrow(/tmux/);
		expect((await stored()).harnessChats).toHaveLength(1);
	});
});

describe("Migrate to dev3", () => {
	it.each([
		[null, false, "dev3-never-ask"],
		["dev3-ask-changes|model=mock/x", false, "dev3-ask-changes|model=mock/x"],
		["dev3-never-ask|model=mock/x", true, "dev3-never-ask|model=mock/x"],
		["dev3-ask-changes|model=mock/x", true, "dev3-ask-changes|model=mock/x"],
		[null, true, "dev3-never-ask"],
	] as const)("resolves coordinator migration %s (foreign %s) under the task lock", async (configId, foreignCode, expected) => {
		const params = { projectId: project.id, taskId: task.id, handoff: true, migrate: true, configId: null };
		await expect(harnessChatHandlers.addHarnessChat(params)).rejects.toThrow(/mode/);
		await data.updateTask(project, task.id, { taskType: "coordinator", foreignCode });
		await expect(harnessChatHandlers.addHarnessChat({ ...params, migrate: false })).rejects.toThrow(/mode/);
		await expect(harnessChatHandlers.addHarnessChat({ ...params, configId: "invalid" })).rejects.toThrow(/mode/);
		const finish = deferHandoff();
		const { chatId } = await harnessChatHandlers.addHarnessChat({ ...params, configId });
		expect(await stored()).toMatchObject({ taskType: "coordinator", configId: "original", harnessChats: [{ id: chatId, configId: expected }] });
		expect((await stored()).harnessChats![0].foreignBypass).toBe(foreignCode && expected.startsWith("dev3-never-ask") ? true : undefined);
		finish({ state: "failed", error: "source" });
		await vi.waitFor(async () => expect((await stored()).harnessChats?.[0].promoteOnHandoff).toBeUndefined());
	});

	it("makes the chat primary only once its summary is ready, continues once, and keeps the terminal", async () => {
		const finish = deferHandoff();
		const [first, again] = await Promise.all([migrate(), migrate()]);
		expect(again).toEqual({ chatId: first.chatId, existing: true });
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

	it("keeps the terminal primary when the summary fails", async () => {
		const finish = deferHandoff();
		const { chatId } = await migrate();
		finish({ state: "failed", error: "source" });
		await vi.waitFor(async () => expect(chatHandoff(project, await stored(), key(chatId))?.state).toBe("failed"));
		await vi.waitFor(async () => expect((await stored()).harnessChats?.[0].promoteOnHandoff).toBeUndefined());
		expect((await stored()).primaryChatId).toBeUndefined();
		expect(readInboxLog(dir(chatId)).size).toBe(0);
	});

	it("lets a newer explicit choice win over a summary that lands later", async () => {
		const finish = deferHandoff();
		const { chatId } = await migrate();
		const other = await add();
		await promote(other.chatId);
		// Back to the terminal (any route): the primary matches the migration's origin again, yet the user chose since.
		await data.updateTask(project, task.id, { primaryChatId: null });
		finish({ state: "ready", summary: "Late summary." });
		await vi.waitFor(async () => expect(chatHandoff(project, await stored(), key(chatId))?.state).toBe("ready"));
		expect((await stored()).primaryChatId).toBeFalsy();
		expect(readInboxLog(dir(chatId)).size).toBe(0);
	});

	it("clears the mark of a migration interrupted by a restart, so it never promotes later", async () => {
		const deadOwner = 2 ** 22 + 1;
		await data.updateTask(project, task.id, {
			harnessChats: [{ id: "c1", configId: DEV3_MODE_ASK_CHANGES, accountId: "qa", accountLabel: "Sample", handoff: { state: "preparing", ownerPid: deadOwner }, promoteOnHandoff: { from: null } }],
		});
		await recoverAddedChats(project, await stored());
		const chat = (await stored()).harnessChats?.[0];
		expect(chat?.promoteOnHandoff).toBeUndefined();
		expect(chatHandoff(project, await stored(), key("c1"))).toEqual({ state: "failed", error: "interrupted" });
		expect((await stored()).primaryChatId).toBeUndefined();
	});

	it("refuses a migration without a handoff", async () => {
		await expect(harnessChatHandlers.addHarnessChat({ projectId: project.id, taskId: task.id, configId: DEV3_MODE_ASK_CHANGES, handoff: false, migrate: true })).rejects.toThrow(/continues/);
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

	it("only make main: the source keeps running", async () => {
		const finish = deferHandoff();
		const { chatId } = await handoffAdd({ asMain: true, handoffFromPaneId: "%1" });
		finish({ state: "ready", summary: "s" });
		await vi.waitFor(async () => expect((await stored()).primaryChatId).toBe(chatId));
		expect(closeHandoffSource).not.toHaveBeenCalled();
		expect(sourceExitTarget).not.toHaveBeenCalled();
	});

	it("only close of the current main agent makes the chat main", async () => {
		const finish = deferHandoff();
		const { chatId } = await handoffAdd({ closeSource: true, handoffFromPaneId: "%1" });
		expect((await stored()).harnessChats?.[0].promoteOnHandoff).toEqual({ from: null });
		finish({ state: "ready", summary: "s" });
		await vi.waitFor(() => expect(closeHandoffSource).toHaveBeenCalled());
		expect((await stored()).primaryChatId).toBe(chatId);
	});

	it("only close of an extra agent closes it and leaves the primary alone", async () => {
		const finish = deferHandoff();
		const { chatId } = await handoffAdd({ closeSource: true, handoffFromPaneId: "%4" });
		finish({ state: "ready", summary: "s" });
		await vi.waitFor(() => expect(closeHandoffSource).toHaveBeenCalledWith(expect.anything(), task.id, source("%4")));
		await settled(chatId);
		expect((await stored()).primaryChatId).toBeUndefined();
	});

	it("only close of the terminal's main pane while a chat is primary does not take the role", async () => {
		const first = await add();
		await promote(first.chatId);
		const finish = deferHandoff();
		const { chatId } = await handoffAdd({ closeSource: true, handoffFromPaneId: "%1" });
		finish({ state: "ready", summary: "s" });
		await vi.waitFor(() => expect(closeHandoffSource).toHaveBeenCalled());
		await settled(chatId);
		expect((await stored()).primaryChatId).toBe(first.chatId);
	});

	it("make main from a primary chat moves the role from that chat", async () => {
		const first = await add();
		await promote(first.chatId);
		const finish = deferHandoff();
		const { chatId } = await handoffAdd({ asMain: true });
		finish({ state: "ready", summary: "s" });
		await vi.waitFor(async () => expect((await stored()).primaryChatId).toBe(chatId));
	});

	it("neither choice changes nothing but the new chat", async () => {
		const finish = deferHandoff();
		const { chatId } = await handoffAdd({ handoffFromPaneId: "%1" });
		finish({ state: "ready", summary: "s" });
		await settled(chatId);
		expect((await stored()).primaryChatId).toBeUndefined();
		expect(closeHandoffSource).not.toHaveBeenCalled();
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

	it("a cancelled summary closes nothing", async () => {
		const finish = deferHandoff();
		const { chatId } = await handoffAdd({ asMain: true, closeSource: true, handoffFromPaneId: "%1" });
		cancelChatHandoff(key(chatId));
		finish({ state: "ready", summary: "s" });
		await settled(chatId);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect((await stored()).primaryChatId).toBeUndefined();
		expect(closeHandoffSource).not.toHaveBeenCalled();
	});

	it("a partial summary counts as success", async () => {
		vi.mocked(prepareHarnessHandoff).mockResolvedValueOnce({ state: "partial", summary: "s" } as never);
		const { chatId } = await handoffAdd({ asMain: true, closeSource: true, handoffFromPaneId: "%1" });
		await vi.waitFor(() => expect(closeHandoffSource).toHaveBeenCalled());
		expect((await stored()).primaryChatId).toBe(chatId);
	});

	it("an explicit choice made meanwhile wins over the promotion", async () => {
		const other = await add();
		const finish = deferHandoff();
		const { chatId } = await handoffAdd({ asMain: true, closeSource: true, handoffFromPaneId: "%4" });
		await promote(other.chatId);
		finish({ state: "ready", summary: "s" });
		await vi.waitFor(() => expect(closeHandoffSource).toHaveBeenCalled());
		await settled(chatId);
		expect((await stored()).primaryChatId).toBe(other.chatId);
	});

	it("a close that fails leaves the handoff ready and still continues", async () => {
		vi.mocked(closeHandoffSource).mockRejectedValueOnce(new Error("tmux gone"));
		vi.mocked(prepareHarnessHandoff).mockResolvedValueOnce({ state: "ready", summary: "s" } as never);
		const { chatId } = await handoffAdd({ closeSource: true, handoffFromPaneId: "%1" });
		await vi.waitFor(async () => expect(readInboxLog(dir(chatId)).size).toBe(1));
		expect((await stored()).harnessChats?.[0]).toMatchObject({ handoff: { state: "ready" } });
		expect((await stored()).harnessChats?.[0].continuationError).toBeUndefined();
		expect(pushCliToast).toHaveBeenCalledOnce();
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

	it("says nothing when the source was closed", async () => {
		vi.mocked(closeHandoffSource).mockResolvedValueOnce({ paneId: "%4", agent: "Codex" });
		vi.mocked(prepareHarnessHandoff).mockResolvedValueOnce({ state: "ready", summary: "s" } as never);
		const { chatId } = await handoffAdd({ closeSource: true, handoffFromPaneId: "%4", prompt: "go on" });
		await vi.waitFor(async () => expect(readInboxLog(dir(chatId)).size).toBe(1));
		expect(pushCliToast).not.toHaveBeenCalled();
	});

	it("refuses the choices without a handoff, and close without a source pane", async () => {
		const base = { projectId: project.id, taskId: task.id, configId: DEV3_MODE_ASK_CHANGES };
		await expect(harnessChatHandlers.addHarnessChat({ ...base, handoff: false, asMain: true })).rejects.toThrow();
		await expect(harnessChatHandlers.addHarnessChat({ ...base, handoff: false, closeSource: true })).rejects.toThrow();
		await expect(handoffAdd({ closeSource: true })).rejects.toThrow();
		expect((await stored()).harnessChats).toBeUndefined();
	});

	it("starts nothing when the source cannot be closed", async () => {
		vi.mocked(sourceExitTarget).mockRejectedValueOnce(new Error("no longer running"));
		await expect(handoffAdd({ closeSource: true, handoffFromPaneId: "%1" })).rejects.toThrow(/no longer running/);
		expect((await stored()).harnessChats).toBeUndefined();
		expect(prepareHarnessHandoff).not.toHaveBeenCalled();
	});

	it("a restart during the summary drops the promotion", async () => {
		deferHandoff();
		await handoffAdd({ asMain: true, closeSource: true, handoffFromPaneId: "%1" });
		const record = await stored();
		await data.updateTask(project, task.id, { harnessChats: record.harnessChats!.map((chat) => ({ ...chat, handoff: { state: "preparing" as const } })) });
		await recoverAddedChats(project, await stored());
		expect((await stored()).harnessChats?.[0].promoteOnHandoff).toBeUndefined();
		expect((await stored()).primaryChatId).toBeUndefined();
	});

	it("settles the summary and takes the role in one write, so no other choice slips between", async () => {
		const finish = deferHandoff();
		const { chatId } = await handoffAdd({ asMain: true });
		const write = data.updateTaskWith;
		const primaryOnceUnmarked: Array<string | null | undefined> = [];
		vi.spyOn(data, "updateTaskWith").mockImplementation((async (...args: Parameters<typeof write>) => {
			const out = await write(...args);
			const chat = out.task.harnessChats?.find((item) => item.id === chatId);
			if (chat && !chat.promoteOnHandoff) primaryOnceUnmarked.push(out.task.primaryChatId);
			return out;
		}) as never);
		finish({ state: "ready", summary: "s" });
		await vi.waitFor(() => expect(primaryOnceUnmarked.length).toBeGreaterThan(0));
		expect(primaryOnceUnmarked[0]).toBe(chatId);
	});

	it.each([["older", 0], ["newer", 1]] as const)("gives the role to the newest make-main chat when the %s summary ends first", async (_which, first) => {
		const finishOlder = deferHandoff();
		const older = await handoffAdd({ asMain: true });
		const finishNewer = deferHandoff();
		const newer = await handoffAdd({ asMain: true });
		const runs = [{ finish: finishOlder, id: older.chatId }, { finish: finishNewer, id: newer.chatId }];
		for (const run of [runs[first], runs[1 - first]]) {
			run.finish({ state: "ready", summary: "s" });
			await settled(run.id);
		}
		expect((await stored()).primaryChatId).toBe(newer.chatId);
	});

	it("keeps the pending promotion when giving the role back to the terminal is refused", async () => {
		const first = await add();
		await promote(first.chatId);
		deferHandoff();
		const { chatId } = await handoffAdd({ asMain: true });
		vi.mocked(setMainAgentPane).mockResolvedValueOnce({ outcome: "refused", message: "That agent has exited." });
		await expect(harnessChatHandlers.setPrimaryChat({ projectId: project.id, taskId: task.id, chatId: null })).rejects.toThrow("That agent has exited.");
		expect((await stored()).harnessChats?.find((chat) => chat.id === chatId)?.promoteOnHandoff).toEqual({ from: first.chatId });
	});

	it("does not answer a Migrate click with a pending make-main chat", async () => {
		deferHandoff();
		const added = await handoffAdd({ asMain: true });
		deferHandoff();
		const migrated = await migrate();
		expect(migrated).not.toHaveProperty("existing");
		expect(migrated.chatId).not.toBe(added.chatId);
		expect((await stored()).harnessChats?.map((chat) => chat.promoteOnHandoff)).toEqual([undefined, { from: null, migrate: true }]);
	});
});
