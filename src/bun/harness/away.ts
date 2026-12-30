/**
 * "While you were away" (the agent's news and late answers in topics) and "Decided for you", read from the ledger.
 * What was seen is kept by entry, so every device agrees and an entry that came meanwhile stays unseen.
 * decisions/2026/12/29/while-you-were-away.md, decisions/2026/12/30/decided-for-you-apart.md
 */
import { awayListOf, type AwayListName, type HarnessAway, type HarnessAwayEntry, type HarnessAwayList } from "../../shared/harness-away";
import type { HarnessDiscussion } from "../../shared/harness-discussions";
import { discussionThreads, topicResolver } from "./discussions";
import type { LedgerRecord } from "./ledger";
import { ownDecisions } from "./own-decisions";

/** Of each list, sent with every view; the whole of it is read when it is opened. */
const MAX_PUSHED = 30;
const MAX_ANSWER_CHARS = 200;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const newestFirst = (a: HarnessAwayEntry, b: HarnessAwayEntry) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);

const answerEntryId = (topicId: string, answerId: string) => `answer:${topicId}:${answerId}`;

/** An answer seen in a topic that was merged since goes by the topic it is in now. */
function seenIds(records: readonly LedgerRecord[], resolve: (topicId: string) => string): Set<string> {
	const now = (id: string) => {
		const answer = /^answer:([^:]+):(.+)$/s.exec(id);
		return answer ? answerEntryId(resolve(answer[1]), answer[2]) : id;
	};
	return new Set(records.flatMap((record) => (record.type === "away-seen" ? record.ids.map(now) : [])));
}

/** The newest answer of each finished topic the user has not read there. One they closed themselves owes them nothing. */
function lateAnswers(discussions: readonly HarnessDiscussion[]): Extract<HarnessAwayEntry, { kind: "answer" }>[] {
	return discussions.flatMap((topic) => {
		if (topic.turn !== "none" || (topic.resolvedAt && !topic.resolvedBy)) return [];
		const answer = topic.messages.filter((message) => message.from === "agent" && !message.quiet && message.at > (topic.readTo ?? "")).pop();
		if (!answer) return [];
		const name = topic.title ? `${oneLine(topic.title)}: ` : "";
		return [{ kind: "answer" as const, id: answerEntryId(topic.id, answer.id), at: answer.at, topicId: topic.id, text: name + oneLine(answer.text).slice(0, MAX_ANSWER_CHARS), ...(topic.taskSeq ? { task: topic.taskSeq } : {}) }];
	});
}

/** Newest first. `covered`: answers that later news of the same topic already tells, by that news' id. */
export function awayEntries(records: readonly LedgerRecord[], discussions: readonly HarnessDiscussion[]): { entries: HarnessAwayEntry[]; covered: Map<string, string[]> } {
	const resolve = topicResolver(records);
	const seen = seenIds(records, resolve);
	const mark = <T extends HarnessAwayEntry>(entry: T): T & { seen?: true } => (seen.has(entry.id) ? { ...entry, seen: true as const } : entry);
	// A restart keeps the news and drops the topics.
	const topics = new Set(discussionThreads(records).map((thread) => thread.id));
	const news = records.flatMap((record) => {
		if (record.type !== "news-reported") return [];
		const { id, at, kind, text, task, pr } = record;
		const topicId = record.topicId && resolve(record.topicId);
		return [mark({ id, at, kind, text, ...(task ? { task } : {}), ...(pr ? { pr } : {}), ...(topicId && topics.has(topicId) ? { topicId } : {}) })];
	});
	const decided = ownDecisions(records).map((decision) => mark({ kind: "decided" as const, id: decision.id, at: decision.at, decision, ...(decision.seen ? { seen: true as const } : {}) }));
	const covered = new Map<string, string[]>();
	const answers = lateAnswers(discussions).filter((answer) => {
		const teller = seen.has(answer.id) ? undefined : news.find((each) => !each.seen && each.topicId === answer.topicId && answer.at <= each.at);
		if (teller) covered.set(teller.id, [...(covered.get(teller.id) ?? []), answer.id]);
		return !teller;
	}).map(mark);
	return { entries: [...news, ...decided, ...answers].reverse().sort(newestFirst), covered };
}

/** For every view; nothing at all for a chat that never had an entry. */
export function awayView(records: readonly LedgerRecord[], discussions: readonly HarnessDiscussion[]): { away?: HarnessAway } {
	const { entries } = awayEntries(records, discussions);
	if (!entries.length) return {};
	const listed = (name: AwayListName): HarnessAwayList => {
		const own = entries.filter((entry) => awayListOf(entry) === name);
		const unseen = own.filter((entry) => !entry.seen);
		return { unseen: unseen.slice(0, MAX_PUSHED), unseenCount: unseen.length, total: own.length };
	};
	const undoAsked = entries.filter((entry) => entry.kind === "decided" && entry.decision.undoAskedAt).length;
	return { away: { news: listed("news"), decided: { ...listed("decided"), undoAsked } } };
}

/** When the user last wrote or answered in this chat, from any device; null when never. */
export function lastUserWords(records: readonly LedgerRecord[]): string | null {
	for (let index = records.length - 1; index >= 0; index--) {
		const record = records[index];
		const theirs = (record.type === "run-start" && !!record.said?.length)
			|| (record.type === "steer" && !!(record.said || record.topic))
			|| (record.type === "question-answered" && !record.by)
			|| (record.type === "question-closed" && record.by === "user")
			|| record.type === "discussion-opened"
			|| record.type === "discussion-message";
		if (theirs) return record.at;
	}
	return null;
}
