import { describe, expect, it, vi } from "vitest";
import { turnQuestions } from "../conversation";
import { type DiscussionLive, discussionNotices, discussionsAfter, shownDiscussions, discussionThreads, finishedTopicsPage, namedTopic, newDiscussionId, repliedTopics, sourceTopics, threadOf, topicListing, unansweredQuestionOrMessage, unansweredRead, userWrote, withoutSteerTopics } from "../discussions";
import type { LedgerRecord, LedgerTopic } from "../ledger";
import { hostEvent } from "../host-event";
import { QUESTION_NOTE_TYPE, questionNoteExtension, questionNoteText } from "../question-note";
import { questionState } from "../questions";
import { type HarnessTopicCall, type HarnessTopicReply, topicExtension } from "../topic-tool";

const at = (second: number) => `2026-12-24T10:00:${String(second).padStart(2, "0")}.000Z`;
const start = (runId: string, second: number, topics: LedgerTopic[] = [], more: object = {}) => ({ type: "run-start", runId, at: at(second), pid: 1, instance: "i", ...(topics.length ? { topics } : {}), ...more }) as LedgerRecord;
const end = (runId: string, more: object = {}) => ({ type: "run-end", runId, at: at(59), outcome: "settled", piVersion: "1.7.0", ...more }) as LedgerRecord;
const steer = (runId: string, second: number, inbox: string, id: string, text: string) => ({ type: "steer", runId, at: at(second), inbox, topic: { id, text } }) as LedgerRecord;
const said = (ids: string[], second: number, text = "Done.", runId = "r1") => ({ type: "topic-said", at: at(second), ids, runId, text, messageId: `said-${second}` }) as LedgerRecord;
const openedByAgent = (id: string, second: number, more: object = {}) => ({ type: "topic-opened", at: at(second), id, runId: "r1", toolCallId: `c-${id}`, ...more }) as LedgerRecord;
const asked = (id: string, second: number, topicId: string, question = "Open the PR?") => ({ type: "question-asked", at: at(second), id, toolCallId: `c-${id}`, question, options: ["Yes", "No"], topicId }) as LedgerRecord;
const wrote = (id: string, second: number, text: string, notice = `n-${second}`) => ({ type: "discussion-message", at: at(second), id, text, notice }) as LedgerRecord;
const resolved = (id: string, second: number, more: object = {}) => ({ type: "discussion-resolved", at: at(second), id, resolved: true, ...more }) as LedgerRecord;
const merged = (id: string, into: string, second: number) => ({ type: "topic-merged", at: at(second), id, into }) as LedgerRecord;

const idle: DiscussionLive = { runId: null, pending: new Set() };
const view = (records: LedgerRecord[], live = idle) => shownDiscussions(records, live, true).discussions.map((thread) => ({ id: thread.id, messages: thread.messages.map((message) => [message.from, message.text, message.state ?? ""]) }));
const delivered = () => true;

