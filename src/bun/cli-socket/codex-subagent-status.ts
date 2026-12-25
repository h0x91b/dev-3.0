/**
 * Codex runs a subagent inside its parent's session: every hook of it carries the parent's `session_id`, and `agent_id`
 * tells them apart. A subagent may outlive its parent's turn, so the card follows both. See
 * `decisions/2026/12/25/codex-subagents-hold-the-card.md`.
 */
import { hookMoveKeepsCustomColumn, type AgentStatusHookEvent } from "../../shared/agent-hooks";
import type { ClaudeToolStatusEvent } from "../../shared/claude-status-hook";
import type { Task, TaskStatus } from "../../shared/types";
import { agentApprovals, CODEX_BACKGROUND_STALE_MS } from "../agent-approval-state";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { getApprovalResumeStatus } from "../approval-resume-status";
import { onItsWay } from "../card-delivery";
import { codexTurnIsOver, codexTurnWatches } from "../codex-turn-watch";
import { terminalIsSecondary } from "../harness-sender";
import { moveTerminalCard } from "../terminal-card-move";
import { scheduleBackgroundExpiry } from "./background-agent-expiry";
import { heldForOtherPane } from "./held-for-other-pane";
import { mainAgentBusyBeside } from "./main-agent-busy";
import { log } from "./shared";
import { resolveTaskFromParams } from "./task-resolution";

interface CodexSubagentEvent {
	stored: Task;
	event: AgentStatusHookEvent;
	sessionId: string;
	agentId: string;
	paneId: string | null;
	toolName?: string;
	toolUseId?: string;
	/** The subagent's own rollout. */
	transcriptPath: string | null;
	parentTranscriptPath: string | null;
	/** Where the parent's finished turn sends the card. */
	stopTarget: TaskStatus;
}

/** What a subagent's event means for the card. A blocking question of its own is a wait like a permission menu. */
function statusEvent(event: AgentStatusHookEvent, toolName: string | undefined): ClaudeToolStatusEvent | null {
	switch (event) {
		case "SubagentStart":
		case "UserPromptSubmit":
			return "PreToolUse";
		case "PreToolUse":
			return /^(functions\.)?request_user_input$/.test(toolName ?? "") ? "PermissionRequest" : event;
		case "PostToolUse":
		case "PermissionRequest":
		case "SubagentStop":
			return event;
		// The parent's alone.
		case "SessionStart":
		case "Stop":
		case "Interrupt":
		case "SessionEnd":
			return null;
	}
}

/** One event of a subagent. It never speaks for its parent: no turn, prompt log or question of the parent changes. */
export function applyCodexSubagentEvent(input: CodexSubagentEvent): Promise<Task> {
	const { stored, event, sessionId, agentId, paneId, toolName, toolUseId, stopTarget } = input;
	const owner = { sessionId, agentId };
	return agentApprovals.run(stored.id, async () => {
		const task = onItsWay(stored);
		const mapped = statusEvent(event, toolName);
		if (!mapped) return task;
		if (event === "SubagentStop") {
			codexTurnWatches.endTurn(task.id, agentId);
			agentPromptLedger.agentCallsOver("codex", task.id, sessionId, agentId);
		} else if (event === "PreToolUse" || event === "PostToolUse" || event === "PermissionRequest") {
			agentPromptLedger.applyStatusHookGate({ taskId: task.id, sessionId, event, harness: "codex", paneId, toolName, toolUseId, agentId });
		}
		let target = agentApprovals.apply(task.id, task.status, mapped, owner, Date.now(), CODEX_BACKGROUND_STALE_MS);
		if (event !== "SubagentStop" && !agentApprovals.isQuiet(task.id)) followRollout(task, input);
		// dev3 restarted since the parent's Stop and forgot it: the parent's rollout still knows.
		if (!target && event === "SubagentStop" && task.status === "in-progress" && agentApprovals.isQuiet(task.id)
			&& input.parentTranscriptPath?.endsWith(`${sessionId}.jsonl`) && codexTurnIsOver(input.parentTranscriptPath)) target = stopTarget;
		if (!target || target === task.status || terminalIsSecondary(task)) return task;
		if (target !== "user-questions" && parentAwaitsUser(task, sessionId)) return task;
		// The lane of a finished turn, while the task's own agent in another pane is mid-turn.
		if (event === "SubagentStop" && target !== "in-progress" && mainAgentBusyBeside(task, paneId)) return task;
		const wanted = target;
		const held = (card: Task) => heldForOtherPane(card, wanted, [sessionId], event) || (wanted !== "user-questions" && parentAwaitsUser(card, sessionId));
		if (held(task)) return task;
		log.info("Codex subagent moves the card", { taskId: task.id.slice(0, 8), event, from: task.status, to: wanted });
		return moveTerminalCard(stored, { newStatus: wanted, keepCustomColumn: hookMoveKeepsCustomColumn(false, wanted), ifStatus: task.status }, held);
	}).finally(() => scheduleBackgroundExpiry(stored.id, stored.projectId));
}

