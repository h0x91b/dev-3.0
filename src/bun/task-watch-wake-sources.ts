/**
 * What the Task Watch wake reads: <seq:3102>'s snapshot of a parent's watched tasks with
 * <seq:3103>'s memory overlaid, mapped onto the wake rules' input. Read-only, like both.
 */

import { annotateWatchSnapshot, watchedTargets, watchTargetKey, type WatchMemoryFile } from "../shared/task-watch-memory";
import { wakeTargetFromWatchItem, type WakeTargetInput } from "../shared/task-watch-wake";
import { loadWatchMemory, onWatchMemoryChanged } from "./task-watch-memory";
import { loadTaskWatchSnapshot } from "./task-watch-snapshot";
import type { WakeParentRef } from "./task-watch-wake";

export async function wakeTargetsFromSnapshot(ref: WakeParentRef, now: number): Promise<WakeTargetInput[]> {
	const box: { memory: WatchMemoryFile | null } = { memory: null };
	const snapshot = await loadTaskWatchSnapshot({
		parentRef: ref.parentTaskId,
		projectId: ref.projectId,
		now,
		watchMemory: async (parentTaskId) => {
			box.memory = await loadWatchMemory(parentTaskId);
			const { explicit, muted } = watchedTargets(box.memory);
			return { followed: explicit, muted: new Set(muted.map(watchTargetKey)) };
		},
	});
	const remembered = box.memory;
	return annotateWatchSnapshot(snapshot, remembered, now).items.map((item) =>
		wakeTargetFromWatchItem(item, remembered?.targets[watchTargetKey(item)]?.acked));
}

/** Memory writes (ack, snooze, next check) re-judge the parents at once instead of at the next board save. */
export function watchMemoryChangeFeed(note: () => void): () => void {
	return onWatchMemoryChanged(() => note());
}
