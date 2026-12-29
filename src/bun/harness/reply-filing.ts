/**
 * A coordinator's final reply is filed in the topic its hidden `dev3-matter:` line names: as pi stores it, and after a
 * crash from the stored message, once either way. Pure: which records to append to the ledger.
 * decisions/2026/12/27/topics-by-meaning.md
 */
import { createHash } from "node:crypto";
import { type AnswerMatter, answerMatter, withoutTopicLine } from "../../shared/harness-answer-topics";
import { MAX_DISCUSSION_MESSAGES, MAX_DISCUSSION_TEXT_CHARS, MAX_TOPIC_TITLE_CHARS } from "../../shared/harness-discussions";
import { type DiscussionThread, namedTopic, owedAnswer, takenWords, topicResolver, unansweredRead } from "./discussions";
import { currentConversation, latestRun, type LedgerRecord } from "./ledger";
import { NEXT_PARAMETER, storedNext, type TopicNext } from "./topic-tool";

/** A run whose reply is not filed yet, and the time span its session entries are in. */
export interface UnfiledRun {
	runId: string;
	from: number;
	to: number;
	ended: boolean;
}

export function unfiledRuns(records: readonly LedgerRecord[]): UnfiledRun[] {
	const current = currentConversation(records);
	const filed = new Set(current.flatMap((record) => (record.type === "reply-filed" && !record.entryId ? [record.runId] : [])));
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
	timestamp?: string;
	message?: { role?: string; content?: unknown; stopReason?: string };
}

/** A whole reply of the run, as dev3 files it. */
export interface Reply {
	entryId: string;
	text: string;
	/** Of one read back after a crash: when it was written. */
	at?: string;
	/** Cut by the length limit: a line left in an open fence is its example. */
	cut?: true;
	/** The run ended on it: without a usable line it gets a topic of dev3's own. */
	last: boolean;
	/** What the model said when dev3 asked for the line. */
	answer?: string;
}

type Block = { type?: string; text?: unknown };
const blocksOf = (content: unknown): Block[] => (Array.isArray(content) ? (content as Block[]) : []);
const textOfReply = (content: unknown) => blocksOf(content).flatMap((block) => (block?.type === "text" && typeof block.text === "string" ? [block.text] : [])).join("");

/** The whole replies among a run's stored messages, oldest first. A cut-off or failed one is none. */
export function storedReplies(entries: readonly SessionEntryLike[]): Reply[] {
	const replies: Reply[] = [];
	let tail: Reply | undefined;
	for (const { type, id, timestamp, message } of entries) {
		if (type !== "message" || !message) continue;
		if (message.role === "user") tail = undefined;
		if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") continue;
		const text = textOfReply(message.content);
		const whole = (message.stopReason === "stop" || message.stopReason === "length") && !blocksOf(message.content).some((block) => block?.type === "toolCall");
		const short = message.stopReason === "length" ? (true as const) : undefined;
		tail = whole && id && withoutTopicLine(text, short).trim() ? { entryId: id, text, at: timestamp, last: false, cut: short } : undefined;
		if (tail) replies.push(tail);
	}
	if (tail) tail.last = true;
	return replies;
}

type Filing = { kind: "note" } | { kind: "topic"; thread: DiscussionThread; next: TopicNext } | { kind: "new"; title: string; next: TopicNext; ownTitle?: true };

const isNext = (next: string): next is TopicNext => (NEXT_PARAMETER.enum as readonly string[]).includes(next);

/** What a reply's line asks for, or why it cannot be done. */
function checkedMatter(records: readonly LedgerRecord[], matter: AnswerMatter | undefined): Filing | { refused: string } {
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

/** dev3's question for the line, or null when `text` needs none. */
export function matterAsk(records: readonly LedgerRecord[], text: string, cutShort?: true): string | null {
	if (!withoutTopicLine(text, cutShort).trim()) return null;
	const checked = checkedMatter(records, answerMatter(text, cutShort));
	return "refused" in checked
		? `[dev3] Your final reply ${checked.refused}. Is it for the user, and in which topic, or is it your working note? Call no tool. Answer with that one hidden line only, on a line of its own: <!-- dev3-matter: d-1234abcd; user -->, <!-- dev3-matter: new "Short name"; none --> or <!-- dev3-matter: note -->.`
		: null;
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…` : text);
const firstLine = (text: string) => cut((text.split("\n").find((line) => /[\p{L}\p{N}]/u.test(line)) ?? text).replace(/^[\s#>*-]+|[*`]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "").trim(), 80);

/** The same in every dev3 that files the reply, so two of them start one topic. */
const startedTopicId = (runId: string, entryId: string) => `d-${createHash("sha256").update(`${runId}:${entryId}`).digest("hex").slice(0, 8)}`;

/**
 * The records that file `reply` of run `runId`; none for a note, or for words the agent already wrote there with a tool.
 * `pending`: steers the model has not got.
 */
