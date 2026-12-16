import type { GitHubAccount, PRInfo, PROpenReviewThread, Project } from "../shared/types";
import { createLogger } from "./logger";
import { countUnresolvedReviewThreads } from "./rpc-handlers/pr-status";
import { GH_TIMEOUT_EXIT_CODE, GitHubGraphQLError, isNotAGitHubRepoError, queryGitHub, runGitHub, type PullRequestSnapshot } from "./github";
import { deniedRepositoryName, GitHubTimeoutError, isRepositoryDenied, PullRequestMissingError, RepositoryAccessError, RepositoryDeniedError } from "./github-read-errors";
import { readAsVisibleAccount, readerAccounts, type ReaderOptions } from "./github-reader";

const log = createLogger("github-pr-status");
const STATUS_TTL_MS = 60_000;
const REPOSITORY_TTL_MS = 5 * 60_000;
type Selection = Pick<Project, "githubAuthHost" | "githubAuthLogin">;
type Page<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type Check = { name?: string; status?: string; conclusion?: string | null; detailsUrl?: string; context?: string; state?: string; targetUrl?: string };

export interface GitHubPullRequestSummary {
	number: number;
	url: string;
	title: string;
	state: string;
	headRefName: string;
	headRefOid: string;
	isDraft: boolean;
	autoMergeRequest: { enabledAt: string } | null;
	mergeable: string;
	mergeStateStatus: string;
	reviewDecision: string | null;
	author: { login: string; name?: string | null } | null;
	statusCheckRollup: Check[] | null;
	unresolvedCount: number | null;
	/** Unresolved review threads; null when they could not all be read (or a metadata-only read). */
	openThreads?: PROpenReviewThread[] | null;
	/** Committer date of the head commit; absent from metadata-only reads. */
	lastCommitAt?: string | null;
}

type ApiThread = {
	id?: string;
	isResolved: boolean;
	isOutdated?: boolean;
	path?: string;
	line?: number | null;
	comments?: { totalCount?: number; nodes?: Array<{
		id?: string; url?: string; createdAt?: string; authorAssociation?: string | null;
		author?: { login?: string; __typename?: string } | null;
	}> };
};
type ApiPR = Omit<GitHubPullRequestSummary, "statusCheckRollup" | "unresolvedCount" | "openThreads"> & {
	mergedAt?: string | null;
	commits?: { nodes: { commit: { oid: string; committedDate?: string | null; statusCheckRollup: { contexts: Page<Check> } | null } }[] };
	reviewThreads?: Page<ApiThread>;
};
type PRResponse = { repository: { open?: { nodes: ApiPR[] }; known?: ApiPR | null } };

type Repository = { owner: string; name: string; host: string };
type Probe = { pr: GitHubPullRequestSummary | null; isGitHub: boolean; checkedAt: number };
type Entry<T> = { at: number; promise: Promise<T> };
const repositories = new Map<string, Entry<Repository | null> & { lastResolved?: Repository | null }>();
const statuses = new Map<string, Entry<Probe | null>>();
const snapshots = new Map<string, { at: number; pr: GitHubPullRequestSummary }>();
const lists = new Map<string, Entry<PRInfo[]>>();

function isDeniedRepositoryError(error: unknown): boolean {
	return error instanceof GitHubGraphQLError
		&& error.errors.some((item) => (item.type === "NOT_FOUND" || item.type === "FORBIDDEN") && item.path?.length === 1 && item.path[0] === "repository");
}

/** `queryGitHub` that tells "this account cannot see the repository" from any other failure. */
async function queryRepository<T>(account: GitHubAccount, repo: Repository, query: string, variables: Record<string, unknown>, signal: AbortSignal): Promise<T> {
	try { return await queryGitHub<T>(account, query, variables, signal); }
	catch (error) {
		if (isDeniedRepositoryError(error)) throw new RepositoryDeniedError(fullName(repo));
		throw error;
	}
}

const CHECK_FIELDS = `nodes {
  ... on CheckRun { name status conclusion detailsUrl }
  ... on StatusContext { context state targetUrl }
} pageInfo { hasNextPage endCursor }`;
const PR_METADATA_FIELDS = `number url title state mergedAt headRefName headRefOid isDraft
  author { login ... on User { name } }
  autoMergeRequest { enabledAt } mergeable mergeStateStatus reviewDecision`;
