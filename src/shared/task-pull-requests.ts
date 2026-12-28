import type { Task, TaskPullRequestRecord } from "./types";

export interface PullRequestSighting {
	number: number;
	url: string;
	state?: string | null;
	title?: string | null;
}

function isFinishedPrState(state: string | null | undefined): boolean {
	return state?.toUpperCase() === "MERGED" || state?.toUpperCase() === "CLOSED";
}

type LedgerTask = Pick<Task, "prNumber" | "prUrl" | "prStatusCache" | "pullRequests">;

function upsert(ledger: TaskPullRequestRecord[], sighting: PullRequestSighting, seenAt: string): boolean {
	const index = ledger.findIndex((entry) => entry.number === sighting.number);
	if (index === -1) {
		ledger.push({
			number: sighting.number,
			url: sighting.url,
			...(sighting.title ? { title: sighting.title } : {}),
			...(sighting.state ? { state: sighting.state.toUpperCase() } : {}),
			firstSeenAt: seenAt,
		});
		return true;
	}
	const entry = ledger[index];
	const next: TaskPullRequestRecord = {
		...entry,
		...(sighting.url && sighting.url !== entry.url ? { url: sighting.url } : {}),
		...(sighting.title && sighting.title !== entry.title ? { title: sighting.title } : {}),
		...(sighting.state && sighting.state.toUpperCase() !== entry.state ? { state: sighting.state.toUpperCase() } : {}),
	};
	if (next.url === entry.url && next.title === entry.title && next.state === entry.state) return false;
	ledger[index] = next;
	return true;
}

/**
 * The task's PR ledger after one sighting of its current PR, or null when nothing
 * changed. The PR being replaced is recorded first, from the fields about to be
 * overwritten, so a PR survives in the ledger once any version has seen it.
 */
export function recordPullRequestSighting(
	task: LedgerTask,
	sighting: PullRequestSighting,
	seenAt: string,
): TaskPullRequestRecord[] | null {
	const ledger = [...(task.pullRequests ?? [])];
	let changed = false;
	if (task.prNumber != null && task.prUrl && task.prNumber !== sighting.number) {
		const cache = task.prStatusCache?.number === task.prNumber ? task.prStatusCache : null;
		const saved = ledger.find((entry) => entry.number === task.prNumber)?.state;
		const cached = cache?.mergeState?.state ?? null;
		changed = upsert(ledger, {
			number: task.prNumber,
			url: task.prUrl,
			// A PR watch may have saved the merge or close after the cache last read OPEN.
			state: isFinishedPrState(saved) && !isFinishedPrState(cached) ? null : cached,
			title: cache?.prTitle ?? null,
		}, seenAt) || changed;
	}
	changed = upsert(ledger, sighting, seenAt) || changed;
	return changed ? ledger : null;
}

/**
 * Earlier PRs whose saved state may have moved on since the follow-up replaced them.
 * MERGED never changes; CLOSED can be reopened, so only a forced refresh re-reads it.
 */
export function earlierPullRequestsToRefresh(task: Pick<Task, "prNumber" | "pullRequests">, includeClosed: boolean): number[] {
	return (task.pullRequests ?? [])
		.filter((entry) => entry.number !== task.prNumber)
		.filter((entry) => entry.state !== "MERGED" && (includeClosed || entry.state !== "CLOSED"))
		.map((entry) => entry.number);
}

/**
 * The ledger with fresh GitHub states written onto its earlier PRs, or null when nothing
 * changed. The current PR is left alone: its live poll owns that entry. An answer whose
 * URL differs is another repository's PR with the same number (origin moved), so it is skipped.
 */
export function applyEarlierPullRequestStates(
	task: Pick<Task, "prNumber" | "pullRequests">,
	states: ReadonlyMap<number, PullRequestSighting>,
): TaskPullRequestRecord[] | null {
	const ledger = [...(task.pullRequests ?? [])];
	let changed = false;
	for (const [number, sighting] of states) {
		if (number === task.prNumber || sighting.number !== number) continue;
		const entry = ledger.find((candidate) => candidate.number === number);
		if (!entry || entry.state === "MERGED" || entry.url.toLowerCase() !== sighting.url.toLowerCase()) continue;
		changed = upsert(ledger, { ...sighting, url: entry.url }, "") || changed;
	}
	return changed ? ledger : null;
}

