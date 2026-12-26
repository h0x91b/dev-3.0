/**
 * Run on macOS/Linux with bash, from a throwaway environment (importing the backend writes under DEV3_TEST_ROOT):
 * `env -i PATH="$PATH" HOME=<dir>/home TMPDIR=<dir>/tmp DEV3_TEST_ROOT=<dir>/dev3 bun src/bun/harness/__tests__/fixtures/restart-driver.ts [scenario]`
 */
import "./exit-with-parent";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildHarnessChunk } from "../../../../../scripts/build-harness-chunk";
import { dev3ConfigId, DEV3_MODE_NEVER_ASK } from "../../../../shared/dev3-agent";
import { harnessConversationKey } from "../../../../shared/harness-chats";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import { reviewRpc } from "./review-rpc";
import type { ConversationDeps } from "../../conversation";
import { wrapReminderMessage } from "../../../../shared/agent-message-envelope";
import { buildReviewPrompt } from "../../../../shared/review";
import { RESTARTED_MESSAGE } from "../../continuation";
import { OLD_COMPACT_REQUEST } from "../../planned-restart";
import { fakeModelsJson, startFakeOpenAI } from "./fake-openai";

const crashes = (scenario: string) => scenario === "crash" || scenario === "waiting-crash" || scenario === "warmed-crash";
const prompt = "Count once for the planned restart fixture.";
const model = { provider: "fake", id: "fake-bash" };
async function host(root: string, scenario: string, phase: string) {
	const dir = join(root, scenario);
	const sending = phase === "send";
	const crash = crashes(scenario);
	const streaming = scenario === "stream" || scenario === "final";
	const final = scenario === "final";
	const stop = scenario === "stop";
	const signedOut = scenario === "signed-out";
	const changed = scenario === "changed" || signedOut;
	const resumes = !final && !stop && !changed;
	const reminder = scenario === "reminder";
	// Escape hands a pending steer over in the middle of the batch: the stopped batch is where the chat pauses.
	const escape = scenario.startsWith("held-escape");
	const steer = scenario === "steer" || reminder || escape;
	const oldCompact = scenario === "old-compact";
	// A person asked, then a draft waits in another window and somebody keeps clicking: only the restart waits for them.
	const held = scenario.startsWith("held");
	// The restart waits until each paused chat warmed its cache, and once more after it was saved.
	const warms = scenario === "warmed" || scenario === "history" || scenario === "warmed-crash";
	// The restarted app brings another pi: the chat cannot go on in place.
	const history = scenario === "history";
	const cancels = scenario === "cancel" || scenario === "held-cancel" || scenario === "held-escape-cancel";
	const staying = cancels || scenario === "failure" || scenario === "held-failure";
	const page = { busy: held || warms };
	const ran = escape ? 6 : 8;
	const barrier = Promise.withResolvers<void>();
	const deltas = new Set<string>();
	const dev3Home = join(dir, "home", ".dev3.0");
	assert.equal(process.env.HOME, join(dir, "home"));
	assert.equal(process.env.DEV3_HOME, dev3Home);
	assert.equal(process.env.TMPDIR, join(dir, "tmp"));
	assert.equal(process.env.DEV3_TEST_ROOT, join(dir, "dev3"));
	assert.equal(process.cwd(), dir);
	const { markDev3HostThread } = await import("../../lock");
	const { setOwnHarnessEnabled } = await import("../../../harness-visibility");
	const { HarnessAccountWorker, chunkPiVersion } = await import("../../account-worker");
	const { HarnessConversations } = await import("../../conversation");
	const { pooledWorkers } = await import("./pooled-workers");
	const { findHarnessSessionFile } = await import("../../transcript");
	const { LEDGER_FILE, readLedger, harnessSessionId, latestRun } = await import("../../ledger");
	markDev3HostThread();
	setOwnHarnessEnabled(true);
	const project = { id: "project", path: join(dir, "project"), projectTrusted: true };
	const task = {
		id: "task",
		worktreePath: join(dir, "worktree"), foreignCode: false, projectTrusted: true,
		accountId: "contract", accountLabel: "Contract", configId: dev3ConfigId(DEV3_MODE_NEVER_ASK, model),
		// The user agreed that this key pays; without that dev3 asks before the first message goes.
		...(signedOut ? { harnessPayment: { accountId: "contract", provider: model.provider, kind: "api" as const, at: new Date().toISOString() } } : {}),
	};
	const tasks = [task, { ...task, id: harnessConversationKey(task.id, "other") }];
	const { RestartGate } = await import("../../../restart-gate");
	const { enqueueInbox } = await import("../../inbox");
	const gate = new RestartGate({ now: Date.now, stuckMs: 60_000, untilQuiet: () => page.busy && Math.floor(Date.now() / 400) % 2 ? 100 : 0, draftsHeld: () => page.busy ? 1 : 0 });
	const data = (id: string) => harnessTaskDataDir(dev3Home, project, id);
	// Both resumed chats must run their next fresh batch under the saved bypass mode.
	const probeMode = scenario === "batch" && phase === "recover";
	const fake = startFakeOpenAI({ streamBarrier: sending && streaming ? barrier.promise : undefined, async bashReply(n) {
		if (sending && n > 2 && scenario === "crash") await barrier.promise;
		if (probeMode && n <= 2) {
			// Wait for both chats so a fast first chat cannot consume both replies.
			if (n === 2) barrier.resolve();
			await barrier.promise;
			return [`echo resumed-${n} >> counter`];
		}
		if (!sending || final || n > 2) return null;
		return [60, 550 + n * 150].map(ms => `echo start-${n}-${ms} >> counter; sleep ${ms / 1000}; ${ms > 60 ? 'for i in {1..300}; do [ -f release-' + n + ' ] && break; sleep 0.05; done;' : ''} echo end-${n}-${ms} >> counter; echo result-${n}-${ms}`);
	} });
	const models = JSON.parse(fakeModelsJson(fake.baseUrl));
	models.providers.fake.models[0].input = ["text", "image"];
	// pi warms a cache after a second here, and finds that it pays.
	if (warms && sending) for (const each of models.providers.fake.models) Object.assign(each, { promptCache: { short: 11 }, cost: { input: 1e6, output: 0, cacheRead: 1, cacheWrite: 0 } });
	// The restart comes back to an account without the provider, and another one with a key and the same model ids.
	if (signedOut && !sending) models.providers = { other: models.providers.fake };
	writeFileSync(join(dir, "agent/models.json"), JSON.stringify(models));
	writeFileSync(join(dir, "agent/auth.json"), "{}");
	const chunkPath = join(root, "harness", "pi-sdk.js");
	const agentDir = join(dir, "agent");
	// As in the app, each of the two chats has a worker of its own.
	const workers = pooledWorkers((pool) => new HarnessAccountWorker({
		pool,
		accountId: task.accountId, agentDir, chunkPath,
		quickjsWasmPath: join(root, "harness", "quickjs.wasm"),
		workerPath: resolve(import.meta.dir, "../../../workers/harness-worker.ts"),
	}));
	const ended = new Map(tasks.map(t => [t.id, Promise.withResolvers<string>()]));
	/** What a chat opened before the resume hears of the first task's run, and what its stale Tab gets. */
	const heard: { kind: string; runId: string }[] = [];
	let staleSend: Promise<unknown> | undefined;
	const deps: ConversationDeps = {
		restartGate: gate,
		dev3Home,
		harnessAccounts: async () => ({ accounts: [{ id: task.accountId, label: "Contract", signedIn: true, ...(signedOut ? { signIns: [{ provider: sending ? "fake" : "other", type: "api_key" as const }] } : {}) }], activeId: null }),
		defaultModel: () => model,
		account: async (id) => ({ id, agentDir }),
		worker: workers.place,
		push: (event) => {
			if (event.taskId === task.id && event.runId) heard.push({ kind: event.kind, runId: event.runId });
			if (!rpc && phase === "recover" && event.taskId === task.id && event.kind === "turn-started") staleSend = conversations.sendOrQueue(project, task, "tabbed in a chat that missed the resume", { later: true })
				.then((sent) => conversations.takeQueued(project, task, (sent as { queued: string }).queued).text);
			if (event.kind === "assistant-delta") deltas.add(event.taskId);
			if (event.kind === "turn-ended") ended.get(event.taskId)?.resolve(event.error ?? event.outcome);
		},
		bundledPiVersion: () => chunkPiVersion(chunkPath),
		turnStatus: async () => {}, reconcile: async () => {},
		turnContext: async ({ taskId }) => taskId === task.id ? {
			taskWatch: { call: async () => ({ ok: true as const, entries: [] }) },
		} : {},
		liveTask: async ({ taskId }) => tasks.find(t => t.id === taskId) ?? null,
	};
	const rpc = crash || scenario === "batch" ? await reviewRpc(project, task, deps) : null;
	const ids = { taskId: task.id, projectId: project.id };
	const conversations = new HarnessConversations(deps);
	/** Requests of the conversation itself, without the one-token ones that warm a cache. */
	const requests = () => fake.requests.filter(req => req.maxTokens !== 1);
	const warmed = (id: string) => {
		const stored = findHarnessSessionFile(data(id), harnessSessionId(id, readLedger(data(id))))!;
		return readFileSync(stored, "utf8").split("\n").filter(line => line.includes('"kind":"cache_warm"')).length;
	};
	const counter = join(dir, "worktree/counter");
	const counts = () => existsSync(counter) ? readFileSync(counter, "utf8").trim().split("\n") : [];
	const timeout = setTimeout(() => { console.error(phase, gate.state(), counts(), fake.requests.length); process.exit(1); }, 90_000);
	const release = (n: number) => writeFileSync(join(dir, "worktree", "release-" + n), "");
	const settle = async () => {
		for (const result of ended.values()) assert.equal(await result.promise, "settled");
	};
	if (sending) {
		const image = { mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
		writeFileSync(join(dir, "shot.png"), Buffer.from(image.data, "base64"));
		const review = buildReviewPrompt([{
			id: "local", origin: "local", author: null, comment: prompt,
			anchor: { kind: "image-region", imageId: "img", path: join(dir, "shot.png"), name: "shot.png", points: [{ n: 1, x: 0.5, y: 0.5 }], caption: null, x: 0, y: 0, w: 1, h: 1 },
		}]).trim();
		enqueueInbox(data(tasks[1].id), prompt, { user: { images: [image] } });
		await Promise.all([rpc ? rpc.sendAgentMessageNow({ ...ids, text: review }) : conversations.send(project, task, prompt), conversations.drain(project, tasks[1])]);
		if (streaming) {
			while (deltas.size !== 2) await Bun.sleep(10);
			assert.equal(counts().length, 0);
		} else {
			while (counts().length < 6) await Bun.sleep(10);
			assert.equal(counts().filter(s => s.startsWith("start-")).length, 4);
		}
		if (steer) {
			for (const t of tasks) {
				if (reminder) {
					const body = "follow-up for " + t.id;
					conversations.enqueue(project, t, wrapReminderMessage(body, "later"), {
						id: "reminder-" + t.id, origin: { kind: "agent-message", from: { kind: "reminder", label: "Own reminder" }, subject: "later", body },
					});
					assert.equal(readLedger(data(t.id)).filter(r => r.type === "steer").length, 1);
					continue;
				}
				if (t === task) assert.equal((await conversations.steer(project, t, "follow-up for " + t.id)).mode, "steered");
				else conversations.enqueueUser(project, t, "follow-up for " + t.id);
				assert.equal(readLedger(data(t.id)).filter(r => r.type === "steer").length, 1);
			}
		}
		if (scenario === "crash") {
			release(1);
			release(2);
			while (fake.requests.length < 4) await Bun.sleep(10);
			assert.equal(counts().length, 8);
			process.kill(process.pid, "SIGKILL");
		}
		const blocker = scenario === "waiting-crash" || scenario === "warmed-crash" || stop ? gate.hold("still-working") : null;
		const ready = Promise.withResolvers<void>();
		gate.requestRestart({ source: "update", async perform() {
			assert.ok(!cancels);
			assert.ok(!page.busy);
			ready.resolve();
			return { restarting: !staying };
		} });
		barrier.resolve();
		const steered = (t: typeof task) => readLedger(data(t.id)).flatMap(r => r.type === "steer" ? [r.inbox] : []);
		const interrupt = () => Promise.all(tasks.map(t => conversations.interruptForSteer(project, t, latestRun(readLedger(data(t.id)))!.start.runId, steered(t))));
		if (escape) assert.deepEqual(await interrupt(), ["interrupting", "interrupting"]);
		release(1);
		if (scenario === "cancel") {
			while (gate.working() !== 1) await Bun.sleep(10);
			assert.equal(fake.requests.length, 2);
			assert.equal(counts().length, 7);
			assert.ok(gate.cancel());
			while (fake.requests.length < 3) await Bun.sleep(10);
		}
		release(2);
		if (blocker) {
			while (gate.working() !== 1) await Bun.sleep(10);
			assert.equal(counts().length, 8);
			assert.equal(requests().length, 2);
			if (warms) while (tasks.some(t => !warmed(t.id))) await Bun.sleep(10);
			for (const t of tasks) assert.ok(!latestRun(readLedger(data(t.id)))?.planned);
			// The worker notes where the chat stands right after the warm-up's line.
			if (warms) await Bun.sleep(100);
			if (!stop) process.kill(process.pid, "SIGKILL");
			for (const t of tasks) assert.ok(conversations.abort(t.id));
			for (const result of ended.values()) assert.equal(await result.promise, "aborted");
			blocker.release();
		}
		if (held) {
			while (gate.working() !== 0) await Bun.sleep(10);
			// Longer than both rechecks of the gate (1 s): neither the draft nor the clicks thaw a parked chat.
			await Bun.sleep(3_000);
			assert.equal(gate.state().phase, "waiting");
			assert.equal(fake.requests.length, 2);
			assert.equal(counts().length, ran);
			if (escape) assert.deepEqual(await interrupt(), ["next", "next"]);
			const typed = conversations.queue(project, task, "typed while it waits");
			await Bun.sleep(300);
			assert.equal(fake.requests.length, 2);
			conversations.takeQueued(project, task, typed.id);
			if (cancels) assert.ok(gate.cancel());
			page.busy = false;
		}
		if (warms) {
			while (gate.working() !== 0) await Bun.sleep(10);
			while (tasks.some(t => !warmed(t.id))) await Bun.sleep(10);
			page.busy = false;
		}
		if (!cancels) await ready.promise;
		if (warms) {
			const saved = tasks.map(t => warmed(t.id));
			while (tasks.some((t, index) => warmed(t.id) === saved[index])) await Bun.sleep(10);
		}
		if (staying || final) await settle();
	} else {
		if (changed && !signedOut && phase === "recover") {
			const dir = data(task.id);
			const path = findHarnessSessionFile(dir, harnessSessionId(task.id, readLedger(dir)))!;
			// A line that says something, written after the chat was saved.
			writeFileSync(path, `${JSON.stringify({ type: "custom_message", id: "late", parentId: null, timestamp: new Date().toISOString(), customType: "late", content: "late", display: false })}\n`, { flag: "a" });
			tasks[1].accountId = "changed";
		}
		// The point as another build wrote it: with another pi, or while the agent's own compact waited for its run to settle.
		if ((oldCompact || history) && phase === "recover") for (const t of tasks) {
			const path = join(data(t.id), LEDGER_FILE);
			const rows = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line));
			for (const row of rows) if (row.type === "planned-restart") Object.assign(row.point, history ? { piVersion: "0.0.1" } : { compactInstructions: "keep the plan" });
			writeFileSync(path, rows.map(row => JSON.stringify(row) + "\n").join(""));
		}
		if (history && phase === "recover") for (const t of tasks) {
			// Another agent wrote while dev3 was gone.
			conversations.enqueue(project, t, "waited for " + t.id, { hold: true, origin: { kind: "agent-message", from: { kind: "agent", label: "Peer" }, subject: "waited", body: "waited for " + t.id } as never });
		}
		// A chat opened before the resume: the run neither works nor has ended, and it goes on under the same id.
		const opened = resumes && phase === "recover" && !rpc ? await conversations.conversation(project, task, { limit: 50 }) : null;
		await Promise.all(tasks.map(async t => {
			if (rpc && t === task) await rpc.drainHarnessInbox(ids, true);
			else assert.equal(await conversations.recoverAtBoot(project, t), resumes && phase === "recover");
		}));
		if (resumes && phase === "recover") await settle();
		if (opened) {
			assert.equal(opened.runningRunId, null);
			assert.ok(opened.resumingRunId);
			assert.equal(heard.find(event => event.kind === "turn-started")?.runId, opened.resumingRunId);
			assert.ok(heard.some(event => event.kind === "assistant-delta" && event.runId === opened.resumingRunId));
			assert.equal(await staleSend, "tabbed in a chat that missed the resume");
			const now = await conversations.conversation(project, task, { limit: 50 });
			assert.equal(now.runningRunId ?? now.resumingRunId ?? null, null);
			assert.equal(now.queued, 0);
		}
	}
	const { engineProcesses } = await import("../../../started-processes");
	if (process.env.DEV3_HARNESS_PROCESS !== "1") assert.equal(engineProcesses().size, 0);
	else if (fake.requests.length > 0) assert.ok(engineProcesses().size > 0);
	const resumed = scenario === "batch" && !sending;
	assert.equal(counts().length, final ? 0 : resumed ? 10 : ran);
	assert.equal(new Set(counts()).size, counts().length);
	assert.equal(requests().length, staying || probeMode ? 4 : phase === "reopen" || (!resumes && !sending) ? 0 : 2);
	const paused = sending && !staying && !final && !stop;
	for (const t of tasks) {
		const ledger = readLedger(data(t.id));
		const run = latestRun(ledger)!;
		const starts = ledger.filter(r => r.type === "run-start");
		assert.equal(starts.length, crash ? 2 : 1);
		if (t !== task || rpc) assert.ok(starts[0].inbox);
		if (t === task && rpc) {
			const { readInboxLog } = await import("../../inbox");
			assert.ok(readInboxLog(data(t.id)).get(starts[0].inbox![0])?.user);
		}
		assert.equal(ledger.filter(r => r.type === "planned-restart").length, crash || final || stop || cancels ? 0 : 1);
		if (paused) assert.ok(run.planned);
		else assert.equal(run.end?.outcome, stop ? "aborted" : changed ? "error" : "settled");
		const file = findHarnessSessionFile(data(t.id), harnessSessionId(t.id, ledger))!;
		const rows = readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line));
		assert.equal(rows.filter(r => r.message?.role === "toolResult").length, final ? 0 : resumed ? 3 : 2);
		assert.equal(rows.filter(r => r.message?.role === "user").length, (steer && (!sending || staying)) || (history && !sending) ? 2 : 1);
		const answers = rows.filter(r => r.message?.role === "assistant");
		// The turn's clock runs on through the restart: every call's stamp names one start.
		const stamps = rows.filter(r => r.customType === "dev3-meter-stamp");
		assert.ok(stamps.length >= answers.filter(r => r.message.stopReason !== "aborted").length);
		if (!resumed) assert.equal(new Set(stamps.map(r => r.data.turnAt)).size, 1);
		assert.equal(answers.length, paused || final || changed ? 1 : resumed ? 3 : 2);
		assert.equal(answers.filter(r => r.message.stopReason === "aborted").length, stop ? 1 : 0);
	}
	if ((phase === "recover" || staying) && steer) for (const t of tasks) {
		assert.equal(fake.requests.filter(req => req.raw.some(line => line.includes((reminder ? "follow-up for " + t.id + "\\n" : '"follow-up for ' + t.id + '"')))).length, 1);
	}
	if (phase === "recover" && resumes) assert.equal(fake.requests.filter(req => req.tools.includes("task_watch")).length, probeMode ? 2 : 1);
	if (phase === "recover" && resumes) assert.equal(fake.requests.filter(req => req.raw.join("").includes("image_url")).length, probeMode ? 2 : 1);
	if (phase === "recover" && history) for (const t of tasks) assert.equal(requests().filter(req => req.raw.join("").includes("waited for " + t.id + '"')).length, 1);
	if (phase === "recover") for (const req of requests()) {
		assert.equal(req.raw.filter(line => line.includes(RESTARTED_MESSAGE)).length, history ? 1 : 0);
		assert.equal(req.raw.filter(line => JSON.parse(line).role === "tool" && line.includes("result-")).length, escape ? 1 : 2);
		assert.equal(req.raw.filter(line => line.includes(prompt)).length, 1);
		assert.equal(req.raw.filter(line => line.includes("You were interrupted mid-task")).length, crash ? 1 : 0);
		assert.equal(req.raw.filter(line => JSON.parse(line).role === "user" && !line.includes("[dev3 meter]")).length, history ? 3 : steer || crash || oldCompact ? 2 : 1);
		assert.equal(req.raw.filter(line => line.includes(OLD_COMPACT_REQUEST)).length, oldCompact ? 1 : 0);
	}
	console.log("PASS", process.pid, scenario, phase, fake.requests.length, counts());
	clearTimeout(timeout);
	fake.stop();
	if (paused) process.exit(0);
	await workers.pool.stopAll("done");
}

