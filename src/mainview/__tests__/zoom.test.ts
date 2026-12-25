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

import { applyZoom, getZoom, getEffectiveZoom, bootstrapZoom, DEFAULT_ZOOM, MOBILE_DENSE_FACTOR, MOBILE_ROOMY_FACTOR, setMobileDensity, MAX_ZOOM, ZOOM_CHANGED_EVENT } from "../zoom";

const DESKTOP_SCREEN_WIDTH = 1920;
const MOBILE_SCREEN_WIDTH = 390;

function setScreenWidth(width: number) {
	Object.defineProperty(window.screen, "width", { value: width, configurable: true });
}

describe("zoom", () => {
	beforeEach(() => {
		setScreenWidth(DESKTOP_SCREEN_WIDTH);
		setMobileDensity("dense"); // module state leaks between tests
		storage.clear();
		localStorageMock.getItem.mockClear();
		localStorageMock.setItem.mockClear();
		document.documentElement.style.fontSize = "";
		// Reset to default
		applyZoom(DEFAULT_ZOOM);
	});

	describe("applyZoom", () => {
		it("persists zoom level to localStorage", () => {
			applyZoom(1.2);
			expect(localStorageMock.setItem).toHaveBeenCalledWith("dev3-zoom", "1.2");
		});
	});

	describe("bootstrapZoom", () => {
		it("clamps invalid saved values", () => {
			storage.set("dev3-zoom", "99");
			bootstrapZoom();
			expect(getZoom()).toBe(MAX_ZOOM);
		});
	});

	describe("phone density per screen", () => {
		it("tells the terminal about a density change, so its canvas refits", () => {
			setScreenWidth(MOBILE_SCREEN_WIDTH);
			applyZoom(DEFAULT_ZOOM);
			const handler = vi.fn();
			window.addEventListener(ZOOM_CHANGED_EVENT, handler);
			setMobileDensity("roomy");
			expect(handler).toHaveBeenCalledTimes(1);
			expect((handler.mock.calls[0][0] as CustomEvent).detail).toBe(MOBILE_ROOMY_FACTOR);
			setMobileDensity("roomy"); // same density → nothing to re-scale
			expect(handler).toHaveBeenCalledTimes(1);
			window.removeEventListener(ZOOM_CHANGED_EVENT, handler);
		});
	});

	describe("phone factor", () => {
		it("multiplies on top of the user's zoom without touching the saved value", () => {
			setScreenWidth(MOBILE_SCREEN_WIDTH);
			applyZoom(1.2);
			const expected = Math.round(1.2 * MOBILE_DENSE_FACTOR * 100) / 100;
			expect(getEffectiveZoom()).toBe(expected);
			expect(document.documentElement.style.fontSize).toBe(`${16 * expected}px`);
			expect(getZoom()).toBe(1.2);
			expect(storage.get("dev3-zoom")).toBe("1.2");
		});
	});
});
