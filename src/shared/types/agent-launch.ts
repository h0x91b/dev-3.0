import type { ResumeDialogPane } from "../agent-resume";
import type { AgentSessionAction } from "../task-hibernate";
import type { ExternalSenderRequester } from "../external-senders";
import type { TaskStatus } from "./task-status";
import type { AgentMessageSource } from "./scheduled-messages";
import { DEFAULT_PRIORITY, type TaskPriority } from "./task-priority";
import { isAttachedRepoInTaskFolder, type Task } from "./task";
import type { GlobalSettings } from "./global-settings";
import { taskUsesWorktree, type Project } from "./project";
import type { Label } from "./labels-columns";
import { getTaskOverview, taskSeqLabel } from "./task-display";
import type { ApprovalBatch, ApprovalQueuePosition } from "../approval-batch";
import type { ApprovalReason } from "../approval-reason";
import type { HarnessThinkingLevel } from "../harness-conversation";

/** One row of the Launch modal: the agent + configuration to run, plus the
 *  per-launch managed account (`undefined` → the registry default; `null` → the
 *  system login; a string → that account). Shared by every spawn/schedule RPC so
 *  the trio travels as one named concept instead of a repeated inline literal. */
export interface LaunchVariant {
	agentId: string | null;
	configId: string | null;
	accountId?: string | null;
	/** Per-launch AWS profile pick for a Bedrock agent: `undefined` → the agent's
	 *  default; `null` → none; a name → that `ProviderSettings.profiles` entry. */
	bedrockProfile?: string | null;
	/** dev3's own harness only, saved as `Task.harnessThinkingLevel`: `undefined` keeps the task's; `null` → Default. */
	harnessThinkingLevel?: HarnessThinkingLevel | null;
	/** Host-written on a launch that waits: what paid when its account was picked. `null`: not known; absent: picked now. */
	harnessPayment?: import("../harness-accounts").ChatPayment | null;
}

/**
 * What the agent-requested launch dialog hands back on approval: the variant
 * rows the user composed (always at least one — index 0 is variant #1) plus the
 * priority the launch applies. One variant takes the plain single-task launch
 * path; more mint a variant group exactly like the Launch modal does.
 */
export interface AgentLaunchChoice {
	variants: LaunchVariant[];
	/** undefined → the request's `defaultPriority`; otherwise the user's pick. */
	priority?: TaskPriority;
	/** Resume requests only: the Claude account to resume on. undefined keeps each pane's saved one; null is the system login. */
	resumeAccountId?: string | null;
	/** Coordinator jobs only: later ones start without this dialog. */
	startJobsAtOnce?: true;
}

/** A one-shot deferred launch persisted on a `todo` task. See {@link Task.scheduledLaunch}. */
export interface ScheduledLaunch {
	/** ISO timestamp when the launch should fire. */
	at: string;
	/** Column the spawned variants land in (same as an immediate launch). */
	targetStatus: TaskStatus;
	/** Agent/config/account variants captured from the Launch modal at schedule time. */
	variants: LaunchVariant[];
}

/** What a "start after" launch waits for on its prerequisite task. */
export type LaunchAfterUntil = "completed" | "merged";
export const LAUNCH_AFTER_UNTIL: readonly LaunchAfterUntil[] = ["completed", "merged"];

/**
 * A conditional launch persisted on a `todo` task: it starts when another task
 * of the same project completes, or when that task's PR merges. Kept apart
 * from {@link ScheduledLaunch} so an older build that does not know it ignores
 * it instead of firing early. See {@link Task.launchAfter}.
 */
export interface LaunchAfter {
	/** Prerequisite task id, same project. */
	taskId: string;
	/** Prerequisite seq at arm time, for the card chip and CLI output. */
	seq: number;
	until: LaunchAfterUntil;
	/**
	 * `--agent`/`--config` given at arm time. Absent: the agent, config and
	 * account the prerequisite ran on, else the default agent.
	 */
	variant?: LaunchVariant | null;
	/**
	 * The agent that armed it. Absent means a person at a terminal, whose launch
	 * fires directly; an agent's launch goes through the launch approval dialog.
	 */
	armedBy?: AgentMessageSource | null;
	/**
	 * A person ticked "Start without asking" on an agent-armed condition: it
	 * fires without the approval dialog. Only the board sets it; a re-arm drops it.
	 */
	preApproved?: boolean;
	/** ISO timestamp of arming. */
	armedAt: string;
}

/**
 * Read-only task context rendered in the completion-approval and branch-merged
 * confirm dialogs so the user can recognize *which* project/task a
 * session-destroying prompt is about. Built once on the bun side (where the full
 * task + project are known) and shipped verbatim in the push message — the
 * renderer never re-derives it, so a dialog firing while the user is on another
 * project's board still shows the right project name and labels.
 */
