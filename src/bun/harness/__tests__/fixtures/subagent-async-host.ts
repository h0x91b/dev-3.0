/**
 * Subagents beside their parent, run in memory by `runAsyncSubagentsInMemory()` with `<chunk> <workDir>` as its arguments.
 * The real worker and conversations against the scripted provider: a prompt `P:<scenario>` is a parent, `C:<scenario>:<name>`
 * a child, and both play the script the scenario gave.
 */
import "./exit-with-parent";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { dev3ConfigId, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK } from "../../../../shared/dev3-agent";
import type { HarnessConversationEvent } from "../../../../shared/harness-conversation";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import { RestartGate } from "../../../restart-gate";
import { setOwnHarnessEnabled } from "../../../harness-visibility";
import { chunkPiVersion, HarnessAccountWorker } from "../../account-worker";
import { harnessIdleState, type HarnessTurnChange } from "../../board";
import { type ConversationDeps, HarnessConversations } from "../../conversation";
import { harnessSessionId, readLedger } from "../../ledger";
import { markDev3HostThread } from "../../lock";
import type { SubagentDeskLimits, SubagentRoutes } from "../../subagent-desk";
import { findHarnessSessionFile } from "../../transcript";
import { FIXED_ROUTE, fixedRoutes } from "./fixed-routes";
import { fakeModelsJson, startFakeOpenAI } from "./fake-openai";
import { pooledWorkers } from "./pooled-workers";

const [chunkPath, workDir] = process.argv.slice(2);
const dev3Home = join(workDir, "home", ".dev3.0");
if (process.env.DEV3_HOME !== dev3Home || process.env.HOME !== join(workDir, "home")) throw new Error("run with the scenario's own HOME and DEV3_HOME");
markDev3HostThread();
setOwnHarnessEnabled(true);

type Message = { role: string; text: string };
type Reply = string | { calls: { name: string; args: unknown }[] } | { text: string } | { status: number } | null;
interface Script {
	/** `step`: the parent's replies so far in the whole chat. */
	parent: (step: number, messages: Message[]) => Reply | Promise<Reply>;
	child: (name: string, step: number, messages: Message[]) => Reply | Promise<Reply>;
}

const scripts = new Map<string, Script>();
const began = performance.now();
const since = () => Math.round(performance.now() - began);
/** Every request's scenario, who asked, and when. */
const calls: { scenario: string; who: string; at: number }[] = [];

const fake = startFakeOpenAI({
	bashReply: async (_, messages) => {
		const first = messages.map((message) => (message.role === "user" ? /\b([PC]):([\w-]+)(?::([\w-]+))?/.exec(message.text) : null)).find(Boolean);
		const script = first && scripts.get(first[2]);
		if (!first || !script) return { text: "no script" };
		const step = messages.filter((message) => message.role === "assistant").length;
		calls.push({ scenario: first[2], who: first[1] === "P" ? "parent" : first[3], at: since() });
		return first[1] === "P" ? script.parent(step, messages) : script.child(first[3], step, messages);
	},
});

const agentDir = join(workDir, "agent");
const worktree = join(workDir, "worktree");
mkdirSync(agentDir, { recursive: true });
mkdirSync(worktree, { recursive: true });
writeFileSync(join(agentDir, "models.json"), fakeModelsJson(fake.baseUrl));
writeFileSync(join(agentDir, "auth.json"), "{}");

const newWorkers = () => pooledWorkers((pool) => new HarnessAccountWorker({
	pool,
	accountId: "contract", agentDir, chunkPath,
	quickjsWasmPath: join(dirname(chunkPath), "quickjs.wasm"),
	workerPath: resolve(import.meta.dirname, import.meta.main ? "loopback-worker.ts" : "../../../workers/harness-worker.ts"),
}));
const workers = newWorkers();
/** Of the dev3 after a restart. */
const laterWorkers = newWorkers();
const project = { id: "project", path: join(workDir, "project"), projectTrusted: true };
const model = { provider: "fake", id: "fake-bash" };

