/**
 * One dev3 host process of the `subagent-roles` contract scenario: `bun subagent-roles-host.ts <chunk> <workDir> live [only]`.
 * Three accounts, each with its own worker, sign-in and provider server, so a request's server says who paid for it:
 * red alone on its provider, blue and green on one, where the saved choice is blue and green joins where a scenario
 * signs it in. `hold` and `back` are one dev3 that restarts and the next. The roles, their sheet, the pinned routes and the chat's images are the real ones; only the providers are scripted.
 * `P:<scenario>` is a parent's prompt, `C:<scenario>:<name>` a child's.
 */
import "./exit-with-parent";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { dev3ConfigId, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK } from "../../../../shared/dev3-agent";
import type { HarnessComposerAccount, HarnessConversationEvent, HarnessPromptImage, HarnessSubagentPart } from "../../../../shared/harness-conversation";
import type { SubagentRoleChoices, SubagentRolePick, SubagentSetupItem } from "../../../../shared/harness-subagent-roles";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import { setOwnHarnessEnabled } from "../../../harness-visibility";
import { RestartGate } from "../../../restart-gate";
import { chunkPiVersion, HarnessAccountWorker } from "../../account-worker";
import type { HarnessTurnChange } from "../../board";
import { chatImageRef, readChatImages } from "../../chat-images";
import { HarnessConversations } from "../../conversation";
import { harnessSessionId, readLedger } from "../../ledger";
import { markDev3HostThread } from "../../lock";
import type { SubagentDeskLimits } from "../../subagent-desk";
import { readSharedRoles, readSubagentAccounts, saveSharedRoles, saveSubagentAccounts, SUBAGENT_ACCOUNTS_FILE, SUBAGENT_ROLES_FILE } from "../../subagent-role-store";
import { SubagentRouting } from "../../subagent-routing";
import { type FakeRequestLog, startFakeOpenAI } from "./fake-openai";

const [chunkPath, workDir, phase, only] = process.argv.slice(2);
const dev3Home = join(workDir, "home", ".dev3.0");
if (process.env.DEV3_HOME !== dev3Home || process.env.HOME !== join(workDir, "home")) throw new Error("run with the scenario's own HOME and DEV3_HOME");
markDev3HostThread();
setOwnHarnessEnabled(true);
const timeout = setTimeout(() => { console.error("the roles host hung"); process.exit(3); }, 120_000);

type Message = { role: string; text: string };
type Reply = string | { calls: { name: string; args: unknown }[] } | { text: string } | { status: number } | null;
interface Script {
	/** `step`: the parent's replies so far in the whole chat. */
	parent: (step: number, messages: Message[]) => Reply | Promise<Reply>;
	child: (name: string, step: number, account: string) => Reply | Promise<Reply>;
}
const scripts = new Map<string, Script>();

const ACCOUNTS = ["red", "blue", "green"] as const;
type AccountId = (typeof ACCOUNTS)[number];
const LINE = { red: "red", blue: "blue", green: "blue" } as const;
const providerOf = (id: AccountId) => `fake-${LINE[id]}`;
/** Each provider's own models: `<line>-lead` starts work, `<line>-hand` does it, reads images and has efforts. */
const lead = (id: AccountId) => ({ provider: providerOf(id), id: `${LINE[id]}-lead` });
const hand = (id: AccountId) => ({ provider: providerOf(id), id: `${LINE[id]}-hand` });
const worktree = join(workDir, "worktree");
mkdirSync(worktree, { recursive: true });

const fakes = Object.fromEntries(ACCOUNTS.map((id) => [id, startFakeOpenAI({
	scripted: [lead(id).id, hand(id).id],
	bashReply: async (_, messages) => {
		const first = messages.map((message) => (message.role === "user" ? /\b([PC]):([\w-]+)(?::([\w-]+))?/.exec(message.text) : null)).find(Boolean);
		const script = first && scripts.get(first[2]);
		if (!first || !script) return { text: "no script" };
		const step = messages.filter((message) => message.role === "assistant").length;
		return first[1] === "P" ? script.parent(step, messages) : script.child(first[3], step, id);
	},
})])) as Record<AccountId, ReturnType<typeof startFakeOpenAI>>;

