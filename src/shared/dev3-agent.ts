import type { CodingAgent, LaunchVariant, Task, UserTerminal } from "./types";
import type { TerminalBackendIdentity } from "./terminal-backend-identity";
import type { HarnessModelRef } from "./harness-conversation";
import { providerFamily } from "./harness-accounts";
import type { TaskSubscriptions } from "./provider-subscriptions";
import { OWN_AGENT_FULL_NAME, OWN_AGENT_NAME, OWN_AGENT_OFF } from "./own-agent-name";
/**
 * dev3's own harness is one more agent a task can run on (`decisions/2026/12/12/dev3-harness-is-a-launch-variant.md`).
 * The id is never written to `agents.json`: an older build would run it in a terminal. It resolves nowhere, so an
 * older build that opens such a task fails with "Agent not found" before any terminal exists.
 */
export const DEV3_AGENT_ID = "builtin-dev3";

/** A task (one variant) that runs on dev3's own harness: a conversation instead of a terminal. */
export function isDev3Variant(task: { agentId?: string | null } | null | undefined): boolean {
	return task?.agentId === DEV3_AGENT_ID;
}

/** A To Do task that never had a worktree: the only kind a terminal agent may still hand to dev3's own harness. */
export function isUnstartedTask(task: Pick<Task, "status" | "worktreePath">): boolean {
	return task.status === "todo" && !task.worktreePath;
}

/** How long a dev3 variant's setup script may run during preparation before it is stopped. */
export const DEV3_SETUP_TIMEOUT_MS = 30 * 60_000;

type ExternalAgentsTask = { agentId?: string | null; sessionState?: { panes: ReadonlyArray<{ paneId?: string | null; parked?: boolean }> } | null };

/** A dev3 task that terminal agents joined through `+ Agent`: its tmux session and Terminal tab live only while they do. */
export function hasExternalAgents(task: ExternalAgentsTask | null | undefined): boolean {
	return isDev3Variant(task) && !!task?.sessionState?.panes?.some((pane) => !!pane.paneId && !pane.parked);
}

type UserTerminalTask = { agentId?: string | null; primaryChatId?: string | null; userTerminal?: UserTerminal | null };

/** A dev3 conversation leads the task: it began on dev3's own harness, or a chat took over from its terminal agent. */
export function isChatLed(task: { agentId?: string | null; primaryChatId?: string | null } | null | undefined): boolean {
	return isDev3Variant(task) || !!task?.primaryChatId;
}

/** The user opened a plain shell of their own beside the chat that leads the task. No agent lives there, so nothing about agents may ask this. */
export function hasUserTerminal(task: UserTerminalTask | null | undefined): boolean {
	return isChatLed(task) && !!task?.userTerminal;
}

/** A terminal beside a chat that leads the task, opened by an agent that joined a dev3 task or by the user. */
export function hasDev3Terminal(task: (ExternalAgentsTask & UserTerminalTask) | null | undefined): boolean {
	return hasExternalAgents(task) || hasUserTerminal(task);
}

/** The task's terminal is drawn by dev3's native backend. A dev3 task says so on its open terminal, any other on itself. */
export function terminalIsNative(task: (UserTerminalTask & { terminalBackend?: TerminalBackendIdentity }) | null | undefined): boolean {
	return ((isDev3Variant(task) ? task?.userTerminal?.backend : undefined) ?? task?.terminalBackend) === "native";
}

export function newUserTerminal(backend: TerminalBackendIdentity = "tmux"): UserTerminal {
	return { backend, openedAt: new Date().toISOString() };
}

/** The Launch dialog's Mode for a dev3 variant: its approval policy. */
export const DEV3_MODE_NEVER_ASK = "dev3-never-ask";
/** Ask before tool calls that change things (H4b-2a's parked calls). */
export const DEV3_MODE_ASK_CHANGES = "dev3-ask-changes";
export type Dev3Mode = typeof DEV3_MODE_NEVER_ASK | typeof DEV3_MODE_ASK_CHANGES;

