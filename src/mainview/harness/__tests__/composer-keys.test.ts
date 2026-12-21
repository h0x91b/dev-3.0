import { describe, expect, it } from "vitest";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { caretOnFirstLine, caretOnLastLine, promptHistory } from "../composer-keys";

const at = "2026-12-21T00:00:00.000Z";
const user = (id: string, text: string, over: Partial<Extract<HarnessTranscriptMessage, { role: "user" }>> = {}): HarnessTranscriptMessage => ({ id, at, role: "user", text, ...over });
const PR_STATUS = ["<dev3-pr-status>", "<pr:9> got a new kind of event.", "No watch is left. Act per your task rules.", "</dev3-pr-status>"].join("\n");

describe("promptHistory", () => {
	it("lists the user's own words newest first, without envelopes, agent messages or answers", () => {
		const history = promptHistory([
			user("u1", "first"),
			user("u2", `${PR_STATUS}\n\nthen my own words`),
			user("u3", PR_STATUS),
			user("u4", "", { parts: [{ kind: "agent-message", from: { kind: "task", ref: "<seq:2>", title: "Peer" }, body: "hi" }] }),
			user("u5", "8080", { question: { kind: "answer", toolCallId: "ask-1" } }),
			user("u6", "beside the question", { question: { kind: "aside", toolCallId: "ask-1" } }),
			user("u7", "typed with a paste", { parts: [{ kind: "text", text: "typed with a paste" }, { kind: "pasted", index: 0, lines: 3, chars: 40 }] }),
		]);
		expect(history.map((prompt) => [prompt.id, prompt.text])).toEqual([
			["u7", "typed with a paste"],
			["u6", "beside the question"],
			["u2", "then my own words"],
			["u1", "first"],
		]);
		expect(history[0].pastes).toEqual([{ kind: "pasted", index: 0, lines: 3, chars: 40 }]);
	});

	it("never recalls a peer's whole inline review, recorded or not, beside the user's own queued words", () => {
		const body = Array.from({ length: 120 }, (_, i) => `<review id="rv-${i}"><image path="/img/${i}.png"/><comment>Marker 1: button moved.</comment></review>`).join("\n");
		const review = `<dev3-ai-message>\n<from-task><seq:2916></from-task>\n<message>\n${body}\n</message>\n</dev3-ai-message>`;
		expect(review.length).toBeGreaterThan(8_000);
		const peer = { kind: "agent-message" as const, from: { kind: "task" as const, ref: "<seq:2916>", title: "Coordinator" }, body };
		const history = promptHistory([
			user("u1", review),
			user("u2", `my question\n\n${review}`, { parts: [{ kind: "text", text: "my question" }, { kind: "text", text: review }] }),
			user("u3", `again\n\n${review}`, { parts: [{ kind: "text", text: "again" }, peer] }),
		]);
		expect(history.map((prompt) => [prompt.id, prompt.text])).toEqual([["u3", "again"], ["u2", "my question"]]);
	});

	it("puts the running turn's steers and prompt first, once, and leaves out a compact", () => {
		const stored = [user("u1", "older"), user("u2", "run prompt")];
		expect(promptHistory(stored, { runId: "r", prompt: "run prompt", steers: [{ id: "s1", prompt: "a steer" }] }).map((prompt) => prompt.text)).toEqual(["a steer", "run prompt", "older"]);
		expect(promptHistory([], { runId: "r", prompt: "/compact", compact: true })).toEqual([]);
	});
});

describe("caret lines", () => {
	it("knows the first and the last line, and never with a selection", () => {
		expect(caretOnFirstLine("ab\ncd", 2, 2)).toBe(true);
		expect(caretOnFirstLine("ab\ncd", 3, 3)).toBe(false);
		expect(caretOnFirstLine("ab\ncd", 0, 1)).toBe(false);
		expect(caretOnLastLine("ab\ncd", 3, 3)).toBe(true);
		expect(caretOnLastLine("ab\ncd", 2, 2)).toBe(false);
	});
});
