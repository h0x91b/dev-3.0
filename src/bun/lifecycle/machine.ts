import {
	ACTIVE_STATUSES as ACTIVE_TASK_STATUSES,
	DRAFT_TASK_ACTIVATION_ERROR,
	getAllowedTransitions,
	HIBERNATED_TASK_MOVE_ERROR,
	isStatusGuardBlocked,
	LAUNCH_REQUIRES_EXPLICIT_START_ERROR,
	RESET_BUSY_ERROR,
	RESET_CONSENT_STALE_ERROR,
	RESET_REQUIRES_CONSENT_ERROR,
	taskResetConsentMatches,
	TODO_OWNS_WORKTREE_ERROR,
	MERGE_COMPLETE_ELIGIBLE_STATUSES,
	type TaskStatus,
} from "../../shared/types";
import type { PendingStart } from "../../shared/pending-start";
import { isNeedsYouSoundStatus, type TaskSoundStatus } from "../../shared/task-sound-statuses";
import {
	MERGE_PROMPT_RETRY_SUPPRESS_MS,
	shouldSuppressMergePrompt,
} from "./merge-prompt";
import type { LifecycleEffect } from "./effects";
import type {
	LifecycleColumn,
	LifecycleEvent,
	LifecycleRuntime,
	LifecycleState,
} from "./events";

const ACTIVE_STATUSES = new Set<TaskStatus>(ACTIVE_TASK_STATUSES);
const TERMINAL_STATUSES = new Set<TaskStatus>(["completed", "cancelled"]);
const MERGE_ELIGIBLE_STATUSES = new Set<TaskStatus>(MERGE_COMPLETE_ELIGIBLE_STATUSES);

/** Hibernation frees a live session; a To Do or terminal task has none. */
export const HIBERNATE_INACTIVE_ERROR =
	"Only an active task can be hibernated — there is nothing running to free.";

/** Freezing mid-preparation or mid-teardown would race the app's own work. */
export const HIBERNATE_BUSY_ERROR =
	"Task is still starting up or shutting down — try hibernating it once it settles.";

export interface TransitionResult {
	next: LifecycleState;
	effects: LifecycleEffect[];
}

function effect<T extends Omit<LifecycleEffect, "onError">>(
	value: T,
	onError: "continue" | "abort" = "continue",
	compensatingEvent?: LifecycleEvent,
): LifecycleEffect {
	return {
		...value,
		onError,
		...(compensatingEvent ? { compensatingEvent } : {}),
	} as LifecycleEffect;
}

/**
 * A parked task has no agent working, so it leaves a working column for
 * "user-questions". Review-by-user, review-by-colleague and custom columns stay.
 */
function parkedColumn(column: LifecycleColumn): LifecycleColumn {
	const working = column.customColumnId === null
		&& (column.status === "in-progress" || column.status === "review-by-ai");
	return working ? { status: "user-questions", customColumnId: null } : column;
}

function unchanged(state: LifecycleState): TransitionResult {
	return { next: state, effects: [] };
}

function teardownFailureEvent(runId: string): LifecycleEvent {
	return {
		type: "teardownFailed",
		runId,
		error: "Task teardown failed",
	};
}

function resolvedTarget(state: LifecycleState, event: Extract<LifecycleEvent, { type: "moveRequested" }>): LifecycleColumn {
	if (event.target.status) {
		return {
			status: event.target.status,
			customColumnId: event.target.customColumnId === undefined
				? state.column.customColumnId
				: event.target.customColumnId,
		};
	}

	const customColumnId = event.target.customColumnId ?? null;
	return {
		status: customColumnId && TERMINAL_STATUSES.has(state.column.status)
			? "in-progress"
			: state.column.status,
		customColumnId,
	};
}

function preparationFailureEffects(
	state: LifecycleState,
	error: string | null,
	includeFailurePush: boolean,
	preserveWorkspace = false,
	preserveTerminal = false,
	returnTo?: LifecycleColumn,
): LifecycleEffect[] {
	const effects: LifecycleEffect[] = [
		effect({ type: "cancelPreparationProcesses" }),
		effect({ type: "clearTaskRuntime" }),
		effect({ type: "releasePorts" }),
		// A terminal found running before this run started anything is not this run's to stop.
		...(preserveTerminal ? [] : [
			effect({ type: "gracefulAgentExit" }),
			// Aborts on failure: an unconfirmed terminal teardown must not be followed by
			// the cleanup script or worktree removal. The failure keeps the persisted
			// preparation state, so the worktree survives for an explicit retry.
			effect({ type: "destroyTaskPty" }, "abort"),
			effect({ type: "killDevServer" }),
		]),
	];
	if (!preserveWorkspace && state.facts.usesWorktrees && (state.facts.hasWorktree || state.runtime.phase === "preparing")) {
		// The folder at the derived path may be a stale leftover holding work (the
		// failure can come before createWorktree ever judged it, or from a restart):
		// judge it first; a refusal makes the three effects below keep everything.
		effects.push(effect({ type: "judgeFailureWorkspace" }));
		effects.push(effect({ type: "runCleanupScript", toStatus: "todo", allowDerivedPath: true }));
		effects.push(effect({ type: "reapWorktreeProcesses", allowDerivedPath: true }));
		effects.push(effect({ type: "removeWorktree", allowDerivedPath: true, failureCleanup: true }));
	}
	effects.push(
		effect({ type: "persistPreparationFailure", error, ...(returnTo ? { column: returnTo } : {}) }, "abort"),
		effect({ type: "push", message: "taskUpdated", view: "current" }),
	);
	if (includeFailurePush) {
		effects.push(effect({
			type: "push",
			message: "taskPreparationFailed",
			payload: { error, ...(returnTo ? { reopenRefused: true as const } : {}) },
		}));
	}
	return effects;
}

