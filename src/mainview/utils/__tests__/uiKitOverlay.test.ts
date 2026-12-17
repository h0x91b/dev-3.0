import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
});