const MODEL_MARKER = "|model=";

/**
 * A dev3 variant's `Task.configId`: its mode, plus `|model=<provider>/<id>` when a model was picked
 * (the live-model format of `agent-live-models.ts`). No model = the account's default model.
 */
export function dev3ConfigId(mode: Dev3Mode, model: HarnessModelRef | null): string {
	return model ? `${mode}${MODEL_MARKER}${model.provider}/${model.id}` : mode;
}

/** Null for an absent or unrecognised configId. A model id may contain "/": the provider ends at the first one. */
export function parseDev3ConfigId(configId: string | null | undefined): { mode: Dev3Mode; model: HarnessModelRef | null } | null {
	if (!configId) return null;
	const at = configId.indexOf(MODEL_MARKER);
	const mode = at === -1 ? configId : configId.slice(0, at);
	if (mode !== DEV3_MODE_NEVER_ASK && mode !== DEV3_MODE_ASK_CHANGES) return null;
	if (at === -1) return { mode, model: null };
	const selector = configId.slice(at + MODEL_MARKER.length);
	const slash = selector.indexOf("/");
	if (slash <= 0 || slash === selector.length - 1) return null;
	return { mode, model: { provider: selector.slice(0, slash), id: selector.slice(slash + 1) } };
}

type Dev3ModeHolder = { configId?: string | null; foreignCode?: boolean; foreignBypass?: boolean };

/**
 * The mode a chat really runs in. On someone else's code Never ask counts only with `foreignBypass`, stamped by a new
 * launch or the person's own pick: a chat from before that mark stays in Ask (`foreign-review-bypass-default` decision).
 */
export function effectiveDev3Mode(chat: Dev3ModeHolder): Dev3Mode {
	if (chat.foreignCode && !chat.foreignBypass) return DEV3_MODE_ASK_CHANGES;
	if (!chat.configId) return DEV3_MODE_NEVER_ASK;
	return parseDev3ConfigId(chat.configId)?.mode ?? DEV3_MODE_ASK_CHANGES;
}

/** The mark a chat gets with `configId` when it starts, or its person picks a mode, on code that may be someone else's. */
export function foreignBypassFor(configId: string | null | undefined, foreignCode: boolean | undefined): true | undefined {
	return foreignCode && parseDev3ConfigId(configId)?.mode === DEV3_MODE_NEVER_ASK ? true : undefined;
}

/** What a launch dialog starts on for a task that already holds a dev3 choice: a chat being reopened keeps its real mode. */
export function storedDev3Config(task: Dev3ModeHolder & { agentId?: string | null; status?: string }): string | null {
	const stored = isDev3Variant(task) ? parseDev3ConfigId(task.configId) : null;
	if (!stored) return null;
	return dev3ConfigId(!task.status || task.status === "todo" ? stored.mode : effectiveDev3Mode(task), stored.model);
}

/**
 * The agent the Launch dialog offers for dev3's own harness, served by the host only while Own harness is on. Its base
 * command is empty on purpose: nothing may ever run it in a terminal, and every launch path branches on the id first.
 */
export const DEV3_AGENT: CodingAgent = {
	id: DEV3_AGENT_ID,
	name: OWN_AGENT_NAME,
	baseCommand: "",
	agentFamily: "none",
	configurations: [
		{ id: DEV3_MODE_NEVER_ASK, name: "Never ask" },
		{ id: DEV3_MODE_ASK_CHANGES, name: "Ask before changing tools" },
	],
	defaultConfigId: DEV3_MODE_NEVER_ASK,
};

/** The list with dev3 second: near the top (user ruling) without becoming `agents[0]`, every picker's fallback. */
export function withDev3Agent(agents: readonly CodingAgent[]): CodingAgent[] {
	const rest = agents.filter((agent) => agent.id !== DEV3_AGENT_ID);
	return [...rest.slice(0, 1), DEV3_AGENT, ...rest.slice(1)];
}

