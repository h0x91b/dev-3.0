import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { answerWithoutNote, type HarnessQuestion } from "../../../shared/harness-conversation";
import { askUserExtension, type HarnessAskCall } from "../ask-user";
import { readLedger } from "../ledger";
import { composeAnswer } from "../question-answer";
import { type QuestionChat, QuestionDesk } from "../question-desk";
import { type LoadedPicture, loadPictures, readQuestionPicture } from "../question-pictures";
import { questionState } from "../questions";
import { handClock } from "./fixtures/hand-clock";

const png = (tail: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, tail]);
const ITEMS = [
	{ question: "Fix the race?", options: ["Fix", "Skip"], recommended: "Fix" },
	{ question: "Which suites?", options: ["Unit", "E2E", "Lint"], multiple: true as const },
	{ question: "Name it", options: [] },
];

describe("ask_user with items or pictures", () => {
	const execute = async (params: Record<string, unknown>) => {
		const host = vi.fn(async (_call: HarnessAskCall) => ({ ok: true as const, status: "pending" as const, questionId: "q-1" }));
		const tools: { execute: (id: string, params: unknown) => Promise<unknown> }[] = [];
		(askUserExtension(host) as unknown as (api: object) => void)({ registerTool: (tool: never) => tools.push(tool), on: () => {} });
		await tools[0].execute("c", { question: "Findings", ...params });
		return host.mock.calls[0][0];
	};

	it("hands the host a cleaned sheet, dropping a recommendation that is no option", async () => {
		const call = await execute({ items: [{ question: " A? ", options: [" x ", ""], recommended: "x", multiple: true }, { question: "B?", options: ["y", "z"], recommended: "w", multiple: true }] });
		expect(call).toEqual({ action: "ask", toolCallId: "c", question: "Findings", options: [], wait: false, items: [{ question: "A?", options: ["x"], recommended: "x" }, { question: "B?", options: ["y", "z"], multiple: true }] });
	});

	it("hands the host one picture per option", async () => {
		expect(await execute({ options: ["A", "B"], pictures: ["a.png", " b.png "] })).toMatchObject({ options: ["A", "B"], pictures: ["a.png", "b.png"] });
	});

	it.each([
		[{ items: [{ question: "One?" }] }, /single decision/],
		[{ items: Array.from({ length: 9 }, () => ({ question: "Q?" })) }, /9 items is more than the 8/],
		[{ items: [{ question: "A?" }, { question: " " }] }, /item 2 has no question/],
		[{ items: [{ question: "A?" }, { question: "B?", options: ["1", "2", "3", "4", "5", "6", "7"] }] }, /item 2 has more than 6 options/],
		[{ items: [{ question: "A?" }, { question: "B?" }], options: ["x"] }, /items go alone/],
		[{ options: ["A", "B"], pictures: ["a.png"] }, /one image file for each/],
		[{ options: ["A", ""], pictures: ["a.png", "b.png"] }, /one image file for each/],
		[{ options: ["A"], pictures: ["a.png"] }, /needs 2 to 6 options/],
	])("refuses %j, so the model asks again whole", async (params, message) => {
		await expect(execute(params)).rejects.toThrow(message);
	});
});

describe("composeAnswer", () => {
	const sheet: HarnessQuestion = { id: "q", toolCallId: "c", question: "Findings", options: [], items: ITEMS };
	const none = () => null;

	it("writes every decision under its question, own words quoted", () => {
		const { text, picks } = composeAnswer(sheet, { picks: [{ options: [1], text: " later " }, { options: [2, 0, 2] }, { options: [], text: "atlas" }] }, none);
		expect(text).toBe("1. Fix the race?\n   → Skip · “later”\n2. Which suites?\n   → Unit; Lint\n3. Name it\n   → “atlas”");
		expect(picks).toEqual([{ options: [1], text: "later" }, { options: [0, 2] }, { options: [], text: "atlas" }]);
	});

	it.each([
		[[{ options: [0] }], /does not fit/],
		[[{ options: [0] }, { options: [0] }, { options: [], text: " " }], /Item 3 has no answer/],
		[[{ options: [0, 1] }, { options: [0] }, { options: [], text: "x" }], /takes one option/],
		[[{ options: [2] }, { options: [0] }, { options: [], text: "x" }], /no such option/],
		[[{ options: ["0"] }, { options: [0] }, { options: [], text: "x" }], /no such option/],
	])("refuses the picks %j", (picks, message) => {
		expect(() => composeAnswer(sheet, { picks: picks as never }, none)).toThrow(message);
	});

	it("names the chosen picture's file, the remark, and dev3's copy when the file changed since", () => {
		const pictures: HarnessQuestion = { id: "q", toolCallId: "c", question: "Which?", options: ["Calm", "Bold"], pictures: 2 };
		expect(composeAnswer(pictures, { option: 1, text: "larger type" }, () => ({ path: "b.png" }))).toEqual({ text: "Bold (b.png)\n\nlarger type", picks: [{ options: [1], text: "larger type" }] });
		expect(composeAnswer(pictures, { option: 0 }, () => ({ path: "a.png", changed: "/copy/q-1" })).text).toBe("Calm (a.png)\n\n[dev3] a.png changed after the user was asked. The picture they chose: /copy/q-1");
		// The chat shows the user's own part alone.
		const noted = composeAnswer(pictures, { option: 0, text: "calmer" }, () => ({ path: "a.png", changed: "/copy/q-1" })).text;
		expect(answerWithoutNote(noted)).toBe("Calm (a.png)\n\ncalmer");
		expect(answerWithoutNote("[dev3] is mine\n\nkeep")).toBe("[dev3] is mine\n\nkeep");
		expect(composeAnswer(pictures, { text: "neither" }, none)).toEqual({ text: "neither" });
	});

	it("keeps a plain question's answer the option's own text", () => {
		expect(composeAnswer({ id: "q", toolCallId: "c", question: "Which?", options: ["A"] }, { option: 0 }, none)).toEqual({ text: "A" });
	});
});

