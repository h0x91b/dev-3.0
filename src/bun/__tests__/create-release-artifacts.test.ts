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
});
