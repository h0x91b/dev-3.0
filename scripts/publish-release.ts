/**
 * The only thing that publishes a release, on either channel.
 *
 *   bun scripts/publish-release.ts --channel stable --tag v1.68.0 --sha <commit> --dir all-artifacts [--whats-new notes.md] [--dry-run]
 *
 * `--dry-run` verifies the files and stops before any remote is read or written. The order and the
 * rules are in release-publisher.ts; this file only connects them to aws, gh and git.
 */

import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { BundleIdentity } from "../src/shared/release-set";
import { LIMIT_FLOOR_MS, type RepeatOptions, run, runRepeatedly } from "./limited-command";
import { FEED_ROOT, readFeedObject } from "./release-bucket";
import { ensureGitSources } from "./windows-git-licenses/publish";
import { SOURCE_DIR, sourceBundleName } from "./windows-git-licenses/lib";
import { RELEASE_BASE_URL } from "../src/shared/release-feed";
import { prepareRelease, publishRelease, ReleaseError, type ReleaseRemotes } from "./release-publisher";

/** Archived files are read back all at once, only when a stable release is finished by a rerun. */
const DOWNLOAD_LIMIT_MS = 5 * 60_000;
/** Bandwidth is shared, so more at once would eat into each file's time limit. */
const PARALLEL_UPLOADS = 4;

async function must(what: string, command: string, args: string[], options: RepeatOptions = {}): Promise<string> {
	const last = await runRepeatedly(what, command, args, options);
	if (last.code !== 0) throw new ReleaseError(`${what} failed: ${last.stderr || last.stdout || `exit ${last.code}`}`);
	return last.stdout;
}

/** A call to a server that moves no big file. */
const ask = (what: string, command: string, args: string[], options: RepeatOptions = {}) => must(what, command, args, { limitMs: LIMIT_FLOOR_MS, ...options });

