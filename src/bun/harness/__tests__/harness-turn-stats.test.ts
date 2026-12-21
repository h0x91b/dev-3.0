import { afterEach, describe, expect, it, vi } from "vitest";
import type { HarnessUsage } from "../../../shared/harness-conversation";
import { LiveUsage, TrailingThrottle, TurnStatsTracker } from "../turn-stats";

const usage = (replies: number): HarnessUsage => ({ tokens: { input: replies, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: replies, model: null, costUsd: null, subscription: false, replies, freedTokens: 0, contextFreed: 0 });

describe("LiveUsage", () => {
	it("never overlaps reads: calls that end during one get exactly one more read after it", async () => {
		const pending: Array<(value: HarnessUsage) => void> = [];
		const read = vi.fn(() => new Promise<HarnessUsage>((resolve) => pending.push(resolve)));
		const seen: number[] = [];
		const live = new LiveUsage(read, () => seen.push(live.latest?.replies ?? -1));
		live.refresh();
		live.refresh();
		live.refresh();
		expect(read).toHaveBeenCalledTimes(1);
		pending[0](usage(1));
		await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
		pending[1](usage(3));
		await vi.waitFor(() => expect(seen).toEqual([1, 3]));
		expect(read).toHaveBeenCalledTimes(2);
	});

	it("keeps the last numbers when a read fails, and drops a read that lands after the turn closed it", async () => {
		// Made on demand: a rejected promise built up front is unhandled until its read comes, and fails the run.
		const reads = [() => Promise.resolve(usage(1)), () => Promise.reject(new Error("gone")), () => Promise.resolve(usage(9))];
		const live = new LiveUsage(() => (reads.shift() as () => Promise<HarnessUsage>)(), () => {});
		live.refresh();
		await vi.waitFor(() => expect(live.latest?.replies).toBe(1));
		live.refresh();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(live.latest?.replies).toBe(1);
		live.refresh();
		live.close();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(live.latest?.replies).toBe(1);
	});
});

describe("TrailingThrottle", () => {
	afterEach(() => vi.useRealTimers());

	it("sends at most once per window, the newest state last, and now() sends at once", () => {
		vi.useFakeTimers();
		let clock = 0;
		const send = vi.fn();
		const throttle = new TrailingThrottle(send, 250, () => clock);
		throttle.soon();
		expect(send).toHaveBeenCalledTimes(1);
		throttle.soon();
		throttle.soon();
		expect(send).toHaveBeenCalledTimes(1);
		clock = 250;
		vi.advanceTimersByTime(250);
		expect(send).toHaveBeenCalledTimes(2);
		throttle.soon();
		throttle.now();
		expect(send).toHaveBeenCalledTimes(3);
		// now() took the waiting send's place: nothing more goes out.
		clock = 600;
		vi.advanceTimersByTime(500);
		expect(send).toHaveBeenCalledTimes(3);
		// A window long past sends at once; a closed throttle sends nothing more.
		throttle.soon();
		expect(send).toHaveBeenCalledTimes(4);
		throttle.close();
		throttle.now();
		throttle.soon();
		vi.advanceTimersByTime(500);
		expect(send).toHaveBeenCalledTimes(4);
	});
});

describe("TurnStatsTracker", () => {
	it("counts a reply with tokens as a model call, and an empty one (it never reached the model) as none", () => {
		const tracker = new TurnStatsTracker(() => 0, () => false);
		tracker.reply({ provider: "x", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } } });
		tracker.reply({ provider: "x" });
		expect(tracker.snapshot()).toMatchObject({ modelCalls: 0, costUsd: null });
		tracker.reply({ provider: "x", usage: { input: 3, output: 1, cacheRead: 2, cacheWrite: 0, cost: { total: 0.01 } } });
		expect(tracker.snapshot()).toMatchObject({ modelCalls: 1, tokens: { input: 3, output: 1, cacheRead: 2, cacheWrite: 0 }, costUsd: 0.01 });
	});

	it("takes tokens and cost from the session reads once both are in, and its own events when the reads are of another branch", () => {
		const tracker = new TurnStatsTracker(() => 0, () => false);
		tracker.reply({ provider: "x", usage: { input: 3, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: 0.01 } } });
		const read = (input: number, costUsd: number | null): HarnessUsage => ({ ...usage(1), tokens: { input, output: 2, cacheRead: 0, cacheWrite: 0 }, costUsd });
		tracker.sessionRead(read(100, 1), read(160, 1.5));
		expect(tracker.snapshot()).toMatchObject({ modelCalls: 1, tokens: { input: 60, output: 0 }, costUsd: 0.5 });
		// Nothing priced before the turn: all it cost is this turn's.
		tracker.sessionRead(read(100, null), read(160, 0.2));
		expect(tracker.snapshot().costUsd).toBe(0.2);
		tracker.sessionRead(read(100, 1), read(160, null));
		expect(tracker.snapshot().costUsd).toBeNull();
		// An edit or a new session: the total shrank, so the difference means nothing.
		tracker.sessionRead(read(100, 1), read(40, 0.4));
		expect(tracker.snapshot()).toMatchObject({ tokens: { input: 3, output: 1 }, costUsd: 0.01 });
	});

	it("reports only the remaining backoff when a window reloads on a different clock", () => {
		let now = 42_000;
		const tracker = new TurnStatsTracker(() => now, () => false);
		tracker.setPhase({ kind: "retrying", attempt: 3, maxAttempts: 3, delayMs: 4000 });
		now += 2500;
		expect(tracker.snapshot().phase).toMatchObject({ attempt: 3, delayMs: 1500 });
		now += 2000;
		expect(tracker.snapshot().phase).toMatchObject({ delayMs: 0 });
		tracker.setPhase(undefined);
		expect(tracker.snapshot().phase).toBeUndefined();
	});

	it("reports a wait still open, and drops the phase from the final numbers", () => {
		let clock = 0;
		const tracker = new TurnStatsTracker(() => clock, () => false);
		clock = 1_000;
		tracker.waiting(true);
		tracker.setPhase({ kind: "compacting" });
		clock = 4_000;
		expect(tracker.snapshot()).toMatchObject({ elapsedMs: 4_000, waitedMs: 3_000, phase: { kind: "compacting" } });
		expect(tracker.snapshot(true).phase).toBeUndefined();
	});
});
