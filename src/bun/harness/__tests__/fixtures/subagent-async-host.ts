/**
 * One dev3 host process of the `async-subagents` contract scenario: `bun subagent-async-host.ts <chunk> <workDir> <phase>`.
 * The real worker and conversations against the scripted provider: a prompt `P:<scenario>` is a parent, `C:<scenario>:<name>`
 * a child, and both play the script the scenario gave. `live`, or one of its cases by name, runs in one process; `crash` dies with children at work
 * and `after-crash` is the next dev3.
 */
import "./exit-with-parent";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { dev3ConfigId, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK } from "../../../../shared/dev3-agent";
import type { HarnessConversationEvent } from "../../../../shared/harness-conversation";
import { harnessConversationKey } from "../../../../shared/harness-chats";
import { kindListText, kindsForProject } from "../../../../shared/harness-subagent-kinds";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import { RestartGate } from "../../../restart-gate";
import { setOwnHarnessEnabled } from "../../../harness-visibility";
import { chunkPiVersion, HarnessAccountWorker } from "../../account-worker";
import { harnessBoardMove, harnessIdleState, type HarnessTurnChange } from "../../board";
import { type ConversationDeps, HarnessConversations } from "../../conversation";
import { harnessSessionId, readLedger } from "../../ledger";
import { markDev3HostThread } from "../../lock";
import type { SubagentDeskLimits } from "../../subagent-desk";
import { readSubagentKinds, removeSubagentKind, saveSubagentKind } from "../../subagent-kind-store";
import { findHarnessSessionFile } from "../../transcript";
import { fixedRoutes } from "./fixed-routes";
import { fakeModelsJson, startFakeOpenAI } from "./fake-openai";
import { pooledWorkers } from "./pooled-workers";

const [chunkPath, workDir, phase] = process.argv.slice(2);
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

