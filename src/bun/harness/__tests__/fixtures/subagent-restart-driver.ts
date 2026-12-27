/**
 * Subagents through restarts of dev3, each dev3 a process of its own and the provider outside them all, so it counts
 * every request. Run on macOS/Linux with bash, from a throwaway environment (importing the backend writes there):
 * `env -i PATH="$PATH" HOME=<dir>/home TMPDIR=<dir>/tmp DEV3_TEST_ROOT=<dir>/dev3 bun src/bun/harness/__tests__/fixtures/subagent-restart-driver.ts [scenario|all] [modes]`
 * `modes`: DEV3_HARNESS_PROCESS of the first and the later dev3s, as in `restart-driver.ts`.
 */
import "./exit-with-parent";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildHarnessChunk } from "../../../../../scripts/build-harness-chunk";
import { dev3ConfigId, DEV3_MODE_NEVER_ASK } from "../../../../shared/dev3-agent";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import type { ConversationDeps } from "../../conversation";
import type { LedgerRecord } from "../../ledger";
import { fakeModelsJson, startFakeOpenAI } from "./fake-openai";

const model = { provider: "fake", id: "fake-bash" };
const project = (dir: string) => ({ id: "project", path: join(dir, "project"), projectTrusted: true });
const dataOf = (dir: string) => harnessTaskDataDir(join(dir, "home", ".dev3.0"), project(dir), "task");

/** One dev3. It sends or recovers, then does what the file `do` says until it ends. */
async function host(root: string, scenario: string, phase: string, running: number) {
	const dir = join(root, scenario);
	assert.equal(process.env.HOME, join(dir, "home"));
	assert.equal(process.env.DEV3_HOME, join(dir, "home", ".dev3.0"));
	const { markDev3HostThread } = await import("../../lock");
	const { setOwnHarnessEnabled } = await import("../../../harness-visibility");
	const { HarnessAccountWorker, chunkPiVersion } = await import("../../account-worker");
	const { HarnessConversations } = await import("../../conversation");
	const { recordHarnessQuit } = await import("../../run-turn");
	const { RestartGate } = await import("../../../restart-gate");
	const { fixedRoutes } = await import("./fixed-routes");
	const { pooledWorkers } = await import("./pooled-workers");
	markDev3HostThread();
	setOwnHarnessEnabled(true);
	const task = { id: "task", worktreePath: join(dir, "worktree"), foreignCode: scenario === "kill-foreign", foreignBypass: true as const, projectTrusted: true, accountId: "contract", accountLabel: "Contract", configId: dev3ConfigId(DEV3_MODE_NEVER_ASK, model) };
	const chunkPath = join(root, "harness", "pi-sdk.js");
	const agentDir = join(dir, "agent");
	const workers = pooledWorkers((pool) => new HarnessAccountWorker({
		pool, accountId: "contract", agentDir, chunkPath, quickjsWasmPath: join(root, "harness", "quickjs.wasm"),
		workerPath: resolve(import.meta.dir, "../../../workers/harness-worker.ts"),
	}));
	const gate = new RestartGate();
	const deps: ConversationDeps = {
		restartGate: gate, dev3Home: join(dir, "home", ".dev3.0"),
		harnessAccounts: async () => ({ accounts: [{ id: "contract", label: "Contract", signedIn: true }], activeId: null }),
		defaultModel: () => model, account: async (id) => ({ id, agentDir }), worker: workers.place,
		subagentRoutes: { chat: () => fixedRoutes(async () => workers.place({ chat: "task" })), userSpoke: () => {} },
		subagentLimits: { running }, ...(scenario.startsWith("command") ? { commands: { foregroundLimitMs: 300, updateWaitMs: 1_000 } } : {}), push: () => {}, bundledPiVersion: () => chunkPiVersion(chunkPath),
		turnStatus: async () => {}, reconcile: async () => {}, liveTask: async () => task,
	};
	const conversations = new HarnessConversations(deps);
	const say = (what: string) => appendFileSync(join(dir, "said"), `${what}\n`);
	if (phase === "0") await conversations.send(project(dir), task, `P:${scenario}`);
	else {
		if (!(await conversations.recoverAtBoot(project(dir), task))) await conversations.drain(project(dir), task, { respectHold: true });
		say("booted");
	}
	const order = join(dir, "do");
	for (;;) {
		await Bun.sleep(5);
		if (!existsSync(order)) continue;
		const what = readFileSync(order, "utf8");
		rmSync(order);
		if (what === "restart" || what === "restart-auto") {
			const asked = performance.now();
			gate.requestRestart({ source: what === "restart" ? "update" : "update-auto", perform: async () => {
				say(`restarted ${Math.round(performance.now() - asked)}`);
				setTimeout(() => process.exit(0), 5);
				return { restarting: true };
			} });
			say("asked");
		} else if (what === "cancel") say(`cancelled ${gate.working()} ${gate.cancel()}`);
		else if (what === "quit") {
			gate.commitPaused();
			recordHarnessQuit();
			process.exit(0);
		} else if (what === "lose") await Promise.all(workers.spawned.map((worker) => worker.terminate()));
		else if (what === "crash-engine") {
			const { engineProcesses } = await import("../../../started-processes");
			for (const pid of engineProcesses().keys()) process.kill(pid, "SIGKILL");
		} else if (what === "end") {
			await workers.pool.stopAll("done");
			process.exit(0);
		}
	}
}

