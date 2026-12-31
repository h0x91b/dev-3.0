/**
 * A task start that is still being prepared, as it was approved, so that dev3 can go on with it after a quit or a
 * crash (decisions/2026/12/27/cut-off-start-goes-on.md). Older builds ignore both fields.
 */
import type { ApprovalReason } from "./approval-reason";
import type { ExternalSenderRequester } from "./external-senders";
import type { AgentMessageSource, LaunchVariant, TaskStatus } from "./types";

/** The first try and the ones after a cut; then the task goes back to To Do. */
export const MAX_START_TRIES = 3;

/** What `prepareTask` launches. */
export interface PreparationLaunch {
	label: string;
	agentId: string | null;
	configId: string | null;
	existingBranch?: string;
	variantBranchName?: string;
}

/** The tasks of one bulk start that were not asked about yet, with what the call said for all of them. */
export interface StartRest {
	refs: string[];
	/** The board the refs are looked up on; null: every board. */
	projectId: string | null;
	/** How many tasks the whole call named. */
	size: number;
	targetStatus: TaskStatus;
	suggested: LaunchVariant | null;
	reason?: ApprovalReason;
}

/** Who asked for the start, so the outcome reaches them after a restart too. */
export interface StartAsker {
	source: AgentMessageSource | ExternalSenderRequester;
	/** The launched agent gets a note saying who started it. */
	handoff: boolean;
	/** The asker's own text for that note (`--handoff-file`). */
	note: string | null;
	rest?: StartRest;
}

export interface PendingStart {
	launchSource?: import("./telemetry-agent").LaunchSource;
	/** The preparation run it belongs to: any other run on the task makes it void. */
	runId: string;
	tries: number;
	launch: PreparationLaunch | null;
	/** The column the task started from: To Do, or a finished one for a reopen. */
	origin: { status: TaskStatus; customColumnId: string | null };
	/** What was approved, to tell a task that was changed since. */
	approved: { task: string; agentId: string | null; configId: string | null; accountId: string | null; defaultAgent: string | null };
	asker?: StartAsker;
}

/** The "who started you" note a launched agent did not get yet. */
export interface PendingHandoff {
	runId: string;
	/** The dev3 process delivering it. */
	pid: number;
	source: AgentMessageSource;
	note: string | null;
}
