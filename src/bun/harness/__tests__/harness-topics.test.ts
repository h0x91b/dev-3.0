import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { turnQuestions } from "../conversation";
import { replyRecords } from "../reply-filing";
import { claimedTopics, type DiscussionLive, discussionNotices, discussionsAfter, shownDiscussions, discussionThreads, finishedTopicsPage, namedTopic, newDiscussionId, quotedMessage, sourceTopics, threadOf, topicListing, unansweredQuestionOrMessage, unansweredRead, userWrote, withoutUnheardWords, wordsForTask } from "../discussions";
import { appendLedger, type LedgerRecord, type LedgerWords, readLedger } from "../ledger";
import { hostEvent } from "../host-event";
import { QUESTION_NOTE_TYPE, questionNoteExtension, questionNoteText } from "../question-note";
import { questionState } from "../questions";
import { createTopicEvents, TopicCloser, type TopicEventReaders } from "../topic-actions";
import { type HarnessTopicCall, type HarnessTopicReply, topicExtension } from "../topic-tool";
import { noteRequeued } from "../unsent-prompt";

const at = (second: number) => `2026-12-24T10:00:${String(second).padStart(2, "0")}.000Z`;
const words = (id: string, text: string, more: object = {}): LedgerWords => ({ id, text, ...more });
const start = (runId: string, second: number, said: LedgerWords[] = [], more: object = {}) => ({ type: "run-start", runId, at: at(second), pid: 1, instance: "i", ...(said.length ? { said } : {}), ...more }) as LedgerRecord;
const end = (runId: string, more: object = {}) => ({ type: "run-end", runId, at: at(59), outcome: "settled", piVersion: "1.7.0", ...more }) as LedgerRecord;
const steer = (runId: string, second: number, inbox: string, said: LedgerWords) => ({ type: "steer", runId, at: at(second), inbox, said }) as LedgerRecord;
const quote = (id: string, second: number, message: string, text: string, more: object = {}) => ({ type: "topic-heard", at: at(second), id, runId: "r1", toolCallId: `h-${second}`, message, text, ...more }) as LedgerRecord;
const post = (id: string, second: number, next = "agent", text = "On it") => ({ type: "topic-post", at: at(second), id, runId: "r1", toolCallId: `p-${second}`, text, next }) as LedgerRecord;
const openedByAgent = (id: string, second: number, more: object = {}) => ({ type: "topic-opened", at: at(second), id, runId: "r1", toolCallId: `c-${id}`, ...more }) as LedgerRecord;
const asked = (id: string, second: number, topicId: string, question = "Open the PR?") => ({ type: "question-asked", at: at(second), id, toolCallId: `c-${id}`, question, options: ["Yes", "No"], topicId }) as LedgerRecord;
const wrote = (id: string, second: number, text: string, notice = `n-${second}`) => ({ type: "discussion-message", at: at(second), id, text, notice }) as LedgerRecord;
const resolved = (id: string, second: number, more: object = {}) => ({ type: "discussion-resolved", at: at(second), id, resolved: true, ...more }) as LedgerRecord;
const merged = (id: string, into: string, second: number) => ({ type: "topic-merged", at: at(second), id, into }) as LedgerRecord;
const action = (id: string, second: number, more: object = {}) => ({ type: "topic-action", at: at(second), id, runId: "r1", toolCallId: `a-${second}`, reason: "Stuck", where: "seq:4", todo: "Answer it", ...more }) as LedgerRecord;
/** A question in topic `topicId`, asked at `second`, as a decision reads it. */
const question = (second = 2, topicId = "d-1") => ({ at: at(second), topicId });

const idle: DiscussionLive = { runId: null, pending: new Set() };
const view = (records: readonly LedgerRecord[], live = idle) => shownDiscussions(records, live, true).discussions.map((thread) => ({ id: thread.id, messages: thread.messages.map((message) => [message.from, message.text, message.state ?? ""]) }));
const texts = (records: readonly LedgerRecord[]) => discussionThreads(records).map((thread) => [thread.id, thread.messages.map((message) => message.text)]);

describe("the user's words from the chat", () => {
	it("open no topic by themselves", () => {
		const taken = turnQuestions([], {}, [{ text: "Fix the build" }]);
		expect(taken.said?.[0].id).toMatch(/^w-/);
		expect(discussionThreads([start("r1", 1, taken.said)])).toEqual([]);
	});

	const filed = [
		openedByAgent("d-1", 1, { title: "Release" }),
		start("r1", 2, [words("w-1", "ship it and squash")]), quote("d-1", 3, "w-1", "ship it", { next: "agent" }),
		steer("r1", 4, "m1", words("w-2", "not the docs")), quote("d-1", 5, "w-2", "not the docs", { next: "agent" }),
	];

	it("leave the topic with an undelivered steer or an edit of their message, and count for nothing", () => {
		expect(view(filed, { runId: "r1", pending: new Set() })).toEqual([{ id: "d-1", messages: [["user", "ship it", "answering"], ["user", "not the docs", "answering"]] }]);
		const undelivered = [...filed, end("r1", { steersUndelivered: ["m1"] })];
		expect(texts(undelivered)).toEqual([["d-1", ["ship it"]]]);
		expect(quotedMessage(undelivered, "not the docs")).toBeNull();
		expect(texts(withoutUnheardWords(filed, (inbox) => inbox === "m1"))).toEqual([["d-1", ["ship it"]]]);
		const edited = [...filed, end("r1"), start("r2", 10, [], { droppedDiscussions: discussionsAfter(filed, at(2)) })];
		expect(texts(edited)).toEqual([["d-1", []]]);
		expect(userWrote(edited, "ship it and squash", [question(1)])).toBeNull();
		// A steer the user took back did not bring the message under edit: the words before it did.
		const takenBack: LedgerRecord[] = [...filed, { type: "steers-returned", runId: "r1", at: at(6), inbox: ["m1"] }, end("r1")];
		expect(discussionsAfter(takenBack, at(7))).toContain("w-1");
	});

	it("never come from a run the model did not get, and count once when they are sent again", () => {
		expect(quotedMessage([start("r1", 1, [words("w-1", "Hi")]), end("r1", { promptSent: false })], "hi")).toBeNull();
		const requeued = [start("r1", 1, [words("w-1", "Hi")]), end("r1", { outcome: "error" }), { type: "input-requeued", at: at(2), runId: "r1" } as LedgerRecord];
		expect(quotedMessage(requeued, "hi")).toBeNull();
		expect(quotedMessage([...requeued, start("r2", 3, [words("w-2", "Hi", { inbox: "m1" })])], "hi")?.message).toBe("w-2");
		// A direct send that crashed leaves no usable first copy of the words.
		const dir = mkdtempSync(join(tmpdir(), "harness-topics-"));
		appendLedger(dir, start("r1", 1, [words("w-1", "Hi")]));
		noteRequeued(dir, "r1");
		expect(quotedMessage(readLedger(dir), "hi")).toBeNull();
	});

	it("keep their ids through a retry and through the run after an approval decision", () => {
		const records = [start("r1", 1, [words("w-1", "Hi")]), steer("r1", 2, "m1", words("w-2", "Also this")), end("r1", { outcome: "error" })];
		expect(turnQuestions(records, { retry: { runId: "r1" } as never }, []).said?.map((each) => each.id)).toEqual(["w-1", "w-2"]);
		const parked = [start("r1", 1, [words("w-1", "Clean up")]), end("r1", { parked: { calls: [], head: null, worktree: "/wt" } })];
		const decision = turnQuestions(parked, { approval: { run: false } as never }, []);
		expect(decision.said).toEqual([{ id: "w-1", text: "Clean up" }]);
		// Editing dev3's decision message leaves the user's words alone.
		expect(discussionsAfter([...parked, start("r2", 3, decision.said)], at(4))).toEqual([]);
	});

	it("are quoted from the newest message that holds them, as the user spelt them", () => {
		const records = [start("r1", 1, [words("w-1", "Open the  PR"), words("w-2", "OPEN THE PR now")]), start("r2", 3, [words("w-3", "open the pr", { quoted: true })])];
		expect(quotedMessage(records, "open the pr")).toMatchObject({ message: "w-2", text: "OPEN THE PR" });
		expect(quotedMessage(records, "merge the pr")).toBeNull();
	});
});

