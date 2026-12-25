import { hookMoveKeepsCustomColumn } from "../../shared/agent-hooks";
import { agentApprovals } from "../agent-approval-state";
import { onItsWay } from "../card-delivery";
import { terminalIsSecondary } from "../harness-sender";
import { moveTerminalCard } from "../terminal-card-move";
import { log } from "./shared";
import { resolveTaskFromParams } from "./task-resolution";

/**
 * Re-arm the one timer that lets a stopped parent's card leave Agent is Working when a
 * background agent's stop event never arrives. Call after every change to the task's state.
 */
export function scheduleBackgroundExpiry(taskId: string, projectId: string): void {
	const at = agentApprovals.nextExpiry(taskId);
	if (at === null) {
		agentApprovals.cancelExpiry(taskId);
		return;
	}
	agentApprovals.armExpiry(taskId, Math.max(0, at - Date.now()), () => {
		void agentApprovals.run(taskId, async () => {
			const { task: stored } = await resolveTaskFromParams({ taskId, projectId });
			const task = onItsWay(stored);
			const target = agentApprovals.expireStale(task.id, task.status);
			if (!terminalIsSecondary(task) && target && target !== task.status) {
				await moveTerminalCard(stored, { newStatus: target, keepCustomColumn: hookMoveKeepsCustomColumn(false, target), ifStatus: task.status });
			}
		}).then(
			() => scheduleBackgroundExpiry(taskId, projectId),
			(error) => {
				// A task that can no longer be resolved or moved would re-fire at once forever.
				agentApprovals.forgetTask(taskId);
				log.warn("Background agent expiry failed; dropped the task's approval state", { taskId: taskId.slice(0, 8), error: String(error) });
			},
		);
	});
}
