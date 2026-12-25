import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRendererSignals } from "../renderer-signals";

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("createRendererSignals", () => {
	it("is up on the first heartbeat, but has not painted until dom-ready", () => {
		const signals = createRendererSignals({ paintFallbackMs: 8000 });
		const up = vi.fn();
		const painted = vi.fn();
		signals.onUp(up);
		signals.onPainted(painted);

		signals.heartbeat();
		expect(up).toHaveBeenCalledWith("heartbeat");
		expect(painted).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1500);
		signals.domReady();
		expect(painted).toHaveBeenCalledWith("dom-ready");
		expect(up).toHaveBeenCalledTimes(1);
	});

	it("falls back to the heartbeat for the painted steps when dom-ready never arrives", () => {
		const signals = createRendererSignals({ paintFallbackMs: 8000 });
		const painted = vi.fn();
		signals.onPainted(painted);

		signals.heartbeat();
		signals.heartbeat(); // later beats do not restart the wait
		vi.advanceTimersByTime(7999);
		expect(painted).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(painted).toHaveBeenCalledWith("heartbeat-fallback");

		signals.domReady(); // a late dom-ready does not run the steps twice
		expect(painted).toHaveBeenCalledTimes(1);
	});
});