describe("an older dev3's ledger", () => {
	const older = (runId: string, second: number, topics: LedgerWords[]) => start(runId, second, [], { topics });
	const said = (second: number, text: string, runId = "r1") => ({ type: "topic-said", at: at(second), ids: ["d-1"], runId, text, messageId: `said-${second}` }) as LedgerRecord;
	const next = { type: "topic-next", at: at(2), id: "d-1", runId: "r1", next: "user" } as LedgerRecord;

	it("still shows a topic per message with the copied reply, and uses a next given without a text once", () => {
		const topics = [words("d-1", "Hi")];
		const lost = [older("r1", 1, topics), next, end("r1", { outcome: "error" }), older("r2", 3, topics), end("r2")];
		const first = [...lost, said(4, "Which one?", "r2")];
		expect(view(first)).toEqual([{ id: "d-1", messages: [["user", "Hi", ""], ["agent", "Which one?", ""]] }]);
		expect(shownDiscussions(first, idle, true).discussions[0]).toMatchObject({ startedBy: "chat", turn: "user" });
		expect(shownDiscussions([...first, said(5, "Noted.", "r2")], idle, true).discussions[0].turn).toBe("none");
		// Its words still decide a question, but no other topic quotes them.
		expect(userWrote(first, "hi", [question(0)])?.from).toBe("chat:d-1");
		expect(quotedMessage(first, "hi")).toBeNull();
	});
});

describe("a filed reply", () => {
	const topic = openedByAgent("d-1", 1, { title: "Build", text: "Checking.", next: "agent" });

	it("leaves an existing topic when the message before it is edited", () => {
		const records = [topic, start("r1", 3, [words("w-1", "And?")]), { type: "topic-post", at: at(5), id: "d-1", runId: "r1", toolCallId: "reply:e1", text: "Broken.", next: "none" } as LedgerRecord, end("r1")];
		// pi stored the message after its run had started.
		const { droppedDiscussions } = turnQuestions(records, { editedAt: at(4) }, []);
		expect(texts([...records, start("r2", 6, [], { droppedDiscussions })])).toEqual([["d-1", ["Checking."]]]);
	});

	it("read back after a crash, does not reopen a topic the user closed since", () => {
		const records = [topic, start("r1", 2), { type: "discussion-resolved", at: at(5), id: "d-1", resolved: true } as LedgerRecord];
		const filed = replyRecords(records, "r1", { entryId: "e1", text: "Broken.\n<!-- dev3-matter: d-1; user -->", at: at(4) }, at(9));
		expect(shownDiscussions([...records, ...filed], idle, true).discussions[0]).toMatchObject({ resolvedAt: expect.any(String), turn: "none", messages: [{ text: "Checking." }, { text: "Broken." }] });
		const quiet = replyRecords(records, "r1", { entryId: "e1", text: "Done.\n<!-- dev3-matter: d-1; status -->", at: at(4) }, at(9));
		expect(shownDiscussions([...records, ...quiet], idle, true).discussions[0]).toMatchObject({ turn: "none", messages: [{ text: "Checking." }, { text: "Done." }] });
	});

	it("read back after a crash, does not move the topic off what its run said there since", () => {
		const records = [topic, start("r1", 2), post("d-1", 5, "user", "Which branch?")];
		const filed = replyRecords(records, "r1", { entryId: "e1", text: "Broken.\n<!-- dev3-matter: d-1; none -->", at: at(4) }, at(9));
		expect(shownDiscussions([...records, ...filed], idle, true).discussions[0]).toMatchObject({ turn: "user", messages: [{ text: "Checking." }, { text: "Which branch?" }, { text: "Broken." }] });
	});
});

