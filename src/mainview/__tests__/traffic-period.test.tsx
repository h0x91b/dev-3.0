import {
	isCalendarDay,
	localDay,
	shiftDay,
	trafficPeriodBounds,
} from "../components/agent-traffic/traffic-period";

it("calendar days run from local midnight to next midnight, while 24h stays rolling", () => {
	const now = new Date(2026, 8, 7, 15, 30).getTime();
	const bounds = trafficPeriodBounds("2026-09-06", now);
	expect(bounds.start).toBe(new Date(2026, 8, 6).getTime());
	expect(bounds.end).toBe(new Date(2026, 8, 7).getTime());
	expect(trafficPeriodBounds("day", now).start).toBe(now - 86400000);
	expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
	expect(shiftDay("2024-03-01", -1)).toBe("2024-02-29");
	expect(isCalendarDay("2026-02-30")).toBe(false);
	for (const day of ["2026-03-08", "2026-10-25", "2026-11-01"]) {
		const interval = trafficPeriodBounds(day, now);
		expect(localDay(new Date(interval.start))).toBe(day);
		expect(localDay(new Date(interval.end))).toBe(shiftDay(day, 1));
		expect(new Date(interval.end).getHours()).toBe(0);
	}
});

