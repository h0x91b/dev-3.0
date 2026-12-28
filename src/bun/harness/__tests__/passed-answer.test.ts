import { describe, expect, it } from "vitest";
import { discussionThreads, shownDiscussions, unansweredQuestionOrMessage } from "../discussions";
import type { LedgerRecord, LedgerWords } from "../ledger";
import { besideAnswer, clearedAnswer, heldAnswer, passedAnswer } from "../passed-answer";
import { questionState } from "../questions";
import { taskAnswer } from "../task-question-tool";

const at = (second: number) => new Date(Date.UTC(2026, 11, 28, 10, 0, second)).toISOString();
const from = (task: string) => ({ projectId: "p", taskId: task, questionId: `q-${task}`, seq: 1, title: task });
const asked = (second: number, id: string, over: object = {}) => ({ type: "question-asked", at: at(second), id, toolCallId: id, question: `${id}?`, options: ["Yes", "No"], topicId: "d-1", ...over }) as LedgerRecord;
const typed = (second: number, text: string) => ({ type: "discussion-message", at: at(second), id: "d-1", text, notice: `n-${second}` }) as LedgerRecord;
const wrote = (second: number, said: Partial<LedgerWords>) => ({ type: "run-start", at: at(second), runId: `r-${second}`, pid: 1, instance: "i", said: [{ id: `m-${second}`, text: "", ...said }] }) as unknown as LedgerRecord;
/** The user answers `id`, recorded as the desk records it. */
const answers = (records: LedgerRecord[], second: number, id: string, text: string, over: { quotedFrom?: string; fromChat?: true; [key: string]: unknown } = {}) =>
	[...records, { type: "question-answered", at: at(second), id, text, notice: `a-${id}`, ...over, ...besideAnswer(records, { id, at: at(second), answer: text, topicId: "d-1", quotedFrom: over.quotedFrom }) } as LedgerRecord];

/** Task A's "Merge?" is answered Yes while another task's question waits in the same topic. */
const heldYes = answers([{ type: "topic-opened", at: at(0), id: "d-1", runId: "r", toolCallId: "c" }, asked(1, "copy", { from: from("A") }), asked(2, "other", { from: from("B") }), typed(3, "Only on staging")], 4, "copy", "Yes");
const cleared = (records: LedgerRecord[], ...conditions: string[]) => clearedAnswer(records, heldAnswer(records, "copy")!, conditions);

