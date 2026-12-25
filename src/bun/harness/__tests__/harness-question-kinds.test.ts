import { describe, expect, it } from "vitest";
import { type HarnessQuestion } from "../../../shared/harness-conversation";
import { composeAnswer } from "../question-answer";

const ITEMS = [
	{ question: "Fix the race?", options: ["Fix", "Skip"], recommended: "Fix" },
	{ question: "Which suites?", options: ["Unit", "E2E", "Lint"], multiple: true as const },
	{ question: "Name it", options: [] },
];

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
		[[{ options: [2] }, { options: [0] }, { options: [], text: "x" }], /no such option/],
	])("refuses the picks %j", (picks, message) => {
		expect(() => composeAnswer(sheet, { picks: picks as never }, none)).toThrow(message);
	});
});

