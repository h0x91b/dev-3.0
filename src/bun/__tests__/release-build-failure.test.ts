/**
 * A failed `electrobun build` must fail the release job, whatever it left on disk.
 *
 * The real `run:` scripts are read out of the workflows and executed with a stub CLI, because the
 * defect lived between two of them: one swallowed the exit code, the next packed the leftovers.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readWorkflow, stepScript } from "./helpers/workflow-yaml";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const runScript = (os: string, name: string) =>
	stepScript(readWorkflow(`release-build-${os}.yml`), name)
		.replaceAll("${{ inputs.channel }}", "stable")
		.replaceAll("${{ inputs.arch }}", "x64")
		.replaceAll("./scripts/create-release-artifacts.sh", join(ROOT, "scripts/create-release-artifacts.sh"));

function runJob(os: "macos" | "linux", outcome: "succeeds" | "fails after creating the archive") {
	const dir = mkdtempSync(join(tmpdir(), "dev3-release-build-"));
	tempDirs.push(dir);
	const bin = join(dir, "stub-bin");
	mkdirSync(bin);
	const app = os === "macos" ? "dev-3.0.app" : "dev-3.0";
	const buildDir = `build/stable-${os}-x64`;
	const electrobun = [
		`mkdir -p ${buildDir}/payload && printf '{"version":"9.9.9","hash":"h","channel":"stable"}' > ${buildDir}/payload/version.json`,
		`tar -cf ${buildDir}/${app}.tar -C ${buildDir} payload && cp ${buildDir}/${app}.tar ${buildDir}/${app}.tar.zst`,
		...(outcome === "succeeds"
			? [
					`mkdir artifacts && echo setup > artifacts/stable-${os}-x64-dev-3.0Setup.tar.gz && mv ${buildDir}/${app}.tar.zst artifacts/stable-${os}-x64-${app}.tar.zst`,
					`printf '{"version":"9.9.9","hash":"h"}' > artifacts/stable-${os}-x64-update.json`,
					...(os === "macos" ? [`echo dmg > artifacts/stable-${os}-x64-dev-3.0.dmg`] : []),
					"exit 0",
				]
			: ["exit 1"]),
	];
	const realBun = spawnSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).stdout.trim();
	writeFileSync(
		join(bin, "bun"),
		["#!/bin/bash", 'case "$1" in', `-e) exec "${realBun}" "$@" ;;`, "scripts/electrobun.ts)", ...electrobun, ";;", "esac", "exit 0"].join("\n"),
		{ mode: 0o755 },
	);
	writeFileSync(join(bin, "bunx"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });

	let log = "";
	let failedStep: string | null = null;
	for (const name of ["Build release", "Create release artifacts"]) {
		// `bash -e` is GitHub's default shell for a `run:` step.
		const step = spawnSync("bash", ["-e", "-c", runScript(os, name)], {
			cwd: dir,
			encoding: "utf8",
			env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
		});
		log += `${step.stdout}${step.stderr}`;
		if (step.status !== 0) {
			failedStep = name;
			break;
		}
	}
	return { failedStep, log, manifest: existsSync(join(dir, `artifacts-${os}-x64/stable-${os}-x64-update.json`)) };
}

// Each case runs two real build steps with several spawns.
vi.setConfig({ testTimeout: 30_000 });

describe.each(["macos", "linux"] as const)("a %s release build", (os) => {
	it("goes red when electrobun fails after creating the archive", () => {
		const job = runJob(os, "fails after creating the archive");
		expect(job.failedStep, `the failed build was packed as if it had succeeded:\n${job.log}`).toBe("Build release");
		expect(job.manifest).toBe(false);
	});

	it("still packages a build that succeeded", () => {
		const job = runJob(os, "succeeds");
		expect(job.failedStep, job.log).toBeNull();
		expect(job.manifest).toBe(true);
	});
});

// Its effect is proven under a real PowerShell in release-build-powershell.test.ts.
it("the Windows release build stops at the first failing command", () => {
	expect(runScript("windows", "Build release").trim().split("\n")[0]).toBe("$PSNativeCommandUseErrorActionPreference = $true");
});
