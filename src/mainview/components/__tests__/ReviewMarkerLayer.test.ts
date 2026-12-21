import { MAX_FREEHAND_POINTS, badgeStyle, containedPictureBox, freehandFromStroke, markerFromGesture, normalisedSpot, smoothStrokePath } from "../ReviewMarkerLayer";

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

	it("turns a free-hand stroke into a simplified path with its box, and a stroke that never moved into a point", () => {
		const picture = { width: 800, height: 400 };
		// A straight run of samples keeps only its ends.
		const run = Array.from({ length: 50 }, (_, i) => ({ x: 0.1 + i * 0.01, y: 0.5 }));
		expect(freehandFromStroke(run, picture, 0.008)).toEqual({ kind: "freehand", x: 0.345, y: 0.5, w: 0.49, h: 0, path: [0.1, 0.5, 0.59, 0.5], sw: 0.008 });
		// 3 px of wobble on an 800 px picture is a click.
		expect(freehandFromStroke([{ x: 0.2, y: 0.2 }, { x: 0.203, y: 0.201 }, { x: 0.2, y: 0.2 }], picture)).toEqual({ x: 0.2, y: 0.2 });
		expect(freehandFromStroke([{ x: 0.3, y: 0.3 }], picture)).toEqual({ x: 0.3, y: 0.3 });
	});

	it("caps a long scribble at MAX_FREEHAND_POINTS and keeps it inside the picture", () => {
		const picture = { width: 1000, height: 1000 };
		const scribble = Array.from({ length: 5000 }, (_, i) => ({ x: 0.5 + 0.45 * Math.sin(i * 0.37), y: 0.5 + 0.45 * Math.cos(i * 0.21) }));
		const marker = freehandFromStroke(scribble, picture);
		expect(marker.kind).toBe("freehand");
		expect((marker.path ?? []).length / 2).toBeLessThanOrEqual(MAX_FREEHAND_POINTS);
		expect((marker.path ?? []).every((v) => v >= 0 && v <= 1)).toBe(true);
		const left = (marker.x - (marker.w ?? 0) / 2);
		expect(left).toBeGreaterThanOrEqual(0.04);
	});

	it("smooths a stroke through its midpoints", () => {
		expect(smoothStrokePath([])).toBe("");
		expect(smoothStrokePath([{ x: 1, y: 2 }])).toBe("M1 2l0.01 0");
		expect(smoothStrokePath([{ x: 0, y: 0 }, { x: 10, y: 0 }])).toBe("M0 0L10 0");
		expect(smoothStrokePath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }])).toBe("M0 0Q10 0 10 5L10 10");
	});

	it("centres a stroke's number in its shape and keeps it on the picture", () => {
		const box = { width: 400, height: 200 };
		const ring = Array.from({ length: 48 }, (_, i) => [0.5 + 0.2 * Math.cos((i / 48) * Math.PI * 2), 0.5 + 0.2 * Math.sin((i / 48) * Math.PI * 2)]).flat();
		const centred = badgeStyle({ n: 1, kind: "freehand", x: 0.5, y: 0.5, w: 0.4, h: 0.4, path: ring, color: "magenta" }, box) as Record<string, unknown>;
		expect(centred.left as number).toBeCloseTo(200, 6);
		expect(centred.top as number).toBeCloseTo(100, 6);
		expect(centred.transform).toBe("translate(-50%, -50%)");
		expect(centred["--marker-ink"]).toBe("#f558ed");
		// A loop in the very corner: the badge stops half a badge in from the edge.
		const corner = badgeStyle({ n: 2, kind: "freehand", x: 0.01, y: 0.01, w: 0.02, h: 0.02, path: [0, 0, 0.02, 0, 0.02, 0.02, 0, 0.02] }, box) as Record<string, unknown>;
		expect([corner.left, corner.top]).toEqual([12, 12]);
		// Other kinds keep their places.
		expect(badgeStyle({ n: 3, kind: "box", x: 0.5, y: 0.5, w: 0.2, h: 0.2 }, box)).toEqual({ left: "40%", top: "40%", transform: "translate(-50%, -50%)" });
	});
});
