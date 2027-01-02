import {
	type BranchStatus,
	type MergeRoute,
	type PRInfo,
	type Project,
	type Task,
	type TaskDiffMode,
	type TaskDiffResponse,
	type ScheduledMessageTarget,
	type TaskRebaseOutcome,
	type UnsavedWork,
	getTaskTitle,
	hasGitWorkflow,
	LOCAL_MERGE_SHARED_FOLDER_ERROR,
	isAttachedRepoInTaskFolder,
	isOpsWorktreeTask,
	taskUsesWorktree,
	resolveTaskCompareBaseBranch,
} from "../../shared/types";
import { terminalCommands } from "../dev3-terminal-commands";
import { existsSync } from "node:fs";
import * as data from "../data";
import * as git from "../git";
import * as github from "../github";
import { loadSettings } from "../settings";
import { DEFAULT_TMUX_SOCKET } from "../tmux";
import { dev3TaskTempPath } from "../temp-paths";
import { OPS_DIR } from "../paths";
import { isInsideOpsDir, repoPathInOwnTaskFolder } from "../ops-worktree";
import { folderWorkDir } from "../task-folder";
import { deliverAgentPrompt } from "../agent-prompt-delivery";
import type { AgentPromptDelivery } from "../../shared/agent-prompt-delivery";
import { auxPaneAlive, auxPaneTitle, openAuxPane } from "../task-aux-panes";
import {
	scheduleMessage as scheduleMessageCore,
	cancelScheduledMessage as cancelScheduledMessageCore,
	sendScheduledMessageNow as sendScheduledMessageNowCore,
	saveMessageDraft as saveMessageDraftCore,
	sendMessageDraft as sendMessageDraftCore,
} from "../scheduled-message-scheduler";
import { Semaphore } from "../concurrency";
import { syncTaskBranchName } from "../task-branch-sync";
import { judgeReviewMerge } from "../lifecycle/reviewed-pr-merge";
import { getPushMessage, isActive, log } from "./shared";
import { generatedScriptLaunch, generatedScriptName, writeLaunchScript } from "./shared-pure";
import {
	buildGitOpScript,
	buildMergeCommitMessage,
	mergeGitOpSpec,
	pushGitOpSpec,
	writeMergeCommitMessage,
} from "../git-op-script";
import { launchDialectId } from "../../shared/platform-launch";
import { savedPrMergedFromBranch } from "../../shared/task-pull-requests";
import { lifecycleActorRuntime } from "../lifecycle/service";
import {
	PR_DETECTION_TIMEOUT_MS,
	dismissMergeCompletionPrompt,
	listPendingMergeOffers,
	persistProjectPrIdentities,
	persistTaskPrIdentity,
	prepareMergeCompletionPrompt,
	refreshTaskPrStatus,
	reportTaskPrStatus,
} from "../lifecycle/activities";
import { getMergeCompletionFingerprint } from "../lifecycle/merge-fingerprint";
import { isRepositoryDenied, RepositoryAccessError } from "../github-read-errors";
import { resolvePrUrl } from "../task-start-ref";
import { isRebasePaused, pausedTaskRebase, resolveTaskRebase as resolvePausedRebase, startTaskRebase } from "../task-rebase";

/**
 * Reject git-only RPCs for tasks without the git workflow. An Operations task has
 * no repo, and a task with the workflow off runs in the project folder itself, so
 * a git command would either fail cryptically or act on the user's own checkout.
 * The UI already hides these affordances; this is the backstop for CLI callers.
 */
function assertGitTask(project: Project, task: Task): asserts task is Task & { worktreePath: string } {
	if (project.kind === "virtual") {
		throw new Error("Git operations are not available for Operations tasks");
	}
	if (!taskUsesWorktree(project, task)) {
		throw new Error("Git operations are not available: this project's git workflow is off");
	}
	if (!task.worktreePath) {
		throw new Error("Task has no worktree");
	}
}

type GitReadContext = { worktree: string; repo: string; baseBranch: string; attached: boolean };

/**
 * Where READ operations (diff, branch status) look. A git task reads its own
 * worktree; an Operations task reads the repository attached to it, if any — or,
 * in worktree mode, its own worktree of that repository.
 * Write operations never use this — they keep `assertGitTask`.
 */
async function resolveGitReadContext(project: Project, task: Task): Promise<GitReadContext | null> {
	if (project.kind !== "virtual") {
		if (!taskUsesWorktree(project, task) || !task.worktreePath) return null;
		return { worktree: task.worktreePath, repo: project.path, baseBranch: resolveTaskCompareBaseBranch(task, project), attached: false };
	}
	const repo = task.attachedRepo;
	if (!repo) return null;
	if (!existsSync(repo) || !await git.isGitRepo(repo)) throw new Error(`Attached repository not found: ${repo}`);
	if (isOpsWorktreeTask(task)) {
		if (!task.worktreePath) return null;
		if (!existsSync(task.worktreePath)) throw new Error(`Task worktree not found: ${task.worktreePath}`);
		return { worktree: task.worktreePath, repo, baseBranch: task.baseBranch || await git.getDefaultBranch(repo, { local: true }), attached: true };
	}
	return { worktree: repo, repo, baseBranch: task.baseBranch || await git.getDefaultBranch(repo, { local: true }), attached: true };
}

async function requireGitReadContext(project: Project, task: Task): Promise<GitReadContext> {
	const ctx = await resolveGitReadContext(project, task);
	if (ctx) return ctx;
	assertGitTask(project, task);
	throw new Error("Task has no git context");
}

/**
 * Refuse the operations that WRITE to someone else's branch. A foreign-code task
 * exists to read commits the local user did not author — a PR review, a
 * colleague's branch — so pushing it, opening a PR for it, or squashing it into
 * the local base is never the intent, and every one of those is one mis-click away
 * in a bar that looks identical to a normal task's. The UI hides them too; this is
 * the seam that also covers the CLI and any programmatic caller.
 *
 * Read-only git stays available on purpose: diff, branch status, and rebase all
 * serve the review.
 */
function assertOwnBranch(task: Task, operation: string): void {
	if (task.foreignCode) {
		throw new Error(`${operation} is not available for a foreign-code task — this branch is not yours`);
	}
}

// Bound concurrent heavy branch-status runs across all tasks (see getBranchStatus).
const GIT_STATUS_MAX_CONCURRENCY = 4;
const branchStatusSemaphore = new Semaphore(GIT_STATUS_MAX_CONCURRENCY);
/**
 * Run a git operation's script in the task's auxiliary pane and watch it to
 * completion. Backend-neutral: the pane is a tmux split or a native SplitTree
 * pane depending on the task, and the seam replaces the pane this task already
 * owns so repeated clicks never stack two.
 *
 * The script is the same for both backends — it prints its own result and holds
 * the pane open (a keypress on failure, a few seconds on success) so the output
 * stays readable after the command itself has finished.
 */
async function openGitOpPane(task: Task, cwd: string, scriptPath: string, socket: string): Promise<string | null> {
	const handle = await openAuxPane({
		task,
		purpose: "gitOp",
		placement: "below",
		size: "20%",
		cwd,
		socket,
		title: auxPaneTitle("gitOp"),
		tmuxCommand: `bash "${scriptPath}"`,
		nativeLaunch: generatedScriptLaunch(scriptPath),
	});
	return handle.paneId || null;
}

/**
 * Script and verdict paths for one git operation. Deliberately ONE function: the
 * extension moves with the platform (`.sh` / `.ps1`), and the pane monitor used
 * to rebuild `git-<op>.sh.exit` by hand — a spelling that silently stops matching
 * the moment the script is not bash.
 */