export interface TaskDialogSubject {
	/** Per-project sequential id, variant suffix included (e.g. `"1159"`, `"1159-1"`). */
	seqLabel: string;
	/** Owning project's display name. */
	projectName: string;
	/** Task importance band. */
	priority: TaskPriority;
	/** Resolved labels (id/name/color), in the task's stored order; empty if none. */
	labels: Label[];
	/** Effective overview (user override → agent), or null when neither is set. */
	overview: string | null;
	/** Finishing the task keeps its folder: it shares a gitless project's folder, so no worktree is removed. */
	keepsFolder?: boolean;
	/** The task's attached repo lies in its own folder: closing it removes a linked worktree there. */
	attachedRepoInFolder?: boolean;
	/** The task's attached repo when the dialog was raised: what its unsaved-work check must cover. */
	attachedRepo?: string | null;
}

/**
 * A merge completion offer the user has not answered, as `listPendingMergeOffers`
 * returns it to a renderer that connected after the one-shot `branchMerged` push.
 */
export interface PendingMergeOffer {
	taskId: string;
	projectId: string;
	taskTitle: string;
	/** What landed: the task's branch, or a review task's reviewed PR (`#N title`). */
	branchName: string;
	fingerprint: string;
	subject: TaskDialogSubject;
}

/** Another task whose agent asks for this task's approval, with its board (seqs are per board). */
export interface ApprovalRequester {
	/** The asking task, so the dialog's `#seq` opens exactly it. */
	taskId?: string;
	seq: number;
	/** Set when another task shares the asker's seq, so the dialog says "#7-2" the way the board does. */
	variantIndex?: number;
	title: string;
	/** The asking task's board id: streamer mode masks its name and title when that board is sensitive. */
	projectId?: string;
	projectName?: string;
	/** The asking task is on the target's own board. */
	sameBoard?: boolean;
}

/**
 * An agent asking the user for permission to complete a task, its own or one it
 * delegated: the payload of the `agentCompletionRequested` push, and of
 * `listPendingCompletionRequests` for a renderer that connected after the push went out.
 */
export interface AgentCompletionRequest {
	requestId: string;
	taskId: string;
	projectId: string;
	taskTitle: string;
	subject: TaskDialogSubject;
	/** Why the agent asks (`--reason`), plain text. */
	reason?: ApprovalReason;
	/** Asked together with other tasks by one CLI call: shown in one batch dialog. */
	batch?: ApprovalBatch;
	/** Set when another task's agent asks, not this task's own. */
	requester?: ApprovalRequester;
	/** Not running and no worktree: approving deletes nothing. */
	nothingToDestroy?: boolean;
	/** The task has no terminal view (To Do): the ask opens the dialog whatever `completionOfferStyle` says. */
	noTaskView?: boolean;
}

/**
 * An agent asking the user for permission to CANCEL its own task — the payload
 * of the `agentCancellationRequested` push, and of
 * `listPendingCancellationRequests` for a renderer that connected after the
 * push went out.
 *
 * Same shape as {@link AgentCompletionRequest}, deliberately its own type and
 * its own channel: completion says the work landed, cancellation throws it away,
 * and the dialog that asks must never be mistaken for the other one.
 */
export interface AgentCancellationRequest {
	requestId: string;
	taskId: string;
	projectId: string;
	taskTitle: string;
	subject: TaskDialogSubject;
	/** Reset only: the branch survives, so the dialog must not say it is deleted. */
	branchKept?: boolean;
	/** Why the agent asks (`--reason`), plain text. */
	reason?: ApprovalReason;
	/** Asked together with other tasks by one CLI call: shown in one batch dialog. */
	batch?: ApprovalBatch;
	/** Set when another task's agent asks, not this task's own. */
	requester?: ApprovalRequester;
	/** The task is not running (To Do and the like). */
	notRunning?: boolean;
	/** Not running and no worktree: approving deletes nothing. */
	nothingToDestroy?: boolean;
}

/**
 * An agent asking the user to set ANOTHER task running — the payload of the
 * `agentLaunchRequested` push. Carries who asked (`requesterSeq`/`requesterTitle`)
 * so the dialog can name the agent, and the same read-only subject card the
 * completion dialog uses. `scratch` marks the throwaway-peer case, which has no
 * prompt by design.
 */
