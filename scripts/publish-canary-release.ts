/**
 * Refreshes the rolling `canary` GitHub pre-release from the artifacts of one canary run.
 *
 * Thin on purpose, like decide-canary-publish.ts: every rule lives in
 * `src/shared/canary-release.ts` where it is unit tested, and this file only does the I/O —
 * read the artifacts, upload them, move the tag, edit the text, put the files in place.
 *
 * PRERELEASE AND NOT-LATEST ARE ASSERTED ON BOTH PATHS, create and edit. GitHub keeps
 * `/releases/latest` off prereleases, and that URL is load-bearing in two places outside CI:
 * `src/bun/rosetta.ts` hands it to a user on the wrong architecture, and the landing page's
 * download buttons point at it. A canary release that ever became Latest would send every
 * casual visitor an unsigned build of whatever main was at.
 *
 * ONE RUN, ONE COMMIT. publish-release.ts calls this only with every platform's files in hand, so
 * whatever the release carries beyond them is from an older build and is removed.
 */

import { linkSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	CANARY_RELEASE_TAG,
	classifyCanaryArtifact,
	platformOfArtifact,
	renderCanaryReleaseBody,
	type CanaryAssetEntry,
} from "../src/shared/canary-release";
import { LIMIT_FLOOR_MS, runRepeatedly, type RepeatOptions } from "./limited-command";

const artifactDir = process.env.DEV3_CANARY_ARTIFACT_DIR ?? "all-artifacts";
const repo = process.env.GITHUB_REPOSITORY ?? "";
const serverUrl = process.env.GITHUB_SERVER_URL ?? "https://github.com";
const runId = process.env.GITHUB_RUN_ID ?? "";
const sha = process.env.GITHUB_SHA ?? "";

for (const [name, value] of Object.entries({ GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: runId, GITHUB_SHA: sha })) {
	if (!value) {
		console.error(`::error::${name} is unset, so the release cannot say which run produced these bytes`);
		process.exit(1);
	}
}

const repoUrl = `${serverUrl}/${repo}`;

/** One `gh` invocation. Never throws on a non-zero exit — callers decide what a failure means. */
async function gh(args: string[], what: string, options: RepeatOptions = {}) {
	const result = await runRepeatedly(what, "gh", args, { limitMs: LIMIT_FLOOR_MS, ...options });
	return { ok: result.code === 0, stdout: result.stdout, stderr: result.stderr || `gh exited ${result.code}` };
}

async function ghOrDie(args: string[], what: string, options: RepeatOptions = {}) {
	const result = await gh(args, what, options);
	if (!result.ok) {
		console.error(`::error::${what} failed: ${result.stderr}`);
		process.exit(1);
	}
	return result.stdout;
}

// ── What this run actually built ────────────────────────────────────────────
const names = readdirSync(artifactDir).filter((name) => statSync(join(artifactDir, name)).isFile());

const uploads: string[] = [];
for (const name of names.sort()) {
	const verdict = classifyCanaryArtifact(name);
	if (verdict.upload) uploads.push(name);
	else console.log(`skip ${name} — ${verdict.reason}`);
}

// The version comes out of this run's own manifest, so the title cannot drift from the build.
const manifest = names.find((name) => name.endsWith("-update.json"));
if (!manifest) {
	console.error("::error::no *-update.json among the artifacts, so the canary version cannot be read");
	process.exit(1);
}
const { version } = JSON.parse(readFileSync(join(artifactDir, manifest), "utf8")) as { version: string };

// ── Does the rolling release exist yet? ─────────────────────────────────────
const existing = await gh(["release", "view", CANARY_RELEASE_TAG, "--repo", repo, "--json", "tagName"], "reading the Canary release");
if (!existing.ok && !/release not found/i.test(existing.stderr)) {
	console.error(`::error::reading the Canary release failed: ${existing.stderr}`);
	process.exit(1);
}
const releaseExists = existing.ok;

const builtAt = new Date().toISOString();
const assets: CanaryAssetEntry[] = uploads.map((asset) => ({
	asset,
	platform: platformOfArtifact(asset),
	sha,
	runId,
	builtAt,
}));

const notesPath = join(artifactDir, "canary-release-notes.md");
writeFileSync(notesPath, renderCanaryReleaseBody({ assets, version, repoUrl, generatedAt: builtAt }));
console.log("=== Release body ===");
console.log(readFileSync(notesPath, "utf8"));

