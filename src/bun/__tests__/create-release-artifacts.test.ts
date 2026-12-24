import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";


const SCRIPT_PATH = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"../../../scripts/create-release-artifacts.sh",
);

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

// Each case spawns bash and bun several times, which a loaded machine stretches past 5 s.
vi.setConfig({ testTimeout: 30_000 });

describe("create-release-artifacts.sh", () => {
	// The channel is REQUIRED and deliberately not defaulted. It prefixes every artifact
	// name and the update manifest, so a default would let a future caller publish one
	// channel's build into the other channel's feed with every test still green — an
	// omission that reads as a valid choice.
	//
	// `unstable` on purpose: it is the name this channel USED to have, so it is the exact
	// string a stale caller, an old workflow copy or a half-applied rename would pass.
	//
	// `windows` is the word every runner label, workflow filename and English sentence uses,
	// and it is the wrong one: the in-app updater fetches `{channel}-win-{arch}-update.json`
	// (getPlatformPrefix, src/bun/updater.ts). Before the guard, an unknown OS fell through to
	// the linux branch and produced a flawless `canary-windows-x64-update.json` that no client
	// ever asks for — green run, files in the bucket, nobody updated.
	it("refuses a missing channel, a channel it does not publish, and the os 'windows'", () => {
		const tempDir = mkdtempSync(join(tmpdir(), "dev3-release-artifacts-"));
		tempDirs.push(tempDir);
		const cases: Array<{ args: string[]; error: RegExp; why: string }> = [
			{
				args: ["macos", "arm64"],
				error: /missing <channel> argument/,
				why: "the script must FAIL when <channel> is missing. Fix: keep the `${3:?...}` guard in scripts/create-release-artifacts.sh — do not give CHANNEL a default, or an omitted argument silently publishes into the wrong channel's feed. The failure must name the missing argument AND what it prevents.",
			},
			{
				args: ["macos", "arm64", "unstable"],
				error: /unknown channel 'unstable'/,
				why: "an unknown channel must fail. Otherwise the script happily writes `unstable-macos-arm64-*` artifacts that no client ever asks for — and since that was this channel's previous name, a caller left behind by the rename would publish into a feed nobody polls, with the run green.",
			},
			{
				args: ["windows", "x64", "canary"],
				error: /unknown os 'windows'/,
				why: "an unknown os must fail. Falling through to the linux branch names every artifact `canary-windows-x64-*`, which is well-formed, published, and invisible to every client.",
			},
		];
		for (const c of cases) {
			const result = spawnSync("bash", [SCRIPT_PATH, ...c.args], { cwd: tempDir, encoding: "utf8" });
			expect(result.status, c.why).not.toBe(0);
			expect(`${result.stdout}${result.stderr}`, c.why).toMatch(c.error);
		}
	});

	/** What a finished electrobun build leaves in ./artifacts; contents are opaque, the script only copies them. */
	function stageArtifacts(dir: string, os: "macos" | "linux" | "win", channel: "stable" | "canary") {
		const app = channel === "stable" ? "dev-3.0" : "dev-3.0-canary";
		const prefix = `${channel}-${os}-x64`;
		mkdirSync(join(dir, "artifacts"), { recursive: true });
		const files: Record<string, string> = {
			[`${prefix}-${app}${os === "macos" ? ".app" : ""}.tar.zst`]: "archive",
			[`${prefix}-update.json`]: JSON.stringify({ version: "1.42.3", hash: "bundlehash" }),
			...(os === "macos" ? { [`${prefix}-${app}.dmg`]: "notarized dmg" } : {}),
			...(os === "linux" ? { [`${prefix}-${app}Setup.tar.gz`]: "installer" } : {}),
		};
		for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, "artifacts", name), body);
		return Object.keys(files);
	}

	it.each(["macos", "linux", "win"] as const)("refuses a %s build with any file missing, and names it", (os) => {
		const seed = mkdtempSync(join(tmpdir(), "dev3-release-artifacts-"));
		tempDirs.push(seed);
		for (const missing of stageArtifacts(seed, os, "stable")) {
			const dir = mkdtempSync(join(tmpdir(), "dev3-release-artifacts-"));
			tempDirs.push(dir);
			stageArtifacts(dir, os, "stable");
			rmSync(join(dir, "artifacts", missing));
			// The leftovers of a failed build: packing these is how un-notarized disk images shipped.
			mkdirSync(join(dir, "build", `stable-${os}-x64`), { recursive: true });
			writeFileSync(join(dir, "build", `stable-${os}-x64`, "dev-3.0.app.tar"), "leftover");
			const result = spawnSync("bash", [SCRIPT_PATH, os, "x64", "stable"], { cwd: dir, encoding: "utf8" });
			expect(result.status, `${missing} was missing and the build was packed anyway`).not.toBe(0);
			expect(result.stderr).toContain("the build did not finish");
			expect(existsSync(join(dir, `artifacts-${os}-x64`, `stable-${os}-x64-update.json`))).toBe(false);
		}
	});

	it("ships electrobun's own notarized disk image under the public name", () => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-release-artifacts-"));
		tempDirs.push(dir);
		stageArtifacts(dir, "macos", "canary");
		const result = spawnSync("bash", [SCRIPT_PATH, "macos", "x64", "canary"], { cwd: dir, encoding: "utf8" });
		expect(result.status, result.stderr).toBe(0);
		expect(readFileSync(join(dir, "artifacts-macos-x64", "canary-macos-x64-dev-3.0.dmg"), "utf8")).toBe("notarized dmg");
		expect(existsSync(join(dir, "artifacts-macos-x64", "canary-macos-x64-dev-3.0-canary.app.tar.zst"))).toBe(true);
	});

	// THE CANARY VERSION SUFFIX, ASSERTED ON THE FILE THIS SCRIPT WRITES.
	//
	// `canaryDisplayVersion()` shipped with a passing unit test and ZERO production callers,
	// so every published canary manifest carried a bare `1.42.3` and told the user a build
	// off main was the stable release. A unit test on the helper cannot see that — it is the
	// same shape as the three guards that asserted a vendored patch nobody executed. So this
	// runs the script and reads the manifest, and the control run in the same test is what
	// proves the suffix is canary-only rather than always-on.
	function stageBundleAndRun(channel: "stable" | "canary") {
		const tempDir = mkdtempSync(join(tmpdir(), "dev3-release-artifacts-"));
		tempDirs.push(tempDir);
		// A real git repo: BUILD_SHA falls back to the literal "unknown" outside one, which
		// would make the suffix assertion pass on a string no build ever produces.
		for (const args of [["init"], ["commit", "--allow-empty", "-m", "seed"]]) {
			spawnSync("git", args, {
				cwd: tempDir,
				encoding: "utf8",
				env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
			});
		}
		const sha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: tempDir, encoding: "utf8" }).stdout.trim();

		stageArtifacts(tempDir, "linux", channel);
		const result = spawnSync("bash", [SCRIPT_PATH, "linux", "x64", channel], { cwd: tempDir, encoding: "utf8" });
		const manifestPath = join(tempDir, "artifacts-linux-x64", `${channel}-linux-x64-update.json`);
		return {
			result,
			sha,
			output: `${result.stdout}${result.stderr}`,
			manifest: existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : null,
		};
	}

	it("publishes canary under a version that says so, and stable exactly as the bundle reports it", () => {
		const canary = stageBundleAndRun("canary");
		expect(canary.result.status, `the canary run must succeed. Output:\n${canary.output}`).toBe(0);
		expect(
			canary.manifest?.version,
			"the PUBLISHED canary manifest must carry the +canary.<short-sha> suffix. A bare version here is the defect this test exists for: the update popover then offers `v1.42.3 ready to install` with `what's new in v1.42.3` for a build off main, naming a stable release the user is not being given. Fix: keep publish_version() wired into both update.json writes — canaryDisplayVersion() having a green unit test proves nothing about the file.",
		).toBe(`1.42.3+canary.${canary.sha.slice(0, 8)}`);
		// Stable keeps the manifest's version exactly as the bundle reports it.
		const stable = stageBundleAndRun("stable");
		expect(stable.result.status, `the stable run must succeed. Output:\n${stable.output}`).toBe(0);
		expect(
			stable.manifest?.version,
			"stable must publish the bundle version untouched. If this ever grows a suffix, every stable client compares a version whose patch component semver silently reads as 0 — they would be offered a permanent phantom downgrade.",
		).toBe("1.42.3");
	});

	it("stages the Windows tarball and writes a manifest keyed 'win'", () => {
		const tempDir = mkdtempSync(join(tmpdir(), "dev3-release-artifacts-"));
		tempDirs.push(tempDir);
		stageArtifacts(tempDir, "win", "canary");
		const result = spawnSync("bash", [SCRIPT_PATH, "win", "x64", "canary"], { cwd: tempDir, encoding: "utf8" });
		expect(result.status, result.stderr).toBe(0);
		expect(
			existsSync(join(tempDir, "artifacts-win-x64", "canary-win-x64-dev-3.0-canary.tar.zst")),
			"the staged tarball must carry electrobun's own Windows name, or the manifest advertises a download that is not in the bucket under that key.",
		).toBe(true);
		const manifest = JSON.parse(readFileSync(join(tempDir, "artifacts-win-x64", "canary-win-x64-update.json"), "utf8")) as { os: string; arch: string };
		expect(manifest.os, "the manifest's os field must be 'win', matching getPlatformPrefix in src/bun/updater.ts.").toBe("win");
		expect(manifest.arch).toBe("x64");
	});

	// Both fields land in the manifest this script is the single writer of. They answer
	// different questions: sha says WHICH COMMIT (the hourly workflow's skip check),
	// buildOrder says WHICH BUILD IS NEWER (canary clients' ordering).
	it("writes both manifest identity fields, not one derived from the other", () => {
		const script = readFileSync(SCRIPT_PATH, "utf8");
		expect(
			script,
			"the published manifest must carry `sha`. Without it the hourly canary workflow has nothing to compare against main and would rebuild every hour forever.",
		).toMatch(/\\"sha\\":/);
		expect(
			script,
			"the published manifest must carry `buildOrder`. Without it decideUpdate() reports an error on the canary channel and no canary client can ever update.",
		).toMatch(/\\"buildOrder\\":/);
		expect(
			script,
			"buildOrder must come from `git rev-list --count HEAD` — monotonic only because main is squash-merged (linear history, +1 per merge) — a property of how this repo lands PRs, not of git. Fix: keep the command, and if main ever takes merge commits the canary ordering has to change with it.",
		).toMatch(/git rev-list --count HEAD/);
	});
});
