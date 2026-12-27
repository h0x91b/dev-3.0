import type { HarnessApproval } from "./harness-conversation";

/** A permission question of a dev3 Agent task, as its coordinator's chat shows it. Only the user's click answers it. */
export interface TaskApproval {
	/** `taskId` names the conversation that asks: the answer goes there. */
	task: { projectId: string; taskId: string; seq: number; title: string };
	approval: HarnessApproval;
}
