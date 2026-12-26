/**
 * The harness process for real, with a stand-in worker in it.
 *   bun process-driver.ts <workDir>            → <workDir>/result.json
 *   bun process-driver.ts <workDir> abandoned  → starts one, prints its pid and dies like a killed app
 */
import "./own-home";
import "./refuse-real-home";
import "./exit-with-parent";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawn } from "../../../spawn";
import { engineProcesses } from "../../../started-processes";
import type { HarnessCommandCall } from "../../background-bash";
import { CommandThread } from "../../command-thread";
import { HarnessProcess } from "../../process-link";
import type { HarnessThread } from "../../process-protocol";
import type { HostToWorker, WorkerToHost } from "../../protocol";
import { newFlag, setFlag } from "../../shared-flag";

const [workDir, abandoned] = process.argv.slice(2);
const workers = resolve(import.meta.dir, "../../../workers");
const harness = new HarnessProcess(() => ({ linkPath: join(workers, "harness-link-worker.ts"), processPath: join(workers, "harness-process.ts") }));

const start = () => harness.start(resolve(import.meta.dir, "process-worker.ts"), { name: "dev3-harness", workerData: null, env: {} });
const ask = (thread: HarnessThread, message: object) => thread.postMessage(message as HostToWorker);
const heard = <T>(thread: HarnessThread, type: string) => new Promise<T>((done) => void thread.on("message", (message: WorkerToHost) => (message.type as string) === type && done(message as T)));
const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
async function ping(thread: HarnessThread): Promise<number> {
	const pong = heard<{ pid: number }>(thread, "pong");
	ask(thread, { op: "ping" });
	return (await pong).pid;
}

if (abandoned) {
	const thread = start();
	console.log(await ping(thread));
	ask(thread, { op: "spin" });
	await Bun.sleep(200);
	process.kill(process.pid, "SIGKILL");
}

const [first, second] = [start(), start()];
const pid = await ping(first);
const shared = pid === (await ping(second)) && pid !== process.pid && engineProcesses().has(pid);
const lost = Promise.all([first, second].map((thread) => new Promise<string>((done) => {
	let reason = "";
	thread.on("error", (error) => void (reason = String(error)));
	thread.on("exit", () => done(reason));
})));
ask(first, { op: "die" });
const reasons = await lost;

const third = start();
const nextPid = await ping(third);
// The one that crashed comes back, and crashes again.
const again = start();
const againPid = await ping(again);
const lostAgain = new Promise<void>((done) => void again.on("exit", () => done()));
ask(again, { op: "die" });
await lostAgain;
const spared = againPid !== nextPid && (await ping(third)) === nextPid;
const short = start();
const shortPid = await ping(short);
const shortOver = new Promise<void>((done) => void short.on("exit", () => done()));
void short.terminate();
await shortOver;
const left = Date.now() + 10_000;
while ((alive(shortPid) || engineProcesses().has(shortPid)) && Date.now() < left) await Bun.sleep(20);
const ends = !alive(shortPid) && !engineProcesses().has(shortPid);
const ended = newFlag();
const blocked = heard(third, "blocked");
const result = heard<{ runId: string }>(third, "result");
ask(third, { op: "turn", request: { runId: "run", ended } });
await blocked;
setFlag(ended, 1);
const stopped = (await result).runId;

const commands = new CommandThread(() => join(workers, "background-commands-worker.ts"));
const wanted = 60_000_000;
const call = heard<{ callId: string; call: Extract<HarnessCommandCall, { action: "run" }> }>(third, "background-command");
const read = heard<{ bytes: number; mostUnread: number }>(third, "read");
ask(third, { op: "read", id: "feed", command: `head -c ${wanted} /dev/zero`, slowMs: 1 });
const { callId, call: run } = await call;
await commands.start({ id: run.id, command: run.command, cwd: workDir, env: { PATH: process.env.PATH ?? "" }, shell: run.shell, feed: run.feed, log: join(workDir, "feed.log") } as Parameters<CommandThread["start"]>[0], (end) => ask(third, { op: "background-command-reply", callId, reply: { ok: true, text: "", end: { cause: end.cause, exitCode: end.exitCode, bytes: end.output.bytes } } }));
const { bytes, mostUnread } = await read;

const killed = spawn([process.execPath, import.meta.path, workDir, "abandoned"], { cwd: workDir, stdout: "pipe", stderr: "inherit", env: { ...process.env } });
const orphan = Number((await new Response(killed.stdout).text()).split("\n").find((line) => /^\d+$/.test(line)));
const deadline = Date.now() + 10_000;
while (alive(orphan) && Date.now() < deadline) await Bun.sleep(50);

writeFileSync(join(workDir, "result.json"), JSON.stringify({ shared, spared, ends, reasons, restarted: nextPid !== pid && alive(nextPid) && !alive(pid), stopped, bytes, mostUnread, wanted, orphan, orphanAlive: alive(orphan) }));
process.exit(0);
