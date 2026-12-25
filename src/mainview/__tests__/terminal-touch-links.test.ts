import { describe, expect, it, vi } from "vitest";
import { createTapTracker, installTouchLinkTap, osc8TouchLink, type TouchLink } from "../terminal-touch-links";

function touches(...points: Array<[number, number]>): TouchList {
	return points.map(([clientX, clientY]) => ({ clientX, clientY })) as unknown as TouchList;
}

function touchEvent(type: string, now: Array<[number, number]>, changed: Array<[number, number]>): Event {
	const event = new Event(type, { bubbles: true, cancelable: true });
	Object.defineProperty(event, "touches", { value: touches(...now) });
	Object.defineProperty(event, "changedTouches", { value: touches(...changed) });
	return event;
}

describe("createTapTracker", () => {
	it("never calls a scroll a tap, even when the finger returns to the start", () => {
		const tap = createTapTracker();
		tap.start(touches([100, 100]));
		tap.move(touches([100, 140]));
		tap.move(touches([100, 101]));
		expect(tap.end(touches(), touches([100, 100]))).toBeNull();
	});
});

describe("osc8TouchLink", () => {
	const open = () => {};

	it("refuses every destination the click path refuses", () => {
		expect(osc8TouchLink("javascript:alert(1)", open)).toBeUndefined();
		expect(osc8TouchLink("https://ok.dev\n@evil.example", open)).toBeUndefined();
		expect(osc8TouchLink("file://server/share/x", open)).toBeUndefined();
		expect(osc8TouchLink("vscode://file/x", open)).toBeUndefined();
	});
});

describe("installTouchLinkTap", () => {
	function setup(hasLink: boolean) {
		const container = document.createElement("div");
		const canvas = document.createElement("canvas");
		container.appendChild(canvas);
		document.body.appendChild(container);
		const onLink = vi.fn();
		const canvasTouchEnd = vi.fn();
		canvas.addEventListener("touchend", canvasTouchEnd);
		const target: TouchLink = { kind: "web", target: "https://example.com/", open: vi.fn() };
		const handle = installTouchLinkTap({
			container,
			sources: [() => (hasLink ? target : undefined)],
			cellAt: () => ({ y: 0, x: 0 }),
			onLink,
		});
		const tapAt = (end: [number, number]) => {
			canvas.dispatchEvent(touchEvent("touchstart", [[10, 10]], [[10, 10]]));
			const ended = touchEvent("touchend", [], [end]);
			canvas.dispatchEvent(ended);
			return ended;
		};
		return { handle, onLink, canvasTouchEnd, target, tapAt };
	}

	it("claims a tap on a link: sheet opens, ghostty and the mouse translation never see it", () => {
		const { onLink, canvasTouchEnd, target, tapAt, handle } = setup(true);
		const ended = tapAt([11, 11]);
		expect(onLink).toHaveBeenCalledWith(target);
		expect(target.open).not.toHaveBeenCalled();
		expect(ended.defaultPrevented).toBe(true);
		expect(canvasTouchEnd).not.toHaveBeenCalled();
		handle.dispose();
	});

	it("never opens the sheet at the end of a drag over a link", () => {
		const { onLink, canvasTouchEnd, tapAt, handle } = setup(true);
		tapAt([10, 60]);
		expect(onLink).not.toHaveBeenCalled();
		expect(canvasTouchEnd).toHaveBeenCalledTimes(1);
		handle.dispose();
	});
});
