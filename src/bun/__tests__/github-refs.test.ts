import { describe, expect, it } from "vitest";
import { findGitHubRefsInText } from "../../shared/github-refs";

const raws = (text: string) => findGitHubRefsInText(text).map((m) => m.raw);

describe("findGitHubRefsInText", () => {
	it("finds owner/repo#N in prose, with offsets", () => {
		const text = "Fixed in h0x91b/dev-3.0#2451, see also acme/widgets#36.";
		const found = findGitHubRefsInText(text);
		expect(found.map((m) => m.ref)).toEqual([
			{ owner: "h0x91b", repo: "dev-3.0", number: 2451 },
			{ owner: "acme", repo: "widgets", number: 36 },
		]);
		expect(text.slice(found[0].start, found[0].end)).toBe("h0x91b/dev-3.0#2451");
	});

	it("leaves a mention glued to a URL, a path, an email or a word", () => {
		expect(raws("https://github.com/o/r#1")).toEqual([]);
		expect(raws("src/a/b#1 ./o/r#1 x@o/r#1 foo_o/r#1 a.o/r#1")).toEqual([]);
		expect(raws("o/r#12abc o/r#")).toEqual([]);
		// npm's git shorthand with a version, common in terminal output.
		expect(raws("installed user/repo#1.2.3 ok")).toEqual([]);
		expect(raws("see o/r#12.")).toEqual(["o/r#12"]);
	});
});