function mergeReservationBlocked(
	state: LifecycleState,
	fingerprint: string,
	observedAt: string,
	force = false,
): boolean {
	if (force) return false;
	const observedAtMs = Date.parse(observedAt);
	const reservation = state.facts.mergePromptReservation;
	if (
		reservation?.fingerprint === fingerprint
		&& Number.isFinite(observedAtMs)
		&& observedAtMs - reservation.reservedAt <= MERGE_PROMPT_RETRY_SUPPRESS_MS
	) {
		return true;
	}
	return false;
}

function mergePromptBlocked(
	state: LifecycleState,
	fingerprint: string,
	precise: boolean,
	observedAt: string,
	force = false,
): boolean {
	if (force) return false;
	if (mergeReservationBlocked(state, fingerprint, observedAt, force)) return true;
	const observedAtMs = Date.parse(observedAt);
	return shouldSuppressMergePrompt(
		state.facts.mergeCompletionPrompt,
		{ fingerprint, precise },
		observedAtMs,
	);
}

function taskSoundEffect(
	status: TaskSoundStatus,
	event: Extract<LifecycleEvent, { type: "moveRequested" }>,
): LifecycleEffect {
	return effect({ type: "emitTaskSound", status, ...(event.soundBatchId ? { batchId: event.soundBatchId } : {}) });
}

/**
 * The needs-you chime, for a move that newly lands in Your Review or User
 * questions. Placed after the column write, which aborts the chain when a guard
 * rejects it, so a refused hook move stays silent.
 */
function needsYouSoundEffects(
	oldStatus: TaskStatus,
	target: LifecycleColumn,
	event: Extract<LifecycleEvent, { type: "moveRequested" }>,
): LifecycleEffect[] {
	if (event.clientPlayedSound || target.status === oldStatus || !isNeedsYouSoundStatus(target.status)) return [];
	return [taskSoundEffect(target.status as "review-by-user" | "user-questions", event)];
}

/**
 * The red badge for a move that newly lands in User questions. Skipped for a
 * move the user made in the UI and for a move that sets `skipQuestionsBadge`.
 */
function questionsBadgeEffects(
	oldStatus: TaskStatus,
	target: LifecycleColumn,
	event: Extract<LifecycleEvent, { type: "moveRequested" }>,
): LifecycleEffect[] {
	if (event.clientPlayedSound || event.skipQuestionsBadge) return [];
	if (target.status === oldStatus || target.status !== "user-questions") return [];
	return [effect({ type: "raiseQuestionsAttention" })];
}