// The last comment's author decides whether a thread waits on the agent (`pr-review-threads.ts`).
const THREAD_FIELDS = `nodes {
  id isResolved isOutdated path line
  comments(last: 1) { totalCount nodes { id url createdAt authorAssociation author { login __typename } } }
} pageInfo { hasNextPage endCursor }`;
const PR_FIELDS = `${PR_METADATA_FIELDS}
  commits(last: 1) { nodes { commit { oid committedDate statusCheckRollup { contexts(first: 100) { ${CHECK_FIELDS} } } } } }
  reviewThreads(first: 100) { ${THREAD_FIELDS} }`;
function pullRequestQuery(fields: string): string {
	return `query($owner: String!, $name: String!, $branch: String!, $number: Int!, $byBranch: Boolean!, $known: Boolean!) {
  repository(owner: $owner, name: $name) {
    open: pullRequests(headRefName: $branch, states: OPEN, first: 1, orderBy: {field: CREATED_AT, direction: DESC}) @include(if: $byBranch) { nodes { ${fields} } }
    known: pullRequest(number: $number) @include(if: $known) { ${fields} }
  }
}`;
}
const PR_QUERY = pullRequestQuery(PR_FIELDS);
const PR_METADATA_QUERY = pullRequestQuery(PR_METADATA_FIELDS);
const CHECKS_QUERY = `query($owner: String!, $name: String!, $oid: GitObjectID!, $after: String!) {
  repository(owner: $owner, name: $name) { object(oid: $oid) { ... on Commit {
    statusCheckRollup { contexts(first: 100, after: $after) { ${CHECK_FIELDS} } }
  } } }
}`;
const THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    reviewThreads(first: 100, after: $after) { ${THREAD_FIELDS} }
  } }
}`;

function fullName(repository: Repository): string {
	return `${repository.owner}/${repository.name}`;
}

function identity(account: GitHubAccount, repository: Repository): string {
	return `${account.host}\0${account.login}\0${fullName(repository)}`;
}

function repositoryKey(account: GitHubAccount, cwd: string): string {
	return `${account.host}\0${account.login}\0${cwd}`;
}

async function resolveRepository(cwd: string, account: GitHubAccount, timeoutMs: number): Promise<Repository | null> {
	const key = repositoryKey(account, cwd);
	const cached = repositories.get(key);
	if (cached && Date.now() - cached.at < REPOSITORY_TTL_MS) return await cached.promise;
	const promise = (async () => {
		// gh resolves SSH aliases and its selected base repository; parsing origin loses both.
		const result = await runGitHub({ githubAuthHost: account.host, githubAuthLogin: account.login }, cwd, ["repo", "view", "--json", "nameWithOwner,url"], { timeoutMs: Math.min(10_000, timeoutMs) });
		if (!result.ok) {
			if (isNotAGitHubRepoError(result)) return null;
			if (isRepositoryDenied(result.stderr)) throw new RepositoryDeniedError(deniedRepositoryName(result.stderr));
			if (result.code === GH_TIMEOUT_EXIT_CODE) throw new GitHubTimeoutError(result.stderr);
			throw new Error(result.stderr || "Could not resolve GitHub repository");
		}
		const repo = JSON.parse(result.stdout) as { nameWithOwner: string; url: string };
		const [owner, name] = repo.nameWithOwner.split("/");
		const host = new URL(repo.url).hostname;
		if (!owner || !name || host.toLowerCase() !== account.host.toLowerCase()) {
			throw new Error("GitHub repository does not match the selected account host");
		}
		return { owner, name, host };
	})();
	const entry = { at: Date.now(), promise, lastResolved: cached?.lastResolved };
	repositories.set(key, entry);
	try { return entry.lastResolved = await promise; } catch (error) {
		if (repositories.get(key) === entry) {
			if (cached) repositories.set(key, cached);
			else repositories.delete(key);
		}
		throw error;
	}
}

/** The unresolved threads of one GraphQL page; a node missing its ids or last comment is skipped. */
export function collectOpenThreads(nodes: readonly ApiThread[]): PROpenReviewThread[] {
	const open: PROpenReviewThread[] = [];
	for (const node of nodes) {
		const comments = node.comments?.nodes ?? [];
		const last = comments[comments.length - 1];
		if (node.isResolved !== false || !node.id || typeof node.path !== "string" || !last?.id || !last.url || !last.createdAt) continue;
		const login = typeof last.author?.login === "string" ? last.author.login : null;
		open.push({
			id: node.id,
			path: node.path,
			line: typeof node.line === "number" ? node.line : null,
			isOutdated: node.isOutdated === true,
			commentCount: node.comments?.totalCount ?? 1,
			lastComment: {
				id: last.id,
				url: last.url,
				createdAt: last.createdAt,
				author: login,
				isBot: last.author?.__typename === "Bot" || (login?.endsWith("[bot]") ?? false),
				association: typeof last.authorAssociation === "string" ? last.authorAssociation : null,
			},
		});
	}
	return open;
}

async function completePR(account: GitHubAccount, repo: Repository, pr: ApiPR, signal: AbortSignal): Promise<GitHubPullRequestSummary> {
	if (typeof pr.number !== "number" || typeof pr.url !== "string" || typeof pr.headRefName !== "string"
		|| !["OPEN", "MERGED", "CLOSED"].includes(pr.state)) throw new Error("GitHub returned an invalid PR identity or state");
	const commit = pr.commits?.nodes[0]?.commit;
	let checksPage = commit?.statusCheckRollup?.contexts;
	let checks: Check[] | null = pr.commits ? [...(checksPage?.nodes ?? [])] : null;
	try {
		while (checksPage?.pageInfo.hasNextPage) {
			if (!checksPage.pageInfo.endCursor) throw new Error("GitHub checks page is missing its cursor");
			const data = await queryGitHub<{ repository: { object: { statusCheckRollup: { contexts: Page<Check> } } } }>(
				account, CHECKS_QUERY, { ...repo, oid: commit!.oid, after: checksPage.pageInfo.endCursor }, signal,
			);
			checksPage = data.repository.object.statusCheckRollup.contexts;
			checks!.push(...checksPage.nodes);
		}
	} catch (error) {
		log.warn("PR check pagination failed", { pr: pr.number, error: String(error) });
		checks = null;
	}
	let threads = pr.reviewThreads;
	let unresolvedCount: number | null = threads ? countUnresolvedReviewThreads(threads.nodes) : null;
	let openThreads: PROpenReviewThread[] | null = threads ? collectOpenThreads(threads.nodes) : null;
	try {
		while (threads?.pageInfo.hasNextPage) {
			if (!threads.pageInfo.endCursor) throw new Error("GitHub review-thread page is missing its cursor");
			const data = await queryGitHub<{ repository: { pullRequest: { reviewThreads: Page<ApiThread> } } }>(
				account, THREADS_QUERY, { ...repo, number: pr.number, after: threads.pageInfo.endCursor }, signal,
			);
			threads = data.repository.pullRequest.reviewThreads;
			unresolvedCount! += countUnresolvedReviewThreads(threads.nodes);
			openThreads!.push(...collectOpenThreads(threads.nodes));
		}
	} catch (error) {
		log.warn("PR review-thread pagination failed", { pr: pr.number, error: String(error) });
		unresolvedCount = null;
		openThreads = null;
	}
	signal.throwIfAborted();
	const { commits: _, reviewThreads: __, mergedAt, ...summary } = pr;
	// `mergedAt` is the merge itself; a merged PR must never read as CLOSED, whatever `state` says.
	return { ...summary, state: mergedAt ? "MERGED" : summary.state, statusCheckRollup: checks, unresolvedCount, openThreads, lastCommitAt: commit?.committedDate ?? null };
}

async function withinDeadline<T>(fn: (signal: AbortSignal, deadline: number) => Promise<T>, timeoutMs: number): Promise<T> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout>;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			const error = new GitHubTimeoutError(`GitHub PR read timed out after ${timeoutMs}ms`);
			controller.abort(error);
			reject(error);
		}, timeoutMs);
	});
	try { return await Promise.race([fn(controller.signal, Date.now() + timeoutMs), timeout]); }
	finally { clearTimeout(timer!); }
}

// A cached in-flight read must not outlive its owner's deadline: a step that ignores the
// signal (token lookup, a stuck spawn) would otherwise keep every later joiner waiting forever.
function settleOnAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) return Promise.reject(signal.reason);
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
	});
}

async function queryPR(account: GitHubAccount, repo: Repository, query: string, variables: Record<string, unknown>, signal: AbortSignal): Promise<PRResponse> {
	try { return await queryRepository<PRResponse>(account, repo, query, variables, signal); }
	catch (error) {
		if (error instanceof GitHubGraphQLError && error.data && error.errors.length > 0
			&& error.errors.every((item) => item.type === "NOT_FOUND" && item.path?.length === 2 && item.path[0] === "repository" && item.path[1] === "known")) {
			return error.data as PRResponse;
		}
		throw error;
	}
}

export async function getPullRequestSnapshot(project: Selection, cwd: string, prNumber: number): Promise<PullRequestSnapshot | null> {
	try {
		return await withinDeadline(async (_signal, deadline) => {
			const describe = (pr: GitHubPullRequestSummary): PullRequestSnapshot => ({
				state: pr.state, headRefName: pr.headRefName, title: pr.title || null, headRefOid: pr.headRefOid || null,
			});
			// MERGED is immutable, so it needs no fresh repository lookup; only rich CI/review status expires.
			for (const account of await readerAccounts(project, cwd)) {
				const repo = repositories.get(repositoryKey(account, cwd))?.lastResolved;
				const cached = repo && snapshots.get(`${identity(account, repo)}#${prNumber}`)?.pr;
				if (cached?.state === "MERGED") return describe(cached);
			}
			const result = await readTaskPullRequest(project, cwd, "", prNumber, { timeoutMs: deadline - Date.now() });
			return result?.pr ? describe(result.pr) : null;
		}, 15_000);
	} catch (error) {
		log.warn("PR snapshot lookup failed", { pr: prNumber, error: String(error) });
		return null;
	}
}

