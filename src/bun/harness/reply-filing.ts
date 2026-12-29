/**
 * A coordinator's final reply is filed in the topic its hidden `dev3-matter:` line names, from the stored message, so a
 * restart or a crash files it once. Pure: what to read of the session, and which records to append to the ledger.
 * decisions/2026/12/27/topics-by-meaning.md
 */
import { randomUUID } from "node:crypto";
import { type AnswerMatter, answerMatter, withoutTopicLine } from "../../shared/harness-answer-topics";
import { MAX_DISCUSSION_MESSAGES, MAX_DISCUSSION_TEXT_CHARS, MAX_TOPIC_TITLE_CHARS } from "../../shared/harness-discussions";
import { type DiscussionThread, namedTopic, newDiscussionId, owedAnswer, topicResolver, unansweredRead } from "./discussions";
import { currentConversation, latestRun, type LedgerRecord, runStartOf } from "./ledger";
import { MATTER_ASK_TYPE, NEXT_PARAMETER, storedNext, type TopicNext } from "./topic-tool";

/** A run whose reply is not filed yet, and the time span its session entries are in. */
export interface UnfiledRun {
	runId: string;
	from: number;
	to: number;
	ended: boolean;
}

export function unfiledRuns(records: readonly LedgerRecord[]): UnfiledRun[] {
	const current = currentConversation(records);
	const filed = new Set(current.flatMap((record) => (record.type === "reply-filed" ? [record.runId] : [])));
	const ended = new Set(current.flatMap((record) => (record.type === "run-end" ? [record.runId] : [])));
	const starts = current.filter((record): record is Extract<LedgerRecord, { type: "run-start" }> => record.type === "run-start");
	// One paused for a restart is not over: it goes on.
	const latest = latestRun(records);
	const paused = latest?.planned ? latest.start.runId : undefined;
	return starts.flatMap((start, index) => {
		if (!start.matters || filed.has(start.runId) || start.runId === paused) return [];
		return [{ runId: start.runId, from: Date.parse(start.at), to: index + 1 < starts.length ? Date.parse(starts[index + 1].at) : Number.POSITIVE_INFINITY, ended: ended.has(start.runId) }];
	});
}

export interface SessionEntryLike {
	type: string;
	id?: string;
	customType?: string;
	message?: { role?: string; content?: unknown; stopReason?: string };
}

export interface StoredReply {
	entryId: string;
	text: string;
	/** The run ended on it: nothing but dev3's request for its line follows. */
	last: boolean;
	/** dev3 asked for its line: what the agent wrote then. */
	asked?: string[];
}

type Block = { type?: string; text?: unknown };
const blocksOf = (content: unknown): Block[] => (Array.isArray(content) ? (content as Block[]) : []);
const textOfReply = (content: unknown) => blocksOf(content).flatMap((block) => (block?.type === "text" && typeof block.text === "string" ? [block.text] : [])).join("");

/** The whole replies among a run's stored entries, oldest first. A cut-off or failed one is none. */
export function storedReplies(entries: readonly SessionEntryLike[]): StoredReply[] {
	const replies: StoredReply[] = [];
	let tail: StoredReply | undefined;
	let asking: StoredReply | undefined;
	for (const entry of entries) {
		if (entry.type === "custom_message") {
			asking = entry.customType === MATTER_ASK_TYPE ? tail : undefined;
			if (asking) asking.asked = [];
			continue;
		}
		const { message } = entry;
		if (entry.type !== "message" || !message) continue;
		if (message.role === "user") {
			asking = tail = undefined;
		} else if (asking) {
			if (message.role === "assistant") asking.asked?.push(textOfReply(message.content));
		} else if (message.role === "toolResult") {
			tail = undefined;
		} else if (message.role === "assistant") {
			const { stopReason } = message;
			if (stopReason === "error" || stopReason === "aborted") continue;
			const text = textOfReply(message.content);
			const whole = (stopReason === "stop" || stopReason === "length") && !blocksOf(message.content).some((block) => block?.type === "toolCall");
			tail = whole && entry.id && withoutTopicLine(text).trim() ? { entryId: entry.id, text, last: false } : undefined;
			if (tail) replies.push(tail);
		}
	}
	if (tail) tail.last = true;
	return replies;
}

type Filing = { kind: "note" } | { kind: "topic"; thread: DiscussionThread; next: TopicNext } | { kind: "new"; title: string; next: TopicNext };

const isNext = (next: string): next is TopicNext => (NEXT_PARAMETER.enum as readonly string[]).includes(next);

/** What a reply's line asks for, or why it cannot be done. */
export function checkedMatter(records: readonly LedgerRecord[], matter: AnswerMatter | undefined): Filing | { refused: string } {
	if (!matter) return { refused: "has no dev3-matter line" };
	if (matter.kind === "note") return matter;
	const { next } = matter;
	if (!isNext(next)) return { refused: "names a value that is not user, agent, none or status" };
	if (matter.kind === "new") {
		if (next === "status") return { refused: "starts a topic with status, which goes in an existing one only" };
		return matter.title && matter.title.length <= MAX_TOPIC_TITLE_CHARS ? { kind: "new", title: matter.title, next } : { refused: `needs a name of up to ${MAX_TOPIC_TITLE_CHARS} characters` };
	}
	const thread = namedTopic(records, matter.id);
	if (!thread) return { refused: `names a topic that does not exist (${matter.id.slice(0, 40)})` };
	if (thread.messages.length >= MAX_DISCUSSION_MESSAGES * 2) return { refused: "names a topic that is full" };
	// As manage_topic: "none" ends no action dev3 still watches and no answer a task still waits for.
	if (storedNext(next).next === "none" && (thread.action?.event || owedAnswer(records, thread.id))) return { refused: "closes a topic that is still pending: use user or agent" };
	return { kind: "topic", thread, next };
}

