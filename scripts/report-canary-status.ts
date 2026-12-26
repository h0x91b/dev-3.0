/**
 * Writes the outcome of a Canary run into its own Actions page. The wording is in
 * src/shared/canary-status.ts; this file reads what clients see (the public manifests) and this run's
 * jobs. It only reports, so a failed read is a warning and never turns a good Canary red.
 */

import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { CANARY_PLATFORMS, runToWaitFor, type WorkflowRun } from "../src/shared/canary-publish";
import { renderCanaryStatus, type CanaryStatus } from "../src/shared/canary-status";
import { RELEASE_BASE_URL } from "../src/shared/release-feed";

const repo = process.env.GITHUB_REPOSITORY ?? "";
const head = process.env.GITHUB_SHA ?? "";
const runId = Number(process.env.GITHUB_RUN_ID);
const feed = process.env.DEV3_CANARY_FEED ?? RELEASE_BASE_URL;

function api<T>(path: string, jq: string): T {
	const result = spawnSync("gh", ["api", `repos/${repo}/${path}`, "--jq", jq], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(`gh api ${path}: ${(result.stderr ?? "").trim() || result.error?.message}`);
	return JSON.parse(result.stdout) as T;
}

async function readStatus(): Promise<CanaryStatus> {
	const live = await Promise.all(
		CANARY_PLATFORMS.map(async ({ os, arch }) => {
			const response = await fetch(`${feed}/canary-${os}-${arch}-update.json?_=${Date.now()}`);
			if (!response.ok) throw new Error(`the ${os}-${arch} manifest answered ${response.status}`);
			return ((await response.json()) as { sha: string }).sha;
		}),
	);
	// Platforms differ only after a publish died between two manifests; the furthest behind counts.
	let behind = { liveSha: live[0], waiting: 0 };
	for (const liveSha of new Set(live)) {
		const waiting = api<number>(`compare/${liveSha}...${head}`, ".ahead_by");
		if (waiting > behind.waiting) behind = { liveSha, waiting };
	}
	const failed = api<CanaryStatus["failed"]>(`actions/runs/${runId}/jobs?per_page=100`, '[.jobs[] | select(.conclusion == "failure" or .conclusion == "cancelled" or .conclusion == "timed_out") | {id, name, url: .html_url}]');
	const runs = api<WorkflowRun[]>("actions/workflows/canary-publish.yml/runs?per_page=50", "[.workflow_runs[] | {id, status, startedAt: .run_started_at}]");
	const waitedFor = behind.waiting > 0 && failed.length === 0 ? runToWaitFor(runs, runId, Date.now()) : null;
	return { ...behind, headSha: head, failed, waitedFor, repoUrl: `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${repo}` };
}

try {
	const { level, line, summary } = renderCanaryStatus(await readStatus());
	console.log(`::${level} title=Canary::${line}`);
	if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
} catch (error) {
	console.log(`::warning title=Canary::the state of Canary could not be read: ${error instanceof Error ? error.message : String(error)}`);
}