function moveTransition(
	state: LifecycleState,
	event: Extract<LifecycleEvent, { type: "moveRequested" }>,
): TransitionResult {
	if (isStatusGuardBlocked(state.column.status, event.guards)) return unchanged(state);

	const target = resolvedTarget(state, event);
	if (
		target.status === state.column.status
		&& target.customColumnId === state.column.customColumnId
	) {
		if (event.preparation) return unchanged(state);
		if ((event.usageLimit || event.turnFailure) && !state.facts.hibernated) {
			return {
				next: state,
				effects: [
					effect({
						type: "persistColumn",
						column: target,
						patch: "status",
						guards: event.guards,
						...(event.usageLimit ? { usageLimit: event.usageLimit } : {}),
						...(event.turnFailure ? { turnFailure: event.turnFailure } : {}),
					}, "abort"),
					effect({ type: "push", message: "taskUpdated", view: "current" }),
				],
			};
		}
		if (!event.taskPatch) return unchanged(state);
		return {
			next: state,
			effects: [
				effect({ type: "persistTaskPatch", taskPatch: event.taskPatch }, "abort"),
			],
		};
	}
	// Leaving an active run for To Do destroys it, so a plain move never does it —
	// not a board drag, not a hook, not a `force` retry. Only `resetRequested`,
	// dispatched after the user confirmed, tears the run down.
	if (
		event.target.status === "todo"
		&& state.column.status !== "todo"
		&& !TERMINAL_STATUSES.has(state.column.status)
		&& (ACTIVE_STATUSES.has(state.column.status) || state.facts.hasWorktree)
	) {
		return {
			next: state,
			effects: [effect({ type: "reject", message: RESET_REQUIRES_CONSENT_ERROR }, "abort")],
		};
	}
	// A hibernated task is frozen in place. Refused at the same choke point the
	// draft rule uses, so board drag, the status menu, automations, scheduled
	// launches and the CLI are all covered at once. A move to a terminal status
	// is the one exception: it tears the task down and takes the flag with it.
	if (state.facts.hibernated === true && !TERMINAL_STATUSES.has(target.status)) {
		return {
			next: state,
			effects: [effect({ type: "reject", message: HIBERNATED_TASK_MOVE_ERROR }, "abort")],
		};
	}
	if (
		event.enforceAllowedTransition
		&& event.target.status !== undefined
		&& state.column.customColumnId === null
		&& !getAllowedTransitions(state.column.status).includes(target.status)
	) {
		return {
			next: state,
			effects: [effect({
				type: "reject",
				message: `Cannot move task from "${state.column.status}" to "${target.status}". Allowed: ${getAllowedTransitions(state.column.status).join(", ")}`,
			}, "abort")],
		};
	}
	const oldStatus = state.column.status;
	if (event.cause) {
		const runtime = event.cause === "column-agent-fallback" ? state.runtime : undefined;
		return {
			next: { ...state, column: target },
			effects: [
				effect({
					type: "persistColumn",
					column: target,
					patch: event.cause === "pr-promotion" ? "statusOnly" : "status",
					...(event.cause === "column-agent-fallback" ? { guards: event.guards } : {}),
					...(event.cause === "pr-promotion" ? { writeOptions: "none" as const } : {}),
					...(runtime ? { runtime } : {}),
				}, "abort"),
				...(event.cause === "pr-promotion"
					? [effect({ type: "setPrPromoted", promoted: true })]
					: []),
				...needsYouSoundEffects(oldStatus, target, event),
				effect({ type: "push", message: "taskUpdated", view: "current" }),
				// AFTER the column write, which stops the effect run when it is rejected
				// or fails. Only then is "moved to <column>" true.
				...(event.columnAgentFailure
					? [effect({
						type: "push",
						message: "columnAgentFailed",
						payload: {
							...event.columnAgentFailure,
							type: "columnAgentFailed" as const,
							movedTo: target.status,
						},
					})]
					: []),
			],
		};
	}
	const needsActivation = !ACTIVE_STATUSES.has(oldStatus) && ACTIVE_STATUSES.has(target.status);

	// A draft is refused here, at the single choke point every activation path
	// funnels through (Run button, board drag, variant spawn, scheduled launch,
	// automations, CLI) — UI affordances only mirror this rule.
	if (needsActivation && state.facts.draft === true) {
		return {
			next: state,
			effects: [effect({ type: "reject", message: DRAFT_TASK_ACTIVATION_ERROR }, "abort")],
		};
	}

	if (needsActivation && oldStatus === "todo") {
		// Re-running createWorktree over a To Do card that still owns one wipes its
		// branch and commits (C1). The card must be reset — with consent — first.
		if (state.facts.hasWorktree) {
			return {
				next: state,
				effects: [effect({ type: "reject", message: TODO_OWNS_WORKTREE_ERROR }, "abort")],
			};
		}
		// Hooks carry neither: a hook from an agent that outlived a reset must never
		// start the fresh card again.
		if (!event.preparation && event.explicitLaunch !== true) {
			return {
				next: state,
				effects: [effect({ type: "reject", message: LAUNCH_REQUIRES_EXPLICIT_START_ERROR }, "abort")],
			};
		}
	}

	if (needsActivation) {
		const runId = event.runId ?? "pending-run";
		const columnReserved = event.preparation?.publishColumn === true;
		const runtime: LifecycleRuntime = {
			phase: "preparing",
			stage: "resolving-config",
			runId,
			origin: state.column,
		};
		const failed: LifecycleEvent = {
			type: "preparationFailed",
			runId,
			error: "Task preparation failed",
			origin: state.column,
			target,
		};
		return {
			next: { ...state, column: target, runtime },
			effects: [
				// A reopen brings the saved agents back. Before the first write, with no compensation: a refusal changes nothing.
				...(TERMINAL_STATUSES.has(oldStatus) ? [effect({ type: "refuseMovedAgent" }, "abort")] : []),
				effect({
					type: "persistRuntime",
					runtime,
					column: target,
					expectedColumn: state.column,
					taskPatch: event.taskPatch,
					start: {
						launch: event.preparation?.launch ?? null, origin: state.column,
						...(event.preparation?.asker ? { asker: event.preparation.asker } : {}),
						launchSource: event.preparation?.asker ? "agent" : event.launchSource,
					},
				}, "abort", failed),
				effect({ type: "clearMergeThrottle" }),
				...(columnReserved ? [
					effect({ type: "push", message: "taskUpdated", view: "current" }),
					effect({ type: "notifyStatusChange", from: oldStatus, to: target.status }),
				] : []),
				effect({
					type: "prepareTask",
					runId,
					origin: state.column,
					target,
					isReopen: TERMINAL_STATUSES.has(oldStatus),
					awaitCompletion: event.preparation?.awaitCompletion ?? true,
					columnReserved,
					successPatch: "activation",
					launch: event.preparation?.launch,
				}, "abort", failed),
			],
		};
	}

	if (event.target.status !== undefined && TERMINAL_STATUSES.has(target.status)) {
		const terminalStatus = target.status as "completed" | "cancelled";
		const runId = event.runId ?? "pending-run";
		const teardownFailed = teardownFailureEvent(runId);
		const runtime: LifecycleRuntime = {
			phase: "tearing-down",
			targetStatus: terminalStatus,
			runId,
		};
		const effects: LifecycleEffect[] = [
			// First: a completion called off here leaves the task as it was, with its ports, runtime and preparation.
			effect({ type: "persistRuntime", runtime }, "abort"),
			// Before the slow teardown, which aborts the chain when it fails:
			// at the tail the sound came seconds late, or never.
			...(event.clientPlayedSound ? [] : [taskSoundEffect(terminalStatus, event)]),
			effect({ type: "clearTaskRuntime" }),
			...(state.runtime.phase === "preparing"
				? [effect({ type: "cancelPreparationProcesses" })]
				: []),
			effect({ type: "releasePorts" }),
		];
		// A forced retry after failed removal must resume cleanup. Bypassing it
		// would clear the only path and branch metadata available for recovery.
		const skipCleanup = event.force && state.runtime.phase !== "tearing-down";
		if (!skipCleanup && (ACTIVE_STATUSES.has(oldStatus) || state.facts.hasWorktree)) {
			const allowDerivedPath = state.runtime.phase === "preparing";
			effects.push(
				effect({ type: "push", message: "taskUpdated", view: "shuttingDown" }),
				effect({ type: "gracefulAgentExit" }),
				// Same abort policy as removeWorktree below, and for the same reason:
				// nothing downstream may touch the worktree until the task's own
				// terminal tree is confirmed gone.
				effect({ type: "destroyTaskPty" }, "abort", teardownFailed),
				effect({ type: "killDevServer" }),
				effect({ type: "runCleanupScript", toStatus: terminalStatus, allowDerivedPath }),
				effect({ type: "captureCompletedDiffStats", allowDerivedPath }),
				// Once per terminal transition, never per agent reply: parsing a
				// transcript is milliseconds, writing its dump is megabytes.
				effect({ type: "dumpTaskConversations", allowDerivedPath }),
				// Last thing that runs INSIDE the worktree, so it never kills the
				// cleanup script or the diff capture above.
				effect({ type: "reapWorktreeProcesses", allowDerivedPath }),
			);
			if (state.facts.usesWorktrees) {
				effects.push(effect({ type: "removeWorktree", allowDerivedPath }, "abort", teardownFailed));
			} else if (state.facts.opsWorktree) {
				effects.push(effect({ type: "removeTaskWorkspace", allowDerivedPath: true }, "abort", teardownFailed));
			} else if (state.facts.attachedRepoInFolder) {
				effects.push(effect({ type: "removeAttachedWorktree", approvedAttachedRepo: event.approvedAttachedRepo ?? null }));
			}
		} else if (!skipCleanup && state.facts.opsWorktree) {
			// After a reset or a failed preparation the path is gone from the record, but the worktree may not be.
			effects.push(effect({ type: "removeTaskWorkspace", allowDerivedPath: true }, "abort", teardownFailed));
		}
		effects.push(
			effect({ type: "persistTerminalTask", status: terminalStatus, ...(event.launchSource ? { actor: event.launchSource } : {}) }, "abort"),
			effect({ type: "push", message: "taskUpdated", view: "current" }),
			effect({ type: "notifyStatusChange", from: oldStatus, to: terminalStatus }),
		);
		const facts = state.facts.hibernated === true ? { ...state.facts, hibernated: false } : state.facts;
		return {
			next: { ...state, column: target, runtime, facts },
			effects,
		};
	}

	const nextRuntime = state.runtime.phase === "idle" && ACTIVE_STATUSES.has(target.status) && state.facts.hasWorktree
		? { phase: "running" } as const
		: state.runtime;
	// A status change inside the custom column the card already sits in does not enter that column.
	const staysInCustomColumn = target.customColumnId !== null && target.customColumnId === state.column.customColumnId;
	const launchAgentNow = state.runtime.phase !== "preparing" && event.launchColumnAgent !== false && !staysInCustomColumn;
	const patch = event.target.status
		? (event.target.customColumnId === undefined ? "statusOnly" : "status")
		: "custom";
	return {
		next: { ...state, column: target, runtime: nextRuntime },
		effects: [
			...(event.taskPatch
				? [effect({ type: "persistTaskPatch", taskPatch: event.taskPatch }, "abort")]
				: []),
			effect({
				type: "persistColumn",
				column: target,
				...(patch === "status" && event.usageLimit ? { usageLimit: event.usageLimit } : {}),
				...(patch === "status" && event.turnFailure ? { turnFailure: event.turnFailure } : {}),
				patch,
				guards: event.guards,
				runtime: nextRuntime,
			}, "abort"),
			...needsYouSoundEffects(oldStatus, target, event),
			...questionsBadgeEffects(oldStatus, target, event),
			effect({ type: "clearMergeThrottle" }),
			effect({ type: "push", message: "taskUpdated", view: "current" }),
			effect({ type: "notifyStatusChange", from: oldStatus, to: target.status }),
			...(launchAgentNow ? [effect({ type: "launchColumnAgent", column: target })] : []),
		],
	};
}

