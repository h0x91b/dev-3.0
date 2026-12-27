/**
 * How agents spend the user's attention, as day counters built from fixed words only, and the bucketed events they
 * become. A report reads the counters by the lists below, so a key that is not in them can never be sent.
 * decisions/2026/12/27/attention-is-counted-per-day.md
 */

import { DECISION_KINDS, type DecisionKind } from "./coordinator-autonomy";
import { ALL_PRIORITIES, type TaskPriority } from "./types/task-priority";

/** Whose question or chat it is: a coordinator's, a task with a coordinator above it, any other task. */
export const ATTENTION_SOURCES = ["coordinator", "coordinated", "independent"] as const;
export type AttentionSource = (typeof ATTENTION_SOURCES)[number];

/** `never_answered`: its task was finished or deleted, or its conversation restarted, with the question still open. */
export const QUESTION_OUTCOMES = ["answered", "dismissed", "withdrawn", "never_answered"] as const;
export type QuestionOutcome = (typeof QUESTION_OUTCOMES)[number];

/** One per decision of an answered question. */
export const QUESTION_CHOICES = ["recommended", "other_option", "own_words", "no_recommendation"] as const;
export type QuestionChoice = (typeof QUESTION_CHOICES)[number];

/** `none`: asked by a dev3 from before questions had a priority. */
export const QUESTION_LEVELS = ["none", ...ALL_PRIORITIES] as const;
export type QuestionLevel = (typeof QUESTION_LEVELS)[number];

export type MessageAgent = "dev3" | "terminal";
const MESSAGE_AGENTS: readonly MessageAgent[] = ["dev3", "terminal"];

/** Where the user wrote about a passage of a reply: beside it, or as a comment for the chat. */
export const PASSAGE_PLACES = ["discussion", "chat"] as const;
export type PassagePlace = (typeof PASSAGE_PLACES)[number];

const MINUTE = 60_000;
const WAITS = [["under_1m", MINUTE], ["1m_5m", 5 * MINUTE], ["5m_30m", 30 * MINUTE], ["30m_4h", 240 * MINUTE], ["4h_24h", 1440 * MINUTE], ["over_24h", Infinity]] as const;

const COUNTS = [[0, "0"], [1, "1"], [3, "2-3"], [6, "4-6"], [10, "7-10"], [20, "11-20"], [50, "21-50"], [Infinity, "51+"]] as const;
export const attentionCountBucket = (count: number): string => COUNTS.find(([most]) => count <= most)![1];

/** The whole range between "none" and "all" in quarters; the ends stand alone because they answer yes or no. */
function shareBucket(part: number, whole: number): string {
	if (part <= 0) return "0%";
	if (part >= whole) return "100%";
	return ["1-25%", "26-50%", "51-75%", "76-99%"][Math.min(3, Math.ceil((part / whole) * 4) - 1)];
}

export type QuestionEvent = { priority?: TaskPriority } & (
	| { kind: "asked"; decisions: number }
	/** `waitMs` and `choices` only for one the user answered or dismissed. */
	| { kind: "ended"; outcome: QuestionOutcome; waitMs?: number; choices?: readonly QuestionChoice[] }
);

export type AttentionCounts = Record<string, number>;

export const messageKey = (source: AttentionSource, agent: MessageAgent): string => `message|${source}|${agent}`;
export const passageKey = (place: PassagePlace): string => `passage|${place}`;
/** How many questions were open in the whole install once this one was asked. */
export const openKey = (open: number): string => `open|${attentionCountBucket(Math.max(1, open))}`;

/** A question without a priority keeps the key it had before there were any. */
const questionKey = (field: string, source: AttentionSource, level: QuestionLevel): string => (level === "none" ? `${field}|${source}` : `${field}|${source}|${level}`);

export function questionCounts(source: AttentionSource, event: QuestionEvent): AttentionCounts {
	const key = (field: string) => questionKey(field, source, event.priority ?? "none");
	if (event.kind === "asked") return { [key("asked")]: 1, [key("decisions")]: event.decisions };
	const counts: AttentionCounts = { [key(event.outcome)]: 1 };
	if (event.waitMs !== undefined) counts[key(`waited_${WAITS.find(([, below]) => event.waitMs! < below)![0]}`)] = 1;
	for (const choice of event.choices ?? []) counts[key(`chose_${choice}`)] = (counts[key(`chose_${choice}`)] ?? 0) + 1;
	return counts;
}

