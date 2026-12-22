import type { Task } from "./types";
import { DEV3_AGENT_ID } from "./dev3-agent";

/** The agent a task runs: its own pick, else (no pick, worktree exists) the main pane's, i.e. the global default. */
export function taskRunningAgentIds(
	task: Pick<Task, "agentId" | "configId" | "worktreePath" | "sessionState">,
): { agentId: string | null; configId: string | null } {
	if (task.agentId) return { agentId: task.agentId, configId: task.configId ?? null };
	const pane = task.worktreePath ? task.sessionState?.panes?.[0] : undefined;
	return { agentId: pane?.agentId ?? null, configId: pane?.configId ?? null };
}

/**
 * The agent a task's identity row names: a chat that took over from the terminal, while the harness
 * is offered, else {@link taskRunningAgentIds}. Display only — hooks and launches keep the terminal's.
 */
export function taskShownAgentIds(
	task: Pick<Task, "agentId" | "configId" | "worktreePath" | "sessionState" | "primaryChatId" | "harnessChats">,
	offers: (agentId: string) => boolean,
): { agentId: string | null; configId: string | null } {
	const chat = task.primaryChatId ? task.harnessChats?.find((entry) => entry.id === task.primaryChatId) : undefined;
	if (chat && offers(DEV3_AGENT_ID)) return { agentId: DEV3_AGENT_ID, configId: chat.configId };
	return taskRunningAgentIds(task);
}
