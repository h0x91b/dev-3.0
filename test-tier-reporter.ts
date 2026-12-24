import { appendFileSync } from "node:fs";
import { relative } from "node:path";
import type { Reporter, TestModule } from "vitest/node";
import { CI_ONLY_TESTS, FAST_TIER_BUDGET, TIER_AUDIT_MARGIN, breaksFastTierBudget, ciOnlyEntry } from "./test-tiers";

export interface TierSample {
	file: string;
	durationMs: number;
	tests: number;
}

export interface TierAudit {
	/** Fast-tier files past the budget by the margin: they belong in CI_ONLY_TESTS. */
	overBudget: TierSample[];
	/** `ci`-basis entries under the budget by the margin: candidates to bring back. */
	backUnderBudget: TierSample[];
}

/** Pure half of the reporter, so the rule is testable without a vitest run. */
export function auditTierSamples(samples: readonly TierSample[]): TierAudit {
	const overBudget: TierSample[] = [];
	const backUnderBudget: TierSample[] = [];
	for (const sample of samples) {
		const entry = ciOnlyEntry(sample.file);
		if (!entry && breaksFastTierBudget(sample.durationMs, sample.tests, TIER_AUDIT_MARGIN)) {
			overBudget.push(sample);
		}
		const clearlyUnder = !breaksFastTierBudget(sample.durationMs, sample.tests, 1 / TIER_AUDIT_MARGIN);
		if (entry?.basis === "ci" && sample.tests > 0 && clearlyUnder) backUnderBudget.push(sample);
	}
	const slowestFirst = (a: TierSample, b: TierSample) => b.durationMs - a.durationMs;
	return { overBudget: overBudget.sort(slowestFirst), backUnderBudget: backUnderBudget.sort(slowestFirst) };
}

export function auditRequested(value: string | undefined): boolean {
	return !!value && !["0", "false", "off", "no"].includes(value.trim().toLowerCase());
}

function describeSample(sample: TierSample): string {
	const mean = Math.round(sample.durationMs / Math.max(1, sample.tests));
	return `${sample.file} — ${(sample.durationMs / 1000).toFixed(1)} s, ${sample.tests} tests at ${mean} ms`;
}

export function formatTierAudit(audit: TierAudit): string[] {
	if (audit.overBudget.length === 0) return [];
	return [
		`Fast tier over budget (≥ ${FAST_TIER_BUDGET.fileMs} ms per file and ≥ ${FAST_TIER_BUDGET.meanTestMs} ms per test, ` +
			`warned past ${TIER_AUDIT_MARGIN}x): ` +
			`${audit.overBudget.length} file(s). Make them cheaper, or add them to CI_ONLY_TESTS in test-tiers.ts.`,
		...audit.overBudget.map((sample) => `  ${describeSample(sample)}`),
	];
}

/**
 * Audits the tier split on GitHub Actions: annotates fast-tier files over budget and lists
 * `ci`-basis entries that became cheap. Warnings, never a failure. A shared dev box runs files
 * 1.4-1.7x slower under other agents' load, so locally it only reports on DEV3_TEST_TIER_AUDIT=1.
 */
export default class TestTierReporter implements Reporter {
	constructor(private readonly repoRoot: string) {}

	onTestRunEnd(testModules: ReadonlyArray<TestModule>): void {
		const onGitHub = process.env.GITHUB_ACTIONS === "true";
		if (!onGitHub && !auditRequested(process.env.DEV3_TEST_TIER_AUDIT)) return;
		const samples: TierSample[] = [];
		for (const module of testModules) {
			const tests = [...module.children.allTests()];
			// A skipped test makes a file look cheaper than it is; a retried one, dearer.
			const skewed = tests.some(
				(test) => test.result().state === "skipped" || (test.diagnostic()?.retryCount ?? 0) > 0,
			);
			if (tests.length === 0 || skewed) continue;
			samples.push({
				file: relative(this.repoRoot, module.moduleId).split("\\").join("/"),
				durationMs: module.diagnostic().duration,
				tests: tests.length,
			});
		}
		const audit = auditTierSamples(samples);
		const lines = formatTierAudit(audit);
		if (lines.length > 0) process.stdout.write(`\n${lines.join("\n")}\n`);
		if (onGitHub) this.reportToGitHub(audit);
	}

	private reportToGitHub(audit: TierAudit): void {
		for (const sample of audit.overBudget) {
			process.stdout.write(`::warning file=${sample.file},title=Slow test in the fast tier::${describeSample(sample)}\n`);
		}
		const summary = process.env.GITHUB_STEP_SUMMARY;
		if (!summary || (audit.overBudget.length === 0 && audit.backUnderBudget.length === 0)) return;
		const section = (title: string, rows: TierSample[]) =>
			rows.length === 0 ? "" : `**${title}**\n\n${rows.map((row) => `- ${describeSample(row)}`).join("\n")}\n\n`;
		appendFileSync(
			summary,
			`\n### Test tiers (${Object.values(CI_ONLY_TESTS).reduce((n, files) => n + Object.keys(files).length, 0)} CI-only files)\n\n` +
				section("Fast-tier files over budget — move to CI_ONLY_TESTS or make cheaper", audit.overBudget) +
				section("CI-only files (basis: ci) now well under budget — candidates for the fast tier", audit.backUnderBudget),
		);
	}
}

/**
 * Vitest can end with code 0 and no report: a worker that runs out of memory leaves the main process
 * with nothing to wait for, and the files still queued never run. Such a run must not look green.
 */
export class ReportGuard implements Reporter {
	private reported = true;

	constructor(private readonly host: Pick<NodeJS.Process, "once" | "exitCode"> = process) {}

	onTestRunStart(): void {
		if (!this.reported) return;
		this.reported = false;
		this.host.once("exit", () => {
			if (this.reported) return;
			process.stderr.write("\nVitest ended before its report: some test files did not run. Treat this run as failed.\n");
			this.host.exitCode ||= 1;
		});
	}

	onTestRunEnd(): void {
		this.reported = true;
	}
}

/**
 * Adds both reporters next to whatever vitest resolved (default or agent, github-actions on
 * CI, or what `--reporter` asked for). Setting `reporters` in the config would replace them.
 */
export function testTierPlugin(repoRoot: string) {
	return {
		name: "dev3-test-tiers",
		configureVitest({ vitest }: { vitest: { config: { reporters: unknown[] } } }) {
			// Vitest calls this once per project on one list of reporters, and loads this module anew for each.
			const added = vitest.config.reporters.some((reporter) => (reporter as object).constructor.name === TestTierReporter.name);
			if (!added) vitest.config.reporters.push(new TestTierReporter(repoRoot), new ReportGuard());
		},
	};
}