// ── Attach the files beside the current ones ────────────────────────────────
// `gh release upload --clobber` deletes the old file and only then uploads the new one: on 2026-12-29 the
// Windows zip answered 404 for 125 seconds. So a file arrives under another name and takes over at the end.
const INCOMING = "incoming-";
if (!releaseExists) {
	await ghOrDie(
		[
			"release", "create", CANARY_RELEASE_TAG, "--repo", repo,
			"--target", sha,
			"--title", `Canary ${version}`,
			"--notes-file", notesPath,
			"--prerelease",
			"--latest=false",
		],
		`creating the ${CANARY_RELEASE_TAG} release`,
		{ repeatHung: false },
	);
}
const incomingDir = mkdtempSync(join(artifactDir, "incoming-"));
for (const asset of uploads) {
	const path = join(incomingDir, `${INCOMING}${asset}`);
	linkSync(join(artifactDir, asset), path);
	await ghOrDie(["release", "upload", CANARY_RELEASE_TAG, path, "--repo", repo, "--clobber"], `uploading ${asset}`, { bytes: statSync(path).size });
}

// ── Point the tag at this commit ────────────────────────────────────────────
// `gh release create --target` only creates a tag that does not exist yet; an existing tag
// would keep the release pinned to whatever commit it was first cut from, so the page would
// show an ever-staler source commit while the assets moved on.
//
// A REFUSED MOVE DOES NOT STOP THE PAGE: the tag only names the source link, every row of the body names
// its own commit, and the next Canary moves the tag anyway. GitHub answered 403 when a repeated publish
// "moved" it to where it already was: decisions/2026/12/26/canary-feed-before-its-release-page.md.
const tag = await gh(["api", `repos/${repo}/git/ref/tags/${CANARY_RELEASE_TAG}`, "--jq", ".object.sha"], "reading the Canary tag");
if (tag.ok && tag.stdout === sha) {
	console.log(`Tag ${CANARY_RELEASE_TAG} is already at ${sha.slice(0, 9)}`);
} else if (tag.ok) {
	const moved = await gh(
		["api", "-X", "PATCH", `repos/${repo}/git/refs/tags/${CANARY_RELEASE_TAG}`, "-f", `sha=${sha}`, "-F", "force=true"],
		`moving the ${CANARY_RELEASE_TAG} tag to ${sha.slice(0, 9)}`,
	);
	if (moved.ok) console.log(`Moved tag ${CANARY_RELEASE_TAG} → ${sha.slice(0, 9)}`);
	else console.log(`::warning title=Canary tag::the ${CANARY_RELEASE_TAG} tag stays at ${tag.stdout.slice(0, 9)}, only the files are refreshed: ${moved.stderr}`);
}

// ── Switch the page to this build ───────────────────────────────────────────
await ghOrDie(
	[
		"release", "edit", CANARY_RELEASE_TAG, "--repo", repo,
		"--title", `Canary ${version}`,
		"--notes-file", notesPath,
		// Re-asserted every run: if anything ever flips these by hand, the next publish puts
		// them back rather than leaving an unsigned build wearing the Latest badge.
		"--prerelease",
		"--latest=false",
	],
	`updating the ${CANARY_RELEASE_TAG} release`,
);

const listed = await ghOrDie(["release", "view", CANARY_RELEASE_TAG, "--repo", repo, "--json", "assets", "--jq", '.assets[] | .name + " " + .apiUrl'], "listing the Canary files");
const assetUrls = new Map(listed.split("\n").filter(Boolean).map((line) => line.split(" ") as [string, string]));

async function deleteAsset(name: string): Promise<void> {
	const url = assetUrls.get(name);
	if (!url) return;
	const deleted = await gh(["api", "-X", "DELETE", url], `removing ${name}`);
	// 404: an earlier attempt whose answer was lost already removed it.
	if (deleted.ok || /HTTP 404/.test(deleted.stderr)) return;
	console.error(`::error::removing ${name} failed: ${deleted.stderr}`);
	process.exit(1);
}

// The names are stable by design: one link in the app's own refusal message, one link in a bug report,
// and they keep resolving to the current canary. Each is gone only between these two calls.
for (const asset of uploads) {
	const incoming = assetUrls.get(`${INCOMING}${asset}`);
	if (!incoming) {
		console.error(`::error::${asset} was uploaded, but the release does not list it`);
		process.exit(1);
	}
	await deleteAsset(asset);
	await ghOrDie(["api", "-X", "PATCH", incoming, "-f", `name=${asset}`], `putting ${asset} in place`);
}

for (const stale of assetUrls.keys()) {
	if (uploads.includes(stale) || uploads.includes(stale.replace(INCOMING, ""))) continue;
	await deleteAsset(stale);
	console.log(`Removed ${stale}: this build does not carry it`);
}

console.log(`::notice::Canary ${version} is on ${repoUrl}/releases/tag/${CANARY_RELEASE_TAG} (pre-release, not Latest) with ${uploads.length} downloadable files`);
