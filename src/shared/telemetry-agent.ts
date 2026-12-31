import { DEV3_AGENT_ID } from "./dev3-agent";
import { DEFAULT_AGENTS, type PermissionMode } from "./types/coding-agents";

export type LaunchSource = "person" | "agent" | "automation" | "first_start";

export const TASK_SOURCES = ["create_and_run", "scratch", "draft", "standard", "cli", "variant", "automation", "import", "first_start", "coordinator"] as const;
export type TaskSource = typeof TASK_SOURCES[number];

export type WorkEvent =
	| { name: "agent_launched"; params: AgentLaunchEvent }
	| { name: "task_created"; params: { created_by: LaunchSource; source: TaskSource } }
	| { name: "task_completed"; params: { completed_by: LaunchSource } }
	| import("./work-history").WorkHistoryEvent;

type AgentLaunchEvent = {
	agent_name: string;
	permission_mode: PermissionMode;
	launch_source: LaunchSource;
};

const KNOWN_IDS: ReadonlySet<string> = new Set([DEV3_AGENT_ID, ...DEFAULT_AGENTS.map((agent) => agent.id)]);

/**
 * The only form an agent may take in telemetry (telemetry rule 1): the id of one that ships with dev3, else `custom`.
 * Never its name: the user types it, for a built-in agent too.
 */
export function agentTelemetryId(agentId: string | null | undefined): string {
	if (!agentId) return "unknown";
	return KNOWN_IDS.has(agentId) ? agentId : "custom";
}
