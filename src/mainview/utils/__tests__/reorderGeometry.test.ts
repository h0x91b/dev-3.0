import { reorderTargetIndex, type RowSpan } from "../reorderGeometry";

// Four 50px rows on a 60px pitch: 10px gaps, middles at 25, 85, 145, 205.
const rows: RowSpan[] = [0, 60, 120, 180].map((top) => ({ top, height: 50 }));

describe("reorderTargetIndex", () => {
	it("counts the other rows whose middle the preview has passed", () => {
		expect(reorderTargetIndex(rows, 0, 30)).toBe(0);
		expect(reorderTargetIndex(rows, 0, 90)).toBe(1);
		expect(reorderTargetIndex(rows, 0, 500)).toBe(3);
		expect(reorderTargetIndex(rows, 3, -100)).toBe(0);
		expect(reorderTargetIndex(rows, 3, 100)).toBe(2);
	});

	it("never lands above a pinned row", () => {
		expect(reorderTargetIndex(rows, 3, -100, 1)).toBe(1);
	});
});

