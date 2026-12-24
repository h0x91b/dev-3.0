import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveContractScenarios } from "../../../../test-workers";
import { contractRuns, runAdaptivePool, scenarioShare } from "./fixtures/adaptive-pool";

/** A pool over `count` items whose work ends only when the test says so. */
function pool(count: number, start: number, share: { now: number }) {
	const started: number[] = [];
	const ends = new Map<number, { done: () => void; fail: (error: Error) => void }>();
	const result = runAdaptivePool(
		Array.from({ length: count }, (_, index) => index),
		(item) => {
			started.push(item);
			return new Promise<void>((done, fail) => ends.set(item, { done, fail }));
		},
		{ start, share: async () => share.now, everyMs: 1_000 },
	);
	const finish = async (...items: number[]) => {
		for (const item of items) ends.get(item)?.done();
		await vi.advanceTimersByTimeAsync(0);
	};
	return { started, ends, result, finish };
}

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("runAdaptivePool", () => {
	it("starts what it was told, then grows to the share it reads", async () => {
		const { started } = pool(100, 8, { now: 24 });
		expect(started).toHaveLength(8);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(started).toHaveLength(24);
	});

	it("replaces nothing above a share that fell during the run", async () => {
		const share = { now: 6 };
		const { started, finish } = pool(100, 6, share);
		share.now = 2;
		await vi.advanceTimersByTimeAsync(1_000);
		await finish(0, 1, 2, 3);
		expect(started).toHaveLength(6);
		await finish(4);
		expect(started).toHaveLength(7);
	});

	it("runs every item once, in order, then resolves with no timer left", async () => {
		const { started, result, finish } = pool(5, 2, { now: 2 });
		for (const item of [0, 1, 2, 3, 4]) await finish(item);
		await expect(result).resolves.toBeUndefined();
		expect(started).toEqual([0, 1, 2, 3, 4]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("rejects on the first failure and starts nothing after it", async () => {
		const { started, ends, result } = pool(10, 2, { now: 8 });
		const rejected = expect(result).rejects.toThrow("broken");
		ends.get(0)?.fail(new Error("broken"));
		await rejected;
		ends.get(1)?.done();
		await vi.advanceTimersByTimeAsync(3_000);
		expect(started).toEqual([0, 1]);
	});

	it("resolves at once with nothing to run", async () => {
		await expect(pool(0, 2, { now: 8 }).result).resolves.toBeUndefined();
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("this run's share", () => {
	const limits = resolveContractScenarios({}, 16);

	it("splits the machine between the runs alive, never under the minimum", () => {
		expect([0, 1, 2, 3, 6, 20].map((runs) => scenarioShare(limits, runs, 40))).toEqual([24, 24, 12, 8, 4, 4]);
	});

	it("falls to the minimum on a machine something else swamps, and keeps the start where runs cannot be counted", () => {
		expect(scenarioShare(limits, 1, 200)).toBe(4);
		expect(scenarioShare(limits, null, 40)).toBe(8);
	});

	it("counts runs by the parent of their scenarios, whatever worktree they are in", () => {
		const listing = ["  10 bun /a/fixtures/contract-driver.ts park /x", "  10 bun /a/fixtures/contract-driver.ts abort /x", " 911 bun /b/fixtures/contract-driver.ts park /y", "   1 vim notes.md", ""].join("\n");
		expect(contractRuns(listing)).toBe(2);
	});
});
