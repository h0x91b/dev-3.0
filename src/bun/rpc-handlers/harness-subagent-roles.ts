/** Who does the work of a dev3 chat's subagents: the user's choices, and the sheet that asks for a missing one. */
import {
	defaultRoleChoice,
	followsChat,
	type HarnessSubagentRole,
	isSubagentRole,
	parseRoleChoices,
	parseRolePick,
	roleChoice,
	type RouteProblem,
	type SubagentRoleSelection,
	type SubagentRoleScope,
	type SubagentRoleView,
	type SubagentSetupAnswer,
	type SubagentSetupItem,
	type SubagentSetupProblem,
	withRoleChoice,
} from "../../shared/harness-subagent-roles";
import { paymentOf, providerFamily } from "../../shared/harness-accounts";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { harnessAccountOut, noteHarnessAccountRefused, releaseHarnessAutoReservation } from "../harness/auto-account";
import { harnessKeyPrint } from "../harness/accounts";
import { readChatImages } from "../harness/chat-images";
import { harnessSessionId, latestRun, readLedger } from "../harness/ledger";
import { runLockLive } from "../harness/lock";
import { KIND_INSTRUCTIONS_MAX, normalizeInstructions } from "../../shared/harness-subagent-kinds";
import { readRoleInstructions, saveRoleInstructions, readSharedRoles, readSubagentAccounts, saveSharedRoles, saveSubagentAccounts } from "../harness/subagent-role-store";
import { RolePickError, type RoutedChat, SubagentRouting } from "../harness/subagent-routing";
import type { SubagentRoutes } from "../harness/subagent-desk";
import { setupReason } from "../harness/board";
import type { SetupAsk } from "../harness/conversation";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { DEV3_HOME } from "../paths";
import { chatComposer, chatSubscriptions, harnessTask, roleAccounts, roleModels, roleWorker, saveChatRoles } from "./harness-conversation";
import { getPushMessage } from "./shared";
import { OWN_AGENT_OFF } from "../../shared/own-agent-name";

type ChatIds = { projectId: string; taskId: string };

export const subagentRouting = new SubagentRouting({
	accounts: roleAccounts,
	models: roleModels,
	worker: roleWorker,
	shared: () => readSharedRoles(),
	saveShared: async (change) => {
		await saveSharedRoles(change);
		getPushMessage()?.("harnessSubagentRolesChanged", { taskId: null });
	},
	chosenAccounts: () => readSubagentAccounts(),
	saveAccounts: async (change) => {
		await saveSubagentAccounts(change);
		getPushMessage()?.("harnessSubagentRolesChanged", { taskId: null });
	},
	limits: {
		out: harnessAccountOut,
		noteRefused: noteHarnessAccountRefused,
		release: releaseHarnessAutoReservation,
	},
});

/** What a chat's own turns need to start subagents (`ConversationDeps.subagentRoutes`). */
export const subagentRoutesOf = (ids: ChatIds, extensionSet: string, asked: (asks: SetupAsk[]) => void): Omit<SubagentRoutes, "contextLimits"> => {
	const chat = routedChat(ids, asked);
	return {
		named: (call) => subagentRouting.named(chat, call),
		prepare: (spawn, signal, asks) => subagentRouting.prepare(chat, spawn, signal, asks),
		open: async (route, role, own) => {
			const { accountId } = route.payment === "subscription" ? await chatSubscriptions.entry(ids, route.model.provider) : route;
			return accountId && accountId !== route.accountId ? { ok: false, code: "moved" } : subagentRouting.open(route, role, extensionSet, ids.taskId, own, chat.helpersPaid);
		},
		spent: (route) => subagentRouting.spent(route),
		check: (route, role) => subagentRouting.check(route, role),
		failed: (route, end) => subagentRouting.failed(route, end),
	};
};