describe("a topic's question and messages", () => {
	const records = [openedByAgent("d-1", 1, { taskSeq: 7 }), asked("q-1", 2, "d-1")];

	it("starts with no messages when the agent asks, and carries its task and question", () => {
		expect(shownDiscussions(records, idle, true).discussions).toEqual([{ id: "d-1", startedBy: "agent", at: at(1), taskSeq: 7, turn: "user", turnAt: at(2), messages: [] }]);
		expect(questionState(records).open).toMatchObject([{ id: "q-1", topicId: "d-1" }]);
	});

	it("tells the agent what the user wrote there, with its open questions and how to settle them", () => {
		const [notice] = discussionNotices([...records, wrote("d-1", 3, "Yes, open it")]);
		expect(notice.part).toEqual({ kind: "discussion", id: "d-1", messageId: "n-3", quote: "Open the PR?", text: "Yes, open it" });
		expect(notice.text).toContain('the topic "Open the PR?" (task #7)');
		expect(notice.text).toContain('- q-1: "Open the PR?"');
		expect(notice.text).toContain("settle_question");
		expect(notice.text).toContain('reply_in_discussion (discussionId "d-1")');
	});

	it("cannot be closed with an open question or an unanswered message in it, a quote from the chat aside", () => {
		expect(unansweredQuestionOrMessage(records, discussionThreads(records)[0])).toContain("q-1");
		const answered = [...records, { type: "question-answered", at: at(3), id: "q-1", text: "Yes", notice: "x" } as LedgerRecord, wrote("d-1", 4, "And?")];
		expect(unansweredQuestionOrMessage(answered, discussionThreads(answered)[0])).toContain("no answer yet");
		const chat = [openedByAgent("d-2", 1), start("r1", 2, [words("w-1", "ok")]), quote("d-2", 3, "w-1", "ok", { next: "agent" })];
		expect(unansweredQuestionOrMessage(chat, discussionThreads(chat)[0])).toBeNull();
	});

	it("moves into an older topic with its messages and questions, which opens again", () => {
		const moved = [
			openedByAgent("d-old", 1), post("d-old", 2, "none", "Old matter"), resolved("d-old", 3),
			openedByAgent("d-new", 4), asked("q-1", 5, "d-new"), post("d-new", 6, "user", "About that again"), merged("d-new", "d-old", 7),
		];
		expect(discussionThreads(moved).map((thread) => [thread.id, thread.resolvedAt, thread.messages.map((message) => message.text)])).toEqual([["d-old", undefined, ["Old matter", "About that again"]]]);
		expect(questionState(moved).open).toMatchObject([{ id: "q-1", topicId: "d-old" }]);
		expect(namedTopic(moved, "d-new")?.id).toBe("d-old");
	});

	it("goes on from a cursor whose topic was reopened", () => {
		const closed = (index: number) => ({ type: "discussion-resolved", at: `2026-12-24T11:00:${String(index).padStart(2, "0")}.000Z`, id: `d-${index}`, resolved: true }) as LedgerRecord;
		const records = Array.from({ length: 60 }, (_, index) => [openedByAgent(`d-${index}`, 1, { text: "News", next: "user" }), closed(index)]).flat();
		const { next } = finishedTopicsPage(records, idle, true);
		expect(next).toEqual({ at: "2026-12-24T11:00:10.000Z", id: "d-10" });
		const rest = finishedTopicsPage([...records, { type: "discussion-resolved", at: at(59), id: "d-10", resolved: false }], idle, true, next ?? undefined);
		expect(rest.topics.map((topic) => topic.id)).toEqual(Array.from({ length: 10 }, (_, index) => `d-${9 - index}`));
		expect(rest.next).toBeNull();
	});

	it("never reuses an id of a thread or of a chat message", () => {
		const used = [openedByAgent("d-aaaaaaaa", 1), start("r1", 2, [], { topics: [words("d-bbbbbbbb", "Hi")] }), steer("r1", 3, "m1", words("w-cccccccc", "Yo"))];
		const random = ["aaaaaaaa", "bbbbbbbb", "cccccccc", "cccccccc", "dddddddd"];
		expect(newDiscussionId(used, () => random.shift()!)).toBe("d-cccccccc");
		expect(newDiscussionId(used, () => random.shift()!, [], "w")).toBe("w-dddddddd");
	});
});

