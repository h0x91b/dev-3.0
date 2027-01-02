/**
 * A harness task's board column, from its own turns (design D3, H4a): no hook round trip. The
 * moves follow the terminal hooks' table (`getAgentHookTargetStatus`); a turn that ends is
 * `review-by-user` even with Automatic AI Review on, as no harness reviewer exists yet.
 */
import { approvalReason as approvalWords, questionReason as questionWords } from "../../shared/attention-reasons";
import { getAgentHookTargetStatus } from "../../shared/agent-hooks";
import { ACTIVE_STATUSES, type TaskStatus, type TaskTurnFailure, type TurnFailureKind } from "../../shared/types";
import { approvalSummary } from "./approvals";
import { forUser, questionState } from "./questions";
import { harnessProviderName } from "../../shared/harness-accounts";
import type { AccountAsk, SubagentSetupItem } from "../../shared/harness-subagent-roles";
import { currentConversation, type LedgerRecord, openRetryWait, pendingApproval, readLedger, latestRun, lastRunInterrupted } from "./ledger";
import { runLockLive } from "./lock";
import { workBeside } from "./beside";
import { HARNESS_LOCK_TAKEN_OVER } from "./run-turn";
import { failedProviderName, type HarnessProviderFailure, type HarnessProviderFailureKind } from "../../shared/harness-provider-failure";
import type { HarnessStopCause, HarnessTurnOutcome } from "./protocol";

/**
 * `open`: the agent's questions that wait for the user, which keep the card on them even while it works.
 * `waits`: a subagent waits for the user, to approve a call, choose who runs it or sign in to AWS, which keeps it there too.
 * `beside`: the turn ended with subagents or background commands at work, or their results on the way, so the task still
 * works: what they bring starts its next turn.
 * `reminder`: dev3 alone started the turn, to remind the agent of what still runs: no news for the user, so the card stays.
 * `retrying`: the turn failed on something that passes, and dev3 goes on with it by itself.
 */
export type HarnessTurnChange =
	/** `waits`: a subagent still asks the user, who was told of it. */
	| { kind: "started"; open?: string[]; waits?: true; reminder?: true }
	/** Subagents wait until the user says who runs them, or signs in to AWS; `reason` is the badge. */
	| { kind: "setup"; reason: string }
	/** Those questions are gone, answered or not: their badges go down. */
	| { kind: "setup-closed"; reasons: string[] }
	/** Nothing was sent: an API key would pay for a chat the user gave to a subscription. */
	| { kind: "payment" }
	/** The running turn asked the user a question; it goes on, or waits for the answer. */
	| { kind: "asked"; question: string }
	/** The running turn asks the user before a call that can change things (H4b-2b); `started` again once answered. */
	| { kind: "confirm"; approval: string }
	| { kind: "ended"; outcome: HarnessTurnOutcome; stopCause?: HarnessStopCause; error?: string; failure?: HarnessProviderFailure; open?: string[]; approval?: string; beside?: true; retrying?: true; waits?: true; reminder?: true }
	/** `question` was answered, dismissed or withdrawn; `approval`: a batch still waits for the user's decision. */
	| { kind: "question-closed"; question: string; open?: string[]; approval?: string; running?: true; waits?: true }
	/**
	 * No turn runs: what the ledger says about the last one. `failed`: why it needs the user.
	 * `missed`: the card never heard of that turn, so it may be wrong outside Agent is Working too.
	 */
	| { kind: "idle"; interrupted: boolean; everRan: boolean; open?: string[]; approval?: string; failed?: string; missed?: true };

export interface HarnessBoardMove {
	status: TaskStatus;
	/** Badge the card and tell the OS: the turn stopped on the user. */
	attention?: string;
	/** Persisted on the card when the turn ended on an error so the user can one-click resume. */
	turnFailure?: TaskTurnFailure;
}

const HARNESS_STOP_TARGET: TaskStatus = "review-by-user";
const MAX_REASON_ERROR_CHARS = 300;

const STOP_CAUSE_REASONS: Record<HarnessStopCause, string> = {
	"wall-deadline": "The harness turn ran past its time limit and was stopped",
	"idle-deadline": "The harness turn made no progress for too long and was stopped",
	"unresponsive-worker": "The harness worker stopped responding during the turn",
	"worker-stopped": "The harness worker stopped during the turn",
};

function clipReason(text: string): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > MAX_REASON_ERROR_CHARS ? `${flat.slice(0, MAX_REASON_ERROR_CHARS - 1)}…` : flat;
}

const questionReason = (question: string): string => questionWords(clipReason(question));
const approvalReason = (summary: string): string => approvalWords(clipReason(summary));

