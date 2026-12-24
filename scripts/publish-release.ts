/**
 * The only thing that publishes a release, on either channel.
 *
 *   bun scripts/publish-release.ts --channel stable --tag v1.68.0 --sha <commit> --dir all-artifacts [--whats-new notes.md] [--dry-run]
 *
 * `--dry-run` verifies the files and stops before any remote is read or written. The order and the
 * rules are in release-publisher.ts; this file only connects them to aws, gh and git.
 */

import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { BundleIdentity } from "../src/shared/release-set";
import { ciWarning, retryOnNetworkFailure } from "./network-retry";
import { FEED_ROOT, readFeedObject } from "./release-bucket";
import { prepareRelease, publishRelease, ReleaseError, stageFiles, type ReleaseRemotes } from "./release-publisher";

interface Outcome {
	code: number;
	stdout: string;
	stderr: string;
}

function run(command: string, args: string[], cwd?: string): Promise<Outcome> {
	return new Promise((done, fail) => {
		const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => (stdout += chunk));
		child.stderr.on("data", (chunk) => (stderr += chunk));
		child.on("error", fail);
		child.on("close", (code) => done({ code: code ?? 1, stdout: stdout.trim(), stderr: stderr.trim() }));
	});
}

async function must(what: string, command: string, args: string[], cwd?: string): Promise<string> {
	let last: Outcome = { code: 1, stdout: "", stderr: "" };
	await retryOnNetworkFailure(
		what,
		async () => {
			last = await run(command, args, cwd);
			return { exitCode: last.code, output: last.stderr };
		},
		{ sleep: (ms) => Bun.sleep(ms), warn: (message) => console.log(ciWarning(message)) },
	);
	if (last.code !== 0) throw new ReleaseError(`${what} failed: ${last.stderr || last.stdout || `exit ${last.code}`}`);
	return last.stdout;
}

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
			const stage = join(work, "stage");
			stageFiles(dir, names, stage);
			await must(`uploading ${names.length} files to ${prefix || "the feed root"}`, "aws", ["s3", "cp", "--recursive", "--no-progress", stage, `${FEED_ROOT}/${prefix ? `${prefix}/` : ""}`]);
		},
		async download(prefix, names, dir) {
			await Promise.all(names.map((name) => must(`downloading ${name}`, "aws", ["s3", "cp", "--no-progress", `${FEED_ROOT}/${prefix}/${name}`, join(dir, name)])));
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
			const view = await run("gh", inRepo("view", tag, "--json", "isDraft,assets"));
			if (view.code !== 0) {
				if (/release not found/i.test(view.stderr)) return null;
				throw new ReleaseError(`reading release ${tag} failed: ${view.stderr}`);
			}
			const body = JSON.parse(view.stdout) as { isDraft: boolean; assets: { name: string; digest?: string }[] };
			return { draft: body.isDraft, assets: Object.fromEntries(body.assets.map((a) => [a.name, a.digest ?? ""])) };
		},
		createDraft: async (tag, notes) => void (await must(`drafting release ${tag}`, "gh", inRepo("create", tag, "--draft", "--verify-tag", "--title", tag, "--notes-file", notesFile(notes)))),
		uploadAsset: async (tag, path) => void (await must(`attaching ${path}`, "gh", inRepo("upload", tag, path, "--clobber"))),
		publishRelease: async (tag, notes) => void (await must(`publishing release ${tag}`, "gh", inRepo("edit", tag, "--draft=false", "--latest", "--notes-file", notesFile(notes)))),
		async updateTap(files, message) {
			const url = process.env.HOMEBREW_TAP_URL;
			if (!url) throw new ReleaseError("HOMEBREW_TAP_URL is unset");
			const tap = join(work, "tap");
			rmSync(tap, { recursive: true, force: true });
			await must("cloning the Homebrew tap", "git", ["clone", "--quiet", url, tap]);
			for (const [path, content] of Object.entries(files)) {
				mkdirSync(dirname(join(tap, path)), { recursive: true });
				writeFileSync(join(tap, path), content);
			}
			await must("staging the tap", "git", ["add", "--", ...Object.keys(files)], tap);
			if (!(await must("comparing the tap", "git", ["status", "--porcelain"], tap))) return;
			const author = ["-c", "user.name=github-actions[bot]", "-c", "user.email=github-actions[bot]@users.noreply.github.com"];
			await must("committing to the tap", "git", [...author, "commit", "--quiet", "-m", message], tap);
			await must("pushing the tap", "git", ["push", "--quiet", "origin", "HEAD:main"], tap);
		},
		async refreshCanaryPage(dir) {
			const page = spawnSync(process.execPath, [join(import.meta.dir, "publish-canary-release.ts")], { stdio: "inherit", env: { ...process.env, DEV3_CANARY_ARTIFACT_DIR: dir } });
			if (page.status !== 0) throw new ReleaseError("refreshing the Canary release page failed");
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
