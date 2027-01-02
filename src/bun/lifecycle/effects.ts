import type { TaskSoundStatus } from "../../shared/task-sound-statuses";
import type { AppRPCSchema, CompletedDiffStats, Task, TaskResetConsent, TaskStatus } from "../../shared/types";
import type { LifecycleColumn, LifecycleEvent, LifecycleRuntime, LifecycleTaskPatch, PreparationLaunch } from "./events";

import type { PendingStart, StartAsker } from "../../shared/pending-start";

type BunMessagePayload<Name extends keyof AppRPCSchema["bun"]["messages"]> =
	AppRPCSchema["bun"]["messages"][Name];

export const LIFECYCLE_PUSH_MESSAGES = [
	"taskUpdated",
	"taskRemoved",
	"taskSound",
	"taskPreparationFailed",
	"columnAgentFailed",
	"branchMerged",
	"taskPrStatus",
	"mergePromptResolved",
] as const satisfies readonly (keyof AppRPCSchema["bun"]["messages"])[];

export type LifecyclePushMessage = (typeof LIFECYCLE_PUSH_MESSAGES)[number];
export type EffectErrorPolicy = "continue" | "abort";

interface EffectPolicy {
	onError: EffectErrorPolicy;
	compensatingEvent?: LifecycleEvent;
}

type LifecyclePushEffect = (
	| { type: "push"; message: "taskUpdated"; view: "current" | "shuttingDown" }
	| { type: "push"; message: "taskRemoved" }
	| { type: "push"; message: "taskPreparationFailed"; payload: { error: string | null; reopenRefused?: true } }
	| {
		type: "push";
		message: "branchMerged";
		payload: {
			finding: Extract<LifecycleEvent, { type: "mergeDetected" }>;
			noticeOnly: boolean;
			shouldNotify: boolean;
		};
	}
	| {
		type: "push";
		message: "taskPrStatus";
		payload: BunMessagePayload<"taskPrStatus">;
	}
	| {
		type: "push";
		message: "columnAgentFailed";
		/** `movedTo` is set when the machine also parks the task in another column. */
		payload: Extract<LifecycleEvent, { type: "columnAgentFailed" }> & { movedTo?: TaskStatus };
	}
	| {
		type: "push";
		message: "mergePromptResolved";
		payload: Extract<LifecycleEvent, { type: "mergePromptDismissed" }>;
	}
) & EffectPolicy;

