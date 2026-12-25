import { describe, expect, it } from "vitest";
import { findRefsInText, projectMatchesQualifier, qualifyRefsFor } from "../../shared/task-refs";

const PROJECT = "a1c9fe4e-8389-4214-9018-4a2580c261f0";

describe("findRefsInText", () => {
	it("finds canonical task and PR tokens with positions and project qualifiers", () => {
		const text = "Done in <seq:115>, opened <pr:2187>.";
		const found = findRefsInText(text);
		expect(found.map((m) => m.ref)).toEqual([
			{ kind: "task", number: 115 },
			{ kind: "pr", number: 2187 },
		]);
		expect(text.slice(found[0].start, found[0].end)).toBe("<seq:115>");
		expect(text.slice(found[1].start, found[1].end)).toBe("<pr:2187>");
		expect(findRefsInText("<seq:a1c9fe4e/115>")[0].ref).toEqual({ kind: "task", number: 115, project: "a1c9fe4e" });
		expect(findRefsInText("<pr:dev-3.0/9>")[0].ref).toEqual({ kind: "pr", number: 9, project: "dev-3.0" });
	});

	it("ignores the legacy prose forms, empty input, and look-alikes glued to words, paths and URLs", () => {
		expect(findRefsInText("#115 and seq 115 and task 115 and PR #3")).toEqual([]);
		expect(findRefsInText("")).toEqual([]);
		expect(findRefsInText("https://example.com/seq:1")).toEqual([]);
		expect(findRefsInText("foo-seq:1 bar_pr:2 x.seq:3")).toEqual([]);
		expect(findRefsInText("seq:12abc seq:0 seq:")).toEqual([]);
		expect(findRefsInText("<seq:12")).toEqual([]);
		expect(findRefsInText("seq:12345678901")).toEqual([]);
	});
});

describe("qualifyRefsFor", () => {
	const OTHER = "bbbbbbbb-1111-2222-3333-444455556666";

	it("gives the writer's project to every bracketed bare token across projects", () => {
		expect(qualifyRefsFor("<seq:12> is blocked on <pr:34>.", PROJECT, OTHER))
			.toBe("<seq:a1c9fe4e/12> is blocked on <pr:a1c9fe4e/34>.");
		expect(qualifyRefsFor("<seq:12>", PROJECT, undefined)).toBe("<seq:a1c9fe4e/12>");
		// Same project, unknown writer project, or no refs: nothing changes.
		expect(qualifyRefsFor("<seq:12>", PROJECT, PROJECT)).toBe("<seq:12>");
		expect(qualifyRefsFor("<seq:12>", undefined, OTHER)).toBe("<seq:12>");
		expect(qualifyRefsFor("no refs here", PROJECT, OTHER)).toBe("no refs here");
	});

	it("qualifies a CLI argument too, keeping it bare so the command still parses", () => {
		const cases: [string, string][] = [
			["run `dev3 note add --task seq:4 hi`", "run `dev3 note add --task seq:a1c9fe4e/4 hi`"],
			["```\ndev3 task show seq:4\n```", "```\ndev3 task show seq:a1c9fe4e/4\n```"],
			["dev3 task create --depends-on seq:3,seq:4", "dev3 task create --depends-on seq:a1c9fe4e/3,seq:a1c9fe4e/4"],
			["dev3 note add --task \"seq:4\" x", "dev3 note add --task \"seq:a1c9fe4e/4\" x"],
			["seq:3 waits; run `dev3 task show seq:3`", "seq:a1c9fe4e/3 waits; run `dev3 task show seq:a1c9fe4e/3`"],
		];
		for (const [text, expected] of cases) expect(qualifyRefsFor(text, PROJECT, OTHER)).toBe(expected);
	});
});

describe("projectMatchesQualifier", () => {
	const project = { id: PROJECT, name: "dev-3.0" };
	it("matches an id prefix or the name, and refuses a too-short prefix and strangers", () => {
		expect(projectMatchesQualifier(project, "a1c9fe4e")).toBe(true);
		expect(projectMatchesQualifier(project, "A1C9")).toBe(true);
		expect(projectMatchesQualifier(project, "DEV-3.0")).toBe(true);
		expect(projectMatchesQualifier(project, "a1c")).toBe(false);
		expect(projectMatchesQualifier(project, "homebrew-dev3")).toBe(false);
	});
});

