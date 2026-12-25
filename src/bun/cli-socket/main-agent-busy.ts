import { mainPaneEntry } from "../../shared/main-pane-entry";
import type { Task } from "../../shared/types";
import { claudeSessionWatches } from "../claude-session-watch";
import { paneTurnOpen } from "../extra-agent-exit";

/**
 * The task's own agent is mid-turn, so a Stop from any other conversation (an extra pane,
 * a paneless session) must not end the run. A main agent back at its input without a
 * Stop (Escape) is not busy, or nothing would ever move the card.
 */
export function mainAgentBusyBeside(task: Task, stoppingPaneId: string | null): boolean {
	const main = mainPaneEntry(task.sessionState?.panes ?? []);
	if (!main?.paneId || main.paneId === stoppingPaneId) return false;
	return paneTurnOpen(task.id, main.paneId) && !claudeSessionWatches.isIdle(task.id, main.paneId, main.sessionId);
}
