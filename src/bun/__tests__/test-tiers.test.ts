import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	CI_ONLY_TESTS,
	SUITE_ROOTS,
	breaksFastTierBudget,
	isCiOnlyTest,
	tierExcludes,
} from "../../../test-tiers";
import { auditTierSamples, formatTierAudit } from "../../../test-tier-reporter";

const repoRoot = join(import.meta.dirname, "..", "..", "..");
const suites = ["mainview", "bun", "cli"] as const;
const CONFIGS = { mainview: "vitest.config.ts", bun: "vitest.config.bun.ts", cli: "vitest.config.cli.ts" };

describe("fast and CI-only test tiers", () => {
	it("measures cost per test, so a big file of cheap assertions stays in the fast tier", () => {
		expect(breaksFastTierBudget(17_000, 1177)).toBe(false);
		expect(breaksFastTierBudget(5_000, 10)).toBe(true);
		expect(breaksFastTierBudget(900, 1)).toBe(false);
		expect(breaksFastTierBudget(1_000, 10)).toBe(true);
	});

	// A stale entry silently shrinks nothing, and a typo silently excludes nothing.
	it("lists only test files that exist, each under its own suite and with a reason", () => {
		for (const suite of suites) {
			for (const [file, why] of Object.entries(CI_ONLY_TESTS[suite])) {
				expect(file.startsWith(`${SUITE_ROOTS[suite]}/`), file).toBe(true);
				expect(file, file).toMatch(/\.test\.tsx?$/);
				expect(existsSync(join(repoRoot, file)), file).toBe(true);
				expect(why.trim().length, file).toBeGreaterThan(0);
			}
		}
	});

	it("excludes the CI-only files in a fast run, relative to the suite root", () => {
		const excludes = tierExcludes("bun", { DEV3_TEST_TIER: "fast" });

		expect(excludes).toHaveLength(Object.keys(CI_ONLY_TESTS.bun).length);
		expect(excludes).toContain("__tests__/git-worktree.test.ts");
	});

	// CI runs the sharded full suite with no tier set; that is what keeps every moved file running.
	it("excludes nothing unless the run asks for the fast tier", () => {
		for (const suite of suites) {
			expect(tierExcludes(suite, {})).toEqual([]);
			expect(tierExcludes(suite, { DEV3_TEST_TIER: "full" })).toEqual([]);
		}
	});

	it("keeps the list in test-tiers.ts the only place a file is excluded", () => {
		const scripts = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).scripts;
		const workflow = readFileSync(join(repoRoot, ".github/workflows/build.yml"), "utf8");

		expect(scripts.test).toContain("DEV3_TEST_TIER=fast");
		expect(scripts.test).not.toContain("--exclude");
		for (const name of ["test:full", "test:bun", "test:cli"]) {
			expect(scripts[name], name).not.toContain("DEV3_TEST_TIER");
		}
		expect(workflow).not.toContain("DEV3_TEST_TIER");
		expect(workflow).not.toContain("--exclude");
	});

	it("keeps every vitest config wired to the tier list and its reporter", () => {
		for (const suite of suites) {
			const source = readFileSync(join(repoRoot, CONFIGS[suite]), "utf8");
			expect(source, suite).toContain(`exclude: [...configDefaults.exclude, ...tierExcludes("${suite}")]`);
			expect(source, suite).toContain("testTierPlugin(repoRoot)");
		}
	});

	it("flags a fast-tier file over budget and a CI-only file back under it", () => {
		const ciOnly = Object.keys(CI_ONLY_TESTS.bun)[0];
		const audit = auditTierSamples([
			{ file: "src/bun/__tests__/slow-new.test.ts", durationMs: 4_000, tests: 4 },
			{ file: "src/bun/__tests__/big-cheap.test.ts", durationMs: 9_000, tests: 900 },
			{ file: ciOnly, durationMs: 200, tests: 10 },
		]);

		expect(audit.overBudget.map((sample) => sample.file)).toEqual(["src/bun/__tests__/slow-new.test.ts"]);
		expect(audit.backUnderBudget.map((sample) => sample.file)).toEqual([ciOnly]);
		expect(isCiOnlyTest(ciOnly)).toBe(true);
		expect(formatTierAudit(audit).join("\n")).toContain("CI_ONLY_TESTS in test-tiers.ts");
	});

	it("stays quiet when the fast tier is within budget", () => {
		expect(formatTierAudit(auditTierSamples([]))).toEqual([]);
	});
});
