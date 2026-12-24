/**
 * Keeps one GitHub issue open while Canary is frozen. The rules are in src/shared/canary-freshness.ts;
 * this file reads what clients see (the public manifests) and what the workflow did (the Actions API).
 */

import { spawnSync } from "node:child_process";
import { FROZEN_LABEL, isFrozen, renderFrozenIssue, type CanaryState } from "../src/shared/canary-freshness";
import { CANARY_PLATFORMS, stuckRuns, type WorkflowRun } from "../src/shared/canary-publish";
import { RELEASE_BASE_URL } from "../src/shared/release-feed";

const repo = process.env.GITHUB_REPOSITORY ?? "";
const head = process.env.GITHUB_SHA ?? "";
const repoUrl = `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${repo}`;
const feed = process.env.DEV3_CANARY_FEED ?? RELEASE_BASE_URL;

function gh(...args: string[]): string {
	const result = spawnSync("gh", args, { encoding: "utf8" });
	if (result.status !== 0) {
		console.error(`::error::gh ${args.slice(0, 2).join(" ")} failed: ${(result.stderr ?? "").trim() || result.error?.message}`);
		process.exit(1);
	}
	return result.stdout.trim();
}

const live = new Set(
	await Promise.all(
		CANARY_PLATFORMS.map(async ({ os, arch }) => {
			const response = await fetch(`${feed}/canary-${os}-${arch}-update.json?_=${Date.now()}`);
			if (!response.ok) throw new Error(`the ${os}-${arch} manifest answered ${response.status}`);
			return ((await response.json()) as { sha: string }).sha;
		}),
	),
);

let behind = { sha: head, waiting: 0, since: null as string | null };
for (const sha of live) {
	const compared = JSON.parse(gh("api", `repos/${repo}/compare/${sha}...${head}`, "--jq", "{waiting: .total_commits, since: .commits[0].commit.committer.date}")) as { waiting: number; since: string | null };
	if (compared.waiting > behind.waiting) behind = { sha, ...compared };
}

const runs = JSON.parse(gh("api", `repos/${repo}/actions/workflows/canary-publish.yml/runs?branch=main&per_page=50`, "--jq", "[.workflow_runs[] | {id, status, conclusion, startedAt: .run_started_at}]")) as (WorkflowRun & { conclusion: string | null })[];
const ownId = Number(process.env.GITHUB_RUN_ID);

function failedJobs(): CanaryState["failed"] {
	for (const run of runs) {
		if (behind.since && Date.parse(run.startedAt) < Date.parse(behind.since)) break;
		if (run.id !== ownId && !["failure", "cancelled", "timed_out"].includes(run.conclusion ?? "")) continue;
		const jobs = gh("api", `repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`, "--jq", '[.jobs[] | select(.conclusion == "failure" or .conclusion == "cancelled" or .conclusion == "timed_out") | {name, url: .html_url}]');
		const failed = JSON.parse(jobs) as CanaryState["failed"];
		if (failed.length > 0) return failed;
	}
	return [];
}

const state: CanaryState = {
	waiting: behind.waiting,
	since: behind.since,
	liveSha: behind.sha,
	headSha: head,
	failed: [],
	stuckRuns: stuckRuns(runs, ownId, Date.now()).map((id) => `${repoUrl}/actions/runs/${id}`),
	repoUrl,
};
const open = JSON.parse(gh("issue", "list", "--repo", repo, "--label", FROZEN_LABEL, "--state", "open", "--json", "number,body")) as { number: number; body: string }[];

if (!isFrozen(state, Date.now())) {
	console.log(state.waiting === 0 ? "Canary is at main" : `${state.waiting} commits wait since ${state.since}: within the normal delay`);
	// The wait of an unpublished commit only grows, so an open issue gets here only after a new Canary.
	for (const issue of open) gh("issue", "close", String(issue.number), "--repo", repo, "--comment", `A new Canary is out: every platform serves ${behind.sha.slice(0, 9)}.`);
} else {
	const issue = renderFrozenIssue({ ...state, failed: failedJobs() });
	console.log(`::warning::${issue.title}: ${state.waiting} commits wait since ${state.since}`);
	if (open.length === 0) {
		gh("label", "create", FROZEN_LABEL, "--repo", repo, "--force", "--color", "B60205", "--description", "No Canary is coming out");
		console.log(gh("issue", "create", "--repo", repo, "--title", issue.title, "--label", FROZEN_LABEL, "--body", issue.body));
	} else if (open[0].body.trim() !== issue.body.trim()) {
		gh("issue", "edit", String(open[0].number), "--repo", repo, "--body", issue.body);
	}
}
