import { isDev3Variant } from "../shared/dev3-agent";
import type { Task } from "../shared/types";

/**
 * Whether dev3 tasks (`isDev3Variant`) exist for this process.
 *
 * `experimentalOwnHarness` off means hidden: the bun read seam (`data.ts`), the push seam and the notification seam
 * all ask here. A module cache, refreshed at boot and on every settings save, like Focus Mode — the read seam runs many
 * times a second and must not touch `settings.json`. See `decisions/2026/12/12/dev3-harness-is-a-launch-variant.md`.
 */
let ownHarnessEnabled = false;

/** Ids of every dev3 task `data.ts` has read, per project — the push seam drops id-only events for them. */
const dev3TaskIdsByProject = new Map<string, Set<string>>();

export function setOwnHarnessEnabled(enabled: boolean): void {
	ownHarnessEnabled = enabled;
}

export function isOwnHarnessEnabled(): boolean {
	return ownHarnessEnabled;
}

/** True when `task` must not be seen: a dev3 task while the setting is off. */
export function isHiddenHarnessTask(task: Pick<Task, "agentId">): boolean {
	return !ownHarnessEnabled && isDev3Variant(task);
}

export function rememberHarnessTaskIds(projectId: string, ids: Iterable<string>): void {
	const set = new Set(ids);
	if (set.size === 0) dev3TaskIdsByProject.delete(projectId);
	else dev3TaskIdsByProject.set(projectId, set);
}

/** True for the id of a dev3 task while the setting is off. */
export function isHiddenHarnessTaskId(taskId: unknown): boolean {
	if (ownHarnessEnabled || typeof taskId !== "string") return false;
	for (const ids of dev3TaskIdsByProject.values()) if (ids.has(taskId)) return true;
	return false;
}

/** Push payloads name a task as `task`, `taskId` or both; any hidden one drops the event. */
export function pushNamesHiddenHarnessTask(payload: unknown): boolean {
	if (ownHarnessEnabled || !payload || typeof payload !== "object") return false;
	const record = payload as { task?: Partial<Task> | null; taskId?: unknown };
	if (record.task && typeof record.task === "object" && (isDev3Variant(record.task) || isHiddenHarnessTaskId(record.task.id))) {
		return true;
	}
	return isHiddenHarnessTaskId(record.taskId);
}

export function _resetHarnessVisibility(): void {
	ownHarnessEnabled = false;
	dev3TaskIdsByProject.clear();
}
