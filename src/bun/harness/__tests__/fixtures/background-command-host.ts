/**
 * Background commands in one dev3 host: the real worker and conversations against the scripted provider, with a
 * stand-in for the thread that runs the commands, so a scenario decides when each one ends.
 * Runs inside the test process (`in-memory.ts`); a prompt `P:<scenario>` plays the script the scenario gave.
 */
import "./exit-with-parent";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { dev3ConfigId, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK } from "../../../../shared/dev3-agent";
import type { HarnessConversationEvent } from "../../../../shared/harness-conversation";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import type { RestartSource } from "../../../../shared/restart-wait";
import { setOwnHarnessEnabled } from "../../../harness-visibility";
import { RestartGate } from "../../../restart-gate";
import { chunkPiVersion, HarnessAccountWorker } from "../../account-worker";
import { harnessIdleState, type HarnessTurnChange } from "../../board";
import type { CommandEnd, CommandSpec } from "../../command-process";
import type { CommandRunner } from "../../command-thread";
import { type ConversationDeps, HarnessConversations } from "../../conversation";
import { harnessSessionId, readLedger } from "../../ledger";
import { markDev3HostThread } from "../../lock";
import { findHarnessSessionFile } from "../../transcript";
import { fakeModelsJson, startFakeOpenAI } from "./fake-openai";
import { pooledWorkers } from "./pooled-workers";

const [chunkPath, workDir] = process.argv.slice(2);
const dev3Home = join(workDir, "home", ".dev3.0");
if (process.env.DEV3_HOME !== dev3Home || process.env.HOME !== join(workDir, "home")) throw new Error("run with the scenario's own HOME and DEV3_HOME");
markDev3HostThread();
setOwnHarnessEnabled(true);

type Message = { role: string; text: string };
type Reply = string | { calls: { name: string; args: unknown }[] } | { text: string } | { status: number } | null;
type Script = (step: number, messages: Message[]) => Reply | Promise<Reply>;

const scripts = new Map<string, Script>();
const fake = startFakeOpenAI({
	bashReply: async (_, messages) => {
		const first = messages.map((message) => (message.role === "user" ? /\bP:([\w-]+)/.exec(message.text) : null)).find(Boolean);
		return (first && (await scripts.get(first[1])?.(messages.filter((message) => message.role === "assistant").length, messages))) ?? { text: "no script" };
	},
});

const [agentDir, worktree] = ["agent", "worktree"].map((name) => {
	mkdirSync(join(workDir, name), { recursive: true });
	return join(workDir, name);
});
writeFileSync(join(agentDir, "models.json"), fakeModelsJson(fake.baseUrl));
writeFileSync(join(agentDir, "auth.json"), "{}");
const pooled = (policy?: { idleTimeoutMs: number }) => pooledWorkers((pool) => new HarnessAccountWorker({
	pool, accountId: "contract", agentDir, chunkPath,
	quickjsWasmPath: join(dirname(chunkPath), "quickjs.wasm"),
	workerPath: resolve(import.meta.dirname, "../../../workers/harness-worker.ts"),
	...(policy ? { policy } : {}),
}));
type Workers = ReturnType<typeof pooled>;
const workers = pooled();
const project = { id: "project", path: join(workDir, "project"), projectTrusted: true };
const model = { provider: "fake", id: "fake-bash" };

const background = (...commands: string[]): Reply => ({ calls: commands.map((command) => ({ name: "bash", args: { command, background: true } })) });
const look = (args: object): Reply => ({ calls: [{ name: "background_command", args }] });
const opening = /\[dev3\] Background command (cmd-\w+) ended: ([^.\n]*)[\s\S]*?Command: ([^\n]*)/g;
/** The ended commands a message list holds, in the order they came. */
const heard = (messages: Message[]) => messages.flatMap((message) => (message.role === "user" ? [...message.text.matchAll(opening)].map((match) => `${match[3]}: ${match[2].replace(/ after .*/, "")}`) : []));
const lastTool = (messages: Message[]) => messages.filter((message) => message.role === "tool").pop()?.text ?? "";
const handleIn = (messages: Message[]) => /cmd-\w+/.exec(messages.filter((message) => message.role === "tool").map((message) => message.text).join("\n"))?.[0] ?? "";

async function until(what: string, test: () => boolean, ms = 30_000): Promise<void> {
	const end = performance.now() + ms;
	while (!test()) {
		if (performance.now() > end) throw new Error(`never happened: ${what}`);
		await Bun.sleep(10);
	}
}

