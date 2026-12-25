import { describe, expect, it } from "vitest";
import { computeAnchoredPosition, computeBesidePosition, type RectLike } from "../popoverPosition";

const VIEWPORT = { width: 1000, height: 800 };

function rect(top: number, left: number, width: number, height: number): RectLike {
	return { top, left, width, height, right: left + width, bottom: top + height };
}

describe("computeAnchoredPosition", () => {
	it("never returns a position outside the padded viewport", () => {
		const pos = computeAnchoredPosition(rect(-50, -50, 10, 10), { width: 300, height: 300 }, { viewport: VIEWPORT });
		expect(pos.top).toBeGreaterThanOrEqual(8);
		expect(pos.left).toBeGreaterThanOrEqual(8);
	});
});

function overlaps(a: RectLike, top: number, left: number, size: { width: number; height: number }): boolean {
	return left < a.right && left + size.width > a.left && top < a.bottom && top + size.height > a.top;
}

describe("computeBesidePosition", () => {
	it("never covers the anchor with a popover taller than the viewport", () => {
		// The reported bug: ~45 checks made the card taller than the window, and the
		// old bottom placement was clamped up over its own badge.
		const anchor = rect(700, 100, 60, 20);
		const size = { width: 352, height: 1400 };
		const pos = computeBesidePosition(anchor, size, { viewport: VIEWPORT });
		expect(pos.placement).toBe("right");
		expect(pos.maxHeight).toBe(784);
		expect(pos.top).toBe(8);
		expect(overlaps(anchor, pos.top, pos.left, { width: size.width, height: pos.maxHeight })).toBe(false);
	});
});