function gitOpPaths(taskId: string, operation: string): { scriptPath: string; exitFilePath: string } {
	const scriptPath = dev3TaskTempPath(taskId, generatedScriptName(`git-${operation}`));
	return { scriptPath, exitFilePath: `${scriptPath}.exit` };
}

function monitorGitPane(paneId: string | null, task: Task, projectId: string, operation: string, socket: string): void {
	if (!paneId) return;
	const taskId = task.id;
	const { exitFilePath } = gitOpPaths(taskId, operation);

	let interval: ReturnType<typeof setInterval> | undefined;
	let safetyTimeout: ReturnType<typeof setTimeout> | undefined;

	function cleanup() {
		if (interval !== undefined) clearInterval(interval);
		if (safetyTimeout !== undefined) clearTimeout(safetyTimeout);
		interval = undefined;
		safetyTimeout = undefined;
	}

	try {
		interval = setInterval(async () => {
			try {
				// An unreadable pane set (session gone) counts as "no panes" so the
				// completion event still fires, exactly like the empty output did.
				const paneStillExists = await auxPaneAlive(task, "gitOp", socket);

				if (!paneStillExists) {
					cleanup();

					let ok = false;
					try {
						const exitCodeStr = await Bun.file(exitFilePath).text();
						ok = exitCodeStr.trim() === "0";
					} catch {}

					log.info("Git op pane closed", { taskId: taskId.slice(0, 8), operation, ok });
					getPushMessage()?.("gitOpCompleted", { taskId, projectId, operation, ok });
				}
			} catch {
				cleanup();
			}
		}, 1000);

		safetyTimeout = setTimeout(() => cleanup(), 10 * 60 * 1000);
	} catch {
		cleanup();
	}
}

/**
 * The ONE server-side answer to "which ref", for reading a status and for running
 * an action. Mirrors the renderer's `getDefaultTaskCompareRef` cascade so the ref
 * a button runs against is the ref the git bar named.
 */
function resolveCompareRef(project: Project, baseBranch: string, explicit?: string): Promise<string> {
	// The project's own configured ref is checked; a ref the user picked for this task is not.
	if (explicit && explicit === project.defaultCompareRef) {
		return git.resolveConfiguredCompareRef(project.path, baseBranch, explicit);
	}
	if (explicit) return Promise.resolve(explicit);
	// A task-specific base branch is local by definition — it was forked from a
	// branch in this repo, and origin/<it> usually does not exist at all.
	const projectBase = project.defaultBaseBranch || "main";
	if (baseBranch !== projectBase) return Promise.resolve(baseBranch);
	return git.resolveCompareRef(project.path, baseBranch);
}

/**
 * Retire a comparison base that has stopped being a base. A review-branch or
 * variant-source base is a moment in time: once that branch is merged into the
 * project base — or deleted outright — every number computed against it answers
 * a question nobody is asking, and "Rebase (AI)" points the agent at a dead
 * branch. Fall the task back to the project base and persist it, so the fix
 * outlives this poll. The user's `vs … ▾` override is unaffected: it lives in
 * renderer state, not in `task.baseBranch`.
 */
async function healDeadCompareBase(project: Project, task: Task, baseBranch: string): Promise<string> {
	const projectBase = project.defaultBaseBranch || "main";
	if (baseBranch === projectBase || task.baseBranch !== baseBranch) return baseBranch;

	const reason = !await git.refExists(project.path, baseBranch)
		? "gone"
		: await git.isRefMergedInto(project.path, baseBranch, await resolveCompareRef(project, projectBase))
			? "merged"
			: null;
	if (!reason) return baseBranch;

	log.info("Retiring stale comparison base", { taskId: task.id.slice(0, 8), baseBranch, projectBase, reason });
	try {
		const updated = await data.updateTask(project, task.id, { baseBranch: projectBase });
		getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
	} catch (err) {
		log.warn("Failed to retire stale comparison base", { taskId: task.id.slice(0, 8), error: String(err) });
	}
	return projectBase;
}

function inertBranchStatus(): BranchStatus {
	return { ahead: 0, behind: 0, baseUnreachable: false, canRebase: false, insertions: 0, deletions: 0, unpushed: 0, preservedOutsideBranch: false, mergedByContent: false, diffFiles: 0, diffInsertions: 0, diffDeletions: 0, diffFileStats: [], prNumber: null, prUrl: null, prState: null, mergeCompletionFingerprint: null, hasRemote: false, remoteIsGitHub: false, remoteAhead: 0 };
}

/** Local facts only: no fetch, no `gh`, no lifecycle side effects. A missing attached-only repo stays inert so the poll never throws. */
async function getAttachedRepoStatus(project: Project, task: Task, compareRef?: string): Promise<BranchStatus> {
	const inert = inertBranchStatus();
	try {
		const ctx = await resolveGitReadContext(project, task);
		if (!ctx) return inert;
		const ref = await git.resolveReadOnlyCompareRef(ctx.repo, ctx.baseBranch, compareRef);
		// Only a worktree-mode task owns a branch whose unpushed commits the completion dialog must report.
		const worktreeMode = isOpsWorktreeTask(task);
		const branchForPush = worktreeMode ? (await git.getCurrentBranch(ctx.worktree)) ?? task.branchName ?? "" : "";
		const [status, uncommitted, branchDiff, hasRemote, unpushed, preservedOutsideBranch] = await Promise.all([
			git.getBranchStatus(ctx.worktree, ref),
			git.getUncommittedChanges(ctx.worktree),
			git.getBranchDiffStats(ctx.worktree, ref),
			git.hasOriginRemote(ctx.repo),
			worktreeMode ? git.getUnpreservedCount(ctx.worktree, branchForPush) : Promise.resolve(0),
			worktreeMode ? git.isPreservedOutsideBranch(ctx.worktree, branchForPush) : Promise.resolve(false),
		]);
		return {
			...inert, ...status, ...uncommitted, hasRemote, unpushed, preservedOutsideBranch,
			diffFiles: branchDiff.files, diffInsertions: branchDiff.insertions, diffDeletions: branchDiff.deletions, diffFileStats: branchDiff.fileStats,
		};
	} catch (err) {
		// A worktree-mode task guards work that completion deletes, so its failure must not read as clean.
		if (isOpsWorktreeTask(task)) throw err;
		log.debug("getBranchStatus: attached repo unavailable", { taskId: task.id, error: String(err) });
		return inert;
	}
}

