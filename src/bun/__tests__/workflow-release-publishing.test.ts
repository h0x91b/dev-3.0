/**
 * All platforms or nothing: on each channel ONE job publishes, and it waits for every build.
 *
 * What that job does, and in which order, is proven by running it (release-publisher.test.ts,
 * publish-release-cli.test.ts). These assertions pin the wiring no script can see.
 */

import { describe, expect, it } from "vitest";
import { CANARY_PLATFORMS } from "../../shared/canary-publish";
import { jobSteps, readWorkflow, workflowFiles, workflowJobs } from "./helpers/workflow-yaml";

const BUILDS = CANARY_PLATFORMS.map((p) => `build-${p.os}-${p.arch}`);
const CHANNELS = [
	{ file: "release.yml", job: "release", channel: "stable" },
	{ file: "canary-publish.yml", job: "publish", channel: "canary" },
] as const;

describe("nothing else publishes", () => {
	it("no workflow writes the bucket, a release or the tap by itself", () => {
		const writers = workflowFiles().flatMap((file) =>
			[...workflowJobs(readWorkflow(file))]
				.filter(([, body]) => /aws s3 (?:sync|cp|mv)\b|gh release (?:create|edit|upload)|git push/.test(body))
				.map(([job]) => `${file} job ${job}`),
		);
		expect(writers, "publish through scripts/publish-release.ts, which runs only when every platform is ready").toEqual([]);
	});

	it("the publisher is called from exactly the two gated jobs", () => {
		const callers = workflowFiles().flatMap((file) =>
			[...workflowJobs(readWorkflow(file))].filter(([, body]) => body.includes("publish-release.ts")).map(([job]) => `${file} ${job}`),
		);
		expect(callers.sort()).toEqual(CHANNELS.map((c) => `${c.file} ${c.job}`).sort());
	});
});

describe.each(CHANNELS)("$channel", ({ file, job, channel }) => {
	const jobs = workflowJobs(readWorkflow(file));
	const publisher = jobs.get(job) ?? "";
	const needs = (/^ {4}needs: \[(.+)\]$/m.exec(publisher)?.[1] ?? "").split(", ");

	it("waits for the Windows proof and every platform", () => {
		expect([...jobs.keys()].filter((name) => name.startsWith("build-")).sort()).toEqual([...BUILDS].sort());
		expect(needs).toEqual(expect.arrayContaining([...BUILDS, "windows-proof"]));
	});

	it("has no condition of its own, because any `if:` can outvote a failed build", () => {
		expect(publisher).not.toMatch(/^ {4}if:/m);
		for (const name of [...BUILDS, "windows-proof"]) expect(jobs.get(name), name).not.toMatch(/always\(\)|continue-on-error|failure\(\)|!cancelled/);
	});

	it("builds every platform for this channel, after the proof", () => {
		for (const name of BUILDS) {
			expect(jobs.get(name), name).toMatch(new RegExp(`^ {6}channel: ${channel}$`, "m"));
			expect(jobs.get(name), name).toMatch(/^ {4}needs:.*\bwindows-proof\b/m);
		}
	});

	it("never cancels a publish half-way, and does not hold a runner for hours", () => {
		expect(publisher).toMatch(/^ {6}cancel-in-progress: false$/m);
		expect(publisher).toMatch(/^ {4}timeout-minutes: \d+$/m);
	});

	it("collects the build artifacts only, not the unpacked tree of the Windows proof", () => {
		expect(publisher).toMatch(/pattern: artifacts-\*/);
	});

	it("is the only job that may write to the repository", () => {
		expect(readWorkflow(file)).toMatch(/^permissions:\n {2}contents: read$/m);
		expect([...jobs].filter(([, body]) => /contents: write/.test(body)).map(([name]) => name)).toEqual([job]);
	});
});

describe("a dry run", () => {
	const steps = jobSteps(workflowJobs(readWorkflow("release.yml")).get("release") ?? "");

	it("gives credentials only to the step that a version tag unlocks", () => {
		const armed = steps.filter((step) => /secrets\.|github\.token/.test(step));
		expect(armed).toHaveLength(1);
		expect(armed[0]).toMatch(/^ {8}if: needs\.prepare\.outputs\.publish == 'true'$/m);
	});

	it("does not redeploy the website, which follows every finished Release run", () => {
		const deploy = workflowJobs(readWorkflow("pages.yml")).get("deploy") ?? "";
		expect(deploy).toMatch(/^ {4}if: .*startsWith\(github\.event\.workflow_run\.head_branch, 'v'\)/m);
	});

	it("verifies the same files with the same command", () => {
		const dry = steps.filter((step) => step.includes("--dry-run"));
		expect(dry).toHaveLength(1);
		expect(dry[0]).toMatch(/^ {8}if: needs\.prepare\.outputs\.publish != 'true'$/m);
		expect(dry[0]).toContain("--dir all-artifacts");
	});
});

describe.each(["macos", "linux", "windows"])("release-build-%s.yml", (os) => {
	const build = workflowJobs(readWorkflow(`release-build-${os}.yml`)).get("build") ?? "";

	it("cannot publish, cannot swallow a failure and cannot hang for hours", () => {
		expect(build).not.toMatch(/AWS_|HOMEBREW/);
		expect(build).not.toMatch(/continue-on-error|\|\| echo "::warning/);
		expect(Number(/^ {4}timeout-minutes: (\d+)$/m.exec(build)?.[1])).toBeLessThanOrEqual(75);
	});
});

describe("Canary keeps moving", () => {
	const yaml = readWorkflow("canary-publish.yml");
	const jobs = workflowJobs(yaml);

	it("lets a newer commit overtake a stuck run: only publishing is serialized", () => {
		expect(yaml).not.toMatch(/^concurrency:/m);
		expect([...jobs].filter(([, body]) => /^ {4}concurrency:/m.test(body)).map(([name]) => name)).toEqual(["publish"]);
	});

	it("checks on every tick whether it is frozen, whatever happened to the build", () => {
		const freshness = jobs.get("freshness") ?? "";
		expect(freshness).toMatch(/^ {4}if: always\(\)/m);
		expect(freshness).toMatch(/issues: write/);
		expect(freshness).toContain("report-canary-freshness.ts");
	});
});
