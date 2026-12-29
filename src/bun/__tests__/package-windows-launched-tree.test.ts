/**
 * The zip a Windows human downloads must be the tree something launched.
 *
 * These assertions are all REFUSALS, and that is not a gap in coverage — it is where the whole
 * risk lives. Zipping works or it does not, loudly. The failure this file guards is the quiet
 * one: a zip built from an equal-looking re-extraction of the same archive, which nothing ever
 * started, and which reads identically in the log to the real thing. Every branch below is a
 * way that could happen.
 *
 * The compression itself is not asserted here: it goes through PowerShell's
 * System.IO.Compression, which does not exist on the host running this suite. It is covered by
 * the Windows job, where the produced zip is the published artifact.
 */

import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { listTree, removeLaunchLeftovers } from "../../../scripts/verify-windows-app-launch";

const SCRIPT_PATH = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"../../../scripts/package-windows-launched-tree.ts",
);

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(proof: unknown | null, env: Record<string, string> = {}) {
	const tempDir = mkdtempSync(join(tmpdir(), "dev3-win-tree-"));
	tempDirs.push(tempDir);
	const proofPath = join(tempDir, "launch-proof.json");
	if (proof !== null) writeFileSync(proofPath, JSON.stringify(proof));

	const result = spawnSync("bun", [SCRIPT_PATH], {
		encoding: "utf8",
		env: {
			...process.env,
			DEV3_RELEASE_CHANNEL: "canary",
			DEV3_RELEASE_ARCH: "x64",
			DEV3_WINDOWS_LAUNCH_PROOF: proofPath,
			...env,
		},
	});
	return { ...result, output: `${result.stdout}${result.stderr}`, tempDir };
}

describe("packaging the launched Windows tree", () => {
	it("drops what the launched app wrote, the runner's paths included, and keeps the packaged files", () => {
		const root = mkdtempSync(join(tmpdir(), "dev3-win-leftovers-"));
		tempDirs.push(root);
		mkdirSync(join(root, "bin"));
		writeFileSync(join(root, "bin", "launcher.exe"), "packaged");
		const packaged = listTree(root);
		writeFileSync(join(root, "bin", "app.log"), String.raw`D:\a\dev-3.0`);
		mkdirSync(join(root, "cache"));
		writeFileSync(join(root, "cache", "state"), "x");

		removeLaunchLeftovers(root, packaged);

		expect(readdirSync(root, { recursive: true }).map(String).sort()).toEqual(["bin", join("bin", "launcher.exe")]);
	});

	it("refuses when the tree no longer holds the executable the proof launched", () => {
		const tempDir = mkdtempSync(join(tmpdir(), "dev3-win-unpack-"));
		tempDirs.push(tempDir);
		// The bundle root exists, so the directory looks entirely plausible — it just does not
		// contain the launcher any more, which is what a cleanup step between the two jobs
		// leaves behind.
		mkdirSync(join(tempDir, "dev-3.0-canary", "bin"), { recursive: true });

		const result = run({
			retainedUnpackDir: tempDir,
			bundleRoot: "dev-3.0-canary",
			desktopExecutableRelativePath: "bin/launcher.exe",
		});

		expect(result.status, "the tree must be verified against the proof, not trusted because the directory exists. A tree missing its launcher zips into a download that cannot start.").not.toBe(0);
		expect(result.output).toMatch(/bin\/launcher\.exe/);
	});
});
