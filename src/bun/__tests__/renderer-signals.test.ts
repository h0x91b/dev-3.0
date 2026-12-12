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

	it("with dom-ready first, both gates open at once and a heartbeat arms no fallback", () => {
		const signals = createRendererSignals({ paintFallbackMs: 8000 });
		const up = vi.fn();
		const painted = vi.fn();
		signals.onUp(up);
		signals.onPainted(painted);

		signals.domReady();
		signals.heartbeat();
		signals.domReady(); // a reload re-fires dom-ready
		vi.advanceTimersByTime(60_000);

		expect(up).toHaveBeenCalledTimes(1);
		expect(up).toHaveBeenCalledWith("dom-ready");
		expect(painted).toHaveBeenCalledTimes(1);
	});

	it("runs a step registered after its gate opened at once", () => {
		const signals = createRendererSignals();
		signals.domReady();
		const late = vi.fn();
		signals.onPainted(late);
		expect(late).toHaveBeenCalledWith("dom-ready");
	});

	it("drops pending steps and the fallback once disposed (the window closed)", () => {
		const signals = createRendererSignals({ paintFallbackMs: 8000 });
		const painted = vi.fn();
		signals.onPainted(painted);
		signals.heartbeat();
		signals.dispose();

		vi.advanceTimersByTime(60_000);
		signals.domReady();
		expect(painted).not.toHaveBeenCalled();
	});

	it("keeps running the other steps when one throws, and reports the error", () => {
		const onError = vi.fn();
		const signals = createRendererSignals({ onError });
		const after = vi.fn();
		signals.onUp(() => {
			throw new Error("boom");
		});
		signals.onUp(after);

		signals.heartbeat();
		expect(onError).toHaveBeenCalledTimes(1);
		expect(after).toHaveBeenCalledWith("heartbeat");
	});
});
