import { beforeAll, describe, expect, it } from "vitest";
import type { HarnessConversation } from "../../../../shared/harness-conversation";
import { IN_MEMORY_LIMIT_MS, runScenarioInMemory } from "../fixtures/in-memory";

interface Out {
	named: { entryId: string; ended: number }[];
	midTurn: { requests: number; ended: number };
	interrupted: { requests: number; ended: number; aborted: boolean };
	next: string[];
	discussionId: string;
	waiting: HarnessConversation;
	settled: HarnessConversation;
	compacted: HarnessConversation;
	restarted: HarnessConversation;
}
let out: Out;
beforeAll(async () => {
	out = (await runScenarioInMemory("discuss-running-turn")) as Out;
}, IN_MEMORY_LIMIT_MS);
const said = (view: HarnessConversation) => view.messages.flatMap((message) => (message.role === "assistant" ? [{ id: message.id, text: message.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("") }] : []));

describe("a discussion opened while the turn still runs", () => {
	it("names each finished reply by the id it is stored under, in order, before the turn ends", () => {
		expect(out.midTurn).toEqual({ requests: 2, ended: 0 });
		expect(out.named.map(({ ended }) => ended)).toEqual([1, 2]);
		expect(said(out.waiting).filter(({ text }) => text)).toEqual([
			{ id: out.named[0].entryId, text: "FIRST: a 30-second timeout" },
			{ id: out.named[1].entryId, text: "SECOND: still working" },
		]);
	});

	it("waits for the running tool, then reaches the agent with its next step", () => {
		expect(out.interrupted).toEqual({ requests: 2, ended: 0, aborted: false });
		expect(out.waiting.discussions).toMatchObject([{ id: out.discussionId, messages: [{ text: "Why 30?", state: "sending" }] }]);
		const step = out.next.join("\n");
		expect(step).toMatch(/tool-finished.*Why 30\?/s);
	});

	it.each(["settled", "compacted", "restarted"] as const)("is one answered thread on the same reply once the chat is %s", (when) => {
		const { discussions } = out[when];
		expect(discussions).toMatchObject([{ id: out.discussionId, anchor: { entryId: out.named[0].entryId }, messages: [{ from: "user", text: "Why 30?" }, { from: "agent", text: "Peak latency" }] }]);
		expect(said(out[when]).filter(({ id }) => id === out.named[0].entryId)).toHaveLength(1);
	});
});
