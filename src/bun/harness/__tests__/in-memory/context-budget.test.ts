import { beforeAll, describe, expect, it } from "vitest";
import { IN_MEMORY_LIMIT_MS, runScenarioInMemory } from "../fixtures/in-memory";

let observed: unknown;
beforeAll(async () => {
	observed = await runScenarioInMemory("context-budget");
}, IN_MEMORY_LIMIT_MS);

describe("the user's own token limits", () => {
	type Run = { alone: number[]; outcome: string; meter: string | null; limits: { soft: number; compactsAt: number | null; target: number; window: number; shown?: number }[] };
	interface Out {
		most: Record<string, unknown>;
		points: Record<"below" | "cleanup" | "last" | "compact", Run>;
		reserve: Record<"earlierBelow" | "earlier" | "laterBelow" | "later" | "model" | "off" | "unset", Run>;
		wide: Run;
		small: Pick<Run, "outcome" | "limits">;
		steps: { name: string; cache: string[]; records: number; meter: string | null }[];
		late: { outcome: string; error: string | null; compactions: number[]; requests: { input: number; summary: boolean }[] };
	}
	const out = () => observed as Out;

	it("lists the most a ChatGPT sign-in may give GPT-6.3 Astra, and who says so", () => {
		expect(out().most).toEqual({ "gpt-6.3-astra": { tokens: 872_000, from: "listed" }, "gpt-6.2-sol": null });
	});

	it("cleans up from the chosen point and compacts on reaching the chosen one, not a token before", () => {
		const { below, cleanup, last, compact } = out().points;
		expect([below.meter?.includes("cleanup on"), cleanup.meter?.includes("cleanup on until the context reads 14% (100k)")]).toEqual([false, true]);
		expect([below.alone, cleanup.alone, last.alone, compact.alone]).toEqual([[], [], [], [300_000]]);
	});

	it("lets pi's own reserve compact earlier, never later, and leaves its off switch and an unset chat alone", () => {
		const { earlierBelow, earlier, laterBelow, later, model, off, unset } = out().reserve;
		expect([earlierBelow.alone, earlier.alone, model.alone]).toEqual([[], [250_000], [250_000]]);
		expect([laterBelow.alone, later.alone]).toEqual([[], [300_000]]);
		expect([off.alone, off.limits[0].compactsAt]).toEqual([[], null]);
		expect([unset.alone, unset.limits[0]]).toEqual([[], expect.objectContaining({ compactsAt: null, window: 600_000 })]);
	});

	it("runs above dev3's 600k window where the list allows it, and on a smaller model's own window", () => {
		expect(out().wide).toMatchObject({ alone: [], outcome: "settled", meter: expect.stringContaining("context 640k of 700k") });
		expect(out().small).toMatchObject({ outcome: "settled", limits: [{ window: 272_000, compactsAt: (272_000 - 16_384) / 272_000 }] });
	});

	it("sends everything the provider already cached unchanged through every change, a restart and a reset", () => {
		const { steps } = out();
		for (let index = 1; index < steps.length; index++) {
			const cached = steps[index - 1].cache;
			expect([steps[index].name, steps[index].cache.slice(0, cached.length)]).toEqual([steps[index].name, cached]);
		}
		expect(steps.map(({ records, meter }) => [records, /of (\d+k) tokens/.exec(meter ?? "")?.[1]])).toEqual([[1, "600k"], [1, "600k"], [2, "700k"], [2, "700k"], [3, "500k"], [3, "500k"], [4, "600k"], [4, "600k"]]);
	});

	it("summarizes a chat already past new limits in requests that fit them", () => {
		const { late } = out();
		expect([late.outcome, late.error, late.compactions.length]).toEqual(["settled", null, 1]);
		expect(late.compactions[0]).toBeGreaterThan(300_000);
		expect(Math.max(...late.requests.map((request) => request.input))).toBeLessThanOrEqual(160_000 - 16_384);
		expect(late.requests.filter((request) => !request.summary)).toHaveLength(1);
	});
});
