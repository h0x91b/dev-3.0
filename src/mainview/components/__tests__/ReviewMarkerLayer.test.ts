import { containedPictureBox, markerFromGesture, normalisedSpot } from "../ReviewMarkerLayer";

describe("review marker geometry", () => {
	it("finds the picture inside a letterboxed element, pillarboxed or not", () => {
		// 16:9 clip in a square element: bars above and below.
		expect(containedPictureBox({ left: 10, top: 20, width: 400, height: 400 }, { w: 1920, h: 1080 })).toEqual({ left: 10, top: 107.5, width: 400, height: 225 });
		// Portrait clip in a wide element: bars left and right.
		expect(containedPictureBox({ left: 0, top: 0, width: 800, height: 400 }, { w: 1080, h: 1920 })).toEqual({ left: 287.5, top: 0, width: 225, height: 400 });
		// No metadata yet: the element is the best guess.
		expect(containedPictureBox({ left: 1, top: 2, width: 3, height: 4 }, null)).toEqual({ left: 1, top: 2, width: 3, height: 4 });
	});

	it("puts a spot on the same pixel of the frame at any size", () => {
		const natural = { w: 1920, h: 1080 };
		const pixel = { x: 480, y: 270 };
		for (const element of [{ left: 0, top: 0, width: 640, height: 360 }, { left: 50, top: 0, width: 1600, height: 1600 }, { left: 0, top: 0, width: 300, height: 900 }]) {
			const picture = containedPictureBox(element, natural);
			const scale = picture.width / natural.w;
			const spot = normalisedSpot(picture, picture.left + pixel.x * scale, picture.top + pixel.y * scale);
			expect(spot).toEqual({ x: 0.25, y: 0.25 });
		}
	});

	it("ignores a click in the letterbox bars", () => {
		const picture = containedPictureBox({ left: 0, top: 0, width: 400, height: 400 }, { w: 1920, h: 1080 });
		expect(normalisedSpot(picture, 200, 50)).toBeNull();
		expect(normalisedSpot(picture, 200, 200)).toEqual({ x: 0.5, y: 0.5 });
	});

	it("turns a gesture into the tool's marker, and a drag shorter than a few pixels into a point", () => {
		const picture = { width: 800, height: 400 };
		const start = { x: 0.25, y: 0.5 };
		expect(markerFromGesture("point", start, { x: 0.75, y: 0.25 }, picture)).toEqual({ x: 0.25, y: 0.5 });
		expect(markerFromGesture("box", start, { x: 0.75, y: 0.25 }, picture)).toEqual({ kind: "box", x: 0.5, y: 0.375, w: 0.5, h: 0.25 });
		expect(markerFromGesture("arrow", start, { x: 0.75, y: 0.25 }, picture)).toEqual({ kind: "arrow", x: 0.75, y: 0.25, fx: 0.25, fy: 0.5 });
		// 4 px of travel on an 800 px picture is a click.
		expect(markerFromGesture("box", start, { x: 0.255, y: 0.5 }, picture)).toEqual({ x: 0.25, y: 0.5 });
		expect(markerFromGesture("arrow", start, { x: 0.255, y: 0.5 }, picture)).toEqual({ x: 0.25, y: 0.5 });
	});

	it("drags an ellipse like a box, and Shift keeps a box square and an ellipse round in the picture's pixels", () => {
		const picture = { width: 800, height: 400 };
		const start = { x: 0.25, y: 0.5 };
		expect(markerFromGesture("ellipse", start, { x: 0.75, y: 0.25 }, picture)).toEqual({ kind: "ellipse", x: 0.5, y: 0.375, w: 0.5, h: 0.25 });
		// 400 × 100 px of travel becomes a 200 px circle: it stops at the picture's top edge.
		const circle = markerFromGesture("ellipse", start, { x: 0.75, y: 0.25 }, picture, true);
		expect(circle).toEqual({ kind: "ellipse", x: 0.375, y: 0.25, w: 0.25, h: 0.5 });
		expect((circle.w ?? 0) * picture.width).toBe((circle.h ?? 0) * picture.height);
		// The longer travel sets the side: 80 × 160 px becomes a 160 px square.
		const square = markerFromGesture("box", { x: 0.1, y: 0.1 }, { x: 0.2, y: 0.5 }, picture, true);
		expect(square).toEqual({ kind: "box", x: 0.2, y: 0.3, w: 0.2, h: 0.4 });
		// Shift does not change a point or an arrow.
		expect(markerFromGesture("arrow", start, { x: 0.75, y: 0.25 }, picture, true)).toEqual({ kind: "arrow", x: 0.75, y: 0.25, fx: 0.25, fy: 0.5 });
	});

	it("falls back to a point when Shift squeezes a drag from the edge to nothing", () => {
		const picture = { width: 800, height: 400 };
		// From the bottom or the right edge, the room past it is zero: the square would have no size at all.
		expect(markerFromGesture("box", { x: 0.5, y: 1 }, { x: 0.75, y: 1 }, picture, true)).toEqual({ x: 0.5, y: 1 });
		expect(markerFromGesture("ellipse", { x: 1, y: 0.5 }, { x: 1, y: 0.1 }, picture, true)).toEqual({ x: 1, y: 0.5 });
	});
});
