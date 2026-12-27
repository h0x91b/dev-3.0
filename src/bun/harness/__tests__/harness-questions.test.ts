import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appendLedger, type LedgerRecord, readLedger } from "../ledger";
import { type QuestionChat, QuestionDesk } from "../question-desk";
import { lostAnswers, questionState } from "../questions";
import { questionOrder } from "../../../shared/question-order";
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

	it("reads records of an older dev3 beside new ones, and ignores what it does not know", () => {
		const question = { toolCallId: "old", question: "Old?", options: ["A"] };
		const legacy = [start("a"), end("a", { question })];
		expect(questionState([...legacy, { type: "from-the-future", at } as unknown as LedgerRecord]).open).toEqual([expect.objectContaining({ id: "old", ...question })]);
		expect(questionState([...legacy, answered("old")]).settled).toEqual([expect.objectContaining({ id: "old", outcome: "answered", undelivered: true })]);
		expect(questionState([...legacy, { type: "question-dismissed", at, toolCallId: "old", question: "Old?" }]).notices).toEqual([expect.objectContaining({ kind: "dismissed", id: "old" })]);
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

	it("orders by priority, then by age", () => {
		for (const [id, priority] of [["old"], ["low", "P4"], ["urgent", "P1"], ["later", "P1"], ["done", "P0"]]) appendLedger(chat.dir, asked(id, priority ? { priority } : {}));
		appendLedger(chat.dir, answered("done"));
		expect(questionOrder(open()).map((each) => each.id)).toEqual(["urgent", "later", "old", "low"]);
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
});
