import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OVERLAY_REGION_END, OVERLAY_REGION_START, withInlinedOverlay } from "../../../shared/ui-kit/artifact-shell";
import { createOverlayKit } from "../../../shared/ui-kit/overlay.js";

const root = resolve(import.meta.dirname, "../../../..");
const appSource = readFileSync(resolve(root, "src/assets/artifact-template/app.js"), "utf8");
const overlaySource = readFileSync(resolve(root, "src/shared/ui-kit/overlay.js"), "utf8");

describe("the UI kit's overlay module in the artifact starter (H7)", () => {
	it("ships in app.js exactly as src/shared/ui-kit/overlay.js says: run `bun scripts/build-artifact-shell.ts` after editing it", () => {
		expect(appSource).toContain(OVERLAY_REGION_START);
		expect(appSource).toContain(OVERLAY_REGION_END);
		expect(withInlinedOverlay(appSource, overlaySource)).toBe(appSource);
	});

	it("refuses an app.js without the region instead of appending to it", () => {
		expect(() => withInlinedOverlay("(function(){})();", overlaySource)).toThrow(/no <dev3-ui-kit:overlay> region/);
	});
});

describe("bindPopover, as the app's React wrapper uses it", () => {
	afterEach(() => document.body.replaceChildren());

	it("wires a trigger without data attributes and unwires it all when its signal aborts", () => {
		document.body.innerHTML = '<button id="t">Model</button><div id="p"><button id="a">A</button></div>';
		const trigger = document.getElementById("t") as HTMLButtonElement;
		const panel = document.getElementById("p") as HTMLDivElement;
		const kit = createOverlayKit(window);
		const controller = new AbortController();
		kit.bindPopover(trigger, panel, controller.signal);
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		trigger.click();
		expect(panel.dataset.open).toBe("true");
		controller.abort();
		expect(panel.dataset.open).toBeUndefined();
		trigger.click();
		expect(panel.dataset.open).toBeUndefined();
	});

	it("opens clear of the box data-popover-edge names and lines up with the trigger's end under data-popover-align (review 2707 W1)", () => {
		document.body.innerHTML = '<div id="card"><button id="t" data-popover-edge="#card" data-popover-align="end">Usage</button></div><div id="p"><button>A</button></div>';
		const rect = (left: number, top: number, width: number, height: number) => () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
		const card = document.getElementById("card") as HTMLDivElement;
		const trigger = document.getElementById("t") as HTMLButtonElement;
		const panel = document.getElementById("p") as HTMLDivElement;
		// A composer card at the window's bottom, its trigger in the card's last row.
		card.getBoundingClientRect = rect(300, 600, 800, 120);
		trigger.getBoundingClientRect = rect(900, 680, 150, 32);
		panel.getBoundingClientRect = rect(0, 0, 320, 200);
		Object.defineProperty(window, "innerHeight", { configurable: true, value: 740 });
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 1400 });
		const kit = createOverlayKit(window);
		const controller = new AbortController();
		kit.bindPopover(trigger, panel, controller.signal);
		trigger.click();
		// Above the whole card, not just above the trigger, so the draft stays in view.
		expect(panel.style.top).toBe(`${600 - 8 - 200}px`);
		expect(panel.dataset.placement).toBe("top");
		// Right edges line up with the trigger's.
		expect(panel.style.left).toBe(`${900 + 150 - 320}px`);
		controller.abort();
	});

	it("keeps a tall panel where the user scrolled it, and moves with its trigger only", async () => {
		document.body.innerHTML = '<div id="page"><button id="t">Model</button></div><div id="p"><button>A</button></div>';
		const trigger = document.getElementById("t") as HTMLButtonElement;
		const panel = document.getElementById("p") as HTMLDivElement;
		// As browsers do: with no height cap there is nothing to scroll, and the position is lost.
		let scrolled = 0;
		Object.defineProperty(panel, "scrollTop", { get: () => (panel.style.maxHeight ? scrolled : (scrolled = 0)), set: (value: number) => { scrolled = value; } });
		const placed = vi.spyOn(trigger, "getBoundingClientRect");
		const frame = () => new Promise((done) => requestAnimationFrame(() => done(null)));
		const kit = createOverlayKit(window);
		const controller = new AbortController();
		kit.bindPopover(trigger, panel, controller.signal);
		trigger.click();
		panel.scrollTop = 60;
		placed.mockClear();
		panel.dispatchEvent(new Event("scroll"));
		await frame();
		expect(placed).not.toHaveBeenCalled();
		document.getElementById("page")?.dispatchEvent(new Event("scroll"));
		await frame();
		expect(placed).toHaveBeenCalled();
		expect(panel.scrollTop).toBe(60);
		controller.abort();
	});

	it("opens on a roving group's tabbable member, never on a row the group took out of the tab order (review 2719 B2)", () => {
		document.body.innerHTML = '<button id="t">Model</button><div id="p"><div role="radiogroup"><button role="radio" tabindex="-1">A</button><button role="radio" tabindex="-1">B</button><button id="c" role="radio" tabindex="0">C</button></div><a href="#x" tabindex="-1">X</a><button>More</button></div>';
		const trigger = document.getElementById("t") as HTMLButtonElement;
		const panel = document.getElementById("p") as HTMLDivElement;
		const controller = new AbortController();
		createOverlayKit(window).bindPopover(trigger, panel, controller.signal);
		trigger.click();
		expect(panel.dataset.open).toBe("true");
		expect(document.activeElement).toBe(document.getElementById("c"));
		controller.abort();
	});

	it("still opens, against the trigger, when data-popover-edge holds a selector that does not parse (review 2707 nit 3)", () => {
		document.body.innerHTML = '<button id="t" data-popover-edge="[data-card">Usage</button><div id="p"><button>A</button></div>';
		const trigger = document.getElementById("t") as HTMLButtonElement;
		const panel = document.getElementById("p") as HTMLDivElement;
		const controller = new AbortController();
		createOverlayKit(window).bindPopover(trigger, panel, controller.signal);
		trigger.click();
		expect(panel.dataset.open).toBe("true");
		controller.abort();
	});
});
