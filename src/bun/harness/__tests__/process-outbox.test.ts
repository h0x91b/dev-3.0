import { expect, it, vi } from "vitest";
import { Outbox } from "../process-outbox";
import type { LinkToHost } from "../process-protocol";

const event = (runId: string, value: object): LinkToHost => ({ type: "thread", thread: 1, event: "message", value: { type: "event", runId, event: value } });
const word = (runId: string, delta: string) => event(runId, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta } });
const tool = (runId: string, type: string) => event(runId, { type, toolCallId: "t" });
const said = (batches: LinkToHost[][], runId: string) => batches.flat().flatMap((message) => {
	const { runId: run, event: each } = (message as unknown as { value: { runId: string; event: { type: string; assistantMessageEvent?: { delta: string } } } }).value;
	return run === runId ? [each.assistantMessageEvent?.delta ?? each.type] : [];
});

it("loses and reorders nothing of a run while the main thread is busy, and hands over one batch at a time", () => {
	vi.useFakeTimers();
	const batches: LinkToHost[][] = [];
	const out = new Outbox((batch) => batches.push(batch));
	out.push(word("a", "one "));
	out.push(word("b", "eins "));
	out.push(word("a", "two "));
	vi.advanceTimersByTime(20);
	expect(batches).toHaveLength(1);
	for (let i = 0; i < 500; i++) {
		out.push(word("a", `${i} `));
		if (i % 100 === 99) out.push(tool("a", "tool_execution_start"));
	}
	expect(batches).toHaveLength(1);
	out.answered();
	while (batches.length < 3 && batches[batches.length - 1].length === 100) out.answered();
	const text = said(batches, "a").join("");
	const wanted = Array.from({ length: 500 }, (_, i) => `${i} ${i % 100 === 99 ? "tool_execution_start" : ""}`).join("");
	expect(text).toBe(`one two ${wanted}`);
	expect(said(batches, "b")).toEqual(["eins "]);
	expect(batches[1].length).toBeLessThanOrEqual(10);
	vi.useRealTimers();
});
