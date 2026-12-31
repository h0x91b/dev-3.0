import { recordAgentLaunch } from "../work-events";
import { paymentNow, providerFamily } from "../../shared/harness-accounts";
import { AUTO_ACCOUNT_ID } from "../../shared/agent-accounts";
import type { TaskSubscriptions } from "../../shared/provider-subscriptions";
import { subscriptionsAtStart } from "../harness/provider-defaults";
import { randomUUID } from "node:crypto";
import { agentPromptMayHaveLanded } from "../../shared/agent-prompt-delivery";
import { coordinatorDev3Config } from "../../shared/coordinator-launch";
import { DEV3_AGENT_ID, foreignBypassFor, isDev3Variant, parseDev3ConfigId } from "../../shared/dev3-agent";
import { clearedPromotions, harnessConversationKey, pendingMigration, taskSubscriptions, withoutChat, withoutPromotion, type ChatHandoff, type HarnessChat } from "../../shared/harness-chats";
import { isHarnessThinkingLevel, type HarnessThinkingLevel } from "../../shared/harness-conversation";
import { mainPaneEntry } from "../../shared/main-pane-entry";
import { ACTIVE_STATUSES, getTaskTitle, isCoordinatorTask, type Project, type Task } from "../../shared/types";
import { agentPromptLedger } from "../agent-prompt-ledger";
import * as data from "../data";
import { closeHandoffSource, handoffSourceEntry, sourceExitTarget, type SourceExitTarget } from "../handoff-takeover";
import { type RoutedVariant, withRoutedDev3Launch } from "../dev3-launch-accounts";
import { chatHandoff, chatOf, saveHandoffSummary, updateChat } from "../harness-chat-store";
import { prepareHarnessHandoff } from "../harness-handoff";
import { primaryChat } from "../harness-sender";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { isPidAlive } from "../process-reaper";
import { loadSettingsSync, recordFavoriteUsages } from "../settings";
import { taskTerminalBackendIdentity } from "../task-terminal-backend";
import { assertTaskWorkspacePresent } from "../task-workspace-guard";
import { closeHarnessConversation, drainHarnessInbox, enqueueHarnessPrompt, harnessChatHoldsWork, requireChatAccount, stopHarnessTaskTurn, wakeHarnessTask } from "./harness-conversation";
import { pushCliToast } from "./shared";
import { getPushMessage, log } from "./shared-pure";
import { OWN_AGENT_OFF } from "../../shared/own-agent-name";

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
	/** With `handoff`: the chat takes the main role once its summary is ready. */
	asMain?: boolean;
	/** With `handoffFromPaneId`: that agent quits after its turn once the summary is ready. */
	closeSource?: boolean;
};

const preparing = new Map<string, AbortController>();
const CONTINUE = "You are now the primary agent for this task. Continue the work from its current state, following the user's latest instructions. The previous agent may still be working.";

