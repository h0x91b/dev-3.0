import { useEffect } from "react";
import type { Task } from "../../shared/types";
import { api } from "../rpc";

/** Task id → the start ref last asked about; a different ref (or a return to an old one) asks again. */
const askedThisSession = new Map<string, string | null>();

/** A review task created before `reviewedPr` was stored, whose PR nobody has looked up yet. */
export function needsReviewedPrLookup(task: Task): boolean {
	return !task.reviewedPr
		&& Boolean(task.existingBranch)
		&& (task.taskType === "pr-review" || task.foreignCode === true)
		&& askedThisSession.get(task.id) !== task.existingBranch;
}

/**
 * Asks the backend once per task and start ref per session to find and store the PR a legacy
 * review task reviews. The answer arrives as an ordinary `taskUpdated` push, so
 * every surface renders the same stored link; a miss simply shows no link.
 */
export function useReviewedPrBackfill(tasks: Task[]): void {
	useEffect(() => {
		for (const task of tasks) {
			// Seen with another ref (cleared included): forget, so coming back to a ref asks again.
			if (askedThisSession.has(task.id) && askedThisSession.get(task.id) !== task.existingBranch) askedThisSession.delete(task.id);
			if (!needsReviewedPrLookup(task)) continue;
			askedThisSession.set(task.id, task.existingBranch ?? null);
			api.request.resolveReviewedPr({ projectId: task.projectId, taskId: task.id }).catch(() => {});
		}
	}, [tasks]);
}

/** Test seam: forget which tasks were already asked about. */
export function resetReviewedPrBackfill(): void {
	askedThisSession.clear();
}
