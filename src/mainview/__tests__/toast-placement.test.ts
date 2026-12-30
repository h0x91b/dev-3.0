import { describe, expect, it } from "vitest";
import { placeToast, type Obstacle } from "../toast-placement";

const box = (left: number, top: number, width: number, height: number, field = false): Obstacle => ({ left, top, width, height, field });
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
		const controls = [box(1100, 60, 260, 32), box(1050, 200, 330, 90, true), box(1050, 300, 330, 36), box(300, 780, 700, 60)];
		const at = placeToast(size, desktop, controls, home);
		expect(at).toMatchObject({ left: home.left });
		expect(at!.top).toBeLessThan(400);
		for (const control of controls) expect(covers(at!, size, control)).toBe(false);
	});

	it("leaves the right edge for the bottom when that edge is full", () => {
		expect(placeToast(size, desktop, [box(1000, 150, 440, 750)], home)).toEqual({ left: 512, top: 816 });
	});
});
