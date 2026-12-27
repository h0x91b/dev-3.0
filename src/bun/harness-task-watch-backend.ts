/**
 * The Task Watch backend a coordinator's native `task_watch` tool and digest answer from: exactly the snapshot and
 * memory functions `dev3 task watch` runs behind its socket, so the tool, the digest and the CLI read one state.
 */
import type { TaskWatchBackend } from "./harness-task-watch";
import { applyWatchMemory, loadAnnotatedWatchSnapshot } from "./task-watch-memory-service";

export const harnessTaskWatchBackend: TaskWatchBackend = {
	async view(parentRef, { includeClosed, now }) {
		const snapshot = await loadAnnotatedWatchSnapshot({ parentRef, includeClosed, now });
		return { items: snapshot.items, limits: snapshot.limits };
	},
	async apply(refs, op, now) {
		// The parent ref is always the turn's own task id, which is also who asks: a write for any other parent is refused.
		const result = await applyWatchMemory({ ...refs, requesterTaskId: refs.parentRef, bareSeqOnParentBoard: true }, op, now);
		return { changed: result.changed, targetTaskId: result.target.taskId, noticesOn: result.noticesOn };
	},
};
