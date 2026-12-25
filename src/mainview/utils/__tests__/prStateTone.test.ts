import { describe, expect, it } from "vitest";
import type { TaskPRBadgeInfo } from "../../../shared/types";
import { prBadgeDisplayState, prStateTone } from "../prStateTone";

const badge = (overrides: Partial<TaskPRBadgeInfo> = {}): TaskPRBadgeInfo => ({ number: 7, url: "https://example.test/pull/7", ...overrides });

describe("prStateTone", () => {
	it("keeps unknown neutral and unnamed, so loading never looks open or merged", () => {
		const tone = prStateTone("unknown");
		expect(tone.labelKey).toBeNull();
		expect(`${tone.chip} ${tone.text}`).not.toMatch(/success|pr-merged|danger/);
	});
});

describe("prBadgeDisplayState", () => {
	it("ignores a branch status about a different PR", () => {
		expect(prBadgeDisplayState(badge(), { prNumber: 6, prState: "MERGED" })).toBe("unknown");
		expect(prBadgeDisplayState(badge(), null)).toBe("unknown");
	});
});
