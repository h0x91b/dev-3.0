import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessAskReply } from "../ask-user";
import { appendLedger, type LedgerRecord, readLedger } from "../ledger";
import { type QuestionChat, QuestionDesk } from "../question-desk";
import { adoptLegacyQuestion, lostAnswers, newQuestionId, questionsAskedAfter, questionState, sessionHolds } from "../questions";
import { handClock } from "./fixtures/hand-clock";

const at = "2026-12-22T10:00:00.000Z";
const start = (runId: string, more: object = {}): LedgerRecord => ({ type: "run-start", runId, at, pid: 1, instance: "i", ...more }) as LedgerRecord;
const end = (runId: string, more: object = {}): LedgerRecord => ({ type: "run-end", runId, at, outcome: "settled", piVersion: "1.7.0", ...more }) as LedgerRecord;
const asked = (id: string, more: object = {}): LedgerRecord => ({ type: "question-asked", at, id, toolCallId: `call-${id}`, question: `${id}?`, options: ["A", "B"], ...more }) as LedgerRecord;
const answered = (id: string, notice = `n-${id}`, text = "A"): LedgerRecord => ({ type: "question-answered", at, id, text, notice });
const timeout = (id: string, notice = `t-${id}`): LedgerRecord => ({ type: "question-timeout", at, id, notice });
const closed = (id: string, by: "user" | "agent", notice?: string): LedgerRecord => ({ type: "question-closed", at, id, by, ...(notice ? { notice } : {}) });
const deadline = "2026-12-22T10:05:00.000Z";

describe("questionState", () => {
	const kinds = (records: LedgerRecord[]) => questionState(records).notices.map((notice) => [notice.kind, notice.notice]);

	it("lets the first record that settles a question win, in every order", () => {
		const first = (...records: LedgerRecord[]) => questionState([asked("q", { deadline }), ...records]);
		expect(first(answered("q"), closed("q", "user", "n2"), answered("q", "n3", "B")).settled).toEqual([expect.objectContaining({ outcome: "answered", answer: "A" })]);
		expect(first(closed("q", "user", "n2"), answered("q")).settled).toEqual([expect.objectContaining({ outcome: "dismissed" })]);
		expect(first(closed("q", "agent"), answered("q")).notices).toEqual([]);
		// An answer ends the wait: a timeout written after it is void. The other way round, both are told.
		expect(first(answered("q"), timeout("q")).notices).toEqual([expect.objectContaining({ kind: "answered" })]);
		expect(first(timeout("q"), timeout("q", "t2")).notices).toEqual([expect.objectContaining({ kind: "timeout", notice: "t-q" })]);
		expect(first(timeout("q"), answered("q")).notices).toEqual([expect.objectContaining({ kind: "answered" })]);
	});

	it("keeps a timed out question open, and never times out one nothing waits on", () => {
		expect(questionState([asked("q", { deadline }), timeout("q")]).open).toEqual([expect.objectContaining({ id: "q", timedOut: true })]);
		expect(questionState([asked("q"), timeout("q")]).open[0]).not.toHaveProperty("timedOut");
		expect(kinds([asked("q", { deadline }), { type: "question-wait-over", at, id: "q" }, timeout("q")])).toEqual([]);
	});

	it("counts a notice as told by the call's result, a steer pi took, a run's inbox or its note; by no run that never reached pi", () => {
		const base = [asked("q"), start("r1"), answered("q")];
		expect(kinds(base)).toEqual([["answered", "n-q"]]);
		expect(kinds([...base, { type: "question-told", at, notice: "n-q" }])).toEqual([]);
		expect(kinds([...base, { type: "steer", runId: "r1", at, inbox: "n-q" }])).toEqual([]);
		expect(kinds([...base, { type: "steer", runId: "r1", at, inbox: "n-q" }, end("r1", { steersUndelivered: ["n-q"] })])).toEqual([["answered", "n-q"]]);
		expect(kinds([...base, end("r1"), start("r2", { inbox: ["n-q"] })])).toEqual([]);
		expect(kinds([...base, end("r1"), start("r2", { inbox: ["n-q"] }), end("r2", { promptSent: false })])).toEqual([["answered", "n-q"]]);
		const dismissed = [asked("q"), closed("q", "user", "d")];
		expect(kinds([...dismissed, start("r2", { told: ["d"] })])).toEqual([]);
		expect(kinds([...dismissed, start("r2", { told: ["d"] }), end("r2", { outcome: "refused" })])).toEqual([["dismissed", "d"]]);
	});

	it("forgets the old conversation's questions, and those an edit left on the old branch", () => {
		expect(questionState([asked("q"), { type: "new-conversation", at, generation: 1 }]).open).toEqual([]);
		expect(questionState([asked("q"), asked("p"), start("r", { droppedQuestions: ["q"] })]).open.map((each) => each.id)).toEqual(["p"]);
		const later = "2026-12-22T11:00:00.000Z";
		expect(questionsAskedAfter([asked("q"), asked("p", { at: later })], "2026-12-22T10:30:00.000Z")).toEqual(["p"]);
	});

	it("reads records of an older dev3 beside new ones, and ignores what it does not know", () => {
		const question = { toolCallId: "old", question: "Old?", options: ["A"] };
		const legacy = [start("a"), end("a", { question })];
		expect(questionState([...legacy, { type: "from-the-future", at } as unknown as LedgerRecord]).open).toEqual([expect.objectContaining({ id: "old", ...question })]);
		expect(questionState([...legacy, answered("old")]).settled).toEqual([expect.objectContaining({ id: "old", outcome: "answered", undelivered: true })]);
		expect(questionState([...legacy, { type: "question-dismissed", at, toolCallId: "old", question: "Old?" }]).notices).toEqual([expect.objectContaining({ kind: "dismissed", id: "old" })]);
	});

	it("gives an old waiting question a record of its own once, so any later run may go beside it", () => {
		const dir = mkdtempSync(join(tmpdir(), "harness-questions-"));
		for (const record of [start("a"), end("a", { question: { toolCallId: "old", question: "Old?", options: ["A"] } })]) appendLedger(dir, record);
		for (let n = 0; n < 2; n++) adoptLegacyQuestion(dir, readLedger(dir));
		expect(readLedger(dir).filter((record) => record.type === "question-asked")).toHaveLength(1);
		appendLedger(dir, start("b"));
		expect(questionState(readLedger(dir)).open.map((each) => each.id)).toEqual(["old"]);
	});

	it("never gives two questions one id", () => {
		const random = vi.fn().mockReturnValueOnce("aaaaaaaa-1").mockReturnValueOnce("bbbbbbbb-2");
		expect(newQuestionId([asked("q-aaaaaaaa")], random)).toBe("q-bbbbbbbb");
	});
});