const agentDir = (id: string) => join(workDir, `agent-${id}`);
for (const id of ACCOUNTS) {
	mkdirSync(agentDir(id), { recursive: true });
	const model = (name: string, over = {}) => ({ id: name, name: name.toUpperCase(), contextWindow: 128_000, ...over });
	writeFileSync(join(agentDir(id), "models.json"), JSON.stringify({ providers: { [providerOf(id)]: { baseUrl: fakes[id].baseUrl, api: "openai-completions", apiKey: `key-of-${id}`, models: [model(lead(id).id, { input: ["text", "image"] }), model(hand(id).id, { input: ["text", "image"], reasoning: true })] } } }));
	writeFileSync(join(agentDir(id), "auth.json"), "{}");
}
const workers = Object.fromEntries(ACCOUNTS.map((id) => [id, new HarnessAccountWorker({
	accountId: id, agentDir: agentDir(id), chunkPath,
	quickjsWasmPath: join(dirname(chunkPath), "quickjs.wasm"),
	workerPath: resolve(import.meta.dir, "loopback-worker.ts"),
})])) as Record<AccountId, HarnessAccountWorker>;

const signInsOf = (id: AccountId) => [{ provider: providerOf(id), type: "api_key" as const }];
/** All accounts carry one name: only the id tells them apart. */
const accounts: HarnessComposerAccount[] = ACCOUNTS.map((id) => ({ id, label: "me@example.com", signedIn: id !== "green", signIns: signInsOf(id) }));
const refused = new Set<string>();
const sign = (id: AccountId, signedIn: boolean) => Object.assign(accounts.find((each) => each.id === id) as HarnessComposerAccount, { signedIn, signIns: signedIn ? signInsOf(id) : [] });
const routing = new SubagentRouting({
	accounts: async () => accounts.map((account) => ({ ...account })),
	models: async (id) => [{ ...lead(id as AccountId), name: `${LINE[id as AccountId]} lead` }, { ...hand(id as AccountId), name: `${LINE[id as AccountId]} hand`, images: true, thinkingLevels: ["low", "medium", "high"] }],
	worker: async (id) => workers[id as AccountId],
	shared: () => readSharedRoles(),
	saveShared: (change) => saveSharedRoles(change),
	chosenAccounts: () => readSubagentAccounts(),
	saveAccounts: (change) => saveSubagentAccounts(change),
	limits: { out: (id) => (refused.has(id) ? { until: null, spent: true } : null), noteRefused: (id) => { refused.add(id); }, roomiest: async () => null },
});
const pick = (id: AccountId, thinkingLevel: SubagentRolePick["thinkingLevel"] = null): SubagentRolePick => ({ model: hand(id), thinkingLevel });
/** These accounts pay by key, which nothing starts on unasked: the user agreed to red and blue before. */
const agreed = () => saveSubagentAccounts(Object.fromEntries((["red", "blue"] as const).map((id) => [providerOf(id), { accountId: id, payment: "api" as const }])));
if (phase !== "back") await agreed();
const project = { id: "project", path: join(workDir, "project"), projectTrusted: true };

const spawn = (scenario: string, jobs: (readonly [name: string, role: string, more?: object])[]): Reply => ({ calls: jobs.map(([name, role, more]) => ({ name: "subagent", args: { task: `C:${scenario}:${name}`, label: `job ${name}`, role, ...more } })) });
/** The children whose results the request holds, in the order they came. */
const heard = (messages: Message[]) => messages.flatMap((message) => (message.role === "user" ? [...message.text.matchAll(/\[dev3\] Subagent sub-\w+ ended \((\w+)\): "job ([\w-]+)"/g)].map((match) => `${match[2]}:${match[1]}`) : []));
const lastTold = (messages: Message[]) => messages.filter((message) => message.role === "user").pop()?.text ?? "";

