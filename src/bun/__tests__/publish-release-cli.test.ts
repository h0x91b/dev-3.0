/**
 * The publishing command itself, end to end: real zstd, tar, gzip, unzip and git against a bucket and
 * a GitHub that are directories, and a tap that is a local bare repository. No network.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectedFiles, releaseFiles } from "../../shared/release-set";
import { SOURCE_DIR, sourceBundleName } from "../../../scripts/windows-git-licenses/lib";
import { digest, releaseContents, type ReleaseFixture } from "./helpers/release-fixture";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SHA = "a".repeat(40);

const AWS = `#!/bin/bash
echo "aws $*" >> "$WORLD/calls"
if [ "$1 $2" = 's3api head-object' ]; then
  [ -s "$WORLD/s3/$4/$6" ] || { echo 'access denied' >&2; exit 1; }
  echo '{"ContentLength":42}'; exit 0
fi
[ "$1 $2" = "s3 cp" ] || exit 64
shift 2; recursive=
while [ "\${1#--}" != "$1" ]; do [ "$1" = --recursive ] && recursive=1; shift; done
at() { echo "\${1/#s3:\\/\\//$WORLD/s3/}"; }
src=$(at "$1"); dst=$2
if [ "$dst" = - ]; then
  [ -f "$src" ] || { echo "fatal error: An error occurred (404) when calling the HeadObject operation: Key does not exist" >&2; exit 1; }
  exec cat "$src"
fi
dst=$(at "$dst")
if [ -n "$recursive" ]; then mkdir -p "$dst"; cp "$src"/* "$dst"; else mkdir -p "$(dirname "$dst")"; cp "$src" "$dst"; fi
`;

const GH = `#!/bin/bash
echo "gh $*" >> "$WORLD/calls"
[ -n "$FAIL_ON" ] && [[ "$*" == *"$FAIL_ON"* ]] && { echo "HTTP 422: refused by the test" >&2; exit 1; }
[[ "$*" == *actions/workflows/canary-publish.yml/runs* ]] && { echo "$RUNS"; exit 0; }
if [ "$1" = api ]; then
  case "$3 $4" in
    "DELETE $WORLD/"*) rm "$4" ;;
    "PATCH $WORLD/"*) mv "$4" "$(dirname "$4")/\${6#name=}" ;;
  esac
  exit
fi
r="$WORLD/github/$3"
case "$2" in
  view)
    [ -d "$r" ] || { echo "release not found" >&2; exit 1; }
    if [[ "$*" == *apiUrl* ]]; then for f in "$r"/assets/*; do echo "$(basename "$f") $f"; done; exit 0; fi
    sep=; printf '{"isDraft":%s,"assets":[' "$(cat "$r/draft")"
    for f in "$r"/assets/*; do [ -f "$f" ] || continue
      printf '%s{"name":"%s","digest":"sha256:%s"}' "$sep" "$(basename "$f")" "$(shasum -a 256 "$f" | cut -d' ' -f1)"; sep=,
    done; echo ']}' ;;
  create) [ -d "$r" ] && { echo "already exists" >&2; exit 1; }
    mkdir -p "$r/assets"; [[ "$*" == *--draft* ]] && echo true > "$r/draft" || echo false > "$r/draft" ;;
  upload) cp "$4" "$r/assets/" ;;
  edit) [[ "$*" == *--draft=false* ]] && echo false > "$r/draft"
    while [ $# -gt 1 ]; do if [ "$1" = --notes-file ]; then cp "$2" "$r/notes"; break; fi; shift; done; exit 0 ;;
  *) exit 64 ;;
esac
`;

let world: string;
beforeEach(() => {
	world = mkdtempSync(join(tmpdir(), "dev3-publish-cli-"));
	for (const [name, body] of [["aws", AWS], ["gh", GH]]) {
		mkdirSync(join(world, "bin"), { recursive: true });
		writeFileSync(join(world, "bin", name), body);
		chmodSync(join(world, "bin", name), 0o755);
	}
	mkdirSync(bucket(SOURCE_DIR), { recursive: true });
	writeFileSync(bucket(`${SOURCE_DIR}/${sourceBundleName()}`), "corresponding source");
	const seed = join(world, "tap-seed");
	const git = (...args: string[]) => execFileSync("git", args, { cwd: seed, stdio: "pipe" });
	mkdirSync(seed);
	git("init", "-q", "-b", "main");
	writeFileSync(join(seed, "README.md"), "tap");
	git("add", ".");
	git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "seed");
	execFileSync("git", ["clone", "-q", "--bare", seed, join(world, "tap.git")]);
});
afterEach(() => rmSync(world, { recursive: true, force: true }));

/** The same files as the in-memory tests, packed as real archives. */
function build(fixture: ReleaseFixture): string {
	const dir = join(world, "files");
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir);
	const contents = releaseContents(fixture);
	for (const p of releaseFiles(fixture.channel)) {
		const tree = join(world, "tree", p.platform);
		mkdirSync(join(tree, dirname(p.versionJson)), { recursive: true });
		writeFileSync(join(tree, p.versionJson), contents[p.payload]);
		execFileSync("bash", ["-c", 'set -o pipefail; tar -cf - -C "$1" "$2" | zstd -q -o "$3"', "bash", tree, p.versionJson.split("/")[0], join(dir, p.payload)]);
		for (const name of p.downloads) {
			const plain = join(tree, "content");
			writeFileSync(plain, contents[name]);
			if (name.endsWith(".gz")) writeFileSync(join(dir, name), execFileSync("gzip", ["-c", plain]));
			else if (name.endsWith(".zip")) execFileSync("zip", ["-qj", join(dir, name), plain]);
			else writeFileSync(join(dir, name), contents[name]);
		}
		writeFileSync(join(dir, p.manifest), contents[p.manifest]);
	}
	if (fixture.channel === "stable") writeFileSync(join(dir, "windows-release-notes.md"), contents["windows-release-notes.md"]);
	return dir;
}