describe("an answer held for the coordinator", () => {
	it("never lets an earlier yes stand above a later no", () => {
		const text = cleared([...heldYes, typed(6, "No, do not merge")], "No, do not merge")!;
		expect(text).toMatch(/“No, do not merge”[^]*Yes/);
		expect(text).toContain("this is what counts, and the answer permits nothing");
	});

	it("takes as a condition only what the user wrote or picked", () => {
		const sheet = [asked(5, "sheet", { options: [], items: [{ question: "Force push to main?", options: ["Yes", "Not this week"] }] }), { type: "question-answered", at: at(6), id: "sheet", text: "1. Force push to main?\n   → Not this week", notice: "s", picks: [{ options: [1] }] } as LedgerRecord];
		const noted = [asked(5, "plain"), { type: "question-answered", at: at(6), id: "plain", text: "Yes · “after lunch”", notice: "p", option: 0 } as LedgerRecord];
		expect(cleared([...heldYes, ...sheet], "Force push to main")).toBeNull();
		expect(cleared([...heldYes, ...sheet], "Not this week")).toContain("“Not this week”");
		expect(cleared([...heldYes, ...[sheet[0], { ...sheet[1], picks: [{ options: [0] }] } as LedgerRecord]], "Yes")).toBeNull();
		expect(cleared([...heldYes, ...noted], "after lunch")).toContain("“after lunch”");
		expect(cleared([...heldYes, wrote(5, { text: "Do not use production" })], "use production")).toBeNull();
		expect(cleared([...heldYes, wrote(5, { text: "use production, only after QA", pieces: ["use production", "only after QA"] })], "use production")).toBeNull();
	});

	it("takes what the user typed in the topic of the question that asked them", () => {
		const elsewhere = [{ type: "topic-opened", at: at(5), id: "d-2", runId: "r", toolCallId: "c2" }, { type: "discussion-message", at: at(6), id: "d-2", text: "Only on staging, not production", notice: "n-6" }] as LedgerRecord[];
		expect(cleared([...heldYes, ...elsewhere], "Only on staging, not production")).toMatch(/^The user wrote this AFTER/);
		// One word there may be about anything.
		const no = { type: "discussion-message", at: at(7), text: "No", notice: "n-7" };
		expect(cleared([...heldYes, ...elsewhere, { ...no, id: "d-2" } as LedgerRecord], "No")).toBeNull();
		expect(cleared([...heldYes, { ...no, id: "d-1" } as LedgerRecord], "No")).toContain("“No”");
		expect(cleared(answers(heldYes, 7, "other", "No"), "No")).toBeNull();
		expect(cleared([...heldYes, wrote(7, { text: "No" })], "No")).toBeNull();
	});

	it("stays held when an edit of the chat takes the other question away", () => {
		const edited = [...heldYes, { type: "run-start", at: at(7), runId: "r-7", pid: 1, instance: "i", droppedQuestions: ["other"] } as unknown as LedgerRecord];
		expect(heldAnswer(edited, "copy")).toMatchObject({ answer: "Yes" });
	});

	it("is held too when the coordinator settles it with a quote", () => {
		const before = heldYes.slice(0, -1);
		const settled = answers([...before, wrote(4, { text: "Yes" })], 5, "copy", "Yes", { fromChat: true, quotedFrom: "m-4" });
		expect(heldAnswer(settled, "copy")).toMatchObject({ fromChat: true });
	});

	it("is refused with a condition in the wrong field", () => {
		const about = { questionId: "q-A", by: "user_answer" };
		expect(() => taskAnswer({ ...about, quote: "Only on staging" })).toThrow(/only conditions/);
		expect(() => taskAnswer({ ...about, conditions: [" "] })).toThrow(/needs words/);
	});
});

it("keeps the topic on the agent while a held answer has not reached the task", () => {
	const reply = { type: "discussion-replied", at: at(3), id: "d-1", runId: "r", toolCallId: "t", text: "Noted", answers: ["n-2"], next: "user" } as LedgerRecord;
	const before = [{ type: "topic-opened", at: at(0), id: "d-1", runId: "r", toolCallId: "c" } as LedgerRecord, asked(1, "copy", { from: from("A") }), typed(2, "Only on staging"), reply];
	const ran = [{ type: "run-start", at: at(5), runId: "r-5", pid: 1, instance: "i", inbox: ["a-copy"] }, { type: "run-end", at: at(6), runId: "r-5", outcome: "settled", piVersion: "1.7.0" }] as unknown as LedgerRecord[];
	const records = [...answers(before, 4, "copy", "Yes"), ...ran];
	const turn = (...more: LedgerRecord[]) => shownDiscussions([...records, ...more], { runId: null, pending: new Set() }, true).discussions[0].turn;
	expect(turn()).toBe("agent");
	expect(unansweredQuestionOrMessage(records, discussionThreads(records)[0])).toContain("q-A");
	expect(turn({ type: "answer-handed-over", at: at(7), id: "copy" })).toBe("none");
	expect(turn({ type: "discussion-resolved", at: at(7), id: "d-1", resolved: true })).toBe("none");
});

it("passes a clear answer on with what the user typed beside it", () => {
	const records = answers([{ type: "topic-opened", at: at(0), id: "d-1", runId: "r", toolCallId: "c" }, asked(1, "copy", { from: from("A") }), typed(3, "Only on staging")], 4, "copy", "Yes");
	const [settled] = questionState([...records, typed(5, "Unrelated")]).settled;
	expect(passedAnswer(settled)).toMatch(/^Yes\n\nBeside this answer[^]*“Only on staging”$/);
});