describe("an answer the run died with", () => {
	const dir = () => mkdtempSync(join(tmpdir(), "harness-questions-"));
	const taken = [asked("q"), start("r"), answered("q"), { type: "steer", runId: "r", at, inbox: "n-q" } as LedgerRecord];
	it("is lost only when the newest run died and pi's session never got it", () => {
		const session = join(dir(), "s.jsonl");
		writeFileSync(session, "nothing of it");
		expect(lostAnswers(taken, session)).toEqual(["q"]);
		expect(lostAnswers(taken, null)).toEqual(["q"]);
		expect(lostAnswers([...taken, end("r")], session)).toEqual([]);
		expect(lostAnswers([...taken, end("r", { outcome: "interrupted" })], session)).toEqual(["q"]);
		expect(lostAnswers([asked("q"), start("r"), answered("q")], session)).toEqual([]);
		writeFileSync(session, "[dev3] The user answered your question q then");
		expect(lostAnswers(taken, session)).toEqual([]);
	});

	it("is found across the chunks of a large session file", () => {
		const session = join(dir(), "big.jsonl");
		writeFileSync(session, `${"x".repeat(1_048_570)}needle-in-two-chunks${"y".repeat(10)}`);
		expect(sessionHolds(session, "needle-in-two-chunks")).toBe(true);
		expect(sessionHolds(session, "absent")).toBe(false);
		expect(sessionHolds(join(dir(), "none"), "x")).toBe(false);
	});
});

