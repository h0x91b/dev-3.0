import { DEV3_AGENT_ID, type Dev3Start, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK, dev3ConfigId, isDev3Variant, launchDefault, onDefaultDev3Account, parseDev3ConfigId, savedDev3Config, storedDev3Config } from "./dev3-agent";
import { findAgentConfig } from "./agent-live-models";
import { dev3FallbackAccount } from "./harness-accounts";
import { type HarnessComposerAccount, type HarnessModelOption, modelOnAccount } from "./harness-conversation";
import type { CodingAgent, GlobalSettings, LaunchVariant, Task } from "./types";

export const DEFAULT_COORDINATOR_AGENT_ID = "builtin-claude";
export const DEFAULT_COORDINATOR_CONFIG_ID = "claude-auto-fable51-medium";

/**
 * The terminal agent/preset a coordinator launches on: the setting while dev3 is off, and the fallback under a dev3 pick.
 * Null when the configured agent is gone, so callers fall back to the global default.
 */
export function coordinatorLaunchDefault(
	agents: readonly CodingAgent[],
	settings: Pick<GlobalSettings, "coordinatorAgentId" | "coordinatorConfigId">,
): LaunchVariant | null {
	const agentId = settings.coordinatorAgentId || DEFAULT_COORDINATOR_AGENT_ID;
	const agent = agents.find((a) => a.id === agentId);
	if (!agent) return null;
	const wanted = settings.coordinatorConfigId || DEFAULT_COORDINATOR_CONFIG_ID;
	const configId = findAgentConfig(agent, wanted)
		? wanted
		: agent.defaultConfigId ?? agent.configurations[0]?.id ?? null;
	return { agentId, configId };
}

/** The agent and preset a coordinator starts on instead of dev3, for a note that names it. */
export function coordinatorFallbackName(agents: readonly CodingAgent[], settings: CoordinatorSettings): string {
	const { agentId, configId } = coordinatorLaunchDefault(agents, settings) ?? { agentId: settings.defaultAgentId, configId: settings.defaultConfigId };
	const agent = agents.find((item) => item.id === agentId);
	return [agent?.name ?? agentId, agent && findAgentConfig(agent, configId)?.name].filter(Boolean).join(" · ");
}

type CoordinatorSettings = Pick<GlobalSettings, "coordinatorAgentId" | "coordinatorConfigId" | "coordinatorLaunchAgentId" | "coordinatorLaunchConfigId" | "coordinatorLaunchAccountId" | "defaultAgentId" | "defaultConfigId" | "defaultLaunchAgentId" | "defaultLaunchConfigId" | "defaultLaunchAccountId">;

/**
 * Claude presets dev3 itself shipped as the coordinator's or Claude's own default. Saved by a picker that could not offer
 * dev3 Agent, one of them says no more than "the usual one". See `decisions/2026/12/24/coordinators-start-on-their-setting.md`.
 */
const STOCK_CLAUDE_CONFIG_IDS: readonly string[] = [DEFAULT_COORDINATOR_CONFIG_ID, "claude-auto-opus56-medium", "claude-auto-opus55-medium", "claude-auto-opus5-medium"];

/**
 * Whether the Coordinator agent setting means dev3: picked, nothing picked, only a stock pick from before dev3 could be
 * picked, or an agent that is gone. `agents` null = the list could not be read, so a saved terminal pick is trusted.
 */
export function coordinatorPrefersDev3(settings: CoordinatorSettings, agents: readonly Pick<CodingAgent, "id">[] | null): boolean {
	const { coordinatorAgentId: terminal, coordinatorLaunchAgentId: picked } = settings;
	if (picked === DEV3_AGENT_ID || !terminal) return true;
	const { coordinatorConfigId: configId } = settings;
	if (picked !== terminal && terminal === DEFAULT_COORDINATOR_AGENT_ID && (!configId || STOCK_CLAUDE_CONFIG_IDS.includes(configId))) return true;
	return !!agents && !agents.some((agent) => agent.id === terminal);
}

/** The dev3 mode and model a coordinator starts on: the pick in Settings, else Bypass on the default agent's model. Someone else's code follows a default agent set to Ask. */
export function coordinatorDev3Default(settings: CoordinatorSettings, foreignCode = false): string {
	const picked = settings.coordinatorLaunchAgentId === DEV3_AGENT_ID ? settings.coordinatorLaunchConfigId : undefined;
	if (parseDev3ConfigId(picked)) return picked!;
	const saved = savedDev3Config(settings);
	return foreignCode ? saved : dev3ConfigId(DEV3_MODE_NEVER_ASK, parseDev3ConfigId(saved)?.model ?? null);
}

