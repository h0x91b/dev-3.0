/** Run by `spawn-thread.test.ts` under Bun with a temporary HOME: `<scenario> <folder>`. */
import { strict as assert } from "node:assert";
import { appendFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { run } from "../../git";
import { configureSpawnThreads, StartLostError, startRead } from "../../spawn-thread";
import { runBounded } from "../../tmux/bounded-spawn";

const [scenario, dir] = process.argv.slice(2) as [string, string];
assert.ok(process.env.DEV3_TEST_ROOT && dir.startsWith(process.env.DEV3_TEST_ROOT), "a temporary folder only");
const runs = join(dir, "runs");
/** Every real start leaves one line. */
const sh = (script: string, ...words: string[]) => ["/bin/sh", "-c", `echo x >> "$RUNS"; ${script}`, "sh", ...words];
const env = { RUNS: runs };
const started = () => readFileSync(runs, "utf8").trim().split("\n").length;
/** A killed child of a dead thread stays in the table until this process ends: nobody is left to reap it. */
const alive = (pid: number) => /^[^Z\s]/.test(Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]).stdout.toString().trim());
appendFileSync(runs, "");

if (scenario === "held") {
	configureSpawnThreads(resolve(import.meta.dir, "held-spawn-worker.ts"));
	await runBounded(startRead(["/usr/bin/true"]));
	let worst = 0;
	let last = performance.now();
	const ticks = setInterval(() => {
		worst = Math.max(worst, performance.now() - last);
		last = performance.now();
	}, 5);
	const held = runBounded(startRead(sh("echo slow", "held"), { env }));
	const quickAt = performance.now();
	const quick = await runBounded(startRead(sh("echo quick"), { env }));
	const quickMs = performance.now() - quickAt;
	assert.deepEqual(quick.kind === "done" && quick.value.stdout, "quick\n");
	assert.ok(quickMs < 1_000, `the other thread answers meanwhile (${quickMs} ms)`);
	const slow = await held;
	assert.deepEqual(slow.kind === "done" && slow.value, { stdout: "slow\n", stderr: "", exitCode: 0 });
	clearInterval(ticks);
	assert.ok(worst < 700, `the main thread went on (${worst} ms)`);
	// Given up on while the kernel still held it: it dies as soon as it is there.
	const late = startRead(["/bin/sh", "-c", "sleep 20", "held"], { detached: true });
	assert.equal((await runBounded(late, { timeoutMs: 100 })).kind, "stopped");
	const pid = await late.started;
	await late.exited;
	assert.equal(alive(pid), false);
} else if (scenario === "lost") {
	configureSpawnThreads(resolve(import.meta.dir, "held-spawn-worker.ts"));
	const lost = startRead(sh("sleep 20", "fatal"), { env });
	const pid = await lost.started;
	assert.equal(await lost.exited, -1);
	assert.ok(lost.failure instanceof StartLostError);
	// Everything after it starts directly, and the lost one is not repeated.
	assert.deepEqual(await run(["git", "rev-parse", "--is-inside-work-tree"], dir), { ok: true, stdout: "true", stderr: "" });
	await Bun.sleep(200);
	assert.equal(started(), 1);
	assert.equal(alive(pid), false);
} else if (scenario === "no-thread") {
	configureSpawnThreads(join(dir, "missing-worker.js"));
	const answer = await runBounded(startRead(sh("echo direct"), { env }), { timeoutMs: 8_000 });
	assert.deepEqual(answer.kind === "done" && answer.value.stdout, "direct\n");
	assert.equal(started(), 1);
} else if (scenario === "stop") {
	configureSpawnThreads(resolve(import.meta.dir, "../../workers/spawn-worker.ts"));
	const note = join(dir, "grandchild");
	const outcome = await runBounded(startRead(["/bin/sh", "-c", `sleep 20 & echo $! > "${note}"; wait`], { detached: true }), { timeoutMs: 400, processGroup: true });
	assert.deepEqual(outcome, { kind: "stopped", confirmed: true });
	const grandchild = Number(readFileSync(note, "utf8"));
	assert.ok(grandchild > 0);
	await Bun.sleep(100);
	assert.equal(alive(grandchild), false, "a stop reaches the whole group");
	// The folder and the environment are the caller's, and a refusal keeps its reason.
	const seen = await runBounded(startRead(["/bin/sh", "-c", "pwd -P; echo $MARK"], { cwd: dir, env: { MARK: "own" } }));
	assert.deepEqual(seen.kind === "done" && seen.value.stdout, `${(await import("node:fs")).realpathSync(dir)}\nown\n`);
	const refused = startRead(["/nowhere/program"]);
	await refused.exited;
	assert.equal((refused.failure as NodeJS.ErrnoException).code, "ENOENT");
}

console.log(`PASS ${scenario}`);
process.exit(0);
