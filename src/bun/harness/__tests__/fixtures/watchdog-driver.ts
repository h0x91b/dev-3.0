/**
 * One account's worker with two chats in it, one of which blocks the shared thread: what happens to each, to the commands
 * they run and to what they left running on purpose. Real worker, real chunk, a fake provider on 127.0.0.1.
 *
 *   bun watchdog-driver.ts <scenario> <chunkPath> <workDir> <scale>   → <workDir>/result.json
 *
 * `scale` divides every time of the product's policy: 1 runs the real 10 s and 60 s limits.
 */
import "./exit-with-parent";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DEFAULT_WORKER_POLICY, HarnessAccountWorker } from "../../account-worker";
import type { HarnessTurnRequest, HarnessTurnResult } from "../../protocol";
import { fakeModelsJson, startFakeOpenAI } from "./fake-openai";
import { pooledWorkers } from "./pooled-workers";

const [scenario, chunkPath, workDir, scaleArg = "1"] = process.argv.slice(2);
const scale = Number(scaleArg);
const ms = (product: number) => Math.round(product / scale);
if (process.env.HOME !== join(workDir, "home")) throw new Error("run with a disposable HOME: the worker reads the real one otherwise");

const dir = (name: string) => {
	mkdirSync(join(workDir, name), { recursive: true });
	return join(workDir, name);
};
const [agentDir, worktree, sessions, ext] = ["agent", "worktree", "sessions", "ext"].map(dir);
dir("home");
copyFileSync(resolve(import.meta.dir, "extensions/block.ts"), join(ext, "block.ts"));

const BLOCK: Record<string, string> = {
	"block-14s": String(ms(14_000)),
	"block-45s": String(ms(45_000)),
	hang: "flag",
	"hang-native": "fifo",
	"hang-sync": "sync",
	stop: "flag",
	pool: "flag",
};
const block = BLOCK[scenario];
if (!block) throw new Error(`no scenario ${scenario}`);
const at = (name: string) => join(workDir, name);
const release = at("release");
if (block === "fifo") execFileSync("mkfifo", [`${release}.fifo`]);

/** The neighbour's command runs until this file appears, however slow the machine: one that was ended never sees it. */
const finish = at("finish");
const fake = startFakeOpenAI({
	bashReply: async (_n, messages) => {
		const done = messages.filter((message) => message.role === "tool").length;
		if (messages.some((message) => message.text.includes("BLOCKER"))) return done ? null : "echo quick";
		// A server the agent leaves behind on purpose: its call has ended, and its shell with it.
		if (done === 0) return `(while :; do sleep 0.2; date +%s%N > '${at("server")}'; done) & echo $! > '${at("server.pid")}'`;
		if (done === 1) return `echo $$ > '${at("command.pid")}'; (while [ ! -e '${finish}' ]; do sleep 0.1; done; echo child >> '${at("command.end")}'); echo shell >> '${at("command.end")}'`;
		return null;
	},
});
writeFileSync(join(agentDir, "models.json"), fakeModelsJson(fake.baseUrl));
writeFileSync(join(agentDir, "auth.json"), "{}");

const notes: unknown[] = [];
const quickjs = join(dirname(chunkPath), "quickjs.wasm");
const spawnWorker = () => new HarnessAccountWorker({
	accountId: "synthetic",
	agentDir,
	accountEnv: { WATCHDOG_BLOCK: block, WATCHDOG_RELEASE: release },
	baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
	workerPath: resolve(import.meta.dir, "loopback-worker.ts"),
	chunkPath,
	quickjsWasmPath: existsSync(quickjs) ? quickjs : undefined,
	policy: Object.fromEntries(Object.entries(DEFAULT_WORKER_POLICY).map(([key, value]) => [key, key.endsWith("Ms") && key !== "idleTimeoutMs" ? ms(value) : value])),
	onHealth: (note) => notes.push(note),
});
const workers = pooledWorkers(spawnWorker);
/** `pool`: each chat where dev3 would put it. Every other scenario is about chats that share one worker. */
const worker = workers.place({ chat: "task-neighbour" });
const workerOf = (chat: string) => (scenario === "pool" && chat !== "neighbour" ? workers.place({ chat: `task-${chat}` }) : worker);