/** Commands end when the scenario says so, or when they are stopped. */
class ScriptedRunner implements CommandRunner {
	readonly specs: CommandSpec[] = [];
	readonly stopped: string[] = [];
	private readonly live = new Map<string, { spec: CommandSpec; onEnd: (end: CommandEnd) => void }>();
	constructor(private readonly options: { endsBeforeStart?: boolean; stopMs?: number } = {}) {}

	async start(spec: CommandSpec, onEnd: (end: CommandEnd) => void): Promise<void> {
		this.specs.push(spec);
		this.live.set(spec.id, { spec, onEnd });
		if (this.options.endsBeforeStart) this.end(spec.command);
	}
	stop(id: string): void {
		const command = this.live.get(id)?.spec.command;
		if (command === undefined) return;
		this.stopped.push(command);
		setTimeout(() => this.end(command, { cause: "stopped", exitCode: null }), this.options.stopMs ?? 5);
	}
	async read(id: string) {
		return this.live.has(id) ? { text: "so far\n", bytes: 7, dropped: 0 } : null;
	}
	end(command: string, over: Partial<CommandEnd> = {}): void {
		const found = [...this.live.values()].find((each) => each.spec.command === command);
		if (!found) return;
		this.live.delete(found.spec.id);
		found.onEnd({ cause: "exited", exitCode: 0, durationMs: 1_000, output: { text: `output of ${command}\n`, bytes: 20, dropped: 0 }, ...over });
	}
	get running(): string[] {
		return [...this.live.values()].map(({ spec }) => spec.command);
	}
}

interface Options {
	ask?: true;
	running?: number;
	updateWaitMs?: number;
	runner?: ScriptedRunner;
	workers?: Workers;
}

function chat(id: string, script: Script, { ask, running, updateWaitMs, runner = new ScriptedRunner(), workers: own = workers }: Options = {}) {
	scripts.set(id, script);
	const task = { id, worktreePath: worktree, foreignCode: false, projectTrusted: true, accountId: "contract", accountLabel: "Contract", configId: dev3ConfigId(ask ? DEV3_MODE_ASK_CHANGES : DEV3_MODE_NEVER_ASK, model) };
	const gate = new RestartGate();
	const events: HarnessConversationEvent[] = [];
	const board: HarnessTurnChange[] = [];
	const dir = harnessTaskDataDir(dev3Home, project, id);
	const deps: ConversationDeps = {
		restartGate: gate, dev3Home,
		harnessAccounts: async () => ({ accounts: [{ id: "contract", label: "Contract", email: null, signedIn: true }], activeId: null }),
		defaultModel: () => model,
		account: async (accountId) => ({ id: accountId, agentDir }),
		worker: own.place,
		push: (event) => void events.push(event),
		bundledPiVersion: () => chunkPiVersion(chunkPath),
		turnStatus: async (_, change) => void board.push(change),
		reconcile: async () => {
			const idle = harnessIdleState(dir);
			if (idle) board.push(idle);
		},
		liveTask: async ({ taskId }) => (taskId === id ? task : null),
		saveMode: async (_, change) => Object.assign(task, change(task)),
		commands: { runner, ...(running ? { running } : {}), ...(updateWaitMs !== undefined ? { updateWaitMs } : {}) },
	};
	const conversations = new HarnessConversations(deps);
	const records = () => (existsSync(dir) ? readLedger(dir) : []);
	const count = (type: string) => records().filter((record) => record.type === type).length;
	const ends = () => count("run-end");
	const it = {
		conversations, task, gate, events, runner, records, count, ends, dir, deps,
		card: () => board[board.length - 1],
		send: (text = `P:${id}`) => conversations.send(project, task, text),
		view: () => conversations.conversation(project, task),
		stored: () => {
			const file = findHarnessSessionFile(dir, harnessSessionId(id, records()));
			return !file ? [] : readFileSync(file, "utf8").split("\n").filter(Boolean)
				.map((line) => JSON.parse(line) as { type: string; message?: { role: string; content?: unknown } })
				.filter((entry) => entry.type === "message" && entry.message?.role === "user")
				.flatMap((entry) => heard([{ role: "user", text: typeof entry.message?.content === "string" ? entry.message.content : ((entry.message?.content ?? []) as { text?: string }[]).map((part) => part.text ?? "").join("\n") }]));
		},
		/** `runs` turns ended and none is at work; commands may be. */
		quiet: (runs: number) => until(`${id}: ${runs} runs ended`, () => ends() >= runs && events.filter((event) => event.kind === "turn-ended").length >= runs),
		active: async () => ((await it.view()).commands?.active ?? []).map(({ command, state }) => `${command}:${state}`),
		results: async () => ((await it.view()).commands?.results ?? []).map(({ command, cause }) => `${command}:${cause}`),
	};
	return it;
}

