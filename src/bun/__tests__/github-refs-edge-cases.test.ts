import { describe, expect, it } from "vitest";
import { findGitHubRefsInText, gitHubRefUrl, parseGitHubRef } from "../../shared/github-refs";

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
});

describe("github-refs grammar: ReDoS timing", () => {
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
