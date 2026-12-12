import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { restoreFullScreen, type FullScreenRestoreResult } from "../fullscreen-restore";

/** A window whose toggle is dropped `drops` times before one finally takes. */
function fakeWindow(drops = 0) {
	let fullscreen = false;
	let dropsLeft = drops;
	return {
		isFullScreen: vi.fn(() => fullscreen),
		setFullScreen: vi.fn((on: boolean) => {
			if (dropsLeft > 0) {
				dropsLeft--;
				return;
			}
			fullscreen = on;
		}),
		exit() {
			fullscreen = false;
		},
	};
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("restoreFullScreen", () => {
	it("enters fullscreen after the delay and reports it once the window is there", () => {
		const win = fakeWindow();
		const results: FullScreenRestoreResult[] = [];
		restoreFullScreen(win, { delayMs: 100, settleMs: 1500, onResult: (r) => results.push(r) });

		vi.advanceTimersByTime(99);
		expect(win.setFullScreen).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(win.setFullScreen).toHaveBeenCalledWith(true);

		vi.advanceTimersByTime(1500);
		expect(results).toEqual([{ restored: true, attempts: 1 }]);
	});

	it("tries again when macOS drops the toggle", () => {
		const win = fakeWindow(2);
		const results: FullScreenRestoreResult[] = [];
		restoreFullScreen(win, { delayMs: 100, settleMs: 1500, onResult: (r) => results.push(r) });

		vi.advanceTimersByTime(100 + 1500 * 3);
		expect(win.setFullScreen).toHaveBeenCalledTimes(3);
		expect(results).toEqual([{ restored: true, attempts: 3 }]);
	});

	it("never toggles a window that is already fullscreen (a second toggle would take it out)", () => {
		const win = fakeWindow();
		win.setFullScreen(true);
		win.setFullScreen.mockClear();
		const onResult = vi.fn();
		restoreFullScreen(win, { onResult });

		vi.advanceTimersByTime(10_000);
		expect(win.setFullScreen).not.toHaveBeenCalled();
		expect(onResult).toHaveBeenCalledWith({ restored: true, attempts: 0 });
	});

	it("stops after the last attempt and says it did not take", () => {
		const win = fakeWindow(Number.POSITIVE_INFINITY);
		const onResult = vi.fn();
		restoreFullScreen(win, { delayMs: 100, settleMs: 1500, maxAttempts: 3, onResult });

		vi.advanceTimersByTime(60_000);
		expect(win.setFullScreen).toHaveBeenCalledTimes(3);
		expect(onResult).toHaveBeenCalledTimes(1);
		expect(onResult).toHaveBeenCalledWith({ restored: false, attempts: 3 });
	});

	it("leaves the window alone once it got there, even if the user leaves fullscreen later", () => {
		const win = fakeWindow();
		restoreFullScreen(win, { delayMs: 100, settleMs: 1500 });
		vi.advanceTimersByTime(1600);
		win.exit();

		vi.advanceTimersByTime(60_000);
		expect(win.setFullScreen).toHaveBeenCalledTimes(1);
	});

	it("does nothing more after it is cancelled (the window closed)", () => {
		const win = fakeWindow(Number.POSITIVE_INFINITY);
		const onResult = vi.fn();
		const cancel = restoreFullScreen(win, { delayMs: 100, settleMs: 1500, onResult });
		vi.advanceTimersByTime(100);
		cancel();

		vi.advanceTimersByTime(60_000);
		expect(win.setFullScreen).toHaveBeenCalledTimes(1);
		expect(onResult).not.toHaveBeenCalled();
	});

	it("reports a native failure instead of throwing into a timer", () => {
		const win = fakeWindow();
		win.setFullScreen.mockImplementation(() => {
			throw new Error("Can't set fullscreen. Window no longer exists");
		});
		const onResult = vi.fn();
		restoreFullScreen(win, { onResult });

		expect(() => vi.advanceTimersByTime(10_000)).not.toThrow();
		expect(onResult).toHaveBeenCalledWith({
			restored: false,
			attempts: 1,
			error: "Error: Can't set fullscreen. Window no longer exists",
		});
	});
});
