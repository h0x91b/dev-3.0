import {
	PR_WATCH_MAX_PINNED_PRS,
	PR_WATCH_NO_ACCESS_PREFIX,
	PR_WATCH_NO_PR_PREFIX,
	PR_WATCH_PR_FINISHED_PREFIX,
	PR_WATCH_REQUESTS,
	pinnedPrNumbers,
	prWatchLabel,
	type PrWatch,
	type PrWatchRequest,
} from "../../shared/pr-watch";
import { formatPrRef } from "../../shared/task-refs";
import type { Project, Task } from "../../shared/types";
import * as git from "../git";
import * as github from "../github";
import { GitHubTimeoutError, PullRequestMissingError, RepositoryAccessError } from "../github-read-errors";
import { addPrWatch, clearPrWatches } from "../pr-watch-runner";
import { provenDev3Agent, sendingChatId } from "../harness-sender";
import { isOwnPullRequest } from "../../shared/task-pull-requests";
import { captureSenderAgent } from "../scheduled-message-author";
import { senderEvidenceOf } from "../sender-evidence";
import { githubLoginParam, type Handler } from "./shared";
import { resolveTaskFromParams } from "./task-resolution";

/** Every `gh` call here is capped, so the CLI's own socket timeout (set longer) never fires first. */
export const PR_WATCH_GH_TIMEOUT_MS = 15_000;

function noPr(message: string): Error {
	return new Error(`${PR_WATCH_NO_PR_PREFIX}${message}`);
}

/** No access, no such PR and no answer are three different things to do next, so each says its own. */
function readFailure(error: unknown): Error {
	if (error instanceof RepositoryAccessError) return new Error(`${PR_WATCH_NO_ACCESS_PREFIX}${error.message}`);
	if (error instanceof GitHubTimeoutError) return noPr("GitHub did not answer in time, so dev3 does not know whether the pull request exists. Try again.");
	if (error instanceof PullRequestMissingError) return noPr(`${error.message}.`);
	return new Error(`Could not read the pull request from GitHub: ${error instanceof Error ? error.message : String(error)}`);
}

function readOptions(githubLogin: string | undefined) {
	return { timeoutMs: PR_WATCH_GH_TIMEOUT_MS, force: true, throwOnFailure: true, ...(githubLogin ? { githubLogin } : {}) };
}

/**
 * Without `--pr` the watch follows the open PR of the task's branch, which is what the
 * poller samples. A recorded PR that is no longer open is never a fallback: the agent
 * would be told about a finished PR while it waits for the new one.
 */
async function resolveBranchPr(project: Project, task: Task, worktree: string, githubLogin?: string): Promise<{ number: number; url: string; isDraft?: boolean }> {
	const branch = (await git.getCurrentBranch(worktree)) ?? task.branchName ?? "";
	// Forced: the poller's cached "no PR" for this branch outlives a `dev3 pr create` run seconds ago.
	const { pr, status } = await github.findOpenPullRequest(project, worktree, branch, readOptions(githubLogin)).catch((error) => { throw readFailure(error); });
	if (!pr) {
		throw noPr(`No open pull request found for ${branch || "this task"}. Open it with \`dev3 pr create\`, try again, or name any open PR of the repository with --pr <N>.`);
	}
	return { number: pr.number, url: pr.url, isDraft: status?.isDraft === true };
}

type ResolvedPr = { number: number; url: string; isDraft?: boolean } & ({ pinned: false } | { pinned: true; headSha: string });

/**
 * `--pr N` is read by number, so any open PR of the project's repository works, fork
 * heads included. When it is the open PR of this task's own branch it is the branch
 * watch, exactly as without `--pr`; any other PR is pinned to its number.
 */
async function resolveNamedPr(project: Project, task: Task, worktree: string, prNumber: number, githubLogin?: string): Promise<ResolvedPr> {
	const result = await github.readTaskPullRequest(project, worktree, "", prNumber, readOptions(githubLogin)).catch((error) => { throw readFailure(error); });
	const pr = result?.pr;
	if (!pr || pr.number !== prNumber) {
		throw noPr(`No pull request ${formatPrRef(prNumber)} in this project's repository.`);
	}
	const state = typeof pr.state === "string" ? pr.state.toUpperCase() : "";
	if (state !== "OPEN") {
		throw new Error(`${PR_WATCH_PR_FINISHED_PREFIX}Pull request ${formatPrRef(prNumber)} is already ${state === "MERGED" ? "merged" : "closed"}; there is nothing left to watch.`);
	}
	const branch = await git.getCurrentBranch(worktree);
	// A review task's branch carries somebody else's head: its PR is followed, never adopted as the task's own.
	if (!task.foreignCode && branch && pr.headRefName === branch) {
		// A fork PR can share the branch name; only the PR the poller samples for this branch is the task's own.
		const own = await resolveBranchPr(project, task, worktree, githubLogin).catch(() => null);
		if (own?.number === prNumber) return { ...own, pinned: false };
	}
	if (typeof pr.headRefOid !== "string" || !pr.headRefOid) throw new Error(`GitHub returned no head commit for pull request ${formatPrRef(prNumber)}.`);
	return { number: prNumber, url: pr.url, isDraft: pr.isDraft === true, pinned: true, headSha: pr.headRefOid };
}

/** Somebody else's PR, followed by number; an own earlier PR is followed by number too. */
const isFollowed = (task: Task, watch: { pinned?: boolean; number: number }) => watch.pinned === true && !isOwnPullRequest(task, watch.number);

