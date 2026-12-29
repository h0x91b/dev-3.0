/**
 * CLI build orchestrator — replaces the bash chain that used to live in the
 * `build:cli` package script.
 *
 * Windows has no bash, so the Windows package path must reach the compiled CLI
 * and the native host without invoking a shell script. POSIX keeps delegating to
 * the existing `.sh` steps verbatim so its behavior is unchanged.
 */

import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { cliBinaryName } from "../electrobun.config";

export interface CliBuildPlan {
	/** Repo-relative `bun build --compile` output path. */
	outfile: string;
	/** Bash scripts to delegate to; empty on platforms without a shell. */
	shellSteps: string[];
}

export function cliBuildPlan(platform: NodeJS.Platform): CliBuildPlan {
	const outfile = `dist/${cliBinaryName(platform)}`;
	if (platform === "win32") return { outfile, shellSteps: [] };
	return { outfile, shellSteps: ["scripts/stage-bundled-tmux.sh", "scripts/sign-cli-binaries.sh"] };
}

/**
 * The `bun build` arguments that compile the CLI as it ships. `--splitting` keeps every
 * dynamically imported command (the statusline fast path, the headless server) out of the
 * startup parse; see decisions/2026/12/21/statusline-fast-path-entry.md.
 */
export function cliCompileArgs(outfile: string): string[] {
	return ["build", "src/cli/entry.ts", "--compile", "--splitting", "--outfile", outfile];
}

export const WORKER_ENTRIES = [
	"src/bun/workers/conversation-handoff-worker.ts",
	"src/bun/workers/clonefile-worker.ts",
	"src/bun/workers/clipboard-image-worker.ts",
	"src/bun/workers/worktree-cleanup-worker.ts",
	"src/bun/workers/harness-worker.ts",
	"src/bun/workers/harness-link-worker.ts",
	"src/bun/workers/harness-process.ts",
	"src/bun/workers/harness-search-worker.ts",
	"src/bun/workers/agent-usage-worker.ts",
	"src/bun/workers/background-commands-worker.ts",
	"src/bun/workers/stall-watch-worker.ts",
	"src/bun/workers/spawn-worker.ts",
];

function runOrExit(command: string[], label: string): void {
	const result = Bun.spawnSync(command, {
		cwd: resolve(import.meta.dir, ".."),
		stdout: "inherit",
		stderr: "inherit",
		env: process.env,
	});
	if (result.exitCode !== 0) {
		console.error(`[build-cli] ${label} failed (exit ${result.exitCode})`);
		process.exit(result.exitCode ?? 1);
	}
}

function main(): void {
	const plan = cliBuildPlan(process.platform);
	runOrExit(
		[process.execPath, ...cliCompileArgs(plan.outfile)],
		`CLI compile into ${plan.outfile}`,
	);

	// Before the shell steps: signing is one of them, and the staged sidecar must
	// carry its signature before electrobun signs the outer bundle. Cross-platform
	// TypeScript because Windows ships too and has no bash.
	runOrExit([process.execPath, "scripts/stage-bifrost.ts"], "bifrost staging");
	runOrExit([process.execPath, "scripts/build-mesh-sidecar.ts"], "mesh sidecar");

	for (const script of plan.shellSteps) runOrExit(["bash", script], script);

	if (plan.shellSteps.length === 0) {
		// Windows ships no bundled tmux and needs no codesigning, but the
		// electrobun copy rule still requires a `dist/tmux` source to exist.
		mkdirSync(resolve(import.meta.dir, "../dist/tmux"), { recursive: true });
		console.log("[build-cli] no shell available: dist/tmux stays empty, CLI signing skipped");
	}

	// Worker threads cannot import from the repository in a packaged app, so each
	// worker ships as one self-contained bundle (copied as `workers`).
	for (const entry of WORKER_ENTRIES) {
		runOrExit(
			[process.execPath, "build", entry, "--target", "bun", "--outdir", "dist/workers"],
			`worker bundle ${entry}`,
		);
	}

	runOrExit([process.execPath, "scripts/build-harness-chunk.ts"], "harness pi chunk");
	runOrExit([process.execPath, "scripts/build-native.ts"], "native build");
	console.log(`[build-cli] built ${plan.outfile}`);
}

if (import.meta.main) main();
