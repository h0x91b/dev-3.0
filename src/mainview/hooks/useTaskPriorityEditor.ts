import { useEffect, useState } from "react";
import { DEFAULT_PRIORITY, type Task, type TaskPriority } from "../../shared/types";
import { useT } from "../i18n";
import type { AppAction } from "../state";
import { setTaskPriority } from "../utils/setTaskPriority";

interface PriorityTarget {
	taskId: string;
	projectId: string;
}

/**
 * Priority for a surface that holds a snapshot of the task rather than the live
 * board state — a dialog's subject card, the archived task modal. The value moves
 * optimistically on a pick, rolls back if the write fails, and follows any
 * `taskUpdated` push for that task while the surface is open. `change` is
 * undefined without a target, which leaves the badge read-only.
 */
export function useTaskPriorityEditor(
	target: PriorityTarget | undefined,
	initial: TaskPriority | undefined,
	dispatch?: (action: AppAction) => void,
): [TaskPriority | undefined, ((priority: TaskPriority) => Promise<void>) | undefined] {
	const t = useT();
	const [priority, setPriority] = useState(initial);
	const taskId = target?.taskId;
	const projectId = target?.projectId;

	useEffect(() => {
		if (!taskId) return;
		const onTaskUpdated = (e: Event) => {
			const task = (e as CustomEvent<{ task?: Task }>).detail?.task;
			if (task?.id === taskId) setPriority(task.priority ?? DEFAULT_PRIORITY);
		};
		window.addEventListener("rpc:taskUpdated", onTaskUpdated);
		return () => window.removeEventListener("rpc:taskUpdated", onTaskUpdated);
	}, [taskId]);

	if (!taskId || !projectId) return [priority, undefined];
	const change = async (next: TaskPriority) => {
		const previous = priority;
		setPriority(next);
		if (!await setTaskPriority({ taskId, projectId }, next, t, dispatch)) setPriority(previous);
	};
	return [priority, change];
}