async function getBranchStatusImpl(params: { taskId: string; projectId: string; compareRef?: string; refresh?: boolean }): Promise<BranchStatus> {
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);

	// Tasks without the git workflow have a working dir but no worktree. The renderer
	// polls this every 15s for any active task with a worktreePath, so return an
	// inert status instead of spawning `git` in a folder that is not the task's own.
	if (project.kind === "virtual") return getAttachedRepoStatus(project, task, params.compareRef);
	if (!taskUsesWorktree(project, task) || !task.worktreePath) return inertBranchStatus();

	const resolvedBase = resolveTaskCompareBaseBranch(task, project);
	const liveBranch = await git.getCurrentBranch(task.worktreePath);
	const branchForPush = liveBranch ?? task.branchName ?? "";

	if (liveBranch && liveBranch !== task.branchName) {
		await syncTaskBranchName(project, task);
	}

	// Nothing to fetch without a remote — the doomed `git fetch origin <base>` was
	// spawned on every 15s poll of a local-only project and always failed.
	const hasRemote = await git.hasOriginRemote(project.path);
	const compareRefBranch = params.compareRef?.startsWith("origin/") ? params.compareRef.slice("origin/".length) : null;
	const fetchOptions = { force: params.refresh === true, priority: true };
	// One ssh handshake for base + task branch. A task branch with no origin ref was never
	// pushed, so there is nothing to fetch for it. A fork base keeps its own fetch.
	const refreshRemoteRefs = async () => {
		const originBranches: string[] = [];
		if (hasRemote) {
			log.debug("getBranchStatus: fetching origin", { worktreePath: task.worktreePath, baseBranch: resolvedBase, branchName: branchForPush });
			if (await git.forkRemoteOf(project.path, resolvedBase)) {
				await git.fetchCompareRef(project.path, resolvedBase, undefined, fetchOptions);
			} else {
				originBranches.push(resolvedBase);
			}
			if (branchForPush && branchForPush !== resolvedBase && branchForPush !== compareRefBranch
				&& await git.refExists(project.path, `origin/${branchForPush}`)) {
				originBranches.push(branchForPush);
			}
			await git.fetchOriginBranches(project.path, originBranches, undefined, fetchOptions);
		}
		if (compareRefBranch && compareRefBranch !== resolvedBase) {
			await git.fetchCompareRef(project.path, compareRefBranch, undefined, fetchOptions);
		}
	};
	if (params.refresh) {
		await refreshRemoteRefs();
	} else {
		// Fire-and-forget: the poll answers from local refs, the next poll reads the fetched ones.
		void refreshRemoteRefs().catch((err) => {
			log.debug("getBranchStatus: background fetch failed (non-fatal)", { taskId: task.id, error: String(err) });
		});
	}
	const baseBranch = await healDeadCompareBase(project, task, resolvedBase);
	const ref = await resolveCompareRef(project, baseBranch, params.compareRef);
	// PR discovery shares the rich status cache with the board and inspector.
	const savedMerged = !params.refresh && savedPrMergedFromBranch(task, branchForPush);
	const prDetection: Promise<github.OpenPullRequestProbe> = (async () => {
		try {
			const probe = await github.findOpenPullRequest(project, task.worktreePath!, branchForPush, {
				timeoutMs: PR_DETECTION_TIMEOUT_MS, prNumber: savedMerged ? null : task.prNumber,
			});
			if (probe.pr?.url) await persistTaskPrIdentity(project, task, probe.pr.number, probe.pr.url);
			if (probe.status) {
				try {
					const settings = await loadSettings();
					await reportTaskPrStatus(project, task, branchForPush, probe.status, settings.suggestCompletingTasksAfterMerge !== false, probe.status.checkedAt, true);
				} catch (err) {
					log.warn("PR status publication failed (non-fatal)", { taskId: task.id, error: String(err) });
				}
			}
			return probe;
		} catch (err) {
			log.warn("PR detection failed (non-fatal)", { error: String(err) });
		}
		return { pr: null, isGitHub: true };
	})();

	const [status, uncommitted, unpushed, preservedOutsideBranch, remoteAhead, branchDiff, detected, rebasePaused] = await Promise.all([
		git.getBranchStatus(task.worktreePath, ref),
		git.getUncommittedChanges(task.worktreePath),
		git.getUnpreservedCount(task.worktreePath, branchForPush),
		git.isPreservedOutsideBranch(task.worktreePath, branchForPush),
		// origin/<branch> was refreshed above, so this is the live answer to "would a
		// plain push be refused as non-fast-forward".
		hasRemote ? git.getBehindOriginCount(task.worktreePath, branchForPush) : Promise.resolve(0),
		git.getBranchDiffStats(task.worktreePath, ref),
		prDetection,
		Promise.resolve(isRebasePaused(task.worktreePath)),
	]);
	const remoteIsGitHub = hasRemote && detected.isGitHub;
	// Only the identity travels on from here; the probe's title/author exist for
	// naming a review task, not for the branch-status payload.
	let prInfo: { number: number; url: string } | null = detected.pr;
	let prState: string | null = prInfo ? "OPEN" : null;
	if (!prInfo && savedMerged && task.prNumber != null && task.prUrl) {
		prInfo = { number: task.prNumber, url: task.prUrl };
		prState = "MERGED";
	} else if (!prInfo && task.prNumber != null && task.prUrl) {
		// The sticky number outlives the branch it was opened from: rename the
		// branch, or inherit the number from the review task this one grew out of,
		// and it points at a stranger's PR. Show it only while GitHub says the PR
		// is about this branch. No answer at all (offline, non-GitHub remote) keeps
		// the stored pair — better a stale badge than one that blinks out.
		const snapshot = await github.getPullRequestSnapshot(project, task.worktreePath, task.prNumber);
		if (!snapshot || !branchForPush || snapshot.headRefName === branchForPush) {
			prInfo = { number: task.prNumber, url: task.prUrl };
			prState = snapshot?.state ?? null;
		} else {
			log.info("Ignoring stored PR from a different branch", {
				taskId: task.id.slice(0, 8), pr: task.prNumber, prHead: snapshot.headRefName, branch: branchForPush,
			});
		}
	}
	const prNumber = prInfo?.number ?? null;
	const prUrl = prInfo?.url ?? null;
	log.debug("getBranchStatus: raw results", { status, uncommitted, unpushed, branchDiff, prNumber, prUrl, ref });
	const canRebase = status.behind > 0 ? await git.canRebaseCleanly(task.worktreePath, ref) : false;
	// ahead === 0 means HEAD is an ancestor of `ref`: every commit of this branch
	// is already in the base. `isContentMergedInto` owns that case now — it demands
	// positive proof that work landed (a merge commit carrying HEAD, or a reflog tip
	// this branch committed and `ref` now contains) instead of reading the empty
	// diff of a brand-new branch as a merge. This task's own merged PR still proves
	// the "squash-merged, then rebased away" shape that leaves no local trace.
	const prNumberForMergeProof = prInfo?.number ?? null;
	// A review branch holding nothing beyond its reviewed PR always reads as merged:
	// it is merged exactly when that PR is. With commits of its own, its branch decides.
	const reviewVerdict = await judgeReviewMerge(project, task, branchForPush || "");
	const mergedByContent = reviewVerdict && reviewVerdict.kind !== "branch"
		? reviewVerdict.kind === "pr" && reviewVerdict.merged
		: (await git.isContentMergedInto(task.worktreePath, ref, project) === true
			|| (status.ahead === 0
				&& prNumberForMergeProof != null
				&& ((savedMerged && prNumberForMergeProof === task.prNumber)
					|| await github.isPullRequestMerged(project, task.worktreePath, prNumberForMergeProof, branchForPush || null) === true)));
	const mergeCompletionFingerprint = mergedByContent
		? (await getMergeCompletionFingerprint(task, branchForPush)).fingerprint
		: null;

	const result = {
		...status, canRebase, ...uncommitted, unpushed, preservedOutsideBranch, mergedByContent,
		diffFiles: branchDiff.files, diffInsertions: branchDiff.insertions, diffDeletions: branchDiff.deletions, diffFileStats: branchDiff.fileStats,
		prNumber, prUrl, prState,
		mergeCompletionFingerprint,
		hasRemote, remoteIsGitHub, remoteAhead, rebasePaused,
	};
	log.debug("← getBranchStatus", result);

	git.saveDiffSnapshot(project, task, ref).catch((err) => {
		log.warn("saveDiffSnapshot failed", { taskId: task.id, error: String(err) });
	});

	return result;
}

/**
 * Local-only "what would deleting this worktree destroy?" — the completion
 * dialog's data source. Three cheap `git` reads, no fetch, no `gh`, no
 * semaphore, so it answers in milliseconds and can be awaited in front of the
 * user. Use `getBranchStatus` when remote truth actually matters.
 */
async function getUnsavedWork(params: { taskId: string; projectId: string; expectedAttachedRepo?: string | null; terminalOnly?: boolean }): Promise<UnsavedWork> {
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	const [work, commands] = await Promise.all([params.terminalOnly ? NOTHING_UNSAVED : unsavedGitWork(project, task, params), terminalCommands(task)]);
	return commands === undefined ? work : { ...work, terminalCommands: commands };
}