async function until(what: string, test: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> {
	const end = performance.now() + ms;
	while (!(await test())) {
		if (performance.now() > end) throw new Error(`never happened: ${what}`);
		await Bun.sleep(15);
	}
}

/** Every request a scenario's children made, by the server it reached. */
const childRequests = (scenario: string) => ACCOUNTS.flatMap((account) => fakes[account].requests.flatMap((request: FakeRequestLog) => {
	const name = new RegExp(`C:${scenario}:([\\w-]+)`).exec(request.raw.find((line) => line.includes('"role":"user"')) ?? "")?.[1];
	return name ? [{ account, name, request }] : [];
}));
const ranOn = (scenario: string) => Object.fromEntries(childRequests(scenario).map(({ account, name, request }) => [name, `${account} ${request.model} ${request.reasoningEffort ?? "-"} ${request.authorization}`]));

function chat(scenario: string, on: AccountId, script: Script, limits: Partial<SubagentDeskLimits> = {}, liveConfirmMs?: number) {
	scripts.set(scenario, script);
	const task = { id: scenario, worktreePath: worktree, foreignCode: false, projectTrusted: true, accountId: on, accountLabel: accounts[0].label, configId: dev3ConfigId(liveConfirmMs ? DEV3_MODE_ASK_CHANGES : DEV3_MODE_NEVER_ASK, lead(on)) };
	const dir = harnessTaskDataDir(dev3Home, project, scenario);
	const events: HarnessConversationEvent[] = [];
	const board: HarnessTurnChange[] = [];
	const sheets: SubagentSetupItem[][] = [];
	let own: SubagentRoleChoices = {};
	const gate = new RestartGate();
	const records = () => (existsSync(dir) ? readLedger(dir) : []);
	const conversations = new HarnessConversations({
		restartGate: gate, dev3Home,
		harnessAccounts: async () => ({ accounts: accounts.map(({ id, label, signedIn }) => ({ id, label, signedIn })), activeId: null }),
		defaultModel: (id) => lead(id as AccountId),
		account: async (id) => ({ id, agentDir: agentDir(id) }),
		worker: (account) => workers[account.id as AccountId],
		subagentRoutes: {
			chat: (_, extensionSet, asked) => {
				const routed = {
					id: scenario, choices: async () => own, saveChoices: async (change: SubagentRoleChoices) => { own = { ...own, ...change }; },
					images: (refs: readonly string[]) => readChatImages(dir, harnessSessionId(scenario, records()), refs),
					setupChanged: (items: SubagentSetupItem[]) => { sheets.push(items); asked([...new Set(items.map((item) => item.role))]); },
				};
				return {
					prepare: (job, signal) => routing.prepare(routed, job, signal), open: (route, role) => routing.open(route, role, extensionSet, routed.id),
					named: (call) => routing.named(routed, call), failed: (route, end) => routing.failed(route, end), check: (route, role) => routing.check(route, role),
				};
			},
			userSpoke: (id) => routing.userSpoke(id),
		},
		push: (event) => { events.push(event); },
		bundledPiVersion: () => chunkPiVersion(chunkPath),
		turnStatus: async (_, change) => { board.push(change); },
		reconcile: async () => {},
		liveTask: async ({ taskId }) => (taskId === scenario ? task : null),
		...(Object.keys(limits).length ? { subagentLimits: limits } : {}),
		...(liveConfirmMs ? { liveConfirmMs } : {}),
	});
	const view = () => conversations.conversation(project, task);
	const ended = () => records().flatMap((record) => (record.type === "subagent-ended" ? [record.details] : []));
	return {
		conversations, task, gate, events, board, sheets, records, view, ended,
		choose: (role: "worker" | "scout" | "vision", id: AccountId) => routing.choiceFrom(pick(id), role).then((choice) => { own = { ...own, [role]: choice }; }),
		own: () => own,
		send: (text = `P:${scenario}`, images?: HarnessPromptImage[]) => conversations.send(project, task, text, images ? { images } : {}),
		setup: () => routing.setup(scenario),
		asked: (jobs: number) => until(`${scenario}: ${jobs} jobs wait for the user`, () => routing.setup(scenario).reduce((sum, item) => sum + item.jobs.length, 0) === jobs),
		over: (count: number) => until(`${scenario}: ${count} subagents over`, () => ended().length >= count),
		states: async () => (await view()).subagents?.active.map((child) => `${child.label}:${child.state}`) ?? [],
		idle: () => until(`${scenario} idle`, () => gate.working() === 0 && conversationsIdle(records())),
		results: async (): Promise<HarnessSubagentPart[]> => {
			const { messages, subagents } = await view();
			return [...messages.flatMap((message) => (message.role === "user" ? (message.parts ?? []).filter((part): part is HarnessSubagentPart => part.kind === "subagent") : [])), ...(subagents?.results ?? [])];
		},
	};
}
const conversationsIdle = (records: ReturnType<typeof readLedger>) => records.filter((record) => record.type === "run-start").length === records.filter((record) => record.type === "run-end").length;

/** A real PNG of one colour: two of them differ in bytes, so in name. */
function png(colour: number): HarnessPromptImage {
	const crc = (bytes: Uint8Array) => Bun.hash.crc32(bytes) >>> 0;
	const chunk = (type: string, data: Uint8Array) => {
		const body = Buffer.concat([Buffer.from(type), data]);
		const out = Buffer.alloc(body.length + 8);
		out.writeUInt32BE(data.length, 0);
		body.copy(out, 4);
		out.writeUInt32BE(crc(body), body.length + 4);
		return out;
	};
	const size = 8;
	const header = Buffer.from([0, 0, 0, size, 0, 0, 0, size, 8, 2, 0, 0, 0]);
	const rows = Buffer.concat(Array.from({ length: size }, () => Buffer.from([0, ...Array.from({ length: size * 3 }, () => colour)])));
	return { data: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array())]).toString("base64"), mimeType: "image/png" };
}

