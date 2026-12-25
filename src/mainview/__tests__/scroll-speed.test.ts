import { describe, it, expect, beforeEach, vi } from "vitest";

// Mock localStorage
const storage = new Map<string, string>();
const localStorageMock = {
	getItem: vi.fn((key: string) => storage.get(key) ?? null),
	setItem: vi.fn((key: string, value: string) => storage.set(key, value)),
	removeItem: vi.fn((key: string) => storage.delete(key)),
	clear: vi.fn(() => storage.clear()),
	get length() { return storage.size; },
	key: vi.fn(() => null),
};
Object.defineProperty(globalThis, "localStorage", { value: localStorageMock, writable: true });

import { applyScrollSpeed, getScrollSpeed, bootstrapScrollSpeed, DEFAULT_SCROLL_SPEED, MAX_SCROLL_SPEED } from "../scroll-speed";

const KEY = "dev3-terminal-scroll-speed";

describe("scroll-speed", () => {
	beforeEach(() => {
		storage.clear();
		localStorageMock.getItem.mockClear();
		localStorageMock.setItem.mockClear();
		applyScrollSpeed(DEFAULT_SCROLL_SPEED);
		localStorageMock.setItem.mockClear();
	});

	describe("applyScrollSpeed", () => {
		it("persists to localStorage", () => {
			applyScrollSpeed(1.5);
			expect(localStorageMock.setItem).toHaveBeenCalledWith(KEY, "1.5");
		});
	});

	describe("bootstrapScrollSpeed", () => {
		it("clamps invalid saved values", () => {
			storage.set(KEY, "999");
			bootstrapScrollSpeed();
			expect(getScrollSpeed()).toBe(MAX_SCROLL_SPEED);
		});
	});
});
