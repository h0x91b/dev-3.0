/**
 * An agent's `bash` calls for real, on this machine's own shell: pi's tool, dev3's desk and the command thread. The
 * packaged proof runs it on Windows too, where job objects replace process groups. `bun agent-commands.bun-e2e.ts`
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as pi from "@earendil-works/pi-coding-agent";
import { type HarnessCommandCall, hostBash } from "../background-bash";
import { type CommandChat, CommandDesk, type CommandDeskDeps } from "../command-desk";
import { commandState, readCommandOutput } from "../command-state";
import { CommandThread } from "../command-thread";
import { readLedger } from "../ledger";
import { configureWindowsGit } from "../../windows-git";

if (process.platform === "win32") await configureWindowsGit({});

const [phase, givenDir] = process.argv.slice(2);
const dir = givenDir ?? mkdtempSync(join(tmpdir(), "agent-commands-"));
const runner = new CommandThread(() => resolve(import.meta.dirname, "../../workers/background-commands-worker.ts"));
let calls = 0;

function bash(limits: Partial<CommandDeskDeps> = {}) {
	const desk = new CommandDesk({ now: () => Date.now(), runner, ...limits });
	const key = `chat-${++calls}`;
	const chat: CommandChat = { projectId: "p", owner: { projectId: "p", taskId: "t", chatId: null }, key, dir: join(dir, key), lease: () => ({ key, release: () => {} }), changed: () => {}, ended: async () => {} };
	const host = async (call: HarnessCommandCall) => {
		if (call.action === "run") return desk.run(chat, "run", call);
		if (call.action === "abort") desk.abort(call.id);
		return { ok: true as const, text: "" };
	};
	const tool = hostBash(pi as never, dir, {}, host, { background: true });
	const run = (command: string, timeout?: number, signal?: AbortSignal, background?: true) =>
		tool.execute(key, { command, ...(timeout ? { timeout } : {}), ...(background ? { background } : {}) } as never, signal, undefined).then(
			(result) => (result.content as { text?: string }[]).map((part) => part.text ?? "").join(""),
			(error: Error) => `threw: ${error.message}`,
		);
	const ends = () => readLedger(chat.dir).filter((record) => record.type === "command-ended").length;
	return { desk, chat, run, ends, state: () => commandState(readLedger(chat.dir)).commands[0] };
}

const failed: string[] = [];
function check(what: string, ok: boolean, seen: unknown): void {
	console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${JSON.stringify(seen)}`}`);
	if (!ok) failed.push(what);
}
async function until(what: string, test: () => boolean, ms = 20_000): Promise<void> {
	for (const end = performance.now() + ms; !test(); await Bun.sleep(25)) if (performance.now() > end) throw new Error(`never: ${what}`);
}
const took = async <T>(work: Promise<T>): Promise<[T, number]> => {
	const since = performance.now();
	return [await work, performance.now() - since];
};
/** A child that shows it lives by writing a file: pids of a Unix shell on Windows are its own. */
const beats = (name: string) => `(until [ -e over ]; do echo "$RANDOM$RANDOM" > ${name}.beat; sleep 0.2; done) >/dev/null 2>&1 & until [ -s ${name}.beat ]; do sleep 0.1; done`;
async function lives(name: string): Promise<boolean> {
	const read = () => (existsSync(join(dir, `${name}.beat`)) ? readFileSync(join(dir, `${name}.beat`), "utf8") : "");
	const before = read();
	await Bun.sleep(1_500);
	return read() !== before;
}

if (phase === "die") {
	void bash().run(`${beats("dies")}; sleep 60`);
	void bash({ holdMs: 60_000 }).run(`${beats("held")}; sleep 60`, undefined, undefined, true);
	await Bun.sleep(60_000);
}

