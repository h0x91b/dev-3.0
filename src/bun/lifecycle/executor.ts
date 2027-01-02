import { existsSync } from "node:fs";
import { effectiveClonePaths } from "../../shared/clone-paths";
import { mkdir, rm } from "node:fs/promises";
import type {
	ColumnAgentConfig,
	ColumnAgentFailureReason,
	ColumnAgentIdentity,
	CloneFailure,
	CompletedDiffStats,
	CustomColumn,
	AppRPCSchema,
	PaneSessionEntry,
	PreparingStage,
	Project,
	Task,
	TaskRuntimeState,
	TaskStatus,
} from "../../shared/types";
import {
	armedDraftFiresOn,
	buildTaskDialogSubject,
	DEFAULT_REVIEW_AGENT_ID,
	DEFAULT_REVIEW_PROMPT,
	getPreparingStageProgress,
	getTaskTitle,
	hasGitWorkflow,
	isAttachedRepoInTaskFolder,
	isOpsWorktreeTask,
	taskUsesWorktree,
	taskResetConsentMatches,
} from "../../shared/types";
import { completionAskAbsorbsMergeOffer, voidAgentRequestsForTask } from "../agent-requests";
import { forgetUnsentText } from "../unsent-text-service";
import { mainPaneEntry } from "../../shared/main-pane-entry";
import { defaultReviewConfigId } from "../../shared/review-default";
import { getAllAgents } from "../agents";
import { assertLaunchAgentsInstalled } from "../agent-launch-availability";
import { requestGracefulAgentExit } from "../agent-graceful-exit";
import { clonePaths } from "../cow-clone";
import { resolveLaunchProject, rootProjectFor } from "../ops-worktree";
import { chooseTaskCodexConversations } from "../codex-task-selection";
import { NoEligibleAccountError } from "../account-router";
import { dumpTerminalTaskConversations } from "../conversation-archive";
import * as data from "../data";
import type { LaunchSource } from "../../shared/telemetry-agent";
import { isDev3Variant } from "../../shared/dev3-agent";
import { recordPullRequestSighting } from "../../shared/task-pull-requests";
import { PR_STATUS_CACHE_REFRESH_MS, samePrStatus } from "./pr-status-cache";
import * as git from "../git";
import { stopAllDev3Runs } from "../dev3-task-runs";
import { folderWorkDir, taskOwnedFolder } from "../task-folder";
import { DEV3_HOME, OPS_DIR } from "../paths";
import * as portPool from "../port-pool";
import {
	assertTaskPreparationActive,
	getTaskPreparationSnapshot,
	markTaskPreparationCancelled,
	reportCurrentPreparationStage,
	withTaskPreparationRunId,
} from "../preparation-runtime";
import * as pty from "../pty-server";
import { forgetEndedDev3Terminal } from "../rpc-handlers/tmux-pty/dev3-terminal";
import { openTerminalBackend } from "../task-terminal-backend";
import { AuxPaneUnavailableError } from "../task-aux-panes";
import * as repoConfig from "../repo-config";
import { isTaskSoundEnabled, type TaskSoundStatus } from "../../shared/task-sound-statuses";
import { loadSettingsSync } from "../settings";
import { getUserShell } from "../shell-env";
import { harnessConversationKey } from "../../shared/harness-chats";
import { forgetDev3TaskEnv } from "../harness-task-env";
import { killProcessTree, signalPids } from "../process-reaper";
import { stopOpenCodeServers } from "../opencode-server";
import { reapWorktreeProcesses } from "../worktree-reaper";
import { forgetWorktreeTrust } from "../worktree-trust";
import {
	activeTmuxConfigPath,
	cleanupSessionName,
	DEFAULT_TMUX_SOCKET,
	tmux,
} from "../tmux";
import {
	assertNoMovedAgentPane,
	cleanupTaskTmuxState,
	forgetClosedAgentPanes,
	killDevServerSession,
	launchColumnAgent,
	launchTaskPty,
	resolveResumeTargets,
	restoreReopenedExtraPanes,
	taskTerminalAlive,
	agentOfLegacyPane,
	savedAgentVerdict,
} from "../rpc-handlers/tmux-pty";
import { resolveOperationalProjectConfig } from "../rpc-handlers/settings-config";
import { countUnanswered } from "../attention-counts";
import { reopenHarnessTask, stopHarnessTaskTurn, wakeHarnessTask } from "../rpc-handlers/harness-conversation";
import {
	buildGeneratedScriptRunnerCommand,
	buildScriptRunnerCommand,
	buildTaskLifecycleEnv,
	dropQueuedBranchMerged,
	dropQueuedQuestionsAttention,
	getPushMessage,
	log,
	notifyWatchedTaskEvent,
	notifyWatchedTaskStatusChange,
	pushBranchMerged,
	pushCliAttention,
	pushCliToast,
	writeLaunchScript,
} from "../rpc-handlers/shared";
import { assertPosixLaunchDialect, launchDialect } from "../../shared/platform-launch";
import type { LifecycleEffect } from "./effects";
import {
	CLEANUP_SCRIPT_HARD_TIMEOUT_MS,
	buildCleanupWrapper,
	cleanupNoteContent,
	cleanupScriptFiles,
	cleanupToastContent,
	createPrivateRunOutputFiles,
	readCleanupExitCode,
	readCleanupLogTail,
	removeCleanupRunFiles,
	type CleanupOutcome,
	type CleanupScriptFiles,
} from "./cleanup-script-run";
import { isCutOffStart, recordStart, stopCutOffProcesses, takeOverStart } from "./cut-off-start";
import { restartGate } from "../restart-gate";
import { startWorkKey } from "../../shared/restart-wait";
import { headlessScriptFiles, runHeadlessScript, type HeadlessScriptFiles } from "./headless-script-run";
import { runDev3Setup } from "./dev3-setup";
import { getMergeCompletionFingerprint } from "./merge-fingerprint";
import { reclaimRefusalFlags } from "./reclaim-refusal";
import { takeEarlyQuestionsBadge } from "../early-questions-badge";
import { isRecoveredLaunch, markRecoveredLaunch, RECOVERED_LAUNCH_NOTE } from "../recovered-launch";
import { invalidateTaskLaunches } from "../task-launch-generation";
import { forgetLaunchedRun, launchedRun, noteLaunchedRun, PREPARED_PERSIST_FAILED_REASON } from "./launched-runs";
import { lifecycleStateFromTask } from "./state";
import type {
	LifecycleColumn,
	LifecycleEvent,
	LifecycleRuntime,
	LifecycleState,
	PreparationLaunch,
} from "./events";

export interface LifecycleExecutorHooks {
	dispatchFollowUp: (projectId: string, taskId: string, event: LifecycleEvent, snapshot?: Task) => Promise<Task>;
	processInline: (projectId: string, taskId: string, event: LifecycleEvent, snapshot?: Task) => Promise<Task>;
	runDetached: (work: Promise<unknown>) => void;
	reserveMergePrompt: (taskId: string, fingerprint: string, reservedAt: number) => void;
	setPrPromoted: (taskId: string, promoted: boolean) => void;
	setPrSignalKey: (taskId: string, signalKey: string | null) => void;
	clearMergeThrottle: (taskId: string) => void;
	clearTaskRuntime: (taskId: string) => void;
}

export interface LifecycleExecutionContext {
	project: Project;
	sourceTask: Task;
	task: Task;
	event: LifecycleEvent;
	nextState: LifecycleState;
	/** Asked again under the board's lock by the column write, or by the write that opens a teardown: the wait can outlast the wish. */
	stillWanted?: (task: Task) => boolean;
	hooks: LifecycleExecutorHooks;
	completedDiffStats?: CompletedDiffStats;
	stateTask?: Task;
	/** Set by `resetWorktree`: the worktree is gone, so a failed final write must say so. */
	resetWorktreeRemoved?: boolean;
	resetBranchOutcome?: git.RemoveWorktreeBranchOutcome;
	/** Set by `removeAttachedWorktree` for a repo it removed, found already gone, or refused by the path guard. The persist that follows detaches it only if the row still names it. */
	detachedAttachedRepo?: string;
	/** Set with `detachedAttachedRepo` only when the worktree is really gone (removed now or earlier), so a failed final write can say so. */
	attachedRepoRemoved?: boolean;
	/** Set by `judgeFailureWorkspace`: why the failure cleanup keeps the folder. */
	failureWorkspaceKept?: string;
}

export interface LifecycleEffectOutcome {
	followUp?: LifecycleEvent;
	stop?: boolean;
}

type BunMessagePayload<Name extends keyof AppRPCSchema["bun"]["messages"]> =
	AppRPCSchema["bun"]["messages"][Name];

const PREPARATION_CANCELLATION_EXIT_GRACE_MS = 10_000;

function runtimeState(runtime: LifecycleRuntime): TaskRuntimeState {
	if (runtime.phase === "preparing") {
		return {
			runtime: "preparing",
			stage: runtime.stage,
			runId: runtime.runId,
			ownerPid: process.pid,
			updatedAt: Date.now(),
		};
	}
	if (runtime.phase === "tearing-down") {
		return {
			runtime: "tearing-down",
			stage: runtime.targetStatus,
			runId: runtime.runId,
			ownerPid: process.pid,
			...(runtime.failed ? { failed: true as const } : {}),
			updatedAt: Date.now(),
		};
	}
	return { runtime: runtime.phase, updatedAt: Date.now() };
}

/**
 * What a reset clears. Everything describing the discarded run goes; the card's
 * identity and its reusable configuration (title, description, notes, labels,
 * priority, agent/config/account, existing branch, variant group) stay.
 * `lifecycleStartedAt` goes too, so the next run stamps a fresh one — that is
 * what makes an old consent stop matching a relaunch at the same path.
 */
function resetTaskUpdates(): Partial<Task> {
	return {
		status: "todo",
		customColumnId: null,
		worktreePath: null,
		branchName: null,
		runtimeState: runtimeState({ phase: "idle" }),
		...clearedPreparationFields(),
		hibernated: false,
		sessionState: null,
		pendingHandoff: null,
		prNumber: null,
		prUrl: null,
		prStatusCache: null,
		pullRequests: null,
		mergeCompletionPrompt: null,
		preparationError: null,
		setupFailedExitCode: null,
		setupFailedAgentRunning: null,
		cloneFailures: null,
		// Messages queued for the stopped agent belong to the run that ended; a
		// deferred start (`scheduledLaunch`) is the card's own and stays.
		scheduledMessages: null,
		prWatches: null,
		awaitedApprovals: null,
		lifecycleStartedAt: undefined,
	};
}

/**
 * What the last reset of a task did with its branches, for the door that asked
 * (RPC toast, CLI line) — the lifecycle result itself is only the Task.
 */
const resetBranchOutcomes = new Map<string, git.RemoveWorktreeBranchOutcome>();

export function takeResetBranchOutcome(taskId: string): git.RemoveWorktreeBranchOutcome | null {
	const outcome = resetBranchOutcomes.get(taskId) ?? null;
	resetBranchOutcomes.delete(taskId);
	return outcome;
}

/** Durable notes written mid-teardown must not push the still-active record over the "shutting down" view. */
async function addResetNote(ctx: LifecycleExecutionContext, content: string): Promise<void> {
	const [{ addNote }, { boardPorts }, { AGENT_ACTOR }] = await Promise.all([
		import("../board-operations/task-notes"),
		import("../board-operations/runtime"),
		import("../board-operations/types"),
	]);
	// Written by dev3 itself, not by the user: the agent actor, source "ai".
	await addNote({ ...boardPorts, push: () => {} }, ctx.project, ctx.task.id, content, AGENT_ACTOR);
}

