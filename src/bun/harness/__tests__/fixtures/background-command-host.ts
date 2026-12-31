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
import { setOwnHarnessEnabled } from "../../../harness-visibility";
import { RestartGate, restartWhenIdle } from "../../../restart-gate";
import { chunkPiVersion, HarnessAccountWorker } from "../../account-worker";
import { harnessIdleState, type HarnessTurnChange } from "../../board";
import type { CommandEnd, CommandSpec } from "../../command-process";
import type { CommandRunner } from "../../command-thread";
import { type ConversationDeps, HarnessConversations } from "../../conversation";
import { fileNotice, inboxFileIds } from "../../inbox";
import { harnessSessionId, readLedger } from "../../ledger";
import { markDev3HostThread } from "../../lock";
import { findHarnessSessionFile } from "../../transcript";
import { fixedRoutes } from "./fixed-routes";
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
const opening = /\[dev3\] Background command (cmd-\w+) ended: ([^.\n]*)[\s\S]*?Command: ([^\n]*)/g;
/** The ended commands a message list holds, in the order they came. */
const service = (command: string): Reply => ({ calls: [{ name: "bash", args: { command, background: true, service: true } }] });
const heard = (messages: Message[]) => messages.flatMap((message) => (message.role === "user" ? [...message.text.matchAll(opening)].map((match) => `${match[3]}: ${match[2].replace(/ after .*/, "")}`) : []));
const lastTool = (messages: Message[]) => messages.filter((message) => message.role === "tool").pop()?.text ?? "";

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
	async check(id: string) {
		return this.live.has(id) ? { quietMs: 0 } : null;
	}
	readonly moved: string[] = [];
	detach(id: string, moved: (output: { text: string; bytes: number; dropped: number }) => void): void {
		setImmediate(() => {
			const command = this.live.get(id)?.spec.command;
			if (command === undefined) return;
			this.moved.push(command);
			moved({ text: "so far\n", bytes: 7, dropped: 0 });
		});
	}
	end(command: string, over: Partial<CommandEnd> = {}): void {
		const found = [...this.live.values()].find((each) => each.spec.command === command);
		if (!found) return;
		this.live.delete(found.spec.id);
		found.onEnd({ cause: "exited", exitCode: 0, durationMs: 1_000, output: found.spec.feed && !this.moved.includes(command) ? { text: "", bytes: 0, dropped: 0 } : { text: `output of ${command}\n`, bytes: 20, dropped: 0 }, ...over });
	}
	get running(): string[] {
		return [...this.live.values()].map(({ spec }) => spec.command);
	}
}

interface Options {
	ask?: true;
	running?: number;
	updateWaitMs?: number;
	silenceMs?: number;
	reminderMs?: number;
	runner?: ScriptedRunner;
	workers?: Workers;
	/** How long a call waits for its command, and while the user's message waits. */
	limits?: { foregroundLimitMs?: number; userWaitMs?: number; holdMs?: number };
	endWindowMs?: number;
}