const NOTHING_UNSAVED: UnsavedWork = { insertions: 0, deletions: 0, unpushed: 0, preservedOutsideBranch: false, ahead: 0, baseUnreachable: false };

async function unsavedGitWork(project: Project, task: Task, params: { expectedAttachedRepo?: string | null }): Promise<UnsavedWork> {
	// The caller will approve exactly this repo for removal: a task attached to another one was not checked.
	if (params.expectedAttachedRepo !== undefined && (task.attachedRepo ?? null) !== params.expectedAttachedRepo) {
		throw new Error("The attached repository changed since this dialog opened");
	}
	// A plain attached repo or clone is never deleted; a worktree-mode task and a linked worktree in its own folder are.
	if (project.kind === "virtual") {
		let removedWithTask = isOpsWorktreeTask(task);
		// A vanished attached repo has nothing left to lose.
		if (!removedWithTask && isAttachedRepoInTaskFolder(task) && existsSync(task.attachedRepo!)) {
			// A path the removal would refuse is a failed check, never a clean one: the dialog must not approve it.
			const real = git.resolvePathInsideOpsTaskFolder(task.attachedRepo!, task.worktreePath!, OPS_DIR, "the attached repo out of the unsaved-work report");
			if (!real) throw new Error("Cannot check the attached repository: its path is not safely inside the task folder");
			const probe = await git.classifyLinkedWorktree(real);
			// Unknown is an error, as for a git task: the dialog says "unknown", never "clean".
			if (probe.kind === "unknown") throw new Error(`Cannot tell whether the attached repository is a worktree: ${probe.error}`);
			removedWithTask = probe.kind === "linked";
		}
		if (!removedWithTask) return NOTHING_UNSAVED;
	} else if (!taskUsesWorktree(project, task) || !task.worktreePath) return NOTHING_UNSAVED;
	// An error propagates, as it does for a git task: the dialog then says "unknown", never "clean".
	const ctx = await resolveGitReadContext(project, task);
	if (!ctx) return NOTHING_UNSAVED;

	const liveBranch = await git.getCurrentBranch(ctx.worktree);
	const branchForPush = liveBranch ?? task.branchName ?? "";
	const ref = ctx.attached
		? await git.resolveReadOnlyCompareRef(ctx.repo, ctx.baseBranch)
		: await resolveCompareRef(project, ctx.baseBranch);
	const [uncommitted, unpushed, preservedOutsideBranch, counts] = await Promise.all([
		git.getUncommittedChanges(ctx.worktree),
		git.getUnpreservedCount(ctx.worktree, branchForPush),
		git.isPreservedOutsideBranch(ctx.worktree, branchForPush),
		git.getBranchStatus(ctx.worktree, ref),
	]);
	return { ...uncommitted, unpushed, preservedOutsideBranch, ahead: counts.ahead, baseUnreachable: counts.baseUnreachable };
}

async function getBranchStatus(params: { taskId: string; projectId: string; compareRef?: string; refresh?: boolean }) {
	log.debug("→ getBranchStatus", params);
	const dedupKey = `${params.taskId}:${params.compareRef ?? ""}:${params.refresh ? "refresh" : ""}`;
	const runtime = lifecycleActorRuntime(params.taskId);
	const inFlight = runtime.branchChecks ??= new Map();
	const existing = inFlight.get(dedupKey);
	if (existing) {
		log.debug("getBranchStatus: reusing in-flight request", { taskId: params.taskId });
		return existing;
	}

	// Cap cross-task concurrency: each impl run spawns `git fetch` + `gh` + many
	// local git commands. A wave of panels polling at once (e.g. on wake) would
	// otherwise fork dozens of git processes simultaneously and choke the machine.
	const promise = branchStatusSemaphore.run(() => getBranchStatusImpl(params));
	inFlight.set(dedupKey, promise);
	try {
		return await promise;
	} finally {
		inFlight.delete(dedupKey);
	}
}

async function getTaskDiff(params: {
	taskId: string;
	projectId: string;
	mode: TaskDiffMode;
	compareRef?: string;
	compareLabel?: string;
	count?: number;
}): Promise<TaskDiffResponse> {
	log.info("→ getTaskDiff", params);
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);

	const { worktree, repo, baseBranch, attached } = await requireGitReadContext(project, task);

	// `uncommitted` needs no remote ref; `recent` is purely local — it diffs
	// `HEAD~N..HEAD` and clamps against the already on-disk `origin/<base>`
	// merge-base — so neither pays for a network fetch. An attached repo is never fetched.
	if (!attached && params.mode !== "uncommitted" && params.mode !== "recent" && await git.hasOriginRemote(repo)) {
		await git.fetchCompareRef(repo, baseBranch, undefined, { priority: true });
		const compareRefBranch = params.compareRef?.startsWith("origin/") ? params.compareRef.slice("origin/".length) : null;
		if (compareRefBranch && compareRefBranch !== baseBranch) {
			await git.fetchCompareRef(repo, compareRefBranch, undefined, { priority: true });
		}
	}

	// `uncommitted` never touches the compare ref and `recent` only clamps against
	// it, so neither pays for resolving one.
	const compareRef = params.mode === "uncommitted" || params.mode === "recent"
		? params.compareRef
		: attached
			? await git.resolveReadOnlyCompareRef(repo, baseBranch, params.compareRef)
			: await resolveCompareRef(project, baseBranch, params.compareRef);

	const result = await git.getTaskDiff(worktree, params.mode, {
		baseBranch,
		compareRef,
		// The renderer labels the default ref from the project's base; an attached repo has its own.
		compareLabel: attached && !params.compareRef ? undefined : params.compareLabel,
		count: params.count,
	});
	const skippedBinary = result.skippedFiles.filter((f) => f.reason === "binary").length;
	const skippedLarge = result.skippedFiles.filter((f) => f.reason === "too-large").length;
	log.info("← getTaskDiff", {
		mode: result.mode,
		files: result.files.length,
		binary: skippedBinary,
		large: skippedLarge,
		fallbackReason: result.fallbackReason,
	});
	return result;
}

/**
 * One rebase at a time per task. A second click, or Continue racing Abort, would
 * otherwise start a second git against the worktree the first is rewriting.
 */
const rebasesInFlight = new Set<string>();

async function withRebaseLock<T>(taskId: string, fn: () => Promise<T>): Promise<T> {
	if (rebasesInFlight.has(taskId)) throw new Error("A rebase is already running for this task");
	rebasesInFlight.add(taskId);
	try {
		return await fn();
	} finally {
		rebasesInFlight.delete(taskId);
	}
}

/**
 * Rebase runs git directly in the task's worktree, like the project Pull: no pane,
 * no tmux, no script. A native coordinator owns no tmux session, so the old pane
 * launch died before git ever ran. The answer is what git left in the worktree.
 */
async function rebaseTask(params: { taskId: string; projectId: string; compareRef?: string }): Promise<TaskRebaseOutcome> {
	log.info("→ rebaseTask", params);
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);

	assertGitTask(project, task);
	const worktree = task.worktreePath;

	const outcome = await withRebaseLock(task.id, async () => {
		// A paused rebase is answered before any fetch or ref check: its target may be
		// gone by now, and the user still has to be able to continue or abort it.
		const paused = await pausedTaskRebase(worktree);
		if (paused) return paused;

		const baseBranch = resolveTaskCompareBaseBranch(task, project);
		// The ref the UI promised, resolved the same way the status readout resolves it.
		const rebaseTarget = await resolveCompareRef(project, baseBranch, params.compareRef);
		// Fetch exactly the ref we rebase onto, and only a remote one. A failed fetch
		// never blocked the rebase: it rebases onto the ref already on disk.
		if (rebaseTarget.startsWith("origin/")) {
			await git.fetchCompareRef(project.path, rebaseTarget.slice("origin/".length));
		}
		if (!await git.refExists(worktree, rebaseTarget)) {
			throw new Error(`Cannot rebase: ${rebaseTarget} does not exist in this repository`);
		}
		return startTaskRebase(worktree, rebaseTarget);
	});

	log.info("← rebaseTask", { taskId: task.id.slice(0, 8), kind: outcome.kind });
	return outcome;
}

