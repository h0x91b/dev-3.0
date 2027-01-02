import type { LaunchSource, TaskSource } from "../../shared/telemetry-agent";
import type { StartAsker } from "../../shared/pending-start";
import { mainPaneEntry } from "../../shared/main-pane-entry";
import { soundBatchField } from "../../shared/approval-batch";
import type { TaskCompletionOwner, AgentFamily, ReviewedPullRequest, AgentCancellationRequest, AgentCompletionRequest, AgentLaunchChoice, LaunchAfterUntil, LaunchVariant, NativeTerminalAvailability, Project, Task, TaskOrigin, TaskPriority, TaskResetConsent, TaskResetResult, TaskStatus, TaskTerminalBackendInfo, TaskType } from "../../shared/types";
import { rememberVariantBedrockProfile } from "../bedrock-profile-pref";
import type { TerminalBackendIdentity } from "../../shared/terminal-backend-identity";
import { isTaskSoundEnabled } from "../../shared/task-sound-statuses";
import { isDev3Variant } from "../../shared/dev3-agent";
import { cardsForFinishedTasks, isFinishedTask, type FinishedTaskDetail } from "../../shared/finished-task-cards";
import { terminalIsSecondary } from "../harness-sender";
import { gitInstalled } from "../git-binary";
import { GIT_MISSING_ERROR, ACTIVE_STATUSES, BUILTIN_OPS_BOARD_NAME, TERMINAL_STATUSES, DRAFT_TASK_ACTIVATION_ERROR, LAUNCH_AFTER_UNTIL, getTaskTitle, hasGitWorkflow, normalizeTaskType, OWN_WORKTREE_NOT_A_REPO_ERROR, reviewTaskTitle, taskUsesWorktree } from "../../shared/types";
import { armLaunchAfter, clearLaunchAfter, setLaunchAfterPreApproved, startLaunchAfterNow } from "../launch-after";
import * as data from "../data";
import { resolveTaskAgentHooks } from "../agent-hooks-refresh";
import { getAgentAdapter } from "../../shared/agent-adapters/registry";
import { loadTaskLineage } from "../task-lineage";
import { epicForNewTask } from "../task-epics";
import * as git from "../git";
import * as github from "../github";
import { type AgentRequestDialog, completionRequestsRestored, getAgentRequestState, pendingAgentLaunchDialogs, pendingCompletionTarget, holdAgentRequestAutoApprove as holdAutoApprove, listPendingAgentRequests, markAgentRequestShown as markShown, pendingLaunchTarget, resolveAgentRequest, setAgentRequestLaunchDraft } from "../agent-requests";
import { loadSettingsSync, recordFavoriteUsages } from "../settings";
import { emitTaskSound, takeResetBranchOutcome } from "../lifecycle/executor";
import { getPushMessage, isActive, log, pushCliAttention, pushCliToast } from "./shared";
import { autoLaunchDeferral } from "../account-router";
import { dispatchGuardedLifecycleEvent, dispatchLifecycleEvent, removeLifecycleActor } from "../lifecycle/service";
import type { LifecycleEvent } from "../lifecycle/events";
import { AGENT_ALREADY_RUNNING_CANCEL_ERROR, cancelPreparationEvent } from "../lifecycle/launched-runs";
import { assertKnownLabelIds, labelPatch } from "../board-operations/labels";
import { isScratchPlaceholderDescription, planTitleAndDescription, updateTaskMetadata, withoutUnchanged } from "../board-operations/task-metadata";
import { nextKeepAliveState } from "../../shared/keep-alive";
import { boardPorts } from "../board-operations/runtime";
import { USER_ACTOR } from "../board-operations/types";
import { getResourceUsage } from "../resource-monitor";
import { isInsideOpsDir } from "../ops-worktree";
import { resolveTaskStartRef } from "../task-start-ref";
import { assertLaunchAgentsInstalled, routableLaunch } from "../agent-launch-availability";
import { pickedEarlier } from "../../shared/launch-payment";
import { rememberPayments, type RoutedVariant, routeDev3Launch, withDefaultAccounts, withRoutedDev3Launch } from "../dev3-launch-accounts";
import {
	nativeTerminalAvailability,
	readTaskTerminalBackendState,
	switchTaskTerminalBackend,
} from "../task-terminal-backend-switch";
import { assertNoMovedAgentPane } from "./tmux-pty";
import {
	readNewTaskTerminalBackendPreference,
	writeNewTaskTerminalBackendPreference,
} from "../terminal-backend-preference";

function scratchPlaceholder(now: Date = new Date()): string {
	const hh = String(now.getHours()).padStart(2, "0");
	const mm = String(now.getMinutes()).padStart(2, "0");
	return `Scratch — ${hh}:${mm}`;
}

/**
 * Title for a draft parked before anything was typed into the description — the
 * card has to stay recognisable on the board. Unlike the scratch placeholder
 * this never enters `description`: a draft's description must stay empty so
 * "Save" remains unavailable until the user actually writes the prompt.
 */
/**
 * The pull request a review ref belongs to, from the repository the ref came
 * from — a fork remote's `owner/x` asks for that owner's PR, never a namesake
 * branch on another fork. Null when there is none or gh cannot answer.
 */
/** `headSha` is the commit the review sits on; it vouches for a PR that is no longer open. */
async function pullRequestForReviewRef(project: Project, existingBranch: string, headSha?: string | null) {
	const branch = await git.localBranchNameForRef(project.path, existingBranch);
	const forkOwner = await git.forkRemoteOf(project.path, existingBranch);
	const sha = headSha ?? await git.resolveRef(project.path, existingBranch);
	const pr = await github.findPullRequestForHead(project, project.path, branch, { forkOwner, headSha: sha, timeoutMs: 15_000 });
	return { branch, pr };
}

function reviewedPrOf(pr: { number: number; url: string; title?: string | null } | null): ReviewedPullRequest | null {
	if (!pr?.url) return null;
	return { number: pr.number, url: pr.url, ...(pr.title ? { title: pr.title } : {}) };
}

/**
 * A DRAFT name for a PR-review task, at creation, from what dev3 already knows
 * about the branch, plus the PR it reviews. The reviewing agent owns the final
 * title — the preset prompt tells it to replace this one once it has read the
 * diff, which dev3 never does. This exists because the card must not be
 * anonymous in the meantime, and because the prompt is overridable per project
 * and app-wide: a naming rule that lived only there would silently skip every
 * user who customised it.
 * Best-effort; title "" means "keep the description-derived title".
 */
async function reviewIdentityForBranch(project: Project, existingBranch: string): Promise<{ title: string; reviewedPr: ReviewedPullRequest | null }> {
	try {
		const { branch, pr } = await pullRequestForReviewRef(project, existingBranch);
		let author = pr?.author ?? null;
		let topic = pr?.title ?? null;
		// No pull request, or one gh could not fully describe: the branch tip still
		// knows who wrote it and what they called it.
		if (!author || !topic) {
			const tip = await git.refAuthorAndSubject(project.path, existingBranch);
			author ??= tip.author;
			topic ??= tip.subject;
		}
		return { title: reviewTaskTitle({ prNumber: pr?.number ?? null, branch, author, topic }), reviewedPr: reviewedPrOf(pr) };
	} catch (err) {
		log.warn("reviewIdentityForBranch failed, keeping the derived title", { error: String(err) });
		return { title: "", reviewedPr: null };
	}
}

const reviewedPrLookups = new Map<string, Promise<ReviewedPullRequest | null>>();

/**
 * The PR a review task reviews, for tasks created before `reviewedPr` was
 * stored: looked up once from `existingBranch` and persisted, so every surface
 * reads the same stored identity afterwards. Not found is NOT persisted — the
 * renderer asks at most once per session, and a later session may find it.
 */
export async function resolveReviewedPr(params: { projectId: string; taskId: string }): Promise<ReviewedPullRequest | null> {
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	if (task.reviewedPr) return task.reviewedPr;
	if (project.kind === "virtual" || !task.existingBranch || (task.taskType !== "pr-review" && !task.foreignCode)) return null;
	const pending = reviewedPrLookups.get(task.id);
	if (pending) return pending;
	const lookup = (async () => {
		try {
			const headSha = task.worktreePath ? await git.getHeadSha(task.worktreePath) : null;
			const reviewedPr = reviewedPrOf((await pullRequestForReviewRef(project, task.existingBranch!, headSha)).pr);
			if (!reviewedPr) return null;
			const updated = await data.updateTask(project, task.id, { reviewedPr });
			getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
			log.info("resolveReviewedPr: stored", { taskId: task.id.slice(0, 8), pr: reviewedPr.number });
			return reviewedPr;
		} catch (err) {
			log.warn("resolveReviewedPr failed", { taskId: task.id.slice(0, 8), error: String(err) });
			return null;
		} finally {
			reviewedPrLookups.delete(task.id);
		}
	})();
	reviewedPrLookups.set(task.id, lookup);
	return lookup;
}

function draftPlaceholderTitle(now: Date = new Date()): string {
	const hh = String(now.getHours()).padStart(2, "0");
	const mm = String(now.getMinutes()).padStart(2, "0");
	return `Draft — ${hh}:${mm}`;
}

/** The main pane names the agent that really launched, even when the task follows the default agent. */
async function bellAgentOf(task: Task): Promise<{ baseCommand: string; family?: AgentFamily } | null> {
	const panes = task.sessionState?.panes ?? [];
	const main = mainPaneEntry(panes);
	if (main?.agentCmd) return { baseCommand: main.agentCmd, family: main.agentFamily ?? undefined };
	return resolveTaskAgentHooks(task);
}

export async function handleBellAutoStatus(taskId: string): Promise<void> {
	try {
		const projects = [...await data.loadProjects(), ...await data.loadVirtualProjects()];
		for (const project of projects) {
			const tasks = await data.loadTasks(project);
			const task = tasks.find((candidate) => candidate.id === taskId);
			if (!task) continue;
			// A terminal agent beside a conversation that owns the card rings for itself only.
			if (terminalIsSecondary(task)) return;
			// Its hooks already report this wait, and a turn-end BEL can land before Stop.
			const agent = await bellAgentOf(task);
			if (agent && getAgentAdapter(agent.baseCommand, agent.family).hooksReportPermissionWaits) return;
			log.info("Bell auto-transition requested", { taskId: taskId.slice(0, 8) });
			await dispatchLifecycleEvent(project.id, task.id, {
				type: "moveRequested",
				target: { status: "user-questions" },
				guards: { ifStatus: "in-progress" },
			}, { project, task });
			return;
		}
	} catch (err) {
		log.error("handleBellAutoStatus failed", { taskId: taskId.slice(0, 8), error: String(err) });
	}
}

