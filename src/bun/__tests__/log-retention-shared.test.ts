import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { logUsageBeyondRetention, retentionCutoff } from "../../shared/log-retention";

describe("retentionCutoff across a DST change", () => {
	const originalTz = process.env.TZ;
	beforeAll(() => {
		process.env.TZ = "Europe/Berlin";
	});
	afterAll(() => {
		if (originalTz === undefined) delete process.env.TZ;
		else process.env.TZ = originalTz;
	});

	it("is the local midnight of the first kept day when the window spans the end of summer time", () => {
		// Clocks went back on 2026-10-25, so the 30-day window of 2026-10-26 crosses it.
		expect(new Date(2026, 9, 25, 12).getTimezoneOffset()).toBe(-60);
		expect(new Date(2026, 8, 27, 12).getTimezoneOffset()).toBe(-120);
		const now = new Date(2026, 9, 26, 12);
		expect(retentionCutoff(now, 30)).toBe(new Date(2026, 8, 27).getTime());
		const days = [
			{ day: "2026-09-26", bytes: 1 },
			{ day: "2026-09-27", bytes: 10 },
		];
		expect(logUsageBeyondRetention(days, 30, now)).toEqual({ days: 1, bytes: 1 });
	});
});
