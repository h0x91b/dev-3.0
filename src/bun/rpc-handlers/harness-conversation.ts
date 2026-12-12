/**
 * The conversation view's RPC (H2b): a harness task's transcript, composer and turns. Every
 * handler refuses while `experimentalOwnHarness` is off. The work is in `harness/conversation.ts`.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ENV_UNSET } from "../../shared/agent-accounts";
import type { HarnessComposerChoice, HarnessModelRef } from "../../shared/harness-conversation";
import type { Project, Task } from "../../shared/types";
import { agentDirAccountDir, defaultAccountPaths, getActiveAgentDirSessionEnv, listAgentAccounts } from "../agent-accounts";
import * as data from "../data";
import { isHarnessTask, isOwnHarnessEnabled } from "../harness-visibility";
import { type ConversationDeps, HarnessConversations } from "../harness/conversation";
import { chunkPiVersion } from "../harness/account-worker";
import { harnessAccountWorker, harnessRuntimePaths, type HarnessAccount } from "../harness/runner";
import { readWorktreeImage } from "../harness/worktree-image";
import { DEV3_HOME } from "../paths";
import { liveStorage } from "../project-storage-live";
import { getPushMessage } from "./shared";

/** pi's startup model in the account's settings.json (`defaultProvider` + `defaultModel`). */
export function piAccountDefaultModel(agentDir: string): HarnessModelRef | null {
	const file = join(agentDir, "settings.json");
	try {
		if (!existsSync(file)) return null;
		const settings = JSON.parse(readFileSync(file, "utf8")) as { defaultProvider?: unknown; defaultModel?: unknown };
		const { defaultProvider: provider, defaultModel: id } = settings;
		return typeof provider === "string" && provider && typeof id === "string" && id ? { provider, id } : null;
	} catch {
		return null;
	}
}

/** The env a terminal pi launch on this account gets, split into its agent dir and the rest. */
export async function piHarnessAccount(accountId: string): Promise<HarnessAccount> {
	const env = await getActiveAgentDirSessionEnv("pi", accountId);
	const agentDir = env.PI_CODING_AGENT_DIR;
	if (!agentDir || agentDir === ENV_UNSET) throw new Error(`Unknown pi account ${accountId}`);
	const rest = Object.fromEntries(Object.entries(env).filter(([key, value]) => key !== "PI_CODING_AGENT_DIR" && value !== ENV_UNSET));
	return { id: accountId, agentDir, env: rest };
}

/** The chunk ships with the app, so its version is read once per path (review 2572 n8). */
const chunkVersions = new Map<string, string | null>();
export function bundledVersionOf(chunkPath: string): string | null {
	if (!chunkVersions.has(chunkPath)) chunkVersions.set(chunkPath, chunkPiVersion(chunkPath) || null);
	return chunkVersions.get(chunkPath) ?? null;
}

const defaultDeps: ConversationDeps = {
	dev3Home: DEV3_HOME,
	piAccounts: async () => {
		const { pi } = await listAgentAccounts();
		return {
			accounts: pi.accounts.map((account) => ({
				id: account.id,
				label: account.label,
				signedIn: (account.providerLogins?.length ?? 0) > 0,
			})),
			activeId: pi.activeId,
		};
	},
	defaultModel: (accountId) => piAccountDefaultModel(agentDirAccountDir("pi", accountId, defaultAccountPaths())),
	account: piHarnessAccount,
	worker: harnessAccountWorker,
	push: (event) => getPushMessage()?.("harnessConversationEvent", event),
	bundledPiVersion: () => {
		const paths = harnessRuntimePaths();
		return paths ? bundledVersionOf(paths.chunkPath) : null;
	},
	turnStatus: async (ids, change) => (await import("../harness-turn-status")).applyHarnessTurnChange(ids, change),
	reconcile: async (ids) => (await import("../harness-turn-status")).reconcileHarnessTask(ids),
};

let conversations = new HarnessConversations(defaultDeps);

/** Test-only. */
export function _setHarnessConversationDeps(deps: Partial<ConversationDeps>): void {
	conversations = new HarnessConversations({ ...defaultDeps, ...deps });
}

async function harnessTask(params: { projectId: string; taskId: string }): Promise<{ project: Project; task: Task }> {
	const project = liveStorage(await data.getProject(params.projectId));
	const task = await data.getTask(project, params.taskId);
	if (!isHarnessTask(task)) throw new Error("Only a harness task has a conversation");
	return { project, task };
}

/** The `harness` arm of `deliverAgentPrompt`: the text joins the task's inbox, answered by its next turn. */
export async function enqueueHarnessPrompt(task: Task, text: string): Promise<{ id: string }> {
	const { project, task: fresh } = await harnessTask({ projectId: task.projectId, taskId: task.id });
	return conversations.enqueue(project, fresh, text);
}

/** Sends what waits in a harness task's inbox, e.g. at boot after dev3 died with messages queued. */
export async function drainHarnessInbox(ids: { projectId: string; taskId: string }): Promise<void> {
	if (!isOwnHarnessEnabled()) return;
	const { project, task } = await harnessTask(ids);
	await conversations.drain(project, task);
}

/** Stops a harness task's running turn before its worktree goes; bounded, and a no-op when none runs. */
export function stopHarnessTaskTurn(taskId: string): Promise<void> {
	return conversations.stopTask(taskId);
}

export const harnessConversationHandlers = {
	async getHarnessConversation(params: { projectId: string; taskId: string }) {
		const { project, task } = await harnessTask(params);
		return conversations.conversation(project, task);
	},
	async listHarnessModels(params: { accountId: string }) {
		return conversations.models(params.accountId);
	},
	async setHarnessComposerChoice(params: { projectId: string; taskId: string; choice: HarnessComposerChoice }) {
		const { project, task } = await harnessTask(params);
		return conversations.setChoice(project, task.id, params.choice);
	},
	async sendHarnessMessage(params: { projectId: string; taskId: string; text: string }) {
		const { project, task } = await harnessTask(params);
		return conversations.send(project, task, params.text);
	},
	async readHarnessImage(params: { projectId: string; taskId: string; src: string }) {
		if (!isOwnHarnessEnabled()) return { dataUrl: null };
		const { task } = await harnessTask(params);
		return { dataUrl: task.worktreePath ? await readWorktreeImage(task.worktreePath, params.src) : null };
	},
	async abortHarnessTurn(params: { projectId: string; taskId: string }) {
		const { task } = await harnessTask(params);
		return { aborted: conversations.abort(task.id) };
	},
};
