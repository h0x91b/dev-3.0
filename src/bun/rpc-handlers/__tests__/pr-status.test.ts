import { describe, expect, it } from "vitest";
import { rollupCiStatus } from "../pr-status";

describe("rollupCiStatus", () => {
	it("rolls checks up to success, failure (which beats pending) or pending", () => {
		expect(
			rollupCiStatus([
				{ status: "COMPLETED", conclusion: "SUCCESS" },
				{ state: "SUCCESS" },
				{ status: "COMPLETED", conclusion: "SKIPPED" },
			]),
		).toBe("success");
		expect(
			rollupCiStatus([
				{ status: "COMPLETED", conclusion: "SUCCESS" },
				{ status: "COMPLETED", conclusion: "FAILURE" },
			]),
		).toBe("failure");
		expect(rollupCiStatus([{ state: "ERROR" }])).toBe("failure");
		expect(
			rollupCiStatus([
				{ status: "COMPLETED", conclusion: "SUCCESS" },
				{ status: "IN_PROGRESS", conclusion: null },
			]),
		).toBe("pending");
		expect(rollupCiStatus([{ state: "PENDING" }])).toBe("pending");
		expect(
			rollupCiStatus([
				{ status: "IN_PROGRESS", conclusion: null },
				{ status: "COMPLETED", conclusion: "FAILURE" },
			]),
		).toBe("failure");
	});
});