describe("whose turn a topic is", () => {
	const news = (next?: string) => openedByAgent("d-1", 1, { text: "News", ...(next ? { next } : {}) });
	const open = [openedByAgent("d-1", 1), asked("q-1", 2, "d-1")];
	const hi = [openedByAgent("d-1", 1), start("r1", 1, [words("w-1", "Hi")])];
	const chat = [...hi, quote("d-1", 1, "w-1", "Hi", { next: "agent" })];
	const answered = (more: object = {}) => ({ type: "question-answered", at: at(3), id: "q-1", text: "Yes", notice: "n", ...more }) as LedgerRecord;
	const dismissed = { type: "question-closed", at: at(3), id: "q-1", by: "user", notice: "n" } as LedgerRecord;
	const took = [start("r2", 4, [], { inbox: ["n"] }), end("r2")];
	const running = { runId: "r1", pending: new Set<string>() };
	const user = { turn: "user" };
	const agent = { turn: "agent" };
	const none = (second: number) => ({ turn: "none", turnAt: at(second) });

	it.each<[string, LedgerRecord[], DiscussionLive, object]>([
		["1 closed, nothing newer", [news("user"), resolved("d-1", 3)], idle, none(3)],
		["2 the user's words still being answered", chat, running, agent],
		["2 a question its answering run asked, while it goes on", [...chat, asked("q-1", 2, "d-1")], running, user],
		["3 the quote's run failed", [...chat, end("r1", { outcome: "error" })], idle, user],
		["3 a quote goes by the run that filed it, not the one that took the words", [...hi, end("r1", { outcome: "error" }), start("r2", 2), quote("d-1", 3, "w-1", "Hi", { runId: "r2", next: "none" }), end("r2")], idle, none(1)],
		["3 its run waits to go on by itself", [...chat, end("r1", { outcome: "error" }), { type: "retry-wait", at: at(60), runId: "r1", attempt: 1, due: 1 } as LedgerRecord], idle, agent],
		["3 the quote's run settled: as its next says", [...hi, quote("d-1", 1, "w-1", "Hi", { next: "none" }), end("r1")], idle, none(1)],
		["3 a reply typed there, whose turn ended without an answer", [news(), wrote("d-1", 3, "And?"), start("r2", 4, [], { inbox: ["n-3"] }), end("r2")], idle, user],
		["4 a question open", open, idle, user],
		["5 a decision nobody has taken", [...open, answered()], idle, agent],
		["5 a decision whose run crashed", [...open, answered(), start("r2", 4, [], { inbox: ["n"] })], idle, user],
		["5 a decision whose run failed", [...open, answered(), start("r2", 4, [], { inbox: ["n"] }), end("r2", { outcome: "error" })], idle, user],
		["6 a decision whose run ended with nothing said", [...open, answered(), ...took], idle, none(59)],
		["6 words recorded as a decision: the settling run ends it", [start("r1", 1), ...open, answered({ fromChat: true }), end("r1")], idle, none(59)],
		["7 the last question dismissed", [...open, dismissed], idle, none(3)],
		["7 an open action outlasts a dismissed question", [...open, action("d-1", 2), dismissed], idle, user],
		["7 an open action outlasts an answered question", [...open, action("d-1", 2), answered()], idle, user],
		["7 a dismissed question leaves the topic in progress", [news("agent"), asked("q-1", 2, "d-1"), dismissed], idle, agent],
		["7 what the agent asked of the user during a dismissed question goes with it", [news("agent"), asked("q-1", 2, "d-1"), post("d-1", 3, "user"), { ...dismissed, at: at(4) } as LedgerRecord], idle, { ...agent, turnAt: at(1) }],
		["7 the agent's reply under a dismissed question still owes the user's words", [news("agent"), wrote("d-1", 2, "And?"), asked("q-1", 3, "d-1"), { type: "discussion-replied", at: at(4), id: "d-1", runId: "r1", toolCallId: "t", text: "Which one?", answers: ["n-2"], next: "user" } as LedgerRecord, { ...dismissed, at: at(5) } as LedgerRecord], idle, agent],
		["7 reopened only for a question, dismissed: closed as before", [news("agent"), resolved("d-1", 2), resolved("d-1", 3, { resolved: false, forQuestion: "q-1" }), asked("q-1", 4, "d-1"), post("d-1", 5, "user"), { ...dismissed, at: at(6) } as LedgerRecord], idle, none(2)],
		["7 a quote whose run failed after a question that was then dismissed", [...chat, asked("q-1", 2, "d-1"), post("d-1", 3, "user"), end("r1", { outcome: "error" }), { ...dismissed, at: at(59) } as LedgerRecord], idle, user],
		["7 a lost reply outweighs another question's answer", [news("agent"), wrote("d-1", 2, "And?"), start("r2", 3, [], { inbox: ["n-2"] }), end("r2", { at: at(4) }), asked("q-1", 5, "d-1"), { type: "discussion-replied", at: at(6), id: "d-1", runId: "r2", toolCallId: "t", text: "Which one?", answers: ["n-2"], next: "user" } as LedgerRecord, asked("q-2", 7, "d-1"), { ...answered({ notice: "n3" }), id: "q-2", at: at(8) } as LedgerRecord, start("r3", 9, [], { inbox: ["n3"] }), end("r3", { at: at(10) }), { ...dismissed, at: at(11) } as LedgerRecord], idle, agent],
		["7 a lost reply outweighs a merge into a finished topic", [news("agent"), wrote("d-1", 2, "And?"), start("r2", 3, [], { inbox: ["n-2"] }), end("r2", { at: at(4) }), asked("q-1", 5, "d-1"), { type: "discussion-replied", at: at(6), id: "d-1", runId: "r2", toolCallId: "t", text: "Which one?", answers: ["n-2"], next: "user" } as LedgerRecord, openedByAgent("d-2", 7, { text: "Done", next: "none" }), merged("d-1", "d-2", 8), { ...dismissed, at: at(9) } as LedgerRecord], idle, agent],
		["7 a finish an older dev3 made after a dismissal stands", [news("agent"), wrote("d-1", 2, "And?"), start("r2", 3, [], { inbox: ["n-2"] }), end("r2", { at: at(4) }), asked("q-1", 5, "d-1"), { type: "discussion-replied", at: at(6), id: "d-1", runId: "r2", toolCallId: "t", text: "Which one?", answers: ["n-2"], next: "user" } as LedgerRecord, { ...dismissed, at: at(7) } as LedgerRecord, resolved("d-1", 8, { by: "agent" })], idle, none(8)],
		["8 the agent goes on", [news("agent")], idle, agent],
		["8 the agent needs the user", [news("user")], idle, user],
		["8 the agent only told", [news()], idle, none(1)],
		["8 the newest next in the ledger, though its words are older", [...hi, post("d-1", 3, "user"), quote("d-1", 4, "w-1", "Hi", { next: "none" }), end("r1")], idle, none(3)],
	])("says whose turn it is: %s", (_row, records, live, expected) => {
		const [thread] = shownDiscussions(records, live, true).discussions;
		expect({ turn: thread.turn, ...(thread.turn === "none" || "turnAt" in expected ? { turnAt: thread.turnAt } : {}) }).toEqual(expected);
	});

	const typed = [news("agent"), wrote("d-1", 2, "And?")];
	const takenBy = start("r1", 3, [], { inbox: ["n-2"] });
	it.each<[string, LedgerRecord[], DiscussionLive, object]>([
		["on its way", typed, running, { turn: "agent" }],
		["held for approval", [...typed, takenBy, end("r1", { parked: { calls: [], head: null, worktree: "/wt" } })], idle, { turn: "agent" }],
		["a run has taken it", [...typed, takenBy], running, { turn: "agent", work: "message" }],
		["its failed run waits to go on by itself", [...typed, takenBy, end("r1", { outcome: "error" }), { type: "retry-wait", at: at(60), runId: "r1", attempt: 1, due: 1 } as LedgerRecord], idle, { turn: "agent" }],
	])("says the agent is on a message only while a run is: %s", (_row, records, live, expected) => {
		const [thread] = shownDiscussions(records, live, true).discussions;
		expect({ turn: thread.turn, ...(thread.work ? { work: thread.work } : {}) }).toEqual(expected);
	});

	it("leaves the user's message without an answer when the reply to it went with a dismissed question", () => {
		const typed = [news("agent"), wrote("d-1", 2, "And?"), start("r2", 2, [], { inbox: ["n-2"] }), end("r2")];
		const reply = (second: number, next: string, answers = ["n-2"]) => ({ type: "discussion-replied", at: at(second), id: "d-1", runId: "r2", toolCallId: `t-${second}`, text: "Which one?", answers, next }) as LedgerRecord;
		const under = [...typed, asked("q-1", 3, "d-1"), reply(4, "user")];
		const gone = [...under, { ...dismissed, at: at(5) } as LedgerRecord];
		const blocked = (records: LedgerRecord[]) => unansweredQuestionOrMessage(records, discussionThreads(records)[0]);
		expect(blocked(under)).toContain("q-1");
		// Still to be answered for good, though the agent has nothing to be told of.
		expect(unansweredRead(under, discussionThreads(under)[0], new Set())).toEqual(["n-2"]);
		expect(blocked(gone)).not.toBeNull();
		expect(shownDiscussions(gone, idle, true).discussions[0].turn).toBe("agent");
		expect(blocked([...under, { ...answered(), at: at(5) } as LedgerRecord])).toBeNull();
		// An older ledger named no message in the genuine reply.
		expect(blocked([...under, reply(6, "agent", []), { ...dismissed, at: at(7) } as LedgerRecord])).toBeNull();
		expect(blocked([...gone, reply(6, "agent", [])])).toBeNull();
		expect(blocked([...gone, post("d-1", 6, "none")])).toBeNull();
		// A late filed reply settles nothing, its close neither.
		const late = { type: "topic-post", at: at(7), id: "d-1", runId: "r1", toolCallId: "reply:e1", text: "On it", late: true } as LedgerRecord;
		expect(blocked([...gone, resolved("d-1", 6), resolved("d-1", 7, { by: "agent", toolCallId: "reply:e1" }), late])).not.toBeNull();
		// Nor did it name one in a run's filed final reply, unlike an ordinary `manage_topic` post that does not finish the topic.
		const filed = { ...post("d-1", 6), toolCallId: "reply:e1" } as LedgerRecord;
		expect(blocked([...under, filed, { ...dismissed, at: at(7) } as LedgerRecord])).toBeNull();
		expect(blocked([...under, post("d-1", 6), { ...dismissed, at: at(7) } as LedgerRecord])).not.toBeNull();
		expect(blocked([...typed, reply(3, "agent"), asked("q-1", 4, "d-1"), reply(5, "user"), { ...dismissed, at: at(6) } as LedgerRecord])).toBeNull();
	});

	it("goes back to finished when a question asked after its answered one is dismissed", () => {
		const finished = [news("agent"), asked("q-1", 2, "d-1"), answered(), start("r2", 4, [], { inbox: ["n"] }), end("r2")];
		const again = [asked("q-2", 60, "d-1"), post("d-1", 61, "user"), { ...dismissed, id: "q-2", at: at(62), notice: "n2" } as LedgerRecord];
		const stands = (records: LedgerRecord[]) => shownDiscussions(records, idle, true).discussions.map(({ turn, turnAt }) => ({ turn, turnAt }));
		expect(stands([...finished, ...again])).toEqual(stands(finished));
	});

	it("keeps since when a topic waits when one with a dismissed question is merged into it", () => {
		const waiting = [openedByAgent("d-2", 1, { text: "News", next: "agent" }), post("d-2", 3, "user")];
		const joined = [openedByAgent("d-1", 1), asked("q-1", 2, "d-1"), ...waiting, merged("d-1", "d-2", 4), { ...dismissed, at: at(5) } as LedgerRecord];
		const stands = (records: LedgerRecord[]) => shownDiscussions(records, idle, true).discussions.map(({ id, turn, turnAt }) => ({ id, turn, turnAt }));
		expect(stands(joined)).toEqual(stands(waiting));
	});

	it("stays open for the user's words when an edit takes away the question that had reopened it", () => {
		const records = [openedByAgent("d-1", 1), resolved("d-1", 2), resolved("d-1", 3, { resolved: false, forQuestion: "q-1" }), asked("q-1", 4, "d-1")];
		const edited = start("r2", 6, [], { droppedQuestions: ["q-1"] });
		expect(discussionThreads([...records, edited])[0].resolvedAt).toBe(at(2));
		expect(discussionThreads([...records, wrote("d-1", 5, "Wait"), edited])[0].resolvedAt).toBeUndefined();
	});

	it("brings an action back only after the user's own close, and dev3 closes only the request it saw end", () => {
		const event = { projectId: "p1", taskId: "t4", id: "prompt", version: "r-1" };
		const linked = [openedByAgent("d-1", 1), action("d-1", 2, { event })];
		const held = (records: LedgerRecord[]) => discussionThreads(records)[0].action;
		const reopened = resolved("d-1", 4, { resolved: false, undo: true });
		expect(held([...linked, resolved("d-1", 3), reopened])).toMatchObject({ event });
		// Writing there again is no Undo, and the agent's later "none" ends it for good.
		expect(held([...linked, resolved("d-1", 3), resolved("d-1", 4, { resolved: false })])).toBeUndefined();
		expect(held([...linked, resolved("d-1", 3), post("d-1", 4, "none"), reopened])).toBeUndefined();
		for (const by of ["agent", "dev3"]) expect(held([...linked, resolved("d-1", 3, { by, event }), reopened])).toBeUndefined();
		const newer = [...linked, action("d-1", 3, { event: { ...event, version: "r-2" } }), resolved("d-1", 4, { by: "dev3", event })];
		expect(discussionThreads(newer)[0].resolvedAt).toBeUndefined();
	});

	it("says since when the topic has been on that side", () => {
		const side = (records: LedgerRecord[]) => shownDiscussions(records, idle, true).discussions.map((thread) => [thread.turn, thread.turnAt])[0];
		const waiting = [news("agent"), asked("q-1", 3, "d-1")];
		expect(side(waiting)).toEqual(["user", at(3)]);
		expect(side([...waiting, { type: "question-answered", at: at(5), id: "q-1", text: "Yes", notice: "n" } as LedgerRecord, post("d-1", 7)])).toEqual(["agent", at(5)]);
	});

	it("answers only the message the recorded words came from", () => {
		const records = (...follow: LedgerRecord[]) => [
			...open, wrote("d-1", 3, "Open it"), ...follow, start("r2", 6, [], { inbox: ["n-3", "n-4"] }),
			answered({ fromChat: true, quotedFrom: "n-3" }), end("r2"),
		];
		expect(unansweredQuestionOrMessage(records(), discussionThreads(records())[0])).toBeNull();
		expect(view(records(wrote("d-1", 4, "And the tests?")))[0].messages.map((message) => message[2])).toEqual(["", "silent"]);
		const twice = [...records(), wrote("d-1", 7, "Open it"), start("r3", 8, [], { inbox: ["n-7"] })];
		expect(userWrote(twice, "open it", [question()])?.from).toBe("n-7");
	});

	it("keeps what the user has seen, and a merge leaves unread news unread", () => {
		const news = [openedByAgent("d-1", 1, { text: "Old", next: "user" }), openedByAgent("d-2", 2, { text: "New", next: "user" })];
		const seen = (id: string, second: number) => ({ type: "discussion-read", at: at(3), id, to: at(second) }) as LedgerRecord;
		const mark = (...read: LedgerRecord[]) => shownDiscussions([...news, ...read], idle, true).discussions[0].readTo;
		expect(mark(seen("d-1", 1))).toBe(at(1));
		const together = merged("d-1", "d-2", 4);
		expect(mark(seen("d-1", 1), together)).toBe("2026-12-24T10:00:01.999Z");
		expect(mark(seen("d-2", 2), together)).toBeUndefined();
		expect(mark(seen("d-1", 1), seen("d-2", 2), together)).toBe(at(2));
	});

	it("never cuts a thread on a reply with the old finished topics", () => {
		const margin = { type: "discussion-opened", at: at(1), id: "d-m", anchor: { entryId: "e", quote: "q", before: "", after: "", nth: 0 }, anchorAt: at(1), text: "Why?", notice: "n-m" } as LedgerRecord;
		const records = [margin, resolved("d-m", 2), ...Array.from({ length: 50 }, (_, index) => [openedByAgent(`d-${index}`, 3), resolved(`d-${index}`, 4)]).flat()];
		const shown = shownDiscussions(records, idle, true);
		expect(shown.finishedTopics).toBe(51);
		expect(shown.discussions.map((thread) => thread.id)).toContain("d-m");
		// A chat without topics has no place for the others.
		expect(shownDiscussions(records, idle, false).discussions.map((thread) => thread.id)).toEqual(["d-m"]);
	});
});