const KEPT_REASON_TEXT: Record<git.RemoveWorktreeBranchOutcome["kept"][number]["reason"], string> = {
	"not-owned": "dev3 did not create it for this task",
	"variant-unproven": "a variant branch dev3 cannot prove it created",
	"unique-commits": "it holds commits found on no other branch",
	"note-failed": "its recovery note could not be written",
	"delete-failed": "git refused to delete it",
	missing: "it no longer exists",
};

function keptBranchesNote(outcome: git.RemoveWorktreeBranchOutcome): string | null {
	const kept = outcome.kept.filter((branch) => branch.reason !== "missing");
	if (kept.length === 0) return null;
	return `Reset to To Do kept ${kept.map((branch) => `\`${branch.name}\` (${KEPT_REASON_TEXT[branch.reason]})`).join(", ")}.`;
}

/**
 * The only breadcrumb to a deleted branch's commits, so it is written BEFORE the
 * delete and a failure here keeps the branch (git.removeWorktree). Worded as
 * intent: the delete can still be refused afterwards.
 */
async function recordResetBranchNote(ctx: LifecycleExecutionContext, branch: git.OwnedBranchInfo): Promise<void> {
	const count = branch.commitsOnlyHere ?? "an unknown number of";
	const content = [
		`Reset to To Do is deleting branch \`${branch.name}\` at ${branch.sha}`
			+ ` (${count} commit(s) reachable from no other branch, remote or tag).`,
		`If you need it back: \`git branch ${branch.name}-recovered ${branch.sha}\` in ${ctx.project.path}`
			+ " — this works until git garbage-collects unreachable commits.",
	].join("\n");
	await addResetNote(ctx, content);
}

/**
 * Best-effort: the earlier variant branches are kept whether or not this lands,
 * so a failed note never fails the start.
 */
async function noteFreshVariantBranch(project: Project, task: Task, info: git.VariantBranchesKept): Promise<void> {
	const content = [
		`This run started fresh on \`${info.created}\` from ${info.baseRef} at ${info.baseSha}.`,
		`Branch name(s) already taken — earlier variant branches, or ones created meanwhile — were left untouched: ${info.kept.map((name) => `\`${name}\``).join(", ")}. Review them and delete the ones you no longer need (\`git branch -D <name>\`).`,
	].join("\n");
	try {
		const [{ addNote }, { boardPorts }, { AGENT_ACTOR }] = await Promise.all([
			import("../board-operations/task-notes"),
			import("../board-operations/runtime"),
			import("../board-operations/types"),
		]);
		await addNote({ ...boardPorts, push: () => {} }, project, task.id, content, AGENT_ACTOR);
	} catch (error) {
		log.warn("Could not record the fresh-variant note", { taskId: task.id.slice(0, 8), error: String(error) });
	}
}

function clearedPreparationFields(): Pick<
	Task,
	"preparing" | "preparingStage" | "preparingProgress" | "preparingStartedAt" | "pendingStart"
> {
	return {
		preparing: false,
		preparingStage: null,
		preparingProgress: null,
		preparingStartedAt: null,
		pendingStart: null,
	};
}

function preparationRuntimeUpdates(runtime: LifecycleRuntime): Partial<Task> {
	if (runtime.phase === "preparing") {
		return {
			runtimeState: runtimeState(runtime),
			preparing: true,
			preparingStage: runtime.stage,
			preparingProgress: getPreparingStageProgress(runtime.stage),
			preparingStartedAt: new Date().toISOString(),
			preparationError: null,
		};
	}
	return {
		runtimeState: runtimeState(runtime),
		...(runtime.phase === "running" || runtime.phase === "idle"
			? clearedPreparationFields()
			: { pendingStart: null, pendingHandoff: null }),
	};
}

function taskAfterPersistedUpdate(current: Task, persisted: Task, updates: Partial<Task>): Task {
	if (persisted.id !== current.id) {
		throw new Error(`Lifecycle write returned the wrong task: ${persisted.id}`);
	}
	return {
		...current,
		...persisted,
		...updates,
	};
}

function isScratchPlaceholderDescription(description: string): boolean {
	return /^Scratch — \d{2}:\d{2}$/.test(description.trim());
}

function taskWithLaunchDescription(task: Task, forceBlank = false): Task {
	return forceBlank || isScratchPlaceholderDescription(task.description)
		? { ...task, description: "" }
		: task;
}

/**
 * A reopened Codex task resumes only the conversation its main pane recorded.
 * Without one it opens the pane with a refusal line and a badge instead of the
 * agent — never throwing, because a failed preparation removes the worktree.
 */
async function reopenCodexLaunch(project: Project, task: Task, worktreePath: string, launch: PreparationLaunch, recorded: PaneSessionEntry | undefined): Promise<{ sessionId?: string; codexHome?: string; shellNotice?: string }> {
	// No agent on the launch means the project default, exactly as launchTaskPty resolves it.
	const settings = loadSettingsSync();
	const main = recorded ?? {
		agentCmd: "",
		sessionId: null,
		agentId: launch.agentId ?? settings.defaultAgentId ?? null,
		configId: launch.agentId ? launch.configId ?? null : launch.configId ?? settings.defaultConfigId ?? null,
	};
	try {
		const choice = (await chooseTaskCodexConversations(project, { ...task, worktreePath }, [main], "reopen", { persist: false })).get(0);
		return choice ? { sessionId: choice.sessionId, codexHome: choice.codexHome } : {};
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		log.warn("Reopen did not start Codex", { taskId: task.id.slice(0, 8), reason });
		pushCliAttention({ taskId: task.id, projectId: task.projectId, reason });
		return { shellNotice: reason };
	}
}

/**
 * A reopen runs inside preparation, where a throw removes the worktree. A Claude pane that finds no
 * Auto account opens as a plain shell with the reason and a badge instead.
 */
async function launchReopenedMain(
	project: Project,
	task: Task,
	worktreePath: string,
	agentId: string | null | undefined,
	configId: string | null | undefined,
	resume: boolean,
	extraOpts: { branchName?: string; onAgentStarted?: () => void },
	opts: Parameters<typeof launchTaskPty>[7],
): Promise<void> {
	try {
		await launchTaskPty(project, task, worktreePath, agentId, configId, true, resume, opts);
	} catch (error) {
		if (!(error instanceof NoEligibleAccountError)) throw error;
		const reason = `${error.message}. ${error.reason === "conversation" ? "Pick an account in Resume Session, or use Start Fresh." : "Use Resume Session once an account has room."}`;
		log.warn("Reopen found no account for Auto — opening a plain shell", { taskId: task.id.slice(0, 8), reason: error.message });
		pushCliAttention({ taskId: task.id, projectId: task.projectId, reason });
		await launchTaskPty(project, task, worktreePath, agentId, configId, true, false, { ...extraOpts, shellNotice: reason });
	}
}

/**
 * Reopen brings back every agent saved at completion, each on its own agent, preset, account and
 * conversation. `task.agentId` is the card's agent — the last extra spawned — so it names no main:
 * the first saved slot (the main pane, else whichever pane is first) launches on its own agent.
 */
async function launchReopenedPty(rootProject: Project, project: Project, task: Task, worktreePath: string, launch: PreparationLaunch, extraOpts: { branchName?: string; onAgentStarted?: () => void }): Promise<void> {
	// A column agent is a one-shot reviewer of a board column, not a saved agent: resume skips it too.
	const saved = task.sessionState?.panes ?? [];
	const panes = saved.filter((pane) => !pane.columnAgent);
	if (!panes.length) {
		// The column entries die with the old terminal: clear them on disk too, whichever way the launch goes.
		if (saved.length) await data.updateTask(project, task.id, { sessionState: null });
		const bare = saved.length ? { ...task, sessionState: undefined } : task;
		const codex = await reopenCodexLaunch(project, bare, worktreePath, launch, undefined);
		await launchReopenedMain(project, taskWithLaunchDescription(bare, true), worktreePath, launch.agentId, launch.configId, !codex.shellNotice, extraOpts, { ...extraOpts, ...codex });
		return;
	}
	const first = mainPaneEntry(panes) ?? panes[0];
	// launchTaskPty rewrites the first saved pane and keeps the rest.
	const ordered = [first, ...panes.filter((pane) => pane !== first)];
	const reopened: Task = { ...task, sessionState: { ...task.sessionState!, panes: ordered } };
	const blank = taskWithLaunchDescription(reopened, true);
	// An agent deleted since the task completed cannot launch: the main starts fresh on the default agent instead.
	const verdict = await savedAgentVerdict(first.agentId ?? null);
	if (verdict === "unknown") {
		// An unreadable agent store cannot say what the saved agents were: nothing launches or starts fresh over their saved conversations.
		const reason = "The agent store could not be read, so this task's saved agents were not started. Fix agents.json, then use Resume Session.";
		log.warn("Reopen: the agent store is unreadable — parking every saved agent", { taskId: task.id.slice(0, 8), agentId: first.agentId });
		pushCliAttention({ taskId: task.id, projectId: task.projectId, reason });
		await launchTaskPty(project, blank, worktreePath, null, null, true, false, { ...extraOpts, shellNotice: reason });
		return;
	}
	// A pane saved before panes carried an agent id names its agent by command; with no match it starts fresh, never on the card's agent.
	const legacyAgent = first.agentId ? null : await agentOfLegacyPane(first);
	const agentGone = verdict === "deleted";
	if (agentGone) {
		log.warn("Reopen: the main pane's saved agent no longer exists — starting fresh on the default agent", { taskId: task.id.slice(0, 8), agentId: first.agentId });
		pushCliAttention({ taskId: task.id, projectId: task.projectId, reason: "The agent this task's main pane ran on no longer exists, so it started fresh on the default agent." });
	}
	const own = first.agentId ? (agentGone ? undefined : first) : legacyAgent ? { ...first, agentId: legacyAgent.id, configId: null } : undefined;
	const mainLaunch: PreparationLaunch = own ? { ...launch, agentId: own.agentId!, configId: own.configId ?? null } : { ...launch, agentId: null, configId: null };
	// With no agent of its own there is no recorded conversation to choose: a Codex default must start fresh, not refuse.
	const codex: Awaited<ReturnType<typeof reopenCodexLaunch>> = own ? await reopenCodexLaunch(project, reopened, worktreePath, mainLaunch, own) : {};
	const targets = resolveResumeTargets(rootProject, { ...reopened, worktreePath }, ordered);
	if (codex.shellNotice) {
		await launchTaskPty(project, blank, worktreePath, mainLaunch.agentId, mainLaunch.configId, true, false, { ...extraOpts, ...codex });
	} else {
		const conversation = own ? {
			sessionId: targets[0].sessionId ?? undefined,
			accountId: first.accountId,
			bedrockProfile: first.bedrockProfile,
			projectLogin: first.projectLogin,
			...(targets[0].mode === "fresh-session" && !codex.codexHome ? { freshSessionId: crypto.randomUUID() } : {}),
		} : { freshSessionId: crypto.randomUUID() };
		await launchReopenedMain(project, blank, worktreePath, mainLaunch.agentId, mainLaunch.configId, true, extraOpts, { ...extraOpts, ...conversation, ...codex, parkExtras: true });
	}
	if (ordered.length > 1) await restoreReopenedExtraPanes(project, reopened, worktreePath, ordered, targets, { waitForSetup: !!project.setupScript.trim() });
}

/**
 * A gitless project has no pull request or merge watch to land a task's own
 * branch, so tearing its worktree down keeps any commits found nowhere else.
 */
function keepsUniqueBranch(project: Project): boolean {
	return !hasGitWorkflow(project);
}

function derivedPreparationPath(project: Project, task: Task): string {
	return folderWorkDir(project, task) ?? `${git.taskDir(project, task)}/worktree`;
}

/**
 * A failed clone path does not abort the launch: the worktree is usable, and one
 * missing cache would otherwise cost the user the whole task. It is recorded on
 * the task instead, because cloning is the only hook that finishes BEFORE the
 * agent starts — by the time anyone reads the log, the agent has already run
 * without the file (issue #1728).
 */
