import { describe, expect, it } from "vitest";
import { findGitHubRefsInText, formatGitHubRef, gitHubRefUrl, parseGitHubRef } from "../../shared/github-refs";
import { findRefsInText } from "../../shared/task-refs";

// Independent QA for the owner/repo#N grammar: realistic prose, code and log text.
const raws = (text: string) => findGitHubRefsInText(text).map((m) => m.raw);

describe("github-refs grammar: false positives in realistic text", () => {
	it("leaves URLs with numeric fragments and GitHub permalinks alone", () => {
		expect(raws("https://example.com/a/b#1")).toEqual([]);
		expect(raws("http://localhost:3000/foo#2 and localhost:3000/foo#2")).toEqual([]);
		expect(raws("https://github.com/o/r/pull/1#issuecomment-123")).toEqual([]);
		expect(raws("https://github.com/o/r/blob/main/a.md#L10")).toEqual([]);
		expect(raws("git@github.com:o/r#1")).toEqual([]);
	});

	it("leaves a mention embedded in a URL query string alone", () => {
		// `=` and `&` are not in the left guard, so a query value reads as a mention inside the URL.
		expect(raws("https://example.com/?ref=o/r#1")).toEqual([]);
		expect(raws("https://example.com/?a=1&o/r#1")).toEqual([]);
	});

	it("does not take a word tail after a non-ASCII letter as the owner", () => {
		// JS `\w` is ASCII-only, so a non-ASCII letter does not block the lookbehind.
		expect(raws("naïve/r#1")).toEqual([]);
		expect(raws("Zürich/team#2")).toEqual([]);
	});

	it("ignores CSS colours, C#, F#, emails and anchors without a digit", () => {
		expect(raws("color: a/b#fff; border: 1px solid x/y#abc123")).toEqual([]);
		expect(raws("written in C# and F#, see C#/F#1")).toEqual([]);
		expect(raws("mail me at me@o/r#1 or user@example.com/r#1")).toEqual([]);
		expect(raws("see docs/guide.md#install")).toEqual([]);
	});

	it("ignores path-like text: absolute, relative, home and nested", () => {
		expect(raws("/etc/o/r#1 ./o/r#1 ../o/r#1 ~/o/r#1 src/a/b#1")).toEqual([]);
	});

	it("does not continue a number into digits or letters (no partial number match)", () => {
		expect(raws("o/r#1234567890")).toEqual([]);
		expect(raws("o/r#12a")).toEqual([]);
		expect(raws("o/r#1_2")).toEqual([]);
	});

	it("leaves a repo-relative file path with a numeric anchor alone", () => {
		expect(raws("docs/guide.md#3 src/app.ts#12 lib/x.TSX#1 a/b.py#2 c/d.go#3 e/f.rs#4 g/h.json#5 i/j.yml#6 k/l.yaml#7")).toEqual([]);
		expect(parseGitHubRef("docs/guide.md#3")).toBeNull();
	});

	it("still takes real repos whose names end in .js or .css", () => {
		expect(raws("vercel/next.js#1 animate-css/animate.css#2")).toEqual(["vercel/next.js#1", "animate-css/animate.css#2"]);
	});
});

describe("github-refs grammar: valid GitHub names are found", () => {
	it("takes repo names with dots, underscores, hyphens and a leading dot", () => {
		expect(raws("o/.github#1 o/my_repo#2 o/a.b.c#3 o/-x#4 Org-1/Repo.JS#5")).toEqual([
			"o/.github#1",
			"o/my_repo#2",
			"o/a.b.c#3",
			"o/-x#4",
			"Org-1/Repo.JS#5",
		]);
	});

	it("takes a single-character owner and repo, and a 9-digit number", () => {
		expect(findGitHubRefsInText("a/b#999999999")[0].ref).toEqual({ owner: "a", repo: "b", number: 999999999 });
	});

	it("takes a mention after common prose punctuation and at line/string edges", () => {
		expect(raws("o/r#1")).toEqual(["o/r#1"]);
		expect(raws("x\to/r#2\r\no/r#3;o/r#4!")).toEqual(["o/r#2", "o/r#3", "o/r#4"]);
		expect(raws("fixes:\no/r#5 \u2014 and «o/r#6»")).toEqual(["o/r#5", "o/r#6"]);
	});

	it("keeps leading zeros out of the number but still matches", () => {
		const [m] = findGitHubRefsInText("o/r#007");
		expect(m.ref.number).toBe(7);
		expect(m.raw).toBe("o/r#007");
		// formatGitHubRef normalises, so the chip shows o/r#7 and the URL is /issues/7.
		expect(formatGitHubRef(m.ref)).toBe("o/r#7");
	});

	it("caps the repo at 100 characters", () => {
		expect(raws(`o/${"r".repeat(100)}#1`)).toHaveLength(1);
		expect(raws(`o/${"r".repeat(101)}#1`)).toEqual([]);
	});
});

