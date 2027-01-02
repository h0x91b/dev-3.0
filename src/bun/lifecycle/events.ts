import type { PendingStart, PreparationLaunch, StartAsker } from "../../shared/pending-start";
import type { AppRPCSchema, ColumnAgentFailureReason, ColumnAgentIdentity, PreparingStage, Task, TaskResetConsent, TaskStatus } from "../../shared/types";

export interface LifecycleColumn {
	status: TaskStatus;
	customColumnId: string | null;
}

export type LifecycleRuntime =
	| { phase: "idle" }
	| { phase: "running" }
	| {
		phase: "preparing";
		stage: PreparingStage;
		runId: string;
		origin: LifecycleColumn;
	}
	| {
		phase: "tearing-down";
		targetStatus: "completed" | "cancelled";
		runId: string;
		/** The run stopped on an error and waits for a retry; nothing is tearing down now. */
		failed?: true;
	};

export interface LifecycleFacts {
	hasWorktree: boolean;
	/** The fields a reset consent is bound to (see `TaskResetConsent`). */
	worktreePath?: string | null;
	lifecycleStartedAt?: string | null;
	attachedRepo?: string | null;
	/** False on virtual boards and on projects with the git workflow off. */
	usesWorktrees: boolean;
	/** An Operations task working in a worktree of its attached repo: completion removes it like a git task's. */
	opsWorktree?: boolean;
	/** A plain Operations task whose attached repo lies in its own folder: closing it removes a linked worktree there. */
	attachedRepoInFolder?: boolean;
	hasPrIdentity: boolean;
	/** The task is an unfinished draft: no activation path may start it. */
	draft?: boolean;
	/** The task is hibernated: frozen in place, no column change is accepted. */
	hibernated?: boolean;
	peerReviewEnabled: boolean;
	manualCompletion?: boolean;
	mergeCompletionPrompt?: Task["mergeCompletionPrompt"];
	mergePromptReservation?: { fingerprint: string; reservedAt: number };
	prPromoted?: boolean;
	prSignalKey?: string;
}

export interface LifecycleState {
	column: LifecycleColumn;
	runtime: LifecycleRuntime;
	facts: LifecycleFacts;
}

export interface MoveGuards {
	ifStatus?: string;
	ifStatusNot?: string;
}

export type { PreparationLaunch } from "../../shared/pending-start";

export type LifecycleTaskPatch = Partial<Pick<
	Task,
	| "groupId"
	| "variantIndex"
	| "agentId"
	| "configId"
	| "foreignBypass"
	| "accountId"
	| "accountLabel"
	| "accountPick"
	| "harnessPayment"
	| "bedrockProfile"
	| "harnessThinkingLevel"
	| "existingBranch"
	| "worktreePath"
	| "branchName"
	| "scheduledLaunch"
	| "preparationError"
	| "hibernated"
>>;