async function getTasks(params: { projectId: string; finishedTasks?: FinishedTaskDetail; taskIds?: string[] }): Promise<Task[]> {
	const { taskIds, ...asked } = params;
	log.info("→ getTasks", { ...asked, ...(taskIds ? { asked: taskIds.length } : {}) });
	const project = await data.getProject(params.projectId);
	const wanted = taskIds && new Set(taskIds);
	const tasks = (await data.loadTasks(project)).filter((task) => !wanted || wanted.has(task.id));
	log.info(`← getTasks: ${tasks.length} task(s)`);
	return cardsForFinishedTasks(tasks, params.finishedTasks ?? "whole");
}

async function getTaskDetails(params: { projectId: string; taskId: string }): Promise<Task | null> {
	const tasks = await data.loadTasks(await data.getProject(params.projectId));
	return tasks.find((task) => task.id === params.taskId) ?? null;
}

async function getFinishedTaskDescriptions(params: { projectId: string }): Promise<Record<string, string>> {
	const tasks = await data.loadTasks(await data.getProject(params.projectId));
	return Object.fromEntries(tasks.filter(isFinishedTask).map((task) => [task.id, task.description]));
}

async function getAllProjectTasks(): Promise<{ projectId: string; tasks: Task[]; todoCount: number }[]> {
	log.info("→ getAllProjectTasks");
	// Include virtual ("Operations") boards — otherwise the dashboard shows no
	// active operations and the working-folder conflict check (which compares
	// against active operations) never fires.
	const projects = [...await data.loadProjects(), ...await data.loadVirtualProjects()];
	const results = await Promise.all(
		projects.map(async (project) => {
			const tasks = await data.loadTasks(project);
			const active = tasks.filter((task) => ACTIVE_STATUSES.includes(task.status));
			// Free: the full list is already in hand. Only `todo` counts — completed
			// and cancelled are archive, not work the caller is failing to show.
			const todoCount = tasks.filter((task) => task.status === "todo").length;
			return { projectId: project.id, tasks: active, todoCount };
		}),
	);
	const totalActive = results.reduce((sum, result) => sum + result.tasks.length, 0);
	log.info(`← getAllProjectTasks: ${totalActive} active task(s) across ${projects.length} project(s)`);
	return results;
}

/**
 * The repo an Operations task's folder belongs to, shared by createTask and editTask. The
 * default branch is detected once and stored; a worktree needs it, so that case surfaces the error.
 */
async function resolveOpsRepo(project: Project, opsWorkDir?: string | null, wantWorktree?: boolean): Promise<{
	attachedRepo: string | null;
	opsWorktree: boolean;
	baseBranch: string | null;
}> {
	const found = project.kind === "virtual" && opsWorkDir ? await git.getRepoTopLevel(opsWorkDir) : null;
	// A repo inside another task's managed dir goes with that task: keep the folder, attach nothing.
	const attachedRepo = found && !isInsideOpsDir(found) ? found : null;
	const opsWorktree = !!attachedRepo && wantWorktree === true;
	const baseBranch = attachedRepo
		? opsWorktree ? await git.getDefaultBranch(attachedRepo, { local: true }) : await git.getDefaultBranch(attachedRepo, { local: true }).catch(() => null)
		: null;
	return { attachedRepo, opsWorktree, baseBranch };
}

/**
 * The one place a task is born. The CLI (`dev3 task create`) routes through it
 * too — a second creation path is how `foreignCode` came to be set in the GUI
 * and nowhere else.
 */
/**
 * Whether a task of this project may take {@link Task.ownWorktree}: only a git
 * project with the git workflow off, and only when its folder is a repository.
 * Throws when the caller asked for one the folder cannot give.
 */
async function resolveOwnWorktree(project: Project, requested: boolean | undefined): Promise<boolean> {
	if (requested !== true || project.kind === "virtual" || hasGitWorkflow(project)) return false;
	if (!gitInstalled()) throw new Error(GIT_MISSING_ERROR);
	if (!(await git.isGitRepo(project.path))) throw new Error(OWN_WORKTREE_NOT_A_REPO_ERROR);
	return true;
}

export async function createTask(params: { projectId: string; intentId?: string; description: string; title?: string; status?: TaskStatus; existingBranch?: string; scratch?: boolean; draft?: boolean; opsWorkDir?: string; opsWorktree?: boolean; priority?: TaskPriority; taskType?: TaskType; origin?: TaskOrigin; epicId?: string; ownWorktree?: boolean; coordinatorJob?: boolean; quietStart?: boolean; createAndRun?: boolean; actor?: LaunchSource; createSource?: TaskSource }): Promise<Task> {
	log.info("→ createTask", {
		projectId: params.projectId,
		requestedStatus: params.status ?? "todo",
		scratch: params.scratch === true,
		draft: params.draft === true,
		descriptionLength: params.description.length,
		hasExistingBranch: Boolean(params.existingBranch),
		hasOpsWorkDir: Boolean(params.opsWorkDir),
		ownWorktree: params.ownWorktree === true,
		priority: params.priority,
		taskType: params.taskType,
		origin: params.origin?.kind ?? "user",
		hasEpic: Boolean(params.epicId),
	});
	const project = await data.getProject(params.projectId);
	const isScratch = params.scratch === true;
	const isDraft = params.draft === true;
	// A draft is the exact opposite of a scratch task (unfinished vs launch-now)
	// and can never be created straight into a running column.
	if (isDraft && isScratch) throw new Error("A task cannot be both a draft and a scratch task");
	if (isDraft && isActive(params.status ?? "todo")) {
		throw new Error("A draft task cannot be created into an active status");
	}
	// Scratch tasks always start in "todo" with a placeholder title so the
	// Launch Variants modal can open and let the user pick the agent before
	// anything is actually spawned. The `scratch: true` flag is persisted so
	// that when spawnVariants and the lifecycle actor eventually launch the
	// agent, the prompt is blanked (the placeholder is NOT sent to the agent).
	const status = isScratch ? "todo" : (params.status || "todo");
	const description = isScratch ? scratchPlaceholder() : params.description;
	// Whose code is this task about? Decided once, here, from the ref the task starts
	// on — a remote or fork branch means the commits are someone else's, so dev3 must
	// not run that branch's own config (see Task.foreignCode). Asked now rather than at
	// each launch because a merged pull request's branch disappears upstream, and a
	// later check would silently promote the task back to "my own work".
	const ownWorktree = await resolveOwnWorktree(project, params.ownWorktree);
	const usesWorktree = taskUsesWorktree(project, { ownWorktree });
	const foreignCode = !usesWorktree
		? false
		: await git.isForeignBranchRef(project.path, params.existingBranch);
	// A review task's draft identity beats a title derived from the description: the
	// description leads with the review preamble, so every review card otherwise
	// reads the same. A title the USER typed still wins — the modal sends that as
	// `customTitle` after creation, which getTaskTitle prefers over this one.
	const reviewIdentity = params.taskType === "pr-review" && params.existingBranch && usesWorktree && !isScratch
		? await reviewIdentityForBranch(project, params.existingBranch)
		: null;
	const reviewTitle = reviewIdentity?.title ?? "";
	const { attachedRepo, opsWorktree, baseBranch } = await resolveOpsRepo(project, params.opsWorkDir, params.opsWorktree);
	const createSource = params.createSource ?? (params.createAndRun === true && !isDraft && !isScratch ? "create_and_run" : undefined);
	const extras: Parameters<typeof data.addTask>[3] = {
		...(params.existingBranch ? { existingBranch: params.existingBranch } : {}),
		...(foreignCode ? { foreignCode: true } : {}),
		...(params.intentId ? { createIntentId: params.intentId } : {}),
		...(params.actor ? { actor: params.actor } : {}),
		...(createSource ? { createSource } : {}),
		...(isScratch ? { scratch: true } : {}),
		...(isDraft ? { draft: true } : {}),
		...(isDraft && !params.description.trim() ? { title: draftPlaceholderTitle() } : {}),
		// A preset preamble leads the description, so the caller supplies the title
		// derived from the user's own text. Never for a scratch task, whose
		// description is a placeholder.
		...(reviewTitle
			? { title: reviewTitle }
			: !isScratch && params.title?.trim() ? { title: params.title.trim() } : {}),
		...(params.opsWorkDir && !opsWorktree ? { opsWorkDir: params.opsWorkDir } : {}),
		...(ownWorktree ? { ownWorktree: true } : {}),
		...(params.coordinatorJob ? { coordinatorJob: true } : {}),
		...(params.quietStart ? { quietStart: true } : {}),
		...(attachedRepo ? { attachedRepo } : {}),
		// The work dir of a worktree-mode task is managed, and its branch starts from the repo's default.
		...(opsWorktree ? { opsWorktree: true } : {}),
		...(attachedRepo && baseBranch ? { baseBranch } : {}),
		...(params.priority ? { priority: params.priority } : {}),
		...(params.taskType ? { taskType: params.taskType } : {}),
		...(reviewIdentity?.reviewedPr ? { reviewedPr: reviewIdentity.reviewedPr } : {}),
		...(params.origin ? { origin: params.origin } : {}),
		...(params.epicId ? { epicId: params.epicId } : {}),
	};
	const initialStatus = isActive(status) ? "todo" : status;
	const createdTask = await data.addTask(project, description, initialStatus, Object.keys(extras).length ? extras : undefined);
	const task = isActive(status) ? { ...createdTask, status: "todo" as const } : createdTask;

	if (isActive(status)) {
		log.info("Created into active status, preparing through lifecycle actor", { taskId: task.id });
		const updated = await dispatchLifecycleEvent(project.id, task.id, {
			type: "moveRequested",
			target: { status, customColumnId: null },
			preparation: {
				launch: {
					label: "create",
					agentId: task.agentId,
					configId: task.configId,
					existingBranch: task.existingBranch ?? undefined,
				},
				awaitCompletion: true,
				publishColumn: false,
			},
		}, { project, task });
		log.info("← createTask (with worktree)", { taskId: task.id });
		return updated;
	}

	log.info("← createTask", { taskId: task.id });
	return task;
}

