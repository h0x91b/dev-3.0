import type { TaskStatus } from "./task-status";
import type { TaskMovement } from "./task-notes";

// ---- Productivity stats ----

/**
 * One per-task record returned by `getProductivityStats`. The renderer buckets
 * and aggregates these client-side per the selected time range (so range
 * switching needs no round-trip). All timestamps are ISO 8601.
 */
export interface ProductivityStatEvent {
	taskId: string;
	/** Per-project sequential id, as `dev3 task show <seq>` takes it. */
	seq: number;
	projectId: string;
	projectName: string;
	projectKind: "git" | "virtual";
	title: string;
	status: TaskStatus;
	/** Task creation time. */
	createdAt: string;
	/**
	 * Time the task last changed status. For terminal statuses (completed /
	 * cancelled) this equals the completion/cancellation time — the field the
	 * dashboard uses to bucket "tasks completed over time". Null when unknown.
	 */
	movedAt: string | null;
	/**
	 * ISO timestamp of the current delivery cycle's first `in-progress` move.
	 * Null for tasks that completed before lifetime tracking existed.
	 */
	lifecycleStartedAt: string | null;
	insertions: number;
	deletions: number;
	files: number;
	/** True when LOC was computed live from an active worktree (not the captured snapshot). */
	liveStats: boolean;
	agentId: string | null;
	groupId: string | null;
	variantIndex: number | null;
	/** ISO time the task entered its current status ({@link Task.statusEnteredAt}); null on legacy tasks. */
	statusEnteredAt: string | null;
	/** Idle-gated real UI attention time in ms ({@link Task.focusMs}); 0 when untracked. */
	focusMs: number;
	/** {@link Task.focusByHour}; `{}` before per-hour focus was recorded. */
	focusByHour: Record<string, number>;
	/** {@link Task.movements} slimmed to what period accounting needs; `[]` on legacy tasks. */
	movements: Array<Pick<TaskMovement, "at" | "to">>;
	/** {@link Task.movementsDropped} — older moves evicted by the cap, so history before the first kept one is unknown. */
	movementsDropped: number;
	/** {@link Task.hibernated} — the agent is gone though the card may sit in an agent column. */
	hibernated: boolean;
	/** Launch preset id used by the task's agent, or null when no preset was recorded. */
	configId: string | null;
}

/** Attention on a project with no task open: board triage, project terminal, settings. */
export interface ProjectFocus {
	focusMs: number;
	/** Keyed like {@link Task.focusByHour}. */
	focusByHour: Record<string, number>;
}

export interface ProjectFocusStat extends ProjectFocus {
	projectId: string;
}

export interface ProductivityStats {
	events: ProductivityStatEvent[];
	/** Board-level focus, one per project that has any. */
	projectFocus: ProjectFocusStat[];
	/** ISO time the stats were generated (server clock). */
	generatedAt: string;
}

// ---- Agent usage (tokens & cost) ----

/** Which coding agent a usage row was parsed from. */
export type AgentUsageSource = "claude" | "codex" | "gemini" | "cursor" | "copilot" | "opencode" | "pi" | "omp";

/**
 * One agent's token usage for a single local calendar day, as reconstructed from
 * on-disk agent state or content-free usage hooks.
 * The renderer buckets these client-side per the selected dashboard range.
 */
export interface AgentUsageDay {
	/** Local calendar day, YYYY-MM-DD. */
	date: string;
	/** Local-midnight epoch ms for `date` — lets the renderer filter by the dashboard period window. */
	startMs: number;
	source: AgentUsageSource;
	inputTokens: number;
	outputTokens: number;
	cacheCreationInputTokens: number;
	cacheReadInputTokens: number;
	/** API-equivalent cost in USD (what per-token API billing *would* cost; subscription-subsidised in reality). */
	costUsd: number;
	/** Part of `costUsd` billed per token through an API key: real spend. */
	apiCostUsd: number;
	/** Part of `costUsd` covered by a plan login: what it would have cost at API rates. */
	subscriptionCostUsd: number;
	/** Part of `costUsd` whose billing the local logs cannot prove. */
	unclassifiedCostUsd: number;
	/** True if every model seen on this day had a known price; false means costUsd under-counts. */
	fullyPriced: boolean;
}

export interface AgentUsageReport {
	days: AgentUsageDay[];
	/** ISO time the report was generated (server clock). */
	generatedAt: string;
	/** True if some parsed usage referenced a model with no known price (costUsd is a lower bound). */
	hasUnpricedModels: boolean;
	/** Every raw model id seen in the retained usage, distinct and sorted. */
	models: string[];
}

/** Token and cost totals for one task, or one model within it. */
export interface TaskUsageTotals {
	/** Assistant responses carrying usage, after deduplicating streaming snapshots. */
	messages: number;
	inputTokens: number;
	outputTokens: number;
	/** Every cache write. Codex reports no TTL, so its writes land here and in neither split. */
	cacheWriteTokens: number;
	/** The part of `cacheWriteTokens` the agent marked 5-minute / 1-hour (Claude). */
	cacheWrite5mTokens: number;
	cacheWrite1hTokens: number;
	cacheReadTokens: number;
	/** API-equivalent cost in USD, priced exactly as `AgentUsageReport` prices a record. */
	costUsd: number;
	/** False when a model had no known price, so `costUsd` is a lower bound. */
	fullyPriced: boolean;
}

/** One task's agent usage, from the Claude/Codex transcripts of its working directory. */
export interface TaskUsageReport {
	taskId: string;
	projectId: string;
	seq: number;
	title: string;
	status: string;
	/** Where the task ran; transcripts are keyed by it, so they outlive the worktree. */
	workingDir: string;
	worktreeExists: boolean;
	totals: TaskUsageTotals;
	models: Array<TaskUsageTotals & { model: string }>;
	coverage: {
		/** Native transcript files read, subagent transcripts included. */
		transcriptFiles: number;
		subagentTranscriptFiles: number;
		/** Of those, files outside the task's folder that a pane resumed into it; only their
		 *  records inside the task's lifetime count. */
		resumedTranscriptFiles: number;
		/** Sessions dev3 archived at completion whose transcript is gone (agent retention):
		 *  NOT counted, so above zero the totals are a lower bound. */
		uncoveredArchivedSessions: number;
		/** Archived sessions of agents this report does not read (Cursor, …): never counted. */
		unsupportedArchivedSessions: number;
		/** An Operations task on a user-chosen folder: only records inside the task's lifetime
		 *  count, which can still include other work run there at the same time. */
		sharedWorkingDir: boolean;
		sources: AgentUsageSource[];
		/** ISO time of the first and last usage record seen, null when none. */
		firstAt: string | null;
		lastAt: string | null;
	};
}