/** The parent asked a question, waits for an approval or stopped on an error: its subagent's work answers none of them. */
function parentAwaitsUser(task: Task, sessionId: string): boolean {
	return task.status === "user-questions"
		&& (agentPromptLedger.questionPending(task.id) || getApprovalResumeStatus(`${task.id}:${sessionId}`) !== undefined);
}

/** A subagent that dies on an API error or is closed fires no `SubagentStop`. Its rollout still records the end. */
function followRollout(task: Task, input: CodexSubagentEvent): void {
	const { sessionId, agentId, transcriptPath } = input;
	if (!transcriptPath?.endsWith(`${agentId}.jsonl`)) return;
	codexTurnWatches.follow({ projectId: task.projectId, taskId: task.id, sessionId: agentId, parentSessionId: sessionId, transcriptPath }, {
		onGrowth: () => agentApprovals.backgroundHeard(task.id, { sessionId, agentId }, CODEX_BACKGROUND_STALE_MS),
		onEnd: () => agentPromptLedger.run(task.id, async () => {
			const { task: stored } = await resolveTaskFromParams({ projectId: task.projectId, taskId: task.id });
			await applyCodexSubagentEvent({ ...input, stored, event: "SubagentStop" });
		}),
	});
}

/** What the parent's own event does to the card once its subagents are counted in. */
export async function withCodexSubagents({ task, event, sessionId, target, paneId, stopTarget }: {
	task: Task;
	event: AgentStatusHookEvent;
	sessionId: string;
	target: TaskStatus | null;
	paneId: string | null;
	stopTarget: TaskStatus;
}): Promise<TaskStatus | null> {
	return agentApprovals.run(task.id, async () => {
		switch (event) {
			case "UserPromptSubmit":
			case "PreToolUse":
			case "PostToolUse":
			case "PermissionRequest": {
				const wanted = agentApprovals.apply(task.id, task.status, event, { sessionId });
				return wanted === "user-questions" && target !== null ? wanted : target;
			}
			case "Stop": {
				if (mainAgentBusyBeside(task, paneId)) {
					agentApprovals.stopBesideBusyMain(task.id, task.status, sessionId);
					return target;
				}
				const wanted = agentApprovals.stopParent(task.id, task.status, sessionId, stopTarget);
				return target !== null && target !== "user-questions" && (wanted === "in-progress" || wanted === "user-questions") ? wanted : target;
			}
			case "Interrupt":
				agentApprovals.clearParentWait(task.id, sessionId);
				return target;
			case "SessionEnd": {
				codexTurnWatches.endSubagents(task.id, sessionId);
				const lane = agentApprovals.stoppedLane(task.id);
				const ended = agentApprovals.endSession(task.id, sessionId);
				return target === null && lane && ended === lane && task.status !== lane && !parentAwaitsUser(task, sessionId) ? lane : target;
			}
			case "SessionStart":
			case "SubagentStart":
			case "SubagentStop":
				return target;
		}
	}).finally(() => scheduleBackgroundExpiry(task.id, task.projectId));
}
