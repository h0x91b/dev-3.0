import { isPullRequestFinished, type ReviewedPullRequest, type Task, type TaskPRBadgeInfo } from "../../shared/types";
import { isTrustedStoredPrState, trustedPrStatusCache } from "../../shared/task-pull-requests";

export type PRIdentity = Pick<TaskPRBadgeInfo, "number" | "url">;

interface ReportedPRState {
	number: number | null | undefined;
	state: string | null | undefined;
}

/**
 * Whether the PR a surface shows is still the branch's live PR. The first source
 * that reports a state for that same number decides; no report counts as live,
 * so an offline inspector keeps offering exactly what it offered before.
 */
export function isLivePullRequest(prNumber: number | null | undefined, reports: Array<ReportedPRState | null | undefined>): boolean {
	if (prNumber == null) return false;
	return !isPullRequestFinished(reportedPRState(prNumber, reports));
}

/** GitHub's state for that PR number from the first source that reports one; null when none does. */
export function reportedPRState(prNumber: number, reports: Array<ReportedPRState | null | undefined>): string | null {
	return reports.find((report) => report?.number === prNumber && report.state)?.state ?? null;
}

export function samePRIdentity(left: TaskPRBadgeInfo | null | undefined, right: PRIdentity): boolean {
	return left?.number === right.number && left.url === right.url;
}

/**
 * The PR badge a task carries on its own, with no network at all: sticky
 * `prNumber`/`prUrl` for identity plus the `prStatusCache` the backend prWatch
 * activity persists. Every status field falls back to null, so a task whose PR
 * nothing has polled yet yields an identity-only badge rather than nothing.
 */
export function taskPRBadgeFromStoredData(task: Task, identity?: PRIdentity): TaskPRBadgeInfo | null {
	const cache = trustedPrStatusCache(task);
	const sticky = task.prNumber != null && task.prUrl ? { number: task.prNumber, url: task.prUrl } : undefined;
	const cachedIdentity = cache?.url ? { number: cache.number, url: cache.url } : undefined;
	const pr = identity ?? sticky ?? cachedIdentity;
	if (!pr) return null;
	const cached = cache && samePRIdentity({ number: cache.number, url: cache.url }, pr) ? cache : null;
	return {
		number: pr.number,
		url: pr.url,
		autoMergeEnabled: cached?.autoMergeEnabled ?? null,
		ciStatus: cached?.ciStatus ?? null,
		reviewState: cached?.reviewState ?? null,
		reviewDecision: cached?.reviewDecision ?? null,
		unresolvedCount: cached?.unresolvedCount ?? null,
		mergeState: cached?.mergeState ?? null,
		// A card came without them, which is not the same as having none.
		checks: task.cardOnly ? undefined : cached?.checks ?? [],
		prTitle: cached?.prTitle ?? null,
		isDraft: cached?.isDraft ?? null,
		authorLogin: cached?.authorLogin ?? null,
		lastCommitAt: cached?.lastCommitAt ?? null,
	};
}

/** An in-session OPEN pushed before the task finished: no poll will ever correct it. */
function staleState(task: Task, badge: TaskPRBadgeInfo): boolean {
	const state = badge.mergeState?.state;
	return !!state && !isTrustedStoredPrState(task, state);
}

/** Stored data, with the fresher in-session fields of a same-PR entry kept. */
export function mergeTaskPRBadge(
	task: Task,
	identity: PRIdentity | undefined,
	existing: TaskPRBadgeInfo | undefined,
): TaskPRBadgeInfo | null {
	const stored = taskPRBadgeFromStoredData(task, identity);
	if (!stored) return null;
	if (!existing || !samePRIdentity(existing, stored)) return stored;
	return {
		...stored,
		autoMergeEnabled: existing.autoMergeEnabled ?? stored.autoMergeEnabled,
		ciStatus: existing.ciStatus ?? stored.ciStatus,
		reviewState: existing.reviewState ?? stored.reviewState,
		reviewDecision: existing.reviewDecision ?? stored.reviewDecision,
		unresolvedCount: existing.unresolvedCount ?? stored.unresolvedCount,
		mergeState: staleState(task, existing) ? stored.mergeState : existing.mergeState ?? stored.mergeState,
		checks: existing.checks && existing.checks.length > 0 ? existing.checks : stored.checks,
		prTitle: existing.prTitle ?? stored.prTitle,
		isDraft: existing.isDraft ?? stored.isDraft,
		authorLogin: existing.authorLogin ?? stored.authorLogin,
		lastCommitAt: existing.lastCommitAt ?? stored.lastCommitAt,
	};
}

/**
 * The PR an inspector shows: a live push wins; otherwise the PR the branch check
 * (or sticky task fields) names, carrying the stored status of that same PR.
 * Without the stored half, a merged PR read as "Unknown / no checks" until a
 * push arrived — which a failed refresh never delivers.
 */
export function inspectorPRBadge(
	task: Task,
	pushed: TaskPRBadgeInfo | null | undefined,
	branchStatus?: { prNumber: number | null; prUrl: string | null } | null,
): TaskPRBadgeInfo | null {
	if (pushed) return pushed;
	const identity = branchStatus?.prNumber != null
		? { number: branchStatus.prNumber, url: branchStatus.prUrl ?? "" }
		: task.prNumber != null
			? { number: task.prNumber, url: task.prUrl ?? "" }
			: undefined;
	if (!identity) return null;
	const cache = task.prStatusCache;
	if (!identity.url && cache?.number === identity.number && cache.url) identity.url = cache.url;
	return taskPRBadgeFromStoredData(task, identity);
}

export function hydrateTaskPRMap(
	tasks: Task[],
	previous = new Map<string, TaskPRBadgeInfo>(),
	identityOf?: (task: Task) => PRIdentity | undefined,
): Map<string, TaskPRBadgeInfo> {
	const next = new Map<string, TaskPRBadgeInfo>();
	for (const task of tasks) {
		const badge = mergeTaskPRBadge(task, identityOf?.(task), previous.get(task.id));
		if (badge) next.set(task.id, badge);
	}
	return next;
}

/** True when two badge maps are interchangeable, so a re-render can be skipped. */
export function samePRMap(a: Map<string, TaskPRBadgeInfo>, b: Map<string, TaskPRBadgeInfo>): boolean {
	if (a.size !== b.size) return false;
	for (const [taskId, badge] of a) {
		const other = b.get(taskId);
		if (!other) return false;
		if (badge === other) continue;
		const keys = Object.keys(badge) as (keyof TaskPRBadgeInfo)[];
		if (keys.length !== Object.keys(other).length) return false;
		for (const key of keys) {
			if (key === "checks") {
				if ((badge.checks?.length ?? 0) !== (other.checks?.length ?? 0)) return false;
				continue;
			}
			if (badge[key] !== other[key]) return false;
		}
	}
	return true;
}

/**
 * The reviewed PR a surface should link, or null when the task reviews none we
 * know of, or its own PR badge already opens that very PR — one PR, one chip.
 */
export function reviewedPrLink(task: Pick<Task, "reviewedPr">, ownPr: PRIdentity | null | undefined): ReviewedPullRequest | null {
	const reviewed = task.reviewedPr;
	if (!reviewed?.url) return null;
	return ownPr?.number === reviewed.number ? null : reviewed;
}