describe("github-refs grammar: offsets and mixing with task refs", () => {
	it("returns offsets that slice back to the raw text, including after multi-byte chars", () => {
		const text = "\u{1F600} привет o/r#1 и o/s#22 \u{1F600}";
		for (const m of findGitHubRefsInText(text)) expect(text.slice(m.start, m.end)).toBe(m.raw);
		expect(raws(text)).toEqual(["o/r#1", "o/s#22"]);
	});

	it("never overlaps a seq:/pr: token on the same line", () => {
		const text = "<seq:3> seq:proj/4 pr:o/r#5 <pr:7> o/r#8 seq:a/1#2";
		const gh = findGitHubRefsInText(text);
		const task = findRefsInText(text);
		for (const g of gh) for (const r of task) expect(g.end <= r.start || r.end <= g.start).toBe(true);
		expect(gh.map((m) => m.raw)).toEqual(["o/r#8"]);
	});

	it("is re-entrant: consecutive calls do not leak lastIndex", () => {
		expect(raws("o/r#1")).toEqual(["o/r#1"]);
		expect(raws("o/r#1")).toEqual(["o/r#1"]);
		expect(parseGitHubRef("o/r#1")).not.toBeNull();
		expect(parseGitHubRef("o/r#1")).not.toBeNull();
	});
});

describe("github-refs grammar: ReDoS timing", () => {
	const fast = (text: string) => {
		const start = performance.now();
		findGitHubRefsInText(text);
		return performance.now() - start;
	};

	it("stays fast on near-miss owner/repo runs separated by spaces", () => {
		expect(fast(`${"a".repeat(39)}/${"b".repeat(100)} `.repeat(2_000) + "#")).toBeLessThan(500);
	});

	it("stays fast on hyphen-heavy owners and dotted repos with no number", () => {
		expect(fast(`${"a-".repeat(19)}a/${".-_".repeat(33)}# `.repeat(3_000))).toBeLessThan(500);
	});

	it("stays fast on 1 MB of mixed log text with many mentions", () => {
		const line = "2026-12-02T10:00:00Z INFO fixed o/r#123 at /var/log/a/b#1 see https://x.y/z#9\n";
		const count = Math.ceil(1_000_000 / line.length);
		const start = performance.now();
		const found = findGitHubRefsInText(line.repeat(count));
		expect(performance.now() - start).toBeLessThan(1_500);
		expect(found.length).toBe(count);
	});
});

describe("parseGitHubRef / gitHubRefUrl", () => {
	it("rejects anything an argv or URL could be smuggled through", () => {
		for (const raw of ["o/r#1 x", "o/r#1\n--paginate", "o/r#-1", "o/r/../x#1", "o/r#1?x=1", "o/r%2f..#1", "o /r#1", ""]) {
			expect(parseGitHubRef(raw)).toBeNull();
		}
	});

	it("builds URLs that stay on github.com for odd but valid repo names", () => {
		expect(gitHubRefUrl(parseGitHubRef("o/.github#1")!)).toBe("https://github.com/o/.github/issues/1");
		expect(gitHubRefUrl(parseGitHubRef("o/-x#1")!)).toBe("https://github.com/o/-x/issues/1");
		expect(new URL(gitHubRefUrl(parseGitHubRef("o/...#1")!)).host).toBe("github.com");
	});
});
