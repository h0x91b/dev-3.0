import { describe, expect, it } from "vitest";
import { placeToast, type Obstacle } from "../toast-placement";

const box = (left: number, top: number, width: number, height: number, field = false): Obstacle => ({ left, top, width, height, field });
const covers = (at: { left: number; top: number }, size: { width: number; height: number }, o: Obstacle) =>
	at.left < o.left + o.width && at.left + size.width > o.left && at.top < o.top + o.height && at.top + size.height > o.top;

describe("placeToast", () => {
	const size = { width: 416, height: 72 };
	const desktop = { width: 1440, height: 900 };

	it("sits bottom centre when nothing is there", () => {
		expect(placeToast(size, desktop, [])).toEqual({ left: 512, top: 816 });
	});

	it("covers neither the comment field nor the buttons of a viewer", () => {
		const controls = [box(1100, 60, 260, 32), box(1050, 300, 330, 90, true), box(1050, 400, 330, 36), box(300, 780, 700, 60)];
		const at = placeToast(size, desktop, controls);
		for (const control of controls) expect(covers(at, size, control)).toBe(false);
	});

	it("finds the gap between controls on a phone", () => {
		const phone = { width: 390, height: 844 };
		const narrow = { width: 358, height: 90 };
		const controls = [box(0, 0, 390, 60), box(16, 500, 358, 120, true), box(16, 640, 358, 190)];
		const at = placeToast(narrow, phone, controls);
		for (const control of controls) expect(covers(at, narrow, control)).toBe(false);
	});

	it("stays where it is while that spot is free, and leaves once it is not", () => {
		const current = { left: 100, top: 100 };
		expect(placeToast(size, desktop, [box(900, 700, 50, 50)], current)).toBe(current);
		expect(placeToast(size, desktop, [box(120, 110, 50, 20)], current)).not.toEqual(current);
	});

	it("covers a button rather than a text field when there is no free spot", () => {
		const at = placeToast(size, { width: 416, height: 160 }, [box(0, 0, 416, 80), box(0, 80, 416, 80, true)]);
		expect(at.top).toBeLessThan(10);
	});
});
