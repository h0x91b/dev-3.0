#!/usr/bin/env bun
/**
 * Packaged proof for `dev3 remote` as the desktop app installs it (h0x91b/dev-3.0#2499).
 *
 * The app copies the compiled CLI into `~/.dev3.0/bin/`, away from its bundle, and
 * leaves a sidecar naming its `views/` folder. This compiles the CLI the way it ships,
 * puts it there next to a sidecar and a fake app bundle in the Electrobun layout, and
 * runs the user's exact sequence: `dev3 remote` (detached), `GET /`, `dev3 remote
 * logs` (plain and `--follow`), `dev3 remote stop`.
 *
 * On Windows the run also strips every PATH directory holding `which`, `tail` or
 * `cloudflared`, so it reproduces plain Windows where all three are missing, and it
 * leaves the tunnel requested so the server has to look `cloudflared` up and skip it.
 * Elsewhere it passes `--no-tunnel`: a developer machine may have cloudflared, and
 * this must never open a public tunnel.
 *
 * Run: bun run test:remote-packaged-e2e
 */

import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { writeBundleSidecar } from "../../bun/headless-views";
import { removeTempTree } from "../../bun/__tests__/helpers/remove-temp-tree";
import { cliCompileArgs } from "../../../scripts/build-cli";

const IS_WINDOWS = process.platform === "win32";
const MARKER = "dev3-remote-packaged-e2e-bundle";
const START_TIMEOUT_MS = 90_000;

let failures = 0;
function check(condition: boolean, message: string, detail = ""): void {
	if (condition) console.log(`  ok   - ${message}`);
	else {
		failures++;
		console.error(`  FAIL - ${message}${detail ? `\n         ${detail.replaceAll("\n", "\n         ")}` : ""}`);
	}
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Compile the CLI exactly as `build:cli` does (`cliCompileArgs`). Generated sources are gitignored, so make missing ones. */
async function buildCli(binDir: string): Promise<string> {
	const generated = [
		{ file: "src/shared/build-info.generated.ts", script: "scripts/generate-build-info.ts" },
		{ file: "src/bun/changelog-bundled.ts", script: "scripts/generate-changelog.ts" },
	];
	for (const { file, script } of generated) {
		if (existsSync(file)) continue;
		const gen = Bun.spawn(["bun", script], { stdout: "pipe", stderr: "pipe" });
		const [genErr, genCode] = await Promise.all([new Response(gen.stderr).text(), gen.exited]);
		if (genCode !== 0) throw new Error(`${script} failed (${genCode}):\n${genErr}`);
	}
	const outfile = join(binDir, "dev3");
	const proc = Bun.spawn(["bun", ...cliCompileArgs(outfile)], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
	if (code !== 0) throw new Error(`bun build --compile failed (${code}):\n${stderr}`);
	for (const candidate of [outfile, `${outfile}.exe`]) if (existsSync(candidate)) return candidate;
	throw new Error(`compiled CLI not found at ${outfile}[.exe]`);
}

/** PATH without the Unix tools plain Windows lacks. */
function plainWindowsPath(path: string): string {
	const missing = ["which.exe", "which", "tail.exe", "cloudflared.exe"];
	return path
		.split(delimiter)
		.filter((dir) => dir && !missing.some((name) => existsSync(join(dir, name))))
		.join(delimiter);
}

interface RunResult { code: number; stdout: string; stderr: string }

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Kill a process and the `tail` / PowerShell it started; a Ctrl-C would reach both, a kill of the parent does not. */
function killTree(pid: number): void {
	if (IS_WINDOWS) {
		Bun.spawnSync(["taskkill", "/T", "/F", "/PID", String(pid)], { stdout: "ignore", stderr: "ignore" });
		return;
	}
	Bun.spawnSync(["pkill", "-TERM", "-P", String(pid)], { stdout: "ignore", stderr: "ignore" });
	try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ }
}

/**
 * `logs --follow` is `tail -f`, or PowerShell `Get-Content -Wait` on Windows. Start it,
 * append a marker to the log, and wait for the marker to come out.
 */
async function followsAppendedLines(exe: string, home: string, env: Record<string, string | undefined>, logFile: string): Promise<boolean> {
	const marker = `follow-marker-${process.pid}`;
	const follower = Bun.spawn([exe, "remote", "logs", "--follow", "--lines", "5"], { cwd: home, env, stdout: "pipe", stderr: "pipe" });
	let output = "";
	const reader = follower.stdout.getReader();
	const decoder = new TextDecoder();
	const pump = (async () => {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) return;
			output += decoder.decode(value, { stream: true });
		}
	})();
	try {
		const deadline = Date.now() + 20_000;
		let appended = false;
		while (Date.now() < deadline && !output.includes(marker)) {
			if (!appended && output.length > 0) {
				appendFileSync(logFile, `${marker}\n`);
				appended = true;
			}
			if (follower.exitCode !== null) break;
			await sleep(250);
		}
		if (!output.includes(marker)) console.error(`         follower output: ${output.slice(-400)} (exit ${follower.exitCode})`);
		return output.includes(marker);
	} finally {
		killTree(follower.pid);
		await Promise.race([pump, sleep(2000)]);
	}
}

