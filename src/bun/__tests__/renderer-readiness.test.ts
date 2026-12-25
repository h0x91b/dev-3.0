import { describe, expect, it, vi } from "vitest";
import { createRendererReadinessWatchdog } from "../renderer-readiness";
import { hardExit } from "../hard-exit";

/** Deterministic stand-in for setTimeout: nothing fires until `run()`. */
function fakeTimers() {
	const pending = new Map<number, () => void>();
	let nextId = 1;
	let clock = 0;
	return {
		setTimer: (fn: () => void) => {
			const id = nextId++;
			pending.set(id, fn);
			return id;
		},
		clearTimer: (handle: unknown) => {
			pending.delete(handle as number);
		},
		now: () => clock,
		advance: (ms: number) => {
			clock += ms;
		},
		fire: () => {
			for (const fn of [...pending.values()]) fn();
		},
		pendingCount: () => pending.size,
	};
}

function watchdogWith(timeoutMs: number | null) {
	const timers = fakeTimers();
	const onTimeout = vi.fn();
	const onReady = vi.fn();
	const onArmed = vi.fn();
	const watchdog = createRendererReadinessWatchdog({
		timeoutMs,
		onTimeout,
		onReady,
		onArmed,
		setTimer: timers.setTimer,
		clearTimer: timers.clearTimer,
		now: timers.now,
	});
	return { watchdog, timers, onTimeout, onReady, onArmed };
}

describe("renderer readiness watchdog", () => {
	it("arms only once and fires the failure path exactly once when no renderer reports", () => {
		const { watchdog, timers, onTimeout, onArmed } = watchdogWith(1_000);
		watchdog.arm();
		// Extra windows never restart the budget.
		watchdog.arm();
		expect(onArmed).toHaveBeenCalledTimes(1);
		expect(timers.pendingCount()).toBe(1);

		expect(onArmed).toHaveBeenCalledWith(1_000);
		expect(watchdog.state()).toBe("armed");

		timers.fire();

		expect(onTimeout).toHaveBeenCalledTimes(1);
		expect(onTimeout).toHaveBeenCalledWith(1_000);
		expect(watchdog.state()).toBe("failed");

		// A late dom-ready after the failure must not resurrect the launch.
		expect(watchdog.markReady("dom-ready")).toBe(false);
		expect(watchdog.state()).toBe("failed");
	});

	it("disarms on the first dom-ready and reports the elapsed time", () => {
		const { watchdog, timers, onTimeout, onReady } = watchdogWith(1_000);
		watchdog.arm();
		timers.advance(366);

		expect(watchdog.markReady("dom-ready")).toBe(true);
		expect(watchdog.state()).toBe("ready");
		expect(onReady).toHaveBeenCalledWith("dom-ready", 366);
		expect(timers.pendingCount()).toBe(0);

		// Nothing is left to fire, and a second window is not a second chance.
		timers.fire();
		expect(onTimeout).not.toHaveBeenCalled();
		expect(watchdog.markReady("dom-ready")).toBe(false);
	});
});

describe("hardExit", () => {
	function fakeProc(platform: NodeJS.Platform = "win32", withReallyExit = true) {
		return {
			platform,
			exit: vi.fn() as never,
			...(withReallyExit ? { reallyExit: vi.fn() } : {}),
		};
	}

	it("exits through the OS primitive first — electrobun survives reallyExit", async () => {
		const osExit = vi.fn();
		const proc = fakeProc();
		await hardExit(8, { proc, osExit });
		expect(osExit).toHaveBeenCalledWith(8, "win32");
	});
});