async function resolveTaskRebase(params: {
	taskId: string;
	projectId: string;
	action: "continue" | "abort";
	pausedRebase: string;
}): Promise<TaskRebaseOutcome> {
	log.info("→ resolveTaskRebase", { taskId: params.taskId, projectId: params.projectId, action: params.action });
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	assertGitTask(project, task);
	const worktree = task.worktreePath;

	const outcome = await withRebaseLock(task.id, () => resolvePausedRebase(worktree, params.action, params.pausedRebase));
	log.info("← resolveTaskRebase", { taskId: task.id.slice(0, 8), action: params.action, kind: outcome.kind });
	return outcome;
}

/** How long `gh pr merge` may take before we stop waiting on it. */
const PR_MERGE_TIMEOUT_MS = 60_000;

/**
 * Merge the branch's open PR through GitHub. This is what "Merge" means whenever
 * a PR exists, and it is deliberately NOT a pane script:
 *
 *  - `gh pr merge` is one API call whose entire output is a line or two, so there
 *    is nothing to watch live — the reason the local git operations get a pane.
 *  - a pane cannot carry the project's gh credential without the bash-only
 *    `getGitHubShellExports` prelude, which is exactly what keeps
 *    `openPullRequest` unavailable on Windows.
 *
 * Branch protection, required reviews and CI gates stay GitHub's to enforce —
 * that is the whole point of merging the PR instead of squashing locally.
 *
 * No `--delete-branch`: the head branch is checked out in the task's worktree, so
 * gh's local delete would fail AFTER the merge already happened and report the
 * whole operation as failed. dev3 removes worktree and branch on task completion.
 */
async function mergeViaPullRequest(
	project: Project,
	task: Task & { worktreePath: string },
	prNumber: number,
	baseBranch: string,
): Promise<void> {
	const method = await github.resolveMergeMethod(project, task.worktreePath);
	log.info("mergeTask: merging the pull request via gh", { taskId: task.id.slice(0, 8), prNumber, method });
	const result = await github.runGitHub(
		project,
		task.worktreePath,
		["pr", "merge", String(prNumber), `--${method}`],
		{ timeoutMs: PR_MERGE_TIMEOUT_MS },
	);
	if (!result.ok) {
		if (isRepositoryDenied(result.stderr)) {
			throw new Error(`${result.stderr}\ndev3 can read this pull request with another signed-in account but never picks one to merge with: choose it in Project Settings → GitHub account.`);
		}
		// gh's own message is the useful one — "not mergeable", "review required",
		// "checks are pending" — so it reaches the user's toast verbatim.
		throw new Error(result.stderr || result.stdout || `gh pr merge #${prNumber} failed (exit ${result.code})`);
	}
	// The local clone still points at the pre-merge base, and both the branch-status
	// poll and the "task done?" offer read origin/<base>.
	await git.fetchOrigin(project.path, baseBranch);
	getPushMessage()?.("gitOpCompleted", { taskId: task.id, projectId: project.id, operation: "merge", ok: true });
	log.info("← mergeTask (pull request merged)", { prNumber, method });
}

/**
 * Merge takes one of two routes, and which one is a property of the repo, not a
 * setting: an open PR for this branch means merge THAT (the user's expectation,
 * and the only route that respects review and CI), and no PR means the local
 * squash into the base branch.
 *
 * `expectRoute` is the renderer's belief, sent along like the push lease's sha:
 * the button already told the user which of the two it would do, so a mismatch is
 * refused instead of silently running the other one — a local squash-and-push
 * behind a confirm that said "merge the PR" is the worst outcome available here.
 */
async function mergeTask(params: { taskId: string; projectId: string; expectRoute?: MergeRoute; compareRef?: string }): Promise<void> {
	log.info("→ mergeTask", params);
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);

	assertGitTask(project, task);
	assertOwnBranch(task, "Merge");

	const liveBranch = await git.getCurrentBranch(task.worktreePath);
	const branchForMerge = liveBranch ?? task.branchName;
	if (!branchForMerge) throw new Error("Task has no branch");

	const baseBranch = resolveTaskCompareBaseBranch(task, project);

	let openPr: { number: number; url: string } | null = null;
	try {
		openPr = (await github.findOpenPullRequest(project, task.worktreePath, branchForMerge, {
			timeoutMs: PR_DETECTION_TIMEOUT_MS, force: true,
		})).pr;
	} catch (err) {
		// No gh, no auth, no network: fall through to the local route, which is what
		// this button did for its whole life.
		log.warn("mergeTask: PR lookup failed, falling back to the local squash", { error: String(err) });
	}
	if (params.expectRoute === "pull-request" && !openPr) {
		throw new Error("No open pull request for this branch any more — refresh the branch status");
	}
	if (params.expectRoute === "local-squash" && openPr) {
		throw new Error(`Pull request #${openPr.number} is open for this branch — refresh the branch status, Merge will merge the PR`);
	}
	if (openPr) {
		await mergeViaPullRequest(project, task, openPr.number, baseBranch);
		return;
	}

	// The local squash checks out and commits in the project folder, which other
	// tasks of a gitless project are editing.
	if (!hasGitWorkflow(project)) {
		throw new Error(LOCAL_MERGE_SHARED_FOLDER_ERROR);
	}

	if (await git.hasOriginRemote(project.path)) await git.fetchOrigin(project.path, baseBranch);
	// The ref the UI measured "N behind" against — passed in by the caller, resolved
	// here when it owns the choice. Spelled `origin/<base>` this guard measured
	// against a ref that does not exist in a remoteless repo, so it never fired.
	const rebaseCheckRef = await resolveCompareRef(project, baseBranch, params.compareRef);
	const status = await git.getBranchStatus(task.worktreePath, rebaseCheckRef);
	// `behind` is 0 both when the branch is up to date and when no fork point
	// exists to measure it from, so the "not rebased" guard has to ask which one
	// this is. Squashing onto a base nothing was compared against is exactly the
	// move that must not happen silently.
	if (status.baseUnreachable) {
		throw new Error(`No common history between ${rebaseCheckRef} and this branch — the local clone is probably shallow (git fetch --unshallow)`);
	}
	if (status.behind > 0) throw new Error("Branch is not rebased — rebase first");

	const { scriptPath, exitFilePath } = gitOpPaths(task.id, "merge");
	const socket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;

	// The pane's cwd IS the project path, so the bash original's leading `cd` was
	// already redundant; the branch choice below used to be an if/elif/else over two
	// `git rev-parse --verify` calls INSIDE the script, and is now decided here,
	// once, for every platform.
	const currentBranch = await git.getCurrentBranch(project.path);
	let checkoutCommand: string[] | null = null;
	if (currentBranch !== baseBranch) {
		// remote-base-ok: not a comparison ref — the local base is missing, so this
		// asks whether a tracking branch can be created from the remote one, and
		// `refExists` answers no when there is no remote.
		checkoutCommand = await git.refExists(project.path, baseBranch)
			? ["git", "checkout", baseBranch]
			: await git.refExists(project.path, `origin/${baseBranch}`)
				? ["git", "checkout", "--track", "-b", baseBranch, `origin/${baseBranch}`]
				: null;
		// Used to be an in-pane message and exit 1. Refusing here surfaces it in the
		// UI instead of in a pane that opens only to say it cannot do anything.
		if (!checkoutCommand) throw new Error(`Base branch ${baseBranch} does not exist locally or on origin`);
	}

	// The subject comes from the branch's own commits or the task title — never
	// from `task.title` alone, which is the first 80 characters of the DESCRIPTION
	// whenever nobody renamed the task, ellipsis included.
	const messagePath = dev3TaskTempPath(task.id, "git-merge-message.txt");
	const commits = await git.listBranchCommitMessages(task.worktreePath, rebaseCheckRef);
	await writeMergeCommitMessage(messagePath, buildMergeCommitMessage({
		commits,
		taskTitle: getTaskTitle(task),
		branchName: branchForMerge,
	}));

	// With a remote, "merge" that stops at the local base branch is a half-landing:
	// the squash commit sits in the main clone, origin/<base> never hears about it,
	// and nothing in the UI says the local base is ahead. The renderer confirms the
	// click first, naming the review/CI bypass.
	// remote-base-ok: the question here IS "does the remote base exist", asked
	// behind hasOriginRemote — not a comparison ref invented for a local repo.
	const pushBase = await git.hasOriginRemote(project.path)
		&& await git.refExists(project.path, `origin/${baseBranch}`);

	await writeLaunchScript(scriptPath, buildGitOpScript(mergeGitOpSpec({
		exitFilePath,
		checkoutCommand,
		baseBranch,
		branchForMerge,
		messagePath,
		pushBase,
	})));

	const paneId = await openGitOpPane(task, project.path, scriptPath, socket);
	monitorGitPane(paneId, task, params.projectId, "merge", socket);

	log.info("← mergeTask (pane opened)", { paneId, pushBase });
}

