/**
 * Refreshes the rolling `canary` GitHub pre-release from the artifacts of one canary run.
 *
 * Thin on purpose, like decide-canary-publish.ts: every rule lives in
 * `src/shared/canary-release.ts` where it is unit tested, and this file only does the I/O —
 * read the artifacts, move the tag, create-or-edit the release, upload the files.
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

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
	CANARY_RELEASE_TAG,
	classifyCanaryArtifact,
	platformOfArtifact,
	renderCanaryReleaseBody,
	type CanaryAssetEntry,
} from "../src/shared/canary-release";
import { ciWarning, retryOnNetworkFailure } from "./network-retry";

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
function gh(args: string[], stdin?: string) {
	const result = spawnSync("gh", args, { encoding: "utf8", input: stdin });
	return {
		ok: result.status === 0,
		stdout: (result.stdout ?? "").trim(),
		stderr: (result.stderr ?? "").trim() || `gh exited ${result.status}`,
	};
}

function ghOrDie(args: string[], what: string) {
	const result = gh(args);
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
const existing = gh(["release", "view", CANARY_RELEASE_TAG, "--repo", repo, "--json", "assets", "--jq", ".assets[].name"]);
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

// ── Point the tag at this commit ────────────────────────────────────────────
// `gh release create --target` only creates a tag that does not exist yet; an existing tag
// would keep the release pinned to whatever commit it was first cut from, so the page would
// show an ever-staler source commit while the assets moved on.
if (gh(["api", `repos/${repo}/git/ref/tags/${CANARY_RELEASE_TAG}`]).ok) {
	ghOrDie(
		["api", "-X", "PATCH", `repos/${repo}/git/refs/tags/${CANARY_RELEASE_TAG}`, "-f", `sha=${sha}`, "-F", "force=true"],
		`moving the ${CANARY_RELEASE_TAG} tag to ${sha.slice(0, 9)}`,
	);
	console.log(`Moved tag ${CANARY_RELEASE_TAG} → ${sha.slice(0, 9)}`);
}

// ── Create or refresh the release ───────────────────────────────────────────
if (releaseExists) {
	ghOrDie(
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
} else {
	ghOrDie(
		[
			"release", "create", CANARY_RELEASE_TAG, "--repo", repo,
			"--target", sha,
			"--title", `Canary ${version}`,
			"--notes-file", notesPath,
			"--prerelease",
			"--latest=false",
		],
		`creating the ${CANARY_RELEASE_TAG} release`,
	);
}

// ── Attach the files ────────────────────────────────────────────────────────
// `--clobber` because the names are stable by design: one link in the app's own refusal
// message, one link in a bug report, and they keep resolving to the current canary.
// A 5xx from the upload API is GitHub's, not ours; `--clobber` makes a retry safe.
for (const asset of uploads) {
	const args = ["release", "upload", CANARY_RELEASE_TAG, join(artifactDir, asset), "--repo", repo, "--clobber"];
	let lastError = "";
	const code = await retryOnNetworkFailure(`uploading ${asset}`, async () => {
		const result = gh(args);
		lastError = result.stderr;
		return { exitCode: result.ok ? 0 : 1, output: result.stderr };
	}, { sleep: (ms) => Bun.sleep(ms), warn: (message) => console.log(ciWarning(message)) });
	if (code !== 0) {
		console.error(`::error::uploading ${asset} failed: ${lastError}`);
		process.exit(1);
	}
	console.log(`Uploaded ${asset}`);
}

for (const stale of existing.ok ? existing.stdout.split("\n").filter((name) => name && !uploads.includes(name)) : []) {
	ghOrDie(["release", "delete-asset", CANARY_RELEASE_TAG, stale, "--repo", repo, "--yes"], `removing ${stale}`);
	console.log(`Removed ${stale}: this build does not carry it`);
}

console.log(`::notice::Canary ${version} is on ${repoUrl}/releases/tag/${CANARY_RELEASE_TAG} (pre-release, not Latest) with ${uploads.length} downloadable files`);
