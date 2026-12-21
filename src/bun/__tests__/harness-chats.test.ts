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

import * as data from "../data";
import { DEV3_HOME } from "../paths";
import { readInboxLog } from "../harness/inbox";
import { prepareHarnessHandoff } from "../harness-handoff";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { harnessChatHandlers } from "../rpc-handlers/harness-chats";
import { _setHarnessConversationDeps, enqueueHarnessPrompt, harnessConversationHandlers } from "../rpc-handlers/harness-conversation";
import { chatHandoff } from "../harness-chat-store";

let task: Task;
let project: Project;
const add = (handoff = false) => harnessChatHandlers.addHarnessChat({ projectId: project.id, taskId: task.id, configId: DEV3_MODE_ASK_CHANGES, handoff });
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
