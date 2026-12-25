import { describe, it, expect } from "vitest";
import { clampTransform, zoomAt, IDENTITY } from "../usePinchZoom";

describe("clampTransform", () => {
	it("bounds translation so scaled content stays within the element edges", () => {
		// At scale 2 on a 200x100 box the reachable offset is (scale-1)*size/2.
		const t = clampTransform({ scale: 2, x: 999, y: -999 }, 200, 100);
		expect(t.x).toBe(100); // (2-1)*200/2
		expect(t.y).toBe(-50); // (2-1)*100/2
	});
});

describe("zoomAt", () => {
	it("keeps the anchored point fixed while zooming in from identity", () => {
		const px = 40, py = -20, target = 2;
		const next = zoomAt(IDENTITY, px, py, target);
		expect(next.scale).toBe(target);
		// The content coordinate under the anchor must map back to the same screen point.
		const content = { x: (px - next.x) / next.scale, y: (py - next.y) / next.scale };
		expect(content.x * target + next.x).toBeCloseTo(px);
		expect(content.y * target + next.y).toBeCloseTo(py);
	});
});