/**
 * Push, escalating to a leased force push when the branch has diverged from
 * `origin/<branch>` — which it has after every rebase-then-push, the single most
 * common git failure in the app. A plain push there is refused as non-fast-forward
 * and the pane could only print `✗ Push failed (exit 1)`.
 *
 * The decision is made HERE, not in the renderer: the caller cannot ask for a
 * force. The renderer reads the same `remoteAhead` to label the button, so what it
 * promises and what runs come from one number.
 *
 * The lease value is a sha resolved after a fresh fetch, so git compares it
 * against origin's real value during the handshake and refuses if anyone moved the
 * branch in between. Divergence with nothing to fetch (no `origin/<branch>` at
 * all) cannot happen — that is the never-pushed case, and a plain push is right.
 */
async function pushTask(params: { taskId: string; projectId: string }): Promise<void> {
	log.info("→ pushTask", params);
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);

	assertGitTask(project, task);
	assertOwnBranch(task, "Push");

	const { scriptPath, exitFilePath } = gitOpPaths(task.id, "push");
	const socket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;

	const branch = (await git.getCurrentBranch(task.worktreePath)) ?? task.branchName ?? "";
	let lease: { branch: string; expectSha: string } | null = null;
	if (branch && await git.hasOriginRemote(project.path)) {
		await git.fetchOrigin(project.path, branch);
		const diverged = await git.getBehindOriginCount(task.worktreePath, branch);
		if (diverged > 0) {
			const expectSha = await git.resolveRef(task.worktreePath, `origin/${branch}`);
			if (!expectSha) throw new Error(`Cannot lease a force push: origin/${branch} could not be resolved`);
			lease = { branch, expectSha };
			log.info("pushTask: branch diverged from origin, leasing a force push", {
				taskId: task.id.slice(0, 8), branch, diverged, expectSha: expectSha.slice(0, 8),
			});
		}
	}

	await writeLaunchScript(scriptPath, buildGitOpScript(pushGitOpSpec({ exitFilePath, lease })));

	const paneId = await openGitOpPane(task, task.worktreePath, scriptPath, socket);
	monitorGitPane(paneId, task, params.projectId, "push", socket);

	log.info("← pushTask (pane opened)", { paneId, forced: lease !== null });
}

/**
 * PR handoff prompt. `dev3 pr create` is the whole recipe now: it pushes the
 * branch, opens the pull request through `gh`, targets the task's own base branch
 * and appends the origin-task footer itself (from `shared/deep-link.ts`, honouring
 * the user's opt-out) — so the prompt no longer carries the footer text, and the
 * agent can no longer paste it with the wrong task id.
 *
 * The prompt stays on ONE line: it is typed into the pane as raw bytes, and an
 * embedded newline can submit it early on an agent that reads `\n` as Enter.
 */
function createPrAgentPrompt(autoMerge: boolean): string {
	const flag = autoMerge ? " --auto-merge" : "";
	// GitHub holds auto-merge for required checks only, so the user's click must not merge ahead of CI on an unprotected base.
	const guard = autoMerge
		? " Before running it, check that the base branch has required status checks. If it has none, or you cannot tell, leave out --auto-merge, which would merge at once: wait for green CI, then run gh pr merge --squash --match-head-commit <SHA>."
		: "";
	return `Please open a pull request for this branch by running: dev3 pr create --title "..." --description "..."${flag} — it pushes the branch, opens the PR through gh and ends the description with a link back to this dev3 task, so do not run git push or gh pr create yourself and do not write that footer by hand. Choose the title and description from the work in this conversation (pass a long description with --description @<file> rather than inline).${guard}`;
}

const COMMIT_AGENT_PROMPT =
	"Please commit the current changes in this worktree. Review what changed (git status, git diff), stage everything that belongs to the work in this conversation, and create one or more commits with clear English messages describing the change. Do not push.";

function rebaseConflictAgentPrompt(rebaseTarget: string): string {
	// The fetch belongs to a remote target only — telling an agent in a repo with
	// no remote to `git fetch origin` sends it chasing a failure of our making.
	const fetch = rebaseTarget.startsWith("origin/") ? "run `git fetch origin`, then " : "";
	return `This branch cannot be rebased automatically onto ${rebaseTarget} because of merge conflicts. Please rebase it and resolve the conflicts: ${fetch}\`git rebase ${rebaseTarget}\`, resolve each conflict carefully preserving the intent of both sides, \`git add\` the resolved files, and \`git rebase --continue\` until the rebase finishes. If it becomes unsafe, abort with \`git rebase --abort\` and explain what happened.`;
}

// The palette, menu and header all hand a prompt to the same agent. Never report
// delivery for a second command that asked for different merge permissions.
const pendingPrRequests = new Set<string>();
async function createPullRequest(params: { taskId: string; projectId: string; autoMerge?: boolean }) {
	const key = `${params.projectId}:${params.taskId}`;
	if (pendingPrRequests.has(key)) throw new Error("A pull request prompt is already being sent");
	pendingPrRequests.add(key);
	try {
		return await sendPullRequestPrompt(params);
	} finally {
		pendingPrRequests.delete(key);
	}
}

async function sendPullRequestPrompt(params: { taskId: string; projectId: string; autoMerge?: boolean }): Promise<{ delivery: AgentPromptDelivery }> {
	log.info("→ createPullRequest", params);
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);

	assertGitTask(project, task);
	assertOwnBranch(task, "Create pull request");

	if (!await github.isGitHubRepo(project, task.worktreePath)) {
		throw new Error("Create pull request needs a GitHub remote — `gh` is the only forge client dev3 speaks");
	}

	// The footer's two gates (no `dev3://` handler on this platform, and the user's
	// `prOriginTaskLink` preference) now live in `dev3 pr create` itself, so this
	// handoff neither reads settings nor builds the line.
	const delivery = await deliverAgentPrompt(task, createPrAgentPrompt(params.autoMerge ?? false));
	log.info("← createPullRequest", { taskId: task.id.slice(0, 8), status: delivery.status, reason: delivery.reason });
	return { delivery };
}