/**
 * A bare scratch task parked in To Do, ready for the agent-launch approval
 * dialog to pick an agent for it. Same shape the "Scratch Task" button produces:
 * the `Scratch — HH:mm` placeholder as description and `scratch: true`, which is
 * what makes the launch path blank the prompt instead of feeding the placeholder
 * to the agent. A scratch task has no prompt by definition — whoever asked for it
 * drives it with messages afterwards.
 */
export async function createScratchTask(projectId: string, origin?: TaskOrigin, epicId?: string): Promise<Task> {
	const project = await data.getProject(projectId);
	const task = await data.addTask(project, scratchPlaceholder(), "todo", { scratch: true, ...(origin ? { origin } : {}), ...(epicId ? { epicId } : {}) });
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	log.info("← createScratchTask", { taskId: task.id.slice(0, 8) });
	return task;
}

function getSourceTaskBranch(task: Task, project: Project): string | undefined {
	if (task.existingBranch) {
		return task.existingBranch;
	}

	// An Operations task stores the repo's own base; it is never a checkout ref.
	if (project.kind === "virtual") return undefined;

	const projectBaseBranch = project.defaultBaseBranch || "main";
	if (task.baseBranch && task.baseBranch !== projectBaseBranch) {
		return task.baseBranch;
	}

	return undefined;
}

interface MoveTaskParams {
	taskId: string;
	projectId: string;
	newStatus?: TaskStatus;
	customColumnId?: string | null;
	/** With `newStatus`: change only the status and leave the card in its custom column. */
	keepCustomColumn?: boolean;
	force?: boolean;
	ifStatus?: string;
	ifStatusNot?: string;
	clientPlayedSound?: boolean;
	/** See the event field of the same name. */
	soundBatchId?: string;
	/** The attached repo the user's dialog checked — see the event field of the same name. */
	approvedAttachedRepo?: string | null;
	/** The move raises no questions badge: the caller raises its own, or the user just acted. */
	skipQuestionsBadge?: boolean;
	usageLimit?: Task["usageLimit"];
	turnFailure?: Task["turnFailure"];
	enforceAllowedTransition?: boolean;
	/** A deliberate start from outside the task — see `explicitLaunch` on the event. */
	explicitLaunch?: boolean;
	launchSource?: LaunchSource;
}

function moveRequest(params: MoveTaskParams): Extract<LifecycleEvent, { type: "moveRequested" }> {
	if (params.newStatus === undefined && params.customColumnId === undefined) {
		throw new Error("A lifecycle move requires a status or custom column");
	}
	if (params.keepCustomColumn && params.customColumnId !== undefined) {
		throw new Error("keepCustomColumn keeps the card's own column: it takes no customColumnId");
	}
	return {
		type: "moveRequested",
		target: params.newStatus === undefined
			? { customColumnId: params.customColumnId }
			: params.keepCustomColumn
				? { status: params.newStatus }
				: { status: params.newStatus, customColumnId: params.customColumnId ?? null },
		guards: {
			...(params.ifStatus ? { ifStatus: params.ifStatus } : {}),
			...(params.ifStatusNot ? { ifStatusNot: params.ifStatusNot } : {}),
		},
		force: params.force,
		approvedAttachedRepo: params.approvedAttachedRepo,
		clientPlayedSound: params.clientPlayedSound,
		// A remote tab is untrusted input: only a well-formed id keys the chime map.
		...soundBatchField({ soundBatchId: params.soundBatchId }),
		skipQuestionsBadge: params.skipQuestionsBadge,
		usageLimit: params.usageLimit,
		turnFailure: params.turnFailure,
		enforceAllowedTransition: params.enforceAllowedTransition,
		explicitLaunch: params.explicitLaunch,
		launchSource: params.launchSource,
	};
}

export async function moveTask(params: MoveTaskParams): Promise<Task> {
	return dispatchLifecycleEvent(params.projectId, params.taskId, moveRequest(params));
}

/**
 * A move that `guard` can still call off: on the task as read when its turn comes, behind the moves asked for before
 * it, and once more under the board's lock, right before the column write or, for a finished status, before teardown.
 */
export async function moveTaskIf(params: MoveTaskParams, guard: (task: Task) => boolean): Promise<Task> {
	return dispatchGuardedLifecycleEvent(params.projectId, params.taskId, moveRequest(params), async (task) => guard(task), guard);
}

/**
 * View → Debug probe. Pushes `taskSound` through the same `emitTaskSound` a
 * CLI-driven or merge-driven completion uses, so a silent chime can be pinned on
 * the backend push or on the renderer's audio pipeline.
 */
async function debugEmitTaskSound(params: { status: "completed" | "cancelled" }): Promise<{ pushed: boolean }> {
	const pushed = isTaskSoundEnabled(loadSettingsSync(), params.status);
	log.info("→ debugEmitTaskSound", { status: params.status, pushed });
	emitTaskSound(params.status, "debug-probe");
	return { pushed };
}

/** A dev3 variant's effort pick for the task patch (one that picked none keeps the task's own), and why Auto chose its account. */
function dev3Choice(variant: RoutedVariant): Pick<Task, "harnessThinkingLevel" | "accountPick" | "harnessPayment"> {
	return {
		...(variant.harnessThinkingLevel !== undefined ? { harnessThinkingLevel: variant.harnessThinkingLevel } : {}),
		// Written even when unset: a relaunch on a picked account must not keep an older Auto's reason or payment.
		...(isDev3Variant(variant) ? { accountPick: variant.accountPick, harnessPayment: variant.harnessPayment } : {}),
	};
}

/**
 * Activate a task with the variants the user composed in the agent-request
 * dialog, the way the launch modal does. Used by the approved agent-initiated
 * launch (see the `task.move` approval branch in cli-socket-server.ts): a bare
 * `moveTask` would fall back to the user's default agent and silently ignore
 * what they chose in the dialog.
 *
 * One variant takes the single-task path (no group, works from any column the
 * lifecycle machine allows); two or more delegate to {@link spawnVariants},
 * which is the one implementation of a variant group in the app.
 *
 * Returns as soon as preparation is dispatched; the worktree + agent come up
 * asynchronously, exactly like a launch from the board. The returned array is
 * in variant order and always holds at least one task.
 */
export async function launchTaskWithAgentChoice(params: {
	taskId: string;
	projectId: string;
	targetStatus: TaskStatus;
	choice: AgentLaunchChoice;
	launchSource?: LaunchSource;
	/** The agent that asked, kept with the start so a restart does not lose it. */
	asker?: StartAsker;
}): Promise<Task[]> {
	log.info("→ launchTaskWithAgentChoice", {
		taskId: params.taskId.slice(0, 8),
		status: params.targetStatus,
		variants: params.choice.variants.length,
	});
	const project = await data.getProject(params.projectId);
	const stored = await data.getTask(project, params.taskId);
	if (!params.choice.variants.length) throw new Error("At least one variant is required");
	if (!isActive(params.targetStatus)) return launchOnAccounts(params, params.choice.variants, project, stored);
	await assertLaunchAgentsInstalled(params.choice.variants);
	return withRoutedDev3Launch(params.choice.variants, stored, (variants) => launchOnAccounts(params, variants, project, stored));
}

/** The launch itself, on variants whose dev3 accounts are settled. */
async function launchOnAccounts(
	params: Parameters<typeof launchTaskWithAgentChoice>[0],
	variants: RoutedVariant[],
	project: Project,
	stored: Task,
): Promise<Task[]> {
	const { priority } = params.choice;
	const first = variants[0];
	const { agentId, configId, accountId, bedrockProfile } = first;
	const effort = dev3Choice(first);
	// The lifecycle refuses this reopen too, but only after the picks below are saved.
	if (TERMINAL_STATUSES.includes(stored.status) && isActive(params.targetStatus)) await assertNoMovedAgentPane(stored);
	rememberVariantBedrockProfile(params.projectId, variants);

	// Priority lands before the move so the card never appears in the wrong sort
	// band, and goes through the dedicated setter rather than `taskPatch`.
	// spawnVariants copies the source's priority onto every new sibling, so setting
	// it here is also what keeps a whole agent-requested group out of the P3 band.
	if (priority !== undefined && priority !== stored.priority) {
		for (const changed of await data.setTaskPriority(project, stored.id, priority)) {
			getPushMessage()?.("taskUpdated", { projectId: project.id, task: changed });
		}
	}
	// Re-read so the lifecycle event carries the task it will actually patch.
	const task = priority !== undefined ? await data.getTask(project, params.taskId) : stored;

	if (variants.length > 1) {
		const spawned = await spawnVariants({
			taskId: task.id,
			projectId: project.id,
			targetStatus: params.targetStatus,
			variants,
			launchSource: params.launchSource,
			asker: params.asker,
		});
		log.info("← launchTaskWithAgentChoice spawned variants", { taskId: task.id.slice(0, 8), count: spawned.length });
		return spawned;
	}

	const existingBranch = getSourceTaskBranch(task, project);
	// A reopen with saved panes runs each pane on its own agent and ignores the pick: the card must not show it.
	const reopensSavedPanes = TERMINAL_STATUSES.includes(task.status) && !!task.sessionState?.panes?.some((pane) => !pane.columnAgent);

	const launched = await dispatchLifecycleEvent(project.id, task.id, {
		type: "moveRequested",
		launchSource: params.launchSource,
		runId: crypto.randomUUID(),
		target: { status: params.targetStatus, customColumnId: null },
		enforceAllowedTransition: true,
		taskPatch: {
			...(reopensSavedPanes ? {} : { agentId, configId, accountId, bedrockProfile, ...effort }),
			existingBranch,
			worktreePath: null,
			branchName: null,
			scheduledLaunch: null,
			preparationError: null,
		},
		preparation: {
			launch: { label: "agent-request", agentId, configId, existingBranch },
			awaitCompletion: false,
			publishColumn: true,
			...(params.asker ? { asker: params.asker } : {}),
		},
	}, { project, task });

	log.info("← launchTaskWithAgentChoice dispatched", { taskId: task.id.slice(0, 8) });
	return [launched];
}

