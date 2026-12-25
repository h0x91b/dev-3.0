import type { PrResolveFailureReason, Project } from "../shared/types";
import { hasGitWorkflow, OWN_WORKTREE_NOT_A_REPO_ERROR, taskUsesWorktree, TASK_REF_UNRESOLVED_PREFIX } from "../shared/types";
import * as github from "./github";
import { runGitHubRead } from "./github-reader";
import * as git from "./git";
import * as data from "./data";
import { createLogger } from "./logger";

const log = createLogger("task-start-ref");

export interface ResolvePrUrlResult {
	ok: boolean;
	branch: string | null;
	number: number | null;
	title: string | null;
	isFork: boolean;
	error: string | null;
	reason?: PrResolveFailureReason;
	prRepo?: string | null;
	projectRepo?: string | null;
}

/** `owner/repo` out of `https://<host>/<owner>/<repo>/pull/<n>`, or null for a bare number. */
export function repoFromPrUrl(ref: string): string | null {
	const match = ref.trim().match(/^https?:\/\/[^\s/]+\/([^\s/]+)\/([^\s/]+)\/pull\/\d+/i);
	return match ? `${match[1]}/${match[2]}` : null;
}

/** Map what `gh`/git said onto a cause; one table for both the CLI and the UI. */
export function classifyPrFailure(error: string): PrResolveFailureReason {
	const text = error.toLowerCase();
	if (text.includes("enoent") || text.includes("failed to spawn") || text.includes("no such file or directory")) return "gh-missing";
	if (text.includes("gh auth login") || text.includes("not logged in") || text.includes("authentication")) return "gh-auth";
	if (github.isNotAGitHubRepoError({ stderr: error })) return "no-github-remote";
	if (text.includes("could not fetch")) return "fork-fetch";
	return "not-found";
}

async function projectRepoName(project: Project, githubLogin?: string): Promise<{ name: string | null; denied: boolean }> {
	try {
		const result = await runGitHubRead(project, project.path, ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], { timeoutMs: 10_000, force: true, githubLogin });
		const name = result.ok ? result.stdout.trim() : "";
		return { name: /^[^\s/]+\/[^\s/]+$/.test(name) ? name : null, denied: !!result.denied };
	} catch {
		return { name: null, denied: false };
	}
}

/**
 * A link to another repository fails with a GraphQL error or a fork fetch that
 * goes nowhere — both true and both useless. Only on failure, so the happy path
 * costs no extra `gh` call, ask which repo this project is and say it plainly.
 */
async function explainPrFailure(
	project: Project,
	url: string,
	error: string,
	access: { denied?: boolean; githubLogin?: string } = {},
): Promise<Pick<ResolvePrUrlResult, "reason" | "prRepo" | "projectRepo">> {
	const reason = access.denied ? "no-access" : classifyPrFailure(error);
	const prRepo = repoFromPrUrl(url);
	if (reason === "gh-missing" || reason === "gh-auth") return { reason, prRepo, projectRepo: null };
	const { name: projectRepo, denied } = await projectRepoName(project, access.githubLogin);
	if (denied) return { reason: "no-access", prRepo, projectRepo };
	if (!projectRepo) return { reason: "no-github-remote", prRepo, projectRepo };
	if (prRepo && prRepo.toLowerCase() !== projectRepo.toLowerCase()) return { reason: "foreign-repo", prRepo, projectRepo };
	return { reason, prRepo, projectRepo };
}

/**
 * Fetch a same-repo PR head and confirm `origin/<head>` exists. Returns why it is
 * not usable, or null. `force`: this is an explicit request, so a fetch that failed
 * minutes ago (backoff) must not stand in for a fresh answer, nor a cached stale ref.
 */
async function fetchPrHeadFromOrigin(projectPath: string, headRefName: string): Promise<string | null> {
	const fetched = await git.fetchOrigin(projectPath, headRefName, undefined, { force: true, priority: true });
	if (!fetched) {
		const said = (git.lastOriginFetchError(projectPath, headRefName) ?? "").replace(/\s+/g, " ").trim();
		const detail = said.length > 300 ? `${said.slice(0, 300)}…` : said;
		return `git fetch origin ${headRefName} failed${detail ? `: ${detail}` : ""}`;
	}
	if (!(await git.refExists(projectPath, `refs/remotes/origin/${headRefName}`))) {
		return `git fetch origin ${headRefName} succeeded, but origin/${headRefName} is still missing — check the origin fetch refspec`;
	}
	return null;
}