export type LifecycleEffect =
	| ({ type: "reject"; message: string } & EffectPolicy)
	/** Fails while an agent of the task still runs in a pane moved to another tmux session. Writes nothing. */
	| ({ type: "refuseMovedAgent" } & EffectPolicy)
	| ({ type: "clearMergeThrottle" } & EffectPolicy)
	| ({ type: "reserveMergePrompt"; fingerprint: string; reservedAt: number } & EffectPolicy)
	| ({ type: "setPrPromoted"; promoted: boolean } & EffectPolicy)
	| ({ type: "setPrSignalKey"; signalKey: string | null } & EffectPolicy)
	| ({ type: "clearTaskRuntime" } & EffectPolicy)
	| ({ type: "cancelPreparationProcesses" } & EffectPolicy)
	| ({ type: "releasePorts" } & EffectPolicy)
	| ({ type: "sendEvent"; event: LifecycleEvent } & EffectPolicy)
	| ({
		type: "persistRuntime";
		runtime: LifecycleRuntime;
		column?: LifecycleColumn;
		expectedColumn?: LifecycleColumn;
		taskPatch?: LifecycleTaskPatch;
		/** Kept with the preparation it starts, so a cut-off one can go on. */
		start?: { launch: PreparationLaunch | null; origin: LifecycleColumn; asker?: StartAsker; launchSource?: PendingStart["launchSource"] };
	} & EffectPolicy)
	/** Boot: takes over a cut-off start as run `runId`, once; stops when the card has moved on or another dev3 took it. */
	| ({ type: "claimCutOffStart"; runtime: LifecycleRuntime; pending: PendingStart } & EffectPolicy)
	| ({ type: "persistTaskPatch"; taskPatch: LifecycleTaskPatch } & EffectPolicy)
	| ({
		type: "prepareTask";
		runId: string;
		origin: LifecycleColumn;
		target: LifecycleColumn;
		isReopen: boolean;
		awaitCompletion: boolean;
		columnReserved: boolean;
		successPatch: "activation" | "preparation";
		launch?: PreparationLaunch;
		/** The run before was cut off: what it left is cleared first. `setupBegan`: its setup script may have run. */
		afterCut?: { setupBegan: boolean };
	} & EffectPolicy)
	| ({ type: "gracefulAgentExit" } & EffectPolicy)
	| ({ type: "destroyTaskPty" } & EffectPolicy)
	| ({ type: "killDevServer" } & EffectPolicy)
	| ({ type: "runCleanupScript"; toStatus: TaskStatus | "deleted"; allowDerivedPath?: boolean } & EffectPolicy)
	| ({ type: "captureCompletedDiffStats"; allowDerivedPath?: boolean } & EffectPolicy)
	| ({ type: "dumpTaskConversations"; allowDerivedPath?: boolean } & EffectPolicy)
	| ({ type: "reapWorktreeProcesses"; allowDerivedPath?: boolean } & EffectPolicy)
	/**
	 * `failureCleanup`: the preparation-failure path — a branch is deleted only when
	 * no commit is reachable from it alone, and nothing runs when the preceding
	 * `judgeFailureWorkspace` found work to keep.
	 */
	| ({ type: "removeWorktree"; allowDerivedPath?: boolean; failureCleanup?: boolean } & EffectPolicy)
	/** Preparation failure only: may the (derived) worktree folder be destroyed? */
	| ({ type: "judgeFailureWorkspace" } & EffectPolicy)
	| ({ type: "removeTaskWorkspace"; allowDerivedPath?: boolean } & EffectPolicy)
	/** Close or reset of a plain Operations task: drop a linked worktree it made in its own folder; the branch stays. */
	| ({ type: "removeAttachedWorktree"; approvedAttachedRepo: string | null } & EffectPolicy)
	/** Reset only: remove the worktree, delete only branches dev3 owns, note each first. */
	| ({ type: "resetWorktree" } & EffectPolicy)
	/** Reset only: the single compare-and-set write that lands the card in To Do. */
	| ({ type: "persistResetTask"; consent: TaskResetConsent } & EffectPolicy)
	| ({ type: "deleteTaskRecord" } & EffectPolicy)
	| ({
		type: "persistColumn";
		usageLimit?: Task["usageLimit"];
		turnFailure?: Task["turnFailure"];
		column: LifecycleColumn;
		patch: "status" | "statusOnly" | "custom" | "activation" | "preparation";
		guards?: { ifStatus?: string; ifStatusNot?: string };
		writeOptions?: "none";
		runtime?: LifecycleRuntime;
		worktreePath?: string;
		branchName?: string | null;
		/** The write after a live session: retried, each attempt time-boxed (`PREPARED_PERSIST_*` in the executor). */
		retry?: true;
		/** Written only while the stored card is still preparing this run: a late attempt never lands on a newer one. */
		expectedRunId?: string;
	} & EffectPolicy)
	| ({
		type: "persistTerminalTask";
		status: "completed" | "cancelled";
		/** Who asked for it; absent means a person. */
		actor?: import("../../shared/telemetry-agent").LaunchSource;
		completedDiffStats?: CompletedDiffStats;
	} & EffectPolicy)
	| ({ type: "persistPreparationStage"; stage: string; runId: string } & EffectPolicy)
	| ({ type: "persistPreparationFailure"; error: string | null; column?: LifecycleColumn } & EffectPolicy)
	| ({ type: "persistMergePrompt"; fingerprint: string; precise: boolean; promptedAt?: string } & EffectPolicy)
	| ({ type: "persistMergeDismissal"; fingerprint: string; precise: boolean; dismissedAt: string } & EffectPolicy)
	// Same dismissal, but for the head only the executor can fingerprint because
	// it has to read git HEAD in the worktree.
	| ({ type: "dismissMergePromptForCurrentHead" } & EffectPolicy)
	| ({ type: "persistPrStatus"; payload: unknown } & EffectPolicy)
	| ({ type: "launchColumnAgent"; column: LifecycleColumn } & EffectPolicy)
	/** A dev3 variant settles its launch: `withDescription` (a fresh start from To Do) queues the description as its first message. */
	| ({ type: "queueLaunchPrompt"; runId: string; withDescription: boolean } & EffectPolicy)
	| ({ type: "notifyStatusChange"; from: TaskStatus; to: TaskStatus } & EffectPolicy)
	| ({ type: "raisePrAttention"; reason: string } & EffectPolicy)
	/** A red badge on the card, with the reason the user needs to act on. */
	/** Badge once, show the running agent, and save the recorded success again after a pause. */
	| ({ type: "retryPreparedSave"; runId: string } & EffectPolicy)
	/** `batchId`: moves one bulk approval made together share one chime. */
	| ({ type: "emitTaskSound"; status: TaskSoundStatus; batchId?: string } & EffectPolicy)
	| ({ type: "raiseQuestionsAttention" } & EffectPolicy)
	| LifecyclePushEffect;