type Reply = string | string[] | { calls: { name: string; args: unknown }[] } | { text: string };
interface Seen { who: string; step: number; texts: string[] }
interface Run {
	dir: string;
	/** Every request a child or the parent made, over all dev3s. */
	seen: Seen[];
	records: () => readonly LedgerRecord[];
	marks: () => string[];
	until: (what: string, test: () => boolean) => Promise<void>;
	order: (what: string) => void;
	/** The next dev3, once this one is gone. */
	next: () => Promise<void>;
	kill: () => Promise<void>;
	waited: () => number;
	free: (name: string) => void;
}
interface Scenario {
	running?: number;
	parent?: (step: number, texts: string[]) => Reply;
	child: (name: string, step: number, texts: string[], run: Run) => Reply | Promise<Reply>;
	children?: string[];
	play: (run: Run) => Promise<void>;
	check?: (run: Run) => void;
}

/** A command that leaves a mark, then stays until it is freed, and leaves another: one that ran twice shows. */
const step = (name: string, held = true) => `echo ${name}-begin >> marks; ${held ? `for i in {1..600}; do [ -f free-${name} ] && break; sleep 0.05; done; ` : ""}echo ${name}-end >> marks; echo out-${name}`;
const ended = (run: Run) => run.records().flatMap((record) => (record.type === "subagent-ended" ? [record] : []));
const settled = (run: Run, count = 1) => run.until("the results", () => ended(run).length >= count && heard(run).length >= count);
/** The results the parent's requests held, each once however often it was sent. */
const heard = (run: Run) => [...new Set(run.seen.filter((each) => each.who === "P").flatMap((each) => each.texts.flatMap((text) => [...text.matchAll(/\[dev3\] Subagent sub-\w+ ended[^\n]*"/g)].map(String))))];
const of = (run: Run, name: string) => run.seen.filter((each) => each.who === name);
const joined = (seen: Seen | undefined) => seen?.texts.join("\n") ?? "";
const CUT = "You were interrupted mid-task";

const pair: Scenario["child"] = (name, at) => (at === 0 ? [step(`${name}1`, false), step(`${name}2`)] : { text: `answer ${name}` });
const onceEach = (run: Run) => assert.equal(new Set(run.marks()).size, run.marks().length, run.marks().join());
const allSettled = (run: Run) => assert.deepEqual([...new Set(ended(run).map((end) => end.details.outcome))], ["settled"], JSON.stringify(ended(run)));

const waitsForCommand = (order: string): Scenario => ({
	child: (_, at) => (at === 0 ? step("a1") : { text: at === 1 ? "waiting for it" : "answer a" }),
	async play(run) {
		await run.until("its wait", () => of(run, "a").length === 2);
		await Bun.sleep(300);
		run.order(order);
		await run.next();
		await settled(run);
	},
	check(run) {
		assert.equal(of(run, "a").length, 3);
		assert.ok(joined(of(run, "a")[2]).includes("dev3 closed or restarted while it ran"));
		assert.match(joined(run.seen.filter((each) => each.who === "P").pop()), /answer a/);
		assert.equal(run.waited() >= 900, order === "restart-auto");
	},
});

const scenarios: Record<string, Scenario> = {
	/** In the middle of a batch of two; the parent is idle. */
	batch: {
		child: pair,
		async play(run) {
			await run.until("the batch", () => run.marks().length === 3);
			run.order("restart");
			await Bun.sleep(300);
			run.free("a2");
			await run.next();
			await settled(run);
		},
		check(run) {
			assert.equal(of(run, "a").length, 2);
			assert.ok(!joined(of(run, "a")[1]).includes(CUT));
			assert.deepEqual(ended(run).map((end) => end.details.usage.output), [10]);
		},
	},
	/** The parent stands in a batch of its own. */
	parent: {
		parent: (at) => (at === 1 ? step("p") : { text: "waiting" }),
		child: pair,
		async play(run) {
			await run.until("both batches", () => run.marks().length === 4);
			run.order("restart");
			run.free("a2");
			await Bun.sleep(300);
			run.free("p");
			await run.next();
			await settled(run);
		},
		check: (run) => assert.equal(of(run, "a").length, 2),
	},
	/** While the model answers: that answer is kept, and its batch runs before the restart. */
	answer: {
		child: async (_, at, __, run) => {
			if (at !== 1) return at === 0 ? step("a1", false) : { text: "answer a" };
			writeFileSync(join(run.dir, "answering"), "");
			await Bun.sleep(1_000);
			return step("a2", false);
		},
		async play(run) {
			await run.until("the answer", () => existsSync(join(run.dir, "answering")));
			run.order("restart");
			await run.next();
			await settled(run);
		},
		check: (run) => assert.equal(of(run, "a").length, 3),
	},
	queued: {
		running: 1, children: ["a", "b"], child: pair,
		async play(run) {
			await run.until("the batch", () => run.marks().length === 3);
			run.order("restart");
			run.free("a2");
			run.free("b2");
			await run.next();
			await settled(run, 2);
		},
		check: (run) => assert.deepEqual([of(run, "a").length, of(run, "b").length, ended(run).map((end) => end.details.label)], [2, 2, ["child a", "child b"]]),
	},
	twice: {
		child: (name, at) => (at < 3 ? step(`${name}${at}`) : { text: "answer a" }),
		async play(run) {
			for (const at of [0, 1]) {
				await run.until(`batch ${at}`, () => run.marks().includes(`a${at}-begin`));
				run.order("restart");
				run.free(`a${at}`);
				await run.next();
			}
			run.free("a2");
			await settled(run);
		},
		check: (run) => assert.equal(of(run, "a").length, 4),
	},
	/** kill -9 inside a call. */
	kill: {
		child: (name, at) => (at === 0 ? step(`${name}1`, false) : at === 1 ? step(`${name}2`) : { text: "answer a" }),
		async play(run) {
			await run.until("the second call", () => run.marks().includes("a2-begin"));
			await run.kill();
			await settled(run);
		},
		check(run) {
			assert.equal(of(run, "a").length, 3);
			assert.ok(joined(of(run, "a")[2]).includes(CUT) && joined(of(run, "a")[2]).includes("- bash: echo a2-begin"));
			assert.equal(run.marks().filter((mark) => mark === "a2-begin").length, 1);
			assert.equal(ended(run)[0].details.toolCalls, 2);
		},
	},
	"kill-answer": {
		child: async (_, at, texts, run) => {
			if (at === 0) return step("a1", false);
			writeFileSync(join(run.dir, "answering"), "");
			if (!texts.join("\n").includes(CUT)) await Bun.sleep(60_000);
			return { text: "answer a" };
		},
		async play(run) {
			await run.until("the answer", () => existsSync(join(run.dir, "answering")));
			await run.kill();
			await settled(run);
		},
		check: (run) => assert.equal(of(run, "a").length, 3),
	},
	/** Someone else's code: nothing goes on unasked after a crash, and the parent reads what was done. */
	"kill-foreign": {
		child: (_, at) => (at === 0 ? step("a1") : { text: "never" }),
		async play(run) {
			await run.until("the call", () => run.marks().length === 1);
			await run.kill();
			await run.until("the end", () => ended(run).length === 1);
		},
		check: (run) => assert.match(ended(run)[0].details.error ?? "", /someone else's code.*made 1 tool call\. Nobody knows whether this one took effect: bash: echo a1/),
	},
	/** kill -9 while the call that started the child waits beside another one: the parent must not start it again. */
	"kill-launch": {
		parent: (_, texts) => (texts.join("\n").includes(CUT) ? { text: "waiting" } : { calls: [{ name: "subagent", args: { task: "C:kill-launch:a", label: "child a", role: "worker" } }, { name: "bash", args: { command: step("p") } }] }),
		children: [], child: (_, at) => (at === 0 ? step("a1") : { text: "answer a" }),
		async play(run) {
			await run.until("both", () => run.marks().length === 2);
			await run.kill();
			await settled(run);
		},
		check(run) {
			const resumed = joined(run.seen.find((each) => each.who === "P" && joined(each).includes(CUT)));
			assert.match(resumed, /Do not start them again[^\n]*\n- sub-\w+ \("child a"\)/);
			assert.equal(run.records().filter((record) => record.type === "subagent-started").length, 1);
		},
	},
	/** Quit Now, more often than a crash would be forgiven. */
	quits: {
		child: (_, at) => (at < 5 ? step(`a${at}`) : { text: "answer a" }),
		async play(run) {
			for (let at = 0; at < 5; at++) {
				await run.until(`call ${at}`, () => run.marks().includes(`a${at}-begin`));
				run.order("quit");
				await run.next();
			}
			await settled(run);
		},
		check: (run) => assert.equal(of(run, "a").length, 6),
	},
	crashes: {
		child: (_, at) => step(`a${at}`),
		async play(run) {
			for (let at = 0; at < 4; at++) {
				await run.until(`call ${at}`, () => run.marks().includes(`a${at}-begin`));
				await run.kill();
			}
			await run.until("the end", () => ended(run).length === 1);
		},
		check(run) {
			assert.equal(ended(run)[0].details.outcome, "interrupted");
			assert.match(ended(run)[0].details.error ?? "", /cut off 4 times in a row.*made 4 tool calls/);
			assert.equal(of(run, "a").length, 4);
		},
	},
	/** The process its worker runs in is gone, dev3 is not. */
	lose: {
		child: (_, at) => (at === 0 ? step("a1") : { text: "answer a" }),
		async play(run) {
			await run.until("the call", () => run.marks().length === 1);
			run.order("lose");
			await settled(run);
		},
		check: (run) => assert.equal(of(run, "a").length, 2),
	},
	/** The same by kill -9 of the harness process, where there is one. */
	"crash-engine": {
		child: (_, at) => (at === 0 ? step("a1") : { text: "answer a" }),
		async play(run) {
			await run.until("the call", () => run.marks().length === 1);
			if (process.argv[3]?.[0] !== "1") run.free("a1");
			else run.order("crash-engine");
			await settled(run);
		},
		check: (run) => assert.equal(joined(of(run, "a")[1]).includes(CUT), process.argv[3]?.[0] === "1"),
	},
	cancel: {
		child: pair,
		async play(run) {
			await run.until("the batch", () => run.marks().includes("a2-begin") && run.marks().includes("p-begin"));
			run.order("restart");
			run.free("a2");
			await run.until("its batch", () => run.marks().includes("a2-end"));
			await Bun.sleep(500);
			assert.equal(of(run, "a").length, 1);
			run.order("cancel");
			await run.until("its next step", () => of(run, "a").length === 2);
			run.free("p");
			await settled(run);
		},
		parent: (at) => (at === 1 ? step("p") : { text: "waiting" }),
	},
	/** Written to it, not read yet, and it stands still for the restart. */
	message: {
		parent: (at, texts) => (at === 1 ? { calls: [{ name: "subagent", args: { to: /sub-\w+/.exec(texts.join("\n"))?.[0], task: "the port is 4242" } }] } : { text: "waiting" }),
		child: (_, at, texts) => (at === 0 ? step("a1") : { text: `ports ${texts.filter((text) => text.includes("port is 4242")).length}` }),
		async play(run) {
			await run.until("the message", () => run.records().some((record) => record.type === "subagent-message") && run.marks().length === 1);
			await Bun.sleep(200);
			run.order("restart");
			run.free("a1");
			await run.next();
			await settled(run);
		},
		check: (run) => assert.match(joined(run.seen.filter((each) => each.who === "P").pop()), /ports 1/),
	},
	/** It has answered and waits for a command of its own, which goes with dev3. */
	command: waitsForCommand("restart"),
	/** An update nobody asked for gives that command its time first (1 s here). */
	"command-auto": waitsForCommand("restart-auto"),
	/** The new dev3 brings another pi. */
	version: {
		child: pair,
		async play(run) {
			await run.until("the batch", () => run.marks().length === 3);
			run.order("restart");
			run.free("a2");
			await run.until("the end of dev3", () => run.waited() >= 0);
			await run.until("its record", () => readdirSync(join(dataOf(run.dir), "subagents")).some((name) => name.endsWith(".run.json")));
			await Bun.sleep(300);
			const folder = join(dataOf(run.dir), "subagents");
			const file = join(folder, readdirSync(folder).find((name) => name.endsWith(".run.json")) as string);
			const saved = JSON.parse(readFileSync(file, "utf8"));
			writeFileSync(file, JSON.stringify({ ...saved, planned: { ...saved.planned, piVersion: "0.0.1" } }));
			await run.next();
			await settled(run);
		},
		check: (run) => assert.ok(joined(of(run, "a")[1]).includes("dev3 was restarted while you worked")),
	},
	/** Six at once, each with more steps to go. */
	six: {
		children: ["a", "b", "c", "d", "e", "f"],
		child: async (name, at) => (await Bun.sleep(300), at < 6 ? `echo ${name}${at} >> marks; sleep 1` : { text: `answer ${name}` }),
		async play(run) {
			await run.until("all at work", () => new Set(run.marks().map((mark) => mark[0])).size === 6);
			run.order("restart");
			await run.next();
			await settled(run, 6);
		},
	},
	one: {
		child: async (name, at) => (await Bun.sleep(300), at < 6 ? `echo ${name}${at} >> marks; sleep 1` : { text: `answer ${name}` }),
		async play(run) {
			await run.until("at work", () => run.marks().length === 1);
			run.order("restart");
			await run.next();
			await settled(run);
		},
	},
};

async function prove(root: string, name: string, modes: string) {
	const scenario = scenarios[name];
	const dir = join(root, name);
	const worktree = join(dir, "worktree");
	for (const each of ["project", "worktree", "agent", "home/.dev3.0", "tmp", "dev3"]) mkdirSync(join(dir, each), { recursive: true });
	const { spawn } = await import("../../../spawn");
	const { readLedger } = await import("../../ledger");
	const seen: Seen[] = [];
	const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : []);
	let phase = 0;
	const start = () => spawn([process.execPath, import.meta.path, root, name, String(phase), String(scenario.running ?? 6)], {
		cwd: dir, env: { HOME: join(dir, "home"), DEV3_HOME: join(dir, "home/.dev3.0"), TMPDIR: join(dir, "tmp"), DEV3_TEST_ROOT: join(dir, "dev3"), DEV3_HARNESS_PROCESS: modes[phase ? 1 : 0] }, stdout: Bun.file(join(dir, `out-${phase}`)), stderr: Bun.file(join(dir, `err-${phase}`)),
	});
	const run: Run = {
		dir, seen, records: () => (existsSync(dataOf(dir)) ? readLedger(dataOf(dir)) : []), marks: () => lines(join(worktree, "marks")),
		async until(what, test) {
			const by = performance.now() + 40_000;
			while (!test()) {
				if (performance.now() > by) throw new Error(`${name}: never happened: ${what}\n${lines(join(dir, `err-${phase}`)).join("\n")}\n${lines(join(dir, `out-${phase}`)).slice(-15).join("\n")}\n${JSON.stringify(ended(run))}\n${run.marks()}`);
				await Bun.sleep(10);
			}
		},
		order(what) {
			// Never seen half written.
			writeFileSync(join(dir, "do.new"), what);
			renameSync(join(dir, "do.new"), join(dir, "do"));
		},
		async next() {
			await Promise.race([proc.exited, Bun.sleep(60_000).then(() => { throw new Error(`${name}: dev3 ${phase} did not end`); })]);
			phase++;
			proc = start();
		},
		async kill() {
			proc.kill("SIGKILL");
			await run.next();
		},
		waited: () => Number(lines(join(dir, "said")).find((line) => line.startsWith("restarted"))?.split(" ")[1] ?? -1),
		free: (each) => writeFileSync(join(worktree, `free-${each}`), ""),
	};
	const fake = startFakeOpenAI({ bashReply: async (_, messages) => {
		const first = messages.map((message) => (message.role === "user" ? /\b([PC]):([\w-]+)(?::([\w-]+))?/.exec(message.text) : null)).find(Boolean);
		if (!first) return { text: "no script" };
		const at = messages.filter((message) => message.role === "assistant").length;
		const texts = messages.map((message) => message.text);
		seen.push({ who: first[1] === "P" ? "P" : first[3], step: at, texts });
		if (first[1] === "C") return scenario.child(first[3], at, texts, run);
		const children = scenario.children ?? ["a"];
		if (at === 0 && children.length) return { calls: children.map((each) => ({ name: "subagent", args: { task: `C:${name}:${each}`, label: `child ${each}`, role: "worker" } })) };
		return scenario.parent?.(at, texts) ?? { text: "waiting" };
	} });
	writeFileSync(join(dir, "agent/models.json"), fakeModelsJson(fake.baseUrl));
	writeFileSync(join(dir, "agent/auth.json"), "{}");
	let proc = start();
	try {
		await scenario.play(run);
		await Bun.sleep(500);
		onceEach(run);
		if (name !== "crashes" && name !== "kill-foreign") {
			allSettled(run);
			assert.equal(heard(run).length, ended(run).length);
		}
		assert.equal(ended(run).length, Math.max(1, (scenario.children ?? ["a"]).length));
		scenario.check?.(run);
		const { workBeside } = await import("../../beside");
		assert.equal(workBeside(run.records(), dataOf(dir)), null);
		assert.deepEqual(readdirSync(join(dataOf(dir), "subagents")).filter((each) => /\.(run|held)\.json$/.test(each)), []);
		console.log("PASS", name, modes, `requests ${seen.length}`, run.waited() >= 0 ? `restart waited ${run.waited()} ms` : "", JSON.stringify(ended(run).map(({ details }) => [details.label, details.outcome, details.durationMs])));
	} finally {
		proc.kill("SIGKILL");
		fake.stop();
	}
}

assert.ok(import.meta.main);
if (process.argv[4]) await host(process.argv[2], process.argv[3], process.argv[4], Number(process.argv[5]));
else {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "dev3-subagents-")));
	try {
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, { HOME: root, PATH: "/usr/bin:/bin", SHELL: "/bin/bash", TMPDIR: root, DEV3_TEST_ROOT: root });
		assert.ok(await buildHarnessChunk(join(root, "harness")));
		const wanted = process.argv[2] ?? "all";
		let failed = 0;
		for (const name of Object.keys(scenarios).filter((each) => wanted === "all" || wanted.split(",").includes(each))) {
			await prove(root, name, process.argv[3] ?? "01").catch((error) => {
				failed++;
				console.error("FAIL", name, String((error as Error)?.stack ?? error).slice(0, 6_000));
			});
		}
		process.exitCode = failed ? 1 : 0;
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
