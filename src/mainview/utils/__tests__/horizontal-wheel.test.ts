import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { installHorizontalWheelBridge, resolveHorizontalWheelTarget } from "../horizontal-wheel";
import * as platform from "../platform";

/** happy-dom reports zero for every layout box, so scroll metrics are stubbed. */
function sized(el: HTMLElement, m: { sw?: number; cw?: number; sh?: number; ch?: number }) {
	Object.defineProperty(el, "scrollWidth", { value: m.sw ?? 0, configurable: true });
	Object.defineProperty(el, "clientWidth", { value: m.cw ?? 0, configurable: true });
	Object.defineProperty(el, "scrollHeight", { value: m.sh ?? 0, configurable: true });
	Object.defineProperty(el, "clientHeight", { value: m.ch ?? 0, configurable: true });
	return el;
}

function make(overflowX: string, overflowY: string, m: Parameters<typeof sized>[1]) {
	const el = document.createElement("div");
	el.style.overflowX = overflowX;
	el.style.overflowY = overflowY;
	document.body.appendChild(el);
	return sized(el, m);
}

beforeEach(() => {
	document.body.innerHTML = "";
	sized(document.body, { sw: 100, cw: 100, sh: 100, ch: 100 });
	sized(document.documentElement, { sw: 100, cw: 100, sh: 100, ch: 100 });
});

describe("resolveHorizontalWheelTarget", () => {
	it("hands a vertical delta to a horizontal-only container — the Kanban board", () => {
		// overflow-x-auto + overflow-y-hidden, 572px of columns off-screen.
		const board = make("auto", "hidden", { sw: 2172, cw: 1600, sh: 876, ch: 876 });
		const card = document.createElement("div");
		board.appendChild(sized(card, {}));

		expect(resolveHorizontalWheelTarget(card, 120)).toBe(board);
	});

	it("refuses when an ancestor can scroll vertically — a wide code block inside the diff", () => {
		const diff = make("auto", "auto", { sw: 1001, cw: 1001, sh: 7601, ch: 803 });
		const pre = document.createElement("pre");
		pre.style.overflowX = "auto";
		pre.style.overflowY = "hidden";
		diff.appendChild(sized(pre, { sw: 2616, cw: 860, sh: 39, ch: 39 }));

		// The pre is horizontal-only, but the diff behind it owns the wheel.
		expect(resolveHorizontalWheelTarget(pre, 120)).toBeNull();
	});
});

describe("installHorizontalWheelBridge", () => {
	let teardown: () => void;

	beforeEach(() => {
		// Default the suite to a mouse-only machine; the trackpad cases opt in.
		vi.spyOn(platform, "isMac").mockReturnValue(false);
	});
	afterEach(() => {
		teardown?.();
		vi.restoreAllMocks();
	});

	/** happy-dom's WheelEvent silently drops `ctrlKey`, so it is defined by hand. */
	function wheel(target: Element, init: WheelEventInit & { ctrlKey?: boolean }) {
		const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
		Object.defineProperty(e, "ctrlKey", { value: !!init.ctrlKey, configurable: true });
		target.dispatchEvent(e);
		return e;
	}

	it("scrolls the board sideways by the vertical delta and consumes the event", () => {
		const board = make("auto", "hidden", { sw: 2172, cw: 1600, sh: 876, ch: 876 });
		teardown = installHorizontalWheelBridge();

		const e = wheel(board, { deltaX: 0, deltaY: 120 });

		expect(board.scrollLeft).toBe(120);
		expect(e.defaultPrevented).toBe(true);
	});

	it("never bridges on macOS — a trackpad's vertical swipe also carries deltaX 0", () => {
		vi.spyOn(platform, "isMac").mockReturnValue(true);
		const board = make("auto", "hidden", { sw: 2172, cw: 1600, sh: 876, ch: 876 });
		teardown = installHorizontalWheelBridge();

		const e = wheel(board, { deltaX: 0, deltaY: 120 });

		expect(board.scrollLeft).toBe(0);
		expect(e.defaultPrevented).toBe(false);
	});
});
