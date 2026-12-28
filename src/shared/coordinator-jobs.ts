import type { HarnessProviderFailure } from "./harness-provider-failure";

/** `queued`: it starts by itself once another job is done with the folder. `waits`: the user must answer. `stopped`: they stopped it. `failed`: it did not start, or its last turn ended in an error. */
export type CoordinatorJobState = "new" | "queued" | "working" | "waits" | "stopped" | "failed" | "done";

/** A job the user gave in plain words, as its card in the coordinator's chat shows it. */
export interface CoordinatorJob {
	projectId: string;
	taskId: string;
	seq: number;
	/** Its board's name. */
	folder: string;
	title: string;
	/** The user's own words. */
	ask: string;
	/** When it was given: its card stands there in the chat. */
	at: string;
	state: CoordinatorJobState;
	/** It waits in To Do for its card's Start. */
	startable: boolean;
	/** What the working agent does now, as the tool and its file; absent while it thinks or writes. */
	doing?: { tool: string; path?: string };
	/** The AI service gave no answer; dev3 tries again by itself. */
	retrying?: true;
	/** Work so far, waiting on the user left out; a running turn counts from `runningSince`. */
	workMs: number;
	runningSince?: string;
	runId?: string;
	/** Its last answer, as Markdown. */
	result?: string;
	/** Files it wrote, as it named them, in the order first written. */
	files: string[];
	/** What it did, in order; only with a result. */
	steps?: JobStep[];
	/** Its card on the board is closed: its own chat no longer opens. */
	closed?: true;
	error?: string;
	/** The failed turn that can be sent again. */
	retryRunId?: string;
	/** The job a queued one waits for. */
	behind?: string;
	/** The dev3 account it runs on. */
	accountId?: string;
	/** Why, where dev3 knows it from the AI service's answer. */
	failure?: HarnessProviderFailure;
}

/** One thing it did, for "See how it was done". `what`: the file or the command. */
export interface JobStep {
	tool: string;
	what?: string;
	failed?: true;
}

export interface GivenJob {
	/** Null: no coordinator could start, so the job runs as a plain task. */
	coordinator: { projectId: string; taskId: string } | null;
	job: { projectId: string; taskId: string };
}
