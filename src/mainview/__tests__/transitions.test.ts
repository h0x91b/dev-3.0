import { getAllowedTransitions, isStatusGuardBlocked } from "../../shared/types";

describe("getAllowedTransitions", () => {
	it("todo → does NOT include user-questions, review-by-ai, review-by-user", () => {
		const allowed = getAllowedTransitions("todo");
		expect(allowed).not.toContain("user-questions");
		expect(allowed).not.toContain("review-by-ai");
		expect(allowed).not.toContain("review-by-user");
	});

	it("in-progress → all except in-progress", () => {
		const allowed = getAllowedTransitions("in-progress");
		expect(allowed).not.toContain("in-progress");
		expect(allowed).toContain("todo");
		expect(allowed).toContain("completed");
		expect(allowed).toContain("cancelled");
	});
});

describe("isStatusGuardBlocked", () => {
	it("ifStatus: blocks when current status not in the allow-list", () => {
		expect(isStatusGuardBlocked("todo", { ifStatus: "in-progress" })).toBe(true);
		expect(isStatusGuardBlocked("in-progress", { ifStatus: "in-progress" })).toBe(false);
	});

	it("ifStatusNot: blocks when current status is in the deny-list", () => {
		expect(isStatusGuardBlocked("todo", { ifStatusNot: "todo" })).toBe(true);
		expect(isStatusGuardBlocked("in-progress", { ifStatusNot: "todo" })).toBe(false);
	});
});