async function runCowClones(project: Project, task: Task, worktreePath: string, sourceRoot = project.path): Promise<void> {
	const paths = effectiveClonePaths(project);
	const results = paths.length ? await clonePaths(sourceRoot, worktreePath, paths) : [];
	const failures: CloneFailure[] = results
		.filter((r) => r.error)
		.map((r) => ({ path: r.path, error: r.error! }));
	// This step is the only writer of the field, so it also clears a previous
	// launch's verdict — nothing downstream may reset it, the notice has to
	// outlive the launch that produced it.
	if (failures.length === 0 && !task.cloneFailures?.length) return;
	const updated = await data.updateTask(project, task.id, {
		cloneFailures: failures.length > 0 ? failures : null,
	});
	getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
}

/** Pauses before each attempt to save a prepared task; each attempt gets `PREPARED_PERSIST_TIMEOUT_MS`. */
const PREPARED_PERSIST_DELAYS_MS = [0, 1_000, 3_000];
const PREPARED_PERSIST_TIMEOUT_MS = 20_000;
/** After a whole round failed, the recorded success is saved again after this pause, doubling up to 4x. */
const PREPARED_RESAVE_DELAY_MS = 15_000;
const DEFAULT_PREPARED_PERSIST_TIMING = { delays: PREPARED_PERSIST_DELAYS_MS, timeoutMs: PREPARED_PERSIST_TIMEOUT_MS, resaveDelayMs: PREPARED_RESAVE_DELAY_MS };
let preparedPersistTiming = DEFAULT_PREPARED_PERSIST_TIMING;

export function setPreparedPersistTimingForTests(timing: typeof DEFAULT_PREPARED_PERSIST_TIMING | null): void {
	preparedPersistTiming = timing ?? DEFAULT_PREPARED_PERSIST_TIMING;
}

/** Writes `updates` only while the stored card is still preparing `runId`; null when it moved on. */
async function writeIfRunCurrent(project: Project, taskId: string, runId: string, updates: Partial<Task>): Promise<Task | null> {
	let stale = false;
	const { task } = await data.updateTaskWith(project, taskId, (current) => {
		const runtime = lifecycleStateFromTask(project, current).runtime;
		stale = runtime.phase !== "preparing" || runtime.runId !== runId;
		return { updates: stale ? {} : updates, result: null };
	});
	return stale ? null : task;
}

/**
 * A whole round of saving a started task failed. Badge once, keep showing its running agent, then
 * dispatch the recorded success again after a pause, until it lands or the run stops being current.
 */
function retryPreparedSave(ctx: LifecycleExecutionContext, runId: string): void {
	const taskId = ctx.task.id;
	const run = launchedRun(taskId, runId);
	if (!run) return;
	run.failedSaves += 1;
	if (run.failedSaves === 1) pushCliAttention({ taskId, projectId: ctx.task.projectId, reason: PREPARED_PERSIST_FAILED_REASON });
	const delay = preparedPersistTiming.resaveDelayMs * 2 ** Math.min(run.failedSaves - 1, 2);
	// The pause is a timer, not detached work: nothing waits on it, and a forgotten run makes it a no-op.
	setTimeout(() => ctx.hooks.runDetached((async () => {
		if (launchedRun(taskId, runId) !== run) return;
		const stored = await data.getTask(ctx.project, taskId);
		const runtime = lifecycleStateFromTask(ctx.project, stored).runtime;
		if (runtime.phase !== "preparing" || runtime.runId !== runId) {
			// A late attempt landed meanwhile, or the card moved on: nothing left to save.
			forgetLaunchedRun(taskId, runId);
			getPushMessage()?.("taskUpdated", { projectId: ctx.project.id, task: stored });
			return;
		}
		await ctx.hooks.dispatchFollowUp(ctx.project.id, taskId, run.succeeded, stored);
	})().catch((error) => log.warn("Saving the started task again failed", { taskId: taskId.slice(0, 8), error: String(error) }))), delay);
}

/** The card as it will read once saved, pushed while the save is stuck: its running agent can be opened. */
function pushLaunchedView(project: Project, task: Task, updates: Partial<Task>): void {
	getPushMessage()?.("taskUpdated", { projectId: project.id, task: { ...task, ...updates } });
}

/**
 * The write that turns a prepared task into a running one, after its agent already started: a stalled
 * write must not keep the card preparing forever. An attempt past its time box may still land later,
 * which writes the same row.
 */
async function persistPreparedTask(taskId: string, write: () => Promise<Task | null>, onFirstFailure: () => void): Promise<Task | null> {
	let lastError: unknown = null;
	for (const [attempt, delay] of preparedPersistTiming.delays.entries()) {
		if (attempt === 1) onFirstFailure();
		if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([
				write(),
				new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(new Error(`saving the prepared task took over ${preparedPersistTiming.timeoutMs} ms`)), preparedPersistTiming.timeoutMs);
				}),
			]);
		} catch (error) {
			lastError = error;
			log.warn("Saving the prepared task failed; retrying", { taskId: taskId.slice(0, 8), attempt: attempt + 1, error: String(error) });
		} finally {
			clearTimeout(timer);
		}
	}
	throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function preparationStep<T>(
	task: Task,
	runId: string,
	stage: PreparingStage,
	name: string,
	fn: () => Promise<T>,
): Promise<T> {
	assertTaskPreparationActive(task.id, runId);
	await reportCurrentPreparationStage(stage);
	assertTaskPreparationActive(task.id, runId);
	const startedAt = performance.now();
	log.info("Lifecycle preparation effect started", {
		taskId: task.id.slice(0, 8),
		runId,
		stage,
		name,
	});
	try {
		const result = await fn();
		assertTaskPreparationActive(task.id, runId);
		log.info("Lifecycle preparation effect finished", {
			taskId: task.id.slice(0, 8),
			runId,
			stage,
			name,
			durationMs: Math.round(performance.now() - startedAt),
		});
		return result;
	} catch (error) {
		log.error("Lifecycle preparation effect failed", {
			taskId: task.id.slice(0, 8),
			runId,
			stage,
			name,
			durationMs: Math.round(performance.now() - startedAt),
			error: String(error),
		});
		throw error;
	}
}

function preparationSucceededEvent(effect: Extract<LifecycleEffect, { type: "prepareTask" }>, worktreePath: string, branchName: string | null) {
	return {
		type: "preparationSucceeded",
		runId: effect.runId,
		worktreePath,
		branchName,
		origin: effect.origin,
		target: effect.target,
		mode: effect.successPatch,
		columnReserved: effect.columnReserved,
	} as const;
}

/** From the moment its agent's session is confirmed, Cancel preparation saves the start instead of stopping it. */
function agentStarted(task: Task, effect: Extract<LifecycleEffect, { type: "prepareTask" }>, worktreePath: string, branchName: string | null): () => void {
	return () => noteLaunchedRun(task.id, preparationSucceededEvent(effect, worktreePath, branchName));
}

/**
 * Clears what a cut-off start left behind, before it is prepared again. Only a folder in which nothing but that start's
 * own leftovers can be found goes; any other makes this throw, and the folder stays.
 */
async function clearCutOffStart(project: Project, task: Task, setupBegan: boolean): Promise<void> {
	const usesWorktree = taskUsesWorktree(project, task);
	if (!usesWorktree && !isOpsWorktreeTask(task)) return;
	await reportCurrentPreparationStage("creating-worktree");
	const worktreePath = derivedPreparationPath(project, task);
	await stopCutOffProcesses(worktreePath);
	await git.assertWorkspaceReclaimable(worktreePath);
	if (!existsSync(worktreePath)) return;
	const leftover = { ...task, worktreePath };
	if (setupBegan) await runCleanupScript(leftover, project, { fromStatus: task.status, toStatus: "todo" });
	await reapWorktreeProcesses(taskOwnedFolder(project, task, worktreePath), task.id.slice(0, 8));
	// The cleanup script is the user's own: judge again what it left.
	if (setupBegan) await git.assertWorkspaceReclaimable(worktreePath);
	if (usesWorktree) await git.removeWorktree(project, leftover, { branchPolicy: "unique-kept" });
	else await git.reclaimStaleWorktreeDir(task.attachedRepo!, worktreePath);
}

async function prepareTask(
	project: Project,
	task: Task,
	effect: Extract<LifecycleEffect, { type: "prepareTask" }>,
	launchSource: LaunchSource,
	reportStage: (stage: PreparingStage) => Promise<void>,
): Promise<{ worktreePath: string; branchName: string | null }> {
	const launch: PreparationLaunch = effect.launch ?? {
		label: effect.isReopen ? "reopen" : "activation",
		agentId: task.agentId,
		configId: task.configId,
		existingBranch: task.existingBranch ?? undefined,
	};
	return withTaskPreparationRunId(task.id, launch.label, effect.runId, async () => {
		// The board/CLI move path reaches here without an RPC-side check; refuse
		// before a worktree exists. A reopen keeps its retry pane (it may hold work).
		// A harness task gets its folder but never a terminal agent: nothing to check or launch.
		const harness = isDev3Variant(task);
		if (effect.afterCut) {
			await clearCutOffStart(project, task, effect.afterCut.setupBegan).catch((error) => {
				if (error instanceof Error) error.message = `dev3 closed while this task was being prepared, and could not go on: ${error.message}`;
				throw error;
			});
		}
		// Started or reopened: messages queued for it may go out again (a teardown held them).
		if (harness) reopenHarnessTask(task.id);
		for (const chat of task.harnessChats ?? []) reopenHarnessTask(harnessConversationKey(task.id, chat.id));
		if (!effect.isReopen && !harness) {
			await preparationStep(task, effect.runId, "resolving-config", "checkAgentInstalled", () => (
				assertLaunchAgentsInstalled([{ agentId: launch.agentId, configId: launch.configId }])
			));
		}
		// Operations tasks and git projects with the workflow off run in a folder, not a fresh worktree.
		const workDir = folderWorkDir(project, task);
		if (workDir) {
			const opsWorktree = project.kind === "virtual" && isOpsWorktreeTask(task)
				? await preparationStep(task, effect.runId, "creating-worktree", "createOpsWorktree", () => (
					git.createOpsWorktree(task.attachedRepo!, task, workDir, task.baseBranch, {
						filterRulesAt: (commit) => repoConfig.worktreeFilterRules(rootProjectFor(project, task), commit),
					})
				))
				: null;
			if (!opsWorktree) {
				await preparationStep(task, effect.runId, "creating-worktree", "createOpsWorkDir", () => (
					mkdir(workDir, { recursive: true })
				));
			}
			const launchProject = await preparationStep(task, effect.runId, "resolving-config", "resolveLaunchProject", () => (
				resolveLaunchProject(project, task, workDir)
			));
			if (opsWorktree) {
				await preparationStep(task, effect.runId, "cloning-shared-paths", "runCowClones", () => (
					runCowClones(launchProject, task, workDir, task.attachedRepo!)
				));
			}
			if (harness) await preparationStep(task, effect.runId, "running-setup", "runDev3Setup", () => (
				runDev3Setup(project, launchProject, task, workDir, effect.runId, opsWorktree?.branchName)
			));
			if (!harness) await preparationStep(task, effect.runId, "launching-pty", "launchTaskPty", async () => {
				const extraOpts = { ...(!effect.isReopen ? { launchSource } : {}), ...(opsWorktree ? { branchName: opsWorktree.branchName } : {}), onAgentStarted: agentStarted(task, effect, workDir, opsWorktree?.branchName ?? null) };
				if (effect.isReopen) {
					await launchReopenedPty(project, launchProject, task, workDir, launch, extraOpts);
					return;
				}
				await launchTaskPty(launchProject, taskWithLaunchDescription(task), workDir, launch.agentId, launch.configId, true, false, extraOpts);
			});
			return { worktreePath: workDir, branchName: opsWorktree?.branchName ?? null };
		}

		const resolvedProject = await preparationStep(
			task,
			effect.runId,
			"resolving-config",
			"resolveProjectConfig",
			() => repoConfig.resolveProjectConfig(project),
		);
		const createOptions: git.CreateWorktreeOptions = {
			terminalAlive: () => taskTerminalAlive(task),
			filterRulesAt: (commit) => repoConfig.worktreeFilterRules(resolvedProject, commit, { foreignCode: task.foreignCode }),
		};
		const worktree = await preparationStep(
			task,
			effect.runId,
			"creating-worktree",
			"createWorktree",
			() => launch.label === "variant" || launch.label === "attempt"
				? git.createWorktree(resolvedProject, task, launch.existingBranch ?? undefined, launch.variantBranchName, createOptions)
				: git.createWorktree(resolvedProject, task, launch.existingBranch ?? undefined, undefined, createOptions),
		);
		if (worktree.variantBranchesKept) await noteFreshVariantBranch(project, task, worktree.variantBranchesKept);
		markRecoveredLaunch(task.id, worktree.adopted === true);
		const resolved = await preparationStep(
			task,
			effect.runId,
			"resolving-config",
			"resolveOperationalProjectConfig",
			() => resolveOperationalProjectConfig(resolvedProject, worktree.worktreePath, { foreignCode: task.foreignCode }),
		);
		// A folder taken back from an earlier run already had its clones, and a clone replaces its paths.
		if (!worktree.adopted) await preparationStep(
			task,
			effect.runId,
			"cloning-shared-paths",
			"runCowClones",
			() => runCowClones(resolved, task, worktree.worktreePath),
		);
		if (harness && !worktree.adopted) await preparationStep(task, effect.runId, "running-setup", "runDev3Setup", () => (
			runDev3Setup(project, resolved, task, worktree.worktreePath, effect.runId, worktree.branchName)
		));
		if (!harness) await preparationStep(
			task,
			effect.runId,
			"launching-pty",
			"launchTaskPty",
			async () => {
				const extraOpts = { ...(!effect.isReopen ? { launchSource } : {}), branchName: worktree.branchName, onAgentStarted: agentStarted(task, effect, worktree.worktreePath, worktree.branchName) };
				// A taken-back folder runs no setup: it could overwrite the kept work.
				if (effect.isReopen) {
					await launchReopenedPty(project, worktree.adopted ? { ...resolved, setupScript: "" } : resolved, task, worktree.worktreePath, launch, extraOpts);
					return;
				}
				// Nor does it get the assignment again: the agent is told to wait for the user.
				if (worktree.adopted) {
					await launchTaskPty(resolved, { ...task, description: RECOVERED_LAUNCH_NOTE }, worktree.worktreePath, launch.agentId, launch.configId, false, false, extraOpts);
					return;
				}
				await launchTaskPty(resolved, taskWithLaunchDescription(task), worktree.worktreePath, launch.agentId, launch.configId, true, false, extraOpts);
			},
		);
		return { worktreePath: worktree.worktreePath, branchName: worktree.branchName };
	}, reportStage);
}