export function routedChat(ids: ChatIds, asked: (asks: SetupAsk[]) => void = () => {}): RoutedChat {
	return {
		id: ids.taskId,
		projectId: ids.projectId,
		take: (request, reserveAs) => chatSubscriptions.take(ids, request, reserveAs),
		bind: async (provider, { accountId, label, keeps }) => chatSubscriptions.bind(ids, provider, keeps ? await chatSubscriptions.entry(ids, provider) : { mode: "picked", accountId, label }),
		helpersPaid: async (provider, accountId) => {
			const { mode, accountId: kept, helpers } = await chatSubscriptions.entry(ids, provider);
			return mode === "key" && kept === accountId && !!helpers && helpers === harnessKeyPrint(accountId, providerFamily(provider));
		},
		runsOn: async () => {
			const { project, task } = await harnessTask(ids);
			const dir = harnessTaskDataDir(DEV3_HOME, project, ids.taskId);
			const run = latestRun(readLedger(dir));
			if (!run?.start.route) return null;
			const ran = { accountId: run.start.route.accountId, provider: run.start.route.model?.provider, payment: run.start.payment };
			// One cut short by a crash has no end, and runs no more.
			if (!run.end && runLockLive(dir)) return ran;
			const { account, choice } = await chatComposer(project, task);
			if (!account) return ran;
			const same = account.id === ran.accountId;
			// The composer names no model when the account's list decides its default. Another account has moved without it.
			const provider = (choice?.model ?? (same && choice ? (await roleModels(account.id)).find((each) => each.isDefault) : undefined))?.provider;
			if (same && !provider) return ran;
			return { accountId: account.id, provider, payment: (provider && paymentOf(account.signIns, provider)) || undefined };
		},
		choices: async () => parseRoleChoices((await harnessTask(ids)).task.harnessSubagentRoles),
		saveChoices: async (change) => {
			await saveChatRoles(ids, (current) => ({ ...current, ...change }));
			getPushMessage()?.("harnessSubagentRolesChanged", { taskId: ids.taskId });
		},
		images: async (refs) => {
			const { project } = await harnessTask(ids);
			const dir = harnessTaskDataDir(DEV3_HOME, project, ids.taskId);
			return readChatImages(dir, harnessSessionId(ids.taskId, readLedger(dir)), refs);
		},
		setupChanged: (items) => {
			getPushMessage()?.("harnessSubagentSetupChanged", { taskId: ids.taskId, items });
			asked(items.map((item) => ({ key: item.key, reason: setupReason(item) })));
		},
	};
}

function assertEnabled(): void {
	if (!isOwnHarnessEnabled()) throw new Error(`${OWN_AGENT_OFF}`);
}

function chatIds(params: Partial<ChatIds>): ChatIds | null {
	return typeof params.projectId === "string" && typeof params.taskId === "string" ? { projectId: params.projectId, taskId: params.taskId } : null;
}

const isScope = (value: unknown): value is SubagentRoleScope => value === "shared" || value === "chat";

async function settingsOf(ids: ChatIds | null): Promise<SubagentRoleView> {
	const settings = await subagentRouting.settings(ids ? routedChat(ids) : { choices: async () => ({}) });
	if (ids) return { ...settings, chatKeys: await keysForHelpers(ids) };
	return { ...settings, instructions: readRoleInstructions() };
}

/** The keys this one chat's subagents pay by unasked, as it started on them. */
async function keysForHelpers(ids: ChatIds): Promise<SubagentRoleView["chatKeys"]> {
	const kept = (await harnessTask(ids)).task.harnessSubscriptions ?? {};
	return Object.entries(kept).flatMap(([provider, { mode, accountId, label = "", helpers }]) => (mode === "key" && accountId && helpers === harnessKeyPrint(accountId, provider) && helpers ? [{ provider, accountId, label }] : []));
}

