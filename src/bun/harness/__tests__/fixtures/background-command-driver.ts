/**
 * Real background commands on their real thread. `bun background-command-driver.ts <workDir> <phase>`: `run` writes
 * what it saw to result.json; `die` starts a command and is then killed by the test.
 */
import "./exit-with-parent";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { CommandEnd, CommandFeed, CommandOutput } from "../../command-process";
import { CommandThread } from "../../command-thread";

const [workDir, phase] = process.argv.slice(2);
const at = (name: string) => join(workDir, name);
const thread = new CommandThread(() => resolve(import.meta.dirname, "../../../workers/background-commands-worker.ts"));

async function started(id: string, command: string, over: { timeoutMs?: number; cwd?: string; feed?: CommandFeed } = {}): Promise<{ ended: Promise<CommandEnd> }> {
	const { promise, resolve: end } = Promise.withResolvers<CommandEnd>();
	await thread.start({ id, command, cwd: workDir, env: { PATH: process.env.PATH ?? "", ONLY: "this" }, shell: { shell: "/bin/bash", args: ["-c"] }, log: at(`logs/${id}.log`), ...over }, end);
	return { ended: promise };
}
const until = async (what: string, test: () => boolean) => {
	for (const deadline = performance.now() + 20_000; !test(); await Bun.sleep(10)) if (performance.now() > deadline) throw new Error(`never: ${what}`);
};
const alive = (file: string) => {
	try {
		process.kill(Number(readFileSync(at(file), "utf8")), 0);
		return true;
	} catch {
		return false;
	}
};
/** A command with a child of its own, both of which note their pids. */
const family = (name: string) => `sleep 60 & echo $! > ${name}.child; echo $$ > ${name}.pid; echo up; wait`;

if (phase === "die") {
	await started("dies", family("dies"));
	await until("it runs", () => existsSync(at("dies.pid")));
	writeFileSync(at("ready"), "");
	await Bun.sleep(60_000);
}

const out: Record<string, unknown> = {};
const exit = await (await started("exit", `echo out; echo err >&2; echo "home=$HOME only=$ONLY"; exit 3`)).ended;
out.exit = { cause: exit.cause, code: exit.exitCode, text: exit.output.text, log: readFileSync(at("logs/exit.log"), "utf8") };

// A server it leaves behind goes with it.
await (await started("leaves", "sleep 60 & echo $! > left.pid; echo bye")).ended;
await until("what it left is gone", () => !alive("left.pid"));

const running = await started("stop", family("stop"));
await until("it runs", () => existsSync(at("stop.pid")));
let sofar = await thread.read("stop");
while (!sofar?.text) sofar = await thread.read("stop");
thread.stop("stop");
const stop = await running.ended;
await until("its child is gone", () => !alive("stop.child"));
out.stop = { sofar: sofar.text, cause: stop.cause, code: stop.exitCode, alive: alive("stop.pid"), after: await thread.read("stop") };

// A call waits for it, then it goes on alone: the same process, all of its output, the limit it started with.
const feed = { channel: `dev3-command-test-${process.pid}`, unread: new Int32Array(new SharedArrayBuffer(4)) };
const fed: Uint8Array[] = [];
const channel = new BroadcastChannel(feed.channel);
channel.onmessage = ({ data }) => void fed.push(data);
let ends = 0;
const moves = await started("moves", "echo $$; echo one; until [ -e go ]; do sleep 0.05; done; echo two; echo $$; sleep 60", { feed, timeoutMs: 3_000 });
void moves.ended.then(() => ends++);
const heard = () => Buffer.concat(fed).toString();
await until("the call reads its output", () => heard().includes("one"));
const before = await new Promise<CommandOutput>((moved) => thread.detach("moves", moved));
writeFileSync(at("go"), "");
const moved = await moves.ended;
const lines = moved.output.text.trim().split("\n");
out.moves = { before: before.text === heard(), same: lines[0] === lines[3], lines: lines.slice(1, 3), cause: moved.cause, sinceStart: moved.durationMs < 4_500, ends, log: readFileSync(at("logs/moves.log"), "utf8") === moved.output.text };
channel.close();

const late = await (await started("late", "trap '' TERM; echo up; while :; do sleep 0.1; done", { timeoutMs: 2_000 })).ended;
out.late = { cause: late.cause, forced: late.durationMs >= 4_500 };

const flood = await started("flood", "yes 0123456789abcdef");
while (!(await thread.read("flood"))?.dropped) await Bun.sleep(20);
thread.stop("flood");
const flooded = await flood.ended;
out.flood = { cause: flooded.cause, over: flooded.output.bytes > 8 * 1024 * 1024, tail: flooded.output.text.length, logSize: statSync(at("logs/flood.log")).size, dropped: flooded.output.dropped > 0 };

out.nowhere = await started("nowhere", "true", { cwd: at("missing") }).then(() => "started", (error) => String(error.message));
writeFileSync(at("result.json"), JSON.stringify(out));
process.exit(0);
