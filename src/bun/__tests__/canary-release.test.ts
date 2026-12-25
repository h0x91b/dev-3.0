/**
 * The rolling `canary` GitHub pre-release: what it may hand out, what it must never become,
 * and what the release body has to say.
 *
 * TWO FAILURES ARE SILENT AND EXPENSIVE, and everything here exists for one of them:
 *   1. The canary release becoming "Latest". `/releases/latest` is fetched by
 *      src/bun/rosetta.ts and linked by every download button on docs/index.html, so a canary
 *      wearing that badge sends unsigned builds of whatever main was at to casual visitors —
 *      with nothing red anywhere.
 *   2. The tag matching release.yml's filters. That workflow fires on `v*` and `test-*`; a
 *      canary tag inside either glob would start a full stable release on every publish,
 *      including the Homebrew cask edit.
 *
 * The pure rules are asserted against the module, the shell decisions against the script; the job
 * wiring is in workflow-release-publishing.test.ts.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { classifyCanaryArtifact } from "../../shared/canary-release";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

read("../../../.github/workflows/release.yml");
read("../../../scripts/publish-canary-release.ts");

describe("what may be attached to the canary release", () => {
	it("hands out the builds a person installs", () => {
		for (const name of [
			"canary-win-x64-dev-3.0-canary.zip",
			"canary-macos-arm64-dev-3.0.dmg",
			"canary-linux-x64-dev-3.0.tar.zst",
			"dev3-cli-macos-arm64.tar.gz",
		]) {
			expect(classifyCanaryArtifact(name), `${name} is a file a human installs and must be attached`).toEqual({
				upload: true,
			});
		}
	});

	// The manifest is how EVERY client discovers builds. A copy pinned to a release goes stale
	// the moment the next publish overwrites the bucket, and then two files with the same name
	// disagree about which build is current — with the wrong one served from the page a human
	// was pointed at.
	it("never attaches an update manifest (a second feed) or the Windows installer nothing has ever launched", () => {
		const verdict = classifyCanaryArtifact("canary-win-x64-update.json");
		expect(
			verdict.upload,
			"an *-update.json is being attached to the release. The app discovers builds through the S3 feed only; a copy on the release page is a second feed that is stale as soon as the next build publishes. Fix: keep the *-update.json rejection in classifyCanaryArtifact.",
		).toBe(false);

		// The one rule copied deliberately from release.yml, because the reason is the same on
		// both surfaces: nothing has ever launched the installer, so handing it out would put
		// the unvetted binary in front of users while the proven zip stayed decoration.
		expect(
			classifyCanaryArtifact("canary-win-x64-dev-3.0-canary-Setup-canary.zip").upload,
			"the self-extracting Windows installer is being attached. No job, test or proof has ever launched it — the launch proof spawns the tree inside the plain zip. Fix: keep the Setup rejection in classifyCanaryArtifact and grow verify:win-app-launch a second target before publishing it.",
		).toBe(false);
	});
});