function chat(id: string, script: Script, { ask, running, updateWaitMs, silenceMs, reminderMs, runner = new ScriptedRunner(), workers: own = workers, limits, endWindowMs = 0 }: Options = {}) {
	scripts.set(id, script);
	const task = { id, worktreePath: worktree, foreignCode: false, projectTrusted: true, accountId: "contract", accountLabel: "Contract", configId: dev3ConfigId(ask ? DEV3_MODE_ASK_CHANGES : DEV3_MODE_NEVER_ASK, model) };
	const gate = new RestartGate();
	const events: HarnessConversationEvent[] = [];
	const board: HarnessTurnChange[] = [];
	let shown: string | null = null;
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
		workBeside: (_, work) => void (shown = work?.released ? "released" : work ? "waits" : null),
		reconcile: async () => {
			const idle = harnessIdleState(dir);
			if (idle) board.push(idle);
		},
		liveTask: async ({ taskId }) => (taskId === id ? task : null),
		saveMode: async (_, change) => Object.assign(task, change(task)),
		subagentRoutes: { chat: () => fixedRoutes(async () => own.place({ chat: id })), userSpoke: () => {} },
		endWindowMs, commands: { runner, holdMs: 0, serviceHoldMs: 0, ...limits, ...(running ? { running } : {}), ...(updateWaitMs !== undefined ? { updateWaitMs } : {}), ...(silenceMs !== undefined ? { silenceMs } : {}), ...(reminderMs !== undefined ? { reminderMs } : {}) },
	};
	const conversations = new HarnessConversations(deps);
	const records = () => (existsSync(dir) ? readLedger(dir) : []);
	const count = (type: string) => records().filter((record) => record.type === type).length;
	const ends = () => count("run-end");
	const it = {
		conversations, task, gate, events, runner, records, count, ends, dir, deps,
		card: () => board[board.length - 1],
		shown: () => shown,
		/** Every change the card heard of, `+` for a turn that ended with work beside it. */
		moves: () => board.map((change) => `${change.kind}${change.kind === "ended" && change.beside ? "+" : ""}`),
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

function handOver(it: ReturnType<typeof chat>): void {
	it.conversations.parkCommandsForQuit();
	const records = it.records().map((record) => record.type === "command-started" ? { ...record, pid: 99_999_999 } : record);
	writeFileSync(join(it.dir, "runs.jsonl"), records.map((record) => JSON.stringify(record)).join("\n") + "\n");
}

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
		const soFar = (await it.conversations.commandOutput(it.task, commandId)).output;
		it.runner.end("serve", { exitCode: 3 });
		await it.quiet(2);
		const view = await it.view();
		return {
			beside, soFar, handed, told, runs: it.ends(), stored: it.stored(), active: await it.active(), results: await it.results(), working: it.gate.working(),
			moves: it.moves(), gone: (await it.conversations.commandOutput(it.task, commandId)).output,
			parts: view.messages.flatMap((message) => (message.role === "user" ? (message.parts ?? []).flatMap((part) => (part.kind === "command" ? [{ command: part.command, exitCode: part.exitCode, output: part.output }] : [])) : [])),
			spec: (({ command, cwd, env, shell }) => ({ command, inWorktree: cwd === worktree, home: env.HOME === process.env.HOME, shell: shell.args }))(it.runner.specs[0]),
		};
	},

	/** What the card waits for: a finite command, never a service, nothing silent for ever, and nothing the user stopped. */
	async waits() {
		const served = chat("served", (step) => (step === 0 ? service("dev") : { text: "ok" }));
		await served.send();
		await served.quiet(1);
		const silent = chat("silent", (step) => (step === 0 ? background("quiet") : { text: "ok" }), { silenceMs: 700 });
		await silent.send();
		await silent.quiet(1);
		const held = silent.moves();
		await until("dev3 gave up on it", () => silent.count("command-service") === 1);
		await settle();
		const stopped = chat("stopped", (step) => (step === 0 ? background("serve") : { text: "ok" }));
		await stopped.send();
		await stopped.quiet(1);
		stopped.conversations.stopCommands(stopped.task);
		await settle();
		return { served: served.moves(), servedStill: await served.active(), held, silent: silent.moves(), silentStill: await silent.active(), silentShown: silent.shown(), stopped: stopped.moves(), runs: stopped.ends() };
	},

	/** A reminder wakes an idle agent and moves no card; one a busy agent has not read gives way to the newer; after a restart only the end is told. */
	async remind() {
		const reminders = (messages: Message[]) => messages.filter((message) => message.role === "user" && message.text.includes("[dev3] Still running")).length;
		let read = 0;
		const idle = chat("remind", (step, messages) => {
			read = Math.max(read, reminders(messages));
			return step === 0 ? background("hangs") : { text: "waiting" };
		}, { reminderMs: 600 });
		await idle.send();
		await idle.quiet(2);
		idle.conversations.stopCommands(idle.task);
		await settle();
		const woken = { read: read > 0, moves: idle.moves().slice(0, 4) };

		// Two are due while one step lasts.
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		let seen = 0;
		const busy = chat("busy", async (step, messages) => {
			if (step === 0) return background("hangs");
			if (step === 1) await held;
			seen = reminders(messages);
			return step === 1 ? { calls: [{ name: "bash", args: { command: "next" } }] } : { text: "ok" };
		}, { reminderMs: 400 });
		await busy.send();
		await until("two were handed over", () => busy.count("steer") === 2);
		release();
		await until("it goes on", () => busy.runner.running.includes("next"));
		busy.runner.end("next");
		await until("it read one", () => seen > 0);
		const once = { seen, runs: busy.count("run-start") };
		busy.conversations.stopCommands(busy.task);

		// dev3 goes with a reminder filed and unread.
		const gone = chat("gone", idles, { reminderMs: 60_000 });
		await gone.send();
		await gone.quiet(1);
		const [command] = gone.records().filter((record) => record.type === "command-started");
		fileNotice(gone.dir, "old-reminder", "[dev3] Still running in the background: old", { kind: "commands-running", commands: [{ commandId: command.id, handle: command.handle, command: "serve", elapsedMs: 600_000 }] });
		const ledger = join(gone.dir, "runs.jsonl");
		writeFileSync(ledger, readFileSync(ledger, "utf8").replace(/("type":"command-started".*?"instance":")[^"]*/g, "$1gone"));
		const next = new HarnessConversations({ ...gone.deps, restartGate: new RestartGate(), commands: { runner: new ScriptedRunner() } });
		await next.recoverAtBoot(project, gone.task);
		await next.drain(project, gone.task, { quiet: true });
		await gone.quiet(2);
		await settle();
		const session = readFileSync(findHarnessSessionFile(gone.dir, harnessSessionId(gone.task.id, gone.records()))!, "utf8");
		return { woken, once, restarted: { runs: gone.ends(), ends: gone.stored().length, old: session.includes("Still running in the background: old"), filed: inboxFileIds(gone.dir) } };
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

	/** A call that takes long moves; its sibling ends in the call, and the agent goes on with both. The end comes once, by itself. */
	async moves() {
		let seen: string[] = [];
		const it = chat("moves", (step, messages) => {
			if (step === 0) return { calls: ["long", "short"].map((command) => ({ name: "bash", args: { command } })) };
			if (step === 1) seen = messages.filter((message) => message.role === "tool").map((message) => message.text);
			return { text: `have ${heard(messages).length}` };
		}, { limits: { foregroundLimitMs: 300, userWaitMs: 300 } });
		await it.send();
		await until("both run", () => it.runner.running.length === 2);
		it.runner.end("short");
		await it.quiet(1);
		const beside = { active: await it.active(), stopped: [...it.runner.stopped] };
		it.runner.end("long", { exitCode: 7 });
		await it.quiet(2);
		await settle();
		return { long: seen.find((text) => text.startsWith("Still running")), others: seen.filter((text) => !text.startsWith("Still running")).length, beside, started: it.runner.specs.length, stored: it.stored(), runs: it.ends(), active: await it.active() };
	},

	/** Short ones end in their call, of a turn that stood still for them; ends close together wake once, none is lost when dev3 goes meanwhile. */
	async together() {
		let calls = 0;
		let results: string[] = [];
		const it = chat("together", (step, messages) => {
			calls++;
			if (step === 1) results = messages.filter((message) => message.role === "tool").map((message) => message.text);
			return step === 0 ? background("quick", "one", "two", "three", "last") : { text: `have ${heard(messages).length}` };
		}, { limits: { holdMs: 300 }, endWindowMs: 500 });
		await it.send();
		await until("all run", () => it.runner.running.length === 5);
		it.runner.end("quick", { exitCode: 0 });
		await it.quiet(1);
		for (const command of ["one", "two", "three"]) it.runner.end(command);
		await Bun.sleep(100);
		const early = { runs: it.ends(), moves: it.moves() };
		await it.quiet(2);
		const windowed = { calls, stored: it.stored(), moves: it.moves() };
		// Nothing else runs: nothing to wait for.
		const since = performance.now();
		it.runner.end("last");
		await it.quiet(3);
		const atOnce = performance.now() - since < 450;

		const gone = chat("together-gone", (step, messages) => (step === 0 ? background("first", "still") : { text: `have ${heard(messages).length}` }), { endWindowMs: 60_000 });
		await gone.send();
		await gone.quiet(1);
		gone.runner.end("first");
		await until("its end is on record", () => gone.count("command-ended") === 1);
		await settle();
		const waits = gone.ends();
		const ledger = join(gone.dir, "runs.jsonl");
		writeFileSync(ledger, readFileSync(ledger, "utf8").replace(/("type":"command-started".*?"instance":")[^"]*/g, "$1gone"));
		const next = new HarnessConversations({ ...gone.deps, restartGate: new RestartGate(), commands: { runner: new ScriptedRunner() } });
		await next.recoverAtBoot(project, gone.task);
		await next.drain(project, gone.task, { quiet: true });
		await gone.quiet(2);
		await settle();
		return { quick: results.filter((text) => text.startsWith("Running in the background")).length, results: results.length, early, windowed, atOnce, afterRestart: { waits, runs: gone.ends(), stored: gone.stored().map((each) => each.split(":")[0]).sort() } };
	},

	/** A PR notice neither ends a hold nor enters its turn; in the window it takes the collected end along, and nothing is told twice. */
	async noticed() {
		const taken: string[] = [];
		const seen = (messages: Message[]) => {
			const fresh = messages.slice(messages.map((message) => message.role).lastIndexOf("assistant") + 1);
			taken.push(fresh.flatMap(({ role, text }) => (role === "tool" ? ["tool"] : [...heard([{ role, text }]), ...(text.match(/notice \d/g) ?? [])])).join());
		};
		const it = chat("noticed", (step, messages) => {
			seen(messages);
			return step === 0 ? background("one", "still") : { text: "ok" };
		}, { limits: { holdMs: 400 }, endWindowMs: 600 });
		const notice = (n: number) => it.conversations.enqueue(project, it.task, `notice ${n}`, { afterTurn: { about: `pr-${n}` } });
		await it.send();
		await until("both are held", () => it.runner.running.length === 2);
		notice(1);
		await Bun.sleep(100);
		const held = it.runner.moved.length === 0;
		await it.quiet(2);
		it.runner.end("one");
		await until("its end is on record", () => it.count("command-ended") === 1);
		notice(2);
		await it.quiet(4);
		await Bun.sleep(700);
		return { held, taken, runs: it.ends(), stored: it.stored(), active: await it.active() };
	},

	/** The user's message does not wait for a long call; another agent's does. */
	async speaks() {
		let read = "";
		const it = chat("speaks", (step, messages) => {
			if (step === 0) return { calls: [{ name: "bash", args: { command: "long" } }] };
			read ||= messages.filter((message) => message.role === "user").map((message) => message.text).join("|");
			return { text: "ok" };
		}, { limits: { foregroundLimitMs: 60_000, userWaitMs: 200 } });
		await it.send();
		await until("it runs", () => it.runner.running.length === 1);
		it.conversations.enqueue(project, it.task, "from an agent", { origin: { kind: "agent-message", from: { kind: "task", ref: "<seq:12>" }, body: "from an agent" } });
		await Bun.sleep(400);
		const afterAgent = [...it.runner.moved];
		await it.conversations.steer(project, it.task, "from the user");
		await it.quiet(1);
		return { afterAgent, moved: it.runner.moved, stopped: it.runner.stopped, heard: read.includes("from the user"), active: await it.active() };
	},

	/** A subagent's result waits for its own moved command, and what the parent hears comes after it. */
	async child() {
		let answered = "";
		chat("child-own", (step, messages) => (step === 0 ? { calls: [{ name: "bash", args: { command: "tests" } }] } : { text: `child heard ${heard(messages).join()}` }));
		scripts.set("child", (step, messages) => {
			answered = messages.find((message) => message.role === "user" && message.text.includes("[dev3] Subagent"))?.text ?? "";
			return step === 0 ? { calls: [{ name: "subagent", args: { task: "P:child-own", label: "tests", role: "worker" } }] } : { text: "ok" };
		});
		const it = chat("child", scripts.get("child")!, { limits: { foregroundLimitMs: 200, userWaitMs: 200 } });
		await it.send();
		await until("its command moved", () => it.runner.moved.length === 1);
		await settle();
		const early = it.count("subagent-ended");
		it.runner.end("tests", { exitCode: 5 });
		await it.quiet(2);
		return { early, answered: /child heard .*/.exec(answered)?.[0], started: it.runner.specs.length, ownNotices: it.count("command-started") };
	},

	/** An edit of the message that started it: it stops, and the new branch never hears of it. One a restart refuses stops nothing. */
	async edit() {
		const it = chat("edit", (step, messages) => (messages.some((message) => message.text.includes("edited")) ? { text: "new branch" } : idles(step, messages)));
		await it.send();
		await it.quiet(1);
		const { messages } = await it.view();
		const edit = () => it.conversations.edit(project, it.task, messages.find((message) => message.role === "user")!.id, "P:edit edited");
		const other = it.gate.hold("another chat's work");
		it.gate.requestRestart({ source: "update", cutCommands: "all", perform: async () => ({ restarting: true }) });
		const refused = { error: await edit().then(() => null, (error: Error) => error.name), stopped: [...it.runner.stopped], active: await it.active() };
		it.gate.cancel();
		other.release();
		await edit();
		await it.quiet(2);
		await settle();
		return { refused, stopped: it.runner.stopped, stored: it.stored(), active: await it.active(), results: await it.results(), runs: it.ends() };
	},

	/** A real bash tool call through the gate; only the process runner and the old dev3's death are simulated. */
	async restartable() {
		const it = chat("repeat", (step) => step === 0 ? { calls: [{ name: "bash", args: { command: "wait", background: true, restartable: true, timeout: 90 } }] } : { text: "ok" });
		await it.send();
		await it.quiet(1);
		handOver(it);
		const runner = new ScriptedRunner();
		const boot = () => new HarnessConversations({ ...it.deps, restartGate: new RestartGate(), commands: { runner } }).recoverAtBoot(project, it.task);
		await Promise.all([boot(), boot()]);
		const runs = it.ends();
		const wait = runner.specs[0];
		runner.end("wait");
		await it.quiet(2);
		return { started: runner.specs.map((each) => each.command), runs, same: wait?.id === it.runner.specs[0].id && wait?.cwd === worktree && wait?.env.DEV3_TASK_ID === it.task.id, left: wait?.timeoutMs, told: it.stored().filter((line) => line.startsWith("wait:")) };
	},

	async changedAccount() {
		const it = chat("switch", (step) => step === 0 ? { calls: [{ name: "bash", args: { command: "wait", background: true, restartable: true } }] } : { text: "ok" });
		const registry = await it.deps.harnessAccounts();
		it.deps.harnessAccounts = async () => ({ ...registry, accounts: [...registry.accounts, { id: "other", label: "Other", email: null, signedIn: true }] });
		it.deps.saveChoice = async (_, patch, configId) => Object.assign(it.task, patch, { configId: configId(it.task) });
		await it.send();
		await it.quiet(1);
		const list = () => it.conversations.restartCommands().commands.map(({ name }) => name);
		const before = list();
		await it.conversations.setAccount(project, it.task, "other", null, null);
		const after = list();
		let ended: number | undefined;
		const decision = await restartWhenIdle("update", async () => {
			ended = it.count("command-ended");
			return { restarting: true };
		}, it.gate);
		it.runner.end("wait");
		await until("restart after exit", () => ended !== undefined);
		return { before, after, decision, ended };
	},

	async changedPermission() {
		const it = chat("permission", (step) => step === 0 ? { calls: [{ name: "bash", args: { command: "wait", background: true, restartable: true } }] } : { text: "ok" });
		await it.send();
		await it.quiet(1);
		handOver(it);
		it.task.configId = dev3ConfigId(DEV3_MODE_ASK_CHANGES, model);
		const runner = new ScriptedRunner();
		const next = new HarnessConversations({ ...it.deps, restartGate: new RestartGate(), commands: { runner } });
		await next.recoverAtBoot(project, it.task);
		await next.drain(project, it.task, { quiet: true });
		await it.quiet(2);
		return { started: runner.specs.length, told: it.stored() };
	},

	/** dev3 died with a command at work: the next one says so once, with what its log holds, and never that it finished. */
	async died() {
		let told = "";
		const it = chat("died", (step, messages) => {
			if (heard(messages).length) told = messages[messages.length - 1].text;
			return idles(step, messages);
		});
		await it.send();
		await it.quiet(1);
		const ledger = join(it.dir, "runs.jsonl");
		const log = join(workDir, "died.log");
		writeFileSync(log, `${"early line\n".repeat(10_000)}last words\n`);
		it.records().forEach((record) => record.type === "command-started" && writeFileSync(ledger, readFileSync(ledger, "utf8").replace(JSON.stringify(record.log), JSON.stringify(log))));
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
		return { runs: it.ends(), stored: it.stored(), active: view.commands?.active.length, ended: it.count("command-ended"), output: /last words\n<\/command-output>\nLog: .*died\.log/.test(told) };
	},
};

export async function runScenarios(): Promise<unknown> {
	const results: Record<string, unknown> = {};
	for (const [name, run] of Object.entries(scenarios)) results[name] = await run().catch((error) => { throw new Error(`${name}: ${String((error as Error)?.stack ?? error)}`); });
	fake.stop();
	await workers.pool.stopAll("done");
	return results;
}
