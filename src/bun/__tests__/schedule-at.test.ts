import { describe, expect, it } from "vitest";
import { parseScheduleAt } from "../../shared/schedule-at";

const utc = (iso: string) => new Date(iso).getTime();

describe("parseScheduleAt — explicit zones are independent of the machine's TZ", () => {
	it("HH:MMZ is the next occurrence in UTC: today while ahead, tomorrow once passed (and at exactly now)", () => {
		expect(parseScheduleAt("06:00Z", utc("2026-09-24T05:59:00Z"))?.toISOString()).toBe("2026-09-24T06:00:00.000Z");
		expect(parseScheduleAt("06:00Z", utc("2026-09-24T06:00:00Z"))?.toISOString()).toBe("2026-09-25T06:00:00.000Z");
		expect(parseScheduleAt("06:00 UTC", utc("2026-09-24T07:00:00Z"))?.toISOString()).toBe("2026-09-25T06:00:00.000Z");
	});

	it("honours positive, negative (across UTC midnight) and half-hour offsets", () => {
		// 22:30Z is 01:30 next day at +03:00; 06:00+03:00 that day is 03:00Z.
		expect(parseScheduleAt("06:00+03:00", utc("2026-09-24T22:30:00Z"))?.toISOString()).toBe("2026-09-25T03:00:00.000Z");
		// 02:00Z is 22:00 the previous day at -04:00; 23:00-0400 that evening is 03:00Z.
		expect(parseScheduleAt("23:00-0400", utc("2026-09-25T02:00:00Z"))?.toISOString()).toBe("2026-09-25T03:00:00.000Z");
		expect(parseScheduleAt("09:00+05:30", utc("2026-09-24T00:00:00Z"))?.toISOString()).toBe("2026-09-24T03:30:00.000Z");
	});

	it("rejects out-of-range values instead of letting Date roll them over", () => {
		for (const bad of ["24:00Z", "12:60Z", "06:00+15:00", "2026-02-31T06:00Z", "2026-13-01T06:00Z", "6pm", "06:00 IDT", ""]) {
			expect(parseScheduleAt(bad, utc("2026-09-24T00:00:00Z")), bad).toBeNull();
		}
	});
});

describe("parseScheduleAt — bare and zoneless forms are this machine's clock", () => {
	it("bare HH:MM matches the local wall clock (today, else tomorrow)", () => {
		const now = new Date(2026, 8, 24, 10, 0).getTime();
		const today = parseScheduleAt("14:00", now)!;
		expect([today.getHours(), today.getMinutes(), today.getDate()]).toEqual([14, 0, 24]);
		const tomorrow = parseScheduleAt("09:00", now)!;
		expect([tomorrow.getHours(), tomorrow.getDate()]).toEqual([9, 25]);
	});
});

