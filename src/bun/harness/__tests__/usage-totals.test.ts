import { expect, it } from "vitest";
import { type UsageLine, UsageTotals } from "../usage-totals";

const user = (id: string, contentTokens: number): UsageLine => ({ type: "message", id, parentId: null, role: "user", contentTokens });
const reply = (id: string, input: number): UsageLine => ({ type: "message", id, parentId: null, role: "assistant", contentTokens: 1, reply: { usage: { input, output: 1, cost: 0.5 }, provider: "fake", model: "m" } });
const edit = (id: string, targetId: string, tokens: number | null): UsageLine => ({ type: "context_edit", id, parentId: null, edit: { targetId, tokens } });

function totalsOf(...lines: UsageLine[]): UsageTotals {
	const totals = new UsageTotals();
	for (const line of lines) expect(totals.add(line)).toBe(true);
	return totals;
}

it("leaves the original alone when a copy goes on", () => {
	const totals = totalsOf(user("0000000a", 100), reply("0000000b", 100), edit("0000000c", "0000000a", 30));
	const before = totals.usage();
	const copy = totals.copy();
	copy.add(edit("0000000d", "0000000a", null));
	copy.add(reply("0000000e", 7));
	expect(copy.usage()).toMatchObject({ freedTokens: 100, replies: 2 });
	expect(totals.usage()).toEqual(before);
	totals.add(edit("0000000f", "0000000a", 90));
	expect(totals.usage()).toMatchObject({ freedTokens: 10, contextFreed: 10, replies: 1 });
});

