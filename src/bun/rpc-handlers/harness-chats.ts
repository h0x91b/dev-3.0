import { paymentNow } from "../../shared/harness-accounts";
import { randomUUID } from "node:crypto";
import { agentPromptMayHaveLanded } from "../../shared/agent-prompt-delivery";
import { coordinatorDev3Config } from "../../shared/coordinator-launch";
import { DEV3_AGENT_ID, foreignBypassFor, isDev3Variant, parseDev3ConfigId, savedDev3Config } from "../../shared/dev3-agent";
import { harnessConversationKey, type ChatHandoff, type HarnessChat } from "../../shared/harness-chats";
import { isHarnessThinkingLevel, type HarnessThinkingLevel } from "../../shared/harness-conversation";
import { mainPaneEntry } from "../../shared/main-pane-entry";
import { ACTIVE_STATUSES, isCoordinatorTask, type Project, type Task } from "../../shared/types";
import { agentPromptLedger } from "../agent-prompt-ledger";
import * as data from "../data";
import { chatHandoff, chatOf, saveHandoffSummary, updateChat } from "../harness-chat-store";
import { prepareHarnessHandoff } from "../harness-handoff";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { isPidAlive } from "../process-reaper";
import { loadSettingsSync, recordFavoriteUsages } from "../settings";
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
	/** Migrate to dev3: the chat becomes primary once its summary is ready, never before. */
	migrate?: boolean;
};

const preparing = new Map<string, AbortController>();
const CONTINUE = "You are now the primary agent for this task. Continue the work from its current state, following the user's latest instructions. The previous agent may still be working.";

function assertActive(project: Project, task: Task): void {
	if (!isOwnHarnessEnabled()) throw new Error("dev3 Agent is off");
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

/** The chat that is still summarizing toward primary: a second Migrate (another click, another window) gets it back. */
function pendingMigration(task: Task): HarnessChat | undefined {
	return task.harnessChats?.find((chat) => chat.promoteOnHandoff && chat.handoff?.state === "preparing");
}

/** Promote only while the primary is still the one the user migrated away from and the task can still take it. */
async function promoteMigratedChat(project: Project, taskId: string, chatId: string, from: string | null): Promise<Task | null> {
	const { task, result: promoted } = await data.updateTaskWith(project, taskId, (current) => {
		const ok = (current.primaryChatId ?? null) === from && current.harnessChats?.some((chat) => chat.id === chatId)
			&& !!current.worktreePath && ACTIVE_STATUSES.includes(current.status) && !current.hibernated && !current.shuttingDown;
		return ok ? { updates: { primaryChatId: chatId }, result: true } : { updates: {}, result: false };
	});
	if (!promoted) return null;
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	return task;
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
		// The mark is read from the record: an explicit Make primary meanwhile has already cleared it.
		let promotion: HarnessChat["promoteOnHandoff"];
		let fresh = await updateChat(project, key, (current) => {
			promotion = current.promoteOnHandoff;
			const { promoteOnHandoff: _settled, ...rest } = current;
			return { ...rest, handoff };
		});
		const ids = { projectId: project.id, taskId: key };
		getPushMessage()?.("harnessConversationEvent", { ...ids, runId: "", kind: "restarted" });
		if (signal.aborted || !isOwnHarnessEnabled()) return;
		if (promotion && handoff.state !== "failed") fresh = await promoteMigratedChat(project, task.id, chat.id, promotion.from) ?? fresh;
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
			await updateChat(project, key, (current) => {
				if (current.handoff?.state !== "preparing") return current;
				const { promoteOnHandoff: _interrupted, ...rest } = current;
				return { ...rest, handoff: { state: "failed", error: "interrupted" } };
			});
		}
		await (await import("../harness-turn-status")).recoverHarnessTask({ projectId: project.id, taskId: key });
	}
}

export function cancelChatHandoff(key: string): void {
	preparing.get(key)?.abort();
}

async function addHarnessChat(params: AddChat) {
	const project = await data.getProject(params.projectId);
	if (!isOwnHarnessEnabled()) throw new Error("dev3 Agent is off");
	if (params.thinkingLevel != null && !isHarnessThinkingLevel(params.thinkingLevel)) throw new Error("Unknown thinking level.");
	if (!params.handoff && (params.handoffFromPaneId || params.prompt)) throw new Error("Choose a conversation to hand off first.");
	if (params.migrate && !params.handoff) throw new Error("Migrating continues this task's conversation.");
	const account = await requireChatAccount(params.accountId);
	const id = randomUUID();
	const { task, result: existing } = await data.updateTaskWith(project, params.taskId, (current) => {
		assertActive(project, current);
		const configId = params.migrate && isCoordinatorTask(current)
			? coordinatorDev3Config(params.configId ?? (current.foreignCode ? savedDev3Config(loadSettingsSync()) : null))
			: params.configId;
		if (!configId || !parseDev3ConfigId(configId)) throw new Error("Select a dev3 mode.");
		const chat: HarnessChat = {
			id, configId, ...(foreignBypassFor(configId, current.foreignCode) ? { foreignBypass: true } : {}), accountId: account.id, accountLabel: account.label,
			harnessPayment: paymentNow(account.id, parseDev3ConfigId(configId)?.model?.provider, account.signIns),
			harnessThinkingLevel: params.thinkingLevel ?? null,
			...(params.handoff ? { handoff: { state: "preparing", ownerPid: process.pid, startedAt: new Date().toISOString() } } : {}),
		};
		if (!params.migrate) return { updates: { harnessChats: [...current.harnessChats ?? [], chat] }, result: null };
		if (current.primaryChatId) throw new Error("A dev3 chat is already primary.");
		const pending = pendingMigration(current);
		if (pending) return { updates: {}, result: pending.id };
		const marked: HarnessChat = { ...chat, promoteOnHandoff: { from: null } };
		return { updates: { harnessChats: [...current.harnessChats ?? [], marked] }, result: null };
	});
	if (existing) return { chatId: existing, existing: true };
	const chat = chatOf(task, id);
	void recordFavoriteUsages([{ agentId: DEV3_AGENT_ID, configId: chat.configId, harnessThinkingLevel: params.thinkingLevel }]);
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

function withoutPromotion(chat: HarnessChat): HarnessChat {
	if (!chat.promoteOnHandoff) return chat;
	const { promoteOnHandoff: _cleared, ...rest } = chat;
	return rest;
}

async function clearPendingPromotions(project: Project, taskId: string): Promise<void> {
	await data.updateTaskWith(project, taskId, (current) => current.harnessChats?.some((chat) => chat.promoteOnHandoff)
		? { updates: { harnessChats: current.harnessChats!.map(withoutPromotion) }, result: null }
		: { updates: {}, result: null });
}

async function setPrimaryChat(params: Ids & { chatId: string | null }): Promise<Task> {
	const { taskId, projectId, chatId } = params;
	const project = await data.getProject(projectId);
	return agentPromptLedger.run(taskId, async () => {
		if (chatId === null) {
			const owner = await data.getTask(project, taskId);
			assertActive(project, owner);
			if (!owner.primaryChatId) return owner;
			await clearPendingPromotions(project, taskId);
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
			// An explicit choice outranks any migration still summarizing.
			return {
				updates: { primaryChatId: chatId, harnessChats: current.harnessChats!.map((item) => withoutPromotion(item === chat ? { ...item, continuationError: undefined } : item)) },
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
