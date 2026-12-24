import { beforeAll, describe, expect, it } from "vitest";
import { IN_MEMORY_LIMIT_MS, runScenarioInMemory } from "../fixtures/in-memory";

interface Sent {
	summary: boolean;
	raw: string[];
}
interface Out {
	answered: { id: string; messages: { from: string; text: string }[]; busy?: true }[];
	shown: string;
	before: Sent[];
	waiting: Sent[];
	waitingFiles: string[];
	refused: Sent[];
	refusedFiles: string[];
	restarted: Sent[];
	compacted: Sent[];
	compactedFiles: string[];
	after: Sent[];
	cleaned: Sent[];
	cleanedFiles: string[];
	discussions: unknown[];
	errors: string[];
	compactions: number;
}
let out: Out;
beforeAll(async () => {
	out = (await runScenarioInMemory("removed-discussions")) as Out;
}, IN_MEMORY_LIMIT_MS);
const textOf = (sent: Sent[]) => sent.flatMap((each) => each.raw).join("\n");
const meterless = (sent: Sent) => sent.raw.filter((line) => !line.includes("[dev3 meter]"));

describe("a discussion removed for good, on the requests really sent", () => {
	it("leaves the view at once and stays in the request, so nothing cached before the click is sent again", () => {
		expect(out.answered).toMatchObject([{ messages: [{ from: "user", text: "ALPHA-QUESTION" }, { from: "agent", text: "ALPHA-ANSWER" }] }]);
		expect(out.answered[0]).not.toHaveProperty("busy");
		expect(out.shown).not.toContain("ALPHA");
		const [last] = out.before.slice(-1);
		const [next] = out.waiting;
		expect(meterless(next).slice(0, meterless(last).length)).toEqual(meterless(last));
		expect(textOf(out.waiting)).toMatch(/ALPHA-QUOTE.*ALPHA-QUESTION.*ALPHA-ANSWER/s);
		expect(out.waitingFiles).toEqual(["messages.jsonl", "runs.jsonl", "session"]);
	});

	it("is in no summary request, not even of a compaction that then fails, which erases nothing", () => {
		expect(out.refused.some(({ summary }) => summary)).toBe(true);
		expect(textOf(out.refused)).not.toContain("ALPHA");
		expect(out.refusedFiles).toEqual(["messages.jsonl", "runs.jsonl", "session"]);
		expect(textOf(out.restarted)).toContain("ALPHA-QUESTION");
	});

	it("is gone from the model and from every file once a compaction is stored, after a restart too", () => {
		const asked = out.compacted.filter(({ summary }) => summary);
		expect(asked.length).toBeGreaterThan(0);
		expect(textOf(asked)).toContain("PLAN: a 30-second timeout");
		expect(textOf(out.compacted)).not.toContain("ALPHA");
		expect(out.compactedFiles).toEqual([]);
		expect(out.compactions).toBe(1);
		expect(textOf(out.after)).toContain("SUMMARY of the plan");
		expect(textOf(out.after)).not.toContain("ALPHA");
	});

	it("goes earlier when the agent cleans its context up, dropped and never summarized", () => {
		const [list, refusal, dropped, last] = out.cleaned;
		expect(textOf([list])).toContain("BETA-ANSWER");
		expect(textOf([refusal])).toMatch(/\[discussion\/d-[0-9a-f]{8}\] removed discussion · ~\d+ tokens/);
		expect(textOf([dropped])).toContain("only dropped, never summarized");
		expect(textOf([last])).not.toMatch(/BETA-(QUOTE|QUESTION|ANSWER)/);
		expect(textOf([last])).toContain("done more");
		expect(out.discussions).toEqual([]);
	});

	it("ends every turn but the refused compaction without an error", () => {
		expect(out.errors).toHaveLength(1);
	});
});