/**
 * The confirmed reset to To Do: the cancellation teardown, in the same order and
 * with the same abort points, then one compare-and-set write that lands the card
 * in To Do. No status, runtime or pointer is persisted before that write (only
 * the recovery notes are), so a crash anywhere leaves an ordinary active task (or
 * one whose worktree is already gone) — never a half-reset card, and never a
 * marker another app version could misread.
 */
function resetTransition(
	state: LifecycleState,
	event: Extract<LifecycleEvent, { type: "resetRequested" }>,
): TransitionResult {
	if (state.runtime.phase === "preparing" || state.runtime.phase === "tearing-down") {
		return { next: state, effects: [effect({ type: "reject", message: RESET_BUSY_ERROR }, "abort")] };
	}
	const status = state.column.status;
	const needsReset = !TERMINAL_STATUSES.has(status)
		&& (ACTIVE_STATUSES.has(status) || state.facts.hasWorktree);
	const consentHolds = taskResetConsentMatches({
		worktreePath: state.facts.worktreePath ?? null,
		lifecycleStartedAt: state.facts.lifecycleStartedAt ?? null,
		attachedRepo: state.facts.attachedRepo ?? null,
	}, event.consent);
	if (!needsReset || !consentHolds) {
		return { next: state, effects: [effect({ type: "reject", message: RESET_CONSENT_STALE_ERROR }, "abort")] };
	}
	const failed: LifecycleEvent = { type: "resetFailed", error: "Task reset failed" };
	return {
		next: {
			...state,
			column: { status: "todo", customColumnId: null },
			runtime: { phase: "idle" },
			facts: { ...state.facts, hasWorktree: false, hibernated: false, worktreePath: null, lifecycleStartedAt: null },
		},
		effects: [
			effect({ type: "clearTaskRuntime" }),
			effect({ type: "releasePorts" }),
			effect({ type: "push", message: "taskUpdated", view: "shuttingDown" }),
			effect({ type: "gracefulAgentExit" }),
			effect({ type: "destroyTaskPty" }, "abort", failed),
			effect({ type: "killDevServer" }),
			effect({ type: "runCleanupScript", toStatus: "todo" }),
			// The discarded run's conversation is kept, exactly as on cancellation.
			effect({ type: "dumpTaskConversations" }),
			effect({ type: "reapWorktreeProcesses" }),
			...(state.facts.usesWorktrees
				? [effect({ type: "resetWorktree" }, "abort", failed)]
				// An owned Operations worktree goes like a git one; its branch is kept.
				: state.facts.opsWorktree
					? [effect({ type: "removeTaskWorkspace" }, "abort", failed)]
					: state.facts.attachedRepoInFolder
						? [effect({ type: "removeAttachedWorktree", approvedAttachedRepo: event.consent.approvedAttachedRepo })]
						: []),
			effect({ type: "persistResetTask", consent: event.consent }, "abort", failed),
			effect({ type: "push", message: "taskUpdated", view: "current" }),
			effect({ type: "notifyStatusChange", from: status, to: "todo" }),
		],
	};
}

