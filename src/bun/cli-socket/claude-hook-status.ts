import type { Task } from "../../shared/types";
import { terminalIsSecondary } from "../harness-sender";
import { CLAUDE_TOOL_STATUS_EVENTS, type ClaudeToolStatusEvent } from "../../shared/claude-status-hook";
import { hookEventStartsTurn, hookMoveKeepsCustomColumn } from "../../shared/agent-hooks";
import { agentApprovals } from "../agent-approval-state";
import { heldForOtherPane } from "./held-for-other-pane";
import { onItsWay } from "../card-delivery";
import { moveTerminalCard } from "../terminal-card-move";
import { permissionRegistry } from "../permission-requests/registry";
import { noteClaudeHook } from "../claude-lifecycle-shadow";
import { scheduleBackgroundExpiry } from "./background-agent-expiry";
import type { Handler } from "./shared";
import { resolveTaskFromParams } from "./task-resolution";

export const applyClaudeHookStatus: Handler = (params) => agentApprovals.run(String(params.taskId), async () => {
	const event = params.event as ClaudeToolStatusEvent | "UserPromptSubmit";
	if (event !== "UserPromptSubmit" && !CLAUDE_TOOL_STATUS_EVENTS.includes(event)) throw new Error("Unsupported Claude status event");
	const { task: stored } = await resolveTaskFromParams(params);
	const task = onItsWay(stored);
	noteClaudeHook({ taskId: task.id, sessionId: params.sessionId, event, agentId: params.agentId });
	if (event === "SubagentStop" && typeof params.sessionId === "string" && typeof params.agentId === "string") permissionRegistry.agentStopped(task.id, params.sessionId, params.agentId);
	try {
		const sessionId = typeof params.sessionId === "string" ? params.sessionId : undefined;
		const target = agentApprovals.apply(task.id, task.status, event, {
			sessionId,
			agentId: typeof params.agentId === "string" && params.agentId ? params.agentId : undefined,
		});
		if (!target || terminalIsSecondary(task)) return task;
		const keepCustomColumn = hookMoveKeepsCustomColumn(hookEventStartsTurn(event), target);
		if (target === task.status && (keepCustomColumn || task.customColumnId == null)) return task;
		const held = (card: Task) => heldForOtherPane(card, target, [sessionId ?? null], event);
		if (held(task)) return task;
		return await moveTerminalCard(stored, { newStatus: target, keepCustomColumn, ifStatus: task.status }, held);
	} finally {
		scheduleBackgroundExpiry(task.id, task.projectId);
	}
});
