/** Who does the work of a dev3 chat's subagents: the user's choices, and the sheet that asks for a missing one. */
import {
	type HarnessSubagentRole,
	isSubagentRole,
	parseRoleChoices,
	parseRolePick,
	type RouteProblem,
	type SubagentRolePick,
	type SubagentRoleScope,
	type SubagentRoleSettings,
	type SubagentSetupAnswer,
	type SubagentSetupItem,
	withRoleChoice,
} from "../../shared/harness-subagent-roles";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { isHarnessAccountRefused, noteHarnessAccountRefused, pickHarnessAutoAccount, releaseHarnessAutoReservation } from "../harness/auto-account";
import { readChatImages } from "../harness/chat-images";
import { harnessSessionId, readLedger } from "../harness/ledger";
import { readSharedRoles, saveSharedRoles } from "../harness/subagent-role-store";
import { RolePickError, type RoutedChat, SubagentRouting } from "../harness/subagent-routing";
import type { SubagentRoutes } from "../harness/subagent-desk";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { DEV3_HOME } from "../paths";
import { harnessTask, roleAccounts, roleModels, roleWorker, saveChatRoles } from "./harness-conversation";
import { getPushMessage } from "./shared";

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
	auto: {
		pick: pickHarnessAutoAccount,
		release: releaseHarnessAutoReservation,
		noteRefused: noteHarnessAccountRefused,
		isRefused: isHarnessAccountRefused,
	},
});

/** What a chat's own turns need to start subagents (`ConversationDeps.subagentRoutes`). */
export const subagentRoutesOf = (ids: ChatIds, extensionSet: string, asked: (roles: string[]) => void): Omit<SubagentRoutes, "contextLimits"> => {
	const chat = routedChat(ids, asked);
	return {
		prepare: (spawn, signal) => subagentRouting.prepare(chat, spawn, signal),
		open: (route, role) => subagentRouting.open(route, role, extensionSet, ids.taskId),
		unused: (childId) => subagentRouting.unused(childId),
		failed: (route, end) => subagentRouting.failed(route, end),
	};
};

export function routedChat(ids: ChatIds, asked: (roles: string[]) => void = () => {}): RoutedChat {
	return {
		id: ids.taskId,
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
			asked([...new Set(items.map((item) => item.role))]);
		},
	};
}

function assertEnabled(): void {
	if (!isOwnHarnessEnabled()) throw new Error("dev3 Agent is off");
}

function chatIds(params: Partial<ChatIds>): ChatIds | null {
	return typeof params.projectId === "string" && typeof params.taskId === "string" ? { projectId: params.projectId, taskId: params.taskId } : null;
}

const isScope = (value: unknown): value is SubagentRoleScope => value === "shared" || value === "chat";

async function settingsOf(ids: ChatIds | null): Promise<SubagentRoleSettings> {
	return subagentRouting.settings(ids ? routedChat(ids) : { choices: async () => ({}) });
}

export const harnessSubagentRoleHandlers = {
	async getHarnessSubagentRoles(params: Partial<ChatIds>): Promise<SubagentRoleSettings> {
		assertEnabled();
		return settingsOf(chatIds(params));
	},
	async setHarnessSubagentRole(params: Partial<ChatIds> & { scope: SubagentRoleScope; role: HarnessSubagentRole; pick: SubagentRolePick | null }): Promise<{ settings: SubagentRoleSettings } | { problem: RouteProblem }> {
		assertEnabled();
		const ids = chatIds(params);
		const { scope, role } = params;
		const pick = params.pick === null ? null : parseRolePick(params.pick);
		if (!isScope(scope) || !isSubagentRole(role) || (params.pick !== null && !pick) || (scope === "chat" && !ids)) throw new Error("Name the role, where to keep it, and an account with a model");
		try {
			const choice = pick && await subagentRouting.choiceFrom(pick, role);
			if (scope === "chat") await saveChatRoles(ids as ChatIds, (current) => withRoleChoice(current, role, choice));
			else await saveSharedRoles({ [role]: choice });
		} catch (error) {
			if (error instanceof RolePickError) return { problem: error.problem };
			throw error;
		}
		const changed = scope === "chat" ? (ids as ChatIds).taskId : null;
		getPushMessage()?.("harnessSubagentRolesChanged", { taskId: changed });
		await subagentRouting.roleChosen(changed);
		return { settings: await settingsOf(ids) };
	},
	async getHarnessSubagentSetup(params: ChatIds): Promise<SubagentSetupItem[]> {
		assertEnabled();
		return subagentRouting.setup((await harnessTask(params)).task.id);
	},
	async answerHarnessSubagentSetup(params: ChatIds & { answers: SubagentSetupAnswer[]; scope: SubagentRoleScope }): Promise<{ problems: Record<string, RouteProblem> }> {
		assertEnabled();
		const { task } = await harnessTask(params);
		if (!Array.isArray(params.answers) || !isScope(params.scope)) throw new Error("An answer names each role's choice and where to keep it");
		const answers = params.answers.map((answer): SubagentSetupAnswer => {
			const pick = answer?.pick === null ? null : parseRolePick(answer?.pick);
			if (typeof answer?.key !== "string" || (answer.pick !== null && !pick)) throw new Error("An answer needs an account and a model, or null to cancel");
			return { key: answer.key, pick };
		});
		return subagentRouting.answer(task.id, answers, params.scope);
	},
};