/** Goes on with an approved start that the end of dev3 cut off, from the beginning and exactly as it was approved. */
function goOnTransition(state: LifecycleState, pending: PendingStart): TransitionResult {
	const interrupted = state.runtime.phase === "preparing" ? state.runtime.stage : "resolving-config";
	const runId = `${pending.runId.replace(/~\d+$/, "")}~${pending.tries + 1}`;
	const runtime: LifecycleRuntime = { phase: "preparing", stage: "resolving-config", runId, origin: pending.origin };
	const failed: LifecycleEvent = { type: "preparationFailed", runId, error: "Task preparation failed", origin: pending.origin, target: state.column };
	return {
		next: { ...state, runtime },
		effects: [
			effect({ type: "claimCutOffStart", runtime, pending }, "abort"),
			// After the claim, so a refusal ends this run. Folder and terminal stay: cleaning up would stop the moved agent.
			// The card goes back where it was reopened from: a start from To Do would drop its saved agents.
			...(TERMINAL_STATUSES.has(pending.origin.status) ? [effect({ type: "refuseMovedAgent" }, "abort", { ...failed, preserveWorkspace: true, preserveTerminal: true, returnTo: pending.origin })] : []),
			effect({ type: "push", message: "taskUpdated", view: "current" }),
			effect({ type: "releasePorts" }),
			effect({
				type: "prepareTask",
				runId,
				origin: pending.origin,
				target: state.column,
				isReopen: TERMINAL_STATUSES.has(pending.origin.status),
				awaitCompletion: false,
				columnReserved: true,
				successPatch: "activation",
				launch: pending.launch ?? undefined,
				afterCut: { setupBegan: interrupted === "running-setup" || interrupted === "launching-pty" },
			}, "abort", failed),
		],
	};
}

function bootTransition(
	state: LifecycleState,
	event: Extract<LifecycleEvent, { type: "bootObserved" }>,
): TransitionResult {
	const { worktreeExists, terminalAlive } = event.reality;
	if (state.runtime.phase === "idle") {
		if (ACTIVE_STATUSES.has(state.column.status) && worktreeExists && terminalAlive) {
			const runtime = { phase: "running" } as const;
			return {
				next: { ...state, runtime, facts: { ...state.facts, hasWorktree: worktreeExists } },
				effects: [effect({ type: "persistRuntime", runtime })],
			};
		}
		return unchanged({ ...state, facts: { ...state.facts, hasWorktree: worktreeExists } });
	}

	if (state.runtime.phase === "running") {
		if (terminalAlive) return unchanged({ ...state, facts: { ...state.facts, hasWorktree: worktreeExists } });
		const runtime = { phase: "idle" } as const;
		return {
			next: { ...state, runtime, facts: { ...state.facts, hasWorktree: worktreeExists } },
			effects: [effect({ type: "persistRuntime", runtime })],
		};
	}

	if (state.runtime.phase === "preparing") {
		if (terminalAlive && worktreeExists) {
			const runtime = { phase: "running" } as const;
			const taskPatch = event.reality.worktreePath
				? {
					worktreePath: event.reality.worktreePath,
					branchName: event.reality.branchName ?? null,
				}
				: undefined;
			return {
				next: { ...state, runtime, facts: { ...state.facts, hasWorktree: true } },
				effects: [effect({ type: "persistRuntime", runtime, taskPatch })],
			};
		}
		const cut = event.reality.cutOffStart;
		if (cut && "goOn" in cut && !terminalAlive) return goOnTransition(state, cut.goOn);
		const next: LifecycleState = {
			...state,
			column: { status: "todo", customColumnId: null },
			runtime: { phase: "idle" },
			facts: { ...state.facts, hasWorktree: worktreeExists },
		};
		return {
			next,
			effects: preparationFailureEffects(next, cut && "drop" in cut ? cut.drop : "Preparation interrupted by app restart", false),
		};
	}

	const terminalStatus = state.runtime.targetStatus;
	const teardownFailed = teardownFailureEvent(state.runtime.runId);
	// The app may have quit right after the teardown was recorded, with the ports still assigned.
	const releasePorts = effect({ type: "releasePorts" });
	const next: LifecycleState = {
		...state,
		column: { status: terminalStatus, customColumnId: null },
		runtime: { phase: "idle" },
		facts: { ...state.facts, hasWorktree: worktreeExists },
	};
	if (!worktreeExists) {
		return {
			next,
			effects: [
				releasePorts,
				effect({ type: "persistTerminalTask", status: terminalStatus, actor: "automation" }, "abort"),
				effect({ type: "push", message: "taskUpdated", view: "current" }),
			],
		};
	}
	return {
		next,
		effects: [
			effect({ type: "gracefulAgentExit" }),
			effect({ type: "destroyTaskPty" }, "abort", teardownFailed),
			effect({ type: "killDevServer" }),
			effect({ type: "runCleanupScript", toStatus: terminalStatus, allowDerivedPath: true }),
			effect({ type: "captureCompletedDiffStats", allowDerivedPath: true }),
			// The app may have quit while this archive waited for others.
			effect({ type: "dumpTaskConversations", allowDerivedPath: true }),
			effect({ type: "reapWorktreeProcesses", allowDerivedPath: true }),
			// Not earlier: stopping the dev server finds its detached processes by these ports.
			releasePorts,
			...(state.facts.usesWorktrees
				? [effect({ type: "removeWorktree", allowDerivedPath: true }, "abort", teardownFailed)]
				: state.facts.opsWorktree
					? [effect({ type: "removeTaskWorkspace", allowDerivedPath: true }, "abort", teardownFailed)]
					: state.facts.attachedRepoInFolder
						// Boot recovery has no approval to show: only an already-removed worktree is settled.
						? [effect({ type: "removeAttachedWorktree", approvedAttachedRepo: null })]
						: []),
			effect({ type: "persistTerminalTask", status: terminalStatus, actor: "automation" }, "abort"),
			effect({ type: "push", message: "taskUpdated", view: "current" }),
		],
	};
}