async function cancelTaskPreparation(params: { taskId: string; projectId: string }): Promise<Task> {
	log.info("→ cancelTaskPreparation", params);
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	const runId = task.runtimeState?.runtime === "preparing" && task.runtimeState.runId
		? task.runtimeState.runId
		: `legacy-${task.id}`;
	// Its agent already runs and only saving that is pending or stuck: save it instead of stopping it.
	const event = cancelPreparationEvent(task.id, runId);
	if (event.type === "preparationSucceeded") {
		log.warn("cancelTaskPreparation: the agent already runs, saving it instead of cancelling", { taskId: task.id.slice(0, 8), runId });
		const saved = await dispatchLifecycleEvent(project.id, task.id, event, { project, task });
		if (saved.preparing) throw new Error(AGENT_ALREADY_RUNNING_CANCEL_ERROR);
		return saved;
	}
	const updated = await dispatchLifecycleEvent(project.id, task.id, event, { project, task });
	log.info("← cancelTaskPreparation done", { taskId: task.id.slice(0, 8) });
	return updated;
}

async function getSetupScriptOutput(params: { taskId: string; projectId: string }): Promise<{ tail: string }> {
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	// Only a dev3 task runs its setup headless; a terminal task shows it in its pane.
	if (!isDev3Variant(task)) return { tail: "" };
	const [{ readCleanupLogTail }, { headlessScriptLogPath }] = await Promise.all([
		import("../lifecycle/cleanup-script-run"),
		import("../lifecycle/headless-script-run"),
	]);
	return { tail: await readCleanupLogTail({ log: headlessScriptLogPath(git.taskDir(project, task), "setup") }) };
}

async function setTaskPriority(params: { taskId: string; projectId: string; priority: TaskPriority }): Promise<Task[]> {
	log.info("→ setTaskPriority", params);
	const project = await data.getProject(params.projectId);
	const changed = await data.setTaskPriority(project, params.taskId, params.priority);
	for (const task of changed) {
		getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	}
	log.info("← setTaskPriority done", { count: changed.length });
	return changed;
}

async function setTaskHidden(params: { taskId: string; projectId: string; hidden: boolean }): Promise<Task[]> {
	log.info("→ setTaskHidden", params);
	const project = await data.getProject(params.projectId);
	const changed = await data.setTaskHidden(project, params.taskId, params.hidden);
	for (const task of changed) {
		getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	}
	log.info("← setTaskHidden done", { count: changed.length });
	return changed;
}

/**
 * Park a task: kill its agent, tmux session and dev server, release its ports,
 * keep the worktree and everything in it. `freedRssBytes` is read BEFORE the kill
 * from the resource monitor's last poll (up to 10s stale), which is why the
 * toast quoting it says "about".
 */
export async function hibernateTask(params: { taskId: string; projectId: string; forTerminalRestart?: true }): Promise<{ task: Task; freedRssBytes: number | null }> {
	log.info("→ hibernateTask", params);
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	const freedRssBytes = getResourceUsage(task.id)?.rss ?? null;
	const event = params.forTerminalRestart ? { type: "hibernateRequested" as const, forTerminalRestart: true as const } : { type: "hibernateRequested" as const };
	const updated = await dispatchLifecycleEvent(project.id, task.id, event, { project, task });
	log.info("← hibernateTask done", { taskId: task.id.slice(0, 8), freedRssBytes });
	return { task: updated, freedRssBytes };
}

export async function deleteTask(params: { taskId: string; projectId: string }): Promise<void> {
	log.info("→ deleteTask", params);
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	await dispatchLifecycleEvent(project.id, task.id, { type: "deleteRequested" }, { project, task });
	removeLifecycleActor(task.id);
	log.info("← deleteTask done");
}

// Relocate a To Do task to another project (UI only; no CLI in v1). All the
// decision-rich logic lives in data.moveTaskToProject — this resolves both
// projects and syncs every renderer:
// `taskUpdated` adds the card to the target board, `taskRemoved` drops it from
// the source board (both fan out to desktop + remote browser, and cross-instance).
async function moveTaskToProject(params: { taskId: string; fromProjectId: string; toProjectId: string }): Promise<Task> {
	log.info("→ moveTaskToProject", params);
	const [fromProject, toProject] = await Promise.all([
		data.getProject(params.fromProjectId),
		data.getProject(params.toProjectId),
	]);
	const moved = await data.moveTaskToProject(fromProject, toProject, params.taskId);
	getPushMessage()?.("taskUpdated", { projectId: toProject.id, task: moved });
	getPushMessage()?.("taskRemoved", { projectId: fromProject.id, taskId: params.taskId });
	log.info("← moveTaskToProject done", { taskId: moved.id.slice(0, 8), to: toProject.id });
	return moved;
}

/** Auto never launches into a limit: with no subscription account free, the
 *  launch becomes a "Start in…" at the earliest reset, keeping `"auto"` so it
 *  routes again — against the exclusions and readings of that moment. */
async function deferAutoLaunchUntilReset(
	project: Project,
	task: Task,
	targetStatus: TaskStatus,
	variants: LaunchVariant[],
): Promise<Task | null> {
	const routes = await Promise.all(variants.map((v) => routableLaunch(v)));
	const at = await autoLaunchDeferral(project, variants, routes);
	if (at == null) return null;
	const when = new Date(Math.max(at, Date.now() + 60_000));
	const updated = await data.updateTask(project, task.id, { scheduledLaunch: { at: when.toISOString(), targetStatus, variants: rememberPayments(variants) } });
	getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
	pushCliAttention({
		taskId: task.id,
		projectId: project.id,
		reason: `No subscription account has room — the launch starts at ${when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
	});
	log.info("spawnVariants deferred to the earliest account reset", { taskId: task.id.slice(0, 8), at: when.toISOString() });
	return updated;
}

async function spawnVariants(params: {
	taskId: string;
	projectId: string;
	targetStatus: TaskStatus;
	variants: LaunchVariant[];
	launchSource?: LaunchSource;
	asker?: StartAsker;
}): Promise<Task[]> {
	log.info("→ spawnVariants", { taskId: params.taskId, count: params.variants.length });
	rememberVariantBedrockProfile(params.projectId, params.variants);
	const project = await data.getProject(params.projectId);
	const sourceTask = await data.getTask(project, params.taskId);

	if (sourceTask.status !== "todo") {
		throw new Error(`Task must be in todo status to spawn variants (got ${sourceTask.status})`);
	}
	// Before anything moves: a refused launch leaves the To Do card exactly as it was.
	if (isActive(params.targetStatus)) await assertLaunchAgentsInstalled(params.variants);
	// A draft never carries a scheduledLaunch: let the lifecycle machine reject it.
	if (isActive(params.targetStatus) && sourceTask.draft !== true) {
		const deferred = await deferAutoLaunchUntilReset(project, sourceTask, params.targetStatus, params.variants);
		if (deferred) return [deferred];
	}
	const tasks = isActive(params.targetStatus)
		? await withRoutedDev3Launch(params.variants, sourceTask, (variants) => startVariantGroup({ ...params, variants }, project, sourceTask))
		: await startVariantGroup(params, project, sourceTask);
	// By what the user picked: a favorite on Auto is saved under Auto, not under the account Auto chose.
	void recordFavoriteUsages(withDefaultAccounts(params.variants));
	return tasks;
}

/** Starts the group on variants whose dev3 accounts are settled. */
async function startVariantGroup(
	params: { targetStatus: TaskStatus; variants: RoutedVariant[]; launchSource?: LaunchSource; asker?: StartAsker },
	project: Project,
	sourceTask: Task,
): Promise<Task[]> {
	const groupId = crypto.randomUUID();
	const sharedSeq = sourceTask.seq;
	const resultTasks: Task[] = [];
	const srcBranch = getSourceTaskBranch(sourceTask, project);
	const isMultiVariant = params.variants.length > 1;
	const needsWorktree = isActive(params.targetStatus);
	// A scratch task still carrying its placeholder launches with a blank prompt
	// (see taskWithLaunchDescription in the executor), so "Agent is Working"
	// would be a lie — it parks in Has Questions until the user types, and the
	// agent's UserPromptSubmit hook moves it to in-progress from there.
	const launchesWithoutPrompt = sourceTask.scratch === true
		&& isScratchPlaceholderDescription(sourceTask.description);
	const targetStatus: TaskStatus = launchesWithoutPrompt && needsWorktree
		? "user-questions"
		: params.targetStatus;

	const firstVariant = params.variants[0];
	if (!firstVariant) throw new Error("At least one variant is required");
	const sourceRunId = crypto.randomUUID();
	const launchedSource = await dispatchLifecycleEvent(project.id, sourceTask.id, {
		type: "moveRequested",
		runId: sourceRunId,
		launchSource: params.launchSource,
		target: { status: targetStatus, customColumnId: null },
		taskPatch: {
			groupId,
			variantIndex: 1,
			agentId: firstVariant.agentId,
			configId: firstVariant.configId,
			accountId: firstVariant.accountId,
			bedrockProfile: firstVariant.bedrockProfile,
			...dev3Choice(firstVariant),
			existingBranch: srcBranch,
			worktreePath: null,
			branchName: null,
			scheduledLaunch: null,
			preparationError: null,
		},
		...(needsWorktree ? {
			preparation: {
				launch: {
					label: "variant",
					agentId: firstVariant.agentId,
					configId: firstVariant.configId,
					existingBranch: srcBranch,
					variantBranchName: isMultiVariant && srcBranch
						? `${srcBranch.replace(/^origin\//, "")}-v1`
						: undefined,
				},
				awaitCompletion: false,
				publishColumn: true,
				...(params.asker ? { asker: params.asker } : {}),
			},
		} : {}),
	}, { project, task: sourceTask });
	if (needsWorktree && launchedSource.runtimeState?.runId !== sourceRunId) {
		throw new Error(`Task must be in todo status to spawn variants (got ${launchedSource.status})`);
	}
	resultTasks.push(launchedSource);

	for (let i = 1; i < params.variants.length; i++) {
		const variant = params.variants[i];

		const task = await data.addTask(
			project,
			sourceTask.description,
			"todo",
			{
				groupId,
				variantIndex: i + 1,
				agentId: variant.agentId,
				configId: variant.configId,
				accountId: variant.accountId,
				bedrockProfile: variant.bedrockProfile,
				...dev3Choice(variant),
				seq: sharedSeq,
				existingBranch: srcBranch,
				// Whose code the group is about is a property of the branch, so every
				// sibling inherits it — never re-derived per variant.
				foreignCode: sourceTask.foreignCode,
				reviewedPr: sourceTask.reviewedPr,
				watched: sourceTask.watched,
				// Scratch tasks keep the `Scratch — HH:mm` placeholder as title
				// on every variant, but the flag tells the launch path (see
				// lifecycle preparation → launchTaskPty) to blank the prompt.
				scratch: sourceTask.scratch,
				// Issue #583 — carry the user-edited title onto every variant
				// so "Save and Run" does not silently revert to the description prefix.
				customTitle: sourceTask.customTitle,
				titleEditedByUser: sourceTask.titleEditedByUser,
				// Sibling variants share the labels the user picked in the
				// Create-Task modal (labels belong to the whole variant group).
				labelIds: sourceTask.labelIds,
				userLabelIds: sourceTask.userLabelIds,
				// Copy notes + overview accumulated while the task sat in To Do:
				// each variant's agent reads its OWN task, so without the copy
				// variants 2..N would launch blind to that pre-launch context.
				notes: sourceTask.notes,
				overview: sourceTask.overview,
				userOverview: sourceTask.userOverview,
				// New variants start at the source's priority — without the copy a
				// P0 launch would spawn P3 siblings. Each changes independently after.
				priority: sourceTask.priority,
				// A variant group is one node in the lineage: siblings share the parent.
				origin: sourceTask.origin,
				// Variants start in the original's epic; each one changes independently after.
				epicId: sourceTask.epicId,
				// Virtual ("Operations") tasks: carry the chosen working folder onto
				// each variant so the worktree-less launch path targets it instead
				// of falling back to a managed dir.
				...(sourceTask.opsWorkDir ? { opsWorkDir: sourceTask.opsWorkDir } : {}),
				...(sourceTask.attachedRepo ? { attachedRepo: sourceTask.attachedRepo, baseBranch: sourceTask.baseBranch } : {}),
				...(sourceTask.opsWorktree ? { opsWorktree: true } : {}),
				...(params.asker ? { actor: "agent" as const } : params.launchSource ? { actor: params.launchSource } : {}),
			},
		);

		const pendingTask: Task = {
			...task,
			status: "todo",
			worktreePath: null,
			branchName: null,
			preparing: false,
			preparingStage: null,
			preparingProgress: null,
			preparingStartedAt: null,
			runtimeState: undefined,
		};
		const variantBranchName = (isMultiVariant && srcBranch)
			? `${srcBranch.replace(/^origin\//, "")}-v${i + 1}`
			: undefined;
		resultTasks.push(await dispatchLifecycleEvent(project.id, pendingTask.id, {
			type: "moveRequested",
			launchSource: params.launchSource,
			target: { status: targetStatus, customColumnId: null },
			taskPatch: {
				groupId,
				variantIndex: i + 1,
				agentId: variant.agentId,
				configId: variant.configId,
				accountId: variant.accountId,
				bedrockProfile: variant.bedrockProfile,
				...dev3Choice(variant),
				existingBranch: srcBranch,
				scheduledLaunch: null,
				preparationError: null,
			},
			...(needsWorktree ? {
				preparation: {
					launch: {
						label: "variant",
						agentId: variant.agentId,
						configId: variant.configId,
						existingBranch: srcBranch,
						variantBranchName,
					},
					awaitCompletion: false,
					publishColumn: true,
					// The first variant alone carries the rest of a bulk call.
					...(params.asker ? { asker: { ...params.asker, rest: undefined } } : {}),
				},
			} : {}),
		}, { project, task: pendingTask }));
	}

	log.info("← spawnVariants returning immediately", { count: resultTasks.length, groupId, needsWorktree });

	return resultTasks;
}

