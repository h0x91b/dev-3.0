/**
 * Run with `bun src/bun/harness/__tests__/fixtures/ask-user-restart-driver.ts` on macOS/Linux with bash.
 * The agent's questions across a killed dev3: each phase is its own process on its own temporary HOME, with a real pi
 * worker and the fake provider. "killed" ends with SIGKILL, so nothing gets to tidy up.
 */
import "./exit-with-parent";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildHarnessChunk } from "../../../../../scripts/build-harness-chunk";
import { dev3ConfigId, DEV3_MODE_NEVER_ASK } from "../../../../shared/dev3-agent";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import type { ConversationDeps } from "../../conversation";
import { FAKE_ASK_QUESTION, fakeModelsJson, startFakeOpenAI } from "./fake-openai";

type Scenario = "time-left" | "ran-out" | "answered" | "planned" | "older-file";
/** `killed` or `paused` is the process that dies; `back` the next start; `again` one more, with nothing left to say. */
const PHASES: Record<Scenario, string[]> = {
	"time-left": ["killed", "back", "again"],
	"ran-out": ["killed", "back", "again"],
	answered: ["killed", "back", "again"],
	planned: ["paused", "back", "again"],
	"older-file": ["back", "again"],
};
/** How far the next process's clock is ahead: the five minutes pass between two processes, not inside one. */
const AHEAD_MS: Partial<Record<Scenario, number>> = { "time-left": 292_000, "ran-out": 3_600_000 };
const model = { provider: "fake", id: "fake-bash" };
const HOLD = "echo start >> counter; for i in {1..600}; do [ -f release ] && break; sleep 0.05; done; echo end >> counter";

