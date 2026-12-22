import { describe, expect, it } from "vitest";
import type { HarnessSettledQuestion, HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { questionAnswers } from "../transcript-rows";

const asks = (questionId?: string): HarnessTranscriptMessage => ({ id: "asked", role: "assistant", at: "", blocks: [{ kind: "tool", id: "call-1", name: "ask_user", args: { question: "Which port?" }, result: { text: "", isError: false, ...(questionId ? { questionId } : {}) } }] });

// A message shown inside a question's record has no row of its own, so that record must carry its id for a jump to find it.
describe("questionAnswers", () => {
	it("names the stored message folded into a recorded question", () => {
		const answer: HarnessTranscriptMessage = { id: "answer", role: "user", text: "", at: "", parts: [{ kind: "question", id: "q-1", event: "answered", question: "Which port?", answer: "8080" }] };
		const settled = new Map<string, HarnessSettledQuestion>([["q-1", { id: "q-1", toolCallId: "call-1", outcome: "answered", at: "", answer: "8080" }]]);
		const { folded, answeredBy } = questionAnswers([asks("q-1"), answer], null, settled);
		expect([[...folded], [...answeredBy]]).toEqual([[1], [[0, "answer"]]]);
	});

	it("names the stored message folded into a question an older dev3 asked", () => {
		const { folded, answeredBy } = questionAnswers([asks(), { id: "answer", role: "user", text: "8080", at: "" }], null);
		expect([[...folded], [...answeredBy]]).toEqual([[1], [[0, "answer"]]]);
	});
});
