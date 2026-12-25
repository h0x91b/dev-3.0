import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";

const output = scenariosInMemory(["meter-edges", "working-updates"]);

describe("the meter and the style line in the model's requests", () => {
	it("keeps requests append-only through a retried priced failure and a compaction, and knows no context right after one (review 2662 D1, D2)", () => {
		type Calls = { outcome: string; requests: { raw: string[]; meter: string }[] };
		const out = output<{ retried: Calls; recovery: { dropped: number; failed: number; freedTokens: number }; compacted: Calls; after: Calls; contextEdits: number; compactions: number }>("meter-edges");
		expect(out.contextEdits).toBe(1);
		expect(out.recovery).toEqual({ dropped: 0, failed: 1, freedTokens: 0 });
		expect(out.compactions).toBe(2);
		// Up to its fresh meter, every call starts with the whole call before it.
		const extend = (calls: { raw: string[] }[]) => calls.slice(1).map((call, index) => calls[index].raw.slice(0, -1).every((message, at) => call.raw[at] === message));
		expect(out.retried).toMatchObject({ outcome: "settled", providerCalls: 3, toolStarts: 1, toolEnds: 1, retries: 1 });
		expect(extend(out.retried.requests)).toEqual([true, true]);
		// A retry is the same call again: its line reads the same but for the time.
		expect(out.retried.requests.map((r) => r.meter)).toEqual([
			"[dev3 meter] message 1 · call 1 · context unknown of 112k tokens",
			"[dev3 meter] message 1 · call 2 · context 15 of 112k tokens",
			"[dev3 meter] message 1 · call 2 · context 15 of 112k tokens",
		]);
		// pi compacts before turn three and again after it: the replies it keeps measured the old context.
		expect(out.compacted.requests.map((r) => r.meter)).toEqual(["[dev3 meter] message 3 · call 1 · context unknown of 10 tokens"]);
		expect(extend(out.after.requests)).toEqual([true]);
		expect(out.after.requests.map((r) => r.meter)).toEqual([
			"[dev3 meter] message 4 · call 1 · context unknown of 112k tokens",
			"[dev3 meter] message 4 · call 2 · context 15 of 112k tokens",
		]);
	});

	describe("working updates", () => {
		type Turn = { outcome: string; left: number; raw: string[][]; lines: string[] };
		type Job = { outcome: string; left: number; requests: number; later: number; parked: number; reminded: number[]; did: string[]; results: string[]; answer: string };
		const out = () => output<{ turns: Record<string, Turn[]>; jobs: Record<string, Job>; compacted: { outcome: string; asked: string }; stampsWithReminder: number; shown: string }>("working-updates");
		/** Per call of a turn: how long and how many batches its own line says the user saw nothing; null without a reminder. */
		const reminded = (chat: string, turn = 0) => out().turns[chat][turn].lines.map((line) => /the user has seen no update for (\S+ and \d+) tool batch/.exec(line)?.[1] ?? null);

		it("reminds the agent on the call right after a long silent command, and is quiet again once it said something", () => {
			// The command itself blocks the agent: nothing is promised while it runs.
			expect(reminded("long-command")).toEqual([null, "10m00s and 1", null]);
			expect(reminded("short")).toEqual([null, null, null]);
		});

		it("does not count the time the user is asked, and reminds no discussion, subagent or chat without it", () => {
			for (const chat of ["approval", "question", "off", "discussion", "child"]) expect([chat, ...new Set(reminded(chat))]).toEqual([chat, null]);
		});
	});
});
