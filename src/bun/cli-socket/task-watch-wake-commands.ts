/**
 * `dev3 task watch notify on|off|status`: a coordinator's opt-in to Task Watch wakes.
 * Opting in writes only the coordinator's own wake file; it never changes a task.
 */

import { isCoordinatorTask } from "../../shared/types";
import { readWakeFile, setWakeOptIn } from "../task-watch-wake-store";
import { taskWatchWakeEngine, wakeParentLiveState } from "../task-watch-wake-live";
import type { WakeParentState } from "../../shared/task-watch-wake";
import type { Handler } from "./shared";
import { resolveTaskFromParams } from "./task-resolution";

export interface TaskWatchNotifyStatus {
	taskId: string;
	seq: number;
	enabled: boolean;
	since: string | null;
	/** False until the wake engine runs in this app (it needs the Task Watch snapshot). */
	running: boolean;
	parent: WakeParentState;
	lastDeliveryAt: string | null;
	delivered: number;
	blocked: string | null;
	pending: number;
	nextDueAt: string | null;
	lastError: string | null;
}

async function statusOf(taskId: string, seq: number, parent: WakeParentState): Promise<TaskWatchNotifyStatus> {
	const read = await readWakeFile(taskId);
	const file = read.kind === "ok" ? read.file : null;
	if (read.kind === "corrupt") throw new Error("This task's Task Watch wake file is unreadable; nothing was changed.");
	const engine = taskWatchWakeEngine();
	const live = engine?.status(taskId) ?? null;
	const delivered = file ? Object.values(file.delivered).reduce((sum, events) => sum + Object.keys(events).length, 0) : 0;
	return {
		taskId, seq,
		enabled: file?.optIn?.enabled ?? false,
		since: file?.optIn?.since ?? null,
		running: engine !== null,
		parent,
		lastDeliveryAt: file?.lastDeliveryAt ?? null,
		delivered,
		blocked: live?.blocked ?? null,
		pending: live?.pending ?? 0,
		nextDueAt: live?.nextDueAt ? new Date(live.nextDueAt).toISOString() : null,
		lastError: live?.lastError ?? null,
	};
}

export const taskWatchWakeHandlers: Record<string, Handler> = {
	"taskWatch.notify.get": async (params) => {
		const { project, task } = await resolveTaskFromParams(params);
		return statusOf(task.id, task.seq, await wakeParentLiveState(project, task));
	},
	"taskWatch.notify.set": async (params) => {
		if (typeof params.enabled !== "boolean") throw new Error("enabled must be true or false");
		const { project, task } = await resolveTaskFromParams(params);
		if (params.enabled && !isCoordinatorTask(task)) {
			throw new Error("Only a coordinator task can turn on Task Watch notices.");
		}
		await setWakeOptIn(task.id, project.id, params.enabled, new Date());
		taskWatchWakeEngine()?.noteChange();
		return statusOf(task.id, task.seq, await wakeParentLiveState(project, task));
	},
};
