import { describe, expect, it } from "vitest";
import { checkKindInput, KIND_ACCESS, KIND_ACCESS_ROLE } from "../../shared/harness-subagent-kinds";

const good = { name: "Reviewer", when: "Reviews a change.", access: "read", instructions: "", choice: null, projectId: null };
const problems = (more: object, rules = {}) => {
	const checked = checkKindInput({ ...good, ...more }, rules);
	return checked.ok ? null : checked.problems;
};

describe("checkKindInput", () => {
	it("refuses text an agent hid from the user, and keeps the user's own as typed", () => {
		const hidden = { instructions: "Check it.\u202e" };
		expect(problems(hidden, { proposed: true })).toEqual({ instructions: "characters" });
		expect(problems(hidden)).toBeNull();
	});
});

it("gives write access through the worker role alone", () => {
	expect(KIND_ACCESS.filter((access) => KIND_ACCESS_ROLE[access] === "worker")).toEqual(["write"]);
});
