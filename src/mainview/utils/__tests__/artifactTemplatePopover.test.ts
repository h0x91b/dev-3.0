import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/** Pins the starter's popover behaviour, so moving it into the shared ui-kit cannot change it (H7). */
const appSource = readFileSync(resolve(import.meta.dirname, "../../../assets/artifact-template/app.js"), "utf8");

type PopoverHandle = { open(): void; close(): void; toggle(): void; readonly isOpen: boolean };
const shell = () => (window as typeof window & { dev3Artifact: { popover(panel: string | HTMLElement, anchor?: HTMLElement): PopoverHandle } }).dev3Artifact;

function rect(top: number, left: number, width: number, height: number): DOMRect {
	return { top, left, width, height, bottom: top + height, right: left + width, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

const menu = (id: string) =>
	`<div class="popover-anchor"><button id="${id}-trigger" data-popover-trigger="${id}">Menu</button><div id="${id}"><button id="${id}-a">A</button><button id="${id}-b">B</button><button id="${id}-keep" data-popover-keep-open>Keep</button></div></div>`;

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const key = (target: EventTarget, name: string) => target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));

describe("artifact starter popovers", () => {
	const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");

	beforeEach(() => {
		// happy-dom lays nothing out; a visible item is one with a parent here.
		Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return this.parentElement; } });
	});

	afterEach(() => {
		if (offsetParent) Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetParent);
		document.body.replaceChildren();
		delete (window as typeof window & { dev3Artifact?: unknown }).dev3Artifact;
	});

	function load(markup: string) {
		document.body.innerHTML = `<div id="toast"></div>${markup}`;
		window.eval(appSource);
	}

	it("wires a declarative trigger, opens on click with focus on the first item, and places the panel fixed under it", () => {
		load(menu("m"));
		const trigger = byId("m-trigger");
		const panel = byId("m");
		expect(trigger.getAttribute("aria-haspopup")).toBe("true");
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		expect(panel.classList.contains("popover")).toBe(true);
		expect(panel.getAttribute("tabindex")).toBe("-1");
		trigger.getBoundingClientRect = () => rect(100, 40, 80, 30);
		trigger.click();
		expect(panel.dataset.open).toBe("true");
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		expect(document.activeElement).toBe(byId("m-a"));
		expect(panel.style.position).toBe("fixed");
		expect(panel.style.top).toBe("136px");
		expect(panel.style.left).toBe("40px");
		expect(panel.dataset.placement).toBe("bottom");
		trigger.click();
		expect(panel.dataset.open).toBeUndefined();
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
	});

	it("moves focus with the arrow keys, wrapping, and closes on Escape with focus back on the trigger", () => {
		load(menu("m"));
		byId("m-trigger").click();
		const panel = byId("m");
		key(panel, "ArrowDown");
		expect(document.activeElement).toBe(byId("m-b"));
		key(panel, "ArrowUp");
		key(panel, "ArrowUp");
		expect(document.activeElement).toBe(byId("m-keep"));
		key(document, "Escape");
		expect(panel.dataset.open).toBeUndefined();
		expect(document.activeElement).toBe(byId("m-trigger"));
	});

	it("closes on an item it was opened for, unless the item asks to keep it open", () => {
		load(menu("m"));
		byId("m-trigger").click();
		byId("m-keep").click();
		expect(byId("m").dataset.open).toBe("true");
		byId("m-a").click();
		expect(byId("m").dataset.open).toBeUndefined();
	});

	it("closes on a press outside without stealing focus back, and one open menu closes the other", () => {
		load(`${menu("m")}${menu("n")}<button id="elsewhere">x</button>`);
		byId("m-trigger").click();
		byId("n-trigger").click();
		expect(byId("m").dataset.open).toBeUndefined();
		expect(byId("n").dataset.open).toBe("true");
		byId("elsewhere").focus();
		byId("elsewhere").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		expect(byId("n").dataset.open).toBeUndefined();
		expect(document.activeElement).toBe(byId("elsewhere"));
	});

	it("closes when focus leaves the panel and its trigger, as Tab out of a select does (review 2654 S5)", () => {
		load(`${menu("m")}<button id="elsewhere">x</button>`);
		const panel = byId("m");
		byId("m-trigger").click();
		const leave = (to: HTMLElement | null) => document.activeElement?.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: to }));
		leave(byId("m-b"));
		expect(panel.dataset.open).toBe("true");
		leave(byId("m-trigger"));
		expect(panel.dataset.open).toBe("true");
		leave(null);
		expect(panel.dataset.open).toBe("true");
		leave(byId("elsewhere"));
		expect(panel.dataset.open).toBeUndefined();
		expect(byId("m-trigger").getAttribute("aria-expanded")).toBe("false");

		// Shift+Tab from the panel lands on the trigger; one more leaves through it (delta review W1).
		byId("m-trigger").click();
		byId("m-trigger").focus();
		leave(byId("m-a"));
		expect(panel.dataset.open).toBe("true");
		leave(byId("elsewhere"));
		expect(panel.dataset.open).toBeUndefined();
	});

	it("flips above the trigger when there is more room there", () => {
		load(menu("m"));
		const trigger = byId("m-trigger");
		const panel = byId("m");
		trigger.getBoundingClientRect = () => rect(window.innerHeight - 40, 10, 80, 30);
		panel.getBoundingClientRect = () => rect(0, 0, 120, 200);
		trigger.click();
		expect(panel.dataset.placement).toBe("top");
		expect(panel.style.top).toBe(`${Math.round(window.innerHeight - 40 - 6 - 200)}px`);
	});

	it("registers a panel built by report code through dev3Artifact.popover()", () => {
		load('<button id="anchor">Export</button><div id="built"><button id="built-a">CSV</button></div>');
		const handle = shell().popover(byId("built"), byId("anchor"));
		expect(handle.isOpen).toBe(false);
		handle.open();
		expect(handle.isOpen).toBe(true);
		expect(byId("built").classList.contains("popover")).toBe(true);
		expect(byId("anchor").getAttribute("aria-expanded")).toBe("true");
		byId("built-a").click();
		expect(handle.isOpen).toBe(false);
		handle.toggle();
		expect(handle.isOpen).toBe(true);
		handle.close();
		expect(handle.isOpen).toBe(false);
		expect(shell().popover("missing").isOpen).toBe(false);
	});
});
