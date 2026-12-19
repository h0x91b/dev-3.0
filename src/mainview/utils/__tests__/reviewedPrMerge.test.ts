import { describe, expect, it } from "vitest";
import { mergeFollowsReviewedPr, mergedSubjectLabel } from "../../../shared/reviewed-pr-merge";

const pr = { number: 2672, url: "https://github.com/o/r/pull/2672" };

describe("mergeFollowsReviewedPr", () => {
	it("follows the reviewed PR of a pr-review or foreign-code task", () => {
		expect(mergeFollowsReviewedPr({ taskType: "pr-review", reviewedPr: pr })).toBe(pr);
		expect(mergeFollowsReviewedPr({ foreignCode: true, reviewedPr: pr })).toBe(pr);
	});

	it("leaves a review task with no linked PR, and every other task, to its branch", () => {
		expect(mergeFollowsReviewedPr({ taskType: "pr-review", reviewedPr: null })).toBeNull();
		expect(mergeFollowsReviewedPr({ taskType: null, reviewedPr: pr })).toBeNull();
	});
});

describe("mergedSubjectLabel", () => {
	it("names the reviewed PR with the freshest title it has", () => {
		const task = { taskType: "pr-review" as const, reviewedPr: { ...pr, title: "Stored" } };
		expect(mergedSubjectLabel(task, "chore/review")).toBe("#2672 Stored");
		expect(mergedSubjectLabel(task, "chore/review", "Fresh")).toBe("#2672 Fresh");
		expect(mergedSubjectLabel({ taskType: "pr-review", reviewedPr: pr }, "chore/review")).toBe("#2672");
	});

	it("names the branch for any other task", () => {
		expect(mergedSubjectLabel({ reviewedPr: null }, "feat/x")).toBe("feat/x");
	});
});
