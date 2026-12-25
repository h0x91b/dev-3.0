import { afterEach, describe, expect, it, vi } from "vitest";
import { permanentFailure, retryAfterMs, retryDelay, transientFailure, TurnRetries, waitToRetry } from "../retry";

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

	it("accepts a date and ignores invalid or expired guidance", () => {
		expect(retryAfterMs("Thu, 01 Jan 1970 00:00:12 GMT", 5000)).toBe(7000);
		expect(retryAfterMs("Thu, 01 Jan 1970 00:00:01 GMT", 5000)).toBe(0);
		expect(retryAfterMs("never")).toBe(0);
		expect(retryDelay(2, 20, 0)).toBe(4000);
	});

	it("spreads retries over up to twice the backoff, never under what the provider asked for", () => {
		expect([0, 0.5, 0.999].map((random) => retryDelay(1, 0, random))).toEqual([2000, 3000, 3998]);
		expect(retryDelay(0, 9000, 0.5)).toBe(9500);
		const spread = new Set(Array.from({ length: 20 }, () => retryDelay(2)));
		expect(spread.size).toBeGreaterThan(1);
	});

	it("keeps one attempt's delay the same however often pi asks, and draws a new one for the next", () => {
		const draws = [0.25, 0.75];
		const retries = new TurnRetries(0, () => draws.shift()!);
		expect([retries.settings().maxAgentDelayMs, retries.settings().maxAgentDelayMs]).toEqual([1250, 1250]);
		retries.event({ type: "auto_retry_start" });
		expect(retries.settings().maxAgentDelayMs).toBe(3500);
	});

	it.each(["401 network error", "403", "validation timeout", "invalid_api_key", "insufficient_quota", "400 Bad Request"])("never retries %s", (errorMessage) => {
		const retries = new TurnRetries();
		retries.event({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage } });
		expect(permanentFailure(errorMessage)).toBe(true);
		expect(transientFailure(errorMessage)).toBe(false);
		expect(retries.settings().enabled).toBe(false);
	});

	it("retries again after a refused image dev3 answers itself, when the call that follows fails before any response", () => {
		const retries = new TurnRetries();
		retries.response({ status: 400, headers: {} });
		retries.event({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "Validation error: This model doesn't support the image field" } });
		expect(retries.blocked).toBe(true);
		retries.forgive();
		// A refusal pi would retry by itself (a 5xx, OpenRouter's "Provider returned error") spends none of the budget.
		retries.response({ status: 500, headers: {} });
		retries.hold();
		expect(retries.settings().enabled).toBe(false);
		retries.forgive();
		retries.event({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "fetch failed" } });
		expect(retries.blocked).toBe(false);
		expect(retries.settings().enabled).toBe(true);
	});

	it("retries a lost connection after a refusal pi answered itself, such as Anthropic's lost thread", () => {
		const retries = new TurnRetries();
		retries.response({ status: 404, headers: {} });
		retries.event({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "Connection error.: ECONNRESET: The socket connection was closed unexpectedly." } });
		expect(retries.blocked).toBe(false);
		expect(retries.settings().enabled).toBe(true);
	});

	it("keeps no worker waiting for a time far off, and has its retries again once a long retry is answered", () => {
		const retries = new TurnRetries();
		retries.response({ status: 429, headers: { "retry-after": "10800" } });
		expect(retries.settings().enabled).toBe(false);
		const spent = new TurnRetries(3);
		expect(spent.settings().enabled).toBe(false);
		spent.refill();
		expect(spent.settings().enabled).toBe(true);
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