type CleanupTransition = {
	fromStatus: TaskStatus;
	toStatus: TaskStatus | "deleted";
};

function buildCleanupScriptEnv(
	task: Task,
	project: Project,
	transition: CleanupTransition,
): Record<string, string> {
	return {
		TERM: "xterm-256color",
		HOME: process.env.HOME || "/",
		...buildTaskLifecycleEnv(project, task, task.worktreePath || ""),
		DEV3_TASK_STATUS: transition.toStatus,
		DEV3_TASK_FROM_STATUS: transition.fromStatus,
		DEV3_TASK_TO_STATUS: transition.toStatus,
	};
}

/**
 * A cleanup script sits in the middle of the teardown effect chain, before
 * worktree removal and the terminal status write. Its attached tmux client has
 * been observed staying alive forever after its session was already gone, which
 * stranded the task in `tearing-down` with a permanently greyed-out card and
 * leaked the worktree (issue #1251, decision 205). Nothing about a cleanup
 * script may block teardown, so the wait is bounded twice: an orphaned client
 * (session gone, client alive) is killed within seconds, and even a script that
 * is genuinely still running gives up at the hard cap.
 */
export const CLEANUP_SESSION_POLL_MS = 5_000;
/** Consecutive missing-session polls before the client is declared orphaned. */
const CLEANUP_ORPHAN_POLLS = 2;

type CleanupProcess = { exited: Promise<number>; kill: (signal?: number) => void };

async function abandonCleanupSession(
	proc: CleanupProcess,
	socket: string,
	sessionName: string,
	reason: "orphaned-client" | "hard-timeout",
	fields: Record<string, unknown>,
): Promise<void> {
	log.warn("Cleanup script abandoned — continuing teardown without it", { ...fields, reason });
	try {
		await tmux.killSession(sessionName, { socket, bestEffort: true });
	} catch {
		// Killing the session is best-effort; teardown continues either way.
	}
	try {
		proc.kill(9);
	} catch {
		// The client may have exited between the last poll and the kill.
	}
}

/** An unreadable socket is inconclusive, not proof of death — only the hard cap acts on it. */
async function cleanupSessionAlive(socket: string, sessionName: string): Promise<boolean> {
	try {
		return await tmux.hasSession(sessionName, { socket });
	} catch {
		return true;
	}
}

type CleanupSessionResult =
	| { kind: "exited"; clientExitCode: number; elapsedMs: number }
	| { kind: "abandoned"; reason: "orphaned-client" | "hard-timeout" };

async function awaitCleanupSession(
	proc: CleanupProcess,
	socket: string,
	sessionName: string,
	taskId: string,
): Promise<CleanupSessionResult> {
	const startedAt = Date.now();
	const fields = { taskId, session: sessionName };
	let missingSessionPolls = 0;
	for (;;) {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const settled = await Promise.race([
			proc.exited.then((exitCode) => ({ exitCode })),
			new Promise<null>((resolve) => {
				timer = setTimeout(() => resolve(null), CLEANUP_SESSION_POLL_MS);
			}),
		]);
		clearTimeout(timer);
		const elapsedMs = Date.now() - startedAt;
		if (settled) return { kind: "exited", clientExitCode: settled.exitCode, elapsedMs };
		if (elapsedMs >= CLEANUP_SCRIPT_HARD_TIMEOUT_MS) {
			await abandonCleanupSession(proc, socket, sessionName, "hard-timeout", { ...fields, elapsedMs });
			return { kind: "abandoned", reason: "hard-timeout" };
		}
		missingSessionPolls = (await cleanupSessionAlive(socket, sessionName)) ? 0 : missingSessionPolls + 1;
		if (missingSessionPolls >= CLEANUP_ORPHAN_POLLS) {
			await abandonCleanupSession(proc, socket, sessionName, "orphaned-client", { ...fields, elapsedMs });
			return { kind: "abandoned", reason: "orphaned-client" };
		}
	}
}

/**
 * Best-effort: the teardown goes on whatever happens here. The toast carries the
 * news, the note keeps it once the toast is gone (no note when the task is deleted).
 */
async function surfaceCleanupFailure(
	task: Task,
	project: Project,
	transition: CleanupTransition,
	outcome: Exclude<CleanupOutcome, { kind: "ok" }>,
	logTail: string,
	logPath?: string,
): Promise<void> {
	const fields = { taskId: task.id.slice(0, 8) };
	try {
		pushCliToast({
			// A deleted task has nothing to open: no click target, no overflow bell for it.
			taskId: transition.toStatus === "deleted" ? null : task.id,
			projectId: project.id,
			...cleanupToastContent(outcome, transition.toStatus !== "deleted"),
			// Reset and preparation failure run cleanup before status or runtime is saved.
			...(transition.toStatus === "deleted" ? {} : { openAsCard: true as const }),
			level: "error",
			taskSeq: task.seq,
			taskTitle: getTaskTitle(task),
			projectName: project.name,
		});
	} catch (error) {
		log.warn("Could not toast the cleanup-script failure", { ...fields, error: String(error) });
	}
	if (transition.toStatus === "deleted") return;
	try {
		const [{ addNote }, { boardPorts }, { AGENT_ACTOR }] = await Promise.all([
			import("../board-operations/task-notes"),
			import("../board-operations/runtime"),
			import("../board-operations/types"),
		]);
		await addNote({ ...boardPorts, push: () => {} }, project, task.id, cleanupNoteContent(outcome, logTail, logPath), AGENT_ACTOR);
	} catch (error) {
		log.warn("Could not record the cleanup-script failure note", { ...fields, error: String(error) });
	}
}

export async function runCleanupScript(
	task: Task,
	project: Project,
	transition: CleanupTransition,
): Promise<void> {
	if (!task.worktreePath || !existsSync(task.worktreePath)) return;
	// With the git workflow off the task ran in the user's own folder, which a
	// cleanup script written for a throwaway worktree must never touch.
	if (project.kind !== "virtual" && !taskUsesWorktree(project, task)) return;
	// Only a worktree-mode task runs the repo's cleanup script (its setup ran). Any other Operations task
	// may sit in the user's own checkout, where the repo's teardown is not ours to run.
	const rootProject = rootProjectFor(project, task);
	const resolved = project.kind === "virtual" && !isOpsWorktreeTask(task)
		? project
		: await resolveOperationalProjectConfig(rootProject, task.worktreePath, { foreignCode: task.foreignCode });
	const configuredScript = resolved.cleanupScript?.trim();
	const script = configuredScript || 'echo "Task finished"';
	const dialect = launchDialect();
	const cleanupEnv = {
		...(resolved.env ?? {}),
		...buildCleanupScriptEnv(task, rootProject, transition),
	};
	const taskId = task.id.slice(0, 8);
	// A dev3 task has no pane and must never start a tmux server (own-harness D5): its cleanup runs headless,
	// into a log in the task's folder that outlives the worktree. The tmux run's files are temporary.
	const headless = isDev3Variant(task) ? headlessScriptFiles(task.id, git.taskDir(project, task), "cleanup") : null;
	const files = cleanupScriptFiles(task.id);
	const outcome = headless
		? await runHeadlessCleanup(task, task.worktreePath, script, headless, cleanupEnv)
		: await runCleanupInTmux(task, task.worktreePath, script, files, cleanupEnv, dialect);
	// With no script configured the user asked for nothing, so a hiccup is only logged.
	if (outcome.kind !== "ok" && !configuredScript) log.warn("Default cleanup run did not succeed", { taskId, outcome: outcome.kind });
	else if (outcome.kind !== "ok") await surfaceCleanupFailure(task, project, transition, outcome, await readCleanupLogTail(headless ?? files), headless?.log);
	if (!headless) removeCleanupRunFiles(files);
}

async function runHeadlessCleanup(task: Task, cwd: string, script: string, files: HeadlessScriptFiles, env: Record<string, string>): Promise<CleanupOutcome> {
	log.info("Running cleanup script headless", { taskId: task.id.slice(0, 8) });
	const outcome = await runHeadlessScript({ files, script, cwd, env, timeoutMs: CLEANUP_SCRIPT_HARD_TIMEOUT_MS });
	log.info("Headless cleanup script finished", { taskId: task.id.slice(0, 8), outcome: outcome.kind });
	return outcome;
}

