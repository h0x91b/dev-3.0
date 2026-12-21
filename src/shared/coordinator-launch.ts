import { DEV3_AGENT_ID, DEV3_MODE_ASK_CHANGES, launchDefault } from "./dev3-agent";
import type { CodingAgent, GlobalSettings, LaunchVariant } from "./types";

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

type DialogSettings = Pick<GlobalSettings, "coordinatorAgentId" | "coordinatorConfigId" | "defaultAgentId" | "defaultConfigId" | "defaultLaunchAgentId" | "defaultLaunchConfigId">;

/**
 * The dev3 mode a coordinator gets when dev3 is proposed for it: the user's own dev3 mode when dev3 is their launch
 * default, otherwise Ask before changing tools — proposing dev3 never quietly grants Never ask.
 */
export function coordinatorDev3Mode(settings: Pick<DialogSettings, "defaultAgentId" | "defaultConfigId" | "defaultLaunchAgentId" | "defaultLaunchConfigId">): string {
	const own = launchDefault(settings, true);
	return own.agentId === DEV3_AGENT_ID ? own.configId : DEV3_MODE_ASK_CHANGES;
}

/**
 * What a coordinator's launch dialog preselects: dev3 while it is offered (Own harness on), else the coordinator preset.
 * Only a dialog the user sees reads this — a start nobody watches keeps the preset, so no setting is rewritten.
 */
export function coordinatorDialogDefault(
	agents: readonly CodingAgent[],
	settings: DialogSettings,
	dev3Offered: boolean,
): LaunchVariant | null {
	if (!dev3Offered) return coordinatorLaunchDefault(agents, settings);
	return { agentId: DEV3_AGENT_ID, configId: coordinatorDev3Mode(settings) };
}