/** The list without dev3, for surfaces that run a terminal agent (an extra pane, Bug Hunters, the Agents editor). */
export function withoutDev3Agent<T extends { id: string }>(agents: readonly T[]): T[] {
	return agents.filter((agent) => agent.id !== DEV3_AGENT_ID);
}

export const DEV3_LAUNCH_OFF_ERROR = `${OWN_AGENT_OFF}. Turn it on in Settings → Advanced Experience, or pick another agent.`;

/** An extra pane or a Bug Hunter runs a terminal agent, which dev3 never is. */
export function assertTerminalAgent(agentId: string | null | undefined): void {
	if (agentId === DEV3_AGENT_ID) throw new Error(`${OWN_AGENT_FULL_NAME.en}, runs as a task of its own, never in a terminal pane. Pick another agent.`);
}

/**
 * Auto placed this dev3 task on the subscription of the account it is still on, so only a subscription may pay for its
 * turns. An `accountPick` without the account id came from a terminal agent's Auto and promises nothing here.
 */
export function onAutoSubscription(task: { accountId?: string | null; configId?: string | null; accountPick?: { subscriptionAccountId?: string } | null; harnessSubscriptions?: TaskSubscriptions | null }): boolean {
	const { accountId, harnessSubscriptions } = task;
	const provider = harnessSubscriptions && parseDev3ConfigId(task.configId)?.model?.provider;
	const kept = provider ? harnessSubscriptions[providerFamily(provider)] : undefined;
	return !!accountId && (kept?.accountId === accountId ? kept.mode === "auto" : task.accountPick?.subscriptionAccountId === accountId);
}

export type LaunchDefaultSettings = { defaultAgentId: string; defaultConfigId: string; defaultLaunchAgentId?: string; defaultLaunchConfigId?: string; dev3DefaultModel?: HarnessModelRef };

/** What a dev3 launch starts on where it names nothing itself. `accountId` absent: by the setting of its model's provider (`provider-subscriptions.ts`). */
export interface Dev3Start {
	configId: string;
	accountId?: string;
}

/** The agent and preset a launch starts on when nothing is picked: dev3 only while Own harness is on, else the terminal default. */
export function launchDefault(settings: LaunchDefaultSettings, ownHarnessOn: boolean): { agentId: string; configId: string } {
	if (ownHarnessOn && settings.defaultLaunchAgentId === DEV3_AGENT_ID) return { agentId: DEV3_AGENT_ID, configId: withSavedModel(settings.defaultLaunchConfigId, settings) };
	return { agentId: settings.defaultAgentId, configId: settings.defaultConfigId };
}

function withSavedModel(configId: string | undefined, { dev3DefaultModel }: LaunchDefaultSettings): string {
	const saved = parseDev3ConfigId(configId);
	return dev3ConfigId(saved?.mode ?? DEV3_MODE_NEVER_ASK, saved?.model ?? dev3DefaultModel ?? null);
}

/** The dev3 preset saved in Settings, else Bypass, with the default model of every new dev3 task. An Ask there was picked by hand: dev3 itself only ever saves Never ask. */
export function savedDev3Config(settings: LaunchDefaultSettings): string {
	const own = launchDefault(settings, true);
	return own.agentId === DEV3_AGENT_ID ? own.configId : withSavedModel(undefined, settings);
}

/** `variant` with what Settings say of a new dev3 launch where it says nothing: a model, and the account a coordinator has of its own. */
export function onDefaultDev3Account<V extends LaunchVariant>(variant: V, start: Dev3Start): V {
	if (!isDev3Variant(variant)) return variant;
	const own = parseDev3ConfigId(variant.configId);
	const saved = parseDev3ConfigId(start.configId);
	const config = !own?.model && saved?.model ? { configId: dev3ConfigId(own?.mode ?? saved.mode, saved.model) } : {};
	const account = variant.accountId == null && start.accountId ? { accountId: start.accountId } : {};
	return "configId" in config || "accountId" in account ? { ...variant, ...config, ...account } : variant;
}