// Resolve a GitHub pull-request URL to a locally-fetched branch ref, ready to be
// used as a task's `existingBranch`. Same-repo PRs resolve to `origin/<head>`;
// cross-repo (fork) PRs are fetched via the fork-remote machinery and resolve to
// `<forkOwner>/<head>` — the exact ref shapes the branch selector already accepts.
export async function resolvePrUrl(params: { projectId: string; url: string; githubLogin?: string }): Promise<ResolvePrUrlResult> {
	const url = params.url.trim();
	log.info("→ resolvePrUrl", { projectId: params.projectId, url });
	const project = await data.getProject(params.projectId);

	try {
		const result = await runGitHubRead(
			project,
			project.path,
			["pr", "view", url, "--json", "number,title,headRefName,headRepositoryOwner,isCrossRepository"],
			{ timeoutMs: 20_000, force: true, githubLogin: params.githubLogin },
		);
		if (!result.ok || !result.stdout) {
			const error = result.stderr.trim() || "Failed to resolve pull request";
			log.warn("resolvePrUrl: gh pr view failed", { url, error });
			return { ok: false, branch: null, number: null, title: null, isFork: false, error, ...await explainPrFailure(project, url, error, { denied: !!result.denied, githubLogin: params.githubLogin }) };
		}

		const pr = JSON.parse(result.stdout) as {
			number?: number;
			title?: string;
			headRefName?: string;
			headRepositoryOwner?: { login?: string } | null;
			isCrossRepository?: boolean;
		};
		const headRefName = typeof pr.headRefName === "string" ? pr.headRefName : "";
		const number = typeof pr.number === "number" ? pr.number : null;
		const title = typeof pr.title === "string" ? pr.title : null;
		if (!headRefName) {
			return { ok: false, branch: null, number, title, isFork: false, error: "Pull request has no head branch" };
		}

		const forkOwner = pr.isCrossRepository ? pr.headRepositoryOwner?.login : undefined;
		if (forkOwner) {
			const fetched = await git.fetchFork(project.path, forkOwner, headRefName);
			if (!fetched) {
				log.warn("resolvePrUrl: fork fetch failed", { url, forkOwner, headRefName });
				const error = `Could not fetch ${headRefName} from fork ${forkOwner}`;
				return { ok: false, branch: null, number, title, isFork: true, error, ...await explainPrFailure(project, url, error) };
			}
			log.info("← resolvePrUrl (fork)", { number, branch: `${forkOwner}/${headRefName}` });
			return { ok: true, branch: `${forkOwner}/${headRefName}`, number, title, isFork: true, error: null };
		}

		const originFailure = await fetchPrHeadFromOrigin(project.path, headRefName);
		if (originFailure) {
			log.warn("resolvePrUrl: origin fetch failed", { url, headRefName, error: originFailure });
			return { ok: false, branch: null, number, title, isFork: false, error: originFailure, reason: "origin-fetch" };
		}
		log.info("← resolvePrUrl (origin)", { number, branch: `origin/${headRefName}` });
		return { ok: true, branch: `origin/${headRefName}`, number, title, isFork: false, error: null };
	} catch (err) {
		log.warn("resolvePrUrl failed", { url, error: String(err) });
		return { ok: false, branch: null, number: null, title: null, isFork: false, error: String(err) };
	}
}


/** Rejection the CLI translates into its own exit code. */
function unresolved(message: string): Error {
	return new Error(`${TASK_REF_UNRESOLVED_PREFIX}${message}`);
}

/**
 * Turn whatever `gh` said into one line a caller can act on. The four causes are
 * indistinguishable in an exit code but not in a message, and "Failed to resolve
 * pull request" tells nobody whether to fix the number or run `gh auth login`.
 */
