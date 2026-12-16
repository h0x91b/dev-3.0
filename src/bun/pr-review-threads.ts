import type { PROpenReviewThread, Task, TaskPrReviewPickup } from "../shared/types";

/** Repository roles whose review comments dev3 hands to an agent on its own. */
const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/**
 * On the first look at a PR, a comment older than this is history rather than news:
 * the update that ships this feature must not wake every task with an old thread.
 */
export const PR_REVIEW_FIRST_SIGHT_WINDOW_MS = 60 * 60_000;

function sameLogin(a: string | null, b: string | null): boolean {
	return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

/**
 * Does this unresolved thread wait on the task's agent? The agent writes as the PR
 * author, so a last comment by the author is its own reply, except a thread of one
 * comment: the user's own note on their PR. Anyone else must be a repository member
 * or an app; a stranger on a public repository does not get to steer the agent.
 */
export function threadAwaitsAgent(thread: PROpenReviewThread, prAuthor: string | null): boolean {
	const last = thread.lastComment;
	if (sameLogin(last.author, prAuthor)) return thread.commentCount <= 1;
	return last.isBot || TRUSTED_ASSOCIATIONS.has(last.association ?? "");
}

export interface ReviewThreadPickupPlan {
	/** Threads with a comment the agent has not been told about. */
	fresh: PROpenReviewThread[];
	/** Last-comment ids already handled that still matter, before `fresh` is added. */
	seen: string[];
}

/**
 * What the poll of one open PR means for the task: which threads are news. The seen
 * list only keeps comments that are still the last of a waiting thread, so a reply
 * from the agent drops its thread and a newer reviewer comment makes it news again.
 */
export function planReviewThreadPickup(input: {
	prNumber: number;
	prAuthor: string | null;
	threads: readonly PROpenReviewThread[];
	record: TaskPrReviewPickup | null | undefined;
	now: number;
}): ReviewThreadPickupPlan {
	const waiting = input.threads.filter((thread) => threadAwaitsAgent(thread, input.prAuthor));
	const firstSight = input.record?.prNumber !== input.prNumber;
	const known = new Set(firstSight ? [] : input.record!.seen);
	if (firstSight) {
		for (const thread of waiting) {
			const at = Date.parse(thread.lastComment.createdAt);
			if (!Number.isFinite(at) || input.now - at > PR_REVIEW_FIRST_SIGHT_WINDOW_MS) known.add(thread.lastComment.id);
		}
	}
	return {
		fresh: waiting.filter((thread) => !known.has(thread.lastComment.id)),
		seen: waiting.filter((thread) => known.has(thread.lastComment.id)).map((thread) => thread.lastComment.id),
	};
}

/** True when `seen` differs from what the task holds for this PR. */
export function pickupRecordChanged(record: TaskPrReviewPickup | null | undefined, prNumber: number, seen: readonly string[]): boolean {
	if (record?.prNumber !== prNumber) return true;
	const before = [...record.seen].sort();
	const after = [...seen].sort();
	return before.length !== after.length || before.some((id, i) => id !== after[i]);
}

/**
 * Is the agent free to take review work now? Not while it works, waits on the user's
 * answer, or an AI review runs; never on a review task (the PR is somebody else's).
 */
export function taskTakesReviewPickup(task: Task): boolean {
	if (task.draft || task.foreignCode || task.taskType === "pr-review" || !task.worktreePath) return false;
	return task.status === "review-by-user" || task.status === "review-by-colleague";
}