async function addAttempts(params: {
	taskId: string;
	projectId: string;
	variants: LaunchVariant[];
}): Promise<Task[]> {
	log.info("→ addAttempts", { taskId: params.taskId, count: params.variants.length });
	rememberVariantBedrockProfile(params.projectId, params.variants);
	const project = await data.getProject(params.projectId);
	const sourceTask = await data.getTask(project, params.taskId);
	await assertLaunchAgentsInstalled(params.variants);
	const tasks = await withRoutedDev3Launch(params.variants, sourceTask, (variants) => startAttempts(variants, project, sourceTask));
	void recordFavoriteUsages(withDefaultAccounts(params.variants));
	return tasks;
}

/** Adds the attempts to the group, on variants whose dev3 accounts are settled. */
async function startAttempts(variants: RoutedVariant[], project: Project, sourceTask: Task): Promise<Task[]> {
	let groupId = sourceTask.groupId;

	if (!groupId) {
		// First attempt promotes a lone task into a group. Set the groupId under
		// the task lock and only if it is still ungrouped, so two concurrent
		// addAttempts calls cannot each mint a different groupId (which would
		// orphan one caller's variants); the loser adopts the winner's groupId.
		const newGroupId = crypto.randomUUID();
		const { task: promotedSource } = await data.updateTaskWith(project, sourceTask.id, (current) => {
			if (current.groupId) return { updates: {}, result: current.groupId };
			return { updates: { groupId: newGroupId, variantIndex: 1 }, result: newGroupId };
		});
		groupId = promotedSource.groupId ?? newGroupId;
	}

	const sharedSeq = sourceTask.seq;
	const resultTasks: Task[] = [];
	const targetStatus: TaskStatus = "in-progress";
	const needsWorktree = isActive(targetStatus);
	const srcBranch = getSourceTaskBranch(sourceTask, project);

	for (let i = 0; i < variants.length; i++) {
		const variant = variants[i];

		const task = await data.addTask(
			project,
			sourceTask.description,
			"todo",
			{
				groupId,
				// Allocate the variant index atomically inside addTask's file lock
				// rather than from a snapshot taken here — otherwise two concurrent
				// addAttempts on the same group would read the same base index and
				// mint duplicate variant numbers.
				autoVariantIndex: true,
				agentId: variant.agentId,
				configId: variant.configId,
				accountId: variant.accountId,
				bedrockProfile: variant.bedrockProfile,
				...dev3Choice(variant),
				seq: sharedSeq,
				existingBranch: srcBranch,
				// Whose code the group is about is a property of the branch, so every
				// sibling inherits it — never re-derived per variant.
				foreignCode: sourceTask.foreignCode,
				reviewedPr: sourceTask.reviewedPr,
				watched: sourceTask.watched,
				// Carry the scratch flag onto every added attempt — otherwise the
				// launch path keeps the `Scratch — HH:mm` placeholder as the prompt
				// (only variantIndex 1 from the original spawnVariants kept it).
				scratch: sourceTask.scratch,
				// Issue #583 — carry the user-edited title onto every added attempt
				// so re-running a task does not throw away the title the user typed.
				customTitle: sourceTask.customTitle,
				titleEditedByUser: sourceTask.titleEditedByUser,
				// Attempts share the source task's labels (same group).
				labelIds: sourceTask.labelIds,
				userLabelIds: sourceTask.userLabelIds,
				// Attempts start at the source task's priority, otherwise re-running a
				// P0 task spawns a P3 sibling. Each changes independently after.
				priority: sourceTask.priority,
				// Same parent as the original — an attempt is never a child of it.
				origin: sourceTask.origin,
				epicId: sourceTask.epicId,
				...(sourceTask.opsWorkDir ? { opsWorkDir: sourceTask.opsWorkDir } : {}),
				...(sourceTask.attachedRepo ? { attachedRepo: sourceTask.attachedRepo, baseBranch: sourceTask.baseBranch } : {}),
				...(sourceTask.opsWorktree ? { opsWorktree: true } : {}),
				// NOTE: notes/overview are intentionally NOT copied here — addAttempts
				// keeps the source task (returns it alongside the new attempts), so its
				// notes are not lost; copying them would duplicate them across siblings.
				// spawnVariants copies them because every initial variant needs the
				// pre-launch context on its own task record.
			},
		);

		resultTasks.push({
			...task,
			status: "todo",
			worktreePath: null,
			branchName: null,
			preparing: false,
			preparingStage: null,
			preparingProgress: null,
			preparingStartedAt: null,
			runtimeState: undefined,
		});
	}

	const updatedSource = await data.getTask(project, sourceTask.id);

	log.info("← addAttempts returning", { count: resultTasks.length, groupId, needsWorktree });

	if (!needsWorktree) return [updatedSource, ...resultTasks];

	const launched = await Promise.all(resultTasks.map((task, i) => {
		const variant = variants[i];
		return dispatchLifecycleEvent(project.id, task.id, {
			type: "moveRequested",
			target: { status: targetStatus, customColumnId: null },
			taskPatch: {
				groupId: task.groupId,
				variantIndex: task.variantIndex,
				agentId: variant.agentId,
				configId: variant.configId,
				accountId: variant.accountId,
				bedrockProfile: variant.bedrockProfile,
				...dev3Choice(variant),
				existingBranch: task.existingBranch ?? srcBranch,
				preparationError: null,
			},
			preparation: {
				launch: {
					label: "attempt",
					agentId: variant.agentId,
					configId: variant.configId,
					existingBranch: task.existingBranch ?? srcBranch,
				},
				awaitCompletion: false,
				publishColumn: true,
			},
		}, { project, task });
	}));

	return [updatedSource, ...launched];
}

/**
 * Single optional-field update for a To Do task: every supplied field is
 * written, everything else is left untouched. Saving a draft is therefore one
 * call and one persisted write instead of a create plus best-effort title/label
 * follow-ups. `draft: false` promotes a draft into an ordinary task and demands
 * a non-empty description; the reverse direction is refused outright.
 */
