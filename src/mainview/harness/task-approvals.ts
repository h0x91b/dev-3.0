import type { TaskApproval } from "../../shared/task-approvals";
import { api } from "../rpc";
import { coordinatedRead } from "./coordinated-read";

const approvals = coordinatedRead<TaskApproval>({
	read: (projectId, taskId) => api.request.getTaskApprovals({ projectId, taskId }),
	events: new Set(["approval", "turn-started", "turn-ended", "restarted"]),
	concerns: (list, { id }) => list.some(({ task }) => task.taskId.startsWith(id)),
});

/** Permission questions of the tasks this coordinator started, oldest first; none in any other chat. */
export const useTaskApprovals = approvals.use;

/** Answers one for its own task; an answer given meanwhile in that task, or another window, wins. */
export async function decideTaskApproval(source: { projectId: string; taskId: string }, { task }: TaskApproval, binding: { parkedAt: string; argsHashes: string[] }, run: boolean): Promise<void> {
	try {
		await api.request.decideHarnessApproval({ projectId: task.projectId, taskId: task.taskId, ...binding, run });
	} finally {
		await approvals.refresh(source.projectId, source.taskId);
	}
}
