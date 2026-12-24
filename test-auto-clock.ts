import { afterEach, beforeEach, vi } from "vitest";

/**
 * Fake timers that jump to the next due timer by themselves, for tests whose code really waits
 * (a pause before Enter, a poll for a pane). Order and delays between timers stay as in production;
 * only the wall time goes. Call it inside a `describe`. Not for tests that do real IO or start a
 * process: a timeout meant for that work would fire first.
 */
export function useAutoClock(): void {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
		vi.setTimerTickMode("nextTimerAsync");
	});
	afterEach(() => {
		vi.useRealTimers();
	});
}