const idles: Script = (step, messages) => (step === 0 ? background("serve") : { text: `have ${heard(messages).length}` });
const settle = () => Bun.sleep(250);

const scenarios: Record<string, () => Promise<unknown>> = {
	/** The turn ends beside the command, whose end wakes the agent with its exit code and output. */
	async after() {
		let told = "";
		let handed = "";
		const it = chat("after", (step, messages) => {
			if (step === 1) handed = lastTool(messages);
			if (heard(messages).length) told = messages[messages.length - 1].text;
			return idles(step, messages);
		});
		await it.send();
		await it.quiet(1);
		const beside = { active: await it.active(), card: it.card(), working: it.gate.working() };
		const [{ commandId }] = (await it.view()).commands!.active;
		const soFar = await it.conversations.commandOutput(it.task, commandId);
		it.runner.end("serve", { exitCode: 3 });
		await it.quiet(2);
		const view = await it.view();
		return {
			beside, soFar, handed, told, runs: it.ends(), stored: it.stored(), active: await it.active(), results: await it.results(), working: it.gate.working(),
			gone: await it.conversations.commandOutput(it.task, commandId),
			parts: view.messages.flatMap((message) => (message.role === "user" ? (message.parts ?? []).flatMap((part) => (part.kind === "command" ? [{ command: part.command, exitCode: part.exitCode, output: part.output }] : [])) : [])),
			spec: (({ command, cwd, env, shell }) => ({ command, inWorktree: cwd === worktree, home: env.HOME === process.env.HOME, shell: shell.args }))(it.runner.specs[0]),
		};
	},

	/** It ends while the turn works: that turn hears of it. */
	async during() {
		const it = chat("during", async (step, messages) => {
			if (step === 0) return background("test");
			if (step === 1) {
				it.runner.end("test");
				return "sleep 0.2";
			}
			return { text: `have ${heard(messages).length}` };
		});
		await it.send();
		await it.quiet(1);
		await settle();
		return { runs: it.ends(), stored: it.stored() };
	},

	/** It ends before its start is answered. */
	async instant() {
		const order: string[] = [];
		const it = chat("instant", (step, messages) => {
			if (step === 1) order.push(lastTool(messages).startsWith("Running in the background as cmd-") ? "handle" : "?");
			if (heard(messages).length && !order.includes("end")) order.push("end");
			return step === 0 ? background("true") : { text: "ok" };
		}, { runner: new ScriptedRunner({ endsBeforeStart: true }) });
		await it.send();
		await until("told", () => it.stored().length === 1);
		await it.quiet(1);
		return { order, stored: it.stored(), started: it.count("command-started"), ended: it.count("command-ended") };
	},

	/** Three that end together while the agent rests cost at most the turn that wakes and one more message in it. */
	async together() {
		const it = chat("together", (step, messages) => (step === 0 ? background("a", "b", "c") : { text: `have ${heard(messages).length}` }));
		await it.send();
		await it.quiet(1);
		for (const command of ["a", "b", "c"]) it.runner.end(command);
		await until("told", () => it.stored().length === 3);
		await settle();
		return { runs: it.ends(), stored: it.stored().sort() };
	},

	/** The user's Stop of the turn leaves commands alone, and their end wakes nobody until the user speaks. */
	async stop() {
		const it = chat("stop", (step, messages) => (step === 0 ? background("serve", "test") : heard(messages).length ? { text: "heard" } : "sleep 30"));
		await it.send();
		await until("its own command runs", () => it.events.some((event) => event.kind === "tool-started" && JSON.stringify(event).includes("sleep 30")));
		it.conversations.abort(it.task.id);
		await it.quiet(1);
		const left = { stopped: [...it.runner.stopped], active: await it.active() };
		it.runner.end("test");
		await settle();
		const quiet = { runs: it.ends(), stored: it.stored(), results: await it.results(), active: await it.active() };
		await it.send("go on");
		await it.quiet(2);
		return { left, quiet, stored: it.stored(), active: await it.active() };
	},

	/** Past the limit a start is refused, and one that ended makes room. */
	async limit() {
		const said: string[] = [];
		const it = chat("limit", async (step, messages) => {
			said.push(lastTool(messages));
			if (step === 0) return background("a", "b", "over");
			if (step === 1) {
				it.runner.end("a");
				await until("a ended", () => it.count("command-ended") === 1);
				return background("next");
			}
			return { text: "ok" };
		}, { running: 2 });
		await it.send();
		await it.quiet(1);
		return { refused: said[1].replace(/cmd-\w+/g, "cmd"), ran: it.runner.specs.map((spec) => spec.command) };
	},

	/** The agent looks, then stops one: the answer carries its end, and no message repeats it. */
	async agent() {
		const said: string[] = [];
		const it = chat("agent", (step, messages) => {
			said.push(lastTool(messages));
			const handle = handleIn(messages);
			return [background("serve"), look({}), look({ handle }), look({ handle, stop: true }), look({ handle: "cmd-nothere" }), look({}), { text: "done" }][step] ?? { text: "?" };
		});
		await it.send();
		await it.quiet(1);
		await settle();
		return { said: said.slice(2).map((text) => text.replace(/cmd-[0-9a-f]{8}/g, "cmd").replace(/\d+ s\b/g, "N s").replace(/^Log: .*$/gm, "Log")), stored: it.stored(), runs: it.ends(), results: await it.results() };
	},

	/** The user stops one in the panel: during a turn the agent hears of it, at rest nobody is woken. */
	async "user-stop"() {
		const it = chat("user-stop", idles);
		await it.send();
		await it.quiet(1);
		const stopped = it.conversations.stopCommands(it.task);
		await until("ended", () => it.count("command-ended") === 1);
		await settle();
		const quiet = { runs: it.ends(), stored: it.stored(), results: await it.results(), active: await it.active() };
		const late = it.conversations.stopCommands(it.task);
		await it.send("go on");
		await it.quiet(2);
		return { stopped, late, quiet, stored: it.stored() };
	},

	/** A stop thrown at the moment it ends by itself: one end, one message. */
	async race() {
		const it = chat("race", idles, { runner: new ScriptedRunner({ stopMs: 0 }) });
		await it.send();
		await it.quiet(1);
		it.conversations.stopCommands(it.task);
		it.runner.end("serve", { exitCode: 7 });
		await until("ended", () => it.count("command-ended") === 1);
		await settle();
		await it.send("go on");
		await until("told", () => it.stored().length > 0);
		await settle();
		return { ended: it.count("command-ended"), stored: it.stored() };
	},

	/** The task closes: its commands stop first, and none may start after. */
	async close() {
		const it = chat("close", idles, { runner: new ScriptedRunner({ stopMs: 80 }) });
		await it.send();
		await it.quiet(1);
		await it.conversations.stopTask(it.task.id);
		const atClose = { running: it.runner.running, ended: it.count("command-ended") };
		await settle();
		return { atClose, runs: it.ends() };
	},

	/** Approval comes before the start, as for any other command, and a refusal starts nothing. */
	async approve() {
		const it = chat("approve", (step, messages) => (step === 0 ? background("yes") : step === 1 ? background("no") : { text: `have ${heard(messages).length}` }), { ask: true });
		const approval = () => {
			const last = it.events.filter((event) => event.kind === "approval").pop();
			return last?.kind === "approval" ? last.approval : null;
		};
		const decide = async (allow: boolean, not?: string) => {
			await until("it asks", () => approval() !== null && approval()!.parkedAt !== not);
			const { parkedAt, calls } = approval()!;
			const before = it.runner.specs.map((spec) => spec.command);
			await it.conversations.decide(project, it.task, { parkedAt, argsHashes: calls.map((call) => call.argsHash) }, allow);
			return { parkedAt, before, summary: calls[0].summary };
		};
		await it.send();
		const first = await decide(true);
		await until("it started", () => it.runner.specs.length === 1);
		const second = await decide(false, first.parkedAt);
		await until("the turn ended", () => it.ends() >= 1 && it.gate.chats().length <= 1);
		await settle();
		return { before: first.before, summary: first.summary, atSecond: second.before, ran: it.runner.specs.map((spec) => spec.command) };
	},

	/** An edit of the message that started it: it stops, and the new branch never hears of it. */
	async edit() {
		const it = chat("edit", (step, messages) => (messages.some((message) => message.text.includes("edited")) ? { text: "new branch" } : idles(step, messages)));
		await it.send();
		await it.quiet(1);
		const { messages } = await it.view();
		await it.conversations.edit(project, it.task, messages.find((message) => message.role === "user")!.id, "P:edit edited");
		await it.quiet(2);
		await settle();
		return { stopped: it.runner.stopped, stored: it.stored(), active: await it.active(), results: await it.results(), runs: it.ends() };
	},

	/** An update waits for a running command, but not for long; a restart a person asked for does not wait. */
	async restart() {
		const ask = async (id: string, source: RestartSource) => {
			const it = chat(id, idles, { updateWaitMs: 400 });
			await it.send();
			await it.quiet(1);
			const at = performance.now();
			const performed = Promise.withResolvers<number>();
			it.gate.requestRestart({ source, async perform() { performed.resolve(performance.now() - at); return { restarting: false }; } });
			return { waited: (await performed.promise) > 300, running: it.runner.running };
		};
		return { update: await ask("restart-update", "update-auto"), person: await ask("restart-person", "update") };
	},

	/** dev3 died with a command at work: the next one says so once, and never that it finished. */
	async died() {
		const it = chat("died", idles);
		await it.send();
		await it.quiet(1);
		const ledger = join(it.dir, "runs.jsonl");
		writeFileSync(ledger, readFileSync(ledger, "utf8").replace(/("type":"command-started".*?"instance":")[^"]*/g, "$1gone"));
		const next = new HarnessConversations({ ...it.deps, restartGate: new RestartGate(), commands: { runner: new ScriptedRunner() } });
		await next.recoverAtBoot(project, it.task);
		await next.drain(project, it.task, { quiet: true });
		await until("told", () => it.stored().length === 1);
		await it.quiet(2);
		await next.recoverAtBoot(project, it.task);
		await next.drain(project, it.task, { quiet: true });
		await settle();
		const view = await next.conversation(project, it.task);
		return { runs: it.ends(), stored: it.stored(), active: view.commands?.active.length, ended: it.count("command-ended") };
	},

	/** The request that carried the result failed: the next message brings it, once. */
	async lost() {
		let fail = true;
		const it = chat("lost", (step, messages) => {
			if (step === 0) return background("test");
			if (heard(messages).length && fail) return (fail = false, { status: 400 });
			return { text: "ok" };
		});
		await it.send();
		await it.quiet(1);
		it.runner.end("test");
		await it.quiet(2);
		await it.send("go on");
		await it.quiet(3);
		return { stored: it.stored() };
	},

	/** The chat's worker ends for idleness, and the wake runs in another one: the command knows nothing of either. */
	async "worker-gone"() {
		const own = pooled({ idleTimeoutMs: 300 });
		const other = Promise.withResolvers<void>();
		const said: string[] = [];
		const it = chat("worker-gone", (step, messages) => {
			if (step === 0) return background("serve", "test");
			if (!heard(messages).length) return { text: "waiting" };
			said.push(lastTool(messages));
			const handles = messages.filter((message) => message.role === "tool").flatMap((message) => /background as (cmd-\w+)/.exec(message.text)?.[1] ?? []);
			return said.length === 1 ? look({}) : said.length === 2 ? look({ handle: handles[0], stop: true }) : { text: "done" };
		}, { workers: own });
		// A second chat at work keeps a worker of its own, so the idle one is not the last.
		const neighbour = chat("neighbour", async () => (await other.promise, { text: "ok" }), { workers: own });
		await neighbour.send();
		await it.send();
		await it.quiet(1);
		const [first, second] = own.spawned;
		const mine = second;
		await until("the chat's worker ended", () => !mine.isAlive);
		const beside = { workers: own.spawned.length, neighbourAlive: first.isAlive, running: it.runner.running, active: await it.active(), stopped: [...it.runner.stopped] };
		other.resolve();
		await neighbour.quiet(1);
		it.runner.end("test", { exitCode: 2 });
		await it.quiet(2);
		await settle();
		const after = { mineAlive: mine.isAlive, runs: it.ends(), stored: it.stored(), listed: said[1].replace(/cmd-\w+/, "cmd").replace(/\d+ s/, "N s"), stopped: it.runner.stopped, active: await it.active(), outcomes: it.records().flatMap((record) => (record.type === "run-end" ? [record.outcome] : [])) };
		await own.pool.stopAll("done");
		return { beside, after };
	},

	/** What the model is told of it. */
	async schema() {
		const it = chat("schema", () => ({ text: "ok" }));
		await it.send();
		await it.quiet(1);
		const request = fake.requests.filter((each) => each.raw.some((raw) => raw.includes("P:schema"))).pop();
		return { tool: request?.tools.includes("background_command"), flag: /"background":\{"type":"boolean"/.test(request?.schema ?? ""), advice: /never with nohup or &/.test(request?.system ?? "") };
	},
};

export async function runScenarios(): Promise<unknown> {
	const results: Record<string, unknown> = {};
	for (const [name, run] of Object.entries(scenarios)) results[name] = await run().catch((error) => { throw new Error(`${name}: ${String((error as Error)?.stack ?? error)}`); });
	fake.stop();
	await workers.pool.stopAll("done");
	return results;
}