function assertActive(project: Project, task: Task): void {
	if (!isOwnHarnessEnabled()) throw new Error(`${OWN_AGENT_OFF}`);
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

/**
 * Store the finished summary and, in the same write, hand the chat the role it asked for: only while the primary is
 * still the one the user chose it over and the task can still take it. A newer choice has already dropped the mark.
 */
async function settleHandoff(project: Project, taskId: string, chatId: string, handoff: ChatHandoff, mayPromote: boolean): Promise<Task> {
	const { task } = await data.updateTaskWith(project, taskId, (current) => {
		const chat = chatOf(current, chatId);
		const mark = chat.promoteOnHandoff;
		const promote = mayPromote && !!mark && handoff.state !== "failed" && (current.primaryChatId ?? null) === mark.from
			&& !!current.worktreePath && ACTIVE_STATUSES.includes(current.status) && !current.hibernated && !current.shuttingDown;
		return {
			updates: {
				harnessChats: current.harnessChats!.map((item) => item === chat ? { ...withoutPromotion(chat), handoff } : item),
				...(promote ? { primaryChatId: chatId } : {}),
			},
			result: null,
		};
	});
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	return task;
}

/** The close the user asked for did not happen: say so, as the dialog does for a terminal successor. */
function announceSourceNotClosed(project: Project, task: Task): void {
	pushCliToast({
		taskId: task.id, projectId: project.id, level: "info",
		messageKey: "spawnAgent.sourceNotClosed", message: "dev3 did not close the agent you handed off from. It may still be running.",
		taskSeq: task.seq, taskTitle: getTaskTitle(task), projectName: project.name,
	});
}

async function finishHandoff(project: Project, task: Task, chat: HarnessChat, params: AddChat, signal: AbortSignal, closeTarget: SourceExitTarget | null) {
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
		// Closed meanwhile: there is no chat to give the summary to.
		if (!(await data.getTask(project, task.id)).harnessChats?.some(({ id }) => id === chat.id)) return;
		if (signal.aborted) handoff = { state: "failed", error: "cancelled" };
		const fresh = await settleHandoff(project, task.id, chat.id, handoff, !signal.aborted && isOwnHarnessEnabled());
		const ids = { projectId: project.id, taskId: key };
		getPushMessage()?.("harnessConversationEvent", { ...ids, runId: "", kind: "restarted" });
		if (signal.aborted || !isOwnHarnessEnabled()) return;
		if (handoff.state !== "failed") recordAgentLaunch(DEV3_AGENT_ID, "person");
		if (closeTarget && handoff.state !== "failed") {
			const closing = await closeHandoffSource(project, task.id, closeTarget)
				.catch((error) => { log.warn("Could not close the handoff source", { error: String(error) }); return null; });
			if (!closing) announceSourceNotClosed(project, fresh);
		}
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
				return { ...withoutPromotion(current), handoff: { state: "failed", error: "interrupted" } };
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
	if (!isOwnHarnessEnabled()) throw new Error(`${OWN_AGENT_OFF}`);
	if (params.thinkingLevel != null && !isHarnessThinkingLevel(params.thinkingLevel)) throw new Error("Unknown thinking level.");
	if (!params.handoff && (params.handoffFromPaneId || params.prompt)) throw new Error("Choose a conversation to hand off first.");
	if (params.migrate && !params.handoff) throw new Error("Migrating continues this task's conversation.");
	if ((params.asMain || params.closeSource) && !params.handoff) throw new Error("Choose a conversation to hand off first.");
	if (params.closeSource && !params.handoffFromPaneId) throw new Error("Choose the agent to close. Nothing was started.");
	const variant = { agentId: DEV3_AGENT_ID, configId: params.configId, accountId: params.accountId, harnessThinkingLevel: params.thinkingLevel ?? null };
	// One more chat does the same work, so it starts on what the task uses now, not on settings changed since.
	const kept = taskSubscriptions(await data.getTask(project, params.taskId)) ?? null;
	const model = parseDev3ConfigId(params.configId)?.model;
	const own = params.accountId == null && model ? kept?.[providerFamily(model.provider)] : undefined;
	if (own?.accountId) {
		const routed: RoutedVariant = { ...variant, accountId: own.accountId, harnessPayment: { accountId: own.accountId, provider: model!.provider, kind: own.mode === "key" ? "api" : "subscription", at: new Date().toISOString() } };
		return startHarnessChat(params, project, routed, kept);
	}
	return withRoutedDev3Launch([own ? { ...variant, accountId: AUTO_ACCOUNT_ID } : variant], { projectId: project.id }, ([routed]) => startHarnessChat(params, project, routed, kept));
}

/** The chat itself, on a settled account; none yet when it waits for a model or a subscription. `kept`: what the task uses per provider now. */
async function startHarnessChat(params: AddChat, project: Project, routed: RoutedVariant, kept: TaskSubscriptions | null) {
	const account = routed.accountId ? await requireChatAccount(routed.accountId) : null;
	const id = randomUUID();
	// Bound before the chat is stored, so an unclosable source starts nothing. Memory only: a restart drops it.
	let closeTarget: SourceExitTarget | null = null;
	if (params.closeSource) {
		const owner = await data.getTask(project, params.taskId);
		assertActive(project, owner);
		closeTarget = await sourceExitTarget(owner, handoffSourceEntry(owner.sessionState?.panes ?? [], params.handoffFromPaneId!));
	}
	const { task, result: existing } = await data.updateTaskWith(project, params.taskId, (current) => {
		assertActive(project, current);
		const configId = params.migrate && isCoordinatorTask(current)
			? coordinatorDev3Config(routed.configId, loadSettingsSync(), current.foreignCode)
			: routed.configId;
		if (!configId || !parseDev3ConfigId(configId)) throw new Error("Select a dev3 mode.");
		const payment = account && (routed.harnessPayment ?? paymentNow(account.id, parseDev3ConfigId(configId)?.model?.provider, account.signIns));
		const chosen = { configId, accountId: account?.id ?? null, accountLabel: account?.label ?? null, accountPick: routed.accountPick, harnessPayment: payment };
		const started = subscriptionsAtStart(chosen, { early: true });
		const family = providerFamily(parseDev3ConfigId(configId)?.model?.provider ?? "");
		const chat: HarnessChat = {
			id, configId, ...(foreignBypassFor(configId, current.foreignCode) ? { foreignBypass: true } : {}), accountId: chosen.accountId, accountLabel: chosen.accountLabel,
			harnessPayment: payment,
			harnessSubscriptions: kept && started ? { ...kept, ...(params.accountId != null && started[family] ? { [family]: started[family] } : kept[family]?.mode === "auto" && started[family]?.accountId ? { [family]: { ...kept[family], accountId: started[family].accountId, label: started[family].label } } : {}) } : started,
			harnessThinkingLevel: params.thinkingLevel ?? null,
			...(params.handoff ? { handoff: { state: "preparing", ownerPid: process.pid, startedAt: new Date().toISOString() } } : {}),
		};
		if (params.migrate) {
			if (current.primaryChatId) throw new Error("A dev3 chat is already primary.");
			const pending = pendingMigration(current);
			if (pending) return { updates: {}, result: pending.id };
		}
		// Closing the main agent hands its role to the chat, or the task would have no main agent.
		const takesMain = params.migrate || params.asMain
			|| (!!closeTarget && !primaryChat(current) && mainPaneEntry(current.sessionState?.panes ?? [])?.paneId === closeTarget.paneId);
		if (!takesMain) return { updates: { harnessChats: [...current.harnessChats ?? [], chat] }, result: null };
		const added: HarnessChat = { ...chat, promoteOnHandoff: { from: current.primaryChatId ?? null, ...(params.migrate ? { migrate: true as const } : {}) } };
		// The newest choice wins: no chat picked earlier may take the role when its summary ends.
		const others = clearedPromotions(current)?.harnessChats ?? current.harnessChats ?? [];
		return { updates: { harnessChats: [...others, added] }, result: null };
	});
	if (existing) return { chatId: existing, existing: true };
	const chat = chatOf(task, id);
	if (!params.handoff) recordAgentLaunch(DEV3_AGENT_ID, "person");
	void recordFavoriteUsages([{ agentId: DEV3_AGENT_ID, configId: chat.configId, harnessThinkingLevel: params.thinkingLevel, accountId: params.accountId }]);
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	if (params.handoff) {
		const key = harnessConversationKey(task.id, chat.id);
		const controller = new AbortController();
		preparing.set(key, controller);
		void finishHandoff(project, task, chat, params, controller.signal, closeTarget)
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

const PRIMARY_STAYS = "This chat is the task's primary agent. Make another agent primary first, then close it.";

/**
 * Close an added chat's tab: what it runs ends and the task forgets the chat, so every reader of `harnessChats`, in any
 * dev3 version, stops seeing it. Its conversation stays in the task's folder until the task itself is deleted.
 */
async function closeHarnessChat({ projectId, taskId, chatId, force }: Ids & { chatId: string; force?: boolean }): Promise<{ closed: true; task: Task } | { closed: false }> {
	if (!isOwnHarnessEnabled()) throw new Error(`${OWN_AGENT_OFF}`);
	const project = await data.getProject(projectId);
	const owner = await data.getTask(project, taskId);
	const chat = owner.harnessChats?.find((entry) => entry.id === chatId);
	// Another window closed it first.
	if (!chat) return { closed: true, task: owner };
	if (owner.primaryChatId === chatId) throw new Error(PRIMARY_STAYS);
	const key = harnessConversationKey(taskId, chatId);
	const ids = { projectId, taskId: key };
	const summarizing = chat.handoff?.state === "preparing" ? chat.handoff.ownerPid : undefined;
	if (summarizing && summarizing !== process.pid && isPidAlive(summarizing)) throw new Error("Another dev3 is still preparing this chat: close it there.");
	if (!force && (preparing.has(key) || await harnessChatHoldsWork(ids))) return { closed: false };
	cancelChatHandoff(key);
	await closeHarnessConversation(ids);
	let closed: Task;
	try {
		({ task: closed } = await data.updateTaskWith(project, taskId, (current) => {
			// It may have been made primary while its turn was stopping.
			if (current.primaryChatId === chatId) throw new Error(PRIMARY_STAYS);
			const watches = current.prWatches?.filter((watch) => watch.chatId !== chatId);
			return {
				updates: {
					harnessChats: withoutChat(current.harnessChats ?? [], chatId),
					...(watches && watches.length !== current.prWatches!.length ? { prWatches: watches } : {}),
				},
				result: null,
			};
		}));
	} catch (error) {
		wakeHarnessTask(ids);
		throw error;
	}
	getPushMessage()?.("taskUpdated", { projectId, task: closed });
	// A message sent while it was closing may have started a turn just before the chat was gone.
	await stopHarnessTaskTurn(key);
	return { closed: true, task: closed };
}

export const harnessChatHandlers = {
	addHarnessChat,
	closeHarnessChat,
	setPrimaryChat,
	async stopFormerPrimary({ projectId, taskId, paneId }: Ids & { paneId: string }) {
		const { stopFormerPrimary } = await import("../stop-former-primary");
		await stopFormerPrimary(projectId, taskId, paneId);
	},
};