/** What a coordinator settled itself: reported, or the user asked to undo it. Never what it was about. */
export const OWN_DECISION_EVENTS = ["decided_for_you", "undo_asked"] as const;
export type OwnDecisionEvent = (typeof OWN_DECISION_EVENTS)[number];

/** One finished day; `coordinatorOnBoard` and `autonomy`, the switches of all boards, are as of the report. */
export interface AttentionDay {
	counts: Readonly<AttentionCounts>;
	appVersion: string;
	coordinatorOnBoard: boolean;
	autonomy: readonly DecisionKind[];
}

export interface AttentionEvent {
	name: "attention_day" | "attention_questions_day";
	/** Noon of the day it is about, epoch ms. */
	at: number;
	/** The version that counted, without its channel. */
	appVersion: string;
	properties: Record<string, string | boolean>;
}

const QUESTION_FIELDS = ["decisions", ...QUESTION_OUTCOMES, ...WAITS.map(([name]) => `waited_${name}`), ...QUESTION_CHOICES.map((choice) => `chose_${choice}`)];

/** One event for the day, and one for each source and priority that asked or had a question end; none for a day with no activity. */
export function attentionEvents(day: AttentionDay, at: number): AttentionEvent[] {
	const count = (key: string) => day.counts[key] ?? 0;
	const sum = (keys: string[]) => keys.reduce((total, key) => total + count(key), 0);
	const about = { at, appVersion: day.appVersion };
	const messages = (source: AttentionSource) => sum(MESSAGE_AGENTS.map((agent) => messageKey(source, agent)));
	const asks = (source: AttentionSource, level: QuestionLevel) => sum(["asked", ...QUESTION_FIELDS].map((field) => questionKey(field, source, level))) > 0;
	const active = (source: AttentionSource) => QUESTION_LEVELS.some((level) => asks(source, level));
	const total = (field: string) => sum(ATTENTION_SOURCES.flatMap((source) => QUESTION_LEVELS.map((level) => questionKey(field, source, level))));
	const all = ATTENTION_SOURCES.reduce((total, source) => total + messages(source), 0);
	const sources = ATTENTION_SOURCES.filter(active);
	if (!all && !sources.length && !sum([...OWN_DECISION_EVENTS])) return [];
	const mostOpen = COUNTS.reduce((most, [, bucket]) => (count(`open|${bucket}`) ? bucket : most), "0");
	return [
		{
			...about,
			name: "attention_day",
			properties: {
				coordinator: messages("coordinator") || active("coordinator") ? "active" : day.coordinatorOnBoard ? "on_board" : "none",
				questions: attentionCountBucket(total("asked")),
				decisions: attentionCountBucket(total("decisions")),
				most_open_at_once: mostOpen,
				messages: attentionCountBucket(all),
				...Object.fromEntries(OWN_DECISION_EVENTS.map((event) => [event, attentionCountBucket(count(event))])),
				...Object.fromEntries(DECISION_KINDS.map((kind) => [`autonomy_${kind}`, day.autonomy.includes(kind)])),
				discussions_started: attentionCountBucket(count(passageKey("discussion"))),
				chat_comments: attentionCountBucket(count(passageKey("chat"))),
				...Object.fromEntries(ATTENTION_SOURCES.map((source) => [`messages_${source}`, attentionCountBucket(messages(source))])),
				...(all ? {
					coordinator_message_share: shareBucket(messages("coordinator"), all),
					terminal_message_share: shareBucket(sum(ATTENTION_SOURCES.map((source) => messageKey(source, "terminal"))), all),
				} : {}),
			},
		},
		...sources.flatMap((source) => QUESTION_LEVELS.filter((level) => asks(source, level)).map((level): AttentionEvent => ({
			...about,
			name: "attention_questions_day",
			properties: {
				source,
				priority: level,
				questions: attentionCountBucket(count(questionKey("asked", source, level))),
				...Object.fromEntries(QUESTION_FIELDS.map((field) => [field, attentionCountBucket(count(questionKey(field, source, level)))])),
			},
		}))),
	];
}