export function replyRecords(records: readonly LedgerRecord[], runId: string, reply: Reply, at: string, pending: ReadonlySet<string> = new Set()): LedgerRecord[] {
	const current = currentConversation(records);
	const toolCallId = `reply:${reply.entryId}`;
	const whole = withoutTopicLine(reply.text, reply.cut).trim();
	const text = cut(whole, MAX_DISCUSSION_TEXT_CHARS);
	const written = current.filter(
		(record): record is Extract<LedgerRecord, { type: "topic-opened" | "topic-post" | "discussion-replied" }> =>
			record.type === "topic-opened" || record.type === "topic-post" || record.type === "discussion-replied",
	);
	// By the message's own id, whichever run reads it again.
	if (written.some((record) => record.type !== "topic-opened" && record.toolCallId === toolCallId)) return [];
	if (current.some((record) => record.type === "reply-filed" && record.entryId === reply.entryId)) return [];
	const byTool = written.filter((record) => record.runId === runId && !record.toolCallId.startsWith("reply:") && record.text?.trim() === whole);

	let filing = [answerMatter(reply.text, reply.cut), answerMatter(reply.answer ?? "")].map((said) => checkedMatter(records, said)).find((each) => !("refused" in each)) as Filing | undefined;
	// What an earlier attempt wrote before its write failed: not again, and a topic it opened is finished, line or not.
	const attempted = current.filter((record) => "toolCallId" in record && record.toolCallId === toolCallId);
	if (!filing) {
		if (!reply.last && !attempted.some((record) => record.type === "topic-opened")) return [];
		filing = { kind: "new", title: firstLine(text), next: "user", ownTitle: true };
	}
	// The model's answer is kept nowhere else: after a crash the reply would look like one without a line.
	if (filing.kind === "note") return reply.answer ? [{ type: "reply-filed", runId, at, entryId: reply.entryId }] : [];
	const { next, quiet } = storedNext(filing.next);
	const mark = { next, ...(quiet ? { quiet } : {}) };

	if (filing.kind === "topic") {
		const { thread } = filing;
		const resolve = topicResolver(records);
		if (byTool.some((record) => resolve(record.id) === thread.id)) return [];
		// Read back after a crash, behind what happened there since: it must not move the topic back, or undo a close.
		const late = !!reply.at && current.some((record) => "id" in record && resolve(record.id) === thread.id && Date.parse(record.at) > Date.parse(reply.at as string) && (record.type === "discussion-resolved" ? record.toolCallId !== toolCallId : "runId" in record && record.runId === runId));
		const answers = late ? null : unansweredRead(records, thread, pending);
		const post: LedgerRecord = answers?.length
			? { type: "discussion-replied", at, id: thread.id, runId, toolCallId, text, answers, ...mark }
			: { type: "topic-post", at, id: thread.id, runId, toolCallId, text, ...(late ? { late: true as const, ...(quiet ? { quiet } : {}) } : mark) };
		if (!thread.resolvedAt) return [post];
		// The close or reopen goes first: the post says the reply is filed, so a write that fails before it is done again.
		if (!late && next !== "none") return [{ type: "discussion-resolved", at, id: thread.id, resolved: false, toolCallId }, post];
		// News in a closed topic is the agent's close, as manage_topic's is: else it stays unmarked.
		return !quiet && !thread.resolvedBy ? [{ type: "discussion-resolved", at, id: thread.id, resolved: true, by: "agent", toolCallId }, post] : [post];
	}

	if (byTool.length) return [];
	const id = startedTopicId(runId, reply.entryId);
	const said = takenWords(records, runId, (inbox) => !pending.has(inbox) && !current.some((record) => record.type === "run-end" && record.runId === runId && record.steersUndelivered?.includes(inbox)));
	const opened: LedgerRecord[] = [
		{ type: "topic-opened", at, id, title: filing.title, ...(filing.ownTitle ? { ownTitle: true as const } : {}), runId, toolCallId },
		...(said.length === 1 && !said[0].quoted ? [{ type: "topic-heard", at, id, runId, toolCallId, message: said[0].id, text: said[0].text } satisfies LedgerRecord] : []),
		{ type: "topic-post", at, id, runId, toolCallId, text, ...mark },
	];
	return opened.filter((record) => !attempted.some((each) => each.type === record.type));
}

/** What an edit of the message sent at `since` takes out of the topics: the replies filed for what it takes out of the chat. */
export function filedRepliesAfter(records: readonly LedgerRecord[], since: string): string[] {
	const from = Date.parse(since);
	const current = currentConversation(records);
	const starts = current.filter((record) => record.type === "run-start");
	// Runs over before that message: a reply of theirs filed only now stays.
	const earlier = new Set(starts.flatMap((start, index) => (index + 1 < starts.length && Date.parse(starts[index + 1].at) <= from ? [start.runId] : [])));
	return [...new Set(current.flatMap((record) =>
		(record.type === "topic-opened" || record.type === "topic-heard" || record.type === "topic-post" || record.type === "discussion-replied") && record.toolCallId.startsWith("reply:") && Date.parse(record.at) >= from && !earlier.has(record.runId)
			? [record.toolCallId]
			: []))];
}