/**
 * The ledger with a merge or close a PR watch just saw, or null when nothing changed.
 * A PR the ledger does not hold (somebody else's, or another repository's with the same number) is never added.
 */
export function applyFinishedPullRequest(task: Pick<Task, "pullRequests">, sighting: PullRequestSighting): TaskPullRequestRecord[] | null {
	const ledger = [...(task.pullRequests ?? [])];
	const entry = ledger.find((candidate) => candidate.number === sighting.number);
	if (!isFinishedPrState(sighting.state) || !entry || entry.state === "MERGED" || entry.url.toLowerCase() !== sighting.url.toLowerCase()) return null;
	return upsert(ledger, { ...sighting, url: entry.url }, "") ? ledger : null;
}

/** The finished PRs a follow-up replaced, newest first. */
export function earlierPullRequests(task: Pick<Task, "prNumber" | "pullRequests"> & TaskWithStatus): TaskPullRequestRecord[] {
	return (task.pullRequests ?? []).filter((entry) => entry.number !== task.prNumber).reverse().map((entry) => trustedRecord(task, entry));
}

/**
 * Every PR the task has had, newest first. A task no newer build has touched yet
 * has no ledger, so its legacy fields stand in for it.
 */
export function allPullRequests(task: Pick<Task, "prNumber" | "prUrl" | "prStatusCache" | "pullRequests"> & TaskWithStatus): TaskPullRequestRecord[] {
	const ledger = task.pullRequests ?? [];
	if (ledger.length > 0 || task.prNumber == null || !task.prUrl) return [...ledger].reverse().map((entry) => trustedRecord(task, entry));
	const cache = task.prStatusCache?.number === task.prNumber ? trustedPrStatusCache(task) : null;
	return [{
		number: task.prNumber,
		url: task.prUrl,
		title: cache?.prTitle ?? null,
		state: cache?.mergeState?.state ?? null,
		firstSeenAt: "",
	}];
}

/** Is this PR the task's own work? A review task's ledger holds somebody else's. */
export function isOwnPullRequest(task: Parameters<typeof allPullRequests>[0] & Pick<Task, "foreignCode">, number: number): boolean {
	return !task.foreignCode && allPullRequests(task).some((pr) => pr.number === number);
}

/** The task's own PRs last seen open, except `number`. */
export function otherOpenPullRequests(task: Parameters<typeof isOwnPullRequest>[0], number: number): number[] {
	if (task.foreignCode) return [];
	return allPullRequests(task).filter((pr) => pr.number !== number && pr.state === "OPEN").map((pr) => pr.number);
}

/** MERGED is immutable, so the saved state is proof without a network read. */
export function savedPrMergedFromBranch(
	task: Pick<Task, "prNumber" | "prStatusCache">,
	branch: string | null | undefined,
): boolean {
	const cache = task.prStatusCache;
	return task.prNumber != null
		&& !!branch
		&& cache?.number === task.prNumber
		&& cache.mergeState?.state === "MERGED"
		&& cache.headRefName === branch;
}

/** Callers that know nothing about the task's column count as live. */
type TaskWithStatus = { status?: Task["status"] };

const FINISHED_TASK_STATUSES = new Set<Task["status"]>(["completed", "cancelled"]);

/**
 * Whether a stored PR state can still be believed. Nothing polls a finished task's
 * PR, so its last OPEN froze before the merge or close it was waiting on; only the
 * final states (MERGED, CLOSED) stay true forever.
 */
export function isTrustedStoredPrState(task: TaskWithStatus, state: string | null | undefined): boolean {
	if (!state) return false;
	return !task.status || !FINISHED_TASK_STATUSES.has(task.status) || state.toUpperCase() !== "OPEN";
}

function trustedRecord(task: TaskWithStatus, entry: TaskPullRequestRecord): TaskPullRequestRecord {
	return entry.state && !isTrustedStoredPrState(task, entry.state) ? { ...entry, state: null } : entry;
}

/**
 * The task's PR status cache with a stale (see {@link isTrustedStoredPrState}) merge
 * state dropped whole: its mergeable/status described an open PR that has since moved on.
 */
export function trustedPrStatusCache(task: Pick<Task, "prStatusCache"> & TaskWithStatus): Task["prStatusCache"] {
	const cache = task.prStatusCache;
	if (!cache?.mergeState?.state || isTrustedStoredPrState(task, cache.mergeState.state)) return cache;
	return { ...cache, mergeState: null };
}
