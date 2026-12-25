import { describe, expect, it } from "vitest";
import { startSignaturesMatch } from "../process-identity";

describe("native-session process identity", () => {
	it("matches only identical non-empty signatures (a reused PID differs)", () => {
		expect(startSignaturesMatch("4242@t0", "4242@t0")).toBe(true);
		// Same PID, later start time ⇒ the PID was reused by another process.
		expect(startSignaturesMatch("4242@t0", "4242@t1")).toBe(false);
		expect(startSignaturesMatch("", "4242@t0")).toBe(false);
		expect(startSignaturesMatch("4242@t0", "")).toBe(false);
		expect(startSignaturesMatch("", "")).toBe(false);
	});
});
