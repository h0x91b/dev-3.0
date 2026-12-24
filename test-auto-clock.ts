import { afterEach, beforeEach, onTestFinished, vi } from "vitest";
import { clockHeld, fileWorkDone } from "./test-wait-for";

function fakeTimers(): void {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
}

const realSetTimeout = globalThis.setTimeout;
let running = 0;

async function jumpToEachTimer(): Promise<void> {
	const mine = ++running;
	const clock = globalThis.setTimeout;
	// A test that installs its own fake timers, or real ones, steps time itself from there on.
	const stopped = () => mine !== running || globalThis.setTimeout !== clock;
	while (!stopped()) {
		await fileWorkDone();
		if (stopped()) return;
		if (clockHeld()) continue;
		if (vi.getTimerCount() > 0) vi.advanceTimersToNextTimer();
		else await new Promise<void>((resolve) => realSetTimeout(resolve, 1));
	}
}

/**
 * Fake timers that jump to the next due timer by themselves, for tests whose code really waits
 * (a pause before Enter, a poll for a pane). Order and delays between timers stay as in production;
 * only the wall time goes. Time stands still while a file call is pending, so a "nothing happened"
 * check still sees what that call leads to. It does not wait for processes or sockets: such tests
 * take `startManualClock()` and step it.
 */
function install(): void {
	fakeTimers();
	void jumpToEachTimer();
}

/** For every test of a `describe`. */
export function useAutoClock(): void {
	beforeEach(install);
	afterEach(() => {
		running++;
		vi.useRealTimers();
	});
}

/** For the rest of one test. */
export function startAutoClock(): void {
	install();
	onTestFinished(() => {
		running++;
		vi.useRealTimers();
	});
}

/** For the rest of one test: time moves only by `vi.advanceTimersByTimeAsync`, and 10 ms per `vi.waitFor` check. */
export function startManualClock(): void {
	running++;
	fakeTimers();
	onTestFinished(() => {
		running++;
		vi.useRealTimers();
	});
}