console.log(`shell: ${JSON.stringify(pi.getShellConfig())}`);
await bash().run("true");
{
	const [text, ms] = await took(bash().run("echo out; echo err >&2; exit 3"));
	check(`a plain call has its output and exit code (${Math.round(ms)} ms)`, /out/.test(text) && /err/.test(text) && /exited with code 3$/.test(text), text);
	const input = await bash().run("cat; echo read=$?");
	check("a command that reads its input finds it empty", input.trim() === "read=0", input);
	const long = await bash().run("seq 1 200000");
	check("a long output arrives whole", /\n200000\n/.test(long) && /of 200000/.test(long), long.slice(-200));
}
{
	const [text, ms] = await took(bash().run(`${beats("late")}; sleep 60`, 3));
	check("a timeout ends it", /timed out after 3 seconds/.test(text) && ms < 12_000, [text, ms]);
	check("a timeout ends what it started", !(await lives("late")), null);
}
{
	const stop = new AbortController();
	const call = bash().run(`${beats("stop")}; sleep 60`, undefined, stop.signal);
	await until("it runs", () => existsSync(join(dir, "stop.beat")));
	stop.abort();
	const [text, ms] = await took(call);
	check("a stop ends it", /aborted/i.test(text) && ms < 8_000, [text, ms]);
	check("a stop ends what it started", !(await lives("stop")), null);
}
{
	const [text, ms] = await took(bash().run(`${beats("left")}; echo bye`));
	check(`what a call left running holds it no longer (${Math.round(ms)} ms)`, text.trim() === "bye" && ms < 8_000, [text, ms]);
	check("what a call left running lives on", await lives("left"), null);
}
{
	const it = bash({ foregroundLimitMs: 1_500 });
	const text = await it.run("echo $$; echo one; sleep 4; echo two; echo $$; exit 4");
	check("a long call moves", /goes on in the background as cmd-/.test(text) && /one/.test(text) && !/two/.test(text), text);
	await until("the moved command ends", () => it.ends() > 0);
	const command = it.state();
	const [first, one, two, last] = readCommandOutput(it.chat.dir, command.id).trim().split(/\r?\n/);
	check("it is the same process, with all its output and its own exit code", first === last && one === "one" && two === "two" && command.end?.details.exitCode === 4, [first, one, two, last, command.end]);
	await Bun.sleep(300);
	check("its end is told once", it.ends() === 1, it.ends());
}
{
	const it = bash({ foregroundLimitMs: 1_500 });
	await it.run(`${beats("moved")}; sleep 60`);
	it.desk.stop(it.chat.key, "user");
	await until("the stopped one ends", () => it.ends() > 0);
	check("a moved command can be stopped, with what it started", it.state().end?.details.cause === "stopped" && !(await lives("moved")), it.state().end);
}
{
	const it = bash({ holdMs: 5_000 });
	const text = await it.run(`${beats("own")}; echo bye; exit 3`, undefined, undefined, true);
	check("a short background command has its output and exit code in its call, and no other end", /bye/.test(text) && /exited with code 3$/.test(text) && !it.state(), text);
	await Bun.sleep(2_500);
	check("what it left running goes with it", !(await lives("own")), null);
}
{
	const it = bash({ holdMs: 1_500 });
	const [texts, ms] = await took(Promise.all(Array.from({ length: 5 }, (_, i) => it.run(`echo $$; echo ${i}; sleep 60`, 4, undefined, true))));
	check(`five wait side by side, then go on (${Math.round(ms)} ms)`, ms < 4_000 && texts.every((text) => /^Running in the background as cmd-/.test(text)), [texts, ms]);
	await until("all five end", () => it.ends() === 5);
	const all = commandState(readLedger(it.chat.dir)).commands;
	check("each is one process with the time limit of its real start", all.every(({ id, end }) => end?.details.cause === "timed-out" && (end.details.durationMs ?? 0) < 9_000 && readCommandOutput(it.chat.dir, id).trim().split(/\r?\n/).length === 2), all);
}
{
	const it = bash({ foregroundLimitMs: 1_500 });
	await it.run("sleep 60", 4);
	await until("the timed-out one ends", () => it.ends() > 0);
	const { cause, durationMs = 0 } = it.state().end?.details ?? {};
	check("a moved command keeps the time limit it started with", cause === "timed-out" && durationMs >= 3_900 && durationMs < 9_000, it.state().end);
}
{
	let moved = 0;
	const wrong = (await Promise.all(Array.from({ length: 24 }, async (_, i) => {
		const it = bash({ foregroundLimitMs: 400 + i * 40 });
		const text = await it.run("sleep 0.5; echo done");
		const background = text.startsWith("Still running");
		if (background) moved++;
		if (background) await until("it ends", () => it.ends() > 0);
		return background ? (it.ends() === 1 && readCommandOutput(it.chat.dir, it.state().id).includes("done") ? [] : [text]) : text.trim() === "done" && it.ends() === 0 ? [] : [text];
	}))).flat();
	check(`an end in the moment of the move is told once (${moved} of 24 moved)`, wrong.length === 0, wrong);
}
{
	const host = spawn(process.execPath, [import.meta.path, "die", dir], { stdio: "ignore" });
	await until("the other dev3 runs a command", () => existsSync(join(dir, "dies.beat")) && existsSync(join(dir, "held.beat")));
	host.kill("SIGKILL");
	await Bun.sleep(4_000);
	check("a command dies with its dev3", !(await lives("dies")), null);
	check("so does a background one its call still waits for", !(await lives("held")), null);
}

// The one left running on purpose ends now, and lets go of the folder.
writeFileSync(join(dir, "over"), "");
await Bun.sleep(1_000);
rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
console.log(failed.length ? `${failed.length} failed` : "all passed");
process.exit(failed.length ? 1 : 0);
