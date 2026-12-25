/**
 * A tagged release must carry a Windows file a human can click, and it must say the build is
 * unsigned.
 *
 * What reaches the release page is proven by running the publisher (publish-release-cli.test.ts); that
 * a failed Windows build stops the release is in workflow-release-publishing.test.ts. Pinned here:
 * the build is called, for the right channel, and its own warning text travels with it.
 *
 * Read as raw text like every sibling workflow test (`yaml` is not a declared dependency), and
 * every message names the CAUSE and the FIX, because a text pin trips on harmless reshaping too.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RELEASE = readFileSync(fileURLToPath(new URL("../../../.github/workflows/release.yml", import.meta.url)), "utf8");
const WINDOWS_BUILD = readFileSync(
	fileURLToPath(new URL("../../../.github/workflows/release-build-windows.yml", import.meta.url)),
	"utf8",
);
const CANARY = readFileSync(
	fileURLToPath(new URL("../../../.github/workflows/canary-publish.yml", import.meta.url)),
	"utf8",
);

/** Job blocks under `jobs:`, comments dropped so a quoted command cannot be read as code. */
function jobs(yaml: string): Map<string, string> {
	const start = yaml.search(/^jobs:$/m);
	expect(start, "release.yml has no top-level `jobs:` key; this test cannot read it").toBeGreaterThanOrEqual(0);
	const found = new Map<string, string>();
	let name = "";
	let body: string[] = [];
	for (const line of yaml.slice(start).split(/\r?\n/)) {
		const header = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
		if (header) {
			if (name) found.set(name, body.join("\n"));
			name = header[1];
			body = [];
			continue;
		}
		if (name && !line.trim().startsWith("#")) body.push(line);
	}
	if (name) found.set(name, body.join("\n"));
	return found;
}

const RELEASE_JOBS = jobs(RELEASE);

describe("a tagged release builds Windows", () => {
	const win = RELEASE_JOBS.get("build-win-x64") ?? "";

	it("calls the Windows publishing leg", () => {
		expect(
			win,
			"release.yml has no `build-win-x64` job, so a tagged release produces no Windows file at all — the exact state v1.44.0 shipped in (two macOS DMGs, four CLI tarballs, nothing for Windows). Fix: call ./.github/workflows/release-build-windows.yml, shaped like the macOS and Linux callers. See decisions/2026/08/14/windows-zip-on-the-release-page.md.",
		).not.toBe("");
		expect(win, "the Windows leg must be the shared reusable workflow, not a second copy of the build steps in this file.").toMatch(
			/uses:\s*\.\/\.github\/workflows\/release-build-windows\.yml/,
		);
	});

	it("builds it for the stable channel, not canary", () => {
		expect(
			win,
			"a tagged release that passes `channel: canary` publishes `canary-win-x64-…` files, named for the channel canary clients poll, into a stable release — and the app bundle records the wrong channel with the run entirely green. Fix: `channel: stable`.",
		).toMatch(/^ {6}channel: stable$/m);
	});

	it("waits for it before cutting the release", () => {
		const release = RELEASE_JOBS.get("release") ?? "";
		expect(release, "the `release` job vanished from release.yml; this test needs it").not.toBe("");
		expect(
			release,
			"the `release` job does not list `build-win-x64` in its `needs:`, so the release body and its assets are produced BEFORE the Windows build finishes: the download step finds no zip, and the release publishes without Windows while every job goes green. Fix: add build-win-x64 to `needs:`.",
		).toMatch(/^ {4}needs:.*\bbuild-win-x64\b/m);
	});
});

/** Every caller must pass every required input, or GitHub fails the workflow at dispatch time. */
it("passes every input the Windows leg requires, from every caller", () => {
	const inputs = WINDOWS_BUILD.slice(WINDOWS_BUILD.search(/^ {4}inputs:$/m), WINDOWS_BUILD.search(/^jobs:$/m));
	const required = inputs.split(/^ {6}(?=[A-Za-z0-9_-]+:$)/m).slice(1).filter((input) => /^ {8}required: true$/m.test(input)).map((input) => input.slice(0, input.indexOf(":")));
	expect(required).toEqual(["arch", "runsOn", "channel", "tag"]);
	for (const yaml of [RELEASE, CANARY]) {
		const passed = [...(jobs(yaml).get("build-win-x64") ?? "").matchAll(/^ {6}([A-Za-z0-9_-]+):/gm)].map((match) => match[1]);
		expect(passed.sort()).toEqual([...required].sort());
	}
});

describe("the unsigned warning travels with the download", () => {
	it("takes the Windows section from the build job instead of writing it here", () => {
		const release = RELEASE_JOBS.get("release") ?? "";
		expect(
			release,
			"release.yml stopped collecting the Windows notes fragment, which means the Windows section is either gone or hand-written in this file. Hand-written is the dangerous one: this workflow runs on ubuntu and cannot know which executable the Windows launch proof spawned, so it can advertise an entry point nothing started. Fix: keep downloading `windows-release-notes-stable-*`.",
		).toMatch(/pattern: windows-release-notes-stable-\*/);
		expect(
			release,
			"the Windows download section must not be spelled out in this file — an entry point written here is a guess. Fix: let scripts/package-windows-launched-tree.ts render it from windows-app-launch-proof.json.",
		).not.toMatch(/launcher\.exe/);
	});

	it("has the build job publish that fragment", () => {
		expect(
			WINDOWS_BUILD,
			"release-build-windows.yml no longer uploads the release-notes fragment, so release.yml finds nothing to append and a tagged release ships a Windows zip with no instructions and no unsigned-launch warning — a user meeting an unexplained full-screen SmartScreen dialog reads it as a malware verdict. Fix: keep the `windows-release-notes-<channel>-<arch>` upload.",
		).toMatch(/name: windows-release-notes-/);
		expect(
			WINDOWS_BUILD,
			"the fragment upload lost `if-no-files-found: error`, so a run that rendered nothing uploads an empty artifact and the release silently omits Windows. Fix: restore it.",
		).toMatch(/windows-release-notes\.md\n\s+if-no-files-found: error/);
	});
});