async function editTask(params: {
	taskId: string;
	projectId: string;
	description?: string;
	title?: string;
	customTitle?: string | null;
	priority?: TaskPriority;
	labelIds?: string[];
	existingBranch?: string | null;
	draft?: boolean;
	taskType?: TaskType | null;
	ownWorktree?: boolean;
	opsWorkDir?: string | null;
	opsWorktree?: boolean;
}): Promise<Task> {
	log.info("→ editTask", { taskId: params.taskId, draft: params.draft, ownWorktree: params.ownWorktree });
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	if (task.status !== "todo") {
		throw new Error(`Can only edit tasks in todo status (got ${task.status})`);
	}
	if (params.draft === true && task.draft !== true) {
		throw new Error("A task that is already runnable cannot be turned back into a draft");
	}

	const description = params.description ?? task.description;
	if (params.draft === false && !description.trim()) {
		throw new Error("A draft needs a description before it can become a runnable task");
	}
	if (params.labelIds !== undefined) await assertKnownLabelIds(project, task, params.labelIds);
	if (params.taskType != null && normalizeTaskType(params.taskType) !== params.taskType) {
		throw new Error(`Invalid task type "${params.taskType}"`);
	}
	const ownWorktree = params.ownWorktree === undefined ? undefined : await resolveOwnWorktree(project, params.ownWorktree);

	// An Operations folder choice is resolved exactly as createTask does it.
	const opsRepo = project.kind === "virtual" && params.opsWorkDir !== undefined
		? await resolveOpsRepo(project, params.opsWorkDir, params.opsWorktree)
		: null;

	const { task: updated, result: applied } = await data.updateTaskWith(project, task.id, (current) => {
		// Only the UI reaches this RPC, so a typed title is a real user edit and
		// locks the title against future agent renames (issue #583).
		const { updates } = planTitleAndDescription(current, {
			...(params.customTitle !== undefined ? { title: { value: params.customTitle } } : {}),
			...(params.description !== undefined ? { description: params.description } : {}),
		}, USER_ACTOR, { fallbackTitle: () => draftPlaceholderTitle() });
		const customTitle = params.customTitle === undefined ? current.customTitle : params.customTitle;
		if (!customTitle && params.title?.trim()) updates.title = params.title.trim();
		if (params.priority !== undefined) updates.priority = params.priority;
		if (params.labelIds !== undefined) Object.assign(updates, labelPatch(current, params.labelIds, USER_ACTOR));
		if (params.existingBranch !== undefined) {
			updates.existingBranch = params.existingBranch;
			// An Operations task's base is the attached repo's, never derived from a branch.
			if (project.kind !== "virtual") updates.baseBranch = data.deriveTaskBaseBranch(project, params.existingBranch);
		}
		if (opsRepo) {
			updates.opsWorkDir = params.opsWorkDir && !opsRepo.opsWorktree ? params.opsWorkDir : null;
			updates.attachedRepo = opsRepo.attachedRepo;
			updates.opsWorktree = opsRepo.opsWorktree || undefined;
			updates.baseBranch = opsRepo.baseBranch ?? data.deriveTaskBaseBranch(project);
		}
		if (params.draft !== undefined) updates.draft = params.draft;
		if (params.taskType !== undefined) updates.taskType = params.taskType;
		if (ownWorktree !== undefined) {
			updates.ownWorktree = ownWorktree || undefined;
			// A shared-folder task has no branch to start on.
			if (!ownWorktree && !hasGitWorkflow(project)) {
				updates.existingBranch = null;
				updates.baseBranch = data.deriveTaskBaseBranch(project, null);
			}
		}
		const changed = withoutUnchanged(current, updates);
		return { updates: changed, result: Object.keys(changed).length > 0 };
	});
	if (applied) boardPorts.push("taskUpdated", { projectId: project.id, task: updated });
	log.info("← editTask done", { taskId: task.id, draft: updated.draft === true });
	return updated;
}

async function renameTask(params: { taskId: string; projectId: string; customTitle: string | null }): Promise<Task> {
	log.info("→ renameTask", { taskId: params.taskId, customTitle: params.customTitle });
	const project = await data.getProject(params.projectId);
	const { task, verdict } = await updateTaskMetadata(boardPorts, project, params.taskId, { title: { value: params.customTitle } }, USER_ACTOR);
	log.info("← renameTask done", { taskId: task.id, verdict });
	return task;
}

async function setUserOverview(params: { taskId: string; projectId: string; userOverview: string }): Promise<Task> {
	log.info("→ setUserOverview", { taskId: params.taskId, len: params.userOverview?.length ?? 0 });
	const project = await data.getProject(params.projectId);
	if (!params.userOverview?.trim()) throw new Error("userOverview is required — use clearUserOverview to remove it");
	const { task, verdict } = await updateTaskMetadata(boardPorts, project, params.taskId, { userOverview: params.userOverview }, USER_ACTOR);
	log.info("← setUserOverview done", { taskId: task.id, verdict });
	return task;
}

async function clearUserOverview(params: { taskId: string; projectId: string }): Promise<Task> {
	log.info("→ clearUserOverview", { taskId: params.taskId });
	const project = await data.getProject(params.projectId);
	const { task, verdict } = await updateTaskMetadata(boardPorts, project, params.taskId, { userOverview: null }, USER_ACTOR);
	log.info("← clearUserOverview done", { taskId: task.id, verdict });
	return task;
}

async function toggleTaskWatch(params: { taskId: string; projectId: string; watched: boolean }): Promise<Task> {
	log.info("→ toggleTaskWatch", { taskId: params.taskId, watched: params.watched });
	const project = await data.getProject(params.projectId);
	const updated = await data.updateTask(project, params.taskId, { watched: params.watched });
	getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
	log.info("← toggleTaskWatch done", { taskId: params.taskId });
	return updated;
}

/**
 * Own or disown the code a task is about. Set automatically at creation from the
 * branch; the user may clear it to deliberately run a reviewed branch's own
 * config, which is their risk to take — dev3 warns, it does not refuse. Applies
 * on the next launch, since config is re-resolved per launch by design.
 */
async function setTaskForeignCode(params: { taskId: string; projectId: string; foreignCode: boolean }): Promise<Task> {
	log.info("→ setTaskForeignCode", { taskId: params.taskId, foreignCode: params.foreignCode });
	const project = await data.getProject(params.projectId);
	const updated = await data.updateTask(project, params.taskId, { foreignCode: params.foreignCode });
	getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
	log.info("← setTaskForeignCode done", { taskId: params.taskId });
	return updated;
}

function assertStartBranchChangeable(project: Project, task: Task): void {
	if (task.status !== "todo") {
		throw new Error(`The start branch can only be changed on a To Do task that has not started (got ${task.status}).`);
	}
	if (task.worktreePath) {
		throw new Error("The start branch can only be changed on a task that has no worktree yet.");
	}
	if (task.taskType === "pr-review") {
		throw new Error("A review task starts on its pull request; create a new review task instead.");
	}
	if (!taskUsesWorktree(project, { ownWorktree: task.ownWorktree })) {
		throw new Error(project.kind === "virtual"
			? "An Operations board has no repository, so its tasks have no start branch."
			: "This task works in the project folder, so it has no start branch.");
	}
}

/**
 * Re-point a not-yet-started task at another start ref, or at none (`null`: a new
 * branch off the base). Unblocks a task whose start branch was deleted after its PR merged.
 */
export async function setTaskStartBranch(project: Project, taskId: string, ref: string | null): Promise<Task> {
	const task = await data.getTask(project, taskId);
	assertStartBranchChangeable(project, task);
	const branch = ref === null ? undefined : await resolveTaskStartRef({ project, branch: ref, ownWorktree: task.ownWorktree, command: "update" });
	const foreignCode = branch ? await git.isForeignBranchRef(project.path, branch) : false;
	const { task: updated } = await data.updateTaskWith(project, taskId, (current) => {
		assertStartBranchChangeable(project, current);
		const updates: Partial<Task> = {
			existingBranch: branch ?? null,
			baseBranch: data.deriveTaskBaseBranch(project, branch),
			foreignCode,
			reviewedPr: null,
			preparationError: null,
		};
		return { updates, result: undefined };
	});
	boardPorts.push("taskUpdated", { projectId: project.id, task: updated });
	log.info("← setTaskStartBranch", { taskId, hasRef: branch !== undefined });
	return updated;
}

async function setTaskManualCompletion(params: { taskId: string; projectId: string; manualCompletion: boolean }): Promise<Task> {
	log.info("→ setTaskManualCompletion", { taskId: params.taskId, manualCompletion: params.manualCompletion });
	const project = await data.getProject(params.projectId);
	const { task, verdict } = await updateTaskMetadata(boardPorts, project, params.taskId, { manualCompletion: params.manualCompletion }, USER_ACTOR);
	log.info("← setTaskManualCompletion done", { taskId: task.id, verdict });
	return task;
}

async function setTaskCompletionOwner(params: { taskId: string; projectId: string; owner: TaskCompletionOwner }): Promise<Task> {
	log.info("→ setTaskCompletionOwner", { taskId: params.taskId, owner: params.owner });
	const project = await data.getProject(params.projectId);
	const change = { manualCompletion: params.owner === "user", selfCompletion: params.owner === "agent" };
	const { task, verdict } = await updateTaskMetadata(boardPorts, project, params.taskId, change, USER_ACTOR);
	log.info("← setTaskCompletionOwner done", { taskId: task.id, verdict });
	return task;
}

async function setTaskKeepAlive(params: { taskId: string; projectId: string; enabled: boolean }): Promise<Task> {
	log.info("→ setTaskKeepAlive", { taskId: params.taskId, enabled: params.enabled });
	const project = await data.getProject(params.projectId);
	const { task, verdict } = await updateTaskMetadata(boardPorts, project, params.taskId, { keepAlive: nextKeepAliveState(params.enabled) }, USER_ACTOR);
	log.info("← setTaskKeepAlive done", { taskId: task.id, verdict });
	return task;
}

/** The reason, asking task and task-state facts every replayed approval dialog carries. */
function replayedDialogFacts(dialog: AgentRequestDialog): Pick<AgentCancellationRequest, "reason" | "requester" | "notRunning" | "nothingToDestroy" | "batch"> {
	const r = dialog.requester;
	return {
		...(dialog.reason ? { reason: dialog.reason } : {}),
		...(r?.seq != null ? { requester: { seq: r.seq, title: r.title ?? "", ...(r.taskId ? { taskId: r.taskId } : {}), ...(r.variantIndex != null ? { variantIndex: r.variantIndex } : {}), ...(r.projectId ? { projectId: r.projectId } : {}), ...(r.projectName ? { projectName: r.projectName } : {}), ...(r.sameBoard ? { sameBoard: true } : {}) } } : {}),
		...(dialog.notRunning ? { notRunning: true } : {}),
		...(dialog.nothingToDestroy ? { nothingToDestroy: true } : {}),
		...(dialog.batch ? { batch: dialog.batch } : {}),
	};
}

/**
 * Completion dialogs still waiting for an answer, for a renderer that just
 * connected. `agentCompletionRequested` is a one-shot push, so a window that
 * reloads before answering would otherwise leave the request unanswerable: the
 * blocked agent's retry joins the same entry instead of triggering a new push.
 */