export interface AgentLaunchRequest {
	/** The task is about someone else's code: a switch to dev3 Agent in the dialog starts on the mode saved in Settings. */
	foreignCode?: boolean;
	/** The task is a coordinator: a switch to dev3 Agent in the dialog starts on the Coordinator agent setting. */
	coordinator?: boolean;
	/** CLI +Agent request: one pane, not a task/variant launch. */
	spawn?: {
		choice: LaunchVariant;
		prompt?: string;
		handoff: boolean;
		window?: string;
		/** The handoff retells this agent's own conversation (`--from`). */
		handoffFrom?: { paneId: string; agent: string };
		/** The new agent takes over as the task's main agent (`--as-main`, or closing the main). */
		asMain?: boolean;
		/** The agent the handoff came from closes after its current turn (`--close-source`). */
		closeSource?: boolean;
		/** The target is a dev3 task: the agent opens in its Terminal tab and dev3 Agent stays primary. */
		joinsDev3?: true;
	};
	/** `dev3 agent resume`: restore these saved panes. The dialog offers no agent choice, only the
	 *  Claude account; `accountId` is the current pick (undefined keeps each pane's saved account). */
	resume?: { panes: ResumeDialogPane[]; accountId?: string | null };
	/** `dev3 task hibernate` / `dev3 task wake --shell`: act on the task's session — the dialog offers no agent choice. */
	sessionAction?: AgentSessionAction;
	/**
	 * Agent/config the requesting agent suggested with `--agent`/`--config`,
	 * already validated. Only preselects the picker — the user still decides.
	 */
	suggested?: LaunchVariant;
	/** What the user already composed in this dialog before it closed (a reload, a refused launch); it starts from here. */
	draft?: AgentLaunchChoice;
	/** Seqs of the dependencies of this task that are still open; the dialog warns and the user decides. */
	openDependencies?: number[];
	/** A job the user just asked its coordinator for: a short countdown, and "Not now" leaves it on its card. */
	job?: { first?: true; behind?: true };
	requestId: string;
	taskId: string;
	projectId: string;
	taskTitle: string;
	targetStatus: TaskStatus;
	scratch: boolean;
	requesterSeq: number;
	requesterTitle: string;
	/** The asking task, so the dialog's `#requesterSeq` opens exactly it. Absent for a sender. */
	requesterTaskId?: string;
	/** The asking task's board id: streamer mode masks its title and reason when that board is sensitive. */
	requesterProjectId?: string;
	/**
	 * Set when a registered external sender asked (`--as-sender`) rather than a
	 * task: the dialog names it instead of `#requesterSeq`. Self-asserted on a
	 * same-user socket, so it attributes the request and proves nothing.
	 */
	requesterSender?: ExternalSenderRequester;
	subject: TaskDialogSubject;
	/**
	 * Priority the launch applies unless the user picks another in the dialog:
	 * the target's own explicit priority, or the requester's when the target
	 * never had one set (a scratch peer, or a task created without `--priority`).
	 * An urgent agent's helpers inherit its urgency instead of sinking to P3.
	 */
	defaultPriority: TaskPriority;
	/** The target's stored dev3 effort: a kept Effort pick starts on it instead of Default (review 2680 delta N-b). */
	taskThinkingLevel?: HarnessThinkingLevel;
	/**
	 * May the user turn this launch into a variant group? Only a plain `todo`
	 * task that is not already in a group can be spawned as variants; anything
	 * else renders the single picker with no add affordance rather than offering
	 * a control that would fail on approval.
	 */
	canAddVariants: boolean;
	/**
	 * Epoch ms at which the request approves itself, or null when auto-approval
	 * is off. The countdown is only a mirror — the timer that actually fires
	 * lives in the bun process, so closing the window cannot stall the agent.
	 */
	autoApproveAt: number | null;
	/** Why the requester asks (`--reason`), plain text; the dialog already names who asked. */
	reason?: ApprovalReason;
	/** A hibernate asked together with other tasks by one CLI call: shown in one batch dialog. */
	batch?: ApprovalBatch;
	/** A start or wake that one CLI call asked for several tasks, one at a time: the dialog shows "Task 2 of 5". */
	queuePosition?: ApprovalQueuePosition;
}

/**
 * Minutes the launch dialog waits before approving itself when unconfigured.
 * One minute: the delay only exists so an absent user does not strand the asking
 * agent, and the countdown now stops the moment anyone touches the dialog, so
 * waiting longer buys nothing.
 */
export const DEFAULT_AGENT_LAUNCH_AUTO_APPROVE_MINUTES = 1;

/** Shortest and longest delay the picker accepts; anything else is clamped into the range. */
export const AGENT_LAUNCH_AUTO_APPROVE_MIN_MS = 5_000;
export const AGENT_LAUNCH_AUTO_APPROVE_MAX_MS = 24 * 60 * 60 * 1000;

/** Minutes a launch may wait for a user who is busy when unconfigured. */
export const DEFAULT_AGENT_LAUNCH_LIMIT_MINUTES = 5;

