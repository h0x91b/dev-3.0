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
});

describe.each(CHANNELS)("$channel", ({ file, job }) => {
	const jobs = workflowJobs(readWorkflow(file));
	const publisher = jobs.get(job) ?? "";

	it("has no condition of its own, because any `if:` can outvote a failed build", () => {
		expect(publisher).not.toMatch(/^ {4}if:/m);
		for (const name of [...BUILDS, "windows-proof"]) expect(jobs.get(name), name).not.toMatch(/always\(\)|continue-on-error|failure\(\)|!cancelled/);
	});
});

describe("a dry run", () => {
	const steps = jobSteps(workflowJobs(readWorkflow("release.yml")).get("release") ?? "");

	it("gives credentials only to the step that a version tag unlocks", () => {
		const armed = steps.filter((step) => /secrets\.|github\.token/.test(step));
		expect(armed).toHaveLength(1);
		expect(armed[0]).toMatch(/^ {8}if: needs\.prepare\.outputs\.publish == 'true'$/m);
	});
});