/**
 * Rebase-conflict handoff: when `git rebase` cannot apply cleanly (canRebase is
 * false), the UI routes the Rebase button here instead of opening a doomed
 * auto-rebase pane. We ask the agent in the task terminal to perform the rebase
 * and resolve the conflicts. Returns the delivery verdict so the UI can confirm the
 * handoff, warn that no terminal exists, or say it could not be confirmed.
 */
async function rebaseTaskViaAgent(params: { taskId: string; projectId: string; compareRef?: string }): Promise<{ delivery: AgentPromptDelivery }> {
	log.info("→ rebaseTaskViaAgent", params);
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);

	assertGitTask(project, task);

	const baseBranch = resolveTaskCompareBaseBranch(task, project);
	const rebaseTarget = await resolveCompareRef(project, baseBranch, params.compareRef);
	const delivery = await deliverAgentPrompt(task, rebaseConflictAgentPrompt(rebaseTarget));
	log.info("← rebaseTaskViaAgent", { taskId: task.id.slice(0, 8), status: delivery.status, reason: delivery.reason });
	return { delivery };
}

/**
 * Commit handoff: the git row's Commit button never runs `git commit` itself —
 * choosing what to stage and how to word the message is exactly the agent's job
 * (issue #271). Mirrors the Create-PR / rebase-conflict handoffs and returns the
 * delivery verdict.
 */
async function commitTaskViaAgent(params: { taskId: string; projectId: string }): Promise<{ delivery: AgentPromptDelivery }> {
	log.info("→ commitTaskViaAgent", params);
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);

	assertGitTask(project, task);

	const delivery = await deliverAgentPrompt(task, COMMIT_AGENT_PROMPT);
	log.info("← commitTaskViaAgent", { taskId: task.id.slice(0, 8), status: delivery.status, reason: delivery.reason });
	return { delivery };
}

async function openPullRequest(params: { taskId: string; projectId: string }): Promise<void> {
	log.info("→ openPullRequest", params);
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);

	assertGitTask(project, task);

	// The ONE git-op pane still on hand-written bash, and deliberately so: its
	// prelude is `github.getGitHubShellExports()` — a `gh auth token` subshell,
	// `[ -z ]`, `export`, `unset` — which lives in github.ts and is a body port of
	// its own, not a git-op one. Launching it through the dialect would hand that
	// bash text to PowerShell, which is strictly worse than a clear refusal: the
	// pane would open, print parse errors, and leave no PR opened and no verdict.
	if (launchDialectId() === "windows-powershell") {
		throw new Error("Opening a pull request from the pane is not supported on Windows yet — use the PR link in the task panel");
	}

	const { scriptPath, exitFilePath } = gitOpPaths(task.id, "openPR");
	const socket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
	const githubEnvExports = await github.getGitHubShellExports(project);

	const script = [
		`#!/bin/bash`,
		...githubEnvExports,
		`set -x`,
		`gh pr view --web 2>&1`,
		`EXIT_CODE=$?`,
		`set +x`,
		`echo $EXIT_CODE > "${exitFilePath}"`,
		`echo ""`,
		`if [ $EXIT_CODE -eq 0 ]; then`,
		`  printf '\\033[1;32m✓ PR opened in browser\\033[0m\\n'`,
		`  sleep 5`,
		`else`,
		`  printf '\\033[1;31m✗ Failed to open PR (exit %s)\\033[0m\\n' "$EXIT_CODE"`,
		`  echo "Press any key to close."`,
		`  read -n 1 -s`,
		`fi`,
	].join("\n") + "\n";
	await writeLaunchScript(scriptPath, script);

	const paneId = await openGitOpPane(task, task.worktreePath, scriptPath, socket);
	monitorGitPane(paneId, task, params.projectId, "openPR", socket);

	log.info("← openPullRequest (pane opened)", { paneId });
}

/** What the New Task modal needs to know about a picked folder: is it in a git repo, and which branch would a worktree start from. */
async function inspectOpsFolder(params: { path: string }): Promise<{ repoRoot: string | null; defaultBranch: string | null }> {
	const found = await git.getRepoTopLevel(params.path);
	const repoRoot = found && !isInsideOpsDir(found) ? found : null;
	const defaultBranch = repoRoot ? await git.getDefaultBranch(repoRoot, { local: true }).catch(() => null) : null;
	return { repoRoot, defaultBranch };
}

const TEARING_DOWN_ATTACH_ERROR = "The task is being closed; its repository cannot be changed now";

/**
 * Attach (or detach, with `path: null`) a local git repo to an Operations task so
 * its diff can be read and reviewed. Attaching a subfolder stores the repo root.
 */
async function setTaskAttachedRepo(params: { taskId: string; projectId: string; path: string | null }): Promise<Task> {
	log.info("→ setTaskAttachedRepo", params);
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	if (project.kind !== "virtual") throw new Error("A repository can only be attached to an Operations task");
	if (isOpsWorktreeTask(task)) throw new Error("The repository of a worktree task cannot be changed");
	// A close in flight removes only the repo its dialog approved; swapping it mid-teardown is refused.
	if (task.runtimeState?.runtime === "tearing-down") throw new Error(TEARING_DOWN_ATTACH_ERROR);

	let root: string | null = null;
	if (params.path !== null) {
		root = await git.getRepoTopLevel(params.path);
		if (!root) throw new Error(`Not a git repository: ${params.path}`);
		if (isInsideOpsDir(root)) {
			const own = task.opsWorkDir ? null : repoPathInOwnTaskFolder(root, task.worktreePath || folderWorkDir(project, task));
			if (!own) throw new Error(`A repository inside another Operations task's folder cannot be attached: ${root}`);
			root = own;
		}
	}
	// Detected once here, not on every status poll: a repo without origin/HEAD makes detection hit the network.
	const defaultBranch = root ? await git.getDefaultBranch(root, { local: true }).catch(() => null) : null;
	// Rechecked under the tasks lock: a close that started during the awaits above must not have its repo swapped.
	const { task: updated } = await data.updateTaskWith(project, task.id, (current) => {
		if (current.runtimeState?.runtime === "tearing-down") throw new Error(TEARING_DOWN_ATTACH_ERROR);
		return { updates: { attachedRepo: root, ...(defaultBranch ? { baseBranch: defaultBranch } : {}) }, result: null };
	});
	getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });

	if (root && isActive(updated.status)) {
		try {
			await deliverAgentPrompt(updated, `A git repository is attached to this task: ${root}. The user reviews its changes (diff) in dev3. Do your git work there.`);
		} catch (err) {
			log.warn("setTaskAttachedRepo: agent prompt not delivered (non-fatal)", { taskId: task.id.slice(0, 8), error: String(err) });
		}
	}
	return updated;
}

async function listBranches(params: { projectId: string }): Promise<Array<{ name: string; isRemote: boolean }>> {
	const project = await data.getProject(params.projectId);
	return git.listBranches(project.path);
}

async function fetchBranches(params: { projectId: string; forkRef?: string }): Promise<Array<{ name: string; isRemote: boolean }>> {
	const project = await data.getProject(params.projectId);
	if (params.forkRef) {
		const colonIdx = params.forkRef.indexOf(":");
		if (colonIdx > 0) {
			const forkOwner = params.forkRef.slice(0, colonIdx);
			const branchName = params.forkRef.slice(colonIdx + 1);
			if (forkOwner && branchName) {
				if (!await git.fetchFork(project.path, forkOwner, branchName)) {
					throw new Error(`Could not fetch ${branchName} from fork ${forkOwner}`);
				}
			}
		}
	} else {
		// The refresh button: a fetch that failed minutes ago must not skip this one.
		await git.fetchOrigin(project.path, undefined, undefined, { force: true });
	}
	return git.listBranches(project.path);
}

