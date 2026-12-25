import { containedPictureBox, normalisedSpot } from "../ReviewMarkerLayer";

describe("review marker geometry", () => {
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
});
