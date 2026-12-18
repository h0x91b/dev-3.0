import { describe, expect, it } from "vitest";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { runCallMessages } from "../run-scope";

const T = (minute: number) => `2026-12-18T10:${String(minute).padStart(2, "0")}:00.000Z`;
const user = (id: string, minute: number): HarnessTranscriptMessage => ({ id, role: "user", text: id, at: T(minute) });
const asked = (id: string, minute: number, ...calls: string[]): HarnessTranscriptMessage => ({ id, role: "assistant", at: T(minute), blocks: calls.map((call) => ({ kind: "tool", id: call, name: "bash", args: {} })) });

describe("runCallMessages", () => {
	const messages = [user("u0", 0), asked("a0", 1, "b"), user("u1", 5), asked("a1", 6, "b", "c"), asked("a2", 7, "b"), user("u2", 9), asked("a3", 10, "b")];

	it("takes the run's own messages, between its start and the next run's, newest first", () => {
		const starts = new Map([["run-1", T(5)], ["run-2", T(9)]]);
		expect([...runCallMessages(messages, "run-1", starts)]).toEqual([["b", "a2"], ["c", "a1"]]);
		expect([...runCallMessages(messages, "run-2", starts)]).toEqual([["b", "a3"]]);
	});

	it("starts a run the view never saw start at the newest user message", () => {
		expect([...runCallMessages(messages, "run-x", new Map())]).toEqual([["b", "a3"]]);
	});

	it("keeps a run open-ended when no later run started", () => {
		expect([...runCallMessages(messages, "run-1", new Map([["run-1", T(5)]]))]).toEqual([["b", "a3"], ["c", "a1"]]);
	});
});