describe("a request a topic waits on", () => {
	it("is not over for a prompt never seen here, as after a restart, nor while another prompt is open", async () => {
		let open: { id: string; version: string }[] = [];
		const events = createTopicEvents({ watched: async () => [], current: async () => open, board: async () => ({ tasks: [], current: () => true }), onChange: () => () => {} });
		const prompt = { projectId: "p1", taskId: "t4", id: "prompt", version: "r-1" };
		expect(await events.state(prompt)).toBe("absent");
		expect(await events.state({ ...prompt, id: "launch-failed" })).toBe("gone");
		open = [{ id: "prompt", version: "r-1" }];
		expect(await events.state(prompt)).toBe("present");
		open = [{ id: "prompt", version: "r-2" }];
		expect(await events.state(prompt)).toBe("absent");
		open = [];
		expect(await events.state(prompt)).toBe("gone");
	});
});

describe("dev3's close of a topic whose task is closed", () => {
	it("is ignored when it was written before dev3 saw a newer message or answer", () => {
		const records = [openedByAgent("d-1", 1, { taskSeq: 7, text: "In canary.", next: "agent" })];
		const close = resolved("d-1", 9, { by: "dev3", seen: claimedTopics(records, idle)[0].seen });
		const closedAt = (list: LedgerRecord[]) => discussionThreads([...list, close])[0].resolvedAt;
		expect(closedAt(records)).toBe(at(9));
		expect(closedAt([...records, post("d-1", 3)])).toBeUndefined();
		const answered = { type: "question-answered", at: at(3), id: "q-1", text: "Yes", notice: "n" } as LedgerRecord;
		expect(closedAt([...records, asked("q-1", 2, "d-1"), answered])).toBeUndefined();
		// The agent went on without reading the answer: dev3 does not even try.
		expect(claimedTopics([...records, asked("q-1", 2, "d-1"), answered, post("d-1", 4)], idle)).toEqual([]);
	});

	it("counts Ask again in an open topic as the user's latest word", () => {
		const records = [
			openedByAgent("d-1", 1, { taskSeq: 7, text: "News" }), wrote("d-1", 2, "And?"), start("r1", 3, [], { inbox: ["n-2"] }), end("r1", { outcome: "error" }),
			{ type: "discussion-notice", at: at(4), id: "d-1", messageId: "n-2", notice: "n-4" } as LedgerRecord, start("r2", 5, [], { inbox: ["n-4"] }),
			{ type: "discussion-replied", at: at(6), id: "d-1", runId: "r2", toolCallId: "t", text: "On it.", answers: ["n-2"], next: "agent" } as LedgerRecord, end("r2"),
		];
		expect(claimedTopics(records, idle)).toMatchObject([{ topicId: "d-1", userAt: at(4) }]);
	});

	const done = (statusEnteredAt: string, status: "completed" | "cancelled" = "completed", seq = 7) => ({ seq, status, statusEnteredAt });
	type Rows = () => Promise<Awaited<ReturnType<TopicEventReaders["board"]>>["tasks"]>;
	it.each<[string, Rows, [number, string][]]>([
		["every variant closed: the latest close", async () => [done(at(3)), done(at(5), "cancelled"), { seq: 7, status: "completed", movedAt: at(4) }, { seq: 8, status: "in-progress" }], [[7, at(5)]]],
		["one variant open", async () => [done(at(3)), { seq: 7, status: "review-by-user" }], []],
		["a variant closed at no known time", async () => [done(at(3)), { seq: 7, status: "completed" }], []],
		["a board that cannot be read", async () => Promise.reject(new Error("EACCES")), []],
	])("takes a task as closed only when it can tell: %s", async (_row, rows, expected) => {
		const board = async () => ({ tasks: await rows(), current: () => true });
		const events = createTopicEvents({ watched: async () => [], current: async () => [], board, onChange: () => () => {} });
		expect([...(await events.closedTasks("p1")).closed]).toEqual(expected);
	});

	it("reads again when a save overtakes the read, and closes no task reopened since, though nobody said so", async () => {
		vi.useFakeTimers();
		onTestFinished(() => void vi.useRealTimers());
		let saves = 0;
		let reads = 0;
		let reopened = false;
		const events = createTopicEvents({
			watched: async () => [],
			current: async () => [],
			board: async () => {
				// The first read is overtaken by a save about something else.
				const read = ++reads === 1 ? saves++ : saves;
				const tasks = [7, 8].map((seq) => ({ seq, status: seq === 8 && reopened ? ("in-progress" as const) : ("completed" as const), statusEnteredAt: at(3) }));
				return { tasks, current: () => saves === read };
			},
			onChange: () => () => {},
		});
		const closed: string[] = [];
		const claimed = () => [7, 8].map((taskSeq) => ({ topicId: `d-${taskSeq}`, taskSeq, seen: "m-1", at: at(1) }));
		const closeClaimed = (_of: string, { topicId }: { topicId: string }) => {
			if (closed.includes(topicId)) return;
			closed.push(topicId);
			// Another dev3 reopens the other task as this close is written.
			reopened = true;
			saves++;
		};
		new TopicCloser<string>(events, { linked: () => [], close: () => {}, projectId: () => "p1", claimed, closeClaimed }).look("t1", "t1");
		await vi.advanceTimersByTimeAsync(1_000);
		expect(closed).toEqual(["d-7"]);
		expect(reads).toBe(3);
	});
});

