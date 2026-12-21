import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	_resetChatTextScale,
	CHAT_TEXT_SCALE_KEY,
	CHAT_TEXT_SCALE_STEPS,
	canStepChatTextScale,
	chatTextScalePercent,
	chatTextScaleStyle,
	getChatTextScale,
	resetChatTextScale,
	stepChatTextScale,
} from "../chat-text-size";

/** What a reload sees: the module re-reads storage. */
function reload(stored?: string) {
	if (stored === undefined) localStorage.removeItem(CHAT_TEXT_SCALE_KEY);
	else localStorage.setItem(CHAT_TEXT_SCALE_KEY, stored);
	_resetChatTextScale();
}

beforeEach(() => reload());
afterEach(() => vi.restoreAllMocks());

describe("chat text size", () => {
	it("starts at 100% with nothing stored", () => {
		expect(getChatTextScale()).toBe(1);
	});

	it("offers the dev3 artifact's eight steps, 80% to 150%", () => {
		expect(CHAT_TEXT_SCALE_STEPS).toEqual([0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5]);
	});

	it("keeps a chosen size across a reload", () => {
		stepChatTextScale(1);
		stepChatTextScale(1);
		_resetChatTextScale();
		expect(getChatTextScale()).toBe(1.2);
	});

	it.each(["abc", "1.05", "3", "0", "-1", "NaN", "", "  "])("reads a stored %j as 100%", (stored) => {
		reload(stored);
		expect(getChatTextScale()).toBe(1);
	});

	it("stops at 150% going up", () => {
		reload("1.5");
		stepChatTextScale(1);
		expect(localStorage.getItem(CHAT_TEXT_SCALE_KEY)).toBe("1.5");
	});

	it("stops at 80% going down", () => {
		reload("0.8");
		stepChatTextScale(-1);
		expect(getChatTextScale()).toBe(0.8);
	});

	it("says whether a step is possible from the ends", () => {
		expect([canStepChatTextScale(-1, 0.8), canStepChatTextScale(1, 1.5), canStepChatTextScale(1, 0.8)]).toEqual([false, false, true]);
	});

	it("leaves nothing stored after a reset", () => {
		reload("1.3");
		resetChatTextScale();
		expect([getChatTextScale(), localStorage.getItem(CHAT_TEXT_SCALE_KEY)]).toEqual([1, null]);
	});

	it("still changes the size when storage refuses writes", () => {
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("QuotaExceededError");
		});
		stepChatTextScale(-1);
		expect(getChatTextScale()).toBe(0.9);
	});

	it("falls back to 100% when storage cannot be read", () => {
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("SecurityError");
		});
		_resetChatTextScale();
		expect(getChatTextScale()).toBe(1);
	});

	it("follows a change made in another window", () => {
		localStorage.setItem(CHAT_TEXT_SCALE_KEY, "1.4");
		window.dispatchEvent(new StorageEvent("storage", { key: CHAT_TEXT_SCALE_KEY }));
		expect(getChatTextScale()).toBe(1.4);
	});

	it("sets no style at 100%, so the chat renders exactly as before", () => {
		expect(chatTextScaleStyle(1)).toBeUndefined();
	});

	it("sets the scale property away from 100%", () => {
		expect(chatTextScaleStyle(1.3)).toEqual({ "--dev3-text-scale": "1.3" });
	});

	it("reads out whole percents", () => {
		expect([chatTextScalePercent(0.8), chatTextScalePercent(1.1), chatTextScalePercent(1.5)]).toEqual(["80%", "110%", "150%"]);
	});
});
