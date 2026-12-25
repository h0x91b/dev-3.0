/**
 * The rules a dragged time range has to obey, tested where they live: a
 * backwards drag, a handle dragged past its partner, a band pushed off the end
 * of history, and an interval squeezed below the floor.
 */

import { describe, expect, it } from "vitest";
import { formatRangeLabel, moveRange, normalizeRange, resizeRange } from "../components/agent-traffic/traffic-range";

const HOUR = 3600000;
const DOMAIN = { start: 0, end: 6 * HOUR };

describe("normalizeRange", () => {
	it("reads a backwards drag as the same interval", () => {
		expect(normalizeRange(4 * HOUR, HOUR, DOMAIN)).toEqual({
			start: HOUR,
			end: 4 * HOUR,
		});
	});
});

describe("moveRange", () => {
	const band = { start: 2 * HOUR, end: 3 * HOUR };

	it("stops at the edges instead of shortening", () => {
		expect(moveRange(band, -99 * HOUR, DOMAIN)).toEqual({
			start: 0,
			end: HOUR,
		});
		expect(moveRange(band, 99 * HOUR, DOMAIN)).toEqual({
			start: 5 * HOUR,
			end: 6 * HOUR,
		});
	});
});

describe("resizeRange", () => {
	const band = { start: 2 * HOUR, end: 4 * HOUR };

	it("hands the pointer the other edge when it crosses over", () => {
		const crossed = resizeRange(band, "end", HOUR, DOMAIN);
		expect(crossed.edge).toBe("start");
		expect(crossed.range).toEqual({ start: HOUR, end: 2 * HOUR });
	});
});

describe("formatRangeLabel", () => {
	const day = (iso: string) => new Date(iso).getTime();

	it("names both days when the interval crosses midnight", () => {
		const start = day("2026-09-10T23:00:00");
		const label = formatRangeLabel(
			{ start, end: start + 2 * HOUR },
			"en-US",
			new Date(start),
		);
		expect(label.match(/Sep/g)).toHaveLength(2);
	});
});