describe("a withdrawn question", () => {
	it("sends its topic to the Archive and leaves another topic's open one for the user", () => {
		const withdrawn = { type: "question-closed", at: at(5), id: "q-1", by: "agent", reason: "Answered in the task", notice: "n" } as LedgerRecord;
		const records = [openedByAgent("d-1", 1), asked("q-1", 2, "d-1"), openedByAgent("d-2", 3), asked("q-2", 4, "d-2"), withdrawn];
		const turns = shownDiscussions(records, idle, true).discussions.map((thread) => [thread.id, thread.turn]);
		expect(Object.fromEntries(turns)).toEqual({ "d-1": "none", "d-2": "user" });
	});
});

describe("settling a question with the user's words", () => {
	const records = [openedByAgent("d-1", 1), start("r1", 1, [words("w-1", "Open the PR when ready")]), asked("q-1", 2, "d-1"), steer("r1", 3, "m1", words("w-2", "Yes, OPEN  it\nnow")), openedByAgent("d-3", 4, { text: "Shall I merge?" })];

	it("finds them in what the user wrote after the question, whitespace and case aside", () => {
		expect(userWrote(records, "open it now", [question()])).toEqual({ words: "OPEN  it\nnow", from: "w-2" });
		expect(userWrote([...records, wrote("d-1", 5, "Merge it"), start("r2", 6, [], { inbox: ["n-5"] })], "merge it", [question()])?.words).toBe("Merge it");
	});

	it("matches whole words only, in any script, whatever punctuation surrounds the quote", () => {
		const after = (text: string) => [asked("q-1", 2, "d-1"), openedByAgent("d-1", 1), wrote("d-1", 3, text), start("r2", 4, [], { inbox: ["n-3"] })];
		expect(userWrote(after("Это другая задача"), "да", [question()])).toBeNull();
		expect(userWrote(after("Rotate the token"), "ok", [question()])).toBeNull();
		expect(userWrote(after("Да, открывай"), "«да».", [question()])?.words).toBe("Да");
		expect(userWrote(after("ok, go on"), '"OK!"', [question()])?.words).toBe("ok");
		expect(userWrote(after("Открывай PR (черновик)"), "открывай pr (черновик)", [question()])?.words).toBe("Открывай PR (черновик)");
		expect(userWrote(after("Да"), "...", [question()])).toBeNull();
	});

	it("refuses words written before it, the agent's own, a quote too short or one never written", () => {
		expect(userWrote(records, "when ready", [question()])).toBeNull();
		expect(userWrote(records, "Shall I merge?", [question()])).toBeNull();
		expect(userWrote(records, "y", [question()])).toBeNull();
		expect(userWrote(records, "do not open it", [question()])).toBeNull();
	});

	it("gives a task's question no reply another decision was read from, but what the user said before it", () => {
		const decision = (id: string, from: string, text: string) => ({ type: "question-answered", at: at(4), id, text, notice: `n-${id}`, fromChat: true, quotedFrom: from }) as LedgerRecord;
		const spent = [...records, decision("q-1", "w-2", "open it now"), decision("q-0", "w-1", "Open the PR when ready")];
		const task = { id: "q-t", at: at(2) };
		expect(wordsForTask(records, "open it now", task)?.from).toBe("w-2");
		expect(wordsForTask(spent, "open it now", task)).toBeNull();
		expect(wordsForTask(spent, "open the PR when ready", task)?.from).toBe("w-1");
	});

	it("answers a task's question with three words or more typed in a topic, and never with one or two", () => {
		const chat = [openedByAgent("d-1", 1), wrote("d-1", 3, "always use Postgres for storage"), wrote("d-1", 4, "yes"), start("r2", 5, [], { inbox: ["n-3", "n-4"] })];
		const task = { id: "q-a", at: at(2) };
		expect(wordsForTask(chat, "always use Postgres for storage", task)?.from).toBe("n-3");
		expect(wordsForTask(chat, "always use Postgres for storage", { id: "q-b", at: at(6) })?.from).toBe("n-3");
		expect(wordsForTask(chat, "yes", task)).toBeNull();
		expect(userWrote(chat, "always use Postgres for storage", [question(2, "d-2")])).toBeNull();
		const used = [...chat, { type: "words-used", at: at(6), questionId: "q-a", quotedFrom: "n-3", text: "always use Postgres for storage" } as LedgerRecord];
		expect(wordsForTask(used, "always use Postgres for storage", { id: "q-c", at: at(2) })).toBeNull();
		expect(wordsForTask(used, "always use Postgres for storage", task)?.from).toBe("n-3");
	});

	it("takes a word or two only as a whole message, or typed in the question's own topic", () => {
		const topics = [openedByAgent("d-1", 1), asked("q-1", 2, "d-1")];
		const inChat = (text: string) => [...topics, start("r2", 5, [words("w-1", text)]), quote("d-1", 6, "w-1", text)];
		const inTopic = (text: string) => [...topics, wrote("d-1", 4, text), start("r2", 5, [], { inbox: ["n-4"] })];
		const ok = (records: LedgerRecord[]) => userWrote(records, "ok", [question()])?.words;
		// Filed there by the agent is not typed there.
		expect(ok(inChat("ok, now the tests"))).toBeUndefined();
		expect(ok(inChat("«OK!»"))).toBe("OK");
		expect(ok(inTopic("ok, now the tests"))).toBe("ok");
	});

	it("takes what was typed in a topic for that topic's questions only", () => {
		const typed = [openedByAgent("d-1", 1), asked("q-1", 2, "d-1"), openedByAgent("d-2", 3), wrote("d-2", 4, "Open the new one"), start("r2", 5, [], { inbox: ["n-4"] })];
		expect(userWrote(typed, "open the new one", [question()])).toBeNull();
		expect(userWrote(typed, "open the new one", [question(2, "d-2")])?.from).toBe("n-4");
		expect(userWrote(typed, "open the new one", [question(), question(2, "d-2")])).toBeNull();
	});

	const answeredFrom = (message: string, text: string) => ({ type: "question-answered", at: at(6), id: "q-1", text, notice: "x", fromChat: true, quotedFrom: message }) as LedgerRecord;

	it("never decides a second question with words one was already read from", () => {
		const later = [start("r1", 3, [words("w-1", "yes to the PR, ship the docs too")]), answeredFrom("w-1", "yes to the PR")];
		expect(userWrote(later, "yes to the PR", [question(2, "d-2")])).toBeNull();
		expect(userWrote(later, "to the PR, ship", [question(2, "d-2")])).toBeNull();
		expect(userWrote(later, "ship the docs too", [question(2, "d-2")])?.from).toBe("w-1");
	});

	it("decides several questions only with three words or more, written after each was asked", () => {
		const both = [question(), question(3, "d-2")];
		const said = [start("r1", 4, [words("w-1", "yes do both")])];
		expect(userWrote(said, "do both", both)).toBeNull();
		expect(userWrote(said, "yes do both", both)?.from).toBe("w-1");
		expect(userWrote(said, "yes do both", [question(), question(5, "d-2")])).toBeNull();
	});

	it("names the topic the quoted words are in now, and none when two hold them", () => {
		const filed = [openedByAgent("d-1", 1), asked("q-1", 2, "d-1"), openedByAgent("d-2", 3), start("r2", 5, [words("w-1", "Open it now please")]), answeredFrom("w-1", "Open it now")];
		expect(sourceTopics(filed).has("q-1")).toBe(false);
		const once = [...filed, quote("d-2", 7, "w-1", "Open it now")];
		expect(sourceTopics(once).get("q-1")).toBe("d-2");
		expect(sourceTopics([...once, openedByAgent("d-3", 8), merged("d-2", "d-3", 9)]).get("q-1")).toBe("d-3");
		// A fragment without the deciding words links nothing.
		expect(sourceTopics([...once, quote("d-1", 8, "w-1", "please")]).get("q-1")).toBe("d-2");
		expect(sourceTopics([...once, quote("d-1", 8, "w-1", "Open it now please")]).has("q-1")).toBe(false);
	});

	it("counts queued words from when the user wrote them, not from when a turn took them", () => {
		const queued = [openedByAgent("d-1", 1), asked("q-1", 5, "d-1"), start("r2", 9, [words("w-1", "Open it", { inbox: "m1", wrote: at(3) })])];
		expect(userWrote(queued, "open it", [question(5)])).toBeNull();
		expect(userWrote(queued, "open it", [question()])?.words).toBe("Open it");
	});

	it("does not settle from a topic message no run has taken", () => {
		const waiting = [openedByAgent("d-1", 1), asked("q-1", 2, "d-1"), wrote("d-1", 3, "Merge it")];
		expect(userWrote(waiting, "merge it", [question()])).toBeNull();
		expect(userWrote([...waiting, start("r2", 4, [], { inbox: ["n-3"] })], "merge it", [question()])?.words).toBe("Merge it");
	});
});