async function runCleanupInTmux(
	task: Task,
	cwd: string,
	script: string,
	files: CleanupScriptFiles,
	cleanupEnv: Record<string, string>,
	dialect: ReturnType<typeof launchDialect>,
): Promise<CleanupOutcome> {
	// The cleanup script is shown in a throwaway tmux session — POSIX-only.
	assertPosixLaunchDialect("the cleanup-script tmux session");
	const shellPath = getUserShell();
	const socket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
	const sessionName = cleanupSessionName(task.id);
	const taskId = task.id.slice(0, 8);
	log.info("Running cleanup script", { taskId, session: sessionName });
	let outcome: CleanupOutcome;
	try {
		removeCleanupRunFiles(files, ["status", "log"]);
		createPrivateRunOutputFiles(files);
		await Promise.all([
			writeLaunchScript(files.body, `${[...dialect.header(), script].join("\n")}\n`, { private: true }),
			writeLaunchScript(files.wrapper, buildCleanupWrapper(files, buildScriptRunnerCommand(files.body, { shellPath })), { private: true }),
		]);
		const proc = tmux.spawnAttachedSession({
			socket,
			configFile: activeTmuxConfigPath(),
			sessionName,
			cwd,
			envFlags: cleanupEnv,
			command: buildGeneratedScriptRunnerCommand(files.wrapper),
			// Session env only via `-e`: a client env would become the global env of
			// a server this cleanup session happens to start.
			terminal: { cols: 220, rows: 50, data: () => {} },
		});
		const settled = await awaitCleanupSession(proc, socket, sessionName, taskId);
		// The script may have finished before a wedged client was abandoned.
		const exitCode = await readCleanupExitCode(files);
		log.info(settled.kind === "exited" ? "Cleanup script finished" : "Cleanup script abandoned", {
			taskId,
			session: sessionName,
			exitCode,
			...(settled.kind === "exited"
				? { clientExitCode: settled.clientExitCode, elapsedMs: settled.elapsedMs }
				: { reason: settled.reason }),
		});
		outcome = exitCode === 0
			? { kind: "ok" }
			: exitCode !== null
				? { kind: "failed", exitCode }
				: settled.kind === "abandoned"
					? { kind: "unfinished", reason: settled.reason === "hard-timeout" ? "timed-out" : "session-gone" }
					: { kind: "unfinished", reason: "no-status", detail: `tmux client exit ${settled.clientExitCode}` };
	} catch (error) {
		log.warn("Cleanup script could not start", { taskId, session: sessionName, error: String(error) });
		outcome = { kind: "unfinished", reason: "could-not-start", detail: error instanceof Error ? error.message : String(error) };
	}
	return outcome;
}

export async function captureCompletedDiffStats(
	project: Project,
	task: Task,
): Promise<CompletedDiffStats | undefined> {
	const opsWorktree = isOpsWorktreeTask(task);
	if ((!taskUsesWorktree(project, task) && !opsWorktree) || !task.worktreePath) return undefined;
	const baseBranch = task.baseBranch || project.defaultBaseBranch || "main";
	try {
		const ref = opsWorktree
			? await git.resolveReadOnlyCompareRef(task.attachedRepo!, baseBranch)
			: await git.resolveCompareRef(project.path, baseBranch);
		let stats = await git.getBranchDiffStats(task.worktreePath, ref);
		if (ref !== baseBranch && stats.files === 0 && stats.insertions === 0 && stats.deletions === 0) {
			const local = await git.getBranchDiffStats(task.worktreePath, baseBranch);
			if (local.files > 0 || local.insertions > 0 || local.deletions > 0) stats = local;
		}
		return { ...stats, capturedAt: new Date().toISOString() };
	} catch (error) {
		log.warn("captureCompletedDiffStats failed (best-effort)", {
			taskId: task.id.slice(0, 8),
			error: String(error),
		});
		return undefined;
	}
}

// Batch ids that already chimed, with when. A bulk approval answers every row
// at once, so N completions would otherwise play N chimes back to back. Kept
// past the CLI's 10-minute approval wait, then forgotten.
const chimedSoundBatches = new Map<string, number>();
const SOUND_BATCH_TTL_MS = 15 * 60_000;

function firstChimeOfBatch(batchId: string): boolean {
	const now = Date.now();
	for (const [id, at] of chimedSoundBatches) {
		if (now - at > SOUND_BATCH_TTL_MS) chimedSoundBatches.delete(id);
	}
	if (chimedSoundBatches.has(batchId)) return false;
	chimedSoundBatches.set(batchId, now);
	return true;
}

export function emitTaskSound(status: TaskSoundStatus, taskId: string, batchId?: string): void {
	if (!isTaskSoundEnabled(loadSettingsSync(), status)) return;
	if (batchId && !firstChimeOfBatch(batchId)) return;
	const payload: BunMessagePayload<"taskSound"> = { status, taskId };
	getPushMessage()?.("taskSound", payload);
}

async function columnAgentConfig(
	project: Project,
	task: Task,
	column: LifecycleColumn,
	providedCustomColumn?: CustomColumn,
): Promise<{ config: ColumnAgentConfig; paneTitle: string; onExitCommand?: string } | null> {
	if (!task.worktreePath) return null;
	if (column.status === "review-by-ai" && column.customColumnId === null) {
		// Project Settings saves this into the main checkout's .dev3 files, so a
		// worktree-only read would launch a stale config (#1940).
		const resolved = await resolveOperationalProjectConfig(rootProjectFor(project, task), task.worktreePath, { foreignCode: task.foreignCode });
		if (resolved.builtinColumnAgents && !resolved.builtinColumnAgents["review-by-ai"]) return null;
		const configured = resolved.builtinColumnAgents?.["review-by-ai"];
		return {
			config: {
				agentId: configured?.agentId || DEFAULT_REVIEW_AGENT_ID,
				configId: configured?.configId || defaultReviewConfigId(await getAllAgents()),
				prompt: configured?.prompt || DEFAULT_REVIEW_PROMPT,
			},
			paneTitle: "AI Review",
			onExitCommand: `${DEV3_HOME}/bin/dev3 task move ${task.id} --status review-by-user --if-status review-by-ai`,
		};
	}
	if (!column.customColumnId) return null;
	const customColumn = providedCustomColumn
		?? project.customColumns?.find((candidate) => candidate.id === column.customColumnId);
	if (!customColumn?.agentConfig) return null;
	return {
		config: customColumn.agentConfig,
		paneTitle: customColumn.name,
	};
}

export async function launchLifecycleColumnAgent(
	project: Project,
	task: Task,
	column: LifecycleColumn,
	customColumn?: CustomColumn,
): Promise<Extract<LifecycleEvent, { type: "columnAgentFailed" }> | null> {
	// A harness task has no terminal to run a column agent in (review 2565 W1); its own turns move its card.
	if (isDev3Variant(task)) return null;
	const identity = columnAgentIdentity(project, column, customColumn);
	try {
		const configured = await columnAgentConfig(project, task, column, customColumn);
		if (!configured) return null;
		await launchColumnAgent(project, task, configured.config, {
			paneTitle: configured.paneTitle,
			onExitCommand: configured.onExitCommand,
		});
		return null;
	} catch (error) {
		return {
			type: "columnAgentFailed",
			column: identity,
			// The diagnostic half: whatever the thrower wrote, minus the "Error: " that
			// String() would prepend. Never parsed — only ever shown.
			error: error instanceof Error ? error.message : String(error),
			// The explainable half. A recognised failure travels as a code so the UI can
			// say it in the user's language instead of matching on English.
			reason: columnAgentFailureReason(error),
		};
	}
}

/**
 * Which column the agent belonged to, in a shape the UI can name in the user's
 * language: a built-in column as its status, a custom one as the name the user
 * typed for it.
 */
function columnAgentIdentity(
	project: Project,
	column: LifecycleColumn,
	customColumn?: CustomColumn,
): ColumnAgentIdentity {
	if (column.customColumnId === null) return { kind: "builtin", status: column.status };
	const name = customColumn?.name
		?? project.customColumns?.find((candidate) => candidate.id === column.customColumnId)?.name;
	return name ? { kind: "custom", name } : { kind: "builtin", status: column.status };
}

/**
 * The stable code for a failure the app knows how to explain, or `undefined` for
 * anything it can only report verbatim.
 */
function columnAgentFailureReason(error: unknown): ColumnAgentFailureReason | undefined {
	if (error instanceof AuxPaneUnavailableError && error.reason === "terminal-not-running") {
		return "terminal-not-running";
	}
	return undefined;
}

async function launchColumnAgentEffect(
	ctx: LifecycleExecutionContext,
	column: LifecycleColumn,
): Promise<LifecycleEffectOutcome> {
	const failure = await launchLifecycleColumnAgent(ctx.project, ctx.task, column);
	return failure ? { followUp: failure } : {};
}

export async function activateTask(
	project: Project,
	task: Task,
	opts?: { isReopen?: boolean },
): Promise<{ worktreePath: string; branchName: string | null }> {
	const runId = crypto.randomUUID();
	const { worktreePath, branchName } = await prepareTask(project, task, {
		type: "prepareTask",
		runId,
		origin: { status: task.status, customColumnId: task.customColumnId ?? null },
		target: { status: task.status, customColumnId: task.customColumnId ?? null },
		isReopen: opts?.isReopen === true,
		awaitCompletion: true,
		columnReserved: false,
		successPatch: "activation",
		launch: {
			label: "activation",
			agentId: task.agentId,
			configId: task.configId,
			existingBranch: task.existingBranch ?? undefined,
		},
		onError: "abort",
	}, "person", async () => {});
	return { worktreePath, branchName };
}

async function killPreparationProcesses(taskId: string): Promise<void> {
	const {
		pids,
		treePids,
		settled,
		trackedProcessesExited,
		reentrant,
	} = markTaskPreparationCancelled(taskId);
	for (const pid of pids) {
		// Exited since (an earlier kill in this loop took it): its pid may already belong to something else.
		if (!getTaskPreparationSnapshot(taskId)?.pids.includes(pid)) continue;
		// A tree too: an orphaned `git reset --hard` kept checking out into the folder the cleanup below judges and removes.
		if (treePids.includes(pid)) await killProcessTree(pid);
		else signalPids([pid], "SIGKILL");
	}
	let timeoutId: ReturnType<typeof setTimeout> | undefined;
	const exited = await Promise.race([
		(reentrant ? trackedProcessesExited : settled).then(() => true),
		new Promise<false>((resolve) => {
			timeoutId = setTimeout(() => resolve(false), PREPARATION_CANCELLATION_EXIT_GRACE_MS);
		}),
	]);
	if (timeoutId) clearTimeout(timeoutId);
	if (!exited) {
		log.warn("Preparation cancellation did not settle within exit grace period", {
			taskId: taskId.slice(0, 8),
			processCount: pids.length,
			exitWaitMs: PREPARATION_CANCELLATION_EXIT_GRACE_MS,
		});
	}
}

function preparationFailurePayload(ctx: LifecycleExecutionContext, effect: Extract<LifecycleEffect, { type: "push" }>) {
	const payload: BunMessagePayload<"taskPreparationFailed"> = {
		taskId: ctx.task.id,
		projectId: ctx.project.id,
		taskTitle: getTaskTitle(ctx.task),
		error: effect.message === "taskPreparationFailed"
			? effect.payload.error ?? "Task preparation failed"
			: "Task preparation failed",
		...(effect.message === "taskPreparationFailed" && effect.payload.reopenRefused ? { reopenRefused: true as const } : {}),
	};
	return payload;
}