export interface PullRequestReadOptions extends ReaderOptions {
	timeoutMs?: number;
	/** Reject with the reason (see github-read-errors.ts) instead of answering null. */
	throwOnFailure?: boolean;
}

export async function readTaskPullRequest(
	project: Selection,
	cwd: string,
	branch: string,
	prNumber?: number | null,
	options?: PullRequestReadOptions,
): Promise<Probe | null> {
	try {
		return await withinDeadline((signal, deadline) => readAsVisibleAccount(project, cwd, { ...options, signal }, async (account, seen) => {
			signal.throwIfAborted();
			const repo = await resolveRepository(cwd, account, deadline - Date.now());
			signal.throwIfAborted();
			if (!repo) return { pr: null, isGitHub: false, checkedAt: Date.now() };
			seen(fullName(repo));
			const repoKey = identity(account, repo);
			if (!branch && prNumber != null && !options?.force) {
				const cached = snapshots.get(`${repoKey}#${prNumber}`);
				if (cached && Date.now() - cached.at < STATUS_TTL_MS) return { pr: cached.pr, isGitHub: true, checkedAt: cached.at };
			}
			const key = `${repoKey}\0${branch}\0${prNumber ?? ""}`;
			const cached = statuses.get(key);
			// A forced refresh still joins an in-flight read; it only bypasses completed results.
			if (cached && (cached.at === Infinity || (!options?.force && Date.now() - cached.at < STATUS_TTL_MS))) return await cached.promise;
			const promise = settleOnAbort((async (): Promise<Probe> => {
				let data;
				const variables = { owner: repo.owner, name: repo.name, branch, number: prNumber ?? 0, byBranch: !!branch, known: prNumber != null };
				try {
					data = await queryPR(account, repo, PR_QUERY, variables, signal);
				} catch (error) {
					if (!(error instanceof GitHubGraphQLError)) throw error;
					signal.throwIfAborted();
					data = await queryPR(account, repo, PR_METADATA_QUERY, variables, signal);
				}
				const raw = data.repository.open?.nodes[0] ?? data.repository.known;
				if (prNumber != null && !raw) throw new PullRequestMissingError(prNumber, fullName(repo), account.login);
				const pr = raw ? await completePR(account, repo, raw, signal) : null;
				const checkedAt = Date.now();
				if (pr) snapshots.set(`${repoKey}#${pr.number}`, { at: checkedAt, pr });
				return { pr, isGitHub: true, checkedAt };
			})(), signal);
			const entry = { at: Infinity, promise };
			statuses.set(key, entry);
			try {
				const result = await promise;
				entry.at = result.checkedAt;
				if (result.pr && result.pr.headRefName === branch) statuses.set(`${repoKey}\0${branch}\0${result.pr.number}`, entry);
				return result;
			} catch (error) {
				if (statuses.get(key) === entry) statuses.delete(key);
				throw error;
			}
		}), options?.timeoutMs ?? 15_000);
	} catch (error) {
		if (options?.throwOnFailure) throw error;
		// The reader already logged this one, once per repository.
		if (!(error instanceof RepositoryAccessError)) log.warn("PR status lookup failed", { pr: prNumber, error: String(error) });
		return null;
	}
}

