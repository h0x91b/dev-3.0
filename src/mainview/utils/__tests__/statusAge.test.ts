import { describe, it, expect } from "vitest";
import { ageParts, freshness } from "../statusAge";

const NOW = new Date("2026-06-15T12:00:00.000Z").getTime();
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("ageParts", () => {
	it("clamps future timestamps to 0s", () => {
		expect(ageParts(ago(-5 * SEC), NOW)).toEqual({ value: 0, unit: "s" });
	});
});

describe("freshness", () => {
	it("splits elapsed time into live / recent / today / stale at 15m, 2h and 24h", () => {
		expect(freshness(ago(0), NOW)).toBe("live");
		expect(freshness(ago(15 * MIN - SEC), NOW)).toBe("live");
		expect(freshness(ago(15 * MIN), NOW)).toBe("recent");
		expect(freshness(ago(2 * HOUR - SEC), NOW)).toBe("recent");
		expect(freshness(ago(2 * HOUR), NOW)).toBe("today");
		expect(freshness(ago(DAY - SEC), NOW)).toBe("today");
		expect(freshness(ago(DAY), NOW)).toBe("stale");
	});
});

