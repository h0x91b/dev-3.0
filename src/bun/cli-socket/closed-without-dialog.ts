import type { Task } from "../../shared/types";
import { getTaskTitle } from "../../shared/types";
import type { ClosedTaskCloser } from "../../shared/agent-closed-task";
import { isHiddenHarnessTask } from "../harness-visibility";
import { pushAgentClosedTask } from "../rpc-handlers";
import { resolveAgentMessageSource } from "./task-resolution";
import { log } from "./shared";

async function closerOf(params: Record<string, unknown>, task: Task): Promise<ClosedTaskCloser> {
	const sourceTaskId = typeof params.sourceTaskId === "string" ? params.sourceTaskId.trim() : "";
	if (!sourceTaskId) return { kind: "outside" };
	if (sourceTaskId === task.id) return { kind: "self" };
	const source = await resolveAgentMessageSource(params, task.id);
	if (!source) return { kind: "outside" };
	return {
		kind: "task",
		taskId: source.taskId,
		projectId: source.projectId ?? task.projectId,
		seq: source.seq,
		...(source.variantIndex != null && source.seqShared ? { variantIndex: source.variantIndex } : {}),
		title: source.title ?? "",
	};
}

/**
 * Toast for a task that just reached Completed/Cancelled with no approval dialog
 * (`--force` self-completion, a raw socket move): without it the chime is the
 * user's only clue. Call it with the task the move returned; it never throws,
 * because the move itself already happened.
 */
export async function announceClosedWithoutDialog(params: Record<string, unknown>, task: Task | null | undefined): Promise<void> {
	if (!task || (task.status !== "completed" && task.status !== "cancelled")) return;
	if (isHiddenHarnessTask(task)) return;
	try {
		pushAgentClosedTask({
			taskId: task.id,
			projectId: task.projectId,
			seq: task.seq,
			...(task.variantIndex != null ? { variantIndex: task.variantIndex } : {}),
			title: getTaskTitle(task),
			status: task.status,
			by: await closerOf(params, task),
		});
	} catch (err) {
		log.warn("Could not announce a task closed without a dialog", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}
