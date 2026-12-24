// ---- Automations (scheduled agent runs) ----

import type { LaunchVariant } from "./agent-launch";

/** `blocked`: it did not start, on purpose; `AutomationRun.block` says why. */
export type AutomationRunStatus = "created" | "failed" | "missed" | "blocked";

/**
 * Why an unattended dev3 Agent run does not start: nobody is there to choose another account, agree to a paid key or
 * answer the run before it.
 */
export type AutomationBlockReason = "dev3-off" | "no-account" | "account-removed" | "signed-out" | "no-model" | "limit" | "payment" | "auto" | "earlier-waits";

export interface AutomationBlock {
	reason: AutomationBlockReason;
	/** `limit`: when the account opens again, in ms. */
	until?: number;
	/** `earlier-waits`: the task that waits for the user. */
	taskId?: string;
	taskSeq?: number;
	/** `auto`: the router's own words. */
	detail?: string;
}

/**
 * How a dev3 Agent run went, read from its conversation. `finished` stays: what the user does in that chat later is no
 * longer the run. `stopped`: the user ended it, or closed its task, before it finished.
 */
export type AutomationOutcomeState = "working" | "waiting" | "finished" | "failed" | "stopped";

export interface AutomationRunOutcome {
	state: AutomationOutcomeState;
	/** The question it waits on, or why it failed. */
	detail?: string;
	waitsFor?: "question" | "approval" | "payment";
}

/** One record in an automation's bounded run history (newest first). */
export interface AutomationRun {
	id: string;
	/** ISO time of the RRULE occurrence this run satisfies (or the manual-run click time). */
	scheduledFor: string;
	/** ISO time the run actually fired; null for `missed` and `blocked` entries. */
	firedAt: string | null;
	status: AutomationRunStatus;
	/** The created task, when status is `created`. */
	taskId?: string | null;
	/** Absent on runs recorded by an older build. */
	taskSeq?: number;
	/** Failure detail, when status is `failed`. */
	error?: string | null;
	/** True when the run was triggered manually ("Run now" / `dev3 automations run`). */
	manual?: boolean;
	/** Only a run on dev3 Agent: `created` alone says no more than that its task exists. */
	outcome?: AutomationRunOutcome;
	/** Set when status is `blocked`. */
	block?: AutomationBlock;
	/** How many occurrences in a row the same cause kept from starting; absent means one. */
	repeats?: number;
}

/**
 * What a run starts on. `agentId: null` alone is the terminal default agent, which is what every automation saved
 * before dev3 Agent could run one meant; with `defaultAgent: "launch"` it is the user's real default agent.
 * See `decisions/2026/12/24/automations-on-dev3-agent.md`.
 */
export interface AutomationAgentChoice {
	agentId: string | null;
	configId: string | null;
	defaultAgent?: "launch";
	/** The rest of an explicit pick. Counts only while its `agentId` is the automation's: an older build changes just that one. */
	launch?: LaunchVariant;
	/** The dev3 account whose API key the user let unattended runs spend. */
	apiKeyAccountId?: string;
	/** The dev3 account the default last meant here: once it is gone, another one never takes over by itself. */
	defaultAccountId?: string;
}

/** What a run would start on right now, for the editor. */
export interface AutomationLaunchCheck {
	agentId: string;
	configId: string | null;
	block: AutomationBlock | null;
	/** The account a dev3 run would use; null for Auto, a terminal agent, or when there is none. */
	accountId: string | null;
	/** Who would pay for a dev3 run; null when that is not known or not asked. */
	payer: "subscription" | "api" | null;
}

/** What to do with occurrences that were missed while the app was offline. */
export type AutomationCatchUpPolicy = "skip" | "runOnce";

/**
 * A per-project scheduled agent run: an RFC 5545 RRULE subset + IANA timezone +
 * a stored prompt + an agent choice. Each fire creates an ORDINARY task
 * (worktree + tmux + agent, prompt = task description) on the board. Persisted
 * in `~/.dev3.0/data/<slug>/automations.json` (additive parallel file — older
 * app versions never read it).
 */
export interface Automation extends AutomationAgentChoice {
	id: string;
	projectId: string;
	name: string;
	/** The task description the created task gets — i.e. the agent's initial prompt. */
	prompt: string;
	/** RRULE subset string, e.g. `FREQ=WEEKLY;BYDAY=FR;BYHOUR=17;BYMINUTE=0`. See shared/rrule.ts. */
	rrule: string;
	/** IANA timezone the RRULE wall-clock times are evaluated in. */
	timezone: string;
	enabled: boolean;
	catchUp: AutomationCatchUpPolicy;
	/** Stamped onto every task this automation creates: it may complete itself with `--force`. */
	selfCompletion?: boolean;
	createdAt: string;
	updatedAt: string;
	/**
	 * Next occurrence (ISO, UTC) this automation should fire at — computed from
	 * the RRULE and persisted so an app restart can tell scheduled-from-missed
	 * apart. Null when disabled or the rule yields nothing.
	 */
	nextRunAt: string | null;
	/** Bounded run history, newest first. Capped at {@link MAX_AUTOMATION_RUNS_KEPT}. */
	runs: AutomationRun[];
}

/** Run-history retention per automation (newest kept). */
export const MAX_AUTOMATION_RUNS_KEPT = 20;

/** Fields accepted by the createAutomation / updateAutomation RPCs. `agentId` replaces the whole agent choice, so what it leaves out is cleared. */
export interface AutomationDraft {
	name: string;
	prompt: string;
	rrule: string;
	timezone: string;
	agentId?: string | null;
	configId?: string | null;
	defaultAgent?: "launch";
	launch?: LaunchVariant;
	apiKeyAccountId?: string;
	defaultAccountId?: string;
	enabled?: boolean;
	catchUp?: AutomationCatchUpPolicy;
	selfCompletion?: boolean;
}
