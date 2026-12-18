import type { Task, TaskPriority } from "../../shared/types";
import type { TFunction } from "../i18n";
import { api } from "../rpc";
import type { AppAction } from "../state";
import { toast } from "../toast";

/**
 * The one write path behind every priority badge. The RPC changes this one task
 * (variants keep their own priority) and broadcasts `taskUpdated`; `dispatch`, when
 * the caller has one, only makes the change land before that push does. Resolves to false on failure,
 * after the error toast, so a caller holding a local copy can roll it back.
 */
export async function setTaskPriority(
	target: { taskId: string; projectId: string },
	priority: TaskPriority,
	t: TFunction,
	dispatch?: (action: AppAction) => void,
): Promise<boolean> {
	try {
		const changed: Task[] = await api.request.setTaskPriority({ ...target, priority });
		if (dispatch) for (const task of changed) dispatch({ type: "updateTask", task });
		return true;
	} catch (err) {
		toast.error(t("priority.failedSet", { error: String(err) }), { taskId: target.taskId });
		return false;
	}
}
