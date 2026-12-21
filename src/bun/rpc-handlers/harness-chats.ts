import { randomUUID } from "node:crypto";
import { agentPromptMayHaveLanded } from "../../shared/agent-prompt-delivery";
import { isDev3Variant, parseDev3ConfigId } from "../../shared/dev3-agent";
import { harnessConversationKey, type ChatHandoff, type HarnessChat } from "../../shared/harness-chats";
import { isHarnessThinkingLevel, type HarnessThinkingLevel } from "../../shared/harness-conversation";
import { mainPaneEntry } from "../../shared/main-pane-entry";
import { ACTIVE_STATUSES, type Project, type Task } from "../../shared/types";
import { agentPromptLedger } from "../agent-prompt-ledger";
import * as data from "../data";
import { chatHandoff, chatOf, saveHandoffSummary, updateChat } from "../harness-chat-store";
import { prepareHarnessHandoff } from "../harness-handoff";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { isPidAlive } from "../process-reaper";
import { taskTerminalBackendIdentity } from "../task-terminal-backend";
import { assertTaskWorkspacePresent } from "../task-workspace-guard";
import { drainHarnessInbox, enqueueHarnessPrompt, requireChatAccount } from "./harness-conversation";
import { getPushMessage, log } from "./shared-pure";

type Ids = { projectId: string; taskId: string };
type AddChat = Ids & {
	configId: string | null;
	accountId?: string | null;
	thinkingLevel?: HarnessThinkingLevel | null;
	handoff: boolean;
	handoffFromPaneId?: string;
	prompt?: string;
};

const preparing = new Map<string, AbortController>();
const CONTINUE = "You are now the primary agent for this task. Continue the work from its current state, following the user's latest instructions. The previous agent may still be working.";

function assertActive(project: Project, task: Task): void {
	if (!isOwnHarnessEnabled()) throw new Error("The own harness is off");
	if (isDev3Variant(task) || taskTerminalBackendIdentity(task) !== "tmux") throw new Error("Adding a chat requires a tmux task.");
	if (!task.worktreePath || !ACTIVE_STATUSES.includes(task.status) || task.hibernated || task.preparing || task.shuttingDown || task.runtimeState?.runtime === "tearing-down") {
		throw new Error("This task has no active worktree.");
	}
	assertTaskWorkspacePresent(project, task.worktreePath, task);
}

async function continueChat(project: Project, task: Task, chat: HarnessChat, instruction?: string): Promise<void> {
	const key = harnessConversationKey(task.id, chat.id);
	try {
		if (chatHandoff(project, task, key)?.state === "failed") throw new Error("The summary is unavailable.");
		const prompt = instruction || CONTINUE;
		await enqueueHarnessPrompt(task, prompt, {
			chatId: chat.id,
			...(instruction ? {} : { origin: { kind: "agent-message", from: { kind: "external", id: "dev3", label: "dev3" }, body: prompt } }),
		});
	} catch {
		await updateChat(project, key, (current) => ({ ...current, continuationError: "unavailable" }));
	}
}

async function finishHandoff(project: Project, task: Task, chat: HarnessChat, params: AddChat, signal: AbortSignal) {
	const key = harnessConversationKey(task.id, chat.id);
	const result = await prepareHarnessHandoff(project, task, chat, params.handoffFromPaneId, signal);
	let handoff: ChatHandoff = { state: result.state };
	if (result.state === "failed") handoff = result;
	else {
		try {
			await saveHandoffSummary(project, key, result.summary);
		} catch {
			handoff = { state: "failed", error: "storage" };
		}
	}
	await agentPromptLedger.run(task.id, async () => {
		if (signal.aborted) handoff = { state: "failed", error: "cancelled" };
		const fresh = await updateChat(project, key, (current) => ({ ...current, handoff }));
		const ids = { projectId: project.id, taskId: key };
		getPushMessage()?.("harnessConversationEvent", { ...ids, runId: "", kind: "restarted" });
		if (signal.aborted || !isOwnHarnessEnabled()) return;
		const instruction = params.prompt?.trim();
		const shouldContinue = !!instruction || fresh.primaryChatId === chat.id;
		if (shouldContinue) {
			await continueChat(project, fresh, chat, instruction);
		}
		if (!shouldContinue || handoff.state === "failed") {
			await drainHarnessInbox(ids);
		}
	});
}