/** The dev3 account a coordinator starts on: its own pick, else the one its model comes from, the default agent's. Undefined: the registry's default. */
export function coordinatorDev3Account(settings: CoordinatorSettings): string | undefined {
	return settings.coordinatorLaunchAgentId === DEV3_AGENT_ID ? settings.coordinatorLaunchAccountId : launchDefault(settings, true).accountId;
}

/** What a task that lands on dev3 with no account of its own starts on. */
export function dev3Start(settings: CoordinatorSettings, task: { coordinator: boolean; foreignCode?: boolean }): Dev3Start {
	const accountId = task.coordinator ? coordinatorDev3Account(settings) : launchDefault(settings, true).accountId;
	return { configId: task.coordinator ? coordinatorDev3Default(settings, task.foreignCode) : savedDev3Config(settings), ...(accountId ? { accountId } : {}) };
}

/** What a launch dialog's switch to dev3 starts on; undefined leaves it to dev3's own preset and the registry's default account. */
export function dev3SwitchStart(settings: CoordinatorSettings, task: { coordinator: boolean; foreignCode?: boolean }): Dev3Start | undefined {
	const start = dev3Start(settings, task);
	return task.coordinator || task.foreignCode || start.accountId ? start : undefined;
}

/** Resolve a new native coordinator's own choice, never a mode for an existing conversation. */
export function coordinatorDev3Config(configId: string | null | undefined, settings: CoordinatorSettings, foreignCode = false): string {
	if (configId == null) return coordinatorDev3Default(settings, foreignCode);
	const picked = parseDev3ConfigId(configId);
	if (!picked) throw new Error("Select a dev3 mode.");
	return dev3ConfigId(picked.mode, picked.model);
}

/** What Migrate to dev3 proposes. A review starts on the Settings preset, else Bypass. */
export function migrationDev3Start(settings: CoordinatorSettings, coordinator: boolean, review = false): Dev3Start {
	if (coordinator || review || launchDefault(settings, true).agentId === DEV3_AGENT_ID) return dev3Start(settings, { coordinator, foreignCode: review });
	return { configId: DEV3_MODE_ASK_CHANGES };
}

/** Why a dev3 start would fail now: nobody is signed in, the account it starts on is signed out, or that account lacks the model. */
export type CoordinatorDev3Block = "no-account" | "signed-out" | "no-model";

/** `models` null = the account's list could not be read, which is no answer: unknown is not unavailable. */
export function coordinatorDev3Block(
	configId: string,
	accounts: readonly HarnessComposerAccount[],
	defaultId: string | null,
	models: readonly HarnessModelOption[] | null,
): CoordinatorDev3Block | null {
	if (!accounts.some((entry) => entry.signedIn)) return "no-account";
	const account = dev3FallbackAccount(accounts, defaultId, (entry) => entry.signedIn);
	if (!account?.signedIn) return "signed-out";
	if (!models) return null;
	const wanted = parseDev3ConfigId(configId)?.model;
	const runs = wanted ? modelOnAccount(models, wanted, account.signIns) : models.find((model) => model.isDefault);
	return runs && !runs.unlisted ? null : "no-model";
}

/** What every coordinator start uses, with a launch dialog or without: the Coordinator agent setting. A task already on dev3 keeps its own mode. `dev3Usable`: it is on and can start (`coordinatorDev3Block`). */
export function coordinatorStartDefault(
	agents: readonly CodingAgent[],
	settings: CoordinatorSettings,
	dev3Usable: boolean,
	task: Partial<Pick<Task, "agentId" | "configId" | "accountId" | "status" | "foreignCode" | "foreignBypass">> = {},
): LaunchVariant | null {
	if (!dev3Usable || !(isDev3Variant(task) || coordinatorPrefersDev3(settings, agents))) return coordinatorLaunchDefault(agents, settings);
	const variant = { agentId: DEV3_AGENT_ID, configId: storedDev3Config(task) ?? coordinatorDev3Default(settings, task.foreignCode) };
	return task.accountId ? variant : onDefaultDev3Account(variant, dev3Start(settings, { coordinator: true, foreignCode: task.foreignCode }));
}
