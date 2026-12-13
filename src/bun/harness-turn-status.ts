/**
 * Moves a harness task's card as its turns start and end (H4a, design D3), and puts right a card
 * left in Agent is Working by a turn that no longer runs. The mapping is `harness/board.ts`.
 */
import { harnessTaskDataDir } from "../shared/project-storage";
import type { Project, Task } from "../shared/types";
import { agentPromptLedger } from "./agent-prompt-ledger";
import * as data from "./data";
import { harnessBoardMove, harnessIdleState, type HarnessTurnChange } from "./harness/board";
import { isOwnHarnessEnabled } from "./harness-visibility";
import { isDev3Variant } from "../shared/dev3-agent";
import { hookMoveKeepsCustomColumn } from "../shared/agent-hooks";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";
import { moveTask } from "./rpc-handlers";
import { recordTaskActivity } from "./task-activity";
import { raiseTurnAttention } from "./turn-attention";

const log = createLogger("harness-turn-status");

async function applyMove(project: Project, task: Task, change: HarnessTurnChange): Promise<void> {
	if (change.kind !== "idle") recordTaskActivity(task.id);
	const move = harnessBoardMove(change, task.status);
	if (!move) return;
	let updated = task;
	const keepCustomColumn = hookMoveKeepsCustomColumn(change.kind === "started" ? "UserPromptSubmit" : "Stop", move.status);
	if (task.status !== move.status || (task.customColumnId != null && !keepCustomColumn)) {
		updated = await moveTask({ taskId: task.id, projectId: project.id, newStatus: move.status, keepCustomColumn, ifStatus: task.status, skipQuestionsBadge: true });
	}
	if (move.attention && updated.status === move.status) await raiseTurnAttention(project, updated, move.attention);
}

/** Applies one turn change to the task's card, in arrival order with its other board moves. */
export function applyHarnessTurnChange(ids: { projectId: string; taskId: string }, change: HarnessTurnChange): Promise<void> {
	return agentPromptLedger
		.run(ids.taskId, async () => {
			const project = await data.getProject(ids.projectId);
			const task = await data.getTask(project, ids.taskId);
			if (isDev3Variant(task)) await applyMove(project, task, change);
		})
		.catch((error) => log.warn("Could not move a harness task's card", { taskId: ids.taskId.slice(0, 8), change: change.kind, error: String(error) }));
}

/** A card in Agent is Working whose turn no longer runs anywhere: dev3 died during it, or none ever ran. */
export async function reconcileHarnessTask(ids: { projectId: string; taskId: string }, dev3Home = DEV3_HOME): Promise<void> {
	if (!isOwnHarnessEnabled()) return;
	try {
		await agentPromptLedger.run(ids.taskId, async () => {
			const project = await data.getProject(ids.projectId);
			const task = await data.getTask(project, ids.taskId);
			if (!isDev3Variant(task) || task.status !== "in-progress") return;
			// Read in the queue: a turn that took the lock meanwhile has its own moves behind this one.
			const idle = harnessIdleState(harnessTaskDataDir(dev3Home, project, task.id));
			if (idle) await applyMove(project, task, idle);
		});
	} catch (error) {
		log.warn("Could not put a harness task's card right", { taskId: ids.taskId.slice(0, 8), error: String(error) });
	}
}

/**
 * At boot: put the card right, then send what dev3 left queued in the task's inbox (H4a-2). The send is
 * not awaited: boot must not wait on account listing, a worker hand-off and the lock for every task.
 */
export async function recoverHarnessTask(ids: { projectId: string; taskId: string }, dev3Home = DEV3_HOME): Promise<void> {
	await reconcileHarnessTask(ids, dev3Home);
	void import("./rpc-handlers/harness-conversation")
		.then(({ drainHarnessInbox }) => drainHarnessInbox(ids))
		.catch((error) => log.warn("Could not send a harness task's queued messages", { taskId: ids.taskId.slice(0, 8), error: String(error) }));
}