describe("the question desk", () => {
	let time: ReturnType<typeof handClock>;
	let chat: QuestionChat;
	beforeEach(() => {
		time = handClock();
		chat = { key: "t1", dir: mkdtempSync(join(tmpdir(), "harness-desk-")), expired: vi.fn(), changed: vi.fn() };
	});
	const ask = (desk: QuestionDesk, question = "Which?", wait = true, on = chat) => desk.ask(on, "r1", { action: "ask", toolCallId: "c", question, options: ["A", "B"], wait }).reply;
	const open = () => questionState(readLedger(chat.dir)).open;
	const timeouts = () => readLedger(chat.dir).filter((record) => record.type === "question-timeout").length;
	const settled = async (reply: Promise<HarnessAskReply>) => Promise.race([reply, new Promise<"waiting">((resolve) => setTimeout(() => resolve("waiting"), 5))]);

	it("releases a wait at 300 s, not at 299 999 ms, once, even when its timer fires early", async () => {
		const desk = new QuestionDesk({ clock: { now: time.clock.now, schedule: (run, ms) => time.clock.schedule(run, ms - 10) } });
		const reply = ask(desk);
		time.advance(299_995);
		expect(await settled(reply)).toBe("waiting");
		time.advance(5);
		expect(await reply).toMatchObject({ status: "timeout" });
		time.advance(600_000);
		expect(timeouts()).toBe(1);
		expect(chat.expired).not.toHaveBeenCalled();
	});

	it("times each of several waits by its own clock", async () => {
		const desk = new QuestionDesk({ clock: time.clock });
		const first = ask(desk, "First?");
		time.advance(60_000);
		const second = ask(desk, "Second?");
		time.advance(240_000);
		expect(await first).toMatchObject({ status: "timeout" });
		expect(await settled(second)).toBe("waiting");
		desk.answer(chat, open()[1].id, { option: 1 });
		expect(await second).toMatchObject({ status: "answered", answer: "B" });
		expect(timeouts()).toBe(1);
	});

	it("tells the wait what another dev3 process wrote first, in place of a timeout", async () => {
		const desk = new QuestionDesk({ clock: time.clock });
		const reply = ask(desk);
		const [{ id }] = open();
		expect(new QuestionDesk({ clock: time.clock }).answer(chat, id, { option: 0 })).toBe("Which?");
		time.advance(300_000);
		expect(await reply).toMatchObject({ status: "answered", answer: "A" });
		expect(timeouts()).toBe(0);
	});

	it("never tells a wait it went unanswered when another dev3 process answers at any point before the timeout's record", async () => {
		const other = new QuestionDesk({ clock: handClock().clock });
		// While the idle time is read, and between the timeout's own check and its record (`now` stamps the record).
		for (const moment of ["idle", "record"] as const) {
			const on = { ...chat, dir: mkdtempSync(join(tmpdir(), "harness-desk-")) };
			const answerNow = () => other.answer(on, questionState(readLedger(on.dir)).open[0].id, { option: 1 });
			let armed = false;
			const now = () => {
				if (armed && moment === "record" && questionState(readLedger(on.dir)).open.length) answerNow();
				return time.clock.now();
			};
			const idleSeconds = async () => {
				if (moment === "idle") answerNow();
				armed = true;
				return 400;
			};
			const desk = new QuestionDesk({ clock: { ...time.clock, now }, idleSeconds });
			const reply = ask(desk, "Which?", true, on);
			time.advance(300_000);
			expect(await reply, moment).toMatchObject({ status: "answered", answer: "B" });
			expect(desk.outstanding(on, () => null)).toEqual([]);
			expect(on.expired).not.toHaveBeenCalled();
		}
	});

	it("keeps an answer another dev3 process gives after the timeout, once, beside the timeout the wait heard", async () => {
		const desk = new QuestionDesk({ clock: time.clock });
		// The first moment after the wait's release: the reply is on its way, its notice not stored yet.
		vi.mocked(chat.changed).mockImplementation(() => void new QuestionDesk({ clock: time.clock }).answer(chat, open()[0].id, { option: 0 }));
		const reply = ask(desk);
		time.advance(300_000);
		const told = (await reply) as { status: string; notice: string };
		expect(told.status).toBe("timeout");
		expect(readLedger(chat.dir).find((record) => record.type === "question-timeout")).toMatchObject({ notice: told.notice });
		expect(desk.stored(chat, told.notice)).toBe(true);
		desk.endRun(chat, "r1", true);
		expect(desk.outstanding(chat, () => null)).toEqual([expect.objectContaining({ kind: "answered", answer: "A" })]);
	});

	it("repeats a notice only until pi stored the result that carried it", async () => {
		const desk = new QuestionDesk({ clock: time.clock });
		const reply = ask(desk);
		desk.answer(chat, open()[0].id, { option: 0 });
		const { notice } = (await reply) as { notice: string };
		// The reply carries it: nothing else may send it meanwhile.
		expect(desk.outstanding(chat, () => null)).toEqual([]);
		expect(desk.stored(chat, "someone-else's")).toBe(false);
		expect(desk.stored(chat, notice)).toBe(true);
		desk.endRun(chat, "r1", true);
		expect(desk.outstanding(chat, () => null)).toEqual([]);
	});

	it("sends it after all when the run ended before pi stored it, and not when the session holds it", async () => {
		const desk = new QuestionDesk({ clock: time.clock });
		const reply = ask(desk);
		desk.answer(chat, open()[0].id, { option: 0 });
		const { notice } = (await reply) as { notice: string };
		desk.endRun(chat, "r1", false);
		expect(desk.outstanding(chat, () => null)).toHaveLength(1);
		const session = join(chat.dir, "s.jsonl");
		writeFileSync(session, `{"details":{"notice":"${notice}"}}`);
		expect(desk.outstanding(chat, () => session)).toEqual([]);
		expect(desk.outstanding(chat, () => null)).toEqual([]);
	});

	it("keeps a crashed run's deadline and drops a stopped one's", () => {
		const desk = new QuestionDesk({ clock: time.clock });
		void ask(desk, "Crashed?");
		desk.endRun(chat, "r1", false);
		expect(open()[0].deadline).toBe(deadline);
		time.advance(300_000);
		expect(timeouts()).toBe(1);
		expect(chat.expired).toHaveBeenCalledTimes(1);
		void ask(desk, "Stopped?");
		desk.endRun(chat, "r1", true);
		time.advance(300_000);
		expect(timeouts()).toBe(1);
	});

	it("puts a dead dev3's waits right once: the rest of the time, or one timeout", () => {
		appendLedger(chat.dir, asked("left", { deadline: "2026-12-22T10:02:00.000Z" }));
		appendLedger(chat.dir, asked("gone", { deadline: "2026-12-22T09:00:00.000Z" }));
		const desk = new QuestionDesk({ clock: time.clock });
		for (let n = 0; n < 3; n++) desk.reconcile(chat, null);
		expect(timeouts()).toBe(1);
		expect(time.timers()).toBe(1);
		time.advance(119_999);
		expect(timeouts()).toBe(1);
		time.advance(1);
		expect(timeouts()).toBe(2);
		expect(chat.expired).toHaveBeenCalledTimes(1);
	});

	it("takes an older dev3's answer file for the question it names, and drops any other", () => {
		const file = join(chat.dir, "queued-answer.json");
		appendLedger(chat.dir, start("a"));
		appendLedger(chat.dir, end("a", { question: { toolCallId: "old", question: "Old?", options: ["A"] } }));
		const desk = new QuestionDesk({ clock: time.clock });
		writeFileSync(file, JSON.stringify({ toolCallId: "another", text: "A" }));
		desk.reconcile(chat, null);
		expect(existsSync(file)).toBe(false);
		expect(open().map((each) => each.id)).toEqual(["old"]);
		writeFileSync(file, JSON.stringify({ toolCallId: "old", text: "A" }));
		for (let n = 0; n < 2; n++) desk.reconcile(chat, null);
		expect(desk.outstanding(chat, () => null)).toEqual([expect.objectContaining({ kind: "answered", id: "old", answer: "A" })]);
	});

	it("does not let a slow idle reading hold the release", async () => {
		vi.useFakeTimers();
		try {
			const desk = new QuestionDesk({ clock: time.clock, idleSeconds: () => new Promise(() => {}) });
			const reply = ask(desk);
			time.advance(300_000);
			await vi.advanceTimersByTimeAsync(2_000);
			expect(await reply).not.toHaveProperty("idleSeconds");
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps two chats' waits apart though they ask the same", async () => {
		const other: QuestionChat = { ...chat, key: "t2", dir: mkdtempSync(join(tmpdir(), "harness-desk-")) };
		const desk = new QuestionDesk({ clock: time.clock });
		const [mine, theirs] = [ask(desk), ask(desk, "Which?", true, other)];
		expect(desk.answer(other, open()[0].id, { option: 0 })).toBeNull();
		desk.answer(chat, open()[0].id, { option: 0 });
		expect(await mine).toMatchObject({ status: "answered" });
		expect(await settled(theirs)).toBe("waiting");
		desk.forget("t2");
		expect(time.timers()).toBe(0);
	});
});
