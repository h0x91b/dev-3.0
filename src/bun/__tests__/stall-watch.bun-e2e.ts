/**
 * macOS only, never against a running dev3: this process blocks its own main thread and the bundled worker must save
 * a stack of the wait. `bun src/bun/__tests__/stall-watch.bun-e2e.ts [bun binary]` re-runs under another binary, such
 * as a copy of the signed, hardened one from a release.
 */
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTempTree } from "./helpers/remove-temp-tree";

const WORKER = "stall-watch-worker";

async function inside(): Promise<void> {
	const { startLoopMonitor } = await import("../loop-monitor");
	const { stallStacksDirectory, startStallWatch } = await import("../stall-watch");
	const { bindThreadScheduling } = await import("../thread-scheduling");
	const { spawnSync } = await import("../spawn");
	const scheduling = await bindThreadScheduling();
	startLoopMonitor(scheduling);
	startStallWatch(join(process.env.DEV3_E2E_DIR!, "workers", `${WORKER}.js`), scheduling?.threadId);
	await Bun.sleep(1_500);
	spawnSync(["/bin/sleep", "4"]);
	await Bun.sleep(3_000);

	const files = readdirSync(stallStacksDirectory());
	assert.equal(files.length, 1, "one stack per stall");
	const path = join(stallStacksDirectory(), files[0]!);
	const text = readFileSync(path, "utf8");
	const own = text.slice(0, text.indexOf("=== Every thread ==="));
	assert.match(own, new RegExp(`\\d+ Thread_${scheduling!.threadId}`), "the JavaScript thread comes first");
	assert.match(own, /kevent64|posix_spawn|wait4/, "its stack names the system call it waits in");
	assert.equal(statSync(path).mode & 0o777, 0o600);
	const logs = readdirSync(process.env.DEV3_LOG_DIR!, { recursive: true }) as string[];
	const line = readFileSync(join(process.env.DEV3_LOG_DIR!, logs.find((name) => name.endsWith(".log"))!), "utf8").split("\n").find((each) => each.includes("Event loop stall detected"))!;
	assert.match(line, /"blocking":\[\{"name":"sync other","ms":4\d{3}\}/);
	console.log(line);
	console.log(`PASS ${files[0]} ${text.split("\n")[1]!} ${text.split("\n")[2]!}`);
	process.exit(0);
}

async function outside(): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), "dev3-stall-e2e-"));
	try {
		mkdirSync(join(dir, "home", ".dev3.0"), { recursive: true });
		const built = Bun.spawnSync([process.execPath, "build", join(import.meta.dir, "..", "workers", `${WORKER}.ts`), "--target", "bun", "--outdir", join(dir, "workers")]);
		assert.equal(built.exitCode, 0, built.stderr.toString());
		const child = Bun.spawn([process.argv[2] ?? process.execPath, import.meta.path], {
			env: { ...process.env, HOME: join(dir, "home"), DEV3_HOME: join(dir, "home", ".dev3.0"), DEV3_LOG_DIR: join(dir, "logs"), DEV3_E2E_DIR: dir },
			stdout: "inherit",
			stderr: "inherit",
		});
		process.exitCode = await child.exited;
	} finally {
		removeTempTree(dir);
	}
}

if (process.platform !== "darwin") console.log("SKIP: macOS stack sampling");
else await (process.env.DEV3_E2E_DIR ? inside() : outside());