/** Boot can find a summary cut short before the conversation's first run. Never replay it on a second host. */
export async function recoverAddedChats(project: Project, task: Task): Promise<void> {
	if (!isOwnHarnessEnabled()) return;
	for (const chat of task.harnessChats ?? []) {
		const key = harnessConversationKey(task.id, chat.id);
		if (chat.handoff?.state === "preparing") {
			if (chat.handoff.ownerPid && isPidAlive(chat.handoff.ownerPid)) continue;
			await updateChat(project, key, (current) => current.handoff?.state === "preparing"
				? { ...current, handoff: { state: "failed", error: "interrupted" } } : current);
		}
		await (await import("../harness-turn-status")).recoverHarnessTask({ projectId: project.id, taskId: key });
	}
}

export function cancelChatHandoff(key: string): void {
	preparing.get(key)?.abort();
}

async function addHarnessChat(params: AddChat) {
	const project = await data.getProject(params.projectId);
	if (!isOwnHarnessEnabled()) throw new Error("The own harness is off");
	if (!params.configId || !parseDev3ConfigId(params.configId)) throw new Error("Select a dev3 mode.");
	if (params.thinkingLevel != null && !isHarnessThinkingLevel(params.thinkingLevel)) throw new Error("Unknown thinking level.");
	if (!params.handoff && (params.handoffFromPaneId || params.prompt)) throw new Error("Choose a conversation to hand off first.");
	const account = await requireChatAccount(params.accountId);
	const chat: HarnessChat = {
		id: randomUUID(), configId: params.configId, accountId: account.id, accountLabel: account.label,
		harnessThinkingLevel: params.thinkingLevel ?? null,
		...(params.handoff ? { handoff: { state: "preparing", ownerPid: process.pid } } : {}),
	};
	const { task } = await data.updateTaskWith(project, params.taskId, (current) => {
		assertActive(project, current);
		return { updates: { harnessChats: [...current.harnessChats ?? [], chat] }, result: null };
	});
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	if (params.handoff) {
		const key = harnessConversationKey(task.id, chat.id);
		const controller = new AbortController();
		preparing.set(key, controller);
		void finishHandoff(project, task, chat, params, controller.signal)
			.catch((error) => log.warn("Could not finish chat handoff", { error: String(error) }))
			.finally(() => preparing.delete(key));
	}
	return { chatId: chat.id };
}

async function setPrimaryChat(params: Ids & { chatId: string | null }): Promise<Task> {
	const { taskId, projectId, chatId } = params;
	const project = await data.getProject(projectId);
	return agentPromptLedger.run(taskId, async () => {
		if (chatId === null) {
			const owner = await data.getTask(project, taskId);
			assertActive(project, owner);
			if (!owner.primaryChatId) return owner;
			const paneId = mainPaneEntry(owner.sessionState?.panes ?? [])?.paneId;
			if (!paneId) throw new Error("There is no terminal agent to promote.");
			const { setMainAgentPane } = await import("../main-agent");
			const result = await setMainAgentPane(project, owner, paneId);
			if (result.outcome !== "made-main") throw new Error(result.outcome === "refused" ? result.message : "Promotion declined.");
			const updated = await data.getTask(project, taskId);
			if (!result.already) {
				const { deliverAgentPrompt } = await import("../agent-prompt-delivery");
				const delivery = await deliverAgentPrompt(updated, CONTINUE, { kind: "agent" }, { hold: true });
				if (!agentPromptMayHaveLanded(delivery)) throw new Error("The terminal is primary but continuation could not be delivered.");
			}
			return updated;
		}
		const { task, result: changed } = await data.updateTaskWith(project, taskId, (current) => {
			assertActive(project, current);
			const chat = chatOf(current, chatId);
			if (current.primaryChatId === chatId) return { updates: {}, result: false };
			return {
				updates: { primaryChatId: chatId, harnessChats: current.harnessChats!.map((item) => item === chat ? { ...item, continuationError: undefined } : item) },
				result: true,
			};
		});
		if (!changed) return task;
		getPushMessage()?.("taskUpdated", { projectId, task });
		const chat = chatOf(task, chatId);
		// The summary publisher and promotion use the same task queue. Exactly one sees the other already complete.
		if (chat.handoff?.state === "preparing") return task;
		await continueChat(project, task, chat);
		return data.getTask(project, taskId);
	});
}

export const harnessChatHandlers = {
	addHarnessChat,
	setPrimaryChat,
	async stopFormerPrimary({ projectId, taskId, paneId }: Ids & { paneId: string }) {
		const { stopFormerPrimary } = await import("../stop-former-primary");
		await stopFormerPrimary(projectId, taskId, paneId);
	},
};