function pushEffect(effect: Extract<LifecycleEffect, { type: "push" }>, ctx: LifecycleExecutionContext): void {
	const push = getPushMessage();
	if (!push) return;
	switch (effect.message) {
		case "taskUpdated": {
			const payload: BunMessagePayload<"taskUpdated"> = {
				projectId: ctx.project.id,
				task: effect.view === "shuttingDown" ? { ...ctx.task, shuttingDown: true } : ctx.task,
			};
			push("taskUpdated", payload);
			return;
		}
		case "taskRemoved":
			push("taskRemoved", { projectId: ctx.project.id, taskId: ctx.task.id });
			return;
		case "taskPreparationFailed":
			push("taskPreparationFailed", preparationFailurePayload(ctx, effect));
			return;
		case "branchMerged": {
			const { finding, noticeOnly, shouldNotify } = effect.payload;
			// Checked here, synchronously before the push: the prompt is already saved
			// unanswered, so the agent's decline can answer it and a restart re-offers it.
			if (!noticeOnly && completionAskAbsorbsMergeOffer(ctx.sourceTask.id)) return;
			const payload: BunMessagePayload<"branchMerged"> = {
				taskId: ctx.sourceTask.id,
				projectId: ctx.project.id,
				taskTitle: ctx.sourceTask.customTitle || ctx.sourceTask.title,
				branchName: finding.label ?? finding.branchName,
				fingerprint: finding.fingerprint,
				subject: buildTaskDialogSubject(ctx.sourceTask, ctx.project),
				...(noticeOnly ? { shouldPrompt: false, shouldNotify } : {}),
			};
			pushBranchMerged(payload);
			return;
		}
		case "taskPrStatus":
			push("taskPrStatus", effect.payload);
			return;
		case "columnAgentFailed": {
			const failure = effect.payload;
			const payload: BunMessagePayload<"columnAgentFailed"> = {
				taskId: ctx.task.id,
				projectId: ctx.project.id,
				column: failure.column,
				error: failure.error,
				movedTo: failure.movedTo,
				reason: failure.reason,
			};
			push("columnAgentFailed", payload);
			return;
		}
		case "mergePromptResolved": {
			dropQueuedBranchMerged(ctx.task.id);
			const resolution = effect.payload;
			const payload: BunMessagePayload<"mergePromptResolved"> = {
				taskId: ctx.task.id,
				projectId: ctx.project.id,
				fingerprint: resolution.fingerprint,
			};
			push("mergePromptResolved", payload);
			return;
		}
		default:
			return;
	}
}

/** A re-read of unchanged PR state is not saved until the saved one ages past {@link PR_STATUS_CACHE_REFRESH_MS}. */
function prStatusUnchanged(task: Task, payload: { prNumber?: number; prUrl?: string | null; cache?: Task["prStatusCache"] }): boolean {
	if (payload.prNumber !== undefined && payload.prNumber !== task.prNumber) return false;
	if (payload.prUrl !== undefined && payload.prUrl !== task.prUrl) return false;
	if (payload.cache === undefined) return true;
	const saved = task.prStatusCache;
	if (!payload.cache || !saved) return payload.cache === saved;
	const savedAge = Date.parse(payload.cache.cachedAt) - Date.parse(saved.cachedAt);
	if (!(savedAge < PR_STATUS_CACHE_REFRESH_MS)) return false;
	const { cachedAt: _fresh, ...fresh } = payload.cache;
	return samePrStatus(fresh, saved);
}

/** A harness task woken from hibernation takes messages again, and sends what its teardown left queued. */
function liftHarnessHoldOnWake(task: Task, patch: Partial<Task> | undefined): void {
	if (patch?.hibernated !== false) return;
	if (isDev3Variant(task)) wakeHarnessTask({ projectId: task.projectId, taskId: task.id });
	for (const chat of task.harnessChats ?? []) wakeHarnessTask({ projectId: task.projectId, taskId: harnessConversationKey(task.id, chat.id) });
}