export const harnessSubagentRoleHandlers = {
	async getHarnessSubagentRoles(params: Partial<ChatIds>): Promise<SubagentRoleView> {
		assertEnabled();
		return settingsOf(chatIds(params));
	},
	async setHarnessSubagentInstructions({ role, text }: { role: HarnessSubagentRole; text: string }): Promise<void> {
		assertEnabled();
		if (!isSubagentRole(role) || typeof text !== "string") throw new Error("Expected a built-in role and instructions");
		const instructions = normalizeInstructions(text);
		if (instructions.length > KIND_INSTRUCTIONS_MAX) throw new Error("Instructions too long");
		await saveRoleInstructions({ [role]: instructions || null });
		getPushMessage()?.("harnessSubagentRolesChanged", { taskId: null });
	},
	async setHarnessSubagentRole(params: Partial<ChatIds> & { scope: SubagentRoleScope; role: HarnessSubagentRole; pick: SubagentRoleSelection | null }): Promise<{ settings: SubagentRoleView } | { problem: RouteProblem }> {
		assertEnabled();
		const ids = chatIds(params);
		const { scope, role } = params;
		const pick = params.pick === null || followsChat(params.pick) ? params.pick : parseRolePick(params.pick);
		if (!isScope(scope) || !isSubagentRole(role) || (params.pick !== null && !pick) || (scope === "chat" && !ids)) throw new Error("Name the role, where to keep it, and a model");
		try {
			const settings = await settingsOf(ids);
			const before = roleChoice(settings, role).choice;
			// It is the default: only a chat under a choice saved for every chat needs the word on disk.
			const omit = pick === defaultRoleChoice(role) && !(scope === "chat" && settings.shared[role]);
			const choice = omit ? null : followsChat(pick) ? pick : pick && await subagentRouting.choiceFrom(pick, role, followsChat(before) ? undefined : before);
			if (scope === "shared") {
				await subagentRouting.setSharedRole(role, choice);
				return { settings: await settingsOf(ids) };
			}
			await saveChatRoles(ids as ChatIds, (current) => withRoleChoice(current, role, choice));
		} catch (error) {
			if (error instanceof RolePickError) return { problem: error.problem };
			throw error;
		}
		const changed = (ids as ChatIds).taskId;
		getPushMessage()?.("harnessSubagentRolesChanged", { taskId: changed });
		await subagentRouting.roleChosen(changed);
		return { settings: await settingsOf(ids) };
	},
	async forgetHarnessChatKey(params: Partial<ChatIds> & { provider: string; accountId: string }): Promise<{ settings: SubagentRoleView }> {
		assertEnabled();
		const { provider, accountId } = params;
		if (typeof provider !== "string" || !provider || typeof accountId !== "string" || !accountId) throw new Error("Name a provider and an account");
		const ids = chatIds(params);
		if (ids) await chatSubscriptions.askForHelpers(ids, provider);
		else await subagentRouting.forgetChatKey(provider, accountId);
		return { settings: await settingsOf(ids) };
	},
	async getHarnessSubagentSetup(params: ChatIds): Promise<SubagentSetupItem[]> {
		assertEnabled();
		return subagentRouting.setup((await harnessTask(params)).task.id);
	},
	async answerHarnessSubagentSetup(params: ChatIds & { answers: SubagentSetupAnswer[]; scope: SubagentRoleScope }): Promise<{ problems: Record<string, SubagentSetupProblem> }> {
		assertEnabled();
		const { task } = await harnessTask(params);
		if (!Array.isArray(params.answers) || !isScope(params.scope)) throw new Error("An answer names each role's choice and where to keep it");
		const answers = params.answers.map((answer): SubagentSetupAnswer => {
			const pick = answer?.pick === undefined ? undefined : parseRolePick(answer.pick);
			const { key, accountId, once, payment, keep, jobs } = answer ?? {};
			if (typeof key !== "string" || pick === null || (accountId !== undefined && (typeof accountId !== "string" || !accountId))) throw new Error("An answer names a model, an account, or neither to cancel");
			return { key, ...(pick ? { pick } : {}), ...(accountId ? { accountId } : {}), ...(once === true ? { once } : {}), ...(payment === "api" || payment === "subscription" ? { payment } : {}), ...(isScope(keep) ? { keep } : {}), ...(Array.isArray(jobs) ? { jobs: jobs.filter((id) => typeof id === "string") } : {}) };
		});
		return subagentRouting.answer(task.id, answers, params.scope);
	},
};
