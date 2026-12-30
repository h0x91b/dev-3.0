/**
 * Preparation failures the renderer can explain in the user's language.
 *
 * A preparation error crosses RPC and lands in `task.preparationError` as a plain
 * English string, so the message built here is the contract between the thrower
 * (`createWorktree`) and the renderer. Both sides import it from this module.
 */

const START_BRANCH_MISSING = /^The branch "(.+)" this task starts from no longer exists\./;

/** English text for a task whose chosen start branch is gone (typically deleted after its PR merged). */
export function startBranchMissingMessage(branch: string, taskType?: string | null): string {
	const gone = `The branch "${branch}" this task starts from no longer exists. `
		+ "It was probably deleted after its pull request merged. ";
	return taskType === "pr-review"
		? gone + "Create a new review task for another pull request."
		: gone + "Run `dev3 task update --no-branch` to start it from the base branch, or `--branch <ref>` to pick another branch.";
}

/** Why a start-after wait ended without starting anything. Nothing was launched, so it is not a launch failure. */
export type StartAfterAbandonReason = "gone" | "cancelled" | "no-pr" | "pr-closed";

const START_AFTER_ABANDONED: Record<StartAfterAbandonReason, { text: (seq: number) => string; pattern: RegExp }> = {
	"gone": {
		text: (seq) => `Did not start: task #${seq}, which this task waited for, no longer exists.`,
		pattern: /^Did not start: task #(\d+), which this task waited for, no longer exists\./,
	},
	"cancelled": {
		text: (seq) => `Did not start: task #${seq}, which this task waited for, was cancelled.`,
		pattern: /^Did not start: task #(\d+), which this task waited for, was cancelled\./,
	},
	"no-pr": {
		text: (seq) => `Did not start: task #${seq} was completed without a pull request, so there is no merge to wait for.`,
		pattern: /^Did not start: task #(\d+) was completed without a pull request/,
	},
	"pr-closed": {
		text: (seq) => `Did not start: the pull request of task #${seq} was closed without merging.`,
		pattern: /^Did not start: the pull request of task #(\d+) was closed without merging\./,
	},
};

/** English text stored on a task whose start-after wait was abandoned. */
export function startAfterAbandonedMessage(reason: StartAfterAbandonReason, seq: number): string {
	return START_AFTER_ABANDONED[reason].text(seq);
}

/** Why a reopen or resume was refused before it started anything: an agent of the task runs, or may run, elsewhere in tmux. */
export type MovedAgentReason = "running" | "unlisted";

export const MOVED_AGENT_MESSAGES: Record<MovedAgentReason, string> = {
	running: "Cannot start this task's agents: one of them still runs in another tmux session. Close its pane or move it back first. Nothing was stopped.",
	unlisted: "Cannot start this task's agents: tmux did not list its panes, so an agent of this task may still be running. Nothing was stopped. Try again.",
};

export type PreparationFailure =
	| { kind: "start-branch-missing"; branch: string; rest: string }
	| { kind: "start-after-abandoned"; reason: StartAfterAbandonReason; seq: number }
	| { kind: "moved-agent"; reason: MovedAgentReason }
	| { kind: "unknown" };

/** Recognize a known failure on the first line; `rest` keeps any lines appended after it. */
export function classifyPreparationFailure(errorText: string | null | undefined): PreparationFailure {
	if (!errorText) return { kind: "unknown" };
	const [first, ...rest] = errorText.split("\n");
	const match = START_BRANCH_MISSING.exec(first);
	if (match) return { kind: "start-branch-missing", branch: match[1], rest: rest.join("\n") };
	for (const [reason, { pattern }] of Object.entries(START_AFTER_ABANDONED) as [StartAfterAbandonReason, { pattern: RegExp }][]) {
		const hit = pattern.exec(first);
		if (hit) return { kind: "start-after-abandoned", reason, seq: Number(hit[1]) };
	}
	for (const reason of ["running", "unlisted"] as const) {
		if (first === MOVED_AGENT_MESSAGES[reason]) return { kind: "moved-agent", reason };
	}
	return { kind: "unknown" };
}
