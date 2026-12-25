import { describe, it, expect } from "vitest";
import { countryForTimezone, timezoneCountryMap } from "../../shared/timezone-country";

describe("timezone → country", () => {
	it("resolves the countries this exists to tell apart", () => {
		expect(countryForTimezone("Asia/Jerusalem")).toBe("IL");
		expect(countryForTimezone("Europe/Moscow")).toBe("RU");
		expect(countryForTimezone("America/New_York")).toBe("US");
		expect(countryForTimezone("America/Los_Angeles")).toBe("US");
		expect(countryForTimezone("Europe/Berlin")).toBe("DE");
	});

	it("never returns anything but a two-letter region", () => {
		for (const region of timezoneCountryMap().values()) expect(region).toMatch(/^[A-Z]{2}$/);
	});
});