/** The badge reasons what closed had raised, unless another open one reads the same. */
export function closedReasons(change: HarnessTurnChange): string[] {
	if (change.kind === "setup-closed") return change.reasons;
	if (change.kind !== "question-closed") return [];
	const reason = questionReason(change.question);
	return change.open?.some((question) => questionReason(question) === reason) ? [] : [reason];
}

const ACCOUNT_REASONS: Record<AccountAsk["code"], (name: string) => string> = {
	key: (name) => `only an API key could pay on ${name}`,
	"api-key": (name) => `an API key would now pay on ${name}`,
	limit: (name) => `the ${name} account they use is at its limit`,
	refused: (name) => `${name} refused the account they use`,
	"signed-out": (name) => `the ${name} account they use is signed out`,
	removed: (name) => `the ${name} account they use was removed`,
	"no-account": (name) => `no account is signed in to ${name}`,
	model: (name) => `the ${name} account they use does not have the model`,
	effort: (name) => `the ${name} account they use does not have that effort`,
	images: () => "the model takes no images",
	"auto-none": (name) => `no ${name} subscription has the model`,
	"auto-excluded": (name) => `the ${name} accounts are kept out of Auto`,
	"auto-no-data": (name) => `the usage of the ${name} accounts is unknown`,
	"auto-limits": (name) => `every ${name} subscription is at its limit`,
	"no-session": () => "the chat's settings are unknown",
	failed: (name) => `the ${name} account they use could not be checked`,
};

/** Why a card of the subagent sheet needs the user. */
export function setupReason({ role, account, replaces, images }: SubagentSetupItem): string {
	if (images) return "Subagents have not started: their model cannot read images. Choose a model for Vision";
	if (account?.why.code === "key" && account.why.moved) return `Subagents have not started: they would run on an API key for ${harnessProviderName(account.provider)} that this chat no longer uses. Say whether it may pay`;
	if (account?.why.code === "key" && account.why.session) return `Subagents have not started: this chat pays ${harnessProviderName(account.provider)} with an API key. Say whether they may too`;
	if (account) return `Subagents have not started${account.options.length ? ". Choose their account" : ", they start by themselves once a limit resets"}: ${ACCOUNT_REASONS[account.why.code](harnessProviderName(account.provider))}`;
	return `Subagents have not started. Choose who runs ${replaces ? "the restarted" : "the"} ${role} subagents`;
}

export const SUBAGENT_AWS_REASON = "A subagent's AWS session has expired: sign in to AWS from the chat";

const FAILURE_REASONS: Record<HarnessProviderFailureKind, (name: string) => string> = {
	"sign-in": (name) => `Sign in to ${name} again: it did not accept this account's sign-in`,
	renewal: (name) => `The ${name} sign-in could not be renewed right now`,
	"account-changed": (name) => `The ${name} sign-in changed while the message was being sent`,
	access: (name) => `${name} denied this account access`,
	"rate-limit": (name) => `${name} is limiting requests for now`,
	"usage-limit": (name) => `The ${name} usage limit is reached`,
};

/** Why an ended turn needs the user, or null when it ended as asked. */
export function harnessTurnFailure(change: Extract<HarnessTurnChange, { kind: "ended" }>): string | null {
	if (change.retrying) return null;
	if (change.stopCause) return STOP_CAUSE_REASONS[change.stopCause];
	if (change.outcome === "interrupted") return "The harness turn could not be stopped cleanly";
	if (change.outcome === "refused") return "A newer dev3 continued this conversation: update dev3 to go on";
	// A Stop the user pressed may carry an error from the cancel itself; only a lock takeover makes it a failure (review 2573 N1).
	const takenOver = change.error?.startsWith(HARNESS_LOCK_TAKEN_OVER) === true;
	if (change.outcome === "error" || (change.error && (change.outcome !== "aborted" || takenOver))) {
		if (change.failure?.session === "aws-sso") return "Your AWS session has expired: sign in to AWS from the chat";
		if (change.failure?.borrowed) return "The ChatGPT sign-in from Codex has ended. Sign in to ChatGPT in the chat and the work goes on";
		if (change.failure) return FAILURE_REASONS[change.failure.kind](failedProviderName(change.failure));
		const clipped = clipReason(change.error ?? "");
		return clipped ? `The harness turn failed: ${clipped}` : "The harness turn failed";
	}
	return null;
}

/** Classify a harness turn failure for per-task and bulk resume eligibility. */
export function harnessTurnFailureKind(failure?: HarnessProviderFailure): TurnFailureKind {
	if (failure?.session === "aws-sso") return "auth";
	if (failure) {
		if (failure.kind === "rate-limit" || failure.kind === "usage-limit") return "rate-limit";
		if (failure.kind === "sign-in" || failure.kind === "renewal" || failure.kind === "account-changed" || failure.kind === "access") return "auth";
	}
	return "api";
}