/**
 * A live terminal was observed for this task. The only state it corrects is the
 * one a boot probe left behind: an active task, worktree intact, runtime `idle`
 * because its session died with the app. Every other phase is mid-flight work
 * that owns its own runtime and must not be overwritten from here.
 */
function attachTransition(state: LifecycleState): TransitionResult {
	if (state.runtime.phase !== "idle") return unchanged(state);
	if (state.facts.hibernated === true) return unchanged(state);
	if (!ACTIVE_STATUSES.has(state.column.status) || !state.facts.hasWorktree) return unchanged(state);
	const runtime = { phase: "running" } as const;
	return {
		next: { ...state, runtime },
		effects: [
			effect({ type: "persistRuntime", runtime }),
			effect({ type: "push", message: "taskUpdated", view: "current" }),
		],
	};
}

export function transition(state: LifecycleState, event: LifecycleEvent): TransitionResult {
	switch (event.type) {
		case "moveRequested":
			return moveTransition(state, event);
		case "hibernateRequested": {
			// Already frozen: a repeat request is a no-op, not an error. Hibernating
			// the same task again over its life is a normal recurring move.
			if (state.facts.hibernated === true) return unchanged(state);
			if (!ACTIVE_STATUSES.has(state.column.status)) {
				return {
					next: state,
					effects: [effect({ type: "reject", message: HIBERNATE_INACTIVE_ERROR }, "abort")],
				};
			}
			// Freezing must never race a session the app is still building or
			// tearing down; the phases own their own worktree and terminal tree.
			if (state.runtime.phase === "preparing" || state.runtime.phase === "tearing-down") {
				return {
					next: state,
					effects: [effect({ type: "reject", message: HIBERNATE_BUSY_ERROR }, "abort")],
				};
			}
			const runtime = { phase: "idle" } as const;
			const column = parkedColumn(state.column);
			const moved = column !== state.column;
			return {
				next: {
					...state,
					column,
					runtime,
					facts: { ...state.facts, hibernated: true },
				},
				effects: [
					effect({ type: "clearTaskRuntime" }),
					effect({ type: "gracefulAgentExit" }),
					// Same abort policy as every other teardown: nothing downstream may
					// touch the worktree until the task's terminal tree is confirmed gone.
					effect({ type: "destroyTaskPty" }, "abort"),
					effect({ type: "killDevServer" }),
					// Only a manual Hibernate authorizes killing unrelated cwd holders; a terminal
					// restart must spare an IDE terminal or a dev server started by hand.
					...(event.inactivity || event.forTerminalRestart ? [] : [effect({ type: "reapWorktreeProcesses" })]),
					effect({ type: "releasePorts" }),
					effect({
						type: "persistRuntime",
						runtime,
						...(moved ? { column } : {}),
						taskPatch: { hibernated: true },
					}, "abort"),
					effect({ type: "push", message: "taskUpdated", view: "current" }),
				],
			};
		}
		case "resetRequested":
			return resetTransition(state, event);
		case "resetFailed":
		case "deleteFailed":
			return {
				next: state,
				effects: [
					effect({ type: "push", message: "taskUpdated", view: "current" }),
					effect({ type: "reject", message: event.error }, "abort"),
				],
			};
		case "wakeRequested": {
			if (state.facts.hibernated !== true) return unchanged(state);
			// Data hibernated by an older build may still sit in a working column.
			const column = parkedColumn(state.column);
			const moved = column !== state.column;
			return {
				next: { ...state, column, facts: { ...state.facts, hibernated: false } },
				effects: [
					moved
						? effect({
							type: "persistRuntime",
							runtime: state.runtime,
							column,
							taskPatch: { hibernated: false },
						}, "abort")
						: effect({ type: "persistTaskPatch", taskPatch: { hibernated: false } }, "abort"),
					effect({ type: "push", message: "taskUpdated", view: "current" }),
				],
			};
		}
		case "deleteRequested": {
			const failed: LifecycleEvent = { type: "deleteFailed", error: "Task delete failed" };
			const tearsDown = ACTIVE_STATUSES.has(state.column.status) || state.facts.hasWorktree;
			const effects: LifecycleEffect[] = [
				effect({ type: "clearTaskRuntime" }),
				...(state.runtime.phase === "preparing"
					? [effect({ type: "cancelPreparationProcesses" })]
					: []),
				effect({ type: "releasePorts" }),
				// Teardown takes seconds: show "Shutting down" now, as cancel does, so the delete never looks ignored.
				...(tearsDown ? [effect({ type: "push", message: "taskUpdated", view: "shuttingDown" })] : []),
				effect({ type: "gracefulAgentExit" }),
				// A failed terminal teardown aborts before cleanup, workspace removal,
				// and the record delete — the task stays deletable once the tree is gone.
				effect({ type: "destroyTaskPty" }, "abort", failed),
			];
			if (tearsDown) {
				effects.push(
					effect({ type: "killDevServer" }),
					effect({
						type: "runCleanupScript",
						toStatus: "deleted",
						allowDerivedPath: state.runtime.phase === "preparing",
					}),
					effect({
						type: "reapWorktreeProcesses",
						allowDerivedPath: state.runtime.phase === "preparing",
					}),
					effect({
						type: "removeTaskWorkspace",
						allowDerivedPath: state.runtime.phase === "preparing" || !!state.facts.opsWorktree,
					}),
				);
			} else if (state.facts.opsWorktree) {
				effects.push(effect({ type: "removeTaskWorkspace", allowDerivedPath: true }));
			}
			effects.push(
				effect({ type: "deleteTaskRecord" }, "abort", failed),
				// Without it a deleted task lingers in every list the deleting view does not own.
				effect({ type: "push", message: "taskRemoved" }),
			);
			return { next: state, effects };
		}
		case "preparationStageChanged": {
			if (state.runtime.phase !== "preparing" || state.runtime.runId !== event.runId) return unchanged(state);
			const runtime = { ...state.runtime, stage: event.stage };
			return {
				next: { ...state, runtime },
				effects: [
					effect({ type: "persistPreparationStage", stage: event.stage, runId: event.runId }, "abort", {
						type: "preparationFailed",
						runId: event.runId,
						error: "Failed to persist preparation stage",
						origin: state.runtime.origin,
						target: state.column,
					}),
					effect({ type: "push", message: "taskUpdated", view: "current" }),
				],
			};
		}
		case "preparationSucceeded": {
			const currentRunMatches = state.runtime.phase === "preparing" && state.runtime.runId === event.runId;
			if (!currentRunMatches) return unchanged(state);
			const runtime = { phase: "running" } as const;
			return {
				next: {
					...state,
					runtime,
					facts: { ...state.facts, hasWorktree: true },
				},
				effects: [
					effect({
						type: "persistColumn",
						column: state.column,
						patch: event.mode,
						runtime,
						worktreePath: event.worktreePath,
						branchName: event.branchName,
						retry: true,
						expectedRunId: event.runId,
					}, "abort", {
						// The agent already runs: a failed write must not become a teardown.
						type: "preparedPersistFailed",
						runId: event.runId,
						error: "Failed to persist prepared task",
					}),
					// Pulling a task back out of Completed is an explicit "I want to do more
					// here" — the branch is still merged, so without this the merge poller
					// re-offers completion seconds later (issue: prompt on reopen). Only
					// this head is silenced: work merged after the reopen prompts again.
					...(TERMINAL_STATUSES.has(event.origin.status) && state.facts.usesWorktrees
						? [effect({ type: "dismissMergePromptForCurrentHead" })]
						: []),
					effect({ type: "push", message: "taskUpdated", view: "current" }),
					...(!event.columnReserved
						? [effect({ type: "notifyStatusChange", from: event.origin.status, to: state.column.status })]
						: []),
					effect({ type: "queueLaunchPrompt", runId: event.runId, withDescription: event.origin.status === "todo" }),
					effect({ type: "launchColumnAgent", column: state.column }),
				],
			};
		}
		case "preparationFailed": {
			const runMatches = state.runtime.phase === "preparing" && state.runtime.runId === event.runId;
			const compensationMatches = event.compensating === true && event.origin !== undefined && (
				(state.column.status === event.origin.status
					&& state.column.customColumnId === event.origin.customColumnId)
				|| (event.target !== undefined
					&& state.column.status === event.target.status
					&& state.column.customColumnId === event.target.customColumnId)
			);
			if (!runMatches && !compensationMatches) return unchanged(state);
			return {
				next: {
					...state,
					column: event.returnTo ?? { status: "todo", customColumnId: null },
					runtime: { phase: "idle" },
				},
				effects: preparationFailureEffects(state, event.error, true, event.preserveWorkspace === true, event.preserveTerminal === true, event.returnTo),
			};
		}
		case "preparedPersistFailed": {
			// The compensation sees the stored card: only this run, still preparing there, is stuck.
			if (state.runtime.phase !== "preparing" || state.runtime.runId !== event.runId) return unchanged(state);
			return {
				next: state,
				effects: [effect({ type: "retryPreparedSave", runId: event.runId })],
			};
		}
		case "preparationCancelled": {
			if (state.runtime.phase !== "preparing" || state.runtime.runId !== event.runId) return unchanged(state);
			const effects = preparationFailureEffects(state, null, false);
			return {
				next: {
					...state,
					column: { status: "todo", customColumnId: null },
					runtime: { phase: "idle" },
				},
				effects,
			};
		}
		case "teardownFailed": {
			if (state.runtime.phase !== "tearing-down" || state.runtime.runId !== event.runId) return unchanged(state);
			// Marked failed so the task's surfaces stop showing "Shutting down…" and offer recovery.
			const runtime: LifecycleRuntime = { ...state.runtime, failed: true };
			return {
				next: { ...state, runtime },
				effects: [
					effect({ type: "persistRuntime", runtime }),
					effect({ type: "push", message: "taskUpdated", view: "current" }),
					effect({ type: "reject", message: event.error }, "abort"),
				],
			};
		}
		case "mergeDetected": {
			if (!MERGE_ELIGIBLE_STATUSES.has(state.column.status) || !state.facts.hasWorktree) return unchanged(state);
			const manualCompletion = state.facts.manualCompletion === true;
			const noticeOnly = manualCompletion || !event.suggestCompletion;
			const blocked = noticeOnly
				? mergeReservationBlocked(state, event.fingerprint, event.detectedAt)
				: mergePromptBlocked(state, event.fingerprint, event.precise, event.detectedAt);
			if (blocked) return unchanged(state);
			const reservation = {
				fingerprint: event.fingerprint,
				reservedAt: Date.parse(event.detectedAt),
			};
			return {
				next: {
					...state,
					facts: {
						...state.facts,
						...(!noticeOnly ? {
							mergeCompletionPrompt: {
								fingerprint: event.fingerprint,
								promptedAt: event.detectedAt,
								dismissedAt: null,
								precise: event.precise,
							},
						} : {}),
						mergePromptReservation: reservation,
					},
				},
				effects: [
					...(!noticeOnly ? [effect({
						type: "persistMergePrompt",
						fingerprint: event.fingerprint,
						precise: event.precise,
						promptedAt: event.detectedAt,
					}, "abort")] : []),
					effect({
						type: "reserveMergePrompt",
						fingerprint: event.fingerprint,
						reservedAt: Date.parse(event.detectedAt),
					}),
					effect({
						type: "push",
						message: "branchMerged",
						payload: { finding: event, noticeOnly, shouldNotify: noticeOnly && !manualCompletion },
					}),
				],
			};
		}
		case "mergePromptPrepared": {
			const noticeOnly = state.facts.manualCompletion === true || !event.suggestCompletion;
			const blocked = noticeOnly
				? mergeReservationBlocked(state, event.fingerprint, event.promptedAt, event.force)
				: mergePromptBlocked(state, event.fingerprint, event.precise, event.promptedAt, event.force);
			if (blocked) {
				return unchanged(state);
			}
			return {
				next: {
					...state,
					facts: {
						...state.facts,
						...(!noticeOnly ? {
							mergeCompletionPrompt: {
								fingerprint: event.fingerprint,
								promptedAt: event.promptedAt,
								dismissedAt: null,
								precise: event.precise,
							},
						} : {}),
						mergePromptReservation: {
							fingerprint: event.fingerprint,
							reservedAt: Date.parse(event.promptedAt),
						},
					},
				},
				effects: [
					...(!noticeOnly ? [effect({
						type: "persistMergePrompt",
						fingerprint: event.fingerprint,
						precise: event.precise,
						promptedAt: event.promptedAt,
					}, "abort")] : []),
					effect({
						type: "reserveMergePrompt",
						fingerprint: event.fingerprint,
						reservedAt: Date.parse(event.promptedAt),
					}),
				],
			};
		}
		case "mergePromptDismissed":
			return {
				next: state,
				effects: [
					effect({
						type: "persistMergeDismissal",
						fingerprint: event.fingerprint,
						precise: event.precise,
						dismissedAt: event.dismissedAt,
					}, "abort"),
					effect({ type: "push", message: "mergePromptResolved", payload: event }),
				],
			};
		case "prIdentityDiscovered":
			return {
				next: { ...state, facts: { ...state.facts, hasPrIdentity: true } },
				effects: [
					effect({
						type: "persistPrStatus",
						payload: { prNumber: event.prNumber, prUrl: event.prUrl },
					}, "abort"),
					effect({ type: "push", message: "taskUpdated", view: "current" }),
				],
			};
		case "prDetected": {
			if (!activitiesFor(state).includes("prWatch")) return unchanged(state);
			const nextFacts = { ...state.facts };
			const effects: LifecycleEffect[] = [
				effect({ type: "persistPrStatus", payload: event.persistence }),
				effect({ type: "push", message: "taskPrStatus", payload: event.payload }),
			];
			if (event.signalKey !== undefined && event.signalKey !== state.facts.prSignalKey) {
				effects.push(effect({ type: "setPrSignalKey", signalKey: event.signalKey }));
				if (event.signalKey) nextFacts.prSignalKey = event.signalKey;
				else delete nextFacts.prSignalKey;
				if (event.signalKey && event.signalReason) {
					effects.push(effect({ type: "raisePrAttention", reason: event.signalReason }));
				}
			}
			// A hibernated task refuses every column move, so promoting it here would be
			// rejected on every poll. Defer: the first poll after wake promotes it.
			if (
				state.column.status === "review-by-user"
				&& event.openNonDraft
				&& !state.facts.prPromoted
				&& state.facts.hibernated !== true
			) {
				effects.push(effect({
					type: "sendEvent",
					event: {
						type: "moveRequested",
						target: { status: "review-by-colleague" },
						cause: "pr-promotion",
						guards: { ifStatus: "review-by-user" },
					},
				}));
			}
			return { next: { ...state, facts: nextFacts }, effects };
		}
		case "columnAgentFailed":
			if (state.column.status === "review-by-ai" && state.column.customColumnId === null) {
				// A card that hops back to Your Review on its own with no message reads as
				// "AI Review does nothing", so the failure must be reported. It rides ON
				// the fallback move instead of being pushed here, because the move's own
				// column write can be rejected or fail — and a toast claiming the task
				// moved when it did not is a worse bug than silence.
				const { type: _type, ...failure } = event;
				return {
					next: state,
					effects: [
						effect({
							type: "sendEvent",
							event: {
								type: "moveRequested",
								target: { status: "review-by-user", customColumnId: null },
								cause: "column-agent-fallback",
								guards: { ifStatus: "review-by-ai" },
								columnAgentFailure: failure,
							},
						}),
					],
				};
			}
			return {
				next: state,
				effects: [effect({ type: "push", message: "columnAgentFailed", payload: event })],
			};
		case "bootObserved":
			return bootTransition(state, event);
		case "terminalAttached":
			return attachTransition(state);
	}
}

export type LifecycleActivity = "mergeWatch" | "prWatch";

export function activitiesFor(state: LifecycleState): LifecycleActivity[] {
	if (!state.facts.hasWorktree || !state.facts.usesWorktrees) return [];
	const activities: LifecycleActivity[] = [];
	if (MERGE_ELIGIBLE_STATUSES.has(state.column.status)) activities.push("mergeWatch");
	if (
		!TERMINAL_STATUSES.has(state.column.status)
		&& (state.facts.hasPrIdentity
			|| (state.facts.peerReviewEnabled && (state.column.status === "review-by-user" || state.column.status === "review-by-colleague")))
	) {
		activities.push("prWatch");
	}
	return activities;
}
