/**
 * The opt-out verdict. Guards the shape of the thing an audit found missing: in a
 * released build the only gate was a build-time variable that could never be set,
 * so the comparison folded to "on" and no runtime escape existed at all.
 */
import { describe, it, expect } from "vitest";
import {
	doNotTrackOptsOut,
	envOptsOut,
	resolveTelemetryOptOut,
	TELEMETRY_OFF_VALUES,
} from "../../shared/telemetry-consent";

describe("DEV3_TELEMETRY", () => {
	it.each(TELEMETRY_OFF_VALUES)("treats %s as off", (value) => {
		expect(envOptsOut(value)).toBe(true);
	});
});

describe("DO_NOT_TRACK", () => {
	it("opts out on every truthy spelling the convention uses", () => {
		for (const value of ["1", "true", "yes", "on", " TRUE "]) {
			expect(doNotTrackOptsOut(value)).toBe(true);
		}
	});
});

describe("resolveTelemetryOptOut", () => {
	it("names each source", () => {
		expect(resolveTelemetryOptOut({ DEV3_TELEMETRY: "off" }, {}, "dev", false)).toBe("env");
		expect(resolveTelemetryOptOut({ DO_NOT_TRACK: "1" }, {}, "stable", false)).toBe("do-not-track");
		expect(resolveTelemetryOptOut({}, { telemetryDisabled: true }, "canary", false)).toBe("setting");
	});
});