function realRemotes(work: string): ReleaseRemotes {
	const repo = process.env.GITHUB_REPOSITORY ?? "";
	const inRepo = (...args: string[]) => ["release", ...args, "--repo", repo];
	const notesFile = (notes: string) => {
		const path = join(work, "release-notes.md");
		writeFileSync(path, notes);
		return path;
	};
	return {
		log: (message) => console.log(message),
		read: async (key) => readFeedObject(key),
		async upload(dir, names, prefix) {
			// `cp`, never `sync`: sync skips a file of equal size, and a half-finished earlier attempt can leave one.
			// One command per file, so a stuck one is stopped and repeated alone.
			const waiting = [...names];
			const worker = async () => {
				for (let name = waiting.shift(); name; name = waiting.shift()) {
					const path = join(dir, name);
					const key = prefix ? `${prefix}/${name}` : name;
					try {
						await must(`uploading ${key} to the bucket`, "aws", ["s3", "cp", "--no-progress", path, `${FEED_ROOT}/${key}`], { bytes: statSync(path).size });
					} catch (error) {
						waiting.length = 0;
						throw error;
					}
				}
			};
			await Promise.all(Array.from({ length: PARALLEL_UPLOADS }, worker));
		},
		async download(prefix, names, dir) {
			await Promise.all(names.map((name) => must(`downloading ${name}`, "aws", ["s3", "cp", "--no-progress", `${FEED_ROOT}/${prefix}/${name}`, join(dir, name)], { limitMs: DOWNLOAD_LIMIT_MS })));
		},
		async readBundle(archive, versionJson) {
			const out = await must(`reading ${versionJson}`, "bash", ["-c", 'set -o pipefail; zstd -dcq "$1" | tar -xOf - "$2"', "bash", archive, versionJson]);
			return JSON.parse(out) as BundleIdentity;
		},
		async checkArchive(path) {
			if (path.endsWith(".gz")) await must("gzip -t", "gzip", ["-t", path]);
			else if (path.endsWith(".zip")) await must("unzip -t", "unzip", ["-tqq", path]);
		},
		async getRelease(tag) {
			const view = await runRepeatedly(`reading release ${tag}`, "gh", inRepo("view", tag, "--json", "isDraft,assets"), { limitMs: LIMIT_FLOOR_MS });
			if (view.code !== 0) {
				if (/release not found/i.test(view.stderr)) return null;
				throw new ReleaseError(`reading release ${tag} failed: ${view.stderr}`);
			}
			const body = JSON.parse(view.stdout) as { isDraft: boolean; assets: { name: string; digest?: string }[] };
			return { draft: body.isDraft, assets: Object.fromEntries(body.assets.map((a) => [a.name, a.digest ?? ""])) };
		},
		// Two drafts can share one tag, so a create whose answer was lost is left to the rerun, which looks first.
		createDraft: async (tag, notes) => void (await ask(`drafting release ${tag}`, "gh", inRepo("create", tag, "--draft", "--verify-tag", "--title", tag, "--notes-file", notesFile(notes)), { repeatHung: false })),
		uploadAsset: async (tag, path) => void (await must(`attaching ${basename(path)}`, "gh", inRepo("upload", tag, path, "--clobber"), { bytes: statSync(path).size })),
		async publishRelease(tag, notes) {
			const sources = `[Git for Windows: corresponding source](${RELEASE_BASE_URL}/${SOURCE_DIR}/${sourceBundleName()})`;
			await ask(`publishing release ${tag}`, "gh", inRepo("edit", tag, "--draft=false", "--latest", "--notes-file", notesFile(`${notes}\n${sources}\n`)));
		},
		async updateTap(files, message) {
			const url = process.env.HOMEBREW_TAP_URL;
			if (!url) throw new ReleaseError("HOMEBREW_TAP_URL is unset");
			const tap = join(work, "tap");
			// `rm` inside the attempt: a stopped clone leaves a directory the next one refuses.
			await ask("cloning the Homebrew tap", "bash", ["-c", 'rm -rf "$2" && exec git clone --quiet "$1" "$2"', "bash", url, tap]);
			for (const [path, content] of Object.entries(files)) {
				mkdirSync(dirname(join(tap, path)), { recursive: true });
				writeFileSync(join(tap, path), content);
			}
			await must("staging the tap", "git", ["add", "--", ...Object.keys(files)], { cwd: tap });
			if (!(await must("comparing the tap", "git", ["status", "--porcelain"], { cwd: tap }))) return;
			const author = ["-c", "user.name=github-actions[bot]", "-c", "user.email=github-actions[bot]@users.noreply.github.com"];
			await must("committing to the tap", "git", [...author, "commit", "--quiet", "-m", message], { cwd: tap });
			await ask("pushing the tap", "git", ["push", "--quiet", "origin", "HEAD:main"], { cwd: tap });
		},
		async refreshCanaryPage(dir) {
			const page = spawnSync(process.execPath, [join(import.meta.dir, "publish-canary-release.ts")], { stdio: "inherit", env: { ...process.env, DEV3_CANARY_ARTIFACT_DIR: dir } });
			if (page.status !== 0) throw new ReleaseError("the update is out on every platform, but its GitHub release page is not finished. Run this job again: nothing has to be built again");
		},
	};
}

const { values } = parseArgs({
	options: {
		channel: { type: "string" },
		tag: { type: "string" },
		sha: { type: "string" },
		dir: { type: "string" },
		"whats-new": { type: "string" },
		"dry-run": { type: "boolean", default: false },
	},
});
const { channel, tag, sha, dir } = values;
if ((channel !== "stable" && channel !== "canary") || !tag || !sha || !dir) {
	console.error("::error::usage: publish-release.ts --channel stable|canary --tag <tag> --sha <commit> --dir <artifacts> [--whats-new <file>] [--dry-run]");
	process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), "dev3-publish-"));
const request = { channel, tag, sha } as const;
const files = resolve(dir);
const remotes = realRemotes(work);
try {
	const ready = await prepareRelease(request, files, remotes, { dryRun: values["dry-run"] });
	let outcome: string;
	if (ready.publish) {
		await ensureGitSources(work);
		await publishRelease(request, ready.identity, files, values["whats-new"] ? readFileSync(values["whats-new"], "utf8") : "", remotes);
		outcome = `Published ${ready.identity.version} on every platform.`;
	} else {
		outcome = `Nothing published: ${ready.reason}.`;
	}
	console.log(`::notice::${outcome}`);
	if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${outcome}\n`);
} catch (error) {
	if (!(error instanceof ReleaseError)) throw error;
	console.error(`::error::${error.message.replaceAll("\n", "%0A")}`);
	process.exitCode = 1;
} finally {
	rmSync(work, { recursive: true, force: true });
}
