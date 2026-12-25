import { describe, expect, it } from "vitest";
import { applyEarlierPullRequestStates, recordPullRequestSighting } from "../../shared/task-pull-requests";
import type { Task, TaskPRStatusCache } from "../../shared/types";

const SEEN = "2026-09-29T10:00:00.000Z";
const LATER = "2026-09-30T10:00:00.000Z";

function mergedCache(number: number, title: string): TaskPRStatusCache {
	return {
		number,
		url: `https://github.com/o/r/pull/${number}`,
		ciStatus: null,
		reviewState: null,
		unresolvedCount: null,
		mergeState: { mergeable: "UNKNOWN", status: "UNKNOWN", state: "MERGED" },
		checks: [],
		prTitle: title,
		isDraft: false,
		cachedAt: SEEN,
	};
}

type LedgerTask = Pick<Task, "prNumber" | "prUrl" | "prStatusCache" | "pullRequests">;

describe("recordPullRequestSighting", () => {
	it("starts the ledger with the first PR, writes nothing for a repeated sighting, and keeps the state a finished PR reached", () => {
		const ledger = recordPullRequestSighting({}, { number: 7, url: "https://github.com/o/r/pull/7", state: "open" }, SEEN);

		expect(ledger).toEqual([{ number: 7, url: "https://github.com/o/r/pull/7", state: "OPEN", firstSeenAt: SEEN }]);

		const task: LedgerTask = {
			prNumber: 7,
			prUrl: "https://github.com/o/r/pull/7",
			pullRequests: [{ number: 7, url: "https://github.com/o/r/pull/7", state: "OPEN", firstSeenAt: SEEN }],
		};

		expect(recordPullRequestSighting(task, { number: 7, url: "https://github.com/o/r/pull/7", state: "OPEN" }, LATER)).toBeNull();

		const finished = recordPullRequestSighting(task, { number: 7, url: "https://github.com/o/r/pull/7", state: "MERGED", title: "First" }, LATER);
		expect(finished).toEqual([{ number: 7, url: "https://github.com/o/r/pull/7", state: "MERGED", title: "First", firstSeenAt: SEEN }]);
	});

	it("records the replaced PR from the fields about to be overwritten, never borrowing another PR's cached state", () => {
		// A task an older build tracked: legacy fields only, no ledger yet.
		const task: LedgerTask = {
			prNumber: 7,
			prUrl: "https://github.com/o/r/pull/7",
			prStatusCache: mergedCache(7, "First"),
		};

		const ledger = recordPullRequestSighting(task, { number: 9, url: "https://github.com/o/r/pull/9", state: "OPEN" }, LATER);

		expect(ledger).toEqual([
			{ number: 7, url: "https://github.com/o/r/pull/7", state: "MERGED", title: "First", firstSeenAt: LATER },
			{ number: 9, url: "https://github.com/o/r/pull/9", state: "OPEN", firstSeenAt: LATER },
		]);

		const stranger: LedgerTask = { prNumber: 7, prUrl: "https://github.com/o/r/pull/7", prStatusCache: mergedCache(5, "Other") };
		expect(recordPullRequestSighting(stranger, { number: 9, url: "https://github.com/o/r/pull/9" }, SEEN)?.[0]).toEqual({ number: 7, url: "https://github.com/o/r/pull/7", firstSeenAt: SEEN });
	});
});

describe("refreshing earlier PRs", () => {
	const entry = (number: number, state: string | null) => ({ number, url: `u${number}`, ...(state ? { state } : {}), firstSeenAt: SEEN });
	const task = { prNumber: 5, pullRequests: [entry(1, "MERGED"), entry(2, "CLOSED"), entry(3, "OPEN"), entry(4, null), entry(5, "OPEN")] };

	it("writes fresh states onto earlier PRs only, never undoing a merge or touching the current PR", () => {
		const states = new Map([
			[1, { number: 1, url: "u1", state: "CLOSED" }],
			[3, { number: 3, url: "u3", state: "MERGED", title: "Third" }],
			[5, { number: 5, url: "u5", state: "MERGED" }],
			[9, { number: 9, url: "u9", state: "MERGED" }],
		]);
		expect(applyEarlierPullRequestStates(task, states)).toEqual([
			entry(1, "MERGED"), entry(2, "CLOSED"), { ...entry(3, "MERGED"), title: "Third" }, entry(4, null), entry(5, "OPEN"),
		]);
		expect(applyEarlierPullRequestStates(task, new Map([[3, { number: 3, url: "u3", state: "OPEN" }]]))).toBeNull();
	});

	it("skips an answer from another repository's PR with the same number, and never rewrites the URL", () => {
		expect(applyEarlierPullRequestStates(task, new Map([[3, { number: 3, url: "other/u3", state: "MERGED" }]]))).toBeNull();
		expect(applyEarlierPullRequestStates(task, new Map([[3, { number: 3, url: "U3", state: "MERGED" }]]))?.[2]).toEqual(entry(3, "MERGED"));
	});
});
