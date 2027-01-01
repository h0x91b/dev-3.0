import { expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";

const output = scenariosInMemory(["search-without-rg-and-fd"]);

it("lets a scout search text and file names without rg and fd, and without an approval", () => {
	const out = output<Record<string, string>>("search-without-rg-and-fd");
	expect(out.text.split("\n").sort()).toEqual(["src/b.js:1: needle2", "src/deep/a.ts:2: const needle1 = 1;"]);
	expect(out.context).toBe("a.ts-1- one\na.ts:2: const needle1 = 1;\na.ts-3- three");
	expect(out.limited).toContain("1 matches limit reached");
	expect(out.ignoredByName).toBe("c.ts:1: needle3");
	expect(out.badPattern).toContain("missing closing parenthesis");
	// Never "No matches found" for a file that has one: marked binary by git's attributes, behind a link, or closed to us.
	expect(out.marked).toBe("x.lock:1: needle5");
	expect(out.markedByName).toBe("y.bin:1: \uFFFDneedle6");
	expect(out.linked).toBe("link.md:1: needle4");
	expect(out.locked).toContain("Permission denied");
	expect(out.lineBreak).toContain("line by line");
	expect(out.lookAhead).toContain("look-around");
	expect(out.without).toMatch(/^notes\.md:1: needle4\n\n\[.*Permission denied/);
	expect(out.sameLetters.split("\n").sort()).toEqual(["Case.txt", "sub/Case.txt"]);
	expect(out.names.split("\n").sort()).toEqual(["src/deep/a.ts", "src/empty.ts"]);
	expect(out.path.split("\n").sort()).toEqual(["src/b.js", "src/empty.ts"]);
	expect(out.nothing).toBe("No files found matching pattern");
	expect(out.reviewer).toBe("c.ts:1: needle3");
});

it("never shows a scout an ignored file it did not ask for, nor waits on a rule file that never ends", () => {
	const out = output<Record<string, string[]>>("search-without-rg-and-fd");
	expect(out.listed).toEqual(["ok.ts:1: needle", "ok.ts"]);
	expect(out.piped).toEqual(["ok.ts:1: needle", "ok.ts"]);
});

it("keeps hidden what the user hides everywhere or in one repository, and searches nothing when git cannot read which list that is", () => {
	const { userRules, userRulesUnreadByGit, linkedRules } = output<Record<string, string[]>>("search-without-rg-and-fd");
	expect(userRules[0].split("\n").sort()).toEqual(["for-fd.ts:1: needle", "ok.ts:1: needle"]);
	expect(userRules[1]).toBe("ok.ts");
	for (const said of userRulesUnreadByGit) expect(said).toMatch(/^fatal: bad config/);
	for (const said of linkedRules) expect(said).toMatch(/^\S+info\/exclude is a link/);
});

it("takes no rules from where a .git in the searched folder leads, and says which folder it left out", () => {
	const [text, names] = output<Record<string, string[]>>("search-without-rg-and-fd").led;
	expect(text.split("\n")).toContain("ok.ts:1: needle");
	expect(text).not.toMatch(/^(inner|other)\//m);
	expect(text).toMatch(/led\/(inner|other) cannot be shown to be its own/);
	expect(names.split("\n")).toContain("ok.ts");
});

it("lets no repository undo what its user hides, and finds the same in a nested one as from around it", () => {
	const lines = (text: string) => text.split("\n\n[")[0].split("\n").map((line) => line.replace(/:1: needle$/, "")).filter((line) => line.endsWith(".ts")).sort();
	// Hidden everywhere, or by the repository's own lists. `conditional.ts` only in `own`, and `per-tree.ts` only where settings per worktree are on:
	// `tree` is a linked worktree of that repository, with settings of its own.
	const own = ["ok.ts", "per-tree.ts"];
	const perTree = ["conditional.ts", "ok.ts", "set-here.ts"];
	const tree = ["conditional.ts", "ok.ts", "per-tree.ts"];
	const outer = ["conditional.ts", "ok.ts", "per-tree.ts", ...own.map((name) => `own/${name}`), ...perTree.map((name) => `per-tree/${name}`), ...tree.map((name) => `tree/${name}`)];
	const { nested, unreadable } = output<{ nested: Record<string, string[]>[]; unreadable: string[] }>("search-without-rg-and-fd");
	for (const said of unreadable) expect(said).toContain("bad config");
	for (const seen of nested) {
		for (const [at, alsoByText] of [["for-fd.ts"], []].entries()) {
			const and = (names: string[], folders = [""]) => [...names, ...folders.flatMap((folder) => alsoByText.map((name) => folder + name))].sort();
			expect(lines(seen.own[at])).toEqual(and(own));
			expect(lines(seen.perTree[at])).toEqual(and(perTree));
			expect(lines(seen.outer[at])).toEqual(and(outer, ["", "own/", "per-tree/", "tree/"]));
			expect(lines(seen.tree[at])).toEqual(and(tree));
			for (const name of ["gone", "strays"]) expect(seen.outer[at]).toMatch(new RegExp(`Not everything could be searched: left out [^.]*\\b${name}\\b`));
			expect(seen.gone[at]).toMatch(/gone/);
			expect(lines(seen.gone[at])).toEqual([]);
		}
	}
});
