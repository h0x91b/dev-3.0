import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { initAutoFullscreen, isFullscreenActive, toggleFullscreen, setDesktopAutoFullscreen, __resetFullscreenForTests } from "../fullscreen";

let fullscreenElement: Element | null = null;
let requestFullscreen: ReturnType<typeof vi.fn>;
let exitFullscreen: ReturnType<typeof vi.fn>;

beforeEach(() => {
	__resetFullscreenForTests();
	fullscreenElement = null;

	// happy-dom has no Fullscreen API — emulate the parts the module touches.
	Object.defineProperty(document, "fullscreenElement", {
		configurable: true,
		get: () => fullscreenElement,
	});
	requestFullscreen = vi.fn(async () => {
		fullscreenElement = document.documentElement;
		document.dispatchEvent(new Event("fullscreenchange"));
	});
	exitFullscreen = vi.fn(async () => {
		fullscreenElement = null;
		document.dispatchEvent(new Event("fullscreenchange"));
	});
	Object.defineProperty(document.documentElement, "requestFullscreen", {
		configurable: true,
		value: requestFullscreen,
	});
	Object.defineProperty(document, "exitFullscreen", {
		configurable: true,
		value: exitFullscreen,
	});
});

afterEach(() => {
	__resetFullscreenForTests();
});

function tap(): void {
	document.dispatchEvent(new Event("click"));
}

describe("auto fullscreen on first tap (mobile)", () => {
	it("requests fullscreen on the first tap after load", () => {
		initAutoFullscreen({ mobile: true });
		tap();
		expect(requestFullscreen).toHaveBeenCalledOnce();
	});

	it("is one-shot: later taps never re-request", () => {
		initAutoFullscreen({ mobile: true });
		tap();
		tap();
		tap();
		expect(requestFullscreen).toHaveBeenCalledOnce();
	});
});

describe("auto fullscreen on first click (desktop remote)", () => {
	it("stays windowed after the user leaves fullscreen, until the setting is switched back on", async () => {
		initAutoFullscreen({ mobile: false, desktop: true });
		tap();
		expect(isFullscreenActive()).toBe(true);
		await toggleFullscreen(); // View → Toggle Full Screen, or Esc
		expect(isFullscreenActive()).toBe(false);

		tap();
		tap();
		expect(requestFullscreen).toHaveBeenCalledOnce();

		setDesktopAutoFullscreen(false);
		setDesktopAutoFullscreen(true);
		tap();
		expect(requestFullscreen).toHaveBeenCalledTimes(2);
	});
});