export function describePrFailure(prRef: string, error: string, reason?: PrResolveFailureReason): string {
	// Git's stderr and our own no-access text both mislead the gh-oriented classifier.
	const settled = reason === "origin-fetch" || reason === "no-access" || reason === "foreign-repo";
	switch (settled ? reason : classifyPrFailure(error)) {
		case "no-access":
			return error;
		case "gh-missing":
			return "the GitHub CLI (`gh`) is not installed, so a pull request cannot be looked up. Install it, or pass --branch <ref> instead.";
		case "gh-auth":
			return "the GitHub CLI (`gh`) is not authenticated. Run `gh auth login`, or pass --branch <ref> instead.";
		case "no-github-remote":
			return "this project has no GitHub remote, so it has no pull requests. Pass --branch <ref> instead.";
		case "fork-fetch":
			return `${error} — the fork may have been deleted.`;
		case "origin-fetch":
			return `could not fetch the pull request's branch (${error}). Check that git can reach this repository, then retry.`;
		default:
			return `no pull request ${prRef} in this project (${error.trim()}).`;
	}
}

interface StartRefRequest {
	project: Project;
	/** `--pr`: a number, or the pull request's URL. */
	pr?: string;
	/** `--branch`: a local name, `origin/x`, or a fork remote's `owner/x`. */
	branch?: string;
	/** `--worktree`: the task gets its own worktree in a project with the git workflow off. */
	ownWorktree?: boolean;
	/** Which CLI command asks: `task update` has no `--pr`, so its advice must not name it. */
	command?: "create" | "update";
	/** The GitHub login the calling command acts as, asked first for `--pr`. */
	githubLogin?: string;
}

/**
 * What a task is about — the ref that becomes its `existingBranch`, resolved before
 * the task exists or before `task update` re-points it, so `foreignCode` follows the ref. A ref decided
 * afterwards is a different guarantee: the trust decision would already be made.
 *
 * Returns undefined when neither flag was passed (an ordinary task on the base
 * branch); throws {@link unresolved} when a flag was passed and did not resolve,
 * so a review task never lands quietly on `main`.
 */
export async function resolveTaskStartRef(request: StartRefRequest): Promise<string | undefined> {
	const { project, pr, branch, ownWorktree, command = "create", githubLogin } = request;
	if (pr && branch) throw unresolved("--pr and --branch name the same thing two ways — pass one of them.");
	if (pr) {
		if (!hasGitWorkflow(project)) {
			throw unresolved("this project has no git workflow, so it has no pull requests.");
		}
		const trimmed = pr.trim();
		if (!/^\d+$/.test(trimmed) && !/^https?:\/\//.test(trimmed)) {
			throw unresolved(`--pr takes a pull-request number or URL (got "${pr}").`);
		}
		const resolved = await resolvePrUrl({ projectId: project.id, url: trimmed, githubLogin });
		if (!resolved.ok || !resolved.branch) {
			throw unresolved(describePrFailure(trimmed, resolved.error ?? "", resolved.reason));
		}
		log.info("resolved --pr to a ref", { pr: trimmed, ref: resolved.branch, isFork: resolved.isFork });
		return resolved.branch;
	}
	if (branch) {
		const ref = branch.trim();
		if (!ref) throw unresolved("--branch needs a ref.");
		if (!taskUsesWorktree(project, { ownWorktree })) {
			throw unresolved(project.kind === "virtual"
				? "an Operations board has no repository, so it has no branches."
				: "this project has no git workflow, so it has no branches. Pass --worktree to give the task its own.");
		}
		// Task creation refuses this anyway; say it before the ref lookup fails less clearly.
		if (!hasGitWorkflow(project) && !(await git.isGitRepo(project.path))) {
			throw new Error(OWN_WORKTREE_NOT_A_REPO_ERROR);
		}
		// Remote-tracking refs are checked under refs/remotes so `origin/main`
		// cannot be satisfied by a local branch literally named `origin/main`.
		const exists = (await git.refExists(project.path, `refs/remotes/${ref}`))
			|| (await git.refExists(project.path, `refs/heads/${ref}`));
		if (!exists) {
			throw unresolved(`no ref "${ref}" in ${project.path} — fetch it first${command === "update" ? "." : ", or pass --pr <number> to have dev3 fetch it."}`);
		}
		return ref;
	}
	return undefined;
}