const workers = pooledWorkers((pool) => new HarnessAccountWorker({
	pool,
	accountId: "contract", agentDir, chunkPath,
	quickjsWasmPath: join(dirname(chunkPath), "quickjs.wasm"),
	workerPath: resolve(import.meta.dirname, import.meta.main ? "loopback-worker.ts" : "../../../workers/harness-worker.ts"),
}));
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
		harnessAccounts: async () => ({ accounts: [{ id: "contract", label: "Contract", signedIn: true }], activeId: null }),
		defaultModel: () => model,
		account: async (accountId) => ({ id: accountId, agentDir }),
		worker: workers.place,
		subagentRoutes: { chat: () => fixedRoutes(async () => workers.place({ chat: id })), userSpoke: () => {} },
		push: (event) => { events.push({ at: since(), event }); },
		bundledPiVersion: () => chunkPiVersion(chunkPath),
		turnStatus: async (_, change) => { board.push(change); },
		reconcile: async () => {
			const idle = harnessIdleState(dir);
			if (idle) board.push(idle);
		},
		liveTask: async ({ taskId }) => (taskId === id ? task : null),
		saveMode: async (_, change) => Object.assign(task, change(task)),
		...(options.turnContext ? { turnContext: options.turnContext } : {}),
		...(options.limits ? { subagentLimits: options.limits } : {}),
		...(options.liveConfirmMs ? { liveConfirmMs: options.liveConfirmMs } : {}),
	};
	const conversations = new HarnessConversations(deps);
	const kinds = (kind: HarnessConversationEvent["kind"]) => events.filter(({ event }) => event.kind === kind);
	const records = () => (existsSync(dir) ? readLedger(dir) : []);
	const ends = () => records().filter((record) => record.type === "run-end").length;
	return {
		conversations, task, gate, events, dir, kinds, records, ends,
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

/** Limits that pass when the test says so, not by the clock: a loaded machine reaches short real ones before the test has looked. In memory only. */
function limitsByHand(...lengths: number[]) {
	const { setTimeout: set, clearTimeout: clear } = globalThis;
	const waiting = new Map<NodeJS.Timeout, () => void>();
	globalThis.setTimeout = Object.assign((run: () => void, ms?: number, ...rest: unknown[]) => {
		const timer = set(run, ms, ...rest) as unknown as NodeJS.Timeout;
		if (ms !== undefined && lengths.includes(ms)) waiting.set(timer, run);
		return timer;
	}, set) as typeof setTimeout;
	globalThis.clearTimeout = ((timer: NodeJS.Timeout) => { waiting.delete(timer); clear(timer); }) as typeof clearTimeout;
	return {
		pass: () => { for (const [timer, run] of [...waiting]) { waiting.delete(timer); clear(timer); run(); } },
		restore: () => { Object.assign(globalThis, { setTimeout: set, clearTimeout: clear }); },
	};
}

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

	/** A child as fast as its launch's answer, and three that end together. */
	async instant() {
		const it = chat("instant", {
			parent: (step, messages) => (step === 0 ? spawn("instant", ["a", "b", "c"]) : { text: `have ${heard(messages).length}` }),
			child: () => ({ text: "done" }),
		});
		await it.send();
		await until("all heard", () => it.stored().length === 3);
		await it.idle(1);
		return { stored: it.stored().sort(), runs: it.ends() };
	},

	/** The user's own subagent, called by its name: told of on every turn, refused by a wrong one, and gone on with after it was deleted. */
	async own() {
		const kind = await saveSubagentKind({ name: "Reviewer", when: "Reviews a change.", access: "read", instructions: "OWN-INSTRUCTIONS", choice: null, projectId: null });
		if (!kind.ok) throw new Error("the subagent was not saved");
		const call = (role: string, restartOf?: string): Reply => ({ calls: [{ name: "subagent", args: { task: "C:own:r", label: "child r", role, ...(restartOf ? { restartOf } : {}) } }] });
		let failing = true;
		let again = false;
		const toldOf: number[] = [];
		const it = chat("own", {
			parent: (step, messages) => {
				toldOf.push(messages.filter((message) => message.text.includes("Reviews a change.")).length);
				const restart = /pressed Restart on subagent (sub-\w+)/.exec(messages.map((message) => message.text).join("\n"))?.[1];
				if (restart && !again) {
					again = true;
					return call("Reviewer", restart);
				}
				return step === 0 ? call("Reviewr") : step === 1 ? call("reviewer") : { text: "waiting" };
			},
			child: () => (failing ? { status: 400 } : { text: "looks fine" }),
		}, { turnContext: async () => {
			const list = readSubagentKinds();
			return { subagentKinds: list.status === "ok" ? kindListText(kindsForProject(list.kinds, project.id)) : null };
		} });
		await it.send();
		await until("heard of the failure", () => it.stored().length === 1);
		await it.idle(1);
		const [first] = it.records().flatMap((record) => (record.type === "subagent-started" ? [record] : []));
		await removeSubagentKind(kind.kind.id);
		failing = false;
		await it.conversations.restartSubagent(project, it.task, first.id);
		await until("heard of the second", () => it.stored().length === 2);
		await it.idle(2);
		const requests = fake.requests.filter((request) => request.raw.some((message) => message.includes("C:own:r")) && !request.raw.some((message) => message.includes("P:own")));
		return {
			stored: it.stored(), toldOf: [...new Set(toldOf)],
			started: it.records().flatMap((record) => (record.type === "subagent-started" ? [{ role: record.role, own: record.own?.name, goesOn: record.restartOf === first.id }] : [])),
			refused: fake.requests.some((request) => request.raw.some((message) => message.includes("there is no subagent called"))),
			children: requests.map((request) => ({ tools: [...request.tools].sort(), instructed: request.raw.some((message) => message.includes("OWN-INSTRUCTIONS")) })),
			parentReadsInstructions: fake.requests.some((request) => request.raw.some((message) => message.includes("P:own")) && request.raw.some((message) => message.includes("OWN-INSTRUCTIONS"))),
		};
	},

	/** Two slots for four children. */
	async queue() {
		let running = 0;
		let most = 0;
		const it = chat("queue", {
			parent: (step) => (step === 0 ? spawn("queue", ["a", "b", "c", "d", "over"]) : { text: "waiting" }),
			child: async () => {
				most = Math.max(most, ++running);
				await Bun.sleep(700);
				running--;
				return { text: "done" };
			},
		}, { limits: { running: 2, outstanding: 4 } });
		await it.send();
		await until("queued shown", () => it.kinds("subagents").some(({ event }) => event.kind === "subagents" && event.subagents.active.filter((child) => child.state === "queued").length === 2));
		await until("all heard", () => it.stored().length === 4);
		await it.idle(1);
		return { most, stored: it.stored(), started: it.records().filter((record) => record.type === "subagent-started").length };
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

	/** One of three stopped while the parent is idle: the agent hears of it, the others go on. */
	async one() {
		const release = Promise.withResolvers<void>();
		const it = chat("one", {
			parent: (step) => (step === 0 ? spawn("one", ["a", "b", "c"]) : { text: "waiting" }),
			child: async (name) => (name === "b" ? nap(30) : (await release.promise, { text: "done" })),
		});
		await it.send();
		await until("idle", () => it.ends() === 1 && it.kinds("subagent-tool-started").length === 1);
		it.stop("b");
		await until("heard of the stop", () => it.stored().length === 1);
		await until("woken turn ended", () => it.ends() === 2);
		const left = (await it.view()).subagents?.active.map((child) => child.label);
		release.resolve();
		await until("all heard", () => it.stored().length === 3);
		await it.idle(3);
		return { left, stored: it.stored(), causes: it.records().flatMap((record) => (record.type === "subagent-ended" ? [record.details.stopCause ?? null] : [])) };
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

	/** Two chats of one task: neither hears the other's children, and stopping one leaves the other's at work. */
	async isolation() {
		const release = Promise.withResolvers<void>();
		const script = (name: string): Script => ({ parent: (step) => (step === 0 ? spawn(name, ["a"]) : { text: "waiting" }), child: async () => (name === "main" ? nap(30) : (await release.promise, { text: "done" })) });
		const main = chat("main", script("main"), { id: "isolated" });
		const extra = chat("extra", script("extra"), { id: harnessConversationKey("isolated", "second") });
		await Promise.all([main.send(), extra.send()]);
		await until("both at work", () => main.kinds("subagent-tool-started").length === 1 && main.ends() === 1 && extra.ends() === 1);
		// A chat whose own turn still runs hears of the stop, an idle one does not (`stopSubagents`).
		while ((await main.view()).runningRunId) await Bun.sleep(15);
		main.stop();
		await main.idle(1);
		const left = (await extra.view()).subagents?.active.length;
		release.resolve();
		await until("extra heard", () => extra.stored().length === 1);
		await extra.idle(2);
		return { left, main: main.stored(), extra: extra.stored(), dirs: main.dir !== extra.dir };
	},

	/** An app update asked for while an idle parent's child waits for the user, and one hangs: both are bounded. */
	async update() {
		const [confirmMs, idleMs] = [3_600_001, 3_600_002];
		const limits = limitsByHand(confirmMs, idleMs);
		const it = chat("update", {
			parent: (step) => (step === 0 ? spawn("update", ["asks", "hangs"]) : { text: "waiting" }),
			child: async (name, step) => {
				if (name === "asks") return step === 0 ? "echo never >> asked.txt" : { text: "told" };
				await Bun.sleep(60_000);
				return null;
			},
		}, { ask: true, liveConfirmMs: confirmMs, limits: { idleMs } });
		await it.send();
		await until("the child asks", () => it.kinds("approval").some(({ event }) => event.kind === "approval" && event.approval !== null) && it.ends() === 1);
		const asked = { card: it.card(), active: (await it.view()).subagents?.active.map((child) => `${child.label}:${child.state}`) };
		const at = since();
		const performed = Promise.withResolvers<number>();
		let atRestart: string[] = [];
		const decision = it.gate.requestRestart({ source: "update", async perform() { atRestart = it.stored(); performed.resolve(since() - at); return { restarting: false }; } });
		const early = await Promise.race([performed.promise, Bun.sleep(300)]) !== undefined;
		limits.pass();
		const restartedAfterMs = await performed.promise;
		limits.restore();
		// The update failed: what the children left wakes the parent now, not while the restart waited.
		await until("told after the failed update", () => it.stored().length === 2);
		await it.idle(2);
		return {
			asked, decision: decision.state, early, restartedAfterMs, atRestart, stored: it.stored(), ran: existsSync(join(worktree, "asked.txt")),
			causes: it.records().flatMap((record) => (record.type === "subagent-ended" ? [`${record.details.label}:${record.details.outcome}:${record.details.stopCause ?? "-"}:${record.details.notRun.length}`] : [])),
		};
	},

	/** A child asks while its parent still works; the parent's end, and the turn another child's result wakes, leave the card on the user. */
	async "asks-early"() {
		const asked = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const it = chat("asks-early", {
			parent: async (step) => (step === 0 ? spawn("asks-early", ["asks", "other"]) : (await asked.promise, { text: "waiting" })),
			child: async (name, step) => (name === "other" ? (await release.promise, { text: "done" }) : step === 0 ? "echo early >> early.txt" : { text: "told" }),
		}, { ask: true });
		await it.send();
		await until("the child asks", () => it.kinds("approval").some(({ event }) => event.kind === "approval" && event.approval !== null));
		const from = it.board.length - 1;
		const running = it.ends() === 0;
		asked.resolve();
		await until("the parent ended", () => it.ends() === 1);
		release.resolve();
		await until("woken and ended", () => it.ends() === 2 && it.card().kind === "ended");
		const changes = it.board.slice(from).map((change) => `${change.kind}:${harnessBoardMove(change, "in-progress")?.status ?? "in-progress"}`);
		it.stop();
		await it.idle(2);
		return { running, changes };
	},

	/** The user approves a child's call after its parent's turn has ended. */
	async approve() {
		const it = chat("approve", {
			parent: (step) => (step === 0 ? spawn("approve", ["asks"]) : { text: "waiting" }),
			child: (_, step) => (step === 0 ? "echo approved >> approved.txt" : { text: "told" }),
		}, { ask: true });
		await it.send();
		await until("the child asks", () => it.ends() === 1 && it.kinds("approval").some(({ event }) => event.kind === "approval" && event.approval !== null));
		const { approval } = await it.view();
		const binding = { parkedAt: approval!.parkedAt, argsHashes: approval!.calls.map((call) => call.argsHash) };
		const wrong = await it.conversations.decide(project, it.task, { ...binding, argsHashes: ["stale"] }, true).catch(() => ({ decided: false }));
		const right = await it.conversations.decide(project, it.task, binding, true);
		await until("heard", () => it.stored().length === 1);
		await it.idle(2);
		return { who: approval?.subagent?.label, wrong, right, ran: readFileSync(join(worktree, "approved.txt"), "utf8"), stored: it.stored() };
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

	/** Two children ask at once: one card at a time, each named, and only what the user approved runs. */
	async confirms() {
		const file = join(worktree, "confirmed.txt");
		const it = chat("confirms", {
			parent: (step) => (step === 0 ? spawn("confirms", ["a", "b"]) : { text: "waiting" }),
			child: (name, step) => (step < 2 ? `echo ${name}${step} >> confirmed.txt` : { text: "told" }),
		}, { ask: true });
		await it.send();
		const asked: string[] = [];
		for (let card = 0; card < 4; card++) {
			const shown = () => { const last = it.kinds("approval").pop()?.event; return last?.kind === "approval" ? last.approval : null; };
			await until(`card ${card}`, () => shown() !== null && !asked.includes(`${shown()?.subagent?.label} ${shown()?.calls[0]?.summary}`));
			const approval = shown()!;
			const name = `${approval.subagent?.label} ${approval.calls[0]?.summary}`;
			asked.push(name);
			await it.conversations.decide(project, it.task, { parkedAt: approval.parkedAt, argsHashes: approval.calls.map((call) => call.argsHash) }, name.includes("a0"));
		}
		await until("heard", () => it.stored().length === 2);
		await it.idle(2);
		return { asked: asked.sort(), ran: readFileSync(file, "utf8"), stored: it.stored().sort() };
	},

	/** Stop with one child asking and one waiting behind it: the second card never shows, and nothing runs. */
	async "confirms-stop"() {
		const it = chat("confirms-stop", {
			parent: (step) => (step === 0 ? spawn("confirms-stop", ["a", "b"]) : { text: "waiting" }),
			child: () => "echo never >> never.txt",
		}, { ask: true });
		await it.send();
		const cards = () => it.kinds("approval").flatMap(({ event }) => (event.kind === "approval" && event.approval ? [event.approval.subagent?.label] : []));
		await until("the first card", () => cards().length > 0 && it.ends() === 1);
		await Bun.sleep(300);
		it.stop();
		await it.idle(1);
		await Bun.sleep(300);
		return { cards: new Set(cards()).size, ran: existsSync(join(worktree, "never.txt")), open: (await it.view()).approval ?? null };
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

	/** The user's edit of the message that started them stops its children, and the new branch never hears of them. */
	async edit() {
		const it = chat("edit", {
			parent: (step, messages) => (messages.some((message) => message.text.includes("edited")) ? { text: "new branch" } : step === 0 ? spawn("edit", ["a", "b"]) : { text: "waiting" }),
			child: () => nap(30),
		});
		await it.send();
		await until("idle", () => it.ends() === 1 && it.kinds("subagent-tool-started").length === 2);
		const { messages } = await it.view();
		await it.conversations.edit(project, it.task, messages.find((message) => message.role === "user")!.id, "P:edit edited");
		await it.idle(2);
		const view = await it.view();
		return { stored: it.stored(), active: view.subagents?.active.length ?? 0, results: view.subagents?.results.length ?? 0, runs: it.ends() };
	},
};

function fakeTail(scenario: string): Message[] {
	const last = fake.requests.filter((request) => request.raw.some((raw) => raw.includes(`P:${scenario}`))).pop();
	return (last?.raw ?? []).map((raw) => JSON.parse(raw) as { role: string; content: unknown }).map(({ role, content }) => ({ role, text: typeof content === "string" ? content : ((content ?? []) as { text?: string }[]).map((part) => part.text ?? "").join("\n") }));
}

const crashed: Script = {
	parent: (step, messages) => (step === 0 ? spawn("crash", ["quick", "slow"]) : { text: `have ${heard(messages).length}` }),
	child: (name) => (name === "quick" ? { text: "quick answer" } : phase === "crash" ? nap(30) : { text: "must not run again" }),
};
/** What this process's phase observed. After `crash` its children are still at work: the caller must die with them. */
export async function runPhase(): Promise<unknown> {
	if (phase === "crash") {
		const it = chat("crash", crashed);
		await it.send();
		await until("one told, one at work", () => it.stored().length === 1 && it.kinds("subagent-tool-started").length === 1);
		// One turn or two: on a busy machine the quick child answers before the parent's first turn ends.
		while ((await it.view()).runningRunId) await Bun.sleep(15);
		return { stored: it.stored() };
	}
	let result: unknown;
	if (phase === "after-crash") {
		const it = chat("crash", crashed);
		const recovered = await it.conversations.recoverAtBoot(project, it.task);
		await it.conversations.drain(project, it.task, { quiet: true });
		await until("told", () => it.stored().length === 2);
		await it.idle(1);
		await it.conversations.drain(project, it.task, { quiet: true });
		result = { recovered, stored: it.stored(), childCalls: calls.filter((call) => call.who !== "parent").length, active: (await it.view()).subagents?.active.length ?? 0 };
	} else {
		// Alone and first: two chats with a child each show how many workers they take.
		const asked = Object.entries(live).filter(([name]) => phase === "live" || name === phase).sort(([one], [other]) => Number(other === "isolation") - Number(one === "isolation"));
		const results: Record<string, unknown> = {};
		const play = async ([name, run]: (typeof asked)[number]) => { results[name] = await run().catch((error) => { throw new Error(`${name}: ${String((error as Error)?.stack ?? error)}`); }); };
		await play(asked[0]);
		const spawned = workers.spawned.length;
		// Side by side: each is a chat of its own, and mostly waits.
		await Promise.all(asked.slice(1).map(play));
		const alive = workers.spawned.filter((worker) => worker.isAlive);
		const sessions = async () => (await Promise.all(alive.map((worker) => worker.stats()))).reduce((sum, stats) => sum + stats.liveSessions, 0);
		let liveSessions = await sessions();
		// Only JSC's collector is asked: in memory, under Node, the sessions stay reachable whatever dev3 does.
		for (let attempt = 0; attempt < 20 && phase !== "live" && liveSessions > 0; attempt++) {
			await Bun.sleep(200);
			liveSessions = await sessions();
		}
		result = { ...results, liveSessions, workers: spawned };
	}
	fake.stop();
	await workers.pool.stopAll("done");
	return result;
}

if (import.meta.main) {
	setTimeout(() => {
		console.error(`timed out in ${phase}: ${JSON.stringify(calls.slice(-20))}`);
		process.exit(1);
	}, 120_000);
	writeFileSync(join(workDir, `${phase}.json`), JSON.stringify(await runPhase()));
	process.exit(0);
}
