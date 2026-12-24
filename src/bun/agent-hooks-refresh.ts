/**
 * Re-assert dev3's Claude hooks right before a prompt is typed into an agent.
 *
 * Hooks are installed once at launch, but `.claude/settings.local.json` is not
 * ours: Claude Code rewrites the whole file from its own in-memory snapshot when
 * the user answers a permission or `.mcp.json` prompt, and an MCP server or a
 * user hook can rewrite it too. A snapshot taken before our hooks landed puts
 * the file back without them, and the task then silently stops moving between
 * columns for the rest of the session.
 *
 * Sending a prompt is the one moment that is both frequent and free: the write
 * is skipped entirely when the file already carries our hooks, so the steady
 * state costs one read.
 *
 * Claude only. Codex loads dev3 hooks from its config.toml snapshot at launch
 * and omp loads its status extension once at launch; rewriting either file
 * does not refresh a running session. Restart the agent itself, not only the
 * dev3 app that preserves its terminal.
 */

import { excludeTaskClaudeSettings } from "./claude-config-git";
import type { AgentFamily, Task } from "../shared/types";
import { getPrimaryStopTarget } from "../shared/types";
import { createLogger } from "./logger";
import { taskRunningAgentIds } from "../shared/task-running-agent";
import { getAgentAdapter } from "../shared/agent-adapters/registry";
import { isDev3OwnedFolder, writeClaudeHooks } from "../shared/agent-hooks";
import { findConfig, getAllAgents } from "./agents";
import { getProject } from "./data";

const log = createLogger("agent-hooks-refresh");

/** The base command + declared CLI family of the task's agent, or null if unknown. */
export async function resolveTaskAgentHooks(
	task: Task,
): Promise<{ baseCommand: string; family?: AgentFamily } | null> {
	const { agentId, configId } = taskRunningAgentIds(task);
	if (!agentId) return null;
	const agent = (await getAllAgents()).find((a) => a.id === agentId);
	if (!agent) return null;
	const baseCommand = findConfig(agent, configId)?.baseCommandOverride || agent.baseCommand;
	if (!baseCommand) return null;
	return { baseCommand, family: agent.agentFamily };
}

/**
 * Re-install the Claude hooks for `task` if they are missing. Never throws and
 * never blocks the prompt: a failure here must not swallow the user's message.
 */
export async function refreshClaudeHooksForTask(task: Task): Promise<void> {
	try {
		// A folder dev3 does not own gets its hooks through `--settings`, which no
		// rewrite of the folder's settings file can drop.
		if (!task.worktreePath || !isDev3OwnedFolder(task.worktreePath)) return;

		const resolved = await resolveTaskAgentHooks(task);
		if (!resolved) return;

		const spec = getAgentAdapter(resolved.baseCommand, resolved.family).hooksSpec();
		if (spec?.kind !== "claude") return;

		const project = await getProject(task.projectId);
		const { written } = writeClaudeHooks(task.worktreePath, {
			stopTarget: getPrimaryStopTarget(project.autoReviewEnabled, task.taskType),
		});
		await excludeTaskClaudeSettings(task.worktreePath);
		if (written) {
			log.info("Claude hooks were missing before a prompt and got reinstalled", {
				taskId: task.id,
				worktreePath: task.worktreePath,
			});
		}
	} catch (err) {
		log.warn("refreshClaudeHooksForTask failed (non-fatal)", {
			taskId: task.id,
			error: String(err),
		});
	}
}
