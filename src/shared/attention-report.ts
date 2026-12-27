/**
 * How agents spend the user's attention, as day counters built from fixed words only, and the bucketed events they
 * become. A report reads the counters by the lists below, so a key that is not in them can never be sent.
 * decisions/2026/12/27/attention-is-counted-per-day.md
 */

/** Whose question or chat it is: a coordinator's, a task with a coordinator above it, any other task. */
export const ATTENTION_SOURCES = ["coordinator", "coordinated", "independent"] as const;
export type AttentionSource = (typeof ATTENTION_SOURCES)[number];

/** `never_answered`: its task was finished or deleted, or its conversation restarted, with the question still open. */
export const QUESTION_OUTCOMES = ["answered", "dismissed", "withdrawn", "never_answered"] as const;
export type QuestionOutcome = (typeof QUESTION_OUTCOMES)[number];

/** One per decision of an answered question. */
export const QUESTION_CHOICES = ["recommended", "other_option", "own_words", "no_recommendation"] as const;
export type QuestionChoice = (typeof QUESTION_CHOICES)[number];

export type MessageAgent = "dev3" | "terminal";
const MESSAGE_AGENTS: readonly MessageAgent[] = ["dev3", "terminal"];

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

export type QuestionEvent =
	| { kind: "asked"; decisions: number }
	/** `waitMs` and `choices` only for one the user answered or dismissed. */
	| { kind: "ended"; outcome: QuestionOutcome; waitMs?: number; choices?: readonly QuestionChoice[] };

export type AttentionCounts = Record<string, number>;

export const messageKey = (source: AttentionSource, agent: MessageAgent): string => `message|${source}|${agent}`;
/** How many questions were open in the whole install once this one was asked. */
export const openKey = (open: number): string => `open|${attentionCountBucket(Math.max(1, open))}`;

export function questionCounts(source: AttentionSource, event: QuestionEvent): AttentionCounts {
	if (event.kind === "asked") return { [`asked|${source}`]: 1, [`decisions|${source}`]: event.decisions };
	const counts: AttentionCounts = { [`${event.outcome}|${source}`]: 1 };
	if (event.waitMs !== undefined) counts[`waited_${WAITS.find(([, below]) => event.waitMs! < below)![0]}|${source}`] = 1;
	for (const choice of event.choices ?? []) counts[`chose_${choice}|${source}`] = (counts[`chose_${choice}|${source}`] ?? 0) + 1;
	return counts;
}

/** One finished day; `coordinatorOnBoard` is as of the report. */
export interface AttentionDay {
	counts: Readonly<AttentionCounts>;
	appVersion: string;
	coordinatorOnBoard: boolean;
}

export interface AttentionEvent {
	name: "attention_day" | "attention_questions_day";
	/** Noon of the day it is about, epoch ms. */
	at: number;
	/** The version that counted, without its channel. */
	appVersion: string;
	properties: Record<string, string>;
}

const QUESTION_FIELDS = ["decisions", ...QUESTION_OUTCOMES, ...WAITS.map(([name]) => `waited_${name}`), ...QUESTION_CHOICES.map((choice) => `chose_${choice}`)];

/** One event for the day, and one for each source that asked or had a question end; none for a day with no activity. */
export function attentionEvents(day: AttentionDay, at: number): AttentionEvent[] {
	const count = (key: string) => day.counts[key] ?? 0;
	const sum = (keys: string[]) => keys.reduce((total, key) => total + count(key), 0);
	const about = { at, appVersion: day.appVersion };
	const messages = (source: AttentionSource) => sum(MESSAGE_AGENTS.map((agent) => messageKey(source, agent)));
	const active = (source: AttentionSource) => sum(["asked", ...QUESTION_FIELDS].map((field) => `${field}|${source}`)) > 0;
	const all = ATTENTION_SOURCES.reduce((total, source) => total + messages(source), 0);
	const sources = ATTENTION_SOURCES.filter(active);
	if (!all && !sources.length) return [];
	const mostOpen = COUNTS.reduce((most, [, bucket]) => (count(`open|${bucket}`) ? bucket : most), "0");
	return [
		{
			...about,
			name: "attention_day",
			properties: {
				coordinator: messages("coordinator") || active("coordinator") ? "active" : day.coordinatorOnBoard ? "on_board" : "none",
				questions: attentionCountBucket(sum(ATTENTION_SOURCES.map((source) => `asked|${source}`))),
				decisions: attentionCountBucket(sum(ATTENTION_SOURCES.map((source) => `decisions|${source}`))),
				most_open_at_once: mostOpen,
				messages: attentionCountBucket(all),
				...Object.fromEntries(ATTENTION_SOURCES.map((source) => [`messages_${source}`, attentionCountBucket(messages(source))])),
				...(all ? {
					coordinator_message_share: shareBucket(messages("coordinator"), all),
					terminal_message_share: shareBucket(sum(ATTENTION_SOURCES.map((source) => messageKey(source, "terminal"))), all),
				} : {}),
			},
		},
		...sources.map((source): AttentionEvent => ({
			...about,
			name: "attention_questions_day",
			properties: {
				source,
				// Questions have no priority of their own yet; once they do, each gets its own event beside this value.
				priority: "none",
				questions: attentionCountBucket(count(`asked|${source}`)),
				...Object.fromEntries(QUESTION_FIELDS.map((field) => [field, attentionCountBucket(count(`${field}|${source}`))])),
			},
		})),
	];
}