describe("a topic from the user's chat message", () => {
	it("opens with the message and takes the run's first reply, and nothing after it", () => {
		const running = [start("r1", 1, [{ id: "d-1", text: "Fix the build" }])];
		expect(view(running, { runId: "r1", pending: new Set() })).toEqual([{ id: "d-1", messages: [["user", "Fix the build", "answering"]] }]);
		expect(shownDiscussions(running, idle, true).discussions[0]).toMatchObject({ startedBy: "chat", at: at(1) });
		expect(repliedTopics(running, "r1", delivered)).toEqual(["d-1"]);
		const replied = [...running, said(["d-1"], 2)];
		expect(view(replied)).toEqual([{ id: "d-1", messages: [["user", "Fix the build", ""], ["agent", "Done.", ""]] }]);
		// Whatever the agent says next, this message is answered.
		expect(repliedTopics(replied, "r1", delivered)).toEqual([]);
	});

	it("never comes from a run the model did not get, or a steer pi did not take", () => {
		const unreached = [start("r1", 1, [{ id: "d-1", text: "Hi" }]), end("r1", { promptSent: false })];
		expect(discussionThreads(unreached)).toEqual([]);
		const records = [start("r1", 1), steer("r1", 2, "m1", "d-2", "Skip it"), end("r1", { steersUndelivered: ["m1"] }), start("r2", 3, [{ id: "d-3", text: "Skip it", inbox: "m1" }])];
		expect(discussionThreads(records).map((thread) => thread.id)).toEqual(["d-3"]);
		// Words that went back to the queue unsent open their topic when a turn takes them.
		expect(discussionThreads([start("r1", 1, [{ id: "d-1", text: "Hi" }]), end("r1", { outcome: "error" }), { type: "input-requeued", at: at(2), runId: "r1" }])).toEqual([]);
	});

	it("keeps its id through a retry of the run that took it", () => {
		const records = [start("r1", 1, [{ id: "d-1", text: "Hi" }]), steer("r1", 2, "m1", "d-2", "Also this"), end("r1", { outcome: "error" })];
		const retried = turnQuestions(records, { retry: { runId: "r1" } as never }, []);
		// A long retry sends no prompt, so it names no topic as new.
		expect(turnQuestions(records, { retry: { runId: "r1" }, goOn: {} as never }, []).note).toBeUndefined();
		expect(retried.topics?.map((topic) => topic.id)).toEqual(["d-1", "d-2"]);
		const after = [...records, start("r2", 3, retried.topics)];
		expect(view(after, { runId: "r2", pending: new Set() }).map((thread) => [thread.id, thread.messages.length])).toEqual([["d-1", 1], ["d-2", 1]]);
		expect(repliedTopics(after, "r2", delivered)).toEqual(["d-1", "d-2"]);
	});

	it("goes on into the run after an approval decision, which names no new topic", () => {
		const parked = [start("r1", 1, [{ id: "d-1", text: "Clean up" }]), end("r1", { parked: { calls: [], head: null, worktree: "/wt" } })];
		const decision = turnQuestions(parked, { approval: { run: false } as never }, []);
		expect(decision.topics).toEqual([{ id: "d-1", text: "Clean up" }]);
		expect(decision.note).toBeUndefined();
		const after = [...parked, start("r2", 3, decision.topics)];
		expect(view(after, { runId: "r2", pending: new Set() })).toEqual([{ id: "d-1", messages: [["user", "Clean up", "answering"]] }]);
		expect(repliedTopics(after, "r2", delivered)).toEqual(["d-1"]);
		// Editing dev3's decision message leaves the user's topic alone.
		expect(discussionsAfter(after, at(4))).toEqual([]);
	});

	it("leaves with an edit of its message, though its run started a little before the message was stored", () => {
		const records = [start("r1", 1, [{ id: "d-1", text: "First" }]), said(["d-1"], 2), end("r1"), start("r2", 10, [{ id: "d-2", text: "Secnd" }]), said(["d-2"], 12, "Ok", "r2"), end("r2")];
		expect(discussionsAfter(records, at(11))).toEqual(["d-2"]);
		// A run that began in the message's own millisecond brought it, not the run before.
		expect(discussionsAfter(records, at(10))).toEqual(["d-2"]);
		const edit = turnQuestions(records, { editedAt: at(11) }, [{ text: "Second" }]);
		const after = [...records, start("r3", 20, edit.topics, { droppedDiscussions: edit.droppedDiscussions })];
		expect(discussionThreads(after).map((thread) => thread.messages[0].text)).toEqual(["First", "Second"]);
	});

	it("opens one per message of a batch, and the one reply goes into both", () => {
		const batch = turnQuestions([], { inboxIds: ["m1", "m2"] }, [{ text: "One", inbox: "m1" }, { text: "Two", inbox: "m2" }]);
		expect(new Set(batch.topics?.map((topic) => topic.id)).size).toBe(2);
		expect(batch.note).toMatchObject({ settle: true, topics: { fresh: batch.topics?.map((topic) => topic.id), others: [] } });
		const records = [start("r1", 1, batch.topics)];
		const ids = repliedTopics(records, "r1", delivered);
		expect(ids).toHaveLength(2);
		expect(discussionThreads([...records, said(ids, 2)]).map((thread) => thread.messages.map((message) => message.text))).toEqual([["One", "Done."], ["Two", "Done."]]);
	});

	it("waits for its steer to be taken before the reply goes into it", () => {
		const records = [start("r1", 1), steer("r1", 2, "m1", "d-1", "Wait")];
		expect(repliedTopics(records, "r1", () => false)).toEqual([]);
		expect(repliedTopics(records, "r1", delivered)).toEqual(["d-1"]);
	});

	it("can be answered in the thread instead, and then takes no chat reply", () => {
		const records = [start("r1", 1, [{ id: "d-1", text: "Hi" }])];
		const thread = discussionThreads(records)[0];
		expect(unansweredRead(records, thread, new Set())).toEqual(["chat:d-1"]);
		const answered = [...records, { type: "discussion-replied", at: at(2), id: "d-1", runId: "r1", toolCallId: "c1", text: "Yes", answers: ["chat:d-1"] } as LedgerRecord];
		expect(repliedTopics(answered, "r1", delivered)).toEqual([]);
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

	it("cannot be closed with an open question or an unanswered message in it", () => {
		expect(unansweredQuestionOrMessage(records, discussionThreads(records)[0])).toContain("q-1");
		const answered = [...records, { type: "question-answered", at: at(3), id: "q-1", text: "Yes", notice: "x" } as LedgerRecord, wrote("d-1", 4, "And?")];
		expect(unansweredQuestionOrMessage(answered, discussionThreads(answered)[0])).toContain("no answer yet");
		const chat = [start("r1", 1, [{ id: "d-2", text: "ok" }])];
		expect(unansweredQuestionOrMessage(chat, discussionThreads(chat)[0])).toBeNull();
	});

	it("moves into an older topic with its messages and questions, which opens again", () => {
		const moved = [
			start("r1", 1, [{ id: "d-old", text: "Old matter" }]), said(["d-old"], 2), end("r1"), resolved("d-old", 3),
			start("r2", 4, [{ id: "d-new", text: "About that again" }]), asked("q-1", 5, "d-new"), merged("d-new", "d-old", 6),
		];
		const threads = discussionThreads(moved);
		expect(threads.map((thread) => [thread.id, thread.resolvedAt, thread.messages.map((message) => message.text)])).toEqual([["d-old", undefined, ["Old matter", "Done.", "About that again"]]]);
		expect(questionState(moved).open).toMatchObject([{ id: "q-1", topicId: "d-old" }]);
		// The reply of the run that took the message follows it.
		expect(repliedTopics(moved, "r2", delivered)).toEqual(["d-new"]);
		expect(namedTopic(moved, "d-new")?.id).toBe("d-old");
		expect(namedTopic(moved, "latest")?.id).toBe("d-old");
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

	it("never reuses an id of any kind of thread", () => {
		const used = [openedByAgent("d-aaaaaaaa", 1), start("r1", 2, [{ id: "d-bbbbbbbb", text: "Hi" }]), steer("r1", 3, "m1", "d-cccccccc", "Yo")];
		const random = ["aaaaaaaa", "bbbbbbbb", "cccccccc", "dddddddd", "eeeeeeee"];
		expect(newDiscussionId(used, () => random.shift()!, ["d-dddddddd"])).toBe("d-eeeeeeee");
	});
});

describe("whose turn a topic is", () => {
	const news = (next?: string) => openedByAgent("d-1", 1, { text: "News", ...(next ? { next } : {}) });
	const question = [openedByAgent("d-1", 1), asked("q-1", 2, "d-1")];
	const chat = start("r1", 1, [{ id: "d-1", text: "Hi" }]);
	const answered = (more: object = {}) => ({ type: "question-answered", at: at(3), id: "q-1", text: "Yes", notice: "n", ...more }) as LedgerRecord;
	const dismissed = { type: "question-closed", at: at(3), id: "q-1", by: "user", notice: "n" } as LedgerRecord;
	const took = [start("r2", 4, [], { inbox: ["n"] }), end("r2")];
	const running = { runId: "r1", pending: new Set<string>() };
	const user = { turn: "user" };
	const agent = { turn: "agent" };
	const none = (second: number) => ({ turn: "none", turnAt: at(second) });

	it.each<[string, LedgerRecord[], DiscussionLive, object]>([
		["1 closed, nothing newer", [news("user"), resolved("d-1", 3)], idle, none(3)],
		["2 the user's message still being answered", [chat], running, agent],
		["2 a question its answering run asked, while it goes on", [chat, asked("q-1", 2, "d-1")], running, user],
		["3 its turn ended without an answer", [chat, end("r1", { outcome: "error" })], idle, user],
		["3 its run waits to go on by itself", [chat, end("r1", { outcome: "error" }), { type: "retry-wait", at: at(60), runId: "r1", attempt: 1, due: 1 } as LedgerRecord], idle, agent],
		["4 a question open", question, idle, user],
		["5 a decision nobody has taken", [...question, answered()], idle, agent],
		["5 a decision whose run crashed", [...question, answered(), start("r2", 4, [], { inbox: ["n"] })], idle, user],
		["5 a decision whose run failed", [...question, answered(), start("r2", 4, [], { inbox: ["n"] }), end("r2", { outcome: "error" })], idle, user],
		["6 a decision whose run ended with nothing said", [...question, answered(), ...took], idle, none(59)],
		["6 words recorded as a decision: the settling run ends it", [start("r1", 1), ...question, answered({ fromChat: true }), end("r1")], idle, none(59)],
		["7 the last question dismissed", [...question, dismissed], idle, none(3)],
		["8 the agent goes on", [news("agent")], idle, agent],
		["8 the agent needs the user", [news("user")], idle, user],
		["8 the agent only told", [news()], idle, none(1)],
	])("says whose turn it is: %s", (_row, records, live, expected) => {
		const [thread] = shownDiscussions(records, live, true).discussions;
		expect({ turn: thread.turn, ...(thread.turn === "none" ? { turnAt: thread.turnAt } : {}) }).toEqual(expected);
	});

	it("says since when the topic has been on that side", () => {
		const post = (second: number) => ({ type: "topic-post", at: at(second), id: "d-1", runId: "r1", toolCallId: `p-${second}`, text: "On it", next: "agent" }) as LedgerRecord;
		const side = (records: LedgerRecord[]) => shownDiscussions(records, idle, true).discussions.map((thread) => [thread.turn, thread.turnAt])[0];
		const open = [news("agent"), asked("q-1", 3, "d-1")];
		expect(side(open)).toEqual(["user", at(3)]);
		expect(side([...open, { type: "question-answered", at: at(5), id: "q-1", text: "Yes", notice: "n" } as LedgerRecord, post(7)])).toEqual(["agent", at(5)]);
	});

	it("keeps a next given without a text for the first reply of any run, and uses it once", () => {
		const topics = [{ id: "d-1", text: "Hi" }];
		const lost = [start("r1", 1, topics), { type: "topic-next", at: at(2), id: "d-1", runId: "r1", next: "user" } as LedgerRecord, end("r1", { outcome: "error" }), start("r2", 3, topics), end("r2")];
		const turn = (records: LedgerRecord[]) => shownDiscussions(records, idle, true).discussions[0].turn;
		const first = [...lost, said(["d-1"], 4, "Which one?", "r2")];
		expect(turn(first)).toBe("user");
		expect(turn([...first, said(["d-1"], 5, "Noted.", "r2")])).toBe("none");
	});

	it("answers only the message the recorded words came from", () => {
		const records = (...follow: LedgerRecord[]) => [
			...question, wrote("d-1", 3, "Open it"), ...follow, start("r2", 6, [], { inbox: ["n-3", "n-4"] }),
			answered({ fromChat: true, quotedFrom: "n-3" }), end("r2"),
		];
		expect(unansweredQuestionOrMessage(records(), discussionThreads(records())[0])).toBeNull();
		expect(view(records(wrote("d-1", 4, "And the tests?")))[0].messages.map((message) => message[2])).toEqual(["", "silent"]);
		const twice = [...records(), wrote("d-1", 7, "Open it"), start("r3", 8, [], { inbox: ["n-7"] })];
		expect(userWrote(twice, "open it", at(2), undefined, "d-1")?.from).toBe("n-7");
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

describe("settling a question with the user's words", () => {
	const records = [start("r1", 1, [{ id: "d-1", text: "Open the PR when ready" }]), asked("q-1", 2, "d-1"), steer("r1", 3, "m1", "d-2", "Yes, OPEN  it\nnow"), openedByAgent("d-3", 4, { text: "Shall I merge?" })];

	it("finds them in what the user wrote after the question, whitespace and case aside", () => {
		expect(userWrote(records, "open it now", at(2))).toEqual({ words: "OPEN  it\nnow", from: "chat:d-2" });
		expect(userWrote([...records, wrote("d-1", 5, "Merge it"), start("r2", 6, [], { inbox: ["n-5"] })], "merge it", at(2))?.words).toBe("Merge it");
	});

	it("matches whole words only, in any script, whatever punctuation surrounds the quote", () => {
		const after = (text: string) => [asked("q-1", 2, "d-1"), openedByAgent("d-1", 1), wrote("d-1", 3, text), start("r2", 4, [], { inbox: ["n-3"] })];
		expect(userWrote(after("Это другая задача"), "да", at(2), undefined, "d-1")).toBeNull();
		expect(userWrote(after("Rotate the token"), "ok", at(2), undefined, "d-1")).toBeNull();
		expect(userWrote(after("Да, открывай"), "«да».", at(2), undefined, "d-1")?.words).toBe("Да");
		expect(userWrote(after("ok, go on"), '"OK!"', at(2), undefined, "d-1")?.words).toBe("ok");
		expect(userWrote(after("Открывай PR (черновик)"), "открывай pr (черновик)", at(2), undefined, "d-1")?.words).toBe("Открывай PR (черновик)");
		expect(userWrote(after("Да"), "...", at(2), undefined, "d-1")).toBeNull();
	});

	it("refuses words written before it, the agent's own, a quote too short or one never written", () => {
		expect(userWrote(records, "when ready", at(2))).toBeNull();
		expect(userWrote(records, "Shall I merge?", at(2))).toBeNull();
		expect(userWrote(records, "y", at(2))).toBeNull();
		expect(userWrote(records, "do not open it", at(2))).toBeNull();
	});

	it("takes a word or two only as a whole message, or from the question's own topic", () => {
		const after = (id: string, text: string) => [openedByAgent("d-1", 1), asked("q-1", 2, "d-1"), openedByAgent("d-2", 3), wrote(id, 4, text), start("r2", 5, [], { inbox: ["n-4"] })];
		const ok = (id: string, text: string) => userWrote(after(id, text), "ok", at(2), undefined, "d-1")?.words;
		expect(ok("d-2", "ok, now the tests")).toBeUndefined();
		expect(ok("d-2", "«OK!»")).toBe("OK");
		expect(ok("d-1", "ok, now the tests")).toBe("ok");
	});

	it("names the topic the quoted words are in now", () => {
		const records = [
			openedByAgent("d-1", 1), asked("q-1", 2, "d-1"), openedByAgent("d-2", 3), wrote("d-2", 4, "Open it"), start("r2", 5, [], { inbox: ["n-4"] }),
			{ type: "question-answered", at: at(6), id: "q-1", text: "Open it", notice: "x", fromChat: true, quotedFrom: "n-4" } as LedgerRecord,
		];
		expect(sourceTopics(records).get("q-1")).toBe("d-2");
		expect(sourceTopics([...records, openedByAgent("d-3", 7), merged("d-2", "d-3", 8)]).get("q-1")).toBe("d-3");
	});

	it("counts queued words from when the user wrote them, not from when a turn took them", () => {
		const queued = [openedByAgent("d-1", 1), asked("q-1", 5, "d-1"), start("r2", 9, [{ id: "d-2", text: "Open it", inbox: "m1", wrote: at(3) }])];
		expect(userWrote(queued, "open it", at(5))).toBeNull();
		expect(userWrote(queued, "open it", at(2))?.words).toBe("Open it");
		expect(discussionThreads(queued)[1].messages[0].at).toBe(at(9));
	});

	it("does not settle from a topic message no run has taken", () => {
		const waiting = [openedByAgent("d-1", 1), asked("q-1", 2, "d-1"), wrote("d-1", 3, "Merge it")];
		expect(userWrote(waiting, "merge it", at(2))).toBeNull();
		expect(userWrote([...waiting, start("r2", 4, [], { inbox: ["n-3"] })], "merge it", at(2))?.words).toBe("Merge it");
	});
});

describe("topics that change under the user's words", () => {
	it("takes \"latest\" from what the model has got, not from a steer it has not", () => {
		const records = [start("r1", 1, [{ id: "d-1", text: "First" }]), steer("r1", 2, "m1", "d-2", "Second")];
		expect(namedTopic(withoutSteerTopics(records, (inbox) => inbox === "m1"), "latest")?.id).toBe("d-1");
		expect(namedTopic(records, "latest")?.id).toBe("d-2");
	});

	it("counts for nothing a steer the model has not got: no topic, no quote", () => {
		const records = [openedByAgent("d-1", 1), asked("q-1", 2, "d-1"), steer("r1", 3, "m1", "d-2", "Open it"), wrote("d-1", 4, "Merge it", "n-4"), start("r1", 1, [], { inbox: ["n-4"] })];
		const got = withoutSteerTopics(records, (inbox) => inbox === "m1");
		expect(discussionThreads(got).map((thread) => thread.id)).toEqual(["d-1"]);
		expect(userWrote(got, "open it", at(2))).toBeNull();
		expect(userWrote(got, "merge it", at(2), (notice) => notice === "n-4")).toBeNull();
		expect(userWrote(got, "merge it", at(2))?.words).toBe("Merge it");
	});

	it("leaves a question in its topic when the topic it merged into is edited away", () => {
		const records = [openedByAgent("d-1", 1), asked("q-1", 2, "d-1"), start("r1", 3, [{ id: "d-2", text: "About that" }]), merged("d-1", "d-2", 4)];
		expect(questionState(records).open).toMatchObject([{ topicId: "d-2" }]);
		const edited = [...records, start("r2", 10, [], { droppedDiscussions: ["d-2"] })];
		expect(discussionThreads(edited).map((thread) => thread.id)).toEqual(["d-1"]);
		expect(questionState(edited).open).toMatchObject([{ topicId: "d-1" }]);
		expect(threadOf(edited, "d-1")?.id).toBe("d-1");
	});

	it("takes a merged message's reply away with an edit of the message", () => {
		const before = [start("r1", 1, [{ id: "d-1", text: "Old" }]), said(["d-1"], 2), end("r1"), start("r2", 10, [{ id: "d-2", text: "New" }]), merged("d-2", "d-1", 11)];
		const records = [...before, said(repliedTopics(before, "r2", delivered), 12, "About the new one", "r2"), end("r2")];
		expect(discussionsAfter(records, at(11))).toEqual(["d-2"]);
		const edited = [...records, start("r3", 20, [], { droppedDiscussions: ["d-2"] })];
		expect(discussionThreads(edited).map((thread) => thread.messages.map((message) => message.text))).toEqual([["Old", "Done."]]);
	});

	it("opens one topic for words requeued after a failed retry", () => {
		const topics = [{ id: "d-1", text: "Hi" }];
		const records = [start("r1", 1, topics), end("r1", { outcome: "error" }), start("r2", 2, topics), end("r2", { outcome: "error" }), { type: "input-requeued", at: at(3), runId: "r2" } as LedgerRecord];
		expect(discussionThreads([...records, start("r3", 4, [{ id: "d-2", text: "Hi", inbox: "m1" }])]).map((thread) => thread.id)).toEqual(["d-2"]);
	});

	it("opens a done topic again when one still going on is merged into it", () => {
		const closedAt = (source: LedgerRecord[]) => discussionThreads([openedByAgent("d-1", 1), resolved("d-1", 2), openedByAgent("d-2", 3, { text: "News" }), ...source, merged("d-2", "d-1", 5)])[0].resolvedAt;
		expect(closedAt([])).toBeUndefined();
		expect(closedAt([resolved("d-2", 4)])).toBe(at(2));
		// A question asked after the close keeps it going.
		expect(topicListing([openedByAgent("d-1", 1), resolved("d-1", 2), asked("q-1", 3, "d-1")], "d-1")).toContain('d-1 "Open the PR?"');
	});

	it("follows a long retry: the message is still being answered", () => {
		const records = [openedByAgent("d-1", 1), wrote("d-1", 2, "Yes", "n-2"), start("r1", 3, [{ id: "d-2", text: "Hi" }], { inbox: ["n-2"] }), end("r1", { outcome: "error" }), start("r2", 4, [{ id: "d-2", text: "Hi" }], { longRetry: { attempt: 1, origin: at(3) } })];
		expect(view(records, { runId: "r2", pending: new Set() }).map((thread) => thread.messages[0][2])).toEqual(["answering", "answering"]);
	});

	it("keeps the topic of an earlier message when an edit meets a long retry", () => {
		const records = [start("r1", 1, [{ id: "d-1", text: "First" }]), steer("r1", 3, "m1", "d-2", "Second"), end("r1", { outcome: "error" }), start("r2", 10, [{ id: "d-1", text: "First" }, { id: "d-2", text: "Second", inbox: "m1" }], { longRetry: { attempt: 1, origin: at(1) } })];
		expect(discussionsAfter(records, at(4))).toEqual(["d-2"]);
	});
});

describe("the run's note in a coordinator's chat", () => {
	it("allows the user's own words, names the new topics and the open ones, with or without a question", () => {
		const text = questionNoteText({ open: [{ id: "q-1", question: "Which?" }], dismissed: [], settle: true });
		expect(text).toContain("settle_question");
		expect(text).not.toContain("never another message");
		const topics = questionNoteText({ open: [], dismissed: [], settle: true, topics: { fresh: ["d-2"], others: [{ id: "d-1", name: "Release", taskSeq: 4 }] } });
		expect(topics).toContain("opened topic d-2");
		expect(topics).toContain('- d-1 "Release" (task #4)');
		expect(questionNoteText({ open: [{ id: "q-1", question: "Which?" }], dismissed: [] })).toContain("never another message");
	});

	it("names the topic a message opened also when the open questions were told before", () => {
		const note = { open: [{ id: "q-1", question: "Which?" }], dismissed: [], settle: true as const };
		const told = [{ role: "custom", customType: QUESTION_NOTE_TYPE, content: questionNoteText(note) }];
		const sent = (topics?: { fresh: string[]; others: [] }) => {
			let start: ((event: unknown, ctx: unknown) => { message: { content: string } } | undefined) | undefined;
			questionNoteExtension({ ...note, ...(topics ? { topics } : {}) })({ on: (_name: string, run: typeof start) => void (start = run) } as never);
			return start?.({}, { sessionManager: { buildSessionProjection: () => ({ messages: told }) } })?.message.content;
		};
		expect(sent()).toBeUndefined();
		expect(sent({ fresh: ["d-2"], others: [] })).toBe(questionNoteText({ ...note, open: [], topics: { fresh: ["d-2"], others: [] } }));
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
		(topicExtension(host) as unknown as (api: unknown) => void)({ registerTool: (tool: Tool) => tools.push(tool) });
		return { manage: tools[0], settle: tools[1], host };
	};

	it("passes each call to the host and fails when it refuses", async () => {
		const done = load({ ok: true, text: "Done: topic d-1." });
		expect([done.manage.name, done.settle.name, done.manage.exposure]).toEqual(["manage_topic", "settle_question", "model-only"]);
		expect((await done.manage.execute("c1", { topicId: "latest", title: "Release" })).content[0].text).toBe("Done: topic d-1.");
		await done.settle.execute("c2", { questionId: "q-1", answer: "yes" });
		expect(done.host.mock.calls).toEqual([[{ action: "manage", toolCallId: "c1", topicId: "latest", title: "Release" }], [{ action: "settle", toolCallId: "c2", questionId: "q-1", answer: "yes" }]]);
		await expect(load({ ok: false, error: "stays open" }).settle.execute("c1", {})).rejects.toThrow("settle_question: stays open");
	});
});