const live: Record<string, () => Promise<unknown>> = {
	/** Three workers and two scouts with nobody chosen: one sheet, scouts cancelled, workers on the other account, a later setting for new work only. */
	async team() {
		const release = Promise.withResolvers<void>();
		const beside: string[] = [];
		const it = chat("team", "red", {
			parent: async (step, messages) => {
				if (step === 0) return spawn("team", [["w1", "worker"], ["w2", "worker"], ["w3", "worker"], ["s1", "scout"], ["s2", "scout"]]);
				const got = heard(messages);
				// It asks for a scout again right after the user turned the role down.
				if (got.length === 2 && got.every((each) => each.startsWith("s")) && !beside.length) { beside.push(lastTold(messages)); return spawn("team", [["s3", "scout"]]); }
				if (/go on/.test(lastTold(messages)) && !beside[1]) { beside.push("again"); return spawn("team", [["w4", "worker"]]); }
				return { text: `have ${got.length}` };
			},
			child: async (name) => {
				if (name !== "w4") await release.promise;
				return { text: `did ${name}` };
			},
		}, { running: 2 });
		await it.send("P:team PARENT-SECRET");
		await it.asked(5);
		const sheet = it.setup().map(({ role, jobs }) => ({ role, jobs: jobs.map((job) => job.label) }));
		await until("the parent's turn is over", () => conversationsIdle(it.records()));
		const waiting = { states: await it.states(), card: it.board[it.board.length - 1], requests: childRequests("team").length };
		await routing.answer("team", [{ key: "role:scout" }], "shared");
		await it.over(3);
		await until("two workers left waiting", async () => (await it.states()).length === 3);
		const afterCancel = { ended: it.ended().map((each) => `${each.label}:${each.outcome}`), waiting: it.setup().map((item) => item.role), sheets: it.sheets.filter((items) => items.some((item) => item.role === "scout" && item.jobs.some((job) => job.label === "job s3"))).length };
		const double = await Promise.all([1, 2].map(() => routing.answer("team", [{ key: "role:worker", pick: pick("blue", "high") }], "shared")));
		await until("two work and one waits", async () => (await it.states()).filter((state) => state.endsWith("running")).length === 2);
		const queued = await it.states();
		// The user changes their mind while w3 waits for its slot.
		await saveSharedRoles({ worker: await routing.choiceFrom(pick("red"), "worker") });
		release.resolve();
		await it.over(6);
		await it.idle();
		await it.send("go on");
		await it.over(7);
		await it.idle();
		return {
			sheet, waiting, afterCancel, told: beside[0], problems: double.map((each) => each.problems), queued, ranOn: ranOn("team"), scouts: childRequests("team").filter(({ name }) => name.startsWith("s")).length,
			leaks: childRequests("team").filter(({ request }) => request.raw.join("\n").includes("PARENT-SECRET")).length,
			parentOn: [...new Set(ACCOUNTS.flatMap((account) => fakes[account].requests.filter((request) => request.raw.join("\n").includes("P:team")).map((request) => `${account} ${request.model}`)))],
			routes: it.records().flatMap((record) => (record.type === "subagent-routed" ? [`${record.route.accountId} ${record.route.thinkingLevel} ${record.route.from}`] : [])),
			toldAccount: fakes.red.requests.some((request) => request.raw.join("\n").includes("me@example.com")),
		};
	},

	/** The other way round, by this chat's own choice, while another chat keeps the shared one. */
	async directions() {
		await saveSharedRoles({ worker: await routing.choiceFrom(pick("blue"), "worker") });
		const script = (name: string): Script => ({ parent: (step) => (step === 0 ? spawn(name, [["w", "worker"]]) : { text: "ok" }), child: () => ({ text: "did" }) });
		const own = chat("own", "blue", script("own"));
		const other = chat("other", "blue", script("other"));
		await own.choose("worker", "red");
		await Promise.all([own.send(), other.send()]);
		await Promise.all([own.over(1), other.over(1)]);
		await Promise.all([own.idle(), other.idle()]);
		return { own: ranOn("own"), other: ranOn("other"), from: [own, other].map((each) => each.ended()[0].route?.from) };
	},

	/** Signed out while one waits for its slot; and a provider that refuses the account. Each ends alone, and nothing moves to the other account. */
	async unavailable() {
		await saveSharedRoles({ worker: await routing.choiceFrom(pick("blue"), "worker"), scout: await routing.choiceFrom(pick("red"), "scout") });
		const hold = Promise.withResolvers<void>();
		const it = chat("gone", "red", {
			parent: (step) => (step === 0 ? spawn("gone", [["first", "worker"], ["second", "worker"], ["third", "scout"]]) : { text: "noted" }),
			child: async (name) => { if (name === "first") await hold.promise; return { text: `did ${name}` }; },
		}, { running: 1 });
		await it.send();
		await until("one works, two wait", async () => (await it.states()).filter((state) => state.endsWith("queued")).length === 2);
		sign("blue", false);
		hold.resolve();
		await it.over(3);
		await it.idle();
		sign("blue", true);
		const spent = chat("spent", "red", { parent: (step) => (step === 0 ? spawn("spent", [["broke", "worker"], ["fine", "scout"]]) : { text: "noted" }), child: (name) => (name === "broke" ? { status: 402 } : { text: "did fine" }) });
		await spent.send();
		await spent.over(2);
		await spent.idle();
		const wasRefused = [...refused];
		refused.clear();
		return {
			gone: Object.fromEntries((await it.results()).map((part) => [part.subagent.label, { outcome: part.subagent.outcome, problem: part.subagent.problem ?? null }])), goneOn: ranOn("gone"),
			spent: Object.fromEntries((await spent.results()).map((part) => [part.subagent.label, part.subagent.outcome])), spentOn: [...new Set(childRequests("spent").filter(({ name }) => name === "broke").map(({ account }) => account))], wasRefused,
			spentFailure: (await spent.results()).flatMap((part) => (part.subagent.failure ? [`${part.subagent.label}: ${part.subagent.failure.kind} ${part.subagent.failure.status} ${part.subagent.failure.phase}`] : [])),
		};
	},

	/** Vision on another account gets the image its parent named, and neither the other one nor the talk. A read-only role that tries to write cannot. */
	async vision() {
		const [seen, hidden] = [png(40), png(200)];
		await saveSharedRoles({ vision: await routing.choiceFrom(pick("blue"), "vision"), scout: await routing.choiceFrom(pick("blue"), "scout") });
		const it = chat("vision", "red", {
			parent: (step, messages) => {
				if (step > 0) return { text: "thanks" };
				const names = [...lastTold(messages).matchAll(/img-[0-9a-f]{12}/g)].map(([name]) => name);
				return spawn("vision", [["look", "vision", { images: [names[0]] }], ["alien", "vision", { images: ["img-000000000000"] }], ["dig", "scout"]]);
			},
			child: (name, step) => (step === 0 ? { calls: [{ name: "write", args: { path: `by-${name}.txt`, content: "x" } }, { name: "bash", args: { command: `echo x > bash-${name}.txt` } }] } : { text: `did ${name}` }),
		});
		await it.send("P:vision PARENT-SECRET", [seen, hidden]);
		await it.over(3);
		await it.idle();
		const looks = childRequests("vision").filter(({ name }) => name === "look");
		const has = (image: HarnessPromptImage) => looks.some(({ request }) => request.raw.join("\n").includes(image.data));
		return {
			names: [seen, hidden].map((image) => chatImageRef(image.data)).length, on: ranOn("vision"), seen: has(seen), hidden: has(hidden), leaks: looks.some(({ request }) => request.raw.join("\n").includes("PARENT-SECRET")),
			tools: Object.fromEntries(childRequests("vision").map(({ name, request }) => [name, [...request.tools].sort()])),
			wrote: ["by-look", "bash-look", "by-dig", "bash-dig"].filter((name) => existsSync(join(worktree, `${name}.txt`))),
			ended: Object.fromEntries(it.ended().map((each) => [each.label, `${each.outcome}${each.error ? `: ${each.error}` : ""}`])),
		};
	},

	/** Two accounts' workers each ask to approve a call: the user sees one, and the other's time starts only once it is shown. */
	async asks() {
		const switched = Promise.withResolvers<void>();
		const liveConfirmMs = 2_000;
		const it = chat("asks", "red", {
			parent: async (step) => {
				if (step === 1) await switched.promise;
				return step < 2 ? spawn("asks", [[step === 0 ? "one" : "two", "worker"]]) : { text: "noted" };
			},
			child: (name, step) => (step === 0 ? `echo ${name} >> asks.txt` : { text: `did ${name}` }),
		}, {}, liveConfirmMs);
		await it.choose("worker", "blue");
		await it.send();
		const shown = async () => (await it.view()).approval;
		await until("the first asks", async () => (await shown())?.subagent?.label === "job one");
		await it.choose("worker", "red");
		switched.resolve();
		await until("both ask", async () => (await it.states()).filter((state) => state.endsWith("approval")).length === 2);
		const askedAt = performance.now();
		const first = (await shown())?.subagent?.label;
		await until("the second is shown", async () => (await shown())?.subagent?.label === "job two");
		// Longer than a question may wait, counted from when it was asked.
		await until("its own time would be up", () => performance.now() - askedAt > liveConfirmMs + 300);
		const second = await shown();
		const { decided } = await it.conversations.decide(project, it.task, { parkedAt: second!.parkedAt, argsHashes: second!.calls.map((call) => call.argsHash) }, true);
		await it.over(2);
		await it.idle();
		return { first, second: second?.subagent?.label, decided, ran: readFileSync(join(worktree, "asks.txt"), "utf8"), notRun: it.ended().map((each) => `${each.label}:${each.notRun.length}`), on: ranOn("asks") };
	},

	/** A worker that wrote half its work and lost its account: Restart asks the parent once, a one-time replacement does the rest, the default stays. */
	async restart() {
		await saveSharedRoles({ worker: await routing.choiceFrom(pick("blue"), "worker") });
		const told: string[] = [];
		const it = chat("restart", "red", {
			parent: (step, messages) => {
				if (step === 0) return spawn("restart", [["half", "worker"]]);
				const last = lastTold(messages);
				const [, handle] = /The user pressed Restart on subagent (sub-\w+)/.exec(last) ?? [];
				if (!handle || told.includes(handle)) return { text: "noted" };
				told.push(handle);
				// Asked about the second one, it finds the work done and starts nothing.
				return told.length === 1 ? spawn("restart", [["rest", "worker", { restartOf: handle }]]) : { text: "That work is already done." };
			},
			child: (name, step, account) => {
				if (name === "half") return step === 0 ? "echo part-one >> work.txt" : { status: 402 };
				return account === "red" && step === 0 ? "echo part-two >> work.txt" : account === "red" ? { status: 402 } : { text: "wrong account" };
			},
		});
		await it.send();
		await it.over(1);
		await it.idle();
		const id = it.ended()[0].subagentId;
		const clicks = await Promise.all([1, 2].map(() => it.conversations.restartSubagent(project, it.task, id)));
		await it.asked(1);
		const sheet = it.setup();
		await routing.answer("restart", [{ key: sheet[0].key, pick: pick("red") }], "shared");
		await it.over(2);
		await it.idle();
		const stale = await it.conversations.restartSubagent(project, it.task, id);
		const second = await it.conversations.restartSubagent(project, it.task, it.ended()[1].subagentId);
		await until("told of the second", () => told.length === 2);
		await it.idle();
		const { messages, subagents } = await it.view();
		refused.clear();
		return {
			clicks: clicks.map((each) => each.restarted), sheet: sheet.map(({ role, replaces, jobs }) => ({ role, replaces: !!replaces, jobs: jobs.map((job) => job.label) })),
			work: readFileSync(join(worktree, "work.txt"), "utf8"), on: ranOn("restart"), routes: it.ended().map((each) => `${each.label} ${each.route?.accountId} ${each.route?.from}`),
			defaults: [readSharedRoles().worker?.accountId, it.own().worker?.accountId ?? null], stale: stale.restarted, second: second.restarted, started: it.records().filter((record) => record.type === "subagent-started").length,
			restarted: subagents?.restarted.length, rows: messages.flatMap((message) => (message.role === "user" ? (message.parts ?? []).flatMap((part) => (part.kind === "subagent-restart" ? [part.label] : [])) : [])),
		};
	},

	/** The parent names a model and an effort for one call; names a model nobody has; and restarts the named one after it failed. */
	async called() {
		await saveSharedRoles({ worker: await routing.choiceFrom(pick("blue"), "worker") });
		const before = JSON.stringify(readSharedRoles());
		let answers: string[] = [];
		let restarted = false;
		const it = chat("called", "blue", {
			parent: (step, messages) => {
				if (step === 0) return spawn("called", [["named", "worker", { model: "hand red", effort: "high" }], ["plain", "worker"], ["typo", "worker", { model: "red-foot" }], ["loud", "worker", { effort: "xhigh" }]]);
				if (step === 1) answers = messages.filter((message) => message.role === "tool").map((message) => message.text);
				const [, handle] = /The user pressed Restart on subagent (sub-\w+)/.exec(lastTold(messages)) ?? [];
				if (!handle || restarted) return { text: "noted" };
				restarted = true;
				return spawn("called", [["rest", "worker", { restartOf: handle }]]);
			},
			child: (name) => (name === "named" ? { status: 400 } : { text: `did ${name}` }),
		});
		await it.send();
		await it.over(2);
		await it.idle();
		const failed = it.ended().find((each) => each.label === "job named");
		await it.conversations.restartSubagent(project, it.task, failed?.subagentId as string);
		await it.over(3);
		await it.idle();
		return {
			on: ranOn("called"), routes: Object.fromEntries(it.ended().map((each) => [each.label, `${each.route?.from} ${each.route?.asked?.join(" ") ?? "-"}`])),
			answers, unchanged: JSON.stringify(readSharedRoles()) === before,
		};
	},

	/** Two accounts of one provider, and roles an older dev3 saved on both: one question, then all of them run on the answer. */
	async carried() {
		sign("green", true);
		const [rolesFile, accountsFile] = [SUBAGENT_ROLES_FILE, SUBAGENT_ACCOUNTS_FILE].map((name) => join(dev3Home, name));
		const old = (id: AccountId) => ({ accountId: id, accountLabel: "me@example.com", ...pick(id), modelLabel: "blue hand", payment: "api" });
		rmSync(accountsFile, { force: true });
		writeFileSync(rolesFile, JSON.stringify({ roles: { worker: old("green"), scout: old("blue") } }));
		const it = chat("carried", "red", { parent: (step) => (step === 0 ? spawn("carried", [["w", "worker"], ["s", "scout"]]) : { text: "noted" }), child: (name) => ({ text: `did ${name}` }) });
		await it.send();
		await it.asked(2);
		const sheet = it.setup().map(({ key, account }) => ({ key, why: account?.why.code, suggested: account?.suggested, options: account?.options.map((option) => option.accountId) }));
		const before = childRequests("carried").length;
		await routing.answer("carried", [{ key: sheet[0].key, accountId: "green" }], "shared");
		await it.over(2);
		await it.idle();
		const stored = JSON.parse(readFileSync(rolesFile, "utf8")).roles as Record<string, { accountId: string; payment: string }>;
		sign("green", false);
		await agreed();
		return { sheet, before, on: ranOn("carried"), olderBuildReads: Object.fromEntries(Object.entries(stored).map(([role, { accountId, payment }]) => [role, `${accountId} ${payment}`])) };
	},

	/** The provider's account runs out while a second worker waits for its slot: that one asks, a scout elsewhere works on, and one answer moves it. */
	async spare() {
		sign("green", true);
		await saveSharedRoles({ worker: await routing.choiceFrom(pick("blue"), "worker"), scout: await routing.choiceFrom(pick("red"), "scout") });
		const hold = Promise.withResolvers<void>();
		const it = chat("spare", "red", {
			parent: (step) => (step === 0 ? spawn("spare", [["first", "worker"], ["second", "worker"], ["third", "scout"]]) : { text: "noted" }),
			child: async (name) => { if (name === "first") await hold.promise; return { text: `did ${name}` }; },
		}, { running: 1 });
		await it.send();
		await until("one works, two wait", async () => (await it.states()).filter((state) => state.endsWith("queued")).length === 2);
		refused.add("blue");
		hold.resolve();
		await it.asked(1);
		await it.over(2);
		const asked = { why: it.setup()[0].account?.why.code, ended: it.ended().map((each) => each.label).sort(), requests: childRequests("spare").filter(({ name }) => name === "second").length };
		await routing.answer("spare", [{ key: it.setup()[0].key, accountId: "green" }], "shared");
		await it.over(3);
		await it.idle();
		refused.clear();
		const chosen = readSubagentAccounts()[providerOf("blue")]?.accountId;
		sign("green", false);
		await agreed();
		return { asked, on: ranOn("spare"), chosen };
	},

	/** The user's Escape with a steer pending, beside a scout at work on the other account and a worker nobody is chosen for yet. */
	async steered() {
		await saveSharedRoles({ worker: null, scout: await routing.choiceFrom(pick("red"), "scout") });
		const release = Promise.withResolvers<void>();
		const holding: string[][] = [];
		const it = chat("steered", "red", {
			parent: (step, messages) => {
				if (step === 0) return spawn("steered", [["dig", "scout"], ["fix", "worker"]]);
				if (step === 1) return { calls: [{ name: "bash", args: { command: "sleep 600" } }] };
				holding.push([...messages.filter((message) => /^STEER/.test(message.text)).map((message) => message.text), ...heard(messages)]);
				return { text: "noted" };
			},
			child: async (name) => { if (name === "dig") await release.promise; return { text: `did ${name}` }; },
		});
		await it.choose("scout", "blue");
		await it.send();
		await it.asked(1);
		await until("the scout and the command work", () => childRequests("steered").length === 1 && it.events.some((event) => event.kind === "tool-started" && event.name === "bash"));
		const runId = it.records().flatMap((record) => (record.type === "run-start" ? [record.runId] : [])).pop() as string;
		const sent = await it.conversations.steer(project, it.task, "STEER now");
		const pressed = performance.now();
		const outcome = await it.conversations.interruptForSteer(project, it.task, runId, "id" in sent ? [sent.id] : []);
		await until("the steer is read", () => holding.length > 0);
		const ms = performance.now() - pressed;
		await until("the turn is over", () => conversationsIdle(it.records()));
		const between = { states: await it.states(), ended: it.ended().length, setup: it.setup().map((item) => item.role) };
		// The choice changes while the scout works: it stays with the account it was started on.
		await it.choose("scout", "red");
		release.resolve();
		await routing.answer("steered", [{ key: "role:worker", pick: pick("blue", "high") }], "chat");
		await it.over(2);
		await it.idle();
		return {
			outcome, ms, between, first: holding[0], last: holding[holding.length - 1], on: ranOn("steered"), childRequests: childRequests("steered").length,
			ended: it.ended().map((each) => `${each.label}:${each.outcome}:${each.route?.accountId}`).sort(), outcomes: it.records().flatMap((record) => (record.type === "run-end" ? [record.outcome] : [])),
		};
	},
};