/** Where a card in `status` goes after `change`, or null to leave it. */
export function harnessBoardMove(change: HarnessTurnChange, status: TaskStatus): HarnessBoardMove | null {
	if (!ACTIVE_STATUSES.includes(status)) return null;
	if (change.kind === "asked") return { status: "user-questions", attention: questionReason(change.question) };
	if (change.kind === "setup") return { status: "user-questions", attention: change.reason };
	if (change.kind === "setup-closed") return null;
	if (change.kind === "payment") return { status: "user-questions", attention: "Nothing was sent: an API key would now pay for this chat. Choose whether to use it" };
	if (change.kind === "started") {
		if (change.reminder) return null;
		if (change.open?.length || change.waits) return { status: "user-questions" };
		const target = getAgentHookTargetStatus("UserPromptSubmit", status, HARNESS_STOP_TARGET);
		return target ? { status: target } : null;
	}
	if (change.kind === "confirm") {
		const target = getAgentHookTargetStatus("PermissionRequest", status, HARNESS_STOP_TARGET);
		return target ? { status: target, attention: approvalReason(change.approval) } : null;
	}
	if (change.kind === "ended") {
		const failure = harnessTurnFailure(change);
		if (failure) {
			return {
				status: "user-questions",
				attention: failure,
				turnFailure: { reason: failure, at: new Date().toISOString(), kind: harnessTurnFailureKind(change.failure) },
			};
		}
		if (change.approval) return { status: "user-questions", attention: approvalReason(change.approval) };
		if (change.reminder && status !== "in-progress") return null;
		// The user was told about each question as it was asked: the card stays on them with no second alert.
		if (change.open?.length || change.waits) return { status: "user-questions" };
		if (change.beside || change.retrying) return { status: "in-progress" };
		const target = getAgentHookTargetStatus("Stop", status, HARNESS_STOP_TARGET);
		return target ? { status: target } : null;
	}
	if (change.kind === "question-closed") {
		// Nothing else waits on the user: the card goes where the turn, or its end, would have put it.
		if (status !== "user-questions" || change.approval || change.open?.length || change.waits) return null;
		return { status: change.running ? "in-progress" : HARNESS_STOP_TARGET };
	}
	// Only a card that claims a turn is running can be wrong about it, or one that missed the turn.
	if (status !== "in-progress") {
		const target = change.missed && status !== "review-by-ai" ? harnessBoardMove({ ...change, missed: undefined }, "in-progress") : null;
		// Already there: the user was told before dev3 went, or at an earlier start.
		return target?.status === status ? null : target;
	}
	if (change.failed) {
		return {
			status: "user-questions",
			attention: change.failed,
			turnFailure: { reason: change.failed, at: new Date().toISOString(), kind: "api" },
		};
	}
	if (change.interrupted) return { status: "user-questions", attention: "dev3 stopped during the harness turn: send a message to go on" };
	if (change.approval) return { status: "user-questions", attention: approvalReason(change.approval) };
	// dev3 died after the turn recorded its question and before the card moved (review 2576 N3).
	if (change.open?.length) return { status: "user-questions", attention: questionReason(change.open[change.open.length - 1]) };
	return { status: change.everRan ? HARNESS_STOP_TARGET : "user-questions" };
}

/**
 * The ledger's view of a task with no turn running here, or null while a live dev3 holds its run lock, runs its subagents or a command it waits for, or waits to try again.
 * Ledger first, lock second (review 2573 W1): a turn takes the lock before its `run-start`, so any
 * start read here has its lock in place by the check, even one another dev3 is beginning right now.
 */
export function harnessIdleState(dir: string, read: (dir: string) => readonly LedgerRecord[] = readLedger): Extract<HarnessTurnChange, { kind: "idle" }> | null {
	const records = read(dir);
	if (latestRun(records)?.planned || openRetryWait(records) || runLockLive(dir) || workBeside(records, dir)) return null;
	const open = forUser(questionState(records)).map((each) => each.question);
	const approval = approvalSummary(pendingApproval(records)?.calls);
	const end = latestRun(records)?.end;
	const failed = end && harnessTurnFailure({ kind: "ended", outcome: end.outcome, stopCause: end.stopCause, error: end.error, failure: end.failure });
	return {
		kind: "idle",
		interrupted: lastRunInterrupted(records),
		everRan: records.some((record) => record.type === "run-start"),
		...(failed ? { failed } : {}),
		...(open.length ? { open } : {}),
		...(approval ? { approval } : {}),
	};
}

/** Whether a turn began, or a question closed, after the card last moved: either one moves a card. */
export function turnNewerThanCard(dir: string, movedAt: string | undefined): boolean {
	if (!movedAt) return false;
	const moved = Date.parse(movedAt);
	return currentConversation(readLedger(dir)).some((record) =>
		(record.type === "run-start" || record.type === "question-answered" || record.type === "question-closed") && Date.parse(record.at) > moved);
}
