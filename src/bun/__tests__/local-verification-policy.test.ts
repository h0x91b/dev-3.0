/**
 * The local gate is lint plus `test:quick`; every other test is CI's.
 * Both halves live in prose and YAML, so nothing else notices when one drifts.
 * decisions/2026/12/24/quick-local-tests-only.md
 */
import { describe, expect, it } from "vitest";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CLAUDE_SKILL_BODY, CODEX_SKILL_BODY, GENERIC_SKILL_BODY } from "../../shared/agent-skill-content";
import { DEFAULT_REVIEW_PROMPT } from "../../shared/types/prompts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const read = (path: string) => readFileSync(`${ROOT}/${path}`, "utf8");

/** Whole-suite commands; `bun run test:<something>-e2e` and a vitest run given a path are targeted. */
const BLANKET_RUN = /bun run test(?::(?:full|bun|cli))?(?![\w:-])|(?<![\w:])test:full\b/;

function section(doc: string, heading: string): string {
	const text = read(doc);
	const start = text.indexOf(`\n${heading}`);
	expect(start, `"${heading}" is gone from ${doc}; point this test at the section that replaced it`).toBeGreaterThanOrEqual(0);
	const level = heading.match(/^#+/)![0].length;
	const rest = text.slice(start + 1 + heading.length);
	const end = rest.search(new RegExp(`\\n#{1,${level}} `));
	return end === -1 ? rest : rest.slice(0, end);
}

const numberedGates = section("AGENTS.md", "### Verification gates")
	.split("\n")
	.filter((line) => /^(\d+\.| {3}-) /.test(line))
	.join("\n");

describe("local verification asks for test:quick, never a blanket run", () => {
	it.each([
		["AGENTS.md gates", numberedGates],
		["CONTRIBUTING.md before a PR", section("CONTRIBUTING.md", "## Before opening a PR")],
		["PR template", read(".github/pull_request_template.md")],
		["review-by-ai prompt", DEFAULT_REVIEW_PROMPT],
		["Claude protocol", CLAUDE_SKILL_BODY],
		["Codex protocol", CODEX_SKILL_BODY],
		["generic protocol", GENERIC_SKILL_BODY],
	])("%s names no whole-suite command", (_name, text) => {
		expect(text.length).toBeGreaterThan(0);
		expect(text.match(BLANKET_RUN)?.[0], "a blanket local run is back in a required step").toBeUndefined();
	});

	it("requires one lint, test:quick and CI on the PR head, and leaves wide suites to CI", () => {
		expect(numberedGates).toContain("bun run lint");
		expect(numberedGates).toMatch(/Before `git push`.*`bun run lint` once.*`bun run test:quick`/);
		expect(numberedGates).toMatch(/Contract, CI-only .* and wide suites run on CI only/);
		expect(numberedGates).toMatch(/Red CI:.*only the failed test/);
		expect(section("CONTRIBUTING.md", "## Before opening a PR")).toContain("bun run test:quick");
		expect(read(".github/pull_request_template.md")).toContain("bun run test:quick");
		expect(numberedGates).toMatch(/Before the PR merges.*GitHub Actions.*current head SHA.*a merge by hand waits for it first/);
	});

	it("repeats checks after a rebase only on overlap, moved exports included", () => {
		expect(numberedGates).toMatch(/After every rebase.*not repeated when the new `main` commits touch none of the files/);
		expect(numberedGates).toMatch(/deletes or renames a file.*changes an export.*rerun `bun run lint`/);
	});

	it("reaches Claude Code and every other agent through one file", () => {
		// A Windows checkout without symlink support stores the target as plain text.
		const path = `${ROOT}/CLAUDE.md`;
		const target = lstatSync(path).isSymbolicLink() ? readlinkSync(path) : read("CLAUDE.md").trim();
		expect(target).toBe("AGENTS.md");
	});
});

describe("CI runs the full suite the local gate leaves to it", () => {
	const build = read(".github/workflows/build.yml");

	it("starts on every pull request into main, with no path filter", () => {
		expect(build).toMatch(/\non:\n {2}pull_request:\n {4}branches: \[main\]\n\npermissions:/);
	});

	it("runs all three vitest configs with only a shard filter", () => {
		const runs = [...build.matchAll(/bunx vitest run(.*?)--shard=/g)].map((match) => match[1].trim());
		expect(runs).toEqual(["", "--config vitest.config.bun.ts", "--config vitest.config.cli.ts"]);
	});

	it("makes the required `test` context wait for the shards", () => {
		expect(build).toMatch(/\n {2}test:\n(?: {4}.*\n)*? {4}needs: \[[^\]]*\btest_shards\b[^\]]*\]/);
	});
});
