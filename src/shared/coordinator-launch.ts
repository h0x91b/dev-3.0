import { DEV3_AGENT_ID, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK, dev3ConfigId, isDev3Variant, launchDefault, parseDev3ConfigId } from "./dev3-agent";
import type { CodingAgent, GlobalSettings, LaunchVariant, Task } from "./types";

export const DEFAULT_COORDINATOR_AGENT_ID = "builtin-claude";
export const DEFAULT_COORDINATOR_CONFIG_ID = "claude-auto-fable51-medium";

/**
 * The agent/preset a coordinator launches on unless someone picks another.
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
	const configId = agent.configurations.some((c) => c.id === wanted)
		? wanted
		: agent.defaultConfigId ?? agent.configurations[0]?.id ?? null;
	return { agentId, configId };
}

type DialogSettings = Pick<GlobalSettings, "coordinatorAgentId" | "coordinatorConfigId" | "defaultAgentId" | "defaultConfigId" | "defaultLaunchAgentId" | "defaultLaunchConfigId" | "experimentalOwnHarness">;

/** Resolve a new native coordinator's own choice, never a mode for an existing conversation. */
export function coordinatorDev3Config(configId: string | null | undefined, foreignCode = false, defaultConfigId?: string): string {
	const picked = parseDev3ConfigId(configId);
	if (configId != null && !picked) throw new Error("Select a dev3 mode.");
	const model = (picked ?? parseDev3ConfigId(defaultConfigId))?.model ?? null;
	return dev3ConfigId(foreignCode ? DEV3_MODE_ASK_CHANGES : picked?.mode ?? DEV3_MODE_NEVER_ASK, model);
}

/** Inherit the default model. Only an explicit pick on this launch overrides the coordinator mode. */
export function migrationDev3Mode(settings: DialogSettings, coordinator: boolean, foreignCode = false): string {
	const own = launchDefault(settings, true);
	const native = own.agentId === DEV3_AGENT_ID ? own.configId : undefined;
	if (!coordinator && !foreignCode) return native ?? DEV3_MODE_ASK_CHANGES;
	return coordinatorDev3Config(null, foreignCode, native);
}

/**
 * What a coordinator's launch dialog preselects: dev3 once the user turned Own harness on, else the coordinator preset.
 * On only by the Canary default, dev3 is offered but preselected just for a task already on it: a default is no choice.
 * Only a dialog the user sees reads this — a start nobody watches keeps the preset, so no setting is rewritten.
 */
export function coordinatorDialogDefault(
	agents: readonly CodingAgent[],
	settings: DialogSettings,
	dev3Offered: boolean,
	task: Partial<Pick<Task, "agentId" | "configId" | "foreignCode">> = {},
): LaunchVariant | null {
	if (!dev3Offered || (settings.experimentalOwnHarness !== true && !isDev3Variant(task))) return coordinatorLaunchDefault(agents, settings);
	const configId = isDev3Variant(task) && parseDev3ConfigId(task.configId)
		? coordinatorDev3Config(task.configId, task.foreignCode)
		: migrationDev3Mode(settings, true, task.foreignCode);
	return { agentId: DEV3_AGENT_ID, configId };
}
