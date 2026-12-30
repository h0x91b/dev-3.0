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
});

it("never shows a scout an ignored file it did not ask for, nor waits on a rule file that never ends", () => {
	const out = output<Record<string, string[]>>("search-without-rg-and-fd");
	expect(out.listed).toEqual(["ok.ts:1: needle", "ok.ts"]);
	expect(out.piped).toEqual(["ok.ts:1: needle", "ok.ts"]);
});