describe("topics that change under the user's words", () => {
	it("counts for nothing a steer the model has not got", () => {
		const records = [openedByAgent("d-1", 1), asked("q-1", 2, "d-1"), steer("r1", 3, "m1", words("w-1", "Open it")), wrote("d-1", 4, "Merge it", "n-4"), start("r1", 1, [], { inbox: ["n-4"] })];
		const got = withoutUnheardWords(records, (inbox) => inbox === "m1");
		expect(quotedMessage(got, "open it")).toBeNull();
		expect(userWrote(got, "open it", [question()])).toBeNull();
		expect(userWrote(got, "merge it", [question()], (notice) => notice === "n-4")).toBeNull();
		expect(userWrote(got, "merge it", [question()])?.words).toBe("Merge it");
	});

	it("leaves a question in its topic when the topic it merged into is edited away", () => {
		const records = [openedByAgent("d-1", 1), asked("q-1", 2, "d-1"), openedByAgent("d-2", 3), merged("d-1", "d-2", 4)];
		expect(questionState(records).open).toMatchObject([{ topicId: "d-2" }]);
		const edited = [...records, start("r2", 10, [], { droppedDiscussions: ["d-2"] })];
		expect(discussionThreads(edited).map((thread) => thread.id)).toEqual(["d-1"]);
		expect(questionState(edited).open).toMatchObject([{ topicId: "d-1" }]);
		expect(threadOf(edited, "d-1")?.id).toBe("d-1");
	});

	it("opens a done topic again when one still going on is merged into it", () => {
		const closedAt = (source: LedgerRecord[]) => discussionThreads([openedByAgent("d-1", 1), resolved("d-1", 2), openedByAgent("d-2", 3, { text: "News" }), ...source, merged("d-2", "d-1", 5)])[0].resolvedAt;
		expect(closedAt([])).toBeUndefined();
		expect(closedAt([resolved("d-2", 4)])).toBe(at(2));
		// A question asked after the close keeps it going.
		expect(topicListing([openedByAgent("d-1", 1), resolved("d-1", 2), asked("q-1", 3, "d-1")], "d-1")).toContain('d-1 "Open the PR?"');
	});

	it("follows a long retry: the message is still being answered", () => {
		const hi = [words("w-1", "Hi")];
		const records = [
			openedByAgent("d-1", 1), wrote("d-1", 2, "Yes", "n-2"), openedByAgent("d-2", 3), start("r1", 3, hi, { inbox: ["n-2"] }), quote("d-2", 4, "w-1", "Hi", { next: "agent" }),
			end("r1", { outcome: "error" }), start("r2", 4, hi, { longRetry: { attempt: 1, origin: at(3) } }),
		];
		expect(view(records, { runId: "r2", pending: new Set() }).map((thread) => thread.messages[0][2])).toEqual(["answering", "answering"]);
	});

	it("keeps the words of an earlier message when an edit meets a long retry", () => {
		const records = [start("r1", 1, [words("w-1", "First")]), steer("r1", 3, "m1", words("w-2", "Second")), end("r1", { outcome: "error" }), start("r2", 10, [words("w-1", "First"), words("w-2", "Second", { inbox: "m1" })], { longRetry: { attempt: 1, origin: at(1) } })];
		expect(discussionsAfter(records, at(4))).toEqual(["w-2"]);
	});
});