/** The request for the line, or null when `text` needs none. */
export function matterAsk(records: readonly LedgerRecord[], text: string): string | null {
	if (!withoutTopicLine(text).trim()) return null;
	const checked = checkedMatter(records, answerMatter(text));
	return "refused" in checked
		? `[dev3] Your final reply ${checked.refused}. Is it for the user, and in which topic, or is it your working note? Answer with that one hidden line only: <!-- dev3-matter: d-1234abcd; user -->, <!-- dev3-matter: new "Short name"; none --> or <!-- dev3-matter: note -->.`
		: null;
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…` : text);
const firstLine = (text: string) => cut((text.split("\n").find((line) => /[\p{L}\p{N}]/u.test(line)) ?? text).replace(/^[\s#>*-]+|[*_`]/g, "").trim(), 80);

/** The records that file `reply` of run `runId`; none for a note, or for words the run already wrote there itself. */
export function replyRecords(records: readonly LedgerRecord[], runId: string, reply: StoredReply, at: string): LedgerRecord[] {
	const toolCallId = `reply:${reply.entryId}`;
	const text = cut(withoutTopicLine(reply.text).trim(), MAX_DISCUSSION_TEXT_CHARS);
	const written = records.filter(
		(record): record is Extract<LedgerRecord, { type: "topic-opened" | "topic-post" | "discussion-replied" }> =>
			record.type === "topic-opened" || record.type === "topic-post" || record.type === "discussion-replied",
	);
	// By the message's own id, whichever run reads it again.
	if (written.some((record) => record.type !== "topic-opened" && record.toolCallId === toolCallId)) return [];
	const elsewhere = written.filter((record) => record.runId === runId && record.toolCallId !== toolCallId && record.text?.trim() === text);
	// A crash may have left a topic started for this reply without it.
	const started = written.find((record) => record.type === "topic-opened" && record.toolCallId === toolCallId);

	let filing = [reply.text, ...[...(reply.asked ?? [])].reverse()].map((said) => checkedMatter(records, answerMatter(said))).find((each) => !("refused" in each)) as Filing | undefined;
	if (!filing) {
		// Only a reply that had its one request, or could have none, gets a topic of dev3's own.
		if (!reply.last && !reply.asked) return [];
		filing = { kind: "new", title: firstLine(text), next: "user" };
	}
	if (filing.kind === "note") return [];
	const { next, quiet } = storedNext(filing.next);
	const mark = { next, ...(quiet ? { quiet } : {}) };

	if (filing.kind === "topic") {
		const { thread } = filing;
		const resolve = topicResolver(records);
		if (elsewhere.some((record) => resolve(record.id) === thread.id)) return [];
		const answers = unansweredRead(records, thread, new Set());
		const filed: LedgerRecord[] = [
			answers?.length ? { type: "discussion-replied", at, id: thread.id, runId, toolCallId, text, answers, ...mark } : { type: "topic-post", at, id: thread.id, runId, toolCallId, text, ...mark },
		];
		if (thread.resolvedAt && next !== "none") filed.push({ type: "discussion-resolved", at, id: thread.id, resolved: false });
		// News in a topic the user closed makes it the agent's close, as manage_topic's does: else it stays unmarked.
		else if (thread.resolvedAt && !thread.resolvedBy && !quiet) filed.push({ type: "discussion-resolved", at, id: thread.id, resolved: true, by: "agent" });
		return filed;
	}

	if (elsewhere.length) return [];
	const id = started?.id ?? newDiscussionId(records, randomUUID);
	const said = runStartOf(records, runId)?.said;
	return [
		...(started ? [] : [{ type: "topic-opened", at, id, title: filing.title, runId, toolCallId } satisfies LedgerRecord]),
		...(said?.length === 1 && !said[0].quoted ? [{ type: "topic-heard", at, id, runId, toolCallId, message: said[0].id, text: said[0].text } satisfies LedgerRecord] : []),
		{ type: "topic-post", at, id, runId, toolCallId, text, ...mark },
	];
}

/** What an edit at `since` takes out of the topics: the replies filed for the runs it takes out of the chat. */
export function filedRepliesAfter(records: readonly LedgerRecord[], since: string): string[] {
	const from = Date.parse(since);
	const runs = new Set(records.flatMap((record) => (record.type === "run-start" && Date.parse(record.at) >= from ? [record.runId] : [])));
	return records.flatMap((record) => ((record.type === "topic-post" || record.type === "discussion-replied") && runs.has(record.runId) && record.toolCallId.startsWith("reply:") ? [record.toolCallId] : []));
}
