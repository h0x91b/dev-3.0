import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_HELD_WAIT_MS, permanentFailure, ResumeLane, transientFailure, TurnRetries, waitToRetry } from "../retry";

afterEach(() => vi.useRealTimers());

describe("one automatic retry budget", () => {
	it("accounts for the session's local reset and the earlier worker, honoring Retry-After", () => {
		const retries = new TurnRetries(1, () => 0);
		retries.response({ status: 429, headers: { "Retry-After": "9" } });
		expect(retries.settings()).toEqual({ enabled: true, maxRetries: 2, baseDelayMs: 9000, maxAgentDelayMs: 9000 });
		const event = { type: "auto_retry_start", attempt: 1 };
		retries.event(event);
		expect(event).toMatchObject({ attempt: 2, maxAttempts: 3 });
		retries.event({ type: "auto_retry_end" });
		expect(retries.settings()).toMatchObject({ enabled: true, maxRetries: 1, baseDelayMs: 4000 });
		retries.event({ type: "auto_retry_start" });
		expect(retries.settings().enabled).toBe(false);
	});

	it.each(["401 network error", "insufficient_quota", "400 Bad Request"])("never retries %s", (errorMessage) => {
		const retries = new TurnRetries();
		retries.event({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage } });
		expect(permanentFailure(errorMessage)).toBe(true);
		expect(transientFailure(errorMessage)).toBe(false);
		expect(retries.settings().enabled).toBe(false);
	});

	it("cancels the wait immediately", async () => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const waiting = waitToRetry(4000, controller.signal);
		controller.abort();
		await waiting;
		expect(vi.getTimerCount()).toBe(0);
	});
});

it("brings the chats of one crash back in batches, and all within the time a turn may wait", () => {
	const lane = new ResumeLane();
	const waits = Array.from({ length: 200 }, () => lane.next(1_000_000));
	expect(waits.slice(0, 6)).toEqual([0, 0, 0, 0, 1_500, 1_500]);
	expect(Math.max(...waits)).toBeLessThan(MAX_HELD_WAIT_MS - 15_000 + 1);
	expect(lane.next(2_000_000)).toBe(0);
});