describe("the run's note in a coordinator's chat", () => {
	const listed = { open: [{ id: "d-1", name: "Release" }], finished: [{ id: "d-2", name: "Docs" }] };

	it("allows the user's own words to settle a question", () => {
		const text = questionNoteText({ open: [{ id: "q-1", question: "Which?" }], dismissed: [], settle: true });
		expect(text).toContain("settle_question");
		expect(text).not.toContain("never another message");
		expect(questionNoteText({ open: [{ id: "q-1", question: "Which?" }], dismissed: [] })).toContain("never another message");
	});

	it("lists the open and the finished topics for every run, one that only goes on too", () => {
		const records = [openedByAgent("d-1", 1, { title: "Release", text: "Out?", next: "user" }), openedByAgent("d-2", 2, { title: "Docs", text: "Done.", next: "none" })];
		expect(turnQuestions(records, {}, [{ text: "Hi" }]).note?.topics).toEqual(listed);
		const run = [...records, start("r1", 3, [words("w-1", "Hi")])];
		expect(turnQuestions(run, { retry: { runId: "r1" }, goOn: {} as never }, []).note?.topics).toEqual(listed);
	});

	it("lists them also when the open questions were told before", () => {
		const note = { open: [{ id: "q-1", question: "Which?" }], dismissed: [], settle: true as const };
		const told = [{ role: "custom", customType: QUESTION_NOTE_TYPE, content: questionNoteText(note) }];
		const sent = (topics?: typeof listed) => {
			let start: ((event: unknown, ctx: unknown) => { message: { content: string } } | undefined) | undefined;
			questionNoteExtension({ ...note, ...(topics ? { topics } : {}) })({ on: (_name: string, run: typeof start) => void (start = run) } as never);
			return start?.({}, { sessionManager: { buildSessionProjection: () => ({ messages: told }) } })?.message.content;
		};
		expect(sent()).toBeUndefined();
		expect(sent(listed)).toBe(questionNoteText({ ...note, open: [], topics: listed }));
	});
});

describe("the words of a reply", () => {
	it("leave the worker once it is whole, a discussion answer's too, and no other call's arguments", () => {
		const content = [{ type: "text", text: "Done" }, { type: "toolCall", name: "reply_in_discussion", arguments: { text: "Yes", discussionId: "d-1" } }, { type: "toolCall", name: "bash", arguments: { command: "ls" } }];
		const sent = (type: string, stopReason: string) => (hostEvent({ type, message: { role: "assistant", stopReason, content } }) as { message?: { content: object[] } }).message?.content;
		expect(sent("message_end", "toolUse")).toEqual([content[0], { type: "toolCall", name: "reply_in_discussion", arguments: { text: "Yes" } }, { type: "toolCall" }]);
		const kinds = content.map(({ type }) => ({ type }));
		expect(sent("message_end", "aborted")).toEqual(kinds);
		expect(sent("message_start", "stop")).toEqual(kinds);
	});
});

describe("the topic tools", () => {
	interface Tool {
		name: string;
		exposure: string;
		execute: (id: string, params: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;
	}
	const load = (reply: HarnessTopicReply) => {
		const tools: Tool[] = [];
		const host = vi.fn(async (_call: HarnessTopicCall) => reply);
		(topicExtension(host) as unknown as (api: unknown) => void)({ on: () => {}, registerTool: (tool: Tool) => tools.push(tool) });
		return { manage: tools[0], settle: tools[1], host };
	};

	it("passes each call to the host and fails when it refuses", async () => {
		const done = load({ ok: true, text: "Done: topic d-1." });
		expect([done.manage.name, done.settle.name, done.manage.exposure]).toEqual(["manage_topic", "settle_question", "model-only"]);
		expect((await done.manage.execute("c1", { topicId: "d-1", title: "Release" })).content[0].text).toBe("Done: topic d-1.");
		await done.settle.execute("c2", { questionIds: ["q-1"], answer: "yes" });
		expect(done.host.mock.calls).toEqual([[{ action: "manage", toolCallId: "c1", topicId: "d-1", title: "Release" }], [{ action: "settle", toolCallId: "c2", questionIds: ["q-1"], answer: "yes" }]]);
		await expect(load({ ok: false, error: "stays open" }).settle.execute("c1", {})).rejects.toThrow("settle_question: stays open");
	});
});
