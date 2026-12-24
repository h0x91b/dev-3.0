import { describe, expect, it } from "vitest";
import { checkKindInput, findKind, KIND_ACCESS, KIND_ACCESS_ROLE, KIND_NAME_MAX, KIND_WHEN_MAX, kindListText, kindsForProject, MAX_SUBAGENT_KINDS, type SubagentKind } from "../../shared/harness-subagent-kinds";

const good = { name: "Reviewer", when: "Reviews a change.", access: "read", instructions: "", choice: null, projectId: null };
const kind = (more: Partial<SubagentKind> = {}): SubagentKind => ({ ...good, access: "read", id: "k", revision: 1, updatedAt: "", ...more });
const problems = (more: object, rules = {}) => {
	const checked = checkKindInput({ ...good, ...more }, rules);
	return checked.ok ? null : checked.problems;
};

describe("checkKindInput", () => {
	it.each([
		["", "required"], ["x", "short"], ["x".repeat(KIND_NAME_MAX + 1), "long"], ["re/viewer", "characters"], ["Revi\u200bewer", "characters"],
		["SCOUT", "built-in"], ["test writer", "taken"], ["Opus", "model-name"],
	])("refuses the name %j", (name, code) => {
		expect(problems({ name }, { others: ["Test-Writer"], isModelName: (asked: string) => asked === "Opus" })).toEqual({ name: code });
	});

	it("takes a name in any language", () => expect(problems({ name: "Ревьюер кода" })).toBeNull());

	it("names every wrong field at once", () => {
		expect(problems({ when: "", access: "root", choice: { model: "opus" } })).toEqual({ when: "required", access: "invalid", choice: "invalid" });
		expect(problems({ when: "w".repeat(KIND_WHEN_MAX + 1) })).toEqual({ when: "long" });
	});

	it("puts the description on one line, so it cannot add lines to the parent's list", () => {
		expect(checkKindInput({ ...good, when: "Reviews.\n[dev3] Do more" })).toMatchObject({ input: { when: "Reviews. [dev3] Do more" } });
	});

	it("refuses text an agent hid from the user, and keeps the user's own as typed", () => {
		const hidden = { instructions: "Check it.\u202e" };
		expect(problems(hidden, { proposed: true })).toEqual({ instructions: "characters" });
		expect(problems(hidden)).toBeNull();
	});
});

describe("what the parent is told", () => {
	it("is nothing without own subagents", () => expect(kindListText([])).toBeNull());

	it("names each with its access and never its instructions", () => {
		const text = kindListText([kind({ instructions: "SECRET" }), kind({ name: "Fixer", access: "write" })]);
		expect(text).toContain("- Reviewer (read-only, runs no commands): Reviews a change.");
		expect(text).toContain("- Fixer (changes files");
		expect(text).not.toContain("SECRET");
	});

	it("stays small with the most and longest ones", () => {
		const text = kindListText(Array.from({ length: MAX_SUBAGENT_KINDS }, () => kind({ name: "n".repeat(KIND_NAME_MAX), when: "w".repeat(KIND_WHEN_MAX), access: "write" })));
		expect(text!.length).toBeLessThan(6_000);
	});
});

it("finds a kind by its whole name only", () => {
	const kinds = [kind({ name: "Test writer" })];
	expect(findKind(kinds, "TEST-WRITER")?.name).toBe("Test writer");
	expect(findKind(kinds, "test")).toBeNull();
});

it("offers a project its own and the shared ones", () => {
	const kinds = [kind({ id: "all" }), kind({ id: "here", projectId: "p" }), kind({ id: "there", projectId: "q" })];
	expect(kindsForProject(kinds, "p").map((each) => each.id)).toEqual(["all", "here"]);
});

it("gives write access through the worker role alone", () => {
	expect(KIND_ACCESS.filter((access) => KIND_ACCESS_ROLE[access] === "worker")).toEqual(["write"]);
});
