import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePopover } from "../usePopover";

function Menu({ onOpen, onPick }: { onOpen: () => void; onPick: (item: string) => void }) {
	const { triggerRef, panelRef } = usePopover({ onOpen });
	return (
		<div className="dev3-ui">
			<button ref={triggerRef} type="button">Menu</button>
			<div ref={panelRef} className="popover">
				<button type="button" onClick={() => onPick("one")}>One</button>
				<button type="button" onClick={() => onPick("two")}>Two</button>
			</div>
		</div>
	);
}

const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");

describe("usePopover: the UI kit's popover menu in React (H7)", () => {
	beforeEach(() => {
		Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return document.body; } });
	});
	afterEach(() => {
		if (offsetParent) Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetParent);
	});

	it("opens on the trigger, walks items with the arrows, and closes on a pick", () => {
		const onOpen = vi.fn();
		const onPick = vi.fn();
		render(<Menu onOpen={onOpen} onPick={onPick} />);
		const trigger = screen.getByRole("button", { name: "Menu" });
		const panel = screen.getByRole("button", { name: "One" }).parentElement as HTMLElement;
		expect(trigger.getAttribute("aria-expanded")).toBe("false");

		fireEvent.click(trigger);
		expect(onOpen).toHaveBeenCalledTimes(1);
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		expect(panel.dataset.open).toBe("true");
		expect(document.activeElement).toHaveTextContent("One");
		fireEvent.keyDown(panel, { key: "ArrowDown" });
		expect(document.activeElement).toHaveTextContent("Two");

		fireEvent.click(screen.getByRole("button", { name: "Two" }));
		expect(onPick).toHaveBeenCalledWith("two");
		expect(panel.dataset.open).toBeUndefined();
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
	});

	it("closes on Escape, returns focus to the trigger, and keeps the key from the view's own handlers", () => {
		render(<Menu onOpen={() => {}} onPick={() => {}} />);
		const trigger = screen.getByRole("button", { name: "Menu" });
		const windowEscape = vi.fn();
		window.addEventListener("keydown", windowEscape);
		fireEvent.click(trigger);
		fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
		window.removeEventListener("keydown", windowEscape);
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		expect(document.activeElement).toBe(trigger);
		expect(windowEscape).not.toHaveBeenCalled();
	});

	it("unwires and closes when the component unmounts", () => {
		const { unmount } = render(<Menu onOpen={() => {}} onPick={() => {}} />);
		const panel = screen.getByRole("button", { name: "One" }).parentElement as HTMLElement;
		fireEvent.click(screen.getByRole("button", { name: "Menu" }));
		expect(panel.dataset.open).toBe("true");
		unmount();
		expect(panel.dataset.open).toBeUndefined();
	});
});
