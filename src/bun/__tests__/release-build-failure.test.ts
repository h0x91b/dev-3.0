/**
 * A failed `electrobun build` must fail the release job, whatever it left on disk.
 *
 * The real `run:` scripts are read out of the workflows and executed with a stub CLI, because the
 * defect lived between two of them: one swallowed the exit code, the next packed the leftovers.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const workflow = (os: string) => readFileSync(join(ROOT, `.github/workflows/release-build-${os}.yml`), "utf8");
const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The `run:` script of one named step, dedented the way YAML would hand it to the shell. */
function runScript(yaml: string, name: string): string {
	const step = yaml.split(/^ {6}- /m).find((block) => block.startsWith(`name: ${name}\n`));
	if (!step) throw new Error(`no step named "${name}"`);
	const block = /^ {8}run: \|\n((?: {10}.*\n|\s*\n)+)/m.exec(`${step}\n`)?.[1];
	const script = block ? block.replace(/^ {10}/gm, "") : /^ {8}run: (.+)$/m.exec(step)?.[1];
	if (!script) throw new Error(`step "${name}" has no run script`);
	return script
		.replaceAll("${{ inputs.channel }}", "stable")
		.replaceAll("${{ inputs.arch }}", "x64")
		.replaceAll("./scripts/create-release-artifacts.sh", join(ROOT, "scripts/create-release-artifacts.sh"));
}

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
		const step = spawnSync("bash", ["-e", "-c", runScript(workflow(os), name)], {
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

// The runner's default Windows shell is PowerShell, which reports only the LAST command's exit code.
it("the Windows release build stops at the first failing command", () => {
	expect(runScript(workflow("windows"), "Build release").trim().split("\n")[0]).toBe("$PSNativeCommandUseErrorActionPreference = $true");
});
