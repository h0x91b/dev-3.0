import type { vi as Vi } from "vitest";

/**
 * `vi.waitFor` polls every 50 ms by default, so a condition that turns true one tick
 * later still costs 50 ms — 455 calls made that most of some files' run time. A
 * caller's own `interval` still wins. `decisions/2026/12/20/faster-vi-waitfor-polling.md`
 */
export const TEST_WAIT_FOR_INTERVAL_MS = 10;

export function pollWaitForFaster(vi: typeof Vi): void {
	const original = vi.waitFor;
	vi.waitFor = ((callback, options) =>
		original(
			callback,
			typeof options === "number"
				? { timeout: options, interval: TEST_WAIT_FOR_INTERVAL_MS }
				: { interval: TEST_WAIT_FOR_INTERVAL_MS, ...options },
		)) as typeof vi.waitFor;
}
