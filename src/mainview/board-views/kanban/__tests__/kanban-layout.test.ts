import { describe, expect, it } from "vitest";
import {
	DEFAULT_COLUMN_WIDTH,
	MAX_COLUMN_WIDTH,
	MIN_COLUMN_WIDTH,
	clampColumnWidth,
	effectiveColumnWidth,
	hasCustomWidths,
	readKanbanLayout,
	withColumnWidth,
	withDefaultColumnWidth,
	withoutCustomColumnWidths,
} from "../kanban-layout";

describe("kanban-layout", () => {
	it("clamps widths to readable column bounds", () => {
		expect(clampColumnWidth(50)).toBe(MIN_COLUMN_WIDTH);
		expect(clampColumnWidth(1200)).toBe(MAX_COLUMN_WIDTH);
		expect(clampColumnWidth(349.6)).toBe(350);
	});

	it("drops corrupt persisted values without losing valid column widths", () => {
		const layout = readKanbanLayout({
			defaultWidth: "wide",
			columnWidths: {
				todo: 360,
				bad: -10,
				nan: Number.NaN,
				sameAsDefault: DEFAULT_COLUMN_WIDTH,
				huge: 9999,
			},
		});
		expect(layout).toEqual({
			columnWidths: { todo: 360, huge: MAX_COLUMN_WIDTH },
		});
	});

	it("stores per-column overrides and clears them when reset or equal to the base width", () => {
		const widened = withColumnWidth({}, "todo", 420);
		expect(effectiveColumnWidth(widened, "todo")).toBe(420);
		expect(effectiveColumnWidth(widened, "in-progress")).toBe(DEFAULT_COLUMN_WIDTH);
		expect(hasCustomWidths(widened)).toBe(true);

		expect(withColumnWidth(widened, "todo", null)).toEqual({});
		expect(withColumnWidth(widened, "todo", DEFAULT_COLUMN_WIDTH)).toEqual({});
	});

	it("updates base column width while preserving distinct per-column overrides and resetting cleanly", () => {
		const withOverride = withColumnWidth({}, "todo", 384);
		const wide = withDefaultColumnWidth(withOverride, 384);
		expect(wide).toEqual({ defaultWidth: 384 });
		expect(effectiveColumnWidth(wide, "in-progress")).toBe(384);

		expect(withoutCustomColumnWidths()).toEqual({});
	});
});
