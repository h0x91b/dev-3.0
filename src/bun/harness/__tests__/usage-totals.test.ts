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

it("keeps counting without its history, and says so when an edit needs it", () => {
	const totals = totalsOf(user("0000000a", 100), reply("0000000b", 100), edit("0000000c", "0000000a", 30));
	expect(totals.historyBytes).toBeGreaterThan(0);
	totals.dropHistory();
	expect(totals.historyBytes).toBe(0);
	expect(totals.usage()).toMatchObject({ freedTokens: 70, contextFreed: 70 });
	expect(totals.add(reply("0000000d", 40))).toBe(true);
	expect(totals.usage()).toMatchObject({ replies: 2, tokens: { input: 140 }, freedTokens: 70, contextFreed: 0, contextTokens: 41 });
	expect(totals.add(edit("0000000e", "0000000a", null))).toBe(false);
});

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

it("finds an entry among thousands, by pi's id or any other, all zeros too", () => {
	const entries = Array.from({ length: 5_000 }, (_, at) => user((at + 1).toString(16).padStart(8, "0"), 10));
	const totals = totalsOf(user("00000000", 1_000), user("named", 2_000), ...entries, reply("ffffffff", 9_000));
	totals.add(edit("e0000001", "00000000", null));
	totals.add(edit("e0000002", "named", null));
	totals.add(edit("e0000003", "00000400", null));
	totals.add(edit("e0000004", "missing", null));
	expect(totals.usage()).toMatchObject({ freedTokens: 3_010, contextFreed: 3_010 });
	// Twelve bytes an entry, in a table that doubles.
	expect(totals.historyBytes).toBeLessThan(5_000 * 12 * 2 + 2_000);
});
