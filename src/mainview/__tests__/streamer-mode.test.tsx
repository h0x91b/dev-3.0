import { describe, expect, it, beforeEach, vi } from "vitest";
import { STREAMER_MODE_CHANGED_EVENT, STREAMER_MODE_STORAGE_KEY, initStreamerMode, isStreamerModeOn, setStreamerMode } from "../streamer-mode";

beforeEach(() => {
	localStorage.clear();
	delete document.documentElement.dataset.streamer;
});

describe("streamer mode state", () => {
	it("setStreamerMode(true) persists, sets the html attribute, and fires the change event", () => {
		const listener = vi.fn();
		window.addEventListener(STREAMER_MODE_CHANGED_EVENT, listener);
		setStreamerMode(true);
		window.removeEventListener(STREAMER_MODE_CHANGED_EVENT, listener);

		expect(isStreamerModeOn()).toBe(true);
		expect(localStorage.getItem(STREAMER_MODE_STORAGE_KEY)).toBe("on");
		expect(document.documentElement.dataset.streamer).toBe("on");
		expect(listener).toHaveBeenCalledTimes(1);
	});
});

describe("?streamer= URL parameter (agent QA entry point)", () => {
	function withSearch(search: string, fn: () => void) {
		window.history.replaceState(null, "", search || window.location.pathname);
		try {
			fn();
		} finally {
			window.history.replaceState(null, "", window.location.pathname);
		}
	}

	it("?streamer=on forces the mode on and persists it", () => {
		withSearch("?token=abc&streamer=on", () => {
			initStreamerMode();
			expect(document.documentElement.dataset.streamer).toBe("on");
			expect(localStorage.getItem(STREAMER_MODE_STORAGE_KEY)).toBe("on");
		});
	});

	it("?streamer=off overrides a persisted on", () => {
		localStorage.setItem(STREAMER_MODE_STORAGE_KEY, "on");
		withSearch("?streamer=off", () => {
			initStreamerMode();
			expect(document.documentElement.dataset.streamer).toBeUndefined();
			expect(localStorage.getItem(STREAMER_MODE_STORAGE_KEY)).toBe("off");
		});
	});
});

