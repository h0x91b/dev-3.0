import { describe, expect, it, vi } from "vitest";
import { askUserExtension, type HarnessAskCall, type HarnessAskReply, idleText } from "../ask-user";
import { questionNoteExtension, questionNoteText } from "../question-note";

interface Tool {
	name: string;
	exposure: string;
	description: string;
	promptGuidelines: string[];
	parameters: { required: string[]; properties: Record<string, unknown> };
	execute: (id: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<{ content: { text: string }[]; details: Record<string, unknown>; terminate?: boolean }>;
}

function load(reply: (call: HarnessAskCall) => HarnessAskReply | Promise<HarnessAskReply> = () => ({ ok: true, status: "pending", questionId: "q-1" })) {
	const tools: Tool[] = [];
	const host = vi.fn(async (call: HarnessAskCall) => reply(call));
	const pi = { registerTool: (tool: Tool) => tools.push(tool), on: () => {} };
	(askUserExtension(host) as unknown as (api: typeof pi) => void)(pi);
	const [ask, withdraw] = tools;
	return { ask, withdraw, host };
}

const said = async (result: ReturnType<Tool["execute"]>) => (await result).content[0].text;

describe("ask_user", () => {
	it("is for the model only, with async optional, and tells it to go on working", () => {
		const { ask, withdraw } = load();
		expect(ask).toMatchObject({ name: "ask_user", exposure: "model-only", parameters: { required: ["question"] } });
		expect(ask.parameters.properties).toHaveProperty("async");
		expect(withdraw).toMatchObject({ name: "withdraw_question", exposure: "model-only", parameters: { required: ["questionId", "reason"] } });
		const rules = [ask.description, ...ask.promptGuidelines].join("\n");
		expect(rules).toMatch(/go on with work that does not depend on the answer/);
		expect(rules).toMatch(/you may call other tools in the same message/);
		expect(rules).toMatch(/never permission/);
		expect(rules).not.toMatch(/end your turn now/i);
	});

	it.each([
		[{}, false],
		[{ async: true }, false],
		[{ async: false }, true],
	])("asks with %o: waits %s", async (flag, wait) => {
		const { ask, host } = load();
		await ask.execute("call-1", { question: "  Which one?  ", options: [" A ", "", "  "], ...flag });
		expect(host).toHaveBeenCalledWith({ action: "ask", toolCallId: "call-1", question: "Which one?", options: ["A"], wait });
	});

	it("bounds the question and its options, and refuses a blank one so the model retries (review 2576 W3)", async () => {
		const { ask, host } = load();
		await ask.execute("c", { question: "x".repeat(5_000), options: Array.from({ length: 9 }, () => "y".repeat(500)) });
		expect(host).toHaveBeenCalledWith(expect.objectContaining({ question: "x".repeat(2_000), options: Array.from({ length: 6 }, () => "y".repeat(200)) }));
		await expect(ask.execute("c", { question: " \n " })).rejects.toThrow(/needs a question/);
		expect(host).toHaveBeenCalledTimes(1);
	});

	it("returns the pending id without ending the turn", async () => {
		const { ask } = load();
		const result = await ask.execute("c", { question: "Which?" });
		expect(result.details).toEqual({ questionId: "q-1", status: "pending" });
		expect(result).not.toHaveProperty("terminate");
		expect(result.content[0].text).toMatch(/^Asked: question q-1 is pending/);
		expect(await said(load(() => ({ ok: true, status: "pending", questionId: "q-1", repeated: true })).ask.execute("c", { question: "Which?" }))).toMatch(/^Already asked: this question is open as q-1/);
	});

	it("says a timeout is unanswered, never consent, and names idle time only when it was measured", async () => {
		const timeout = (more: object) => load(() => ({ ok: true, status: "timeout", questionId: "q-1", notice: "n", ...more })).ask.execute("c", { question: "Which?", async: false });
		const known = await said(timeout({ idleSeconds: 720 }));
		expect(known).toMatch(/^Unanswered timeout: .*q-1 within 5 minutes/);
		expect(known).toMatch(/never permission or a refusal/);
		expect(known).toContain("no keyboard or mouse input for 12 min");
		expect(known).toMatch(/stays open/);
		expect(await said(timeout({}))).not.toMatch(/keyboard|idle|away/);
		expect((await timeout({})).details).toEqual({ questionId: "q-1", status: "timeout", notice: "n" });
		for (const unknown of [null, undefined, Number.NaN, -1]) expect(idleText(unknown)).toBe("");
	});

	it("gives the answer, and a dismissal as no answer", async () => {
		expect(await said(load(() => ({ ok: true, status: "answered", questionId: "q-1", notice: "n", answer: "SQLite" })).ask.execute("c", { question: "Which?", async: false }))).toBe("The user answered question q-1:\n\nSQLite");
		expect(await said(load(() => ({ ok: true, status: "dismissed", questionId: "q-1", notice: "n" })).ask.execute("c", { question: "Which?", async: false }))).toMatch(/dismissed question q-1 without answering.*never permission/);
	});

	it("lets go at once when the turn stops, and reports what the host refused", async () => {
		const { ask } = load(() => new Promise<HarnessAskReply>(() => {}));
		const stop = new AbortController();
		const waiting = ask.execute("c", { question: "Which?", async: false }, stop.signal);
		stop.abort();
		await expect(waiting).rejects.toThrow(/stopped while it waited.*stays open/);
		await expect(ask.execute("c", { question: "Which?" }, stop.signal)).rejects.toThrow(/stopped/);
		await expect(load(() => ({ ok: false, error: "Not asked: 8 wait" })).ask.execute("c", { question: "Which?" })).rejects.toThrow("Not asked: 8 wait");
	});
});

describe("withdraw_question", () => {
	it("names one question and gives a flat, bounded reason", async () => {
		const { withdraw, host } = load(() => ({ ok: true, status: "withdrawn", questionId: "q-1" }));
		await expect(withdraw.execute("w", { questionId: "q-1", reason: "  \n " })).rejects.toThrow(/needs a short reason/);
		expect(host).not.toHaveBeenCalled();
		expect(await said(withdraw.execute("w", { questionId: " q-1 ", reason: `  Resolved:\n the user   picked SQLite ${"x".repeat(400)}` }))).toMatch(/^Withdrawn: question q-1/);
		expect(host).toHaveBeenCalledWith({ action: "withdraw", questionId: "q-1", reason: `Resolved: the user picked SQLite ${"x".repeat(400)}`.slice(0, 200) });
	});
});

describe("the note a run starts with", () => {
	it("lists the open questions and the dismissed ones, each by id", () => {
		const text = questionNoteText({ open: [{ id: "q-1", question: "Which\ndatabase?" }, { id: "q-2", question: "q".repeat(400) }], dismissed: [{ id: "q-3", question: "Which port?" }] });
		expect(text).toContain('- q-1: "Which database?"');
		expect(text).toContain(`- q-2: "${"q".repeat(299)}…"`);
		expect(text).toMatch(/silence is never permission/);
		expect(text).toMatch(/dismissed these questions without answering:\n- q-3: "Which port\?"/);
		expect(questionNoteText({ open: [], dismissed: [{ id: "q-3", question: "?" }] })).not.toContain("not answered yet");
	});

	it("goes once, beside the run's own message, hidden from the view", () => {
		let start: () => unknown = () => undefined;
		const pi = { on: (_event: string, handler: () => unknown) => void (start = handler) };
		(questionNoteExtension({ open: [{ id: "q-1", question: "Which?" }], dismissed: [] }) as unknown as (api: typeof pi) => void)(pi);
		expect(start()).toMatchObject({ message: { display: false, details: { open: ["q-1"], dismissed: [] } } });
		expect(start()).toBeUndefined();
	});
});
