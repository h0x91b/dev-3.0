/**
 * The hourly publisher's skip decision. Every branch here is a way to waste a full
 * sign-and-notarize cycle, or to stop publishing entirely, without anything going red.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { decidePlatformPublish } from "../../shared/canary-publish";

const HEAD = "35c68a90fbf37fde8c9288976e30d7a8d5b329e5";

readFileSync(
	fileURLToPath(new URL("../../../.github/workflows/canary-publish.yml", import.meta.url)),
	"utf8",
);

describe("deciding whether a platform needs an canary build", () => {
	it("builds when no manifest has ever been published, and skips when it is already at this commit", () => {
		expect(decidePlatformPublish({ kind: "absent" }, HEAD)).toEqual({
			build: true,
			reason: "no canary manifest has ever been published for this platform",
		});
		const decision = decidePlatformPublish({ kind: "present", body: JSON.stringify({ sha: HEAD }) }, HEAD);
		expect(
			decision,
			"an unchanged main must SKIP. If this builds, the cron signs and notarizes a full release every hour for no change.",
		).toMatchObject({ build: false });
	});

	// THE TRAP, and it is why `absent` is a separate kind rather than an HTTP status. On this
	// bucket a GET for a nonexistent key answers 403 AccessDenied, because anonymous callers
	// have no s3:ListBucket — measured against the live bucket, invented key included.
	// Mapping that to "absent" would rebuild everything hourly forever after a policy change;
	// mapping it to "present" would stop publishing forever. Only a probe that can PROVE
	// absence may say so.
	it("FAILS on an undecidable read rather than treating it as never-published", () => {
		const decision = decidePlatformPublish({ kind: "undecidable", detail: "403 AccessDenied" }, HEAD);
		expect(
			decision,
			"an undecidable read must be an ERROR, never a build. A missing key on this bucket answers 403 to an anonymous caller, so treating an unproven absence as absent turns one bucket-policy change into a full sign-and-notarize cycle every hour, forever.",
		).toMatchObject({ error: expect.stringContaining("403 AccessDenied") });
		// A server error fails too, quoting what it actually saw, so absent and unreachable stay distinguishable.
		const serverError = decidePlatformPublish({ kind: "undecidable", detail: "500 Internal Error" }, HEAD);
		expect(
			"error" in serverError && serverError.error,
			"the failure must quote the probe's own words. Without them the operator cannot tell a transient outage from a permissions change, which are the two causes and have different fixes.",
		).toContain("500 Internal Error");
		// It names s3:ListBucket, because that is the fix for the likely cause.
		expect(
			"error" in decision && decision.error,
			"the undecidable failure must name the permission that makes absence provable. Without it the operator reads 'could not be read', checks that the bucket is up, finds it is, and has nowhere to go next.",
		).toContain("s3:ListBucket");
	});

	it("FAILS on a manifest that is not JSON, because a truncated manifest means a broken publish", () => {
		expect(decidePlatformPublish({ kind: "present", body: "<?xml version" }, HEAD)).toMatchObject({
			error: expect.stringContaining("not valid JSON"),
		});
	});
});

