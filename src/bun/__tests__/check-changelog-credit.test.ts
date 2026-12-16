import { describe, expect, it } from "vitest";
import { checkChangelogCredit } from "../../../scripts/check-changelog-credit";

const entry = (body: string, path = "change-logs/2026/12/12/fix-thing.md") => ({ path, content: body });
const check = (author: string, entries: ReturnType<typeof entry>[], prNumber = 77) =>
	checkChangelogCredit({ author, prNumber, addedEntries: entries });
const EXPECTED = "Contributed by @alice (h0x91b/dev-3.0#77)";

function failure(result: ReturnType<typeof check>): string {
	if (result.ok) throw new Error("expected the check to fail");
	return result.message;
}

describe("changelog credit check for external PRs", () => {
	it("accepts the full reference", () => {
		expect(check("alice", [entry("Fixed it.\n\nContributed by @alice (h0x91b/dev-3.0#77)\n")])).toEqual({ ok: true });
	});

	it("accepts the short reference", () => {
		expect(check("alice", [entry("Fixed it.\n\nContributed by @alice (#77)\n")])).toEqual({ ok: true });
	});

	it("accepts a Suggested by line next to the credit", () => {
		const body = "Fixed it.\n\nSuggested by @bob (h0x91b/dev-3.0#5)\nContributed by @alice (#77)\n";
		expect(check("alice", [entry(body)])).toEqual({ ok: true });
	});

	it("compares the login case-insensitively", () => {
		expect(check("Alice", [entry("Fixed it.\n\nContributed by @alice (#77)\n")])).toEqual({ ok: true });
	});

	it("passes when any one added entry carries the credit", () => {
		const entries = [entry("No credit here.\n", "change-logs/2026/12/12/fix-a.md"), entry("Ok.\n\nContributed by @alice (#77)\n", "change-logs/2026/12/12/fix-b.md")];
		expect(check("alice", entries)).toEqual({ ok: true });
	});

	it("passes the maintainer without any entry", () => {
		expect(check("h0x91b", [])).toEqual({ ok: true });
	});

	it("fails with the expected line when the PR adds no entry", () => {
		const message = failure(check("alice", []));
		expect(message).toContain(EXPECTED);
		expect(message).toContain("own line at the end");
	});

	it("does not count change-logs/README.md as an entry", () => {
		const message = failure(check("alice", [entry("Contributed by @alice (#77)\n", "change-logs/README.md")]));
		expect(message).toContain("adds no changelog entry");
		expect(message).toContain(EXPECTED);
	});

	it("does not count a credited file without a dash in its name", () => {
		const message = failure(check("alice", [entry("Contributed by @alice (#77)\n", "change-logs/2026/12/12/notes.md")]));
		expect(message).toContain("adds no changelog entry");
	});

	it("fails when the added entry has no credit", () => {
		const message = failure(check("alice", [entry("Fixed it.\n")]));
		expect(message).toContain(EXPECTED);
		expect(message).toContain("change-logs/2026/12/12/fix-thing.md");
	});

	it("fails on the wrong login and reports what it found", () => {
		const message = failure(check("alice", [entry("Fixed it.\n\nContributed by @mallory (#77)\n")]));
		expect(message).toContain(EXPECTED);
		expect(message).toContain("change-logs/2026/12/12/fix-thing.md: credit for @mallory, PR https://github.com/h0x91b/dev-3.0/pull/77");
	});

	it("fails on the wrong PR number and reports what it found", () => {
		const message = failure(check("alice", [entry("Fixed it.\n\nContributed by @alice (#12)\n")]));
		expect(message).toContain(EXPECTED);
		expect(message).toContain("credit for @alice, PR https://github.com/h0x91b/dev-3.0/pull/12");
	});

	it("fails on a credit without a PR number", () => {
		const message = failure(check("alice", [entry("Fixed it.\n\nContributed by @alice\n")]));
		expect(message).toContain(EXPECTED);
		expect(message).toContain("(no PR number)");
	});

	it("fails when the PR reference points at another repository", () => {
		const message = failure(check("alice", [entry("Fixed it.\n\nContributed by @alice (other/repo#77)\n")]));
		expect(message).toContain(EXPECTED);
		expect(message).toContain("https://github.com/other/repo/pull/77");
	});
});
