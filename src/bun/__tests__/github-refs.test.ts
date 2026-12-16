import { describe, expect, it } from "vitest";
import { findGitHubRefsInText, formatGitHubRef, gitHubRefUrl, parseGitHubRef } from "../../shared/github-refs";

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

	it("takes mentions inside brackets, parentheses and markdown emphasis", () => {
		expect(raws("(o/r#1) [o/r#2] `x` **o/r#3** 'o/r#4'")).toEqual(["o/r#1", "o/r#2", "o/r#3", "o/r#4"]);
	});

	it("leaves the bare #N alone: it collides with task seqs", () => {
		expect(raws("closes #123 and Review of #45")).toEqual([]);
	});

	it("leaves a mention glued to a URL, a path, an email or a word", () => {
		expect(raws("https://github.com/o/r#1")).toEqual([]);
		expect(raws("src/a/b#1 ./o/r#1 x@o/r#1 foo_o/r#1 a.o/r#1")).toEqual([]);
		expect(raws("o/r#12abc o/r#")).toEqual([]);
		// npm's git shorthand with a version, common in terminal output.
		expect(raws("installed user/repo#1.2.3 ok")).toEqual([]);
		expect(raws("see o/r#12.")).toEqual(["o/r#12"]);
	});

	it("rejects owners GitHub would not accept", () => {
		expect(raws("-o/r#1")).toEqual([]);
		expect(raws("o--x/r#1 o-/r#1")).toEqual([]);
		expect(raws(`${"a".repeat(40)}/r#1`)).toEqual([]);
		expect(raws(`${"a".repeat(39)}/r#1`)).toHaveLength(1);
	});

	it("rejects a dot repo, a zero and an oversized number", () => {
		expect(raws("o/..#1 o/.#2 o/r#0 o/r#1234567890")).toEqual([]);
	});

	it("handles adjacent mentions and line breaks", () => {
		expect(raws("o/r#1,o/r#2\no/s#3")).toEqual(["o/r#1", "o/r#2", "o/s#3"]);
	});

	it("stays linear on a long blob with no match", () => {
		const blob = `${"a/".repeat(50_000)}#`;
		const start = performance.now();
		expect(raws(blob)).toEqual([]);
		expect(performance.now() - start).toBeLessThan(500);
	});
});

describe("parse and format", () => {
	it("round-trips and builds the issues URL", () => {
		const ref = parseGitHubRef(" h0x91b/dev-3.0#2451 ")!;
		expect(formatGitHubRef(ref)).toBe("h0x91b/dev-3.0#2451");
		expect(gitHubRefUrl(ref)).toBe("https://github.com/h0x91b/dev-3.0/issues/2451");
	});

	it("parses only a whole mention", () => {
		expect(parseGitHubRef("see o/r#1")).toBeNull();
		expect(parseGitHubRef("seq:12")).toBeNull();
		expect(parseGitHubRef("o/r#1/x")).toBeNull();
	});
});