function publish(fixture: ReleaseFixture, tag: string, options: { args?: string[]; failOn?: string } = {}) {
	const dir = build(fixture);
	const result = spawnSync("bun", ["scripts/publish-release.ts", "--channel", fixture.channel, "--tag", tag, "--sha", fixture.sha, "--dir", dir, ...(options.args ?? [])], {
		cwd: ROOT,
		encoding: "utf8",
		env: {
			PATH: `${join(world, "bin")}:${process.env.PATH}`,
			HOME: world,
			TMPDIR: world,
			WORLD: world,
			FAIL_ON: options.failOn ?? "",
			GITHUB_REPOSITORY: "h0x91b/dev-3.0",
			GITHUB_SHA: fixture.sha,
			GITHUB_RUN_ID: "1",
			HOMEBREW_TAP_URL: join(world, "tap.git"),
		},
	});
	return { code: result.status, output: `${result.stdout}${result.stderr}` };
}

const bucket = (key: string) => join(world, "s3/h0x91b-releases/dev-3.0", key);
const bytes = (path: string) => readFileSync(path, "latin1");
const tapGit = (...args: string[]) => execFileSync("git", args, { cwd: join(world, "tap.git"), encoding: "utf8" });

describe.skipIf(process.platform === "win32")("publish-release.ts", () => {
	it("finishes a stable release whose first attempt died on GitHub, with the bytes archived first", () => {
		const fixture: ReleaseFixture = { channel: "stable", version: "1.68.0", sha: SHA, buildOrder: 200, build: "first" };
		const failed = publish(fixture, "v1.68.0", { failOn: "upload v1.68.0" });
		expect(failed.code, failed.output).toBe(1);
		expect(failed.output).toContain("::error::attaching");
		expect(existsSync(bucket("stable-macos-arm64-update.json")), "a failed release reached updater clients").toBe(false);
		expect(tapGit("log", "--oneline").trim().split("\n")).toHaveLength(1);
		const archived = bytes(bucket("v1.68.0/stable-macos-arm64-dev-3.0.dmg"));

		const rerun = publish({ ...fixture, build: "second" }, "v1.68.0");
		expect(rerun.code, rerun.output).toBe(0);
		expect(rerun.output).toContain("finishes it with the archived files");
		expect(bytes(bucket("v1.68.0/stable-macos-arm64-dev-3.0.dmg"))).toBe(archived);
		for (const p of releaseFiles("stable")) for (const name of [p.payload, p.manifest]) expect(bytes(bucket(name)), name).toBe(bytes(bucket(`v1.68.0/${name}`)));
		expect(readdirSync(bucket("v1.68.0")).sort()).toEqual([...expectedFiles("stable"), "release.json"].sort());
		expect(readFileSync(join(world, "github/v1.68.0/draft"), "utf8").trim()).toBe("false");
		expect(readdirSync(join(world, "github/v1.68.0/assets"))).toHaveLength(8);
		expect(bytes(join(world, "github/v1.68.0/notes"))).toContain(`${SOURCE_DIR}/${sourceBundleName()}`);
		expect(bytes(join(world, "calls"))).not.toMatch(/(?:s3 cp|put-object).*windows-git-sources/);
		expect(tapGit("log", "--format=%s").trim().split("\n")).toEqual(["Update dev3 to 1.68.0", "seed"]);
		expect(tapGit("show", "main:Casks/dev3.rb")).toContain(`sha256 "${digest(archived)}"`);
	}, 60_000);

	it("publishes no binaries if Git sources cannot be verified", () => {
		rmSync(bucket(`${SOURCE_DIR}/${sourceBundleName()}`));
		const fixture: ReleaseFixture = { channel: "stable", version: "1.68.0", sha: SHA, buildOrder: 200, build: "first" };
		const result = publish(fixture, "v1.68.0");
		expect(result.code, result.output).toBe(1);
		expect(result.output).toContain("access denied");
		expect(readdirSync(bucket(""))).toEqual([SOURCE_DIR]);
		expect(existsSync(join(world, "github"))).toBe(false);
	}, 60_000);

	it("fills the Canary page although GitHub refuses to move its tag", () => {
		const fixture: ReleaseFixture = { channel: "canary", version: `1.67.0+canary.${SHA.slice(0, 8)}`, sha: SHA, buildOrder: 200, build: "first" };
		const result = publish(fixture, SHA, { failOn: "git/refs/tags" });
		expect(result.code, result.output).toBe(0);
		expect(result.output).toContain("::warning title=Canary tag::");
		expect(readdirSync(join(world, "github/canary/assets"))).toContain("canary-win-x64-dev-3.0-canary.zip");
	}, 60_000);

	it("keeps every Canary download reachable until its replacement has arrived", () => {
		const first: ReleaseFixture = { channel: "canary", version: `1.67.0+canary.${SHA.slice(0, 8)}`, sha: SHA, buildOrder: 200, build: "first" };
		const assets = join(world, "github/canary/assets");
		const stored = () => Object.fromEntries(readdirSync(assets).filter((name) => !name.startsWith("incoming-")).map((name) => [name, bytes(join(assets, name))]));
		expect(publish(first, SHA).code).toBe(0);
		const before = stored();

		const sha = "b".repeat(40);
		const second: ReleaseFixture = { ...first, version: `1.67.0+canary.${sha.slice(0, 8)}`, sha, buildOrder: 201, build: "second" };
		const failed = publish(second, sha, { failOn: "canary-win-x64-dev-3.0-canary.zip --repo" });
		expect(failed.code, failed.output).toBe(1);
		expect(stored()).toEqual(before);

		// The feed already serves the second build, and a rerun of the same commit finishes the page.
		const rerun = publish(second, sha);
		expect(rerun.code, rerun.output).toBe(0);
		expect(readdirSync(assets).sort()).toEqual(Object.keys(before).sort());
		expect(bytes(join(world, "calls"))).not.toMatch(/(?:s3 cp|put-object|release upload).*PortableGit/);
		for (const [name, old] of Object.entries(before)) expect(bytes(join(assets, name)), name).not.toBe(old);
	}, 60_000);

	it("decides once for all platforms, and leaves a healthy older run alone", () => {
		const decide = (minutesAgo: number) => {
			const output = join(world, "output");
			rmSync(output, { force: true });
			const runs = JSON.stringify([{ id: 5, status: "in_progress", startedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString() }]);
			const result = spawnSync("bun", ["scripts/decide-canary-publish.ts"], {
				cwd: ROOT,
				encoding: "utf8",
				env: { PATH: `${join(world, "bin")}:${process.env.PATH}`, HOME: world, WORLD: world, FAIL_ON: "", RUNS: runs, GITHUB_REPOSITORY: "h0x91b/dev-3.0", GITHUB_SHA: SHA, GITHUB_RUN_ID: "6", GITHUB_OUTPUT: output },
			});
			expect(result.status, result.stderr).toBe(0);
			return readFileSync(output, "utf8").trim();
		};
		const serve = (platforms: { manifest: string }[], sha: string) => {
			mkdirSync(bucket(""), { recursive: true });
			for (const p of platforms) writeFileSync(bucket(p.manifest), JSON.stringify({ sha }));
		};
		serve(releaseFiles("canary"), SHA);
		expect(decide(90)).toBe("build=false\nidle=Nothing built: main has not moved");
		serve(releaseFiles("canary").slice(0, 1), "b".repeat(40));
		expect(decide(90)).toBe("build=true\nidle=");
		expect(decide(20)).toBe("build=false\nidle=Nothing built: run 5 is still going");
	}, 60_000);

	it("touches no remote in a dry run, and refuses an incomplete set", () => {
		const fixture: ReleaseFixture = { channel: "stable", version: "1.68.0", sha: SHA, buildOrder: 200, build: "first" };
		const dry = publish(fixture, "test-release", { args: ["--dry-run"] });
		expect(dry.code, dry.output).toBe(0);
		expect(dry.output).toContain("dry run");
		const mixed = publish({ ...fixture, sha: "b".repeat(40) }, "test-release", { args: ["--dry-run", "--sha", SHA] });
		expect(mixed.code, mixed.output).toBe(1);
		expect(mixed.output).toContain("was built from");
		expect(existsSync(join(world, "calls")), "a dry run called aws or gh").toBe(false);
	}, 60_000);
});