function watchListing(task: Task, watch: PrWatch) {
	return {
		until: prWatchLabel(watch), prNumber: watch.prNumber, headSha: watch.headSha.slice(0, 7), createdAt: watch.createdAt,
		...(isFollowed(task, { pinned: watch.pinned, number: watch.prNumber }) ? { pinned: true } : {}),
	};
}

async function branchTips(worktree: string): Promise<string[]> {
	const branch = await git.getCurrentBranch(worktree);
	return branch ? (await git.getRemoteBranchTips(worktree, branch)).tips : [];
}

export const prWatchHandlers: Record<string, Handler> = {
	// `dev3 pr watch [--until ci|merged|ci,merged] [--pr N]`: store the subscription and return at once.
	"pr.watch.add": async (params) => {
		const until = params.until as PrWatchRequest;
		if (!PR_WATCH_REQUESTS.includes(until)) throw new Error("--until takes ci, merged or ci,merged.");
		const { project, task } = await resolveTaskFromParams(params);
		const worktree = task.worktreePath;
		if (!worktree || task.status === "completed" || task.status === "cancelled") {
			throw new Error("Only a task with a live worktree can watch a pull request.");
		}
		const explicit = params.prNumber === undefined ? null : Number(params.prNumber);
		if (explicit !== null && !(Number.isInteger(explicit) && explicit > 0)) throw new Error("--pr takes a pull request number.");
		// The PR poller only walks git projects, so a watch on an Operations task would be stored and never fire.
		if (project.kind === "virtual") throw new Error("PR watch is not available for Operations tasks yet — check the PR with gh.");
		const githubLogin = githubLoginParam(params);
		const pr: ResolvedPr = explicit === null
			? { ...(await resolveBranchPr(project, task, worktree, githubLogin)), pinned: false }
			: await resolveNamedPr(project, task, worktree, explicit, githubLogin);
		if (pr.pinned) {
			const followed = pinnedPrNumbers(task.prWatches);
			if (!followed.includes(pr.number) && followed.length >= PR_WATCH_MAX_PINNED_PRS) {
				throw new Error(`This task already follows ${followed.length} other pull requests (the limit); drop one with \`dev3 pr watch --off --pr <N>\`.`);
			}
		}
		// A pinned watch starts at the PR's head on GitHub, which this worktree may not even have.
		const headSha = pr.pinned ? pr.headSha : await git.getHeadSha(worktree);
		if (!headSha) throw new Error("Could not read this worktree's HEAD.");

		// Loaded on demand: the lifecycle modules pull in the Electrobun-backed shared module.
		const [{ persistTaskPrIdentity }, { lifecycleActorRuntime }] = await Promise.all([
			import("../lifecycle/activities"),
			import("../lifecycle/service"),
		]);
		// The poller only watches tasks with a stored PR identity; this also replaces a stale one.
		// A pinned PR is never the task's own, so it never becomes its identity.
		if (!pr.pinned && pr.url) await persistTaskPrIdentity(project, task, pr.number, pr.url);
		// Only the agent that ran the command hears back, and only for its own task.
		const chatId = params.sourceTaskId === task.id ? sendingChatId(task, params) : undefined;
		// A dev3 task's own conversation has no pane or chat id: the task's inbox is its address.
		const ownConversation = params.sourceTaskId === task.id && provenDev3Agent(task, params);
		const identity = !chatId && !ownConversation && params.sourceTaskId === task.id
			? await captureSenderAgent(
				task,
				typeof params.sourcePaneId === "string" ? params.sourcePaneId : null,
				typeof params.sourcePid === "number" ? params.sourcePid : null,
				{ generation: true, ...senderEvidenceOf(params) },
			)
			: null;
		const author = identity?.ok ? identity.author : null;
		const watch: PrWatch = {
			id: crypto.randomUUID(),
			// `ci,merged` is stored as a ci watch: it already ends on merge or close; the flag only keeps the label.
			until: until === "merged" ? "merged" : "ci",
			...(until === "ci,merged" ? { alsoMerged: true as const } : {}),
			prNumber: pr.number,
			headSha,
			createdAt: new Date().toISOString(),
			...(pr.isDraft ? { draft: true as const } : {}),
			...(pr.pinned ? { pinned: true } : { tipsAtSubscribe: await branchTips(worktree) }),
			...(author ? { author } : {}),
			...(chatId ? { chatId } : {}),
		};
		await addPrWatch(project, task.id, watch);
		delete lifecycleActorRuntime(task.id).prNextDue;
		// Windows has no identity to prove, so saying so on every call would be noise.
		const failed = identity?.ok === false ? identity : null;
		const unidentified = chatId || ownConversation || author || failed?.reason === "unsupported"
			? null
			: failed?.detail ?? "dev3 was not run by an agent of this task";
		return {
			taskId: task.id,
			projectId: project.id,
			until,
			prNumber: pr.number,
			...(isFollowed(task, pr) ? { pinned: true } : {}),
			...(unidentified ? { unidentifiedSubscriber: unidentified } : {}),
		};
	},

	"pr.watch.list": async (params) => {
		const { project, task } = await resolveTaskFromParams(params);
		return { taskId: task.id, projectId: project.id, watches: (task.prWatches ?? []).map((watch) => watchListing(task, watch)) };
	},

	"pr.watch.off": async (params) => {
		const { project, task } = await resolveTaskFromParams(params);
		const prNumber = params.prNumber === undefined ? undefined : Number(params.prNumber);
		if (prNumber !== undefined && !(Number.isInteger(prNumber) && prNumber > 0)) throw new Error("--pr takes a pull request number.");
		return { taskId: task.id, projectId: project.id, removed: await clearPrWatches(project, task.id, prNumber) };
	},
};