assert.ok(import.meta.main);
if (process.argv[4]) await host(process.argv[2], process.argv[3], process.argv[4]);
else {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "dev3-planned-")));
	try {
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, { HOME: root, PATH: "/usr/bin:/bin", SHELL: "/bin/bash", TMPDIR: root, DEV3_TEST_ROOT: root });
		assert.ok(await buildHarnessChunk(join(root, "harness")));
		for (const scenario of ["stop", "changed", "signed-out", "batch", "crash", "waiting-crash", "steer", "reminder", "warmed", "warmed-crash", "history", "old-compact", "stream", "final", "cancel", "failure", "held", "held-cancel", "held-failure", "held-escape", "held-escape-cancel"].filter((each) => !process.argv[2] || each === process.argv[2])) {
			const dir = join(root, scenario);
			// The first dev3 and the updated one: `01` updates into the harness process, `10` back out of it.
			const modes = process.argv[3] ?? "01";
			for (const name of ["project", "worktree", "agent", "home/.dev3.0", "tmp", "dev3"]) mkdirSync(join(dir, name), { recursive: true });
			for (const phase of ["cancel", "failure", "held-cancel", "held-failure", "held-escape-cancel"].includes(scenario) ? ["send"] : ["send", "recover", "reopen"]) {
				const { spawn } = await import("../../../spawn");
				const proc = spawn([process.execPath, import.meta.path, root, scenario, phase], {
					cwd: dir, env: { HOME: join(dir, "home"), DEV3_HOME: join(dir, "home/.dev3.0"), TMPDIR: join(dir, "tmp"), DEV3_TEST_ROOT: join(dir, "dev3"), DEV3_HARNESS_PROCESS: modes[phase === "send" ? 0 : 1] },
					stdout: "inherit", stderr: "inherit",
				});
				const exit = await proc.exited;
				if (crashes(scenario) && phase === "send") assert.equal(proc.signalCode, "SIGKILL");
				else assert.equal(exit, 0);
			}
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
