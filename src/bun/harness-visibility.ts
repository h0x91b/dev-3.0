import type { Task } from "../shared/types";

/**
 * Whether harness tasks (`Task.agentHost: "harness"`) exist for this process.
 *
 * `experimentalOwnHarness` off means hidden: the bun read seam (`data.ts`), the
 * push seam and the notification seam all ask here. A module cache, refreshed at
 * boot and on every settings save, like Focus Mode — the read seam runs many
 * times a second and must not touch `settings.json`. See
 * `decisions/2026/12/09/own-harness-design.md`, D5.
 */
let ownHarnessEnabled = false;

/** Ids of every harness task `data.ts` has read, per project — the push seam drops id-only events for them. */
const harnessTaskIdsByProject = new Map<string, Set<string>>();

export function setOwnHarnessEnabled(enabled: boolean): void {
	ownHarnessEnabled = enabled;
}

export function isOwnHarnessEnabled(): boolean {
	return ownHarnessEnabled;
}

export function isHarnessTask(task: Pick<Task, "agentHost">): boolean {
	return task.agentHost === "harness";
}

/** True when `task` must not be seen: a harness task while the setting is off. */
export function isHiddenHarnessTask(task: Pick<Task, "agentHost">): boolean {
	return !ownHarnessEnabled && isHarnessTask(task);
}

export function rememberHarnessTaskIds(projectId: string, ids: Iterable<string>): void {
	const set = new Set(ids);
	if (set.size === 0) harnessTaskIdsByProject.delete(projectId);
	else harnessTaskIdsByProject.set(projectId, set);
}

/** True for the id of a harness task while the setting is off. */
export function isHiddenHarnessTaskId(taskId: unknown): boolean {
	if (ownHarnessEnabled || typeof taskId !== "string") return false;
	for (const ids of harnessTaskIdsByProject.values()) if (ids.has(taskId)) return true;
	return false;
}

/** Push payloads name a task as `task`, `taskId` or both; any hidden one drops the event. */
export function pushNamesHiddenHarnessTask(payload: unknown): boolean {
	if (ownHarnessEnabled || !payload || typeof payload !== "object") return false;
	const record = payload as { task?: Partial<Task> | null; taskId?: unknown };
	if (record.task && typeof record.task === "object" && (record.task.agentHost === "harness" || isHiddenHarnessTaskId(record.task.id))) {
		return true;
	}
	return isHiddenHarnessTaskId(record.taskId);
}

export function _resetHarnessVisibility(): void {
	ownHarnessEnabled = false;
	harnessTaskIdsByProject.clear();
}