async function listPendingCompletionRequests(): Promise<AgentCompletionRequest[]> {
	await completionRequestsRestored();
	return listPendingAgentRequests("complete").map((r) => ({
		requestId: r.requestId,
		taskId: r.taskId,
		projectId: r.projectId,
		taskTitle: r.dialog.taskTitle,
		subject: r.dialog.subject,
		...replayedDialogFacts(r.dialog),
		...(r.dialog.noTaskView ? { noTaskView: true } : {}),
	}));
}

async function respondToAgentCompletionRequest(params: { requestId: string; approved: boolean; attachedRepo?: string | null }): Promise<void> {
	// A browser tab that outlived the restart can answer before the board check is done.
	await completionRequestsRestored();
	const target = pendingCompletionTarget(params.requestId);
	const known = resolveAgentRequest(params.requestId, { approved: params.approved, attachedRepo: params.attachedRepo ?? null }, "complete");
	if (!known) {
		log.debug("respondToAgentCompletionRequest: request expired or unknown", { requestId: params.requestId });
	} else if (params.approved && target && refusedAsOutdated(params.requestId, target.taskId)) {
		await noticeRefusedApproval(target).catch((err) => log.warn("notice not shown", { error: String(err) }));
	}
}

function refusedAsOutdated(requestId: string, taskId: string): boolean {
	const outcome = getAgentRequestState("complete", taskId);
	return outcome.state === "answered" && outcome.requestId === requestId && outcome.newWork === true;
}

/** The user said yes to a request already outdated: say why the task stays open. */
export async function noticeRefusedApproval({ taskId, projectId }: { taskId: string; projectId: string }): Promise<void> {
	const project = await data.getProject(projectId);
	const task = await data.getTask(project, taskId);
	if (TERMINAL_STATUSES.includes(task.status)) return;
	pushCliToast({
		taskId, projectId, taskSeq: task.seq, taskTitle: getTaskTitle(task), projectName: project.name, openAsCard: true, level: "info",
		messageKey: "kanban.completionApprovalOutdated",
		message: "Not completed: since the agent asked, this task's description changed, or it got new work or an answer in another dev3.",
	});
}

/** Cancellation dialogs still waiting for an answer — replayed like the completion ones. */
async function listPendingCancellationRequests(): Promise<AgentCancellationRequest[]> {
	return listPendingAgentRequests("cancel").map((r) => ({
		requestId: r.requestId,
		taskId: r.taskId,
		projectId: r.projectId,
		taskTitle: r.dialog.taskTitle,
		subject: r.dialog.subject,
		...replayedDialogFacts(r.dialog),
	}));
}

async function respondToAgentCancellationRequest(params: { requestId: string; approved: boolean; attachedRepo?: string | null }): Promise<void> {
	const known = resolveAgentRequest(params.requestId, { approved: params.approved, attachedRepo: params.attachedRepo ?? null }, "cancel");
	if (!known) {
		log.debug("respondToAgentCancellationRequest: request expired or unknown", { requestId: params.requestId });
	}
}

/** Reset dialogs still waiting for an answer — replayed like the cancellation ones. */
async function listPendingResetRequests(): Promise<AgentCancellationRequest[]> {
	return listPendingAgentRequests("reset").map((r) => ({
		requestId: r.requestId,
		taskId: r.taskId,
		projectId: r.projectId,
		taskTitle: r.dialog.taskTitle,
		subject: r.dialog.subject,
		...replayedDialogFacts(r.dialog),
		...(r.dialog.branchKept ? { branchKept: true } : {}),
	}));
}

async function respondToAgentResetRequest(params: { requestId: string; approved: boolean; attachedRepo?: string | null }): Promise<void> {
	const known = resolveAgentRequest(params.requestId, { approved: params.approved, attachedRepo: params.attachedRepo ?? null }, "reset");
	if (!known) {
		log.debug("respondToAgentResetRequest: request expired or unknown", { requestId: params.requestId });
	}
}

/**
 * The UI's door to a To Do reset, called only after the user confirmed it. The
 * lifecycle machine re-checks `consent` against the fresh task, so a dialog that
 * outlived its run resets nothing.
 */
export async function resetTaskToTodo(params: { taskId: string; projectId: string; consent: TaskResetConsent }): Promise<TaskResetResult> {
	log.info("→ resetTaskToTodo", { taskId: params.taskId.slice(0, 8) });
	takeResetBranchOutcome(params.taskId);
	const task = await dispatchLifecycleEvent(params.projectId, params.taskId, { type: "resetRequested", consent: params.consent });
	const outcome = takeResetBranchOutcome(params.taskId);
	const keptBranches = (outcome?.kept ?? []).flatMap((branch) =>
		branch.reason === "missing" ? [] : [{ name: branch.name, reason: branch.reason }]);
	return { task, keptBranches };
}

/**
 * Renderer answers an `agentLaunchRequested` dialog. On approval it hands back
 * the agent/config/account the user picked in the dialog; the waiting CLI
 * handler performs the actual launch with that choice.
 */
async function respondToAgentLaunchRequest(params: {
	requestId: string;
	approved: boolean;
	launch?: AgentLaunchChoice;
}): Promise<void> {
	const target = params.approved && params.launch?.variants.some(isDev3Variant) ? pendingLaunchTarget(params.requestId) : null;
	if (target) {
		// A launch its accounts cannot run is refused while the request still waits, so the dialog can offer another one.
		const task = await data.getTask(await data.getProject(target.projectId), target.taskId);
		(await routeDev3Launch(params.launch!.variants, task)).release();
	}
	const known = resolveAgentRequest(params.requestId, {
		approved: params.approved,
		...(params.approved && params.launch ? { launch: params.launch } : {}),
	}, "launch");
	if (!known) {
		log.debug("respondToAgentLaunchRequest: request expired or unknown", { requestId: params.requestId });
	}
}

/**
 * The dialog reports its current agent pick so a launch that approves itself on
 * the timeout uses it. Silent no-op on an unknown id: the request may have just
 * been answered on another client.
 */
async function updateAgentLaunchChoice(params: {
	requestId: string;
	launch: AgentLaunchChoice;
}): Promise<void> {
	setAgentRequestLaunchDraft(params.requestId, params.launch);
}

/**
 * A client put this dialog on screen. The countdown restarts from now, so a
 * request that queued behind another still gets the full delay in front of a
 * human instead of expiring unseen. Returns the deadline the timer will use.
 */
async function markAgentRequestShown(params: { requestId: string }): Promise<{ autoApproveAt: number | null }> {
	return { autoApproveAt: markShown(params.requestId) };
}

/**
 * A user touched the dialog, so the launch waits for their explicit answer. The
 * bun-side timer is the one that actually launches, which is why this has to
 * reach it and not just hide the countdown.
 */
async function holdAgentLaunchAutoApprove(params: { requestId: string }): Promise<void> {
	holdAutoApprove(params.requestId);
}

/**
 * Quick shell (⇧⌘`): spawns a FRESH scratch operation in the built-in Operations
 * board on every press — exactly like clicking "Scratch Task" there. The task
 * gets the normal `Scratch — HH:mm` title and a managed work dir, and is launched
 * immediately with the user's default agent + config (Claude Opus 4.8 / auto by
 * factory default) — no agent picker, no singleton reuse. A blank prompt means
 * the agent starts idle and ready.
 */

// In-flight guard: a single ⇧⌘` should create exactly one task even if the key
// repeats / double-fires. Serializing concurrent calls onto one promise makes a
// second near-simultaneous press resolve to the same task instead of spawning a
// duplicate. Deliberate presses after completion still each create a fresh op.
let quickShellInflight: Promise<Task> | null = null;

async function openQuickShell(_params: {}): Promise<Task> {
	log.info("→ openQuickShell");
	if (quickShellInflight) {
		log.info("openQuickShell: joining in-flight call");
		return quickShellInflight;
	}
	quickShellInflight = openQuickShellInner();
	try {
		return await quickShellInflight;
	} finally {
		quickShellInflight = null;
	}
}

async function openQuickShellInner(): Promise<Task> {
	const project = await data.ensureBuiltinOperationsBoard(BUILTIN_OPS_BOARD_NAME);
	// Always a brand-new scratch op (no reuse): normal `Scratch — HH:mm` title and
	// a managed work dir (no opsWorkDir → git.virtualWorkDir). Leaving
	// agentId/configId unset makes launchTaskPty resolve the project/global default
	// agent — i.e. the "default agent with default config".
	const task = await data.addTask(project, scratchPlaceholder(), "todo", { scratch: true });
	const updated = await dispatchLifecycleEvent(project.id, task.id, {
		type: "moveRequested",
		target: { status: "in-progress", customColumnId: null },
		explicitLaunch: true,
	}, { project, task });
	log.info("← openQuickShell (created scratch)", { taskId: task.id.slice(0, 8) });
	return updated;
}

/**
 * Create the ordinary task an Automation fire produces: description = the
 * stored prompt (the agent's initial prompt), title = the automation name +
 * date, agent = `launch`, already settled by `launchAutomation`. Preparation (worktree + PTY) runs in
 * the background — same pipeline as Launch Variants — so the scheduler tick
 * returns fast and the board card shows live progress. Works for git AND
 * virtual (Operations) projects; the lifecycle preparation effect selects the
 * project-specific workspace path.
 */
export async function createAutomationTask(
	project: Project,
	automation: { id: string; name: string; prompt: string; selfCompletion?: boolean },
	launch: RoutedVariant,
): Promise<Task> {
	const now = new Date();
	const createdTask = await data.addTask(project, automation.prompt, "todo", {
		agentId: launch.agentId,
		configId: launch.configId,
		...(launch.accountId !== undefined ? { accountId: launch.accountId } : {}),
		...(launch.bedrockProfile !== undefined ? { bedrockProfile: launch.bedrockProfile } : {}),
		...dev3Choice(launch),
		automationId: automation.id,
		origin: { kind: "automation" },
		customTitle: `${automation.name} · ${now.toISOString().slice(0, 10)}`,
		...(automation.selfCompletion === true ? { selfCompletion: true } : {}),
	});
	const task = { ...createdTask, status: "todo" as const };
	log.info("Automation task created, preparing in background", {
		taskId: task.id.slice(0, 8),
		automationId: automation.id.slice(0, 8),
	});
	return dispatchLifecycleEvent(project.id, task.id, {
		type: "moveRequested",
		target: { status: "in-progress", customColumnId: null },
		launchSource: "automation",
		preparation: {
			launch: {
				label: "automation",
				agentId: launch.agentId,
				configId: launch.configId,
			},
			awaitCompletion: false,
			publishColumn: true,
		},
	}, { project, task });
}