export type LifecycleEvent =
	| {
		type: "moveRequested";
		target: { status?: TaskStatus; customColumnId?: string | null };
		cause?: "pr-promotion" | "column-agent-fallback";
		/**
		 * Set on a `column-agent-fallback` move: the failure that caused it, reported
		 * to the user only once this move's own column write has actually landed.
		 */
		columnAgentFailure?: Omit<Extract<LifecycleEvent, { type: "columnAgentFailed" }>, "type">;
		enforceAllowedTransition?: boolean;
		guards?: MoveGuards;
		force?: boolean;
		/** The attached repo the user's dialog checked; a close removes a worktree in the task folder only if it is this one. */
		approvedAttachedRepo?: string | null;
		clientPlayedSound?: boolean;
		/** The batch id of the bulk approval this move answers: the whole batch chimes once. */
		soundBatchId?: string;
		/** The move raises no questions badge: the caller raises its own, or the user just acted. */
		skipQuestionsBadge?: boolean;
		usageLimit?: Task["usageLimit"];
		turnFailure?: Task["turnFailure"];
		launchColumnAgent?: boolean;
		/**
		 * The move is a deliberate start from outside the task (quick shell, a
		 * `dev3 task move` with no task context). A To Do task activates only
		 * with this or with `preparation`; hooks never set either.
		 */
		explicitLaunch?: boolean;
		/** Who asked: for the start of an agent, or for the completion of the task. */
		launchSource?: PendingStart["launchSource"];
		runId?: string;
		taskPatch?: LifecycleTaskPatch;
		preparation?: {
			launch: PreparationLaunch;
			awaitCompletion: boolean;
			publishColumn: boolean;
			/** The agent that asked for this start. */
			asker?: StartAsker;
		};
	}
	| { type: "deleteRequested" }
	/** A delete step aborted: clears the pushed "Shutting down" view so the task can be deleted again. */
	| { type: "deleteFailed"; error: string }
	/**
	 * Confirmed reset to To Do. Only the UI's post-confirm RPC and an approved
	 * `reset` agent request dispatch it; nothing infers consent from a move.
	 */
	| { type: "resetRequested"; consent: TaskResetConsent }
	| { type: "resetFailed"; error: string }
	| {
		type: "hibernateRequested";
		inactivity?: { lastActivityAt: number; timeoutMinutes: number };
		/** Restart terminals parks the task around a tmux restart: only its tmux children may die. */
		forTerminalRestart?: true;
	}
	| { type: "wakeRequested" }
	| {
		type: "preparationStageChanged";
		runId: string;
		stage: PreparingStage;
	}
	| {
		type: "preparationSucceeded";
		runId: string;
		worktreePath: string;
		branchName: string | null;
		origin: LifecycleColumn;
		target: LifecycleColumn;
		mode: "activation" | "preparation";
		columnReserved?: boolean;
	}
	| {
		type: "preparationFailed";
		runId: string;
		error: string;
		origin?: LifecycleColumn;
		target?: LifecycleColumn;
		compensating?: boolean;
		/**
		 * createWorktree refused to reclaim a leftover holding work
		 * (`WorkspaceReclaimRefusedError`): the failure must not run the cleanup
		 * script or remove the worktree/branch it just protected.
		 */
		preserveWorkspace?: boolean;
		/** The refusal found this task's terminal still running: it is not this run's to stop. */
		preserveTerminal?: boolean;
		/** The run was refused before it started anything: the card goes back here with its saved agents, not to To Do. */
		returnTo?: LifecycleColumn;
	}
	| {
		/** The prepared task could not be saved, while its agent already runs: it is kept, never torn down. */
		type: "preparedPersistFailed";
		runId: string;
		error: string;
	}
	| {
		type: "preparationCancelled";
		runId: string;
	}
	| {
		type: "teardownFailed";
		runId: string;
		error: string;
	}
	| {
		type: "mergeDetected";
		branchName: string;
		/** What the offer names as landed when it is not the branch: a review task's reviewed PR. */
		label?: string;
		fingerprint: string;
		precise: boolean;
		detectedAt: string;
		suggestCompletion: boolean;
	}
	| {
		type: "mergePromptPrepared";
		fingerprint: string;
		precise: boolean;
		promptedAt: string;
		suggestCompletion: boolean;
		force?: boolean;
	}
	| {
		type: "mergePromptDismissed";
		fingerprint: string;
		precise: boolean;
		dismissedAt: string;
	}
	| {
		type: "prIdentityDiscovered";
		prNumber: number;
		prUrl: string;
	}
	| {
		type: "prDetected";
		openNonDraft: boolean;
		payload: AppRPCSchema["bun"]["messages"]["taskPrStatus"];
		persistence?: {
			prNumber: number;
			prUrl: string;
			cache: NonNullable<Task["prStatusCache"]>;
		};
		signalKey?: string | null;
		signalReason?: string;
	}
	| {
		type: "columnAgentFailed";
		column: ColumnAgentIdentity;
		error: string;
		/** Set only for a failure the app recognises, so the UI can localize it. */
		reason?: ColumnAgentFailureReason;
	}
	| {
		type: "bootObserved";
		reality: {
			worktreeExists: boolean;
			/** The task's terminal session is live on ITS backend (tmux or native). */
			terminalAlive: boolean;
			worktreePath?: string | null;
			branchName?: string | null;
			/** A start cut off by the end of dev3: go on with it, or why not. */
			cutOffStart?: { goOn: PendingStart } | { drop: string };
		};
	}
	/**
	 * A terminal session for this task is live again — it was just launched,
	 * reattached, or found alive when the task was opened. Lets the runtime hint
	 * a boot probe wrote as `idle` (the app was force-quit, the session died with
	 * it) go back to `running`, so the task stops rendering as disconnected.
	 */
	| { type: "terminalAttached" };
