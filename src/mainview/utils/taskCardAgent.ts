import { findAgentConfig } from "../../shared/agent-live-models";
import type { CodingAgent, Task } from "../../shared/types";
import { resolveAgentLauncherIcon } from "../components/AgentLauncherBadge";
import { configNameWithGeo } from "./bedrock-geo";
import { taskShownAgentIds } from "../../shared/task-running-agent";
import { DEV3_AGENT_ID, parseDev3ConfigId, storedDev3Config } from "../../shared/dev3-agent";

/** A dev3 variant reads as its mode and model: its configId is not a live-model preset. */
function dev3CardConfig(agent: CodingAgent, configId: string | null) {
	const parsed = parseDev3ConfigId(configId);
	const mode = agent.configurations.find((c) => c.id === (parsed?.mode ?? agent.defaultConfigId)) ?? agent.configurations[0];
	if (!mode) return { agentConfig: null, configLabel: agent.name };
	return { agentConfig: mode, configLabel: parsed?.model ? `${mode.name} · ${parsed.model.id}` : mode.name };
}

/** Who runs a task, as a card's identity row names it: the agent, and its config · model string. */
export function taskCardAgent(task: Pick<Task, "agentId" | "configId" | "worktreePath" | "sessionState" | "primaryChatId" | "harnessChats"> & Partial<Pick<Task, "status" | "foreignCode" | "foreignBypass">>, agents: CodingAgent[]) {
	const { agentId, configId } = taskShownAgentIds(task, (id) => agents.some((a) => a.id === id));
	const agent = agentId ? agents.find((a) => a.id === agentId) ?? null : null;
	const hasLauncherIcon = agent ? resolveAgentLauncherIcon(agent) !== null : false;
	if (agent?.id === DEV3_AGENT_ID) {
		// The mode it really runs in: an old review holds a Never ask that never applied.
		const { foreignBypass } = task.harnessChats?.find((chat) => chat.id === task.primaryChatId) ?? task;
		const running = storedDev3Config({ agentId, configId, status: task.status, foreignCode: task.foreignCode, foreignBypass });
		return { agent, ...dev3CardConfig(agent, running ?? configId), hasLauncherIcon };
	}
	const agentConfig = agent && configId
		? findAgentConfig(agent, configId)
		: agent?.configurations.find((c) => c.id === agent.defaultConfigId) ?? agent?.configurations[0];
	const configLabel = agentConfig
		? (agentConfig.model ? `${configNameWithGeo(agentConfig)} · ${agentConfig.model}` : configNameWithGeo(agentConfig))
		: agent?.name ?? "";
	return { agent, agentConfig: agentConfig ?? null, configLabel, hasLauncherIcon };
}
