import type { WatchEventRef } from "../shared/task-watch-memory";
import { TERMINAL_STATUSES, type Project, type Task } from "../shared/types";

/**
 * The events the watch snapshot sees on one task. Seam with the snapshot lane:
 * replaced by its `watchEventsFor` once that lands; until then only `closed` is
 * observed and acks name their events explicitly.
 */
export async function watchEventsFor(_project: Project, task: Task): Promise<{ closed: boolean; events: WatchEventRef[] }> {
	return { closed: TERMINAL_STATUSES.includes(task.status), events: [] };
}
