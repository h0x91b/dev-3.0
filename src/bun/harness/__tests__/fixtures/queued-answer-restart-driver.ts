/**
 * Run with `bun src/bun/harness/__tests__/fixtures/queued-answer-restart-driver.ts` on macOS/Linux with bash.
 * An answer given while a turn ran beside its question survives a planned restart: each phase is its own process
 * on its own HOME, with a real pi worker and the fake provider.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildHarnessChunk } from "../../../../../scripts/build-harness-chunk";
import { dev3ConfigId, DEV3_MODE_NEVER_ASK } from "../../../../shared/dev3-agent";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import type { ConversationDeps } from "../../conversation";
import { FAKE_ASK_QUESTION, fakeModelsJson, startFakeOpenAI } from "./fake-openai";

type Scenario = "once" | "twice" | "withdrawn";
const PHASES: Record<Scenario, string[]> = { once: ["send", "recover", "reopen"], twice: ["send", "recover", "again", "reopen"], withdrawn: ["send", "recover", "reopen"] };
const model = { provider: "fake", id: "fake-bash" };
const wait = (name: string) => `echo ${name}-start >> counter; for i in {1..600}; do [ -f release-${name} ] && break; sleep 0.05; done; echo ${name}-end >> counter`;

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
	const { closedQuestions, latestRun, pendingQuestion, readLedger } = await import("../../ledger");
	const { readQueuedAnswer } = await import("../../queued-answer");
	markDev3HostThread();
	setOwnHarnessEnabled(true);
	const project = { id: "project", path: join(dir, "project"), projectTrusted: true };
	const task = {
		id: "task", worktreePath: join(dir, "worktree"), foreignCode: false, projectTrusted: true,
		accountId: "contract", accountLabel: "Contract", configId: dev3ConfigId(DEV3_MODE_NEVER_ASK, model),
	};
	const data = harnessTaskDataDir(dev3Home, project, task.id);
	// Per process: what the model does on its n-th request in this phase.
	const script: Record<string, (n: number) => string | { calls: { name: string; args: unknown }[] } | null> = {
		send: (n) => (n === 1 ? { calls: [{ name: "ask_user", args: FAKE_ASK_QUESTION }] } : n === 2 ? wait("beside") : null),
		recover: (n) => (scenario === "twice" && n === 1 ? wait("again")
			: scenario === "withdrawn" && n === 1 ? { calls: [{ name: "withdraw_question", args: { reason: "The broker check settled it" } }] }
			: null),
		again: () => null,
		reopen: () => null,
	};
	const fake = startFakeOpenAI({ bashReply: async (n) => script[phase](n) });
	writeFileSync(join(dir, "agent/models.json"), fakeModelsJson(fake.baseUrl));
	writeFileSync(join(dir, "agent/auth.json"), "{}");
	const chunkPath = join(root, "harness", "pi-sdk.js");
	const agentDir = join(dir, "agent");
	let worker: InstanceType<typeof HarnessAccountWorker> | undefined;
	const gate = new RestartGate();
	const pushes: Parameters<ConversationDeps["push"]>[0][] = [];
	const deps: ConversationDeps = {
		restartGate: gate, dev3Home,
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
	const ended = () => pushes.filter((push) => push.kind === "turn-ended").length;
	const until = async (check: () => boolean) => { while (!check()) await Bun.sleep(20); };
	const timeout = setTimeout(() => { console.error(scenario, phase, gate.state(), counts(), fake.requests.length, pushes.map((p) => p.kind)); process.exit(1); }, 90_000);
	// Every user message carrying the answer, over this process's requests: the answer reaches the model once, or never.
	const answered = () => fake.requests.flatMap((req) => req.raw.map((line) => JSON.parse(line))).filter((m) => m.role === "user" && JSON.stringify(m.content).includes("Postgres")).length;
	const ledger = () => readLedger(data);
	const restartAt = async (name: string) => {
		const ready = Promise.withResolvers<void>();
		gate.requestRestart({ source: "update", async perform() { ready.resolve(); return { restarting: true }; } });
		writeFileSync(join(dir, "worktree", "release-" + name), "");
		await ready.promise;
		assert.ok(latestRun(ledger())?.planned, "the turn beside the question paused for the restart");
	};

	if (phase === "send") {
		await conversations.send(project, task, "Set up the store.");
		await until(() => ended() === 1);
		const question = pendingQuestion(ledger());
		assert.equal(question?.question, FAKE_ASK_QUESTION.question);
		await conversations.send(project, task, "Check the broker first.");
		await until(() => counts().includes("beside-start"));
		assert.deepEqual(await conversations.answer(project, task, question!.toolCallId, { option: 0 }), { answered: true, queued: true });
		assert.deepEqual(await conversations.answer(project, task, question!.toolCallId, { option: 1 }), { answered: false });
		assert.deepEqual(readQueuedAnswer(data), { toolCallId: question!.toolCallId, text: "Postgres" });
		await restartAt("beside");
		assert.equal(fake.requests.length, 2);
	} else if (phase === "recover" || phase === "again") {
		const question = pendingQuestion(ledger());
		assert.ok(question, "the question still waits after the restart");
		assert.deepEqual(readQueuedAnswer(data), { toolCallId: question.toolCallId, text: "Postgres" });
		assert.deepEqual((await conversations.conversation(project, task)).queuedAnswer, { toolCallId: question.toolCallId, text: "Postgres" });
		assert.equal(await conversations.recoverAtBoot(project, task), true);
		if (scenario === "twice" && phase === "recover") {
			// Interrupted a second time, mid-way through the resumed turn: the answer still waits, unsent.
			await until(() => counts().includes("again-start"));
			await restartAt("again");
			assert.equal(fake.requests.length, 1);
			assert.ok(readQueuedAnswer(data));
		} else if (scenario === "withdrawn") {
			await until(() => pushes.some((push) => push.kind === "answer-dropped"));
			await until(() => ended() === 1);
			await Bun.sleep(500);
			assert.equal(fake.requests.length, 2);
			assert.deepEqual(pushes.filter((push) => push.kind === "answer-dropped").map((push) => (push as { toolCallId: string; error?: string }).error), [undefined]);
			assert.deepEqual(closedQuestions(ledger()).map((closed) => [closed.toolCallId, closed.by]), [[question.toolCallId, "agent"]]);
		} else {
			await until(() => ended() === 2);
			assert.equal(fake.requests.length, 2);
			assert.equal(pendingQuestion(ledger()), null);
			assert.equal(pushes.some((push) => push.kind === "answer-dropped"), false);
		}
	} else {
		assert.equal(await conversations.recoverAtBoot(project, task), false);
		await conversations.drain(project, task, { respectHold: true });
		await Bun.sleep(500);
		assert.equal(fake.requests.length, 0);
		assert.equal(pendingQuestion(ledger()), null);
	}
	const settled = phase === "reopen" || (phase === "recover" && scenario !== "twice") || phase === "again";
	if (settled) assert.equal(readQueuedAnswer(data), null);
	assert.equal(answered(), (phase === "recover" && scenario === "once") || phase === "again" ? 1 : 0);
	const starts = ledger().filter((record) => record.type === "run-start").length;
	// Ask, the turn beside it (resumed, never restarted as a new run), and the answer's own turn when it went.
	assert.equal(starts, phase === "send" || (phase === "recover" && scenario !== "once") ? 2 : scenario === "withdrawn" ? 2 : 3);
	console.log("PASS", scenario, phase, fake.requests.length, counts());
	clearTimeout(timeout);
	fake.stop();
	if (!settled) process.exit(0);
	await worker?.terminate();
}

assert.ok(import.meta.main);
if (process.argv[2]) await host(process.argv[2], process.argv[3] as Scenario, process.argv[4]);
else {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "dev3-queued-answer-")));
	try {
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, { HOME: root, PATH: "/usr/bin:/bin", SHELL: "/bin/bash" });
		assert.ok(await buildHarnessChunk(join(root, "harness")));
		for (const scenario of Object.keys(PHASES) as Scenario[]) {
			const dir = join(root, scenario);
			for (const name of ["project", "worktree", "agent", "home/.dev3.0"]) mkdirSync(join(dir, name), { recursive: true });
			for (const phase of PHASES[scenario]) {
				const { spawn } = await import("../../../spawn");
				const proc = spawn([process.execPath, import.meta.path, root, scenario, phase], {
					cwd: dir, env: { HOME: join(dir, "home"), DEV3_HOME: join(dir, "home/.dev3.0") },
					stdout: "inherit", stderr: "inherit",
				});
				assert.equal(await proc.exited, 0, `${scenario} ${phase}`);
			}
		}
		console.log("ALL PASS");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