async function run(): Promise<void> {
	const root = mkdtempSync(join(tmpdir(), "dev3-remote-packaged-"));
	const home = join(root, "home");
	const dev3Home = join(home, ".dev3.0");
	const binDir = join(dev3Home, "bin");
	mkdirSync(binDir, { recursive: true });

	const env: Record<string, string | undefined> = {
		...process.env,
		HOME: home,
		USERPROFILE: home,
		DEV3_HOME: dev3Home,
		DEV3_REMOTE_PORT: "0",
		DEV3_TELEMETRY: "off",
	};
	// An inherited views dir would bypass the lookup under test; a task id would scope the CLI to it.
	delete env.DEV3_VIEWS_DIR;
	delete env.DEV3_TASK_ID;
	if (IS_WINDOWS) {
		env.PATH = plainWindowsPath(process.env.PATH ?? process.env.Path ?? "");
		delete env.Path;
	}

	let exe = "";
	const runCli = async (args: string[]): Promise<RunResult> => {
		const proc = Bun.spawn([exe, ...args], { cwd: home, env, stdout: "pipe", stderr: "pipe" });
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		return { code, stdout, stderr };
	};
	const stateFile = join(dev3Home, "remote", "state.json");
	const readState = (): { pid: number; port: number } | null => {
		try {
			return JSON.parse(readFileSync(stateFile, "utf8"));
		} catch {
			return null;
		}
	};

	let launcher: { exitCode: number | null; kill(): void } | null = null;
	let stopped = false;
	try {
		console.log("build the CLI and install it the way the desktop app does");
		exe = await buildCli(binDir);
		check(existsSync(exe), `compiled the CLI into ~/.dev3.0/bin as ${exe.slice(binDir.length + 1)}`);

		// The desktop layout: <app>/views/mainview/index.html, <app>/workers.
		const app = join(root, "Programs", "dev-3.0", "Resources", "app");
		mkdirSync(join(app, "views", "mainview"), { recursive: true });
		mkdirSync(join(app, "workers"), { recursive: true });
		writeFileSync(join(app, "views", "mainview", "index.html"), `<!doctype html><html><head></head><body>${MARKER}</body></html>`);
		const { BUILD_COMMIT } = await import("../../shared/build-info.generated");
		writeBundleSidecar(binDir, { viewsDir: join(app, "views"), commit: BUILD_COMMIT });

		if (IS_WINDOWS) {
			check(!Bun.which("which", { PATH: env.PATH ?? "" }), "PATH has no `which`, like plain Windows");
		}

		console.log("\ndev3 remote (detached)");
		const remoteArgs = IS_WINDOWS ? ["remote"] : ["remote", "--no-tunnel"];
		const detached = Bun.spawn([exe, ...remoteArgs], { cwd: home, env, stdout: "pipe", stderr: "pipe" });
		launcher = detached;
		const launcherOutput = Promise.all([new Response(detached.stdout).text(), new Response(detached.stderr).text()]);

		let state = readState();
		const deadline = Date.now() + START_TIMEOUT_MS;
		while (Date.now() < deadline && !(state && state.port > 0)) {
			if (launcher.exitCode !== null && launcher.exitCode !== 0) break;
			await sleep(500);
			state = readState();
		}
		if (!(state && state.port > 0)) {
			if (launcher.exitCode === null) launcher.kill();
			const [out, err] = await launcherOutput;
			const log = existsSync(join(dev3Home, "remote", "remote.log"))
				? readFileSync(join(dev3Home, "remote", "remote.log"), "utf8").split("\n").slice(-30).join("\n")
				: "(no remote.log)";
			check(false, "the background server started and recorded its port", `${out}\n${err}\n--- remote.log ---\n${log}`);
			return;
		}
		check(true, `the background server started on port ${state.port}`);

		const res = await fetch(`http://127.0.0.1:${state.port}/`, { signal: AbortSignal.timeout(15_000) });
		const body = await res.text();
		check(res.status === 200 && body.includes(MARKER), "GET / serves the desktop app's UI found through the sidecar", `status ${res.status}: ${body.slice(0, 200)}`);

		console.log("\ndev3 remote logs");
		const logs = await runCli(["remote", "logs", "--lines", "400"]);
		check(logs.code === 0 && logs.stdout.trim().length > 0, "prints the log tail", `exit ${logs.code}\n${logs.stderr}`);
		check(logs.stdout.includes("Static root for remote access"), "the log names the static root it served", logs.stdout.slice(-600));

		console.log("\ndev3 remote logs --follow");
		check(await followsAppendedLines(exe, home, env, join(dev3Home, "remote", "remote.log")), "streams a line appended after it started");

		console.log("\ndev3 remote stop");
		const stop = await runCli(["remote", "stop"]);
		stopped = stop.code === 0;
		check(stopped, "exits 0", `exit ${stop.code}\n${stop.stdout}\n${stop.stderr}`);
		check(!isAlive(state.pid), `the server (pid ${state.pid}) is gone`);
	} finally {
		if (exe && !stopped) {
			const stop = await runCli(["remote", "stop"]).catch(() => null);
			if (stop && stop.code !== 0) console.log(`  (remote stop exited ${stop.code}: ${stop.stderr.trim()})`);
		}
		const leftover = readState();
		if (leftover?.pid) {
			try { process.kill(leftover.pid, "SIGKILL"); } catch { /* already gone */ }
		}
		if (launcher && launcher.exitCode === null) launcher.kill();
		await sleep(500);
		removeTempTree(root);
	}
}

run()
	.then(() => {
		if (failures > 0) {
			console.error(`\n${failures} check(s) FAILED`);
			process.exit(1);
		}
		console.log("\nALL CHECKS PASSED");
		process.exit(0);
	})
	.catch((error) => {
		console.error("\nERROR:", error);
		process.exit(1);
	});
