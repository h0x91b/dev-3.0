/**
 * Moves a card for a terminal agent's hook. The first try is an ordinary move, so on a free board nothing differs from
 * one; a board that stays busy hands the status to `card-delivery.ts` instead of failing the hook.
 */
import { deliverStatus, onItsWay, raiseQuestionsBadgeEarly, settleEarlyQuestionsBadge, waitingStatus } from "./card-delivery";
import { FileLockTimeoutError } from "./file-lock";
import { terminalIsSecondary } from "./harness-sender";
import { trackCardMove } from "./pending-card-moves";
import { moveTask } from "./rpc-handlers";
import type { Task, TaskStatus } from "../shared/types";

/** A move that takes longer than this no longer holds back the red badge of a question. */
const BADGE_WAIT_MS = 1_000;

export interface TerminalMove {
	newStatus: TaskStatus;
	keepCustomColumn?: boolean;
	/** The status guard of the first try; a later one only moves a card nobody else moved. */
	ifStatus: string;
	skipQuestionsBadge?: boolean;
	usageLimit?: Task["usageLimit"];
	turnFailure?: Task["turnFailure"];
}

/**
 * `stored` is the card as read, `move` what its agent wants, judged by {@link onItsWay}. Returns the card as moved, or
 * as it will stand when the board is busy. Any other error is the caller's. `held` calls a late move off.
 */
export async function moveTerminalCard(stored: Task, move: TerminalMove, held: (task: Task) => boolean = () => false): Promise<Task> {
	const { newStatus, usageLimit, turnFailure } = move;
	const asks = newStatus === "user-questions" && !move.skipQuestionsBadge && onItsWay(stored).status !== "user-questions";
	const waiting = waitingStatus(stored);
	if (!waiting) {
		const early = asks ? setTimeout(() => raiseQuestionsBadgeEarly(stored), BADGE_WAIT_MS) : undefined;
		try {
			const moved = await trackCardMove(moveTask({ taskId: stored.id, projectId: stored.projectId, ...move }));
			if (asks) settleEarlyQuestionsBadge(stored.id, moved.status === "user-questions");
			return moved;
		} catch (error) {
			if (!(error instanceof FileLockTimeoutError)) {
				if (asks) settleEarlyQuestionsBadge(stored.id, false);
				throw error;
			}
		} finally {
			clearTimeout(early);
		}
	}
	// A waiting status that takes the card out of its custom column still has to.
	const keepColumn = Boolean(move.keepCustomColumn) && (waiting?.keepColumn ?? true);
	const { settled } = deliverStatus(stored.id, {
		projectId: stored.projectId,
		status: newStatus,
		keepColumn,
		from: stored,
		questionsBadge: !move.skipQuestionsBadge,
		...(usageLimit ? { usageLimit } : {}),
		...(turnFailure ? { turnFailure } : {}),
		owns: (task) => !terminalIsSecondary(task) && !held(task),
	});
	void trackCardMove(settled);
	if (asks) raiseQuestionsBadgeEarly(stored);
	else if (newStatus !== "user-questions") settleEarlyQuestionsBadge(stored.id, false);
	return onItsWay(stored);
}
