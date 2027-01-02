import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DEV3_AGENT_ID } from "../shared/dev3-agent";
import { harnessChatId, harnessConversationKey, harnessOwnerTaskId, type HarnessChat, type ChatHandoff } from "../shared/harness-chats";
import { harnessTaskDataDir } from "../shared/project-storage";
import type { Project, Task } from "../shared/types";
import { atomicWriteFile } from "./atomic-write";
import * as data from "./data";
import { isOwnHarnessEnabled } from "./harness-visibility";
import { DEV3_HOME } from "./paths";
import { liveStorage } from "./project-storage-live";
import { getPushMessage } from "./rpc-handlers/shared-pure";
import { OWN_AGENT_OFF } from "../shared/own-agent-name";

export function chatOf(task: Task, chatId: string): HarnessChat {
	const chat = task.harnessChats?.find((entry) => entry.id === chatId);
	if (!chat) throw new Error("This conversation does not belong to this task.");
	return chat;
}

/** A conversation key never goes to the task store, terminal, lifecycle or worker shell as a task id. */
export function conversationTask(task: Task, chatId: string): Task {
	if (!isOwnHarnessEnabled()) throw new Error(`${OWN_AGENT_OFF}`);
	const chat = chatOf(task, chatId);
	return {
		...task, id: harnessConversationKey(task.id, chat.id), agentId: DEV3_AGENT_ID,
		accountId: chat.accountId, accountLabel: chat.accountLabel, configId: chat.configId, foreignBypass: chat.foreignBypass,
		harnessThinkingLevel: chat.harnessThinkingLevel,
		harnessPayment: chat.harnessPayment,
		harnessSubscriptions: chat.harnessSubscriptions,
		harnessContextBudget: chat.harnessContextBudget,
		// Auto placed the task's first chat, not this one.
		accountPick: null,
		harnessSubagentRoles: chat.harnessSubagentRoles,
	};
}

export async function updateChat(project: Project, key: string, change: (chat: HarnessChat, task: Task) => HarnessChat): Promise<Task> {
	const id = harnessChatId(key);
	if (!id) throw new Error("Expected an added conversation");
	const { task, result: changed } = await data.updateTaskWith(project, harnessOwnerTaskId(key), (current) => {
		const prev = chatOf(current, id);
		const next = change(prev, current);
		if (prev === next) return { updates: {}, result: false };
		return { updates: { harnessChats: current.harnessChats!.map((chat) => chat === prev ? next : chat) }, result: true };
	});
	if (changed) getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	return task;
}

function summaryPath(project: Project, key: string): string {
	return join(harnessTaskDataDir(DEV3_HOME, liveStorage(project), key), "handoff.md");
}

export async function saveHandoffSummary(project: Project, key: string, text: string): Promise<void> {
	await mkdir(harnessTaskDataDir(DEV3_HOME, liveStorage(project), key), { recursive: true });
	await atomicWriteFile(summaryPath(project, key), text);
}

export function chatHandoff(project: Project, task: Task, key: string): (ChatHandoff & { summary?: string }) | undefined {
	const chatId = harnessChatId(key);
	const handoff = chatId ? chatOf(task, chatId).handoff : undefined;
	if (!handoff || handoff.state === "preparing" || handoff.state === "failed") return handoff;
	try {
		const summary = readFileSync(summaryPath(project, key), "utf8");
		if (summary.trim()) return { ...handoff, summary };
	} catch {
		// The board and conversation files can come from different backups.
	}
	return { state: "failed" as const, error: "missing" };
}