const spawn = (scenario: string, names: string[]): Reply => ({ calls: names.map((name) => ({ name: "subagent", args: { task: `C:${scenario}:${name}`, label: `child ${name}`, role: "worker" } })) });
/** The children whose results the request holds, in the order they came. */
const heard = (messages: Message[]) => messages.flatMap((message) => (message.role === "user" ? [...message.text.matchAll(/\[dev3\] Subagent sub-\w+ ended(?:, run \d+)? \((\w+)\): "child ([\w-]+)"/g)].map((match) => `${match[2]}:${match[1]}`) : []));

async function until(what: string, test: () => boolean, ms = 30_000): Promise<void> {
	const end = performance.now() + ms;
	while (!test()) {
		if (performance.now() > end) throw new Error(`never happened: ${what}`);
		await Bun.sleep(15);
	}
}

interface Options {
	ask?: true;
	/** The chat works on someone else's code: `marked` runs its Bypass, `unmarked` is a chat from before the mark. */
	foreign?: "marked" | "unmarked";
	limits?: Partial<SubagentDeskLimits>;
	liveConfirmMs?: number;
	/** The same task's second conversation. */
	id?: string;
	turnContext?: ConversationDeps["turnContext"];
	prepare?: SubagentRoutes["prepare"];
}

function chat(scenario: string, script: Script, options: Options = {}) {
	scripts.set(scenario, script);
	const id = options.id ?? scenario;
	const task = {
		id, worktreePath: worktree, foreignCode: options.foreign !== undefined, projectTrusted: true,
		...(options.foreign === "marked" ? { foreignBypass: true as const } : {}), accountId: "contract", accountLabel: "Contract",
		configId: dev3ConfigId(options.ask ? DEV3_MODE_ASK_CHANGES : DEV3_MODE_NEVER_ASK, model),
	};
	const gate = new RestartGate();
	const events: { at: number; event: HarnessConversationEvent }[] = [];
	const board: HarnessTurnChange[] = [];
	const dir = harnessTaskDataDir(dev3Home, project, id);
	const deps: ConversationDeps = {
		restartGate: gate, dev3Home,
		harnessAccounts: async () => ({ accounts: [{ id: "contract", label: "Contract", signedIn: true }, { id: "second", label: "Second", signedIn: true }], activeId: null }),
		defaultModel: () => model,
		account: async (accountId) => ({ id: accountId, agentDir }),
		worker: workers.place,
		subagentRoutes: { chat: () => fixedRoutes(async () => workers.place({ chat: id }), options.prepare ? { prepare: options.prepare } : {}), userSpoke: () => {} },
		push: (event) => { events.push({ at: since(), event }); },
		bundledPiVersion: () => chunkPiVersion(chunkPath),
		turnStatus: async (_, change) => { board.push(change); },
		reconcile: async () => {
			const idle = harnessIdleState(dir);
			if (idle) board.push(idle);
		},
		liveTask: async ({ taskId }) => (taskId === id ? task : null),
		saveChoice: async (_, { accountId, accountLabel }, configId) => Object.assign(task, { accountId, accountLabel, configId: configId(task) }),
		saveMode: async (_, change) => Object.assign(task, change(task)),
		...(options.turnContext ? { turnContext: options.turnContext } : {}),
		...(options.limits ? { subagentLimits: options.limits } : {}),
		...(options.liveConfirmMs ? { liveConfirmMs: options.liveConfirmMs } : {}),
	};
	const conversations = new HarnessConversations(deps);
	/** The next dev3 on the same disk; this one never ends its pause. */
	const next = () => {
		const later = new RestartGate();
		return { gate: later, conversations: new HarnessConversations({ ...deps, restartGate: later, worker: laterWorkers.place, subagentRoutes: { chat: () => fixedRoutes(async () => laterWorkers.place({ chat: id })), userSpoke: () => {} } }) };
	};
	const kinds = (kind: HarnessConversationEvent["kind"]) => events.filter(({ event }) => event.kind === kind);
	const records = () => (existsSync(dir) ? readLedger(dir) : []);
	const ends = () => records().filter((record) => record.type === "run-end").length;
	return {
		conversations, next, task, gate, events, dir, kinds, records, ends,
		card: () => board[board.length - 1],
		board,
		send: (text = `P:${scenario}`) => conversations.send(project, task, text),
		view: () => conversations.conversation(project, task),
		usage: () => conversations.usage(project, task),
		stop: (name?: string) => conversations.stopSubagents(task, name === undefined ? undefined : records().flatMap((record) => (record.type === "subagent-started" && record.label === `child ${name}` ? [record.id] : []))[0]),
		/** What the session stores, in order: who spoke and which results it holds. */
		stored: () => {
			const file = findHarnessSessionFile(dir, harnessSessionId(id, records()));
			return !file ? [] : readFileSync(file, "utf8").split("\n").filter(Boolean)
				.map((line) => JSON.parse(line) as { type: string; message?: { role: string; content?: unknown } })
				.filter((entry) => entry.type === "message" && entry.message?.role === "user")
				.flatMap((entry) => heard([{ role: "user", text: typeof entry.message?.content === "string" ? entry.message.content : ((entry.message?.content ?? []) as { text?: string }[]).map((part) => part.text ?? "").join("\n") }]));
		},
		idle: (runs: number) => until(`${scenario}: ${runs} runs ended`, () => ends() >= runs && gate.working() === 0),
	};
}

