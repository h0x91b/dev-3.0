import { afterEach, beforeEach, onTestFinished, vi } from "vitest";

function fakeTimers(): void {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
}

/**
 * Fake timers that jump to the next due timer by themselves, for tests whose code really waits
 * (a pause before Enter, a poll for a pane). Order and delays between timers stay as in production;
 * only the wall time goes. Not for tests that do real IO or start a process: a timeout meant for
 * that work would fire first, and a "nothing happened" check would run before the work could. Those
 * take `startManualClock()` and step it.
 */
function install(): void {
	fakeTimers();
	vi.setTimerTickMode("nextTimerAsync");
}

/** For every test of a `describe`. */
export function useAutoClock(): void {
	beforeEach(install);
	afterEach(() => {
		vi.useRealTimers();
	});
}

/** For the rest of one test. */
export function startAutoClock(): void {
	install();
	onTestFinished(() => {
		vi.useRealTimers();
	});
}

/** For the rest of one test: time moves only by `vi.advanceTimersByTimeAsync`, and 10 ms per `vi.waitFor` check. */
export function startManualClock(): void {
	fakeTimers();
	onTestFinished(() => {
		vi.useRealTimers();
	});
}