/** The delay as the picker shows it: hours, minutes and seconds side by side. */
export interface AutoApproveHms {
	hours: number;
	minutes: number;
	seconds: number;
}

/**
 * Resolve the configured auto-approve delay in ms; `0` means "never auto-approve".
 * A stored value outside the accepted range is clamped rather than dropped — an
 * older build (or a hand-edited settings file) must not be able to park an agent
 * on a dialog for a week, nor fire the timer before a dialog can even paint.
 */
export function agentLaunchAutoApproveMs(settings: Pick<GlobalSettings, "agentLaunchAutoApproveMinutes">): number {
	return launchDelayMs(settings.agentLaunchAutoApproveMinutes ?? DEFAULT_AGENT_LAUNCH_AUTO_APPROVE_MINUTES);
}

/**
 * Both launch times, as `createAgentRequest` takes them: the countdown, and the most a launch waits
 * for a busy user from its request on (`0` = no limit). Without a countdown there is no limit, and a
 * limit shorter than the countdown gives way to it.
 */
export function agentLaunchTimes(settings: Pick<GlobalSettings, "agentLaunchAutoApproveMinutes" | "agentLaunchLimitMinutes">): { autoApproveAfterMs: number; startWithinMs: number } {
	const autoApproveAfterMs = agentLaunchAutoApproveMs(settings);
	const limitMs = launchDelayMs(settings.agentLaunchLimitMinutes ?? DEFAULT_AGENT_LAUNCH_LIMIT_MINUTES);
	return { autoApproveAfterMs, startWithinMs: autoApproveAfterMs > 0 && limitMs > 0 ? Math.max(limitMs, autoApproveAfterMs) : 0 };
}

function launchDelayMs(minutes: number): number {
	if (!Number.isFinite(minutes) || minutes <= 0) return 0;
	const ms = Math.round(minutes * 60_000);
	return Math.min(AGENT_LAUNCH_AUTO_APPROVE_MAX_MS, Math.max(AGENT_LAUNCH_AUTO_APPROVE_MIN_MS, ms));
}

/** The countdown of a job the user just asked for himself: his words are the yes, the dialog only lets him choose. */
const COORDINATOR_JOB_LAUNCH_SECONDS = 10;

/** Its own countdown whatever Settings gives other launches; the limit for a busy user stays theirs. */
export const coordinatorJobLaunchTimes = (settings: Pick<GlobalSettings, "agentLaunchLimitMinutes">) =>
	agentLaunchTimes({ agentLaunchLimitMinutes: settings.agentLaunchLimitMinutes, agentLaunchAutoApproveMinutes: COORDINATOR_JOB_LAUNCH_SECONDS / 60 });

/** Split a stored minutes value into the hours/minutes/seconds the picker shows. */
export function splitAutoApproveHms(minutes: number): AutoApproveHms {
	const total = Math.max(0, Math.round((Number.isFinite(minutes) ? minutes : 0) * 60));
	return {
		hours: Math.floor(total / 3_600),
		minutes: Math.floor((total % 3_600) / 60),
		seconds: total % 60,
	};
}

/** Build a stored minutes value from the picker fields, clamped into the accepted range. */
export function autoApproveMinutesFromHms(hms: AutoApproveHms): number {
	const part = (value: number) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
	const ms = (part(hms.hours) * 3_600 + part(hms.minutes) * 60 + part(hms.seconds)) * 1_000;
	const clamped = Math.min(AGENT_LAUNCH_AUTO_APPROVE_MAX_MS, Math.max(AGENT_LAUNCH_AUTO_APPROVE_MIN_MS, ms));
	return clamped / 60_000;
}

/**
 * Build the {@link TaskDialogSubject} for a task from its project. Pure: resolves
 * `task.labelIds` against `project.labels`, falls back to {@link DEFAULT_PRIORITY}
 * for legacy tasks, and reuses {@link taskSeqLabel}/{@link getTaskOverview}.
 */
export function buildTaskDialogSubject(task: Task, project: Project): TaskDialogSubject {
	const labelById = new Map((project.labels ?? []).map((l) => [l.id, l]));
	const labels = (task.labelIds ?? [])
		.map((id) => labelById.get(id))
		.filter((l): l is Label => l != null);
	return {
		seqLabel: taskSeqLabel(task),
		projectName: project.name,
		priority: task.priority ?? DEFAULT_PRIORITY,
		labels,
		overview: getTaskOverview(task),
		keepsFolder: !taskUsesWorktree(project, task),
		...(isAttachedRepoInTaskFolder(task) ? { attachedRepoInFolder: true } : {}),
		attachedRepo: task.attachedRepo ?? null,
	};
}