/**
 * "Start in…" — persist a deferred launch on a todo task. Nothing spawns yet:
 * the scheduled-launch scheduler (or "Start now") fires the stored variants
 * later via {@link fireScheduledLaunch}, which reuses the exact spawnVariants
 * pipeline of an immediate launch. Lifecycle actors publish every task update,
 * including launches fired by the scheduler.
 */
async function scheduleTaskLaunch(params: {
	taskId: string;
	projectId: string;
	at: string;
	targetStatus: TaskStatus;
	variants: LaunchVariant[];
}): Promise<Task> {
	log.info("→ scheduleTaskLaunch", { taskId: params.taskId, at: params.at, count: params.variants.length });
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	if (task.status !== "todo") {
		throw new Error(`Task must be in todo status to schedule a launch (got ${task.status})`);
	}
	// Refused here as well as in the lifecycle machine: a draft must never carry a
	// pending scheduledLaunch that would fire while the user is away.
	if (task.draft === true) throw new Error(DRAFT_TASK_ACTIVATION_ERROR);
	// The mirror of launchAfterRefusal's "Start in" check: a task waits on one condition, never two.
	if (task.launchAfter) {
		throw new Error(`This task already starts after task #${task.launchAfter.seq}. Remove that start condition first.`);
	}
	if (params.variants.length === 0) {
		throw new Error("Scheduled launch needs at least one variant");
	}
	const at = new Date(params.at);
	if (!Number.isFinite(at.getTime()) || at.getTime() <= Date.now()) {
		throw new Error("Scheduled launch time must be in the future");
	}
	const updated = await data.updateTask(project, task.id, {
		scheduledLaunch: {
			at: at.toISOString(),
			targetStatus: params.targetStatus,
			variants: rememberPayments(params.variants),
		},
	});
	getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
	log.info("← scheduleTaskLaunch done", { taskId: task.id.slice(0, 8), at: at.toISOString() });
	return updated;
}

/** Clear a pending deferred launch without firing it (badge → "Cancel"). */
async function cancelScheduledLaunch(params: { taskId: string; projectId: string }): Promise<Task> {
	log.info("→ cancelScheduledLaunch", { taskId: params.taskId });
	const project = await data.getProject(params.projectId);
	const updated = await data.updateTask(project, params.taskId, { scheduledLaunch: null });
	getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
	log.info("← cancelScheduledLaunch done", { taskId: params.taskId.slice(0, 8) });
	return updated;
}

/**
 * Fire a pending deferred launch NOW. Shared by the scheduler tick and the
 * `startScheduledLaunchNow` RPC. Delegates to spawnVariants (same validation,
 * same variant pipeline — the source task becomes variant #1 in place, keeping
 * its id). The lifecycle actor broadcasts the server-initiated changes through
 * its declared `taskUpdated` effects.
 */
export async function fireScheduledLaunch(project: Project, task: Task, launchSource: "automation" | "person" = "automation"): Promise<Task[]> {
	const sched = task.scheduledLaunch;
	if (!sched) throw new Error("Task has no scheduled launch");
	const spawned = await spawnVariants({
		taskId: task.id,
		projectId: project.id,
		targetStatus: sched.targetStatus,
		variants: sched.variants.map(pickedEarlier),
		launchSource,
	});
	log.info("Scheduled launch fired", {
		taskId: task.id.slice(0, 8),
		scheduledFor: sched.at,
		count: spawned.length,
	});
	return spawned;
}

async function startScheduledLaunchNow(params: { taskId: string; projectId: string }): Promise<Task[]> {
	log.info("→ startScheduledLaunchNow", { taskId: params.taskId });
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	return fireScheduledLaunch(project, task, "person");
}

/** Arm a "start after" condition from the board's launch modal. A person at the board: no requester is recorded. */
async function setTaskLaunchAfter(params: {
	taskId: string;
	projectId: string;
	prerequisiteTaskId: string;
	until: LaunchAfterUntil;
	variant: LaunchVariant | null;
}): Promise<Task> {
	log.info("→ setTaskLaunchAfter", { taskId: params.taskId, prerequisite: params.prerequisiteTaskId, until: params.until });
	if (!LAUNCH_AFTER_UNTIL.includes(params.until)) throw new Error(`Unknown start condition "${String(params.until)}"`);
	const project = await data.getProject(params.projectId);
	const tasks = await data.loadTasks(project);
	const task = tasks.find((t) => t.id === params.taskId);
	const prereq = tasks.find((t) => t.id === params.prerequisiteTaskId);
	if (!task) throw new Error("Task not found");
	if (!prereq) throw new Error("The task to wait for no longer exists");
	return armLaunchAfter(project, task, prereq, params.until, params.variant, null);
}

async function clearTaskLaunchAfter(params: { taskId: string; projectId: string }): Promise<Task> {
	log.info("→ clearTaskLaunchAfter", { taskId: params.taskId });
	const project = await data.getProject(params.projectId);
	return clearLaunchAfter(project, await data.getTask(project, params.taskId));
}

async function setTaskLaunchAfterPreApproved(params: { taskId: string; projectId: string; armedAt: string; preApproved: boolean }): Promise<Task> {
	log.info("→ setTaskLaunchAfterPreApproved", { taskId: params.taskId, preApproved: params.preApproved });
	if (typeof params.armedAt !== "string" || !params.armedAt) throw new Error("armedAt is required");
	const project = await data.getProject(params.projectId);
	return setLaunchAfterPreApproved(project, params.taskId, params.armedAt, params.preApproved === true);
}

async function startTaskLaunchAfterNow(params: { taskId: string; projectId: string }): Promise<void> {
	log.info("→ startTaskLaunchAfterNow", { taskId: params.taskId });
	const project = await data.getProject(params.projectId);
	await startLaunchAfterNow(project, await data.getTask(project, params.taskId));
}

/**
 * The GUI half of the terminal-backend override (the CLI half is
 * `dev3 task terminal-backend`). Both go through the same gate module, so the
 * live-session refusal cannot drift between them.
 */
async function getTaskTerminalBackend(params: { taskId: string; projectId: string }): Promise<TaskTerminalBackendInfo> {
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	return readTaskTerminalBackendState(task);
}

async function setTaskTerminalBackend(params: {
	taskId: string;
	projectId: string;
	backend: TerminalBackendIdentity;
}): Promise<Task> {
	log.info("→ setTaskTerminalBackend", { taskId: params.taskId.slice(0, 8), backend: params.backend });
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	const { task: updated } = await switchTaskTerminalBackend(project, task, params.backend);
	getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
	return updated;
}

function getNativeTerminalAvailability(): NativeTerminalAvailability {
	return nativeTerminalAvailability();
}

/**
 * The machine-local new-task preference, read from and written to its own
 * versioned sidecar. It is deliberately NOT part of GlobalSettings: settings.json
 * is loaded through a field whitelist, so an older side-by-side build would drop
 * the key on its next save and silently undo the rollout choice.
 */
function getNewTaskTerminalBackend(): { backend: TerminalBackendIdentity | null } {
	return { backend: readNewTaskTerminalBackendPreference() };
}

async function setNewTaskTerminalBackend(params: {
	backend: TerminalBackendIdentity;
}): Promise<{ backend: TerminalBackendIdentity }> {
	log.info("→ setNewTaskTerminalBackend", { backend: params.backend });
	await writeNewTaskTerminalBackendPreference(params.backend);
	return { backend: params.backend };
}

export const taskLifecycleHandlers = {
	getTasks,
	getTaskDetails,
	getFinishedTaskDescriptions,
	getAllProjectTasks,
	getTaskLineage: () => loadTaskLineage(),
	openQuickShell,
	// A GUI create is the user's by definition; only the CLI socket records a parent.
	// A picked epic is re-checked here: the picker may be stale, and an archived epic takes no new work.
	// Publish independently of the reply: the dialog may be gone or its request timed out.
	createTask: async ({ origin: _origin, actor: _actor, createSource: _createSource, epicId, ...params }: Parameters<typeof createTask>[0]) => {
		if (params.intentId !== undefined && (typeof params.intentId !== "string" || !/^[a-f0-9-]{36}$/i.test(params.intentId) || (params.status && params.status !== "todo"))) {
			throw new Error("Invalid New Task intent");
		}
		const task = await createTask({ ...params, epicId: await epicForNewTask({ epic: epicId, creator: null }) });
		if (params.intentId || task.epicId) getPushMessage()?.("taskUpdated", { projectId: task.projectId, task });
		return task;
	},
	moveTask,
	debugEmitTaskSound,
	cancelTaskPreparation,
	getSetupScriptOutput,
	setTaskPriority,
	setTaskHidden,
	hibernateTask,
	deleteTask,
	moveTaskToProject,
	spawnVariants,
	addAttempts,
	editTask,
	renameTask,
	setUserOverview,
	clearUserOverview,
	toggleTaskWatch,
	setTaskForeignCode,
	setTaskStartBranch: async (params: { taskId: string; projectId: string; branch: string | null }): Promise<Task> =>
		setTaskStartBranch(await data.getProject(params.projectId), params.taskId, params.branch),
	resolveReviewedPr,
	setTaskManualCompletion,
	setTaskCompletionOwner,
	setTaskKeepAlive,
	scheduleTaskLaunch,
	cancelScheduledLaunch,
	startScheduledLaunchNow,
	setTaskLaunchAfter,
	clearTaskLaunchAfter,
	setTaskLaunchAfterPreApproved,
	startTaskLaunchAfterNow,
	listPendingCompletionRequests,
	respondToAgentCompletionRequest,
	listPendingCancellationRequests,
	respondToAgentCancellationRequest,
	listPendingResetRequests,
	respondToAgentResetRequest,
	resetTaskToTodo,
	getPendingAgentLaunchRequests: async () => pendingAgentLaunchDialogs(),
	respondToAgentLaunchRequest,
	updateAgentLaunchChoice,
	markAgentRequestShown,
	holdAgentLaunchAutoApprove,
	getTaskTerminalBackend,
	setTaskTerminalBackend,
	getNativeTerminalAvailability,
	getNewTaskTerminalBackend,
	setNewTaskTerminalBackend,
	getRememberedBedrockProfile: async (params: { projectId: string }) => {
		const profile = await data.getRememberedBedrockProfile(params.projectId);
		return profile === undefined ? null : { profile };
	},
};
