import type { ScheduledMessageAuthor } from "./types";

/** A PR event an agent can subscribe to with `dev3 pr watch`. */
export const PR_WATCH_UNTIL = ["ci", "merged"] as const;
export type PrWatchUntil = (typeof PR_WATCH_UNTIL)[number];

/** What `--until` may ask for: one stored kind, or both at once. */
export const PR_WATCH_REQUESTS = [...PR_WATCH_UNTIL, "ci,merged"] as const;
export type PrWatchRequest = (typeof PR_WATCH_REQUESTS)[number];

/** Parses `--until`: a comma list of stored kinds, in either order; null for anything else. */
export function parsePrWatchUntil(raw: string): PrWatchRequest | null {
	const items = raw.split(",").map((item) => item.trim());
	const kinds = new Set<PrWatchUntil>();
	for (const item of items) {
		if (!(PR_WATCH_UNTIL as readonly string[]).includes(item)) return null;
		kinds.add(item as PrWatchUntil);
	}
	if (kinds.has("ci") && kinds.has("merged")) return "ci,merged";
	return kinds.has("ci") ? "ci" : "merged";
}

/** One subscription on a task's PR; the app messages the agent once the event happens. */
export interface PrWatch {
	id: string;
	until: PrWatchUntil;
	/** Only on `until: ci`: a ci watch already ends on merge or close, so this records that both were asked for. It drives the `--list` label, the remaining-watch line and the re-watch hint. Older app versions read it as a plain ci watch. */
	alsoMerged?: true;
	prNumber: number;
	/** Local HEAD at subscribe time, moved to the PR head when the agent pushes again. */
	headSha: string;
	createdAt: string;
	/** `until: merged` only: the head whose CI failure was already reported. */
	failedNotifiedHead?: string;
	/** The first sample that looked finished (`at`: ms); a verdict needs the same head and total again a poll later. */
	ciSeen?: { head: string; total: number; at: number };
	/** When a sample first said CLOSED (ms); "closed" is told only once a poll later still says so, as a merge can read CLOSED first. */
	closedSeenAt?: number;
	/** Remote tips of the task branch when the watch was made; a sample showing one of them is the old push, not news. */
	tipsAtSubscribe?: string[];
	/** The agent process that subscribed; the message goes to its pane, never to a sibling's. */
	author?: ScheduledMessageAuthor;
	/** The subscribing dev3 conversation on a task that also has a terminal. */
	chatId?: string;
	/**
	 * Polled by number and judged on GitHub's head: a PR named with `--pr <N>`, or an own PR
	 * the branch has moved on from since.
	 */
	pinned?: true;
	/** The PR was a draft at the last look; leaving draft is told once. */
	draft?: true;
	/** The current merge conflict was told; cleared once GitHub calls the PR mergeable again. */
	conflictNotified?: true;
}

/** Distinct pinned PRs one task may follow: each costs a GitHub read every poll. */
export const PR_WATCH_MAX_PINNED_PRS = 10;

/** The request this watch was made with, as `--until` spells it. */
export function prWatchLabel(watch: Pick<PrWatch, "until" | "alsoMerged">): PrWatchRequest {
	return watch.until === "ci" && watch.alsoMerged ? "ci,merged" : watch.until;
}

/** The watches that follow the task's own branch PR. */
export function branchPrWatches(watches: readonly PrWatch[] | null | undefined): PrWatch[] {
	return (watches ?? []).filter((watch) => !watch.pinned);
}

/** Every PR number the task follows by `--pr`, each once. */
export function pinnedPrNumbers(watches: readonly PrWatch[] | null | undefined): number[] {
	return [...new Set((watches ?? []).filter((watch) => watch.pinned).map((watch) => watch.prNumber))];
}

/** Error prefix that makes the CLI exit with `CLI_EXIT_CODE_PR_WATCH_NO_PR`. */
export const PR_WATCH_NO_PR_PREFIX = "pr-watch-no-pr: ";
/** Error prefix that makes the CLI exit with `CLI_EXIT_CODE_GITHUB_NO_ACCESS`. */
export const PR_WATCH_NO_ACCESS_PREFIX = "pr-watch-no-access: ";
/** Error prefix that makes the CLI exit with `CLI_EXIT_CODE_PR_WATCH_PR_FINISHED`. */
export const PR_WATCH_PR_FINISHED_PREFIX = "pr-watch-pr-finished: ";

/** What happened to the PR, as the agent is told. */
export type PrStatusNotice =
	| { kind: "ci-passed"; sha: string; totalChecks: number }
	| { kind: "ci-failed"; sha: string; failedCount: number; totalChecks: number }
	| { kind: "merged" }
	| { kind: "closed" }
	| { kind: "conflict" }
	| { kind: "ready" }
	| { kind: "new-commits"; sha: string };
