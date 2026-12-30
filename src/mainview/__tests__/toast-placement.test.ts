import { describe, expect, it } from "vitest";
import { placeToast, type Obstacle } from "../toast-placement";

const box = (left: number, top: number, width: number, height: number, kind: Obstacle["kind"] = "control"): Obstacle => ({ left, top, width, height, kind });
const covers = (at: { left: number; top: number }, size: { width: number; height: number }, o: Obstacle) =>
	at.left < o.left + o.width && at.left + size.width > o.left && at.top < o.top + o.height && at.top + size.height > o.top;

describe("placeToast", () => {
	const size = { width: 416, height: 72 };
	const desktop = { width: 1440, height: 900 };

	const home = { left: 1008, top: 157 };

	it("stays at the top right when nothing there would be covered", () => {
		expect(placeToast(size, desktop, [box(1100, 60, 260, 32), box(300, 780, 700, 60)], home)).toBeNull();
	});

	it("covers neither the comment field nor the buttons of a viewer", () => {
		const controls = [box(1100, 60, 260, 32), box(1050, 200, 330, 90, "field"), box(1050, 300, 330, 36), box(300, 780, 700, 60)];
		const at = placeToast(size, desktop, controls, home);
		expect(at).toEqual({ left: home.left, top: 342 });
		for (const control of controls) expect(covers(at!, size, control)).toBe(false);
	});

	it("leaves the right edge for the bottom when that edge is full", () => {
		expect(placeToast(size, desktop, [box(1000, 150, 440, 750)], home)).toEqual({ left: 512, top: 816 });
	});

	it("goes below a confirmation instead of over its heading, right under the pager", () => {
		const phone = { width: 375, height: 420 };
		const pager = box(255, 105, 82, 32);
		const buttons = box(170, 270, 167, 38);
		const at = (panel: Obstacle) => placeToast({ width: 351, height: 60 }, phone, [panel, pager, buttons], { left: 12, top: 76 });
		expect(at(box(16, 80, 343, 253, "panel"))).toEqual({ left: 12, top: 339 });
		const full = at(box(16, 16, 343, 388, "panel"))!;
		for (const control of [pager, buttons]) expect(covers(full, { width: 351, height: 60 }, control)).toBe(false);
	});
});
