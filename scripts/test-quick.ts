/**
 * `bun run test:quick [changed files...]`: the local test gate before a push.
 * Runs the changed tests and the tests named after changed files, two workers at most, and stops
 * after 60 s in total. Everything else is CI's: decisions/2026/12/24/quick-local-tests-only.md
 *
 * Exit 0: all of it passed. 1: a failure, or a run without a full report. 2: out of time, nothing failed.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestSuite } from "../test-workers";
import { selectQuickTests } from "./test-quick-select";

const ROOT = resolve(import.meta.dir, "..");
const LIMIT_MS = 60_000;
const WORKERS = 2;
const CONFIGS: Record<TestSuite, string> = { mainview: "vitest.config.ts", bun: "vitest.config.bun.ts", cli: "vitest.config.cli.ts" };

function git(...args: string[]): string[] {
	const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 });
	if (result.status !== 0) {
		console.error(`test:quick could not read the change: git ${args.join(" ")}\n${result.stderr}`);
		process.exit(1);
	}
	return result.stdout.split("\0").filter(Boolean);
}

const untracked = git("ls-files", "-z", "--others", "--exclude-standard");
const named = process.argv.slice(2);
const changed = named.length > 0 ? named : [...git("diff", "-z", "--name-only", "--no-renames", "--merge-base", "origin/main"), ...untracked];
const tests = [...git("ls-files", "-z", "--", "src"), ...untracked].filter((file) => /\.test\.tsx?$/.test(file) && existsSync(join(ROOT, file)));
const { run, ciOnly, untested } = selectQuickTests(changed, tests);

const list = (title: string, files: string[]) => files.length > 0 && console.log(`${title}\n${files.map((file) => `  ${file}`).join("\n")}`);
const started = Date.now();
const progress = mkdtempSync(join(tmpdir(), "dev3-test-quick-"));
const progressFile = join(progress, "finished");
writeFileSync(progressFile, "");

let stopChild: (() => void) | undefined;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.once(signal, () => {
		stopChild?.();
		rmSync(progress, { recursive: true, force: true });
		process.exit(130);
	});
}

/** One vitest run in its own process group, so stopping it takes its workers along and nothing else. */
function runSuite(suite: TestSuite, files: string[], ms: number): Promise<number | "timeout"> {
	const child = spawn(
		Bun.which("node") ?? process.execPath,
		["node_modules/vitest/vitest.mjs", "run", "--config", CONFIGS[suite], `--maxWorkers=${WORKERS}`, "--reporter=default", "--reporter=./scripts/test-quick-reporter.ts", ...files],
		{ cwd: ROOT, stdio: ["ignore", "inherit", "inherit"], detached: process.platform !== "win32", env: { ...process.env, DEV3_TEST_TIER: "fast", TEST_QUICK_PROGRESS: progressFile } },
	);
	stopChild = () => {
		if (!child.pid || child.exitCode !== null) return;
		if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
		else process.kill(-child.pid, "SIGKILL");
	};
	return new Promise((done) => {
		const timer = setTimeout(() => {
			stopChild?.();
			done("timeout");
		}, ms);
		child.once("error", (error) => {
			clearTimeout(timer);
			console.error(error);
			done(1);
		});
		child.once("exit", (code) => {
			clearTimeout(timer);
			done(code ?? 1);
		});
	});
}

let failed = false;
let timedOut = false;
const planned = Object.values(run).flat();
for (const suite of ["cli", "bun", "mainview"] as const) {
	if (run[suite].length === 0 || timedOut) continue;
	const left = LIMIT_MS - (Date.now() - started);
	const result = left > 0 ? await runSuite(suite, run[suite], left) : "timeout";
	if (result === "timeout") timedOut = true;
	else if (result !== 0) failed = true;
}

const finished = new Set(readFileSync(progressFile, "utf8").split("\n"));
rmSync(progress, { recursive: true, force: true });
const root = ROOT.replaceAll("\\", "/");
const missing = planned.filter((file) => !finished.has(`${root}/${file}`));

console.log(`\ntest:quick: ${planned.length - missing.length} of ${planned.length} test files in ${((Date.now() - started) / 1000).toFixed(1)} s`);
list("Left to CI, never run here:", ciOnly);
list("No test named after these; CI covers them:", untested);
if (missing.length > 0) list(timedOut ? `NOT RUN, the ${LIMIT_MS / 1000} s limit ended the run:` : "NOT RUN, vitest ended without reporting them:", missing);
process.exit(failed || (missing.length > 0 && !timedOut) ? 1 : timedOut ? 2 : 0);