async function host(root: string, scenario: Scenario, phase: string) {
	const dir = join(root, scenario);
	const dev3Home = join(dir, "home", ".dev3.0");
	assert.equal(process.env.HOME, join(dir, "home"));
	assert.equal(process.env.DEV3_HOME, dev3Home);
	const { markDev3HostThread } = await import("../../lock");
	const { setOwnHarnessEnabled } = await import("../../../harness-visibility");
	const { HarnessAccountWorker, chunkPiVersion } = await import("../../account-worker");
	const { HarnessConversations } = await import("../../conversation");
	const { RestartGate } = await import("../../../restart-gate");
	const { appendLedger, readLedger } = await import("../../ledger");
	const { questionState } = await import("../../questions");
	markDev3HostThread();
	setOwnHarnessEnabled(true);
	const project = { id: "project", path: join(dir, "project"), projectTrusted: true };
	const task = {
		id: "task", worktreePath: join(dir, "worktree"), foreignCode: false, projectTrusted: true,
		accountId: "contract", accountLabel: "Contract", configId: dev3ConfigId(DEV3_MODE_NEVER_ASK, model),
	};
	const data = harnessTaskDataDir(dev3Home, project, task.id);
	const waits = scenario === "time-left" || scenario === "ran-out";
	const ask = { name: "ask_user", args: { ...FAKE_ASK_QUESTION, ...(waits ? { async: false } : {}) } };
	const fake = startFakeOpenAI({
		bashReply: async (n) => (phase === "back" || phase === "again" ? { text: `read ${n}` } : n === 1 ? { calls: [ask, ...(waits ? [] : [{ name: "bash", args: { command: HOLD } }])] } : { text: "never sent" }),
	});
	const agentDir = join(dir, "agent");
	writeFileSync(join(agentDir, "models.json"), fakeModelsJson(fake.baseUrl));
	writeFileSync(join(agentDir, "auth.json"), "{}");
	const chunkPath = join(root, "harness", "pi-sdk.js");
	let worker: InstanceType<typeof HarnessAccountWorker> | undefined;
	const gate = new RestartGate();
	const pushes: Parameters<ConversationDeps["push"]>[0][] = [];
	const ahead = phase === "back" || phase === "again" ? (AHEAD_MS[scenario] ?? 0) : 0;
	const deps: ConversationDeps = {
		restartGate: gate, dev3Home,
		questionClock: { now: () => Date.now() + ahead, schedule: (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); } },
		harnessAccounts: async () => ({ accounts: [{ id: task.accountId, label: "Contract", email: null, signedIn: true }], activeId: null }),
		defaultModel: () => model,
		account: async (id) => ({ id, agentDir }),
		worker: () => worker ??= new HarnessAccountWorker({
			accountId: task.accountId, agentDir, chunkPath,
			quickjsWasmPath: join(root, "harness", "quickjs.wasm"),
			workerPath: resolve(import.meta.dir, "../../../workers/harness-worker.ts"),
		}),
		push: (event) => void pushes.push(event),
		bundledPiVersion: () => chunkPiVersion(chunkPath),
		turnStatus: async () => {}, reconcile: async () => {},
		liveTask: async ({ taskId }) => (taskId === task.id ? task : null),
	};
	const conversations = new HarnessConversations(deps);
	const counter = join(dir, "worktree/counter");
	const counts = () => (existsSync(counter) ? readFileSync(counter, "utf8").trim().split("\n") : []);
	const until = async (check: () => boolean) => { while (!check()) await Bun.sleep(20); };
	const timeout = setTimeout(() => { console.error("TIMEOUT", scenario, phase, counts(), fake.requests.length, pushes.map((p) => p.kind), readLedger(data).map((r) => r.type)); process.exit(1); }, 60_000);
	const state = () => questionState(readLedger(data));
	const count = (type: string) => readLedger(data).filter((record) => record.type === type).length;
	/** How often `text` stands in the last thing the model was sent, and in how many of this process's requests it is new. */
	const lastRequest = () => JSON.stringify((fake.requests[fake.requests.length - 1]?.raw ?? []).map((line) => JSON.parse(line)));
	const inLast = (text: string) => lastRequest().split(text).length - 1;

	if (phase === "killed" || phase === "paused") {
		await conversations.send(project, task, "Set up the store.");
		await until(() => state().open.length === 1);
		if (waits) {
			assert.ok(state().open[0].deadline, "the question holds the turn");
			await Bun.sleep(300);
			assert.equal(fake.requests.length, 1);
		} else {
			await until(() => counts().includes("start"));
			assert.deepEqual(await conversations.answer(project, task, state().open[0].id, { option: 0 }), { answered: true });
			assert.deepEqual(await conversations.answer(project, task, state().settled[0].id, { option: 1 }), { answered: false });
		}
		console.log("PASS", scenario, phase);
		if (phase === "killed") process.kill(process.pid, "SIGKILL");
		const ready = Promise.withResolvers<void>();
		gate.requestRestart({ source: "update", async perform() { ready.resolve(); return { restarting: true }; } });
		writeFileSync(join(dir, "worktree", "release"), "");
		await ready.promise;
		process.exit(0);
	}

	if (scenario === "older-file" && phase === "back") {
		mkdirSync(data, { recursive: true });
		const at = "2026-12-21T09:00:00.000Z";
		appendLedger(data, { type: "run-start", runId: "old", at, pid: 1, instance: "older" });
		appendLedger(data, { type: "run-end", runId: "old", at, outcome: "settled", piVersion: "1.7.0", question: { toolCallId: "call_old", ...FAKE_ASK_QUESTION } });
		writeFileSync(join(data, "queued-answer.json"), JSON.stringify({ toolCallId: "call_old", text: "Postgres" }));
	}
	const deadline = state().open[0]?.deadline;
	if (phase === "back" && scenario === "time-left") {
		const left = Date.parse(deadline!) - (Date.now() + ahead);
		assert.ok(left > 1_000 && left < 8_000, `time left: ${left}`);
	}
	const recovered = await conversations.recoverAtBoot(project, task);
	if (!recovered) await conversations.drain(project, task, { respectHold: true });
	if (phase === "back") {
		if (scenario === "time-left") {
			assert.equal(count("question-timeout"), 0, "no timeout before the deadline");
			await until(() => count("question-timeout") === 1);
			assert.ok(Date.now() + ahead >= Date.parse(deadline!), "not early");
		}
		const said = waits ? "Unanswered timeout: the user did not answer question" : "The user answered your question";
		await until(() => inLast(said) > 0);
		await until(() => pushes.filter((push) => push.kind === "turn-ended").length === pushes.filter((push) => push.kind === "turn-started").length);
		await Bun.sleep(600);
		assert.equal(inLast(said), 1, `told once: ${lastRequest()}`);
		if (waits) assert.deepEqual(state().open.map((each) => each.timedOut), [true]);
		else {
			assert.equal(inLast("Postgres"), scenario === "older-file" ? 1 : 2, "the option the agent offered, and the answer");
			assert.equal(state().open.length, 0);
			assert.equal(existsSync(join(data, "queued-answer.json")), false);
		}
	} else {
		await Bun.sleep(600);
		assert.equal(recovered, false);
		assert.equal(fake.requests.length, 0, "a further start says nothing");
	}
	assert.equal(count("question-timeout"), waits ? 1 : 0);
	assert.deepEqual(state().notices, []);
	console.log("PASS", scenario, phase, `requests ${fake.requests.length}`, `recovered ${recovered}`, readLedger(data).map((record) => record.type).join(" "));
	clearTimeout(timeout);
	fake.stop();
	await worker?.terminate();
	process.exit(0);
}

assert.ok(import.meta.main);
if (process.argv[2]) await host(process.argv[2], process.argv[3] as Scenario, process.argv[4]);
else {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "dev3-ask-user-restart-")));
	try {
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, { HOME: root, PATH: "/usr/bin:/bin", SHELL: "/bin/bash" });
		assert.ok(await buildHarnessChunk(join(root, "harness")));
		const { spawn } = await import("../../../spawn");
		await Promise.all((Object.keys(PHASES) as Scenario[]).map(async (scenario) => {
			const dir = join(root, scenario);
			for (const name of ["project", "worktree", "agent", "home/.dev3.0"]) mkdirSync(join(dir, name), { recursive: true });
			for (const phase of PHASES[scenario]) {
				const proc = spawn([process.execPath, import.meta.path, root, scenario, phase], {
					cwd: dir, env: { HOME: join(dir, "home"), DEV3_HOME: join(dir, "home/.dev3.0") },
					stdout: "inherit", stderr: "inherit",
				});
				const code = await proc.exited;
				if (phase === "killed") assert.equal(proc.signalCode, "SIGKILL", `${scenario} ${phase} ${code}`);
				else assert.equal(code, 0, `${scenario} ${phase}`);
			}
		}));
		console.log("ALL PASS");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
