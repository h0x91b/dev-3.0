import { describe, expect, it } from "vitest";
import { harnessProgressCadence } from "../../../shared/harness-progress";

describe("who gets working updates", () => {
	it("is an ordinary task on the user's own code, and no coordinator, review, audit or foreign code", () => {
		expect(harnessProgressCadence({})).toEqual({ batches: 6, ms: 75_000 });
		for (const taskType of ["coordinator", "pr-review", "board-cleanup"] as const) expect(harnessProgressCadence({ taskType })).toBeUndefined();
		expect(harnessProgressCadence({ foreignCode: true })).toBeUndefined();
	});
});