export async function listOpenPullRequests(project: Selection, cwd: string): Promise<PRInfo[]> {
	return withinDeadline((signal, deadline) => readAsVisibleAccount(project, cwd, { signal }, async (account, seen) => {
		signal.throwIfAborted();
		const repo = await resolveRepository(cwd, account, deadline - Date.now());
		signal.throwIfAborted();
		if (!repo) return [];
		seen(fullName(repo));
		const key = identity(account, repo);
		const cached = lists.get(key);
		if (cached && Date.now() - cached.at < STATUS_TTL_MS) return await cached.promise;
		const promise = settleOnAbort(queryRepository<{ repository: { pullRequests: { nodes: PRInfo[] } } }>(account, repo,
			`query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
			  pullRequests(states: OPEN, first: 100, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { number url headRefName } }
			} }`, { owner: repo.owner, name: repo.name }, signal,
		).then((data) => data.repository.pullRequests.nodes), signal);
		const entry = { at: Date.now(), promise };
		lists.set(key, entry);
		try { return await promise; } catch (error) {
			if (lists.get(key) === entry) lists.delete(key);
			throw error;
		}
	}), 15_000);
}

/** One PR's lifecycle facts, for PRs whose CI and review status nobody shows. */
export interface PullRequestStateSummary {
	number: number;
	url: string;
	title: string | null;
	state: "OPEN" | "MERGED" | "CLOSED";
	/** Present once merged. */
	mergedAt?: string;
}

