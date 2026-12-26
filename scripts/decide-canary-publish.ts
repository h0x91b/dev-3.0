/**
 * Decides whether this Canary run builds: yes when any platform's feed is not at this commit, unless
 * an older run is still building. All platforms build or none does.
 *
 * THE READ IS AUTHENTICATED, and that is not an implementation detail: the bucket grants no anonymous
 * `s3:ListBucket`, so an anonymous GET answers 403 for a missing key and the first publish of a
 * platform would never happen. With the publishing credentials a missing key answers 404.
 */

import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { decidePlatformPublish, CANARY_PLATFORMS, runToWaitFor, type WorkflowRun } from "../src/shared/canary-publish";
import { readFeedObject } from "./release-bucket";

const headSha = process.env.GITHUB_SHA ?? "";
if (!headSha) {
	console.error("::error::GITHUB_SHA is unset, so there is nothing to compare the feed against");
	process.exit(1);
}

/**
 * Bootstrap escape, used when the feed genuinely has nothing yet and a human says so.
 * Deliberately NOT a code path that can decide on its own: it is a `workflow_dispatch`
 * input, so pressing it is an act, and the run says loudly that nothing was compared.
 */
const forced = process.env.FORCE_PUBLISH === "true";

/** Recent runs of this workflow. An unreadable list costs a duplicate build, never a missed one. */
function recentRuns(): WorkflowRun[] {
	const result = spawnSync("gh", ["api", `repos/${process.env.GITHUB_REPOSITORY}/actions/workflows/canary-publish.yml/runs?per_page=50`, "--jq", "[.workflow_runs[] | {id, status, startedAt: .run_started_at}]"], { encoding: "utf8" });
	if (result.status === 0) return JSON.parse(result.stdout) as WorkflowRun[];
	console.log(`::warning::could not list the Canary runs, so two may build at once: ${(result.stderr ?? "").trim()}`);
	return [];
}

const outputPath = process.env.GITHUB_OUTPUT;
let failures = 0;
let behind = 0;

for (const { os, arch } of CANARY_PLATFORMS) {
	const key = `${os}-${arch}`;
	const decision = forced
		? ({ build: true, reason: "forced by workflow_dispatch — the feed was NOT compared" } as const)
		: decidePlatformPublish(readFeedObject(`canary-${key}-update.json`), headSha);

	if ("error" in decision) {
		console.error(`::error::${key}: ${decision.error}`);
		failures++;
		continue;
	}
	console.log(`${key}: ${decision.build ? "behind" : "current"} — ${decision.reason}`);
	if (decision.build) behind++;
}

if (failures > 0) {
	console.error(`::error::${failures} of ${CANARY_PLATFORMS.length} platforms could not be decided — refusing to publish on a guess`);
	process.exit(1);
}
if (forced) {
	console.log("::warning::FORCED publish — every platform builds and nothing was compared against the feed. Use this only to seed a channel that has never published.");
}

const other = behind > 0 && !forced ? runToWaitFor(recentRuns(), Number(process.env.GITHUB_RUN_ID), Date.now()) : null;
const idle = other ? `Nothing built: run ${other} is still going` : behind === 0 ? "Nothing built: main has not moved" : "";
if (idle) console.log(`::notice::${idle}`);
// `idle` names the last job of the run, so a green run that built nothing says so in its job list.
if (outputPath) appendFileSync(outputPath, `build=${!idle}\nidle=${idle}\n`);
