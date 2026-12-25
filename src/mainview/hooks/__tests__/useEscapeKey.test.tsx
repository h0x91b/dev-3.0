import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEscapeKey } from "../useEscapeKey";

/** Dispatch a cancelable, bubbling Escape (or other key) from a node. */
function pressKey(key: string, from: EventTarget = window): KeyboardEvent {
	const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
	from.dispatchEvent(event);
	return event;
}

describe("useEscapeKey", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("calls preventDefault so Escape never reaches native fullscreen exit", () => {
		renderHook(() => useEscapeKey(() => {}));
		const event = pressKey("Escape");
		expect(event.defaultPrevented).toBe(true);
	});

	it("stops propagation so other window listeners do not also fire", () => {
		const onEscape = vi.fn();
		const other = vi.fn();
		// A bubble-phase window listener stands in for App's global back-nav handler.
		window.addEventListener("keydown", other);
		renderHook(() => useEscapeKey(onEscape));

		// Dispatch from a child node so the hook's capture listener fires first.
		const child = document.createElement("div");
		document.body.appendChild(child);
		pressKey("Escape", child);
		child.remove();

		window.removeEventListener("keydown", other);
		expect(onEscape).toHaveBeenCalledTimes(1);
		expect(other).not.toHaveBeenCalled();
	});
});
