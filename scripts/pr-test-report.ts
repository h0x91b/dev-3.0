/**
 * CI report, never a gate: tests this PR adds against tests it removes, and the size of docs/ux.
 * The checkout is the PR's merge commit, so HEAD^1 is the base.
 * Why it only reports: decisions/2026/12/25/a-third-of-the-tests.md
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const UX_DOCS_WARN_KB = 353;
const base = process.argv[2] ?? "HEAD^1";

const git = spawnSync("git", ["diff", "--unified=0", "--no-renames", base, "HEAD", "--", "src", "scripts"], { encoding: "utf8", maxBuffer: 256 << 20 });
if (git.status !== 0) {
	console.log(`::warning title=Test report::could not read the diff against ${base}`);
	process.exit(0);
}

const count = { testsAdded: 0, testsRemoved: 0, testLinesAdded: 0, testLinesRemoved: 0, codeLinesAdded: 0 };
let inTest = false;
for (const line of git.stdout.split("\n")) {
	if (line.startsWith("diff --git ")) inTest = /__tests__\/|\.test\.tsx?$/.test(line);
	else if (/^(\+\+\+|---) /.test(line)) continue;
	else if (line.startsWith("+") || line.startsWith("-")) {
		const added = line.startsWith("+");
		if (!inTest) {
			if (added) count.codeLinesAdded++;
			continue;
		}
		count[added ? "testLinesAdded" : "testLinesRemoved"]++;
		if (/^.\s*(?:it|test)(?:\.\w+)*\(/.test(line)) count[added ? "testsAdded" : "testsRemoved"]++;
	}
}

const net = count.testsAdded - count.testsRemoved;
const summary =
	`Tests: +${count.testsAdded} −${count.testsRemoved} (net ${net}). ` +
	`Test lines: +${count.testLinesAdded} −${count.testLinesRemoved}. Product and script lines added: ${count.codeLinesAdded}.`;
const tooMany = net > 10 || (count.testLinesAdded - count.testLinesRemoved > 150 && count.testLinesAdded > 2 * count.codeLinesAdded);
console.log(`::${tooMany ? "warning" : "notice"} title=Tests added and removed::${summary}${tooMany ? " A fix needs one test, a feature a handful (AGENTS.md, Tests)." : ""}`);

const uxKb = Math.round(readdirSync("docs/ux").reduce((sum, name) => sum + statSync(join("docs/ux", name)).size, 0) / 1024);
if (uxKb > UX_DOCS_WARN_KB) console.log(`::warning title=docs/ux is ${uxKb} KB::ux-principal reads it whole for every feature; compact it to ${UX_DOCS_WARN_KB} KB or less.`);

if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Tests added and removed\n\n${summary}\n\ndocs/ux: ${uxKb} KB\n`);
