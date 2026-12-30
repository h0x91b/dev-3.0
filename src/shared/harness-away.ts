/** A coordinator's chat keeps two lists for its user: "While you were away", the few things to know, and "Decided for you". */
import type { HarnessOwnDecision } from "./harness-conversation";

/** What the agent marks, the most serious first. */
export const AWAY_NEWS_KINDS = ["bad", "wrong", "plan", "notice"] as const;
export type AwayNewsKind = (typeof AWAY_NEWS_KINDS)[number];

export const MAX_NEWS_CHARS = 160;
/** One decision, as the one line its list shows. */
export const MAX_DECISION_LINE_CHARS = 80;
/** How much news of the agent's may wait for the user at once: one more has to take the place of another. */
export const MAX_UNSEEN_NEWS = 5;

interface EntryBase {
	id: string;
	at: string;
	seen?: true;
}

export type HarnessAwayEntry =
	| (EntryBase & { kind: AwayNewsKind; text: string; task?: number; pr?: number; topicId?: string })
	/** A finished topic's answer the user has not read. */
	| (EntryBase & { kind: "answer"; text: string; task?: number; topicId: string })
	| (EntryBase & { kind: "decided"; decision: HarnessOwnDecision });
export type HarnessAwayKind = HarnessAwayEntry["kind"];

/** In this order the news stands. */
export const AWAY_KINDS: readonly HarnessAwayKind[] = [...AWAY_NEWS_KINDS, "answer", "decided"];

export type AwayListName = "news" | "decided";
export const awayListOf = (entry: HarnessAwayEntry): AwayListName => (entry.kind === "decided" ? "decided" : "news");

export interface HarnessAwayList {
	/** Newest first, at most thirty of `unseenCount`. */
	unseen: HarnessAwayEntry[];
	unseenCount: number;
	/** With those seen. */
	total: number;
}

export interface HarnessAway {
	news: HarnessAwayList;
	decided: HarnessAwayList & { undoAsked: number };
}

/** What dev3 counts itself since the user last wrote or answered here: this coordinator's own tasks. */
export interface HarnessAwayFacts {
	since: string;
	finished: number;
	merged: number;
}

interface CountedTask {
	status: string;
	movedAt?: string | null;
	updatedAt: string;
	pullRequests?: readonly { url: string; state?: string | null }[] | null;
}

/** `movedAt` is the move to Completed. A pull request counts once, however many tasks name it. */
export function finishedSince(tasks: readonly CountedTask[], since: string): Omit<HarnessAwayFacts, "since"> {
	const finished = tasks.filter((task) => task.status === "completed" && (task.movedAt ?? task.updatedAt) >= since);
	const merged = new Set(finished.flatMap((task) => (task.pullRequests ?? []).flatMap((pr) => (pr.state === "MERGED" ? [pr.url] : []))));
	return { finished: finished.length, merged: merged.size };
}
