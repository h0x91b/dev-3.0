// CI gate: an external author's PR must add a changelog entry crediting them with this PR.
// Runs before `bun install`, so import nothing beyond src/shared/changelog-credits.ts.
// See decisions/2026/12/12/ci-check-external-pr-changelog-credit.md.

import { spawnSync } from "node:child_process";
import { DEFAULT_REPO, parseChangelogCredits } from "../src/shared/changelog-credits";

const MAINTAINER = "h0x91b";
const REPO_PR_URL = `https://github.com/${DEFAULT_REPO}/pull`;
// Mirrors scripts/generate-changelog.ts: an entry is `<type>-<slug>.md`, so the basename needs a dash.
const ENTRY_PATH_RE = /^change-logs\/\d{4}\/\d{2}\/\d{2}\/[^/-]+-[^/]+\.md$/;

export interface AddedEntry {
	path: string;
	content: string;
}

export type CreditCheckResult = { ok: true } | { ok: false; message: string };

export function checkChangelogCredit(input: {
	author: string;
	prNumber: number | string;
	addedEntries: AddedEntry[];
}): CreditCheckResult {
	const { author, addedEntries } = input;
	const prNumber = String(input.prNumber);
	if (author.toLowerCase() === MAINTAINER) return { ok: true };

	const expectedLine = `Contributed by @${author} (${DEFAULT_REPO}#${prNumber})`;
	const howToFix = `Put this line on its own line at the end of the changelog entry this PR adds:\n\n${expectedLine}`;
	const expectedUrl = `${REPO_PR_URL}/${prNumber}`;

	const entries = addedEntries.filter((e) => ENTRY_PATH_RE.test(e.path));
	if (entries.length === 0) {
		return {
			ok: false,
			message: `This PR by external author @${author} adds no changelog entry (change-logs/YYYY/MM/DD/<type>-<slug>.md).\n${howToFix}`,
		};
	}

	const found: string[] = [];
	for (const entry of entries) {
		const { contributedBy, prUrl } = parseChangelogCredits(entry.content).credits;
		if (!contributedBy) continue;
		if (contributedBy.toLowerCase() === author.toLowerCase() && prUrl === expectedUrl) return { ok: true };
		found.push(`  ${entry.path}: credit for @${contributedBy}, PR ${prUrl ?? "(no PR number)"}`);
	}

	if (found.length === 0) {
		return {
			ok: false,
			message: `The changelog entries added by this PR have no "Contributed by" credit:\n${entries.map((e) => `  ${e.path}`).join("\n")}\n${howToFix}`,
		};
	}
	return {
		ok: false,
		message: `No added changelog entry credits @${author} for PR ${expectedUrl}. Found:\n${found.join("\n")}\n${howToFix}`,
	};
}

function escapeWorkflowData(text: string): string {
	return text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function requireEnv(name: string): string {
	const value = process.env[name];
	if (!value) {
		console.error(`::error::${name} is not set; this script reads the pull request from the GitHub event`);
		process.exit(1);
	}
	return value;
}

function git(args: string[]): string {
	const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	if (result.error || result.status !== 0) {
		console.error(`::error::git ${args.join(" ")} failed: ${result.error?.message ?? result.stderr.trim()}`);
		process.exit(1);
	}
	return result.stdout;
}

function main(): void {
	const author = requireEnv("PR_AUTHOR");
	const prNumber = requireEnv("PR_NUMBER");
	const base = requireEnv("BASE_SHA");
	const head = requireEnv("HEAD_SHA");

	const added = git(["diff", "--name-status", "--no-renames", "--diff-filter=A", base, head, "--", "change-logs"])
		.split("\n")
		.filter(Boolean)
		.map((line) => line.split("\t")[1])
		.filter((path): path is string => Boolean(path));
	const addedEntries = added.map((path) => ({ path, content: git(["show", `${head}:${path}`]) }));

	const result = checkChangelogCredit({ author, prNumber, addedEntries });
	if (result.ok) {
		console.log(`Changelog credit check passed for @${author} (PR #${prNumber}).`);
		return;
	}
	console.error(`::error title=Changelog credit missing::${escapeWorkflowData(result.message)}`);
	process.exit(1);
}

if (import.meta.main) main();