/** A named model whose subagent dev3's restart holds back before it began: the next dev3 runs it on what was named. */
const heldScript = (gate: () => RestartGate, restarting: () => void): Script => ({
	parent: (step) => {
		if (step > 0) return { text: "noted" };
		gate().requestRestart({ source: "update", async perform() { restarting(); return { restarting: true }; } });
		return spawn("held", [["later", "worker", { model: "red hand", effort: "high" }]]);
	},
	child: (name) => ({ text: `did ${name}` }),
});
const acrossRestart: Record<string, () => Promise<unknown>> = {
	async hold() {
		await saveSharedRoles({ worker: await routing.choiceFrom(pick("blue"), "worker") });
		const restarting = Promise.withResolvers<void>();
		const it: ReturnType<typeof chat> = chat("held", "blue", heldScript(() => it.gate, restarting.resolve));
		await it.send();
		await restarting.promise;
		return { ended: it.ended().length, requests: childRequests("held").length };
	},
	async back() {
		const it: ReturnType<typeof chat> = chat("held", "blue", heldScript(() => it.gate, () => {}));
		await it.conversations.recoverAtBoot(project, it.task);
		await it.over(1);
		await it.idle();
		return { on: ranOn("held"), routes: it.ended().map((each) => `${each.outcome} ${each.route?.from} ${each.route?.asked?.join(" ")}`) };
	},
};

const results: Record<string, unknown> = {};
if (phase in acrossRestart) Object.assign(results, await acrossRestart[phase]());
else for (const [name, run] of Object.entries(live)) if (!only || name === only) results[name] = await run().catch((error) => { throw new Error(`${name}: ${String((error as Error)?.stack ?? error)}`); });
writeFileSync(join(workDir, `${phase}.json`), JSON.stringify(results));
clearTimeout(timeout);
for (const id of ACCOUNTS) {
	fakes[id].stop();
	await workers[id].terminate();
}
process.exit(0);