export async function executeLifecycleEffect(
	effect: LifecycleEffect,
	ctx: LifecycleExecutionContext,
): Promise<LifecycleEffectOutcome> {
	switch (effect.type) {
		case "reject":
			throw new Error(effect.message);
		case "refuseMovedAgent":
			await assertNoMovedAgentPane(ctx.sourceTask);
			return {};
		case "reserveMergePrompt":
			ctx.hooks.reserveMergePrompt(ctx.task.id, effect.fingerprint, effect.reservedAt);
			return {};
		case "setPrPromoted":
			ctx.hooks.setPrPromoted(ctx.task.id, effect.promoted);
			return {};
		case "setPrSignalKey":
			ctx.hooks.setPrSignalKey(ctx.task.id, effect.signalKey);
			return {};
		case "clearMergeThrottle":
			ctx.hooks.clearMergeThrottle(ctx.task.id);
			return {};
		case "clearTaskRuntime":
			cleanupTaskTmuxState(ctx.task.id);
			ctx.hooks.clearTaskRuntime(ctx.task.id);
			return {};
		case "cancelPreparationProcesses":
			await killPreparationProcesses(ctx.task.id);
			return {};
		case "releasePorts":
			await portPool.releasePorts(ctx.task.id);
			// A dev3 task's turns reuse the ports they were given: started again, it must ask anew.
			forgetDev3TaskEnv(ctx.task.id);
			return {};
		case "sendEvent":
			return { followUp: effect.event };
		case "persistRuntime":
			if (effect.column || effect.taskPatch) {
				const updates: Partial<Task> = {
					...effect.taskPatch,
					...preparationRuntimeUpdates(effect.runtime),
					...(effect.start && effect.runtime.phase === "preparing" ? recordStart({ ...ctx.task, ...effect.taskPatch }, effect.runtime.runId, effect.start) : {}),
					...(effect.column ? {
						status: effect.column.status,
						customColumnId: effect.column.customColumnId,
					} : {}),
				};
				const previous = ctx.task;
				const persisted = effect.expectedColumn
					? await data.updateTask(ctx.project, ctx.task.id, updates, { ifStatus: effect.expectedColumn.status })
					: await data.updateTask(ctx.project, ctx.task.id, updates);
				if (persisted.id !== previous.id) throw new Error(`Lifecycle reservation returned the wrong task: ${persisted.id}`);
				const persistedColumn = {
					status: persisted.status,
					customColumnId: persisted.customColumnId ?? null,
				};
				const reservationAccepted = !effect.column || (
					persistedColumn.status === effect.column.status
					&& persistedColumn.customColumnId === effect.column.customColumnId
				);
				if (!reservationAccepted) {
					ctx.task = persisted;
					ctx.stateTask = persisted;
					return { stop: true };
				}
				ctx.task = taskAfterPersistedUpdate(previous, persisted, updates);
				liftHarnessHoldOnWake(ctx.task, effect.taskPatch);
			} else {
				const updates = preparationRuntimeUpdates(effect.runtime);
				// Opening a teardown is a finished status's commit point: nothing after it can be called off.
				const stillWanted = effect.runtime.phase === "tearing-down" ? ctx.stillWanted : undefined;
				let calledOff = false;
				const persisted = stillWanted
					? await data.updateTask(ctx.project, ctx.task.id, updates, { stillWanted: (current) => !(calledOff = !stillWanted(current)) })
					: await data.updateTask(ctx.project, ctx.task.id, updates);
				if (calledOff) {
					ctx.task = persisted;
					ctx.stateTask = persisted;
					return { stop: true };
				}
				ctx.task = taskAfterPersistedUpdate(ctx.task, persisted, updates);
			}
			ctx.stateTask = ctx.task;
			return {};
		case "claimCutOffStart": {
			const { runtime, pending } = effect;
			if (runtime.phase !== "preparing") return { stop: true };
			let claimed = false;
			const { task } = await data.updateTaskWith(ctx.project, ctx.task.id, (current) => {
				claimed = isCutOffStart(current, pending.runId);
				return { updates: claimed ? { ...preparationRuntimeUpdates(runtime), ...takeOverStart(current, pending, runtime.runId) } : {}, result: null };
			});
			ctx.task = task;
			ctx.stateTask = task;
			if (claimed) log.info("Going on with a start that the end of dev3 cut off", { taskId: task.id.slice(0, 8), try: task.pendingStart?.tries });
			return claimed ? {} : { stop: true };
		}
		case "persistTaskPatch":
			{
				const persisted = await data.updateTask(ctx.project, ctx.task.id, effect.taskPatch);
				ctx.task = taskAfterPersistedUpdate(ctx.task, persisted, effect.taskPatch);
				liftHarnessHoldOnWake(ctx.task, effect.taskPatch);
			}
			ctx.stateTask = ctx.task;
			return {};
		case "prepareTask": {
			const preparationTask = effect.columnReserved ? ctx.task : ctx.sourceTask;
			// A restart or a quit "when done" waits for it.
			const lease = restartGate.hold(startWorkKey(ctx.project.id, ctx.task.id));
			const work = async (): Promise<LifecycleEvent> => {
				const prepared = await prepareTask(ctx.project, preparationTask, effect, ctx.task.pendingStart?.launchSource ?? "person", async (stage) => {
					const stageEvent: LifecycleEvent = {
						type: "preparationStageChanged",
						runId: effect.runId,
						stage,
					};
					if (effect.awaitCompletion) {
						const stagedTask = await ctx.hooks.processInline(
							ctx.project.id,
							ctx.task.id,
							stageEvent,
							ctx.stateTask,
						);
						ctx.task = stagedTask;
						ctx.stateTask = stagedTask;
					} else {
						await ctx.hooks.dispatchFollowUp(ctx.project.id, ctx.task.id, stageEvent, ctx.stateTask)
							.then((stagedTask) => {
								ctx.task = stagedTask;
								ctx.stateTask = stagedTask;
							})
							.catch((error) => {
								log.warn("Preparation stage dispatch failed", { taskId: ctx.task.id.slice(0, 8), error: String(error) });
							});
					}
				});
				return preparationSucceededEvent(effect, prepared.worktreePath, prepared.branchName);
			};
			if (effect.awaitCompletion) {
				try {
					return { followUp: await work().finally(() => lease.release()) };
				} catch (error) {
					const persistedRuntime = ctx.stateTask?.runtimeState;
					if (
						persistedRuntime
						&& (persistedRuntime.runtime !== "preparing" || persistedRuntime.runId !== effect.runId)
					) {
						return { stop: true };
					}
					throw error;
				}
			}
			ctx.hooks.runDetached(
				work()
					.then(
						(event) => ctx.hooks.dispatchFollowUp(ctx.project.id, ctx.task.id, event, ctx.stateTask),
						(error) => ctx.hooks.dispatchFollowUp(ctx.project.id, ctx.task.id, {
							type: "preparationFailed",
							runId: effect.runId,
							error: error instanceof Error ? error.message : String(error),
							origin: effect.origin,
							target: effect.target,
							...reclaimRefusalFlags(error),
						}, ctx.stateTask),
					)
					.catch((error) => {
						log.error("Detached preparation follow-up failed", { taskId: ctx.task.id.slice(0, 8), error: String(error) });
					})
					.finally(() => lease.release()),
			);
			return {};
		}
		case "gracefulAgentExit":
			// While tmux still tells a closed agent pane from an open one: a wake or reopen starts what stays saved.
			await forgetClosedAgentPanes(ctx.sourceTask.id);
			// Buys the agent its own exit hooks before the kill below; bounded, and it
			// catches its own failures — a timeout, an unreadable process table or a
			// refused send is logged as an outcome and teardown proceeds regardless.
			await requestGracefulAgentExit(ctx.sourceTask);
			return {};
		case "destroyTaskPty":
			// Whatever a launch still has in flight must not write onto, or into, what replaces this terminal.
			invalidateTaskLaunches(ctx.sourceTask.id);
			forgetLaunchedRun(ctx.sourceTask.id);
			// A harness turn writes into the worktree from its worker: it ends before anything below removes it.
			if (isDev3Variant(ctx.sourceTask)) await stopHarnessTaskTurn(ctx.sourceTask.id);
			if (ctx.sourceTask.harnessChats?.length) {
				const { cancelChatHandoff } = await import("../rpc-handlers/harness-chats");
				await Promise.all(ctx.sourceTask.harnessChats.map((chat) => {
					const key = harnessConversationKey(ctx.sourceTask.id, chat.id);
					cancelChatHandoff(key);
					return stopHarnessTaskTurn(key);
				}));
			}
			// Routed by the task's own backend identity, not by whatever happens to be
			// in memory: teardown must stop the tree this task actually owns and touch
			// no session — of either backend — belonging to anything else.
			if (openTerminalBackend(ctx.sourceTask) === "native") {
				// Awaited on purpose, and the failure propagates: the effects that follow
				// (cleanup script, diff capture, worktree removal) must never run while
				// this task's host tree is still alive.
				await pty.destroyNativeTaskSession(ctx.sourceTask.id);
				if (ctx.sourceTask.userTerminal) await forgetEndedDev3Terminal(ctx.sourceTask.id);
				await stopOpenCodeServers(ctx.sourceTask.id);
				return {};
			}
			try {
				pty.destroySession(ctx.sourceTask.id, ctx.sourceTask.tmuxSocket ?? undefined);
			} catch (error) {
				// The legacy path is fire-and-forget by design; the abort policy on this
				// effect exists for the native tree only.
				log.warn("tmux PTY teardown failed (best-effort)", {
					taskId: ctx.sourceTask.id.slice(0, 8),
					error: String(error),
				});
			}
			await stopOpenCodeServers(ctx.sourceTask.id);
			return {};
		case "killDevServer":
			// Both backends host a dev server (tmux: a nested session, native: an
			// auxiliary pane), and killDevServerSession picks the right one. Skipping
			// native here used to leak the whole dev-server process tree on teardown.
			await killDevServerSession(
				ctx.sourceTask,
				ctx.sourceTask.tmuxSocket ?? DEFAULT_TMUX_SOCKET,
				ctx.sourceTask.worktreePath,
			);
			// A dev3 task's scripts run headless beside its dev servers, in the worktree about to go.
			if (isDev3Variant(ctx.sourceTask)) await stopAllDev3Runs(git.taskDir(ctx.project, ctx.sourceTask));
			return {};
		case "judgeFailureWorkspace": {
			const worktreePath = ctx.sourceTask.worktreePath ?? derivedPreparationPath(ctx.project, ctx.sourceTask);
			try {
				await git.assertWorkspaceReclaimable(worktreePath);
			} catch (error) {
				// Fail closed: whatever went wrong, a folder we could not clear stays.
				ctx.failureWorkspaceKept = error instanceof Error && error.name === "WorkspaceReclaimRefusedError"
					? error.message
					: `The task folder ${worktreePath} was kept: it could not be checked (${error instanceof Error ? error.message : String(error)}).`;
				log.warn("Preparation failed; keeping the task folder it would have removed", { taskId: ctx.task.id.slice(0, 8), worktreePath });
			}
			return {};
		}
		case "runCleanupScript":
			if (ctx.failureWorkspaceKept) return {};
			await runCleanupScript(effect.allowDerivedPath && !ctx.sourceTask.worktreePath
				? { ...ctx.sourceTask, worktreePath: derivedPreparationPath(ctx.project, ctx.sourceTask) }
				: ctx.sourceTask, ctx.project, {
				fromStatus: ctx.sourceTask.status,
				toStatus: effect.toStatus,
			});
			return {};
		case "captureCompletedDiffStats":
			ctx.completedDiffStats = await captureCompletedDiffStats(
				ctx.project,
				effect.allowDerivedPath && !ctx.sourceTask.worktreePath
					? { ...ctx.sourceTask, worktreePath: derivedPreparationPath(ctx.project, ctx.sourceTask) }
					: ctx.sourceTask,
			);
			return {};
		case "dumpTaskConversations":
			// Best-effort by design (no abort policy): the archive is a nice-to-have,
			// a completion is not blocked by it. Claude's own transcripts are pruned
			// on a retention window (~30 days) and dev3 nulls the worktree path a
			// completed task was keyed on, so this is the last moment the conversation
			// can be captured at all.
			await dumpTerminalTaskConversations(
				ctx.project,
				ctx.sourceTask,
				effect.allowDerivedPath === true ? derivedPreparationPath(ctx.project, ctx.sourceTask) : null,
			);
			return {};
		case "reapWorktreeProcesses":
			if (ctx.failureWorkspaceKept) return {};
			// Best-effort on purpose (no "abort" policy): a stubborn foreign process
			// must not block a completion. Survivors are logged by the reaper.
			await reapWorktreeProcesses(
				taskOwnedFolder(
					ctx.project,
					ctx.sourceTask,
					ctx.sourceTask.worktreePath
						?? (effect.allowDerivedPath ? derivedPreparationPath(ctx.project, ctx.sourceTask) : null),
				),
				ctx.sourceTask.id.slice(0, 8),
			);
			return {};
		case "removeWorktree": {
			if (ctx.failureWorkspaceKept) return {};
			const worktreePath = effect.allowDerivedPath && !ctx.sourceTask.worktreePath
				? derivedPreparationPath(ctx.project, ctx.sourceTask)
				: ctx.sourceTask.worktreePath;
			const target = worktreePath ? { ...ctx.sourceTask, worktreePath } : ctx.sourceTask;
			if (effect.failureCleanup || keepsUniqueBranch(ctx.project)) await git.removeWorktree(ctx.project, target, { branchPolicy: "unique-kept" });
			else await git.removeWorktree(ctx.project, target);
			await forgetWorktreeTrust(worktreePath);
			return {};
		}
		case "removeTaskWorkspace":
			{
				const worktreePath = ctx.sourceTask.worktreePath
					?? (effect.allowDerivedPath ? derivedPreparationPath(ctx.project, ctx.sourceTask) : null);
				if (!taskUsesWorktree(ctx.project, ctx.sourceTask)) {
					// Only a managed Operations folder is ever deleted; a chosen folder or
					// the project folder itself belongs to the user.
					if (worktreePath?.startsWith(`${OPS_DIR}/`)) {
						// No recorded path: the dir may hold work from before a reset or a failed launch.
						const unrecorded = isOpsWorktreeTask(ctx.sourceTask) && !ctx.sourceTask.worktreePath;
						if (unrecorded && existsSync(`${worktreePath}/.git`) && await git.isWorktreeDirtyOrUnknown(worktreePath)) {
							log.warn("Kept a worktree with uncommitted or unreadable state and no recorded path", { taskId: ctx.sourceTask.id.slice(0, 8), worktreePath });
						} else {
							// A linked worktree the agent made inside the folder is removed through git first (it may be locked);
							// the prune below is the safety net.
							// Deleting takes the whole folder, so a repo that is the folder itself counts here.
							const attached = ctx.sourceTask.attachedRepo;
							const ownRepo = attached && (attached === worktreePath || isAttachedRepoInTaskFolder(ctx.sourceTask)) ? attached : null;
							// A symlink swapped in since the attach would send git to a worktree outside the folder.
							const realRepo = ownRepo ? git.resolvePathInsideOpsTaskFolder(ownRepo, worktreePath, OPS_DIR, "the attached repo removal", ownRepo === worktreePath) : null;
							const probe = realRepo ? await git.classifyLinkedWorktree(realRepo) : null;
							const mainRepo = probe?.kind === "linked" ? probe.mainRepo : null;
							if (mainRepo && realRepo) await git.removeLinkedWorktree(mainRepo, realRepo);
							// A swapped-in symlink on the folder or above it would make the recursive delete follow it out of the managed root.
							if (!existsSync(worktreePath) || git.resolvePathInsideOpsTaskFolder(worktreePath, worktreePath, OPS_DIR, "the task folder delete", true)) {
								await rm(worktreePath, { recursive: true, force: true });
							}
							if (isOpsWorktreeTask(ctx.sourceTask)) await git.pruneWorktrees(ctx.sourceTask.attachedRepo!);
							else if (mainRepo) await git.pruneWorktrees(mainRepo);
						}
					}
				} else {
					const target = worktreePath ? { ...ctx.sourceTask, worktreePath } : ctx.sourceTask;
					if (keepsUniqueBranch(ctx.project)) await git.removeWorktree(ctx.project, target, { branchPolicy: "unique-kept" });
					else await git.removeWorktree(ctx.project, target);
				}
				await forgetWorktreeTrust(worktreePath);
			}
			return {};
		case "removeAttachedWorktree": {
			// Best-effort (no "abort" policy): a stuck worktree must not block closing the task.
			const attached = ctx.sourceTask.attachedRepo;
			if (!attached || !isAttachedRepoInTaskFolder(ctx.sourceTask)) return {};
			// Gone already (a retry or a boot after an earlier removal): only the record is left to clear.
			if (!existsSync(attached)) {
				ctx.detachedAttachedRepo = attached;
				ctx.attachedRepoRemoved = true;
				return {};
			}
			// Only the repo the user's dialog checked is ever removed; a swapped-in one is kept.
			if (effect.approvedAttachedRepo !== attached) {
				log.warn("Kept the attached worktree: it is not the one the user approved", { taskId: ctx.sourceTask.id.slice(0, 8), attached, approved: effect.approvedAttachedRepo });
				return {};
			}
			// A symlink swapped in since the attach would send git to a worktree outside the folder: detach only.
			const real = git.resolvePathInsideOpsTaskFolder(attached, ctx.sourceTask.worktreePath!, OPS_DIR, "the attached repo removal");
			if (!real) {
				ctx.detachedAttachedRepo = attached;
				return {};
			}
			const probe = await git.classifyLinkedWorktree(real);
			if (probe.kind === "unknown") {
				// Never remove what git could not vouch for: it may hold unsaved work. The record stays attached.
				log.warn("Kept the attached worktree: git could not classify it", { taskId: ctx.sourceTask.id.slice(0, 8), attached, error: probe.error });
			} else if (probe.kind === "linked" && await git.removeLinkedWorktree(probe.mainRepo, real)) {
				ctx.detachedAttachedRepo = attached;
				ctx.attachedRepoRemoved = true;
			}
			return {};
		}
		case "resetWorktree": {
			const worktreePath = ctx.sourceTask.worktreePath;
			const outcome = await git.removeWorktree(ctx.project, ctx.sourceTask, {
				branchPolicy: "task-owned",
				beforeBranchDelete: (branch) => recordResetBranchNote(ctx, branch),
			});
			ctx.resetWorktreeRemoved = true;
			ctx.resetBranchOutcome = outcome;
			await forgetWorktreeTrust(worktreePath);
			return {};
		}
		case "persistResetTask": {
			const applied = await data.updateTaskWith(ctx.project, ctx.task.id, (current) => {
				const sameRun = current.status !== "completed"
					&& current.status !== "cancelled"
					&& taskResetConsentMatches(current, effect.consent);
				return sameRun
					? { updates: { ...resetTaskUpdates(), ...(ctx.detachedAttachedRepo && current.attachedRepo === ctx.detachedAttachedRepo ? { attachedRepo: null } : {}), codexScanFloorAt: new Date().toISOString() }, result: true }
					: { updates: {}, result: false };
			});
			if (!applied.result) {
				throw new Error(ctx.resetWorktreeRemoved
					? "the task changed elsewhere while it was being reset; its worktree is already removed — reset it again to finish"
					: ctx.attachedRepoRemoved
						? "the task changed elsewhere while it was being reset; its attached worktree is already removed — reset it again to finish"
						: "the task changed elsewhere while it was being reset; nothing was written");
			}
			ctx.task = applied.task;
			ctx.stateTask = ctx.task;
			// The run is over: no approval asked about it may land on the fresh card —
			// a late "complete" would otherwise mark it Completed.
			voidAgentRequestsForTask(ctx.task.id);
			dropQueuedBranchMerged(ctx.task.id);
			const outcome = ctx.resetBranchOutcome ?? { deleted: [], kept: [] };
			resetBranchOutcomes.set(ctx.task.id, outcome);
			const keptNote = keptBranchesNote(outcome);
			if (keptNote) {
				try {
					await addResetNote(ctx, keptNote);
				} catch (error) {
					log.warn("Could not record the kept-branch note", { taskId: ctx.task.id.slice(0, 8), error: String(error) });
				}
			}
			return {};
		}
		case "deleteTaskRecord":
			countUnanswered(ctx.project, ctx.sourceTask);
			await data.deleteTask(ctx.project, ctx.task.id);
			forgetUnsentText(ctx.task.id);
			voidAgentRequestsForTask(ctx.task.id);
			dropQueuedBranchMerged(ctx.task.id);
			return {};
		case "persistColumn": {
			let updates: Partial<Task>;
			switch (effect.patch) {
				case "custom":
					updates = { customColumnId: effect.column.customColumnId };
					break;
				case "activation":
					updates = {
						status: effect.column.status,
						worktreePath: effect.worktreePath ?? ctx.task.worktreePath,
						branchName: effect.branchName ?? null,
						customColumnId: effect.column.customColumnId,
					};
					break;
				case "preparation":
					updates = {
						worktreePath: effect.worktreePath ?? ctx.task.worktreePath,
						branchName: effect.branchName ?? null,
						...clearedPreparationFields(),
					};
					break;
				case "status":
					updates = {
						...(effect.usageLimit ? { usageLimit: effect.usageLimit } : {}),
						status: effect.column.status,
						customColumnId: effect.column.customColumnId,
					};
					break;
				case "statusOnly":
					updates = { status: effect.column.status };
					break;
			}
			if (effect.runtime) {
				updates = { ...updates, ...preparationRuntimeUpdates(effect.runtime) };
			}
			// Guards are the only write option left; pass none when the effect declares none.
			const guards = effect.patch === "preparation" || effect.writeOptions === "none"
				? {}
				: {
					...(effect.guards?.ifStatus ? { ifStatus: effect.guards.ifStatus } : {}),
					...(effect.guards?.ifStatusNot ? { ifStatusNot: effect.guards.ifStatusNot } : {}),
				};
			const { stillWanted } = ctx;
			let calledOff = false;
			const options = { ...guards, ...(stillWanted ? { stillWanted: (current: Task) => !(calledOff = !stillWanted(current)) } : {}) };
			const expectedRunId = effect.expectedRunId;
			const write = (): Promise<Task | null> => expectedRunId
				? writeIfRunCurrent(ctx.project, ctx.task.id, expectedRunId, updates)
				: Object.keys(options).length > 0
					? data.updateTask(ctx.project, ctx.task.id, updates, options)
					: data.updateTask(ctx.project, ctx.task.id, updates);
			const stuckTask = ctx.task;
			const written = effect.retry
				? await persistPreparedTask(ctx.task.id, write, () => pushLaunchedView(ctx.project, stuckTask, updates))
				: await write();
			if (expectedRunId) forgetLaunchedRun(ctx.task.id, expectedRunId);
			if (written === null) {
				log.warn("Prepared task not saved: the card no longer prepares this run", { taskId: ctx.task.id.slice(0, 8), runId: expectedRunId });
				return { stop: true };
			}
			const persisted = written;
			const accepted = !calledOff && persisted.status === effect.column.status
				&& (persisted.customColumnId ?? null) === effect.column.customColumnId;
			if (!accepted) {
				ctx.task = persisted;
				ctx.stateTask = persisted;
				return { stop: true };
			}
			ctx.task = taskAfterPersistedUpdate(ctx.task, persisted, updates);
			ctx.stateTask = ctx.task;
			if (persisted.status !== "user-questions") dropQueuedQuestionsAttention(ctx.task.id);
			return {};
		}
		case "persistTerminalTask": {
			dropQueuedQuestionsAttention(ctx.task.id);
			dropQueuedBranchMerged(ctx.task.id);
			const taskUpdates: Partial<Task> = {
				status: effect.status,
				customColumnId: null,
				scheduledMessages: null,
				// An Operations task keeps its folder path; nothing else of a finished task does.
				...(ctx.project.kind === "virtual" && !isOpsWorktreeTask(ctx.task) ? {} : { worktreePath: null, branchName: null }),
				...(ctx.completedDiffStats ? { completedDiffStats: ctx.completedDiffStats } : {}),
				runtimeState: runtimeState({ phase: "idle" }),
				// A finished task has nothing left to freeze; a leftover flag would
				// lock it in its terminal column forever.
				hibernated: false,
				...clearedPreparationFields(),
				// This run's conversations must not be picked up by a later scan.
				codexScanFloorAt: new Date().toISOString(),
			};
			const detachedRepo = ctx.detachedAttachedRepo;
			const completedBy = effect.actor ?? "person";
			// Detach only the repo that was handled: another client may have attached a different one since.
			const persisted = detachedRepo
				? (await data.updateTaskWith(ctx.project, ctx.task.id, (current) => ({
					updates: { ...taskUpdates, ...(current.attachedRepo === detachedRepo ? { attachedRepo: null } : {}) },
					result: null,
				}), { completedBy })).task
				: await data.updateTask(ctx.project, ctx.task.id, taskUpdates, { completedBy });
			ctx.task = taskAfterPersistedUpdate(ctx.task, persisted, taskUpdates);
			ctx.stateTask = ctx.task;
			countUnanswered(ctx.project, ctx.sourceTask);
			forgetUnsentText(ctx.task.id);
			// Every pending approval belongs to the run that just ended — a completion
			// dialog left open here would ask to complete a task that already is.
			voidAgentRequestsForTask(ctx.task.id);
			return {};
		}
		case "persistPreparationStage": {
			const stageUpdates: Partial<Task> = {
				preparing: true,
				preparingStage: effect.stage as PreparingStage,
				preparingProgress: getPreparingStageProgress(effect.stage as PreparingStage),
				runtimeState: {
					runtime: "preparing",
					stage: effect.stage,
					runId: effect.runId,
					ownerPid: process.pid,
					updatedAt: Date.now(),
				},
			};
			const persisted = await data.updateTask(ctx.project, ctx.task.id, stageUpdates);
			ctx.task = taskAfterPersistedUpdate(ctx.task, persisted, stageUpdates);
			ctx.stateTask = ctx.task;
			return {};
		}
		case "persistPreparationFailure": {
			const preparationError = [effect.error, ctx.failureWorkspaceKept].filter(Boolean).join("\n") || null;
			const failureUpdates: Partial<Task> = {
				...clearedPreparationFields(),
				// Back to a finished column: the folder a finished Operations task keeps on its card stays too.
				...(effect.column ?? { status: "todo" as const, customColumnId: null, worktreePath: null, branchName: null }),
				pendingHandoff: null,
				preparationError,
				runtimeState: runtimeState({ phase: "idle" }),
			};
			const persisted = await data.updateTask(ctx.project, ctx.task.id, failureUpdates);
			ctx.task = taskAfterPersistedUpdate(ctx.task, persisted, failureUpdates);
			ctx.stateTask = ctx.task;
			return {};
		}
		case "persistMergePrompt":
			{
				const updates: Partial<Task> = {
					mergeCompletionPrompt: {
						fingerprint: effect.fingerprint,
						promptedAt: effect.promptedAt ?? new Date().toISOString(),
						dismissedAt: null,
						precise: effect.precise,
					},
				};
				const persisted = await data.updateTask(ctx.project, ctx.task.id, updates);
				ctx.task = taskAfterPersistedUpdate(ctx.task, persisted, updates);
				ctx.stateTask = ctx.task;
			}
			return {};
		case "persistMergeDismissal": {
			const existing = ctx.task.mergeCompletionPrompt;
			ctx.task = await data.updateTask(ctx.project, ctx.task.id, {
				mergeCompletionPrompt: {
					fingerprint: effect.fingerprint,
					promptedAt: existing?.fingerprint === effect.fingerprint
						? existing.promptedAt
						: effect.dismissedAt,
					dismissedAt: effect.dismissedAt,
					precise: effect.precise,
				},
			});
			ctx.stateTask = ctx.task;
			return {};
		}
		case "dismissMergePromptForCurrentHead": {
			const { fingerprint, precise } = await getMergeCompletionFingerprint(ctx.task, ctx.task.branchName);
			const dismissedAt = new Date().toISOString();
			const updates: Partial<Task> = {
				mergeCompletionPrompt: { fingerprint, promptedAt: dismissedAt, dismissedAt, precise },
			};
			const persisted = await data.updateTask(ctx.project, ctx.task.id, updates);
			ctx.task = taskAfterPersistedUpdate(ctx.task, persisted, updates);
			ctx.stateTask = ctx.task;
			// The persisted dismissal covers the prompt; the reservation also mutes the
			// passive "branch merged" toast the notice-only path would still raise.
			ctx.hooks.reserveMergePrompt(ctx.task.id, fingerprint, Date.parse(dismissedAt));
			return {};
		}
		case "persistPrStatus": {
			const payload = effect.payload as {
				prNumber?: number;
				prUrl?: string | null;
				cache?: Task["prStatusCache"];
			} | undefined;
			if (!payload) return {};
			if (payload.prNumber !== undefined || payload.prUrl !== undefined || payload.cache !== undefined) {
				const prNumber = payload.prNumber ?? payload.cache?.number;
				const prUrl = payload.prUrl ?? payload.cache?.url;
				const pullRequests = prNumber != null && prUrl
					? recordPullRequestSighting(ctx.task, {
						number: prNumber,
						url: prUrl,
						state: payload.cache?.mergeState?.state ?? null,
						title: payload.cache?.prTitle ?? null,
					}, new Date().toISOString())
					: null;
				if (!pullRequests && prStatusUnchanged(ctx.task, payload)) return {};
				ctx.task = await data.updateTask(ctx.project, ctx.task.id, {
					...(payload.prNumber !== undefined ? { prNumber: payload.prNumber } : {}),
					...(payload.prUrl !== undefined ? { prUrl: payload.prUrl } : {}),
					...(payload.cache !== undefined ? { prStatusCache: payload.cache } : {}),
					...(pullRequests ? { pullRequests } : {}),
				});
				ctx.stateTask = ctx.task;
			}
			return {};
		}
		case "queueLaunchPrompt":
			{
				const fresh = await data.getTask(ctx.project, ctx.task.id);
				// A taken-back folder's agent gets the recovery note, never its assignment again.
				const prompt = isRecoveredLaunch(fresh.id) ? { ...fresh, description: RECOVERED_LAUNCH_NOTE } : fresh;
				if (isDev3Variant(fresh)) {
					// The success write already cleared pendingStart on the live task.
					await (await import("../harness-launch-prompt")).queueHarnessLaunchPrompt(prompt, {
						runId: effect.runId, withDescription: effect.withDescription,
						launchSource: ctx.sourceTask.pendingStart?.launchSource,
					});
				}
			}
			return {};
		case "launchColumnAgent":
			return launchColumnAgentEffect(ctx, effect.column);
		case "notifyStatusChange":
			notifyWatchedTaskStatusChange(ctx.task, effect.from, effect.to, ctx.project.name);
			if (armedDraftFiresOn(effect.to) && ctx.task.messageDraft?.sendOnStop) {
				// Lazy: the scheduler reaches the rpc-handlers barrel, which leads back here.
				void import("../scheduled-message-scheduler")
					.then((m) => m.fireArmedMessageDraft(ctx.project, ctx.task.id))
					.catch((err) => log.warn("Armed message draft could not be fired", { taskId: ctx.task.id.slice(0, 8), error: String(err) }));
			}
			return {};
		case "retryPreparedSave":
			retryPreparedSave(ctx, effect.runId);
			return {};
		case "raisePrAttention":
			pushCliAttention({ taskId: ctx.task.id, projectId: ctx.task.projectId, reason: effect.reason });
			notifyWatchedTaskEvent(ctx.task, effect.reason, ctx.project.name);
			return {};
		case "emitTaskSound":
			emitTaskSound(effect.status, ctx.task.id, effect.batchId);
			return {};
		case "raiseQuestionsAttention":
			if (!takeEarlyQuestionsBadge(ctx.task.id)) pushCliAttention({ taskId: ctx.task.id, projectId: ctx.task.projectId, reason: "", kind: "questions" });
			return {};
		case "push":
			pushEffect(effect, ctx);
			return {};
	}
}
