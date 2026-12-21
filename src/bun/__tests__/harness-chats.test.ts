import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { harnessChatId, harnessConversationKey, harnessOwnerTaskId } from "../../shared/harness-chats";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { DEV3_MODE_ASK_CHANGES } from "../../shared/dev3-agent";
import type { Project, Task } from "../../shared/types";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../harness-handoff", () => ({ prepareHarnessHandoff: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null }));
vi.mock("../harness-turn-status", () => ({ applyHarnessTurnChange: vi.fn(async () => {}), reconcileHarnessTask: vi.fn(async () => {}), recoverHarnessTask: vi.fn(async () => {}) }));

import * as data from "../data";
import { DEV3_HOME } from "../paths";
import { readInboxLog } from "../harness/inbox";
import { prepareHarnessHandoff } from "../harness-handoff";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { harnessChatHandlers, recoverAddedChats } from "../rpc-handlers/harness-chats";
import { _setHarnessConversationDeps, enqueueHarnessPrompt, harnessConversationHandlers } from "../rpc-handlers/harness-conversation";
import { chatHandoff } from "../harness-chat-store";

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
		harnessAccounts: async () => ({ accounts: [{ id: "qa", label: "Sample", signedIn: true, email: null }], activeId: "qa" }),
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

	it("refuses terminal, invalid and foreign-code bypass writes and reports effective restrictions", async () => {
		const ids = { projectId: project.id, taskId: task.id };
		const mode = "dev3-never-ask";
		await expect(harnessConversationHandlers.setHarnessMode({ ...ids, mode })).rejects.toThrow(/Only a harness/);
		task = await data.addTask(project, "Native conversation", "in-progress", { agentId: "builtin-dev3", configId: "dev3-ask-changes|model=fake/one" });
		ids.taskId = task.id;
		await expect(harnessConversationHandlers.setHarnessMode({ ...ids, mode: "invalid" as never })).rejects.toThrow(/Unknown permission/);
		await harnessConversationHandlers.setHarnessMode({ ...ids, mode });
		expect((await stored()).configId).toBe("dev3-never-ask|model=fake/one");
		await data.updateTask(project, task.id, { foreignCode: true });
		await expect(harnessConversationHandlers.setHarnessMode({ ...ids, mode })).rejects.toThrow(/Foreign code/);
		expect((await harnessConversationHandlers.getHarnessConversation(ids)).composer).toMatchObject({ mode: DEV3_MODE_ASK_CHANGES, modeLocked: true });
	});

	it("switches one chat's account, keeping the other chats and the terminal on theirs, and reads it back after a reload", async () => {
		_setHarnessConversationDeps({
			harnessAccounts: async () => ({ accounts: [{ id: "qa", label: "Sample", signedIn: true, email: null }, { id: "qb", label: "Second", signedIn: true, email: null }], activeId: "qa" }),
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

	it("refuses disabled, signed-out, sleeping and non-tmux launches", async () => {
		const { chatId } = await add();
		setOwnHarnessEnabled(false);
		await expect(add()).rejects.toThrow(/off/);
		await expect(harnessConversationHandlers.getHarnessConversation(request(chatId))).rejects.toThrow(/off/);
		setOwnHarnessEnabled(true);
		await expect(harnessChatHandlers.addHarnessChat({ taskId: task.id, projectId: project.id, accountId: "missing", configId: DEV3_MODE_ASK_CHANGES, handoff: false })).rejects.toThrow(/Sign in/);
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
		["dev3-never-ask|model=mock/x", true, "dev3-ask-changes|model=mock/x"],
	] as const)("resolves coordinator migration %s (foreign %s) under the task lock", async (configId, foreignCode, expected) => {
		const params = { projectId: project.id, taskId: task.id, handoff: true, migrate: true, configId: null };
		await expect(harnessChatHandlers.addHarnessChat(params)).rejects.toThrow(/mode/);
		await data.updateTask(project, task.id, { taskType: "coordinator", foreignCode });
		await expect(harnessChatHandlers.addHarnessChat({ ...params, migrate: false })).rejects.toThrow(/mode/);
		await expect(harnessChatHandlers.addHarnessChat({ ...params, configId: "invalid" })).rejects.toThrow(/mode/);
		const finish = deferHandoff();
		const { chatId } = await harnessChatHandlers.addHarnessChat({ ...params, configId });
		expect(await stored()).toMatchObject({ taskType: "coordinator", configId: "original", harnessChats: [{ id: chatId, configId: expected }] });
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
