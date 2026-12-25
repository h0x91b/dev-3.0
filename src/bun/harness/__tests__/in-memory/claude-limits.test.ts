import { beforeAll, describe, expect, it } from "vitest";
import { IN_MEMORY_LIMIT_MS, runScenarioInMemory } from "../fixtures/in-memory";

let observed: unknown;
beforeAll(async () => {
	observed = await runScenarioInMemory("claude-limits");
}, IN_MEMORY_LIMIT_MS);

describe("Claude's default token limits, in a real turn", () => {
	type Limits = { soft: number; compactsAt: number; target?: number; window?: number };
	type Run = { outcomes: string[]; alone: number[]; summaries: string[]; meter: string | null; limits: Limits[]; usage: unknown };
	interface Out {
		windows: Record<string, number>;
		key: Record<string, Run>;
		small: Record<string, Run>;
		target: string[];
		saved: Record<string, Run>;
		percents: Record<string, Run>;
		spill: { outcome: string; compactions: number; requests: { model: string; summary: boolean }[] };
		switched: Limits[];
		children: Record<"under" | "at", { outcome: string; compactions: number[] }>;
		subscription: Record<string, Run>;
	}
	const out = () => observed as Out;
	const OPUS = "claude-opus-5-6";
	const compacted = (runs: Record<string, Run>) => Object.fromEntries(Object.entries(runs).map(([tokens, run]) => [tokens, run.alone]));
	const cleans = (line: string | null) => !!line?.includes("cleanup on until");
	const FOUR = { soft: 0.55, compactsAt: 0.6, target: 0.1, window: 1_000_000 };

	it("cleans up from 550,000 toward 100,000 and compacts on reaching 600,000, not a token before", () => {
		const { windows, key } = out();
		expect(windows[OPUS]).toBe(1_000_000);
		expect(Object.values(key).map((run) => run.outcomes)).toEqual(Array(4).fill(["settled", "settled"]));
		expect(compacted(key)).toEqual({ 549999: [], 550000: [], 599999: [], 600000: [600_000] });
		expect([key[549999], key[550000]].map((run) => cleans(run.meter))).toEqual([false, true]);
		// The agent reads the same total as the user's gauge: where the chat compacts, not the model's window.
		expect(key[549999].meter).toMatch(/ · context 550k of 600k tokens · /);
		expect(key[550000].meter).toContain("over the 550k soft limit, pi compacts at 600k: cleanup on until the context reads 100k or less, 450k to go");
		for (const run of Object.values(key)) {
			expect(run.limits).toEqual([expect.objectContaining(FOUR)]);
			expect(run.usage).toEqual({ window: 1_000_000, cleanupAt: 550_000, compactAt: 600_000 });
		}
	});

	it("runs a subscription at the same points, and summarizes with one request to the chat's own model", () => {
		expect(compacted(out().subscription)).toEqual({ 599999: [], 600000: [600_000] });
		for (const run of [out().subscription[600000], out().key[600000]]) expect(run.summaries).toEqual([OPUS]);
	});

	it("keeps the cleanup on at 100,001, ends it at 100,000 and starts the next one at 550,000", () => {
		const [, at550, above, reached, under, again] = out().target;
		expect([at550, above, reached, under, again].map(cleans)).toEqual([true, true, false, false, true]);
		expect(reached).toContain("cleanup done, target 100k reached");
	});

	it("compacts before a message that would take the context past 600,000 goes out", () => {
		expect(out().spill).toEqual({ outcome: "settled", compactions: 1, requests: [{ model: OPUS, summary: true }, { model: OPUS, summary: false }] });
	});

	it("compacts a subagent at the same point", () => {
		expect(out().children).toEqual({ under: { outcome: "settled", compactions: [] }, at: { outcome: "settled", compactions: [600_000] } });
	});

	it("keeps the percent rule on a 200k Claude: cleanup from 160,000, compaction past 183,616", () => {
		const { small } = out();
		expect(compacted(small)).toEqual({ 159999: [], 160000: [], 183616: [], 183617: [183_617] });
		expect([small[159999], small[160000]].map((run) => cleans(run.meter))).toEqual([false, true]);
		expect(small[160000].meter).toContain("until the context reads 80.0k or less");
	});

	it("runs what the user saved instead, in tokens or in the account's percents, with nothing at 550,000 or 600,000", () => {
		const { saved, percents } = out();
		expect(compacted(saved)).toEqual({ 699999: [], 700000: [], 799999: [], 800000: [800_000] });
		expect([saved[699999], saved[700000]].map((run) => cleans(run.meter))).toEqual([false, true]);
		expect(compacted(percents)).toEqual({ 649999: [], 700000: [], 900001: [900_001] });
		expect([percents[649999], percents[700000]].map((run) => cleans(run.meter))).toEqual([false, true]);
	});

	it("takes the new model's defaults on a switch, both ways", () => {
		const { switched } = out();
		expect(switched).toEqual([expect.objectContaining({ soft: 0.8, compactsAt: 0.91808 }), expect.objectContaining(FOUR), expect.objectContaining({ soft: 0.8, compactsAt: 0.91808 })]);
		expect([switched[0].window, switched[2].window]).toEqual([undefined, undefined]);
	});
});
