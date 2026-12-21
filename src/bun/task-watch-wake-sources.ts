/**
 * What the Task Watch wake reads: the parent's annotated snapshot (<seq:3102> + <seq:3103>)
 * mapped onto the wake rules' input. Read-only, like both.
 */

import { watchTargetKey } from "../shared/task-watch-memory";
import { wakeTargetFromWatchItem, type WakeTargetInput } from "../shared/task-watch-wake";
import { loadWatchMemory, onWatchMemoryChanged } from "./task-watch-memory";
import { loadAnnotatedWatchSnapshot } from "./task-watch-memory-service";
import type { WakeParentRef } from "./task-watch-wake";

export async function wakeTargetsFromSnapshot(ref: WakeParentRef, now: number): Promise<WakeTargetInput[]> {
	const snapshot = await loadAnnotatedWatchSnapshot({ parentRef: ref.parentTaskId, projectId: ref.projectId, now });
	// The raw ack map: it also holds `next-check@<iso>` acks, which no snapshot event carries.
	const memory = await loadWatchMemory(snapshot.parent.taskId);
	return snapshot.items.map((item) => wakeTargetFromWatchItem(item, memory?.targets[watchTargetKey(item)]?.acked));
}

/** Memory writes (ack, snooze, next check) re-judge the parents at once instead of at the next board save. */
export function watchMemoryChangeFeed(note: () => void): () => void {
	return onWatchMemoryChanged(() => note());
}
