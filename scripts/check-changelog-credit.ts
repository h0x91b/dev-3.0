// CI gate: an external author's PR must add a changelog entry crediting them with this PR.
// Needs the pull_request merge checkout (HEAD^1 is the base tip) and fetch-depth 2.
// See decisions/2026/12/12/ci-check-external-pr-changelog-credit.md.

import { spawnSync } from "node:child_process";
import { DEFAULT_REPO, parseChangelogCredits } from "../src/shared/changelog-credits";
import { changelogKeyFromPath } from "../src/shared/update-changelog";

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
	if (author.toLowerCase() === "h0x91b") return { ok: true };

	const expectedLine = `Contributed by @${author} (${DEFAULT_REPO}#${prNumber})`;
	const howToFix = `Put this line on its own line at the end of the changelog entry this PR adds:\n\n${expectedLine}`;
	const expectedUrl = `https://github.com/${DEFAULT_REPO}/pull/${prNumber}`;

	const entries = addedEntries.filter((e) => changelogKeyFromPath(e.path) !== null);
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
		console.error(`::error::${escapeWorkflowData(`git ${args.join(" ")} failed: ${result.error?.message ?? result.stderr.trim()}`)}`);
		process.exit(1);
	}
	return result.stdout;
}

function main(): void {
	const author = requireEnv("PR_AUTHOR");
	const prNumber = requireEnv("PR_NUMBER");

	if (spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD^2"]).status !== 0) {
		console.error("::error::This check needs the pull_request merge checkout: HEAD must be a merge commit and HEAD^1 the base tip.");
		process.exit(1);
	}

	// On pull_request, checkout is the merge commit: HEAD^1 is the base tip, HEAD is base plus the PR.
	const added = git(["diff", "--name-only", "--no-renames", "--diff-filter=A", "HEAD^1", "HEAD", "--", "change-logs"])
		.split("\n")
		.filter(Boolean);
	const addedEntries = added.map((path) => ({ path, content: git(["show", `HEAD:${path}`]) }));

	const result = checkChangelogCredit({ author, prNumber, addedEntries });
	if (result.ok) {
		console.log(`Changelog credit check passed for @${author} (PR #${prNumber}).`);
		return;
	}
	console.error(`::error title=Changelog credit missing::${escapeWorkflowData(result.message)}`);
	process.exit(1);
}

if (import.meta.main) main();