const start = performance.now();
const now = () => Math.round(performance.now() - start);
const events: { chat: string; type: string; at: number }[] = [];
function turn(chat: string, prompt: string, overrides: Partial<HarnessTurnRequest> = {}) {
	const request: HarnessTurnRequest = {
		runId: chat, taskId: `task-${chat}`, cwd: worktree, sessionDir: join(sessions, chat), sessionId: chat, prompt,
		model: { provider: "fake", id: "fake-bash" }, foreignCode: false, taskEnv: {}, ...overrides,
	};
	mkdirSync(request.sessionDir, { recursive: true });
	return workerOf(chat).runTurn(request, (event) => events.push({ chat, type: event.type, at: now() }))
		.then((result: HarnessTurnResult) => ({ outcome: result.outcome, stopCause: result.stopCause, error: result.error, promptSent: result.promptSent, endedAt: now() }));
}
async function until(what: string, condition: () => boolean, timeoutMs = 100_000): Promise<void> {
	const deadline = performance.now() + timeoutMs;
	while (!condition()) {
		if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(10);
	}
}
const lines = (name: string) => (existsSync(at(name)) ? readFileSync(at(name), "utf8").trim().split("\n") : []);
const seen = (chat: string, type: string) => events.some((event) => event.chat === chat && event.type === type);
/** Zombies nobody reaps still answer signal 0: `ps` tells them apart. */
const running = (pid: string) => {
	try {
		return !execFileSync("ps", ["-o", "stat=", "-p", pid]).toString().trim().startsWith("Z");
	} catch {
		return false;
	}
};
const sessionBytes = (chat: string) => readdirSync(join(sessions, chat)).filter((name) => name.endsWith(".jsonl")).map((name) => statSync(join(sessions, chat, name)).size);

const neighbour = turn("neighbour", "NEIGHBOUR");
await until("the neighbour's long command", () => lines("command.pid").length > 0);
const blocker = turn("blocker", "BLOCKER", { extensionPaths: [join(ext, "block.ts")] });
await until("the block", () => existsSync(`${release}.blocking`));
const blockedAt = now();
/** A cold worker on a busy machine can be silent before the block too: only what followed the block counts. */
const silentAt = () => events.find((event) => event.type === "dev3_worker_silent" && event.at >= blockedAt)?.at;
const out: Record<string, unknown> = { scale };

if (scenario === "stop") {
	await until("the silence to be noticed", () => silentAt() !== undefined);
	const stoppedAt = now();
	worker.abort("neighbour");
	const stopped = await neighbour;
	const bytes = sessionBytes("neighbour");
	out.stop = { result: stopped, tookMs: stopped.endedAt - stoppedAt, commandRunning: running(lines("command.pid")[0]), neighbours: worker.liveTurnCount };
	writeFileSync(release, "");
	out.blocker = await blocker;
	writeFileSync(finish, "");
	await Bun.sleep(1_500);
	out.sessionGrew = JSON.stringify(sessionBytes("neighbour")) !== JSON.stringify(bytes);
	out.answersAgain = seen("blocker", "dev3_worker_answers");
} else {
	out.blocker = await blocker;
	out.endedAfterBlockMs = now() - blockedAt;
	if (worker.isAlive) writeFileSync(finish, "");
	out.neighbour = await neighbour;
	out.silentAfterMs = (silentAt() ?? Number.NaN) - blockedAt;
	out.commandRunning = running(lines("command.pid")[0]);
	// Only now is an ended worker's command let go: had any of it survived, it would write its end.
	writeFileSync(finish, "");
	await Bun.sleep(1_500);
}
if (scenario === "pool") {
	const again = await turn("blocker", "BLOCKER", { runId: "again" });
	out.pool = { workers: workers.spawned.map((each) => each.isAlive), again: again.outcome };
}
out.commandEnd = lines("command.end");
out.serverRunning = running(lines("server.pid")[0]);
out.syncError = lines("release.sync-error")[0];
out.syncLate = existsSync(at("release.sync-late"));
out.alive = worker.isAlive;
out.notes = notes;
for (const name of ["server.pid", "command.pid"]) {
	try { process.kill(Number(lines(name)[0]), "SIGKILL"); } catch { /* gone, as it should be */ }
}
writeFileSync(at("result.json"), JSON.stringify(out, null, 1));
process.exit(0);