const PULLABLE_BRANCHES = new Set(["main", "master"]);

// Background fetch pacing for the pull-button "behind origin" indicator.
// The renderer polls every ~15s; refreshing remote refs that often would
// reintroduce the network churn removed in PR #648, so fetch at most once
// per interval and let the cheap local rev-list pick up the result later.
const BEHIND_FETCH_INTERVAL_MS = 3 * 60_000;
const behindFetchLastAttempt = new Map<string, number>();

function maybeRefreshOriginRef(projectPath: string, branch: string): void {
	const now = Date.now();
	const last = behindFetchLastAttempt.get(projectPath) ?? 0;
	if (now - last < BEHIND_FETCH_INTERVAL_MS) return;
	behindFetchLastAttempt.set(projectPath, now);
	// Fire-and-forget: the next poll reads the updated origin/<branch> ref.
	void git.fetchOrigin(projectPath, branch).catch((err) => {
		log.debug("behind-indicator fetch failed (non-fatal)", { projectPath, branch, error: String(err) });
	});
}

type ProjectCurrentBranch = { branch: string | null; isBaseBranch: boolean; isDirty: boolean; behindOrigin: number };

// Every open window and remote browser polls this per project; concurrent calls
// share one run so a slow repo cannot accumulate git processes (#2153).
const projectBranchInFlight = new Map<string, Promise<ProjectCurrentBranch>>();

function getProjectCurrentBranch(params: { projectId: string }): Promise<ProjectCurrentBranch> {
	const existing = projectBranchInFlight.get(params.projectId);
	if (existing) return existing;
	const promise = readProjectCurrentBranch(params.projectId)
		.finally(() => projectBranchInFlight.delete(params.projectId));
	projectBranchInFlight.set(params.projectId, promise);
	return promise;
}

async function readProjectCurrentBranch(projectId: string): Promise<ProjectCurrentBranch> {
	const project = await data.getProject(projectId);
	const [branch, isDirty] = await Promise.all([
		git.getCurrentBranch(project.path),
		git.isWorktreeDirty(project.path),
	]);
	const isBaseBranch = !branch || branch === project.defaultBaseBranch;

	let behindOrigin = 0;
	if (branch && PULLABLE_BRANCHES.has(branch)) {
		maybeRefreshOriginRef(project.path, branch);
		behindOrigin = await git.getBehindOriginCount(project.path, branch);
	}
	return { branch, isBaseBranch, isDirty, behindOrigin };
}

async function pullProjectMain(params: { projectId: string }): Promise<{
	ok: boolean;
	branch: string | null;
	output: string;
	error: string;
}> {
	log.info("→ pullProjectMain", params);
	const project = await data.getProject(params.projectId);
	const branch = await git.getCurrentBranch(project.path);

	if (!branch) {
		const error = "Detached HEAD — switch to a branch first";
		log.warn("pullProjectMain: detached HEAD", { projectId: params.projectId });
		return { ok: false, branch: null, output: "", error };
	}
	if (!PULLABLE_BRANCHES.has(branch)) {
		const error = `Refusing to pull on branch '${branch}' — only main or master is allowed from this button`;
		log.warn("pullProjectMain: branch not pullable", { projectId: params.projectId, branch });
		return { ok: false, branch, output: "", error };
	}

	const result = await git.pullOrigin(project.path, branch);
	log.info("← pullProjectMain", { branch, ok: result.ok });
	return {
		ok: result.ok,
		branch,
		output: result.stdout,
		error: result.stderr,
	};
}

async function getProjectPRs(params: { projectId: string }): Promise<PRInfo[]> {
	log.info("→ getProjectPRs", params);
	const project = await data.getProject(params.projectId);

	try {
		const infos = await github.listOpenPullRequests(project, project.path);
		await persistProjectPrIdentities(project, infos);
		log.info("← getProjectPRs", { count: infos.length });
		return infos;
	} catch (err) {
		// Lack of access is logged once, by the reader.
		if (!(err instanceof RepositoryAccessError)) log.warn("getProjectPRs failed (non-fatal)", { error: String(err) });
	}

	return [];
}

/**
 * "Send later" — queue a scheduled message on a task's live agent. Thin RPC
 * wrapper over the scheduler core (validation + cap + broadcast live there).
 */
async function scheduleMessage(params: {
	taskId: string;
	projectId: string;
	at: string;
	text: string;
	target: ScheduledMessageTarget;
}): Promise<Task> {
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	// The only caller is ScheduleMessageModal, so a human typed this. Stamped at
	// queue time because the fire happens hours later, when nothing could tell.
	return scheduleMessageCore(project, task, { text: params.text, at: params.at, target: params.target, origin: "user" });
}

/** Cancel one pending scheduled message (chip → "Cancel"). */
async function cancelScheduledMessage(params: { taskId: string; projectId: string; messageId: string }): Promise<Task> {
	const project = await data.getProject(params.projectId);
	return cancelScheduledMessageCore(project, params.taskId, params.messageId);
}

/** Deliver a pending scheduled message immediately and remove it (chip → "Send now"). */
async function sendScheduledMessageNow(params: { taskId: string; projectId: string; messageId: string }): Promise<Task> {
	const project = await data.getProject(params.projectId);
	return sendScheduledMessageNowCore(project, params.taskId, params.messageId);
}

/** Save or clear the task's message draft (Send later modal autosave). */
async function saveMessageDraft(params: { taskId: string; projectId: string; text: string; sendOnStop?: boolean; expectedUpdatedAt?: string | null; strict?: boolean }): Promise<Task> {
	const project = await data.getProject(params.projectId);
	return saveMessageDraftCore(project, params.taskId, { text: params.text, sendOnStop: params.sendOnStop, expectedUpdatedAt: params.expectedUpdatedAt, strict: params.strict });
}

/** Send the saved message draft now (modal "Send" / chip "Send now"). */
async function sendMessageDraft(params: { taskId: string; projectId: string }): Promise<Task> {
	const project = await data.getProject(params.projectId);
	return sendMessageDraftCore(project, params.taskId);
}

export const gitOperationHandlers = {
	getBranchStatus,
	getUnsavedWork,
	refreshTaskPrStatus,
	getTaskDiff,
	prepareMergeCompletionPrompt,
	dismissMergeCompletionPrompt,
	listPendingMergeOffers,
	rebaseTask,
	resolveTaskRebase,
	rebaseTaskViaAgent,
	commitTaskViaAgent,
	mergeTask,
	pushTask,
	createPullRequest,
	openPullRequest,
	setTaskAttachedRepo,
	inspectOpsFolder,
	listBranches,
	fetchBranches,
	resolvePrUrl,
	// Only a non-base branch needs the dirty-worktree warning. Don't wait for the
	// pull indicator's full git status, fetch or ahead/behind counts on the base.
	async getTaskStartBranch({ projectId }: { projectId: string }) {
		const project = await data.getProject(projectId);
		const branch = await git.getCurrentBranch(project.path);
		const isBaseBranch = !branch || branch === (project.defaultBaseBranch || "main");
		return { branch, isBaseBranch, isDirty: !isBaseBranch && await git.isWorktreeDirty(project.path) };
	},
	getProjectCurrentBranch,
	getProjectPRs,
	pullProjectMain,
	scheduleMessage,
	cancelScheduledMessage,
	sendScheduledMessageNow,
	saveMessageDraft,
	sendMessageDraft,
};
