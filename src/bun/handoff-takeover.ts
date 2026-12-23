/**
 * The parts of a "+ Agent" handoff that act on the agent it comes from: which pane's
 * conversation is retold, and closing that agent once the new one has taken over.
 * See `decisions/2026/12/08/choose-the-main-agent-pane.md`.
 */

import type { SpawnAgentResult } from "../shared/conversation-handoff-model";
import { mainPaneEntry } from "../shared/main-pane-entry";
import type { PaneSessionEntry, Project, Task } from "../shared/types";
import { resolveAgentExitTargets } from "./agent-graceful-exit";
import * as data from "./data";
import { captureExitBinding, exitBindingRefusal, extraAgentLabel, scheduleExtraAgentExit } from "./extra-agent-exit";
import type { ExitBinding } from "./extra-agent-exit-state";
import { createLogger } from "./logger";
import { primaryChat } from "./harness-sender";
import { canBeMainAgent } from "./main-agent";

const log = createLogger("handoff-takeover");

/** The live agent pane a handoff was asked to come from, with a conversation of its own to retell. */
export function handoffSourceEntry(panes: readonly PaneSessionEntry[], paneId: string): PaneSessionEntry {
	const entry = panes.find((pane) => pane.paneId === paneId && canBeMainAgent(pane));
	if (!entry) throw new Error(`Pane ${paneId} is not a running agent pane of this task. Nothing was started.`);
	if (!entry.sessionId) throw new Error(`The agent in pane ${paneId} has no recorded conversation yet, so there is nothing of its own to hand over. Nothing was started.`);
	return entry;
}

export interface SourceExitTarget {
	paneId: string;
	entry: PaneSessionEntry;
	binding: ExitBinding;
}

/** Bound before the split, so the exit later reaches the agent that was retold and nobody else. */
export async function sourceExitTarget(task: Task, entry: PaneSessionEntry): Promise<SourceExitTarget> {
	const target = (await resolveAgentExitTargets(task)).find((candidate) => candidate.paneId === entry.paneId);
	if (!target) throw new Error(`The agent in pane ${entry.paneId} is no longer running, so it cannot be closed after the handoff. Nothing was started.`);
	return { paneId: target.paneId, entry, binding: await captureExitBinding(task, target) };
}

/**
 * Schedule the handed-off agent's exit, the same way `dev3 agent exit` does: it quits once its
 * current turn is over and its conversation stays on disk. Never the main agent, which would leave
 * the task without one; that happens only when the new one did not take the role over.
 */
export async function closeHandoffSource(project: Project, taskId: string, target: SourceExitTarget): Promise<SpawnAgentResult["closingSource"]> {
	const current = await data.getTask(project, taskId);
	// With a chat primary the terminal's main pane is a former main agent, not the main one.
	if (!primaryChat(current) && mainPaneEntry(current.sessionState?.panes ?? [])?.paneId === target.paneId) {
		log.warn("The handoff source is still the main agent; it is left running", { taskId: taskId.slice(0, 8), paneId: target.paneId });
		return null;
	}
	const refusal = await exitBindingRefusal(current, target.paneId, target.binding);
	if (refusal) {
		log.warn("The handoff source changed before it could be closed; it is left running", { taskId: taskId.slice(0, 8), paneId: target.paneId, refusal });
		return null;
	}
	scheduleExtraAgentExit(current, target.paneId, { self: false, binding: target.binding });
	return { paneId: target.paneId, agent: await extraAgentLabel(target.entry) };
}
