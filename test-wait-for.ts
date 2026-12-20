import type { vi as Vi } from "vitest";

/**
 * `vi.waitFor` polls every 50 ms by default, so a condition that turns true one tick
 * later still costs 50 ms — 455 calls made that most of some files' run time. A
 * caller's own `interval` still wins. `decisions/2026/12/20/faster-vi-waitfor-polling.md`
 */
export const TEST_WAIT_FOR_INTERVAL_MS = 10;

const WRAPPED = Symbol.for("dev3.fasterWaitFor");

/** Under fake timers vitest advances time by `interval` per check, so that also moves 10 ms per check. */
export function pollWaitForFaster(vi: typeof Vi): void {
	const original = vi.waitFor as typeof vi.waitFor & { [WRAPPED]?: true };
	if (original[WRAPPED]) return;
	const wrapped = ((callback, options) =>
		original(
			callback,
			typeof options === "number"
				? { timeout: options, interval: TEST_WAIT_FOR_INTERVAL_MS }
				: { interval: TEST_WAIT_FOR_INTERVAL_MS, ...options },
		)) as typeof vi.waitFor & { [WRAPPED]?: true };
	wrapped[WRAPPED] = true;
	vi.waitFor = wrapped;
}
