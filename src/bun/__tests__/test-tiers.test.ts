import { describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
	CI_ONLY_TESTS,
	SUITE_ROOTS,
	TIER_AUDIT_MARGIN,
	breaksFastTierBudget,
	ciOnlyEntry,
	tierExcludes,
} from "../../../test-tiers";
import TestTierReporter, { ReportGuard, auditRequested, auditTierSamples, formatTierAudit, testTierPlugin } from "../../../test-tier-reporter";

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
			for (const [file, entry] of Object.entries(CI_ONLY_TESTS[suite])) {
				expect(file.startsWith(`${SUITE_ROOTS[suite]}/`), file).toBe(true);
				expect(file, file).toMatch(/\.test\.tsx?$/);
				expect(existsSync(join(repoRoot, file)), file).toBe(true);
				expect(["ci", "macos-spawn", "structural"], file).toContain(entry.basis);
				expect(entry.why.trim().length, file).toBeGreaterThan(0);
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

	// A renderer file spawns nothing, so a slow macOS reading of it is load, not cost.
	it("gives a renderer file no basis but CI's numbers or its kind", () => {
		for (const [file, entry] of Object.entries(CI_ONLY_TESTS.mainview)) {
			expect(entry.basis, file).not.toBe("macos-spawn");
		}
	});

	it("keeps the list in test-tiers.ts the only place a file is excluded", () => {
		const scripts = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).scripts;

		expect(scripts.test).toContain("DEV3_TEST_TIER=fast");
		expect(scripts.test).not.toContain("--exclude");
		for (const name of ["test:full", "test:bun", "test:cli"]) {
			expect(scripts[name], name).not.toContain("DEV3_TEST_TIER");
		}
		const workflows = join(repoRoot, ".github/workflows");
		for (const name of readdirSync(workflows)) {
			const lines = readFileSync(join(workflows, name), "utf8").split("\n");
			expect(lines.filter((line) => line.includes("DEV3_TEST_TIER")), name).toEqual([]);
			expect(lines.filter((line) => /vitest.*--exclude/.test(line)), name).toEqual([]);
		}
	});

	it("keeps every vitest config wired to the tier list and its reporter", () => {
		for (const suite of suites) {
			const source = readFileSync(join(repoRoot, CONFIGS[suite]), "utf8");
			expect(source, suite).toMatch(
				new RegExp(`exclude:\\s*\\[\\s*\\.\\.\\.configDefaults\\.exclude,\\s*\\.\\.\\.tierExcludes\\("${suite}"\\)`),
			);
			expect(source, suite).toContain("testTierPlugin(repoRoot)");
		}
	});

	it("warns only past the margin, and offers back only a ci-basis entry well under budget", () => {
		const ciBasis = Object.entries(CI_ONLY_TESTS.bun).find(([, entry]) => entry.basis === "ci")![0];
		const spawnBasis = Object.entries(CI_ONLY_TESTS.bun).find(([, entry]) => entry.basis === "macos-spawn")![0];
		const audit = auditTierSamples([
			{ file: "src/bun/__tests__/slow-new.test.ts", durationMs: 4_000, tests: 4 },
			{ file: "src/bun/__tests__/borderline.test.ts", durationMs: 1_100, tests: 6 },
			{ file: "src/bun/__tests__/big-cheap.test.ts", durationMs: 9_000, tests: 900 },
			{ file: ciBasis, durationMs: 200, tests: 10 },
			{ file: spawnBasis, durationMs: 200, tests: 10 },
		]);

		expect(TIER_AUDIT_MARGIN).toBeGreaterThan(1);
		expect(audit.overBudget.map((sample) => sample.file)).toEqual(["src/bun/__tests__/slow-new.test.ts"]);
		expect(audit.backUnderBudget.map((sample) => sample.file)).toEqual([ciBasis]);
		expect(ciOnlyEntry(spawnBasis)?.basis).toBe("macos-spawn");
		expect(formatTierAudit(audit).join("\n")).toContain("CI_ONLY_TESTS in test-tiers.ts");
	});

	it("does not offer back a ci-basis entry still near the budget", () => {
		const ciBasis = Object.entries(CI_ONLY_TESTS.bun).find(([, entry]) => entry.basis === "ci")![0];
		expect(auditTierSamples([{ file: ciBasis, durationMs: 950, tests: 10 }]).backUnderBudget).toEqual([]);
	});

	it("takes DEV3_TEST_TIER_AUDIT=0 as off", () => {
		for (const value of [undefined, "", "0", "false", "off", "no"]) expect(auditRequested(value), String(value)).toBe(false);
		for (const value of ["1", "true", "yes"]) expect(auditRequested(value), value).toBe(true);
	});

	it("stays quiet when the fast tier is within budget", () => {
		expect(formatTierAudit(auditTierSamples([]))).toEqual([]);
	});

	it("reports once for a config of several projects, each of which loads the plugin anew", async () => {
		vi.resetModules();
		const again = (await import("../../../test-tier-reporter")) as typeof import("../../../test-tier-reporter");
		expect(again.default).not.toBe(TestTierReporter);
		const vitest = { config: { reporters: [] as unknown[] } };
		for (const load of [testTierPlugin, again.testTierPlugin]) load("/repo").configureVitest({ vitest });
		expect(vitest.config.reporters).toHaveLength(2);
	});

	it("fails a run that ends before its report, and only that one", () => {
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const exitCodeAfter = (reported: boolean, exitCode?: number) => {
			let exit = () => {};
			const host = { exitCode, once: (_event: string, listener: () => void) => void (exit = listener) };
			const guard = new ReportGuard(host as unknown as NodeJS.Process);
			guard.onTestRunStart();
			if (reported) guard.onTestRunEnd();
			exit();
			return host.exitCode;
		};
		expect(exitCodeAfter(true)).toBeUndefined();
		expect(exitCodeAfter(false)).toBe(1);
		expect(exitCodeAfter(false, 0)).toBe(1);
		expect(exitCodeAfter(false, 130)).toBe(130);
		expect(stderr).toHaveBeenCalledTimes(3);
		stderr.mockRestore();
	});
});