describe("the desk and the pictures it keeps", () => {
	let chat: QuestionChat;
	let work: string;
	let desk: QuestionDesk;
	const ask = (over: Partial<Extract<HarnessAskCall, { action: "ask" }>> = {}, pictures: LoadedPicture[] = []) =>
		desk.ask(chat, "r1", { action: "ask", toolCallId: "c", question: "Which?", options: ["Calm", "Bold"], wait: false, ...over }, pictures).reply;
	const load = async () => {
		const loaded = await loadPictures(work, ["a.png", join(work, "b.png")]);
		if ("error" in loaded) throw new Error(loaded.error);
		return loaded.pictures;
	};
	const state = () => questionState(readLedger(chat.dir));

	beforeEach(() => {
		work = mkdtempSync(join(tmpdir(), "harness-pictures-"));
		writeFileSync(join(work, "a.png"), png(1));
		writeFileSync(join(work, "b.png"), png(2));
		chat = { key: "k", dir: mkdtempSync(join(tmpdir(), "harness-kinds-")), changed: vi.fn(), expired: vi.fn() } as unknown as QuestionChat;
		desk = new QuestionDesk({ clock: handClock().clock });
	});

	it("says which picture cannot be shown, and why", async () => {
		writeFileSync(join(work, "notes.png"), "not an image");
		writeFileSync(join(work, "big.png"), Buffer.concat([png(1), Buffer.alloc(4 * 1024 * 1024)]));
		expect(await loadPictures(work, ["a.png", "gone.png"])).toEqual({ error: expect.stringMatching(/gone\.png could not be read/) });
		expect(await loadPictures(work, ["notes.png"])).toEqual({ error: expect.stringMatching(/notes\.png is not a PNG/) });
		expect(await loadPictures(work, ["big.png"])).toEqual({ error: expect.stringMatching(/larger than 4 MB/) });
		expect(await loadPictures(work, ["."])).toEqual({ error: expect.stringMatching(/is not a file/) });
	});

	it("shows what the user was asked about even after the file changed, and tells the agent", async () => {
		await ask({ pictures: ["a.png", "b.png"] }, await load());
		const [{ id, pictures }] = state().open;
		expect(pictures).toBe(2);
		writeFileSync(join(work, "a.png"), png(9));
		const read = (index: unknown, question: unknown = id) => readQuestionPicture(chat.dir, readLedger(chat.dir), question, index);
		expect(await read(0)).toBe(`data:image/png;base64,${png(1).toString("base64")}`);
		for (const [index, question] of [[2, id], [-1, id], ["0", id], [0, "../q"], [0, 7]] as const) expect(await read(index, question)).toBeNull();
		desk.answer(chat, id, { option: 0, text: "calmer" });
		const [settled] = state().settled;
		expect(settled).toMatchObject({ outcome: "answered", options: ["Calm", "Bold"], pictures: 2, picks: [{ options: [0], text: "calmer" }] });
		const copy = /The picture they chose: (.+)$/.exec(settled.answer ?? "")?.[1] as string;
		expect(readFileSync(copy)).toEqual(png(1));
		if (process.platform !== "win32") expect(statSync(copy).mode & 0o777).toBe(0o600);
	});

	it("says nothing about an unchanged file, and names the copy when the file is gone", async () => {
		await ask({ pictures: ["a.png", "b.png"] }, await load());
		await ask({ question: "Again?", pictures: ["a.png", "b.png"] }, await load());
		const [first, second] = state().open;
		desk.answer(chat, first.id, { option: 0 });
		rmSync(join(work, "a.png"));
		desk.answer(chat, second.id, { option: 0 });
		expect(state().settled.map((each) => each.answer)).toEqual(["Calm (a.png)", expect.stringContaining("changed after the user was asked")]);
	});

	it("takes the same question over the same pictures or items as one, over new ones as another", async () => {
		await ask({ pictures: ["a.png", "b.png"] }, await load());
		expect(await ask({ pictures: ["a.png", "b.png"] }, await load())).toMatchObject({ repeated: true });
		writeFileSync(join(work, "b.png"), png(3));
		expect(await ask({ pictures: ["a.png", "b.png"] }, await load())).not.toHaveProperty("repeated");
		await ask({ question: "Sheet", options: [], items: ITEMS });
		expect(await ask({ question: "Sheet", options: [], items: ITEMS })).toMatchObject({ repeated: true });
		expect(await ask({ question: "Sheet", options: [], items: ITEMS.slice(1) })).not.toHaveProperty("repeated");
		expect(state().open).toHaveLength(4);
	});

	it("keeps a sheet's items and picks for the chat, and stays open on a half answer", async () => {
		await ask({ question: "Sheet", options: [], items: ITEMS });
		const [{ id, items }] = state().open;
		expect(items).toEqual(ITEMS);
		expect(() => desk.answer(chat, id, { picks: [{ options: [0] }, { options: [] }, { options: [] }] })).toThrow(/Item 2 has no answer/);
		expect(state().open).toHaveLength(1);
		const picks = [{ options: [0] }, { options: [1] }, { options: [], text: "atlas" }];
		desk.answer(chat, id, { picks });
		expect(state().settled).toEqual([expect.objectContaining({ outcome: "answered", items: ITEMS, picks })]);
	});
});