const nap = (seconds: number) => `sleep ${seconds}`;

const live: Record<string, () => Promise<unknown>> = {
	/** Five children of different lengths and one that fails; the parent works on beside them, ends, and is woken for the rest. */
	async five() {
		const requests: { at: number; heard: string[] }[] = [];
		const plan: Record<string, [number, Reply]> = { a: [300, { text: "answer a" }], b: [90, { text: "answer b" }], c: [650, { text: "answer c" }], d: [190, { status: 400 }], e: [20, { text: "answer e" }] };
		const looked = Promise.withResolvers<void>();
		const byLength = Object.keys(plan).sort((one, other) => plan[one][0] - plan[other][0]);
		const it = chat("five", {
			parent: (step, messages) => {
				const got = heard(messages);
				requests.push({ at: since(), heard: got });
				if (step === 0) return spawn("five", ["a", "b", "c", "d", "e"]);
				if (step === 1) return "echo independent > independent.txt";
				if (got.length < 3) return nap(0.25);
				return { text: `have ${got.length}` };
			},
			child: async (name) => {
				const [ms, reply] = plan[name];
				await Bun.sleep(ms);
				// A loaded machine may not swap the order: each answers once the parent has read the one before it, the last two once it was seen idle.
				await until(`the results before ${name}`, () => requests.some((request) => request.heard.length >= byLength.indexOf(name)));
				if (name === "a" || name === "c") await looked.promise;
				return reply;
			},
		});
		await it.send();
		await until("five children listed", () => it.kinds("subagents").some(({ event }) => event.kind === "subagents" && event.subagents.active.length === 5));
		await until("independent work", () => existsSync(join(worktree, "independent.txt")));
		const independentAt = since();
		await until("parent idle beside children", () => it.ends() >= 1);
		const beside = await it.view();
		const cardBeside = it.card();
		looked.resolve();
		await until("all heard", () => it.stored().length === 5);
		await it.idle(1);
		const view = await it.view();
		return {
			independentAt, requests, stored: it.stored(),
			endedAt: it.kinds("subagent-ended").map(({ at, event }) => ({ at, id: event.kind === "subagent-ended" ? event.subagentId : "" })),
			names: Object.fromEntries(it.records().flatMap((record) => (record.type === "subagent-started" ? [[record.id, record.label]] : []))),
			sizes: it.kinds("subagents").flatMap(({ event }) => (event.kind === "subagents" ? [event.subagents.active.length] : [])),
			beside: { active: beside.subagents?.active.map((child) => child.label), running: beside.runningRunId, card: cardBeside },
			after: { active: view.subagents?.active.length ?? 0, results: view.subagents?.results.length ?? 0, card: it.card() },
			parts: view.messages.flatMap((message) => (message.role === "user" ? (message.parts ?? []).flatMap((part) => (part.kind === "subagent" ? [part.subagent.label] : [])) : [])),
			runs: it.ends(), childCalls: calls.filter((call) => call.scenario === "five" && call.who !== "parent").map((call) => call.who).sort(),
			usage: await it.usage(),
		};
	},

	/** The user's Stop of the turn takes the children with it and wakes nobody; the next message brings what they left. */
	async stop() {
		const it = chat("stop", {
			parent: (step, messages) => (step === 0 ? spawn("stop", ["a", "b"]) : heard(messages).length ? { text: "heard" } : nap(30)),
			child: () => nap(30),
		});
		await it.send();
		await until("children work", () => it.kinds("subagent-tool-started").length === 2);
		const at = since();
		it.conversations.abort(it.task.id);
		await it.idle(1);
		const stoppedInMs = since() - at;
		await Bun.sleep(600);
		const quiet = { card: it.card(), runs: it.ends(), stored: it.stored(), active: (await it.view()).subagents?.active.length ?? 0 };
		await it.send("go on");
		await it.idle(2);
		return { stoppedInMs, quiet, runs: it.ends(), stored: it.stored(), outcomes: it.records().flatMap((record) => (record.type === "run-end" ? [record.outcome] : [])), causes: it.records().flatMap((record) => (record.type === "subagent-ended" ? [record.details.stopCause ?? null] : [])) };
	},

	/** A restart in the middle of a batch, with one more child in line: both go on in the next dev3, and nothing is asked or run twice. */
	async restart() {
		const it = chat("restart", {
			parent: (step, messages) => (step === 0 ? spawn("restart", ["a", "b"]) : { text: `have ${heard(messages).length}` }),
			// Still at work when the restart is asked for, however slow the machine; it gives up by itself after 30 s.
			child: (name, step) => (step === 0 ? `echo ${name} >> restart.txt; for _ in $(seq 1500); do [ -e restart.asked ] && break; sleep 0.02; done` : { text: `answer ${name}` }),
		}, { limits: { running: 1 } });
		await it.send();
		await until("the first child works and its parent is idle", () => it.ends() === 1 && it.kinds("subagent-tool-started").length === 1);
		const gone = Promise.withResolvers<void>();
		it.gate.requestRestart({ source: "update", perform: async () => (gone.resolve(), { restarting: true }) });
		writeFileSync(join(worktree, "restart.asked"), "");
		await gone.promise;
		const before = { ended: it.records().filter((record) => record.type === "subagent-ended").length, asked: calls.filter((call) => call.scenario === "restart").length };
		const { conversations, gate } = it.next();
		await conversations.recoverAtBoot(project, it.task);
		await until("both heard", () => it.stored().length === 2);
		await until("the last turn ended", () => gate.working() === 0);
		return { before, stored: it.stored(), ran: readFileSync(join(worktree, "restart.txt"), "utf8"), childCalls: calls.filter((call) => call.scenario === "restart" && call.who !== "parent").map((call) => call.who) };
	},

	/** Everything stopped with the parent idle: nothing wakes it. */
	async "stop-idle"() {
		const it = chat("stop-idle", {
			parent: (step) => (step === 0 ? spawn("stop-idle", ["a", "b"]) : { text: "waiting" }),
			child: () => nap(30),
		});
		await it.send();
		await until("idle", () => it.ends() === 1 && it.kinds("subagent-tool-started").length === 2);
		const stopped = it.stop();
		await it.idle(1);
		await Bun.sleep(600);
		return { stopped, runs: it.ends(), stored: it.stored(), card: it.card() };
	},

	/** Stops thrown at the moment children finish: each ends once, whoever won, and its result is told at most once. */
	async race() {
		return Promise.all([0, 60, 110, 125, 140, 155, 200].map(async (delay, round) => {
			const name = `race-${round}`;
			const it = chat(name, {
				parent: (step) => (step === 0 ? spawn(name, ["a", "b", "c"]) : { text: "waiting" }),
				child: async (each) => (await Bun.sleep({ a: 100, b: 150, c: 200 }[each] ?? 0), { text: "done" }),
			});
			await it.send();
			await until("idle", () => it.ends() >= 1);
			await Bun.sleep(delay);
			it.stop("a");
			it.stop();
			it.conversations.abort(it.task.id);
			await it.idle(1);
			await it.send("go on");
			await it.idle(it.ends() + 1);
			await until("told", () => it.stored().length === 3);
			return {
				ended: it.records().filter((record) => record.type === "subagent-ended").length, stored: it.stored().map((each) => each.slice(0, 1)).sort(),
				outcomes: it.records().flatMap((record) => (record.type === "subagent-ended" ? [record.details.outcome] : [])),
			};
		}));
	},

	/** Someone else's code: a child follows its chat's effective mode, and the user's switch reaches it at its next call. */
	async foreign() {
		const run = (name: string, foreign: Options["foreign"]) => chat(name, {
			parent: (step) => (step === 0 ? spawn(name, ["a"]) : { text: "waiting" }),
			child: (_, step) => (step < 2 ? `echo ${step} >> ${name}.txt` : { text: "told" }),
		}, { foreign });
		const ran = (name: string) => (existsSync(join(worktree, `${name}.txt`)) ? readFileSync(join(worktree, `${name}.txt`), "utf8") : "");
		const cards = (it: ReturnType<typeof run>) => new Set(it.kinds("approval").flatMap(({ event }) => (event.kind === "approval" && event.approval ? [event.approval.parkedAt] : []))).size;
		const old = run("foreign-old", "unmarked");
		await old.send();
		await until("the old chat's child asks", () => old.ends() === 1 && cards(old) === 1);
		const { approval } = await old.view();
		await old.conversations.setMode(project, old.task, DEV3_MODE_NEVER_ASK);
		await Bun.sleep(300);
		const switched = { open: (await old.view()).approval?.parkedAt === approval!.parkedAt, ran: ran("foreign-old") };
		await old.conversations.decide(project, old.task, { parkedAt: approval!.parkedAt, argsHashes: approval!.calls.map((call) => call.argsHash) }, false);
		await until("the old chat heard", () => old.stored().length === 1);
		await old.idle(2);
		const launched = run("foreign-launched", "marked");
		await launched.send();
		await until("the launched chat heard", () => launched.stored().length === 1);
		await launched.idle(1);
		return { switched, old: { cards: cards(old), ran: ran("foreign-old") }, launched: { cards: cards(launched), ran: ran("foreign-launched") } };
	},

	/** A failed request loses no result: what the turn took and pi never sent again comes with the next message. */
	async lost() {
		let fail = true;
		const it = chat("lost", {
			parent: (step, messages) => {
				if (step === 0) return spawn("lost", ["a"]);
				if (heard(messages).length && fail) return (fail = false, { status: 400 });
				return { text: `have ${heard(messages).length}` };
			},
			child: async () => (await until("the parent idle", () => it.ends() === 1), { text: "done" }),
		});
		await it.send();
		await until("the woken turn failed", () => it.ends() === 2);
		await it.idle(2);
		await Bun.sleep(400);
		const waited = it.ends();
		await it.send("go on");
		await it.idle(3);
		return { waited, runs: it.ends(), stored: it.stored(), lastHeard: heard(fakeTail("lost")) };
	},

	/** The parent corrects a child at work, asks it again once it has ended, and stops another in the middle. */
	async follow() {
		const texts = (messages: Message[]) => messages.map((message) => message.text).join("\n");
		const handle = (name: string) => it.records().flatMap((record) => (record.type === "subagent-started" && record.label === `child ${name}` ? [record.handle] : []))[0];
		const write = (to: string, task: string, more: object = {}): Reply => ({ calls: [{ name: "subagent", args: { to, task, ...more } }] });
		const asked: string[] = [];
		let stopped = false;
		const it = chat("follow", {
			parent: async (step, messages) => {
				const got = heard(messages);
				if (step === 0) return spawn("follow", ["a", "b"]);
				if (step === 1) return (await until("both at work", () => it.kinds("subagent-started").length === 2), write(handle("a"), "the port is 4242"));
				if (got.length === 0) return nap(0.05);
				if (got.length === 1 && !asked.length) return (asked.push("again"), write(handle("a"), "and which host?"));
				if (got.length === 2 && !stopped) return (stopped = true, write(handle("b"), "not needed", { stop: true }));
				return { text: `have ${got.length}` };
			},
			child: async (name, step, messages) => {
				const seen = texts(messages);
				if (name === "b") return step === 0 ? "echo half > half.txt; sleep 30" : { text: "must not come" };
				if (step === 0) return (await until("the message was sent", () => it.records().some((record) => record.type === "subagent-message")), "true");
				return { text: seen.includes("which host?") ? `host for ${/port is (\d+)/.exec(seen)?.[1]}` : `port ${/port is (\d+)/.exec(seen)?.[1]}` };
			},
		});
		await it.send();
		await until("three results heard", () => it.stored().length === 3);
		await it.idle(1);
		const ended = it.records().flatMap((record) => (record.type === "subagent-ended" ? [record.details] : []));
		const [first] = it.records().flatMap((record) => (record.type === "subagent-started" ? [record] : []));
		const again = it.records().flatMap((record) => (record.type === "subagent-started" && record.run ? [record] : []))[0];
		const own = async (id: string) => (await it.conversations.subagentTranscript(project, it.task, id))?.messages.filter((message) => message.role === "user").length;
		const parts = (await it.view()).messages.flatMap((message) => (message.role === "user" ? (message.parts ?? []).flatMap((part) => (part.kind === "subagent" ? [part] : [])) : []));
		return {
			ended: ended.map(({ label, outcome, run, stopCause, usage }) => ({ label, outcome, run, stopCause, output: usage.output })),
			answers: parts.map((part) => part.answer), wrote: parts.map((part) => part.messages),
			same: again.handle === first.handle && again.sessionId === first.sessionId, turns: [await own(first.id), await own(again.id)], half: readFileSync(join(worktree, "half.txt"), "utf8"),
		};
	},

	/** The user moves the chat to another account and model while its turn runs: what that turn calls inherits what it runs on. */
	async inherit() {
		const seen: unknown[] = [];
		const it = chat("inherit", {
			parent: async (step) => {
				if (step > 0) return { text: "done" };
				await it.conversations.setAccount(project, it.task, "second", { provider: "fake", id: "fake-reasoning" }, null);
				return spawn("inherit", ["a"]);
			},
			child: () => ({ text: "answer a" }),
		}, { prepare: async ({ session }) => (seen.push(session), { ok: true, route: { ...FIXED_ROUTE, ...session, from: "inherit" }, images: [] }) });
		await it.send();
		await until("the child ended", () => it.records().some((record) => record.type === "subagent-ended"));
		await it.idle(2);
		return { seen, moved: it.task.accountId };
	},

	/** Nobody chose who runs the child: its parent reads so at once, is woken when that lasts, and stops it. */
	async choosing() {
		const read: string[] = [];
		let closed = false;
		const it = chat("choosing", {
			parent: (step, messages) => {
				read.push(messages.map((message) => message.text).join("\n"));
				if (step === 0) return spawn("choosing", ["a"]);
				const [child] = it.records().flatMap((record) => (record.type === "subagent-started" ? [record] : []));
				if (!it.records().some((record) => record.type === "subagent-waits")) return { text: "it waits for the user" };
				return closed ? { text: "did it myself" } : { calls: [{ name: "subagent", args: { to: child.handle, task: "I do it myself", stop: true } }] };
			},
			child: () => ({ text: "never" }),
		}, {
			limits: { tellAgainMs: 1_500 },
			prepare: (_spawn, signal, asks) => new Promise((resolve) => {
				asks("its account is at its limit");
				signal.addEventListener("abort", () => {
					closed = true;
					resolve({ ok: false, code: "cancelled", message: "stopped" });
				});
			}),
		});
		await it.send();
		await until("the child was stopped", () => it.records().some((record) => record.type === "subagent-ended"));
		await it.idle(2);
		return { closed, atOnce: read[1]?.includes("is waiting for an account, not started (its account is at its limit)"), woken: read.some((text) => text.includes("still waiting for an account, not started")), childCalls: calls.filter((call) => call.scenario === "choosing" && call.who !== "parent").length };
	},

	/** A message to a child that waits for the user's permission approves nothing; unanswered, the child stops there and goes on with it. */
	async "follow-asks"() {
		const it = chat("follow-asks", {
			parent: async (step, messages) => {
				if (step === 0) return spawn("follow-asks", ["a"]);
				if (step > 1) return { text: `have ${heard(messages).length}` };
				await until("the child asks", () => it.kinds("approval").some(({ event }) => event.kind === "approval" && event.approval !== null));
				const [child] = it.records().flatMap((record) => (record.type === "subagent-started" ? [record] : []));
				return { calls: [{ name: "subagent", args: { to: child.handle, task: "do without it" } }] };
			},
			child: (_, step, messages) => (step === 0 ? "echo no > unasked.txt" : { text: messages.some((message) => message.text.includes("do without it")) ? "done without it" : "stopped" }),
		}, { ask: true, liveConfirmMs: 1_500 });
		await it.send();
		await until("both runs heard", () => it.stored().length === 2);
		await it.idle(1);
		return { ran: existsSync(join(worktree, "unasked.txt")), ended: it.records().flatMap((record) => (record.type === "subagent-ended" ? [{ goesOn: record.details.goesOn, notRun: record.details.notRun.length, answer: readFileSync(join(it.dir, "subagents", `${it.records().flatMap((each) => (each.type === "subagent-started" ? [each.sessionId] : []))[0]}${record.details.run ? ".run2" : ""}.answer.md`), { encoding: "utf8", flag: "a+" }) }] : [])) };
	},
};

function fakeTail(scenario: string): Message[] {
	const last = fake.requests.filter((request) => request.raw.some((raw) => raw.includes(`P:${scenario}`))).pop();
	return (last?.raw ?? []).map((raw) => JSON.parse(raw) as { role: string; content: unknown }).map(({ role, content }) => ({ role, text: typeof content === "string" ? content : ((content ?? []) as { text?: string }[]).map((part) => part.text ?? "").join("\n") }));
}

/** What the scenarios observed. */
export async function runPhase(): Promise<unknown> {
	const asked = Object.entries(live);
	const results: Record<string, unknown> = {};
	const play = async ([name, run]: (typeof asked)[number]) => { results[name] = await run().catch((error) => { throw new Error(`${name}: ${String((error as Error)?.stack ?? error)}`); }); };
	await play(asked[0]);
	// Side by side: each is a chat of its own, and mostly waits.
	await Promise.all(asked.slice(1).map(play));
	fake.stop();
	await Promise.all([workers.pool.stopAll("done"), laterWorkers.pool.stopAll("done")]);
	return results;
}