/** Most PRs read in one request; a task's ledger never comes close. */
export const MAX_PULL_REQUEST_STATES_PER_READ = 25;

/**
 * The state of several PRs in one metadata-only GraphQL request, keyed by number.
 * A PR GitHub no longer has is left out; null when the read failed as a whole.
 */
export async function readPullRequestStates(project: Selection, cwd: string, numbers: number[]): Promise<Map<number, PullRequestStateSummary> | null> {
	const wanted = [...new Set(numbers.filter((n) => Number.isInteger(n) && n > 0))].slice(0, MAX_PULL_REQUEST_STATES_PER_READ);
	if (wanted.length === 0) return new Map();
	try {
		return await withinDeadline((signal, deadline) => readAsVisibleAccount(project, cwd, { signal }, async (account, seen) => {
			signal.throwIfAborted();
			const repo = await resolveRepository(cwd, account, deadline - Date.now());
			signal.throwIfAborted();
			if (!repo) return null;
			seen(fullName(repo));
			const fields = wanted.map((n) => `pr${n}: pullRequest(number: ${n}) { number url title state mergedAt }`).join("\n");
			type Raw = { number: number; url: string; title: string | null; state: string; mergedAt: string | null } | null;
			let data: { repository: Record<string, Raw> };
			try {
				data = await queryRepository(account, repo, `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {\n${fields}\n} }`, { owner: repo.owner, name: repo.name }, signal);
			} catch (error) {
				// A PR that is gone answers NOT_FOUND on its own alias; the others still came back.
				if (!(error instanceof GitHubGraphQLError && error.data && error.errors.length > 0
					&& error.errors.every((item) => item.type === "NOT_FOUND" && item.path?.length === 2 && item.path[0] === "repository"))) throw error;
				data = error.data as typeof data;
			}
			const states = new Map<number, PullRequestStateSummary>();
			for (const n of wanted) {
				const raw = data.repository?.[`pr${n}`];
				if (!raw || raw.number !== n || !["OPEN", "MERGED", "CLOSED"].includes(raw.state)) continue;
				const state = raw.mergedAt ? "MERGED" : raw.state as PullRequestStateSummary["state"];
				states.set(n, { number: n, url: raw.url, title: raw.title || null, state, ...(raw.mergedAt ? { mergedAt: raw.mergedAt } : {}) });
			}
			return states;
		}), 15_000);
	} catch (error) {
		if (!(error instanceof RepositoryAccessError)) log.warn("PR state lookup failed", { prs: wanted.length, error: String(error) });
		return null;
	}
}
