/**
 * Run on macOS/Linux with curl, from a throwaway environment (importing the backend writes under DEV3_TEST_ROOT):
 * `env -i PATH="$PATH" HOME=<dir>/home TMPDIR=<dir>/tmp DEV3_TEST_ROOT=<dir>/dev3 bun src/bun/harness/__tests__/fixtures/crash-driver.ts [scenario]`
 */
import "./exit-with-parent";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildHarnessChunk } from "../../../../../scripts/build-harness-chunk";
import { dev3ConfigId, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK } from "../../../../shared/dev3-agent";
import { harnessConversationKey } from "../../../../shared/harness-chats";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import { reviewRpc } from "./review-rpc";
import { wrapReminderMessage } from "../../../../shared/agent-message-envelope";
import { buildReviewPrompt } from "../../../../shared/review";
import type { ConversationDeps } from "../../conversation";
import { composePrompt } from "../../prompt-pastes";
import { fakeModelsJson, startFakeOpenAI } from "./fake-openai";
import { writePng } from "./png";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const attachments = { images: [{ mimeType: "image/png", data: png }], pastes: ["pasted context"] };
const prompt = "Count once for the crash fixture.";
const model = { provider: "fake", id: "fake-bash" };
const scenarios = ["annotation", "text-review", "queued", "mixed", "peer", "steer", "review-missing", "ambiguous", "primary", "secondary", "recheck", "second-crash", "reminder-taken", "reminder-pending", "reminder-peer", "peer-steer-pending", "unsigned-steer-pending", "user-steer-pending", "stopped-pending", "worker-lost", "worker-lost-twice", "images-small", "images-large", "images-stopped", "approved", "denied", "unheard", "quits"] as const;
type Scenario = typeof scenarios[number];
const reminder = "Check the deploy log.";
/** The worker dies in a dev3 that goes on. */
const lostWorker = (scenario: Scenario) => scenario.startsWith("worker-lost");
const hasReminder = (scenario: Scenario) => scenario.startsWith("reminder");
/** A message handed over inside the first tool call, before the model can take it; `lateHost` drives these. */
const isLate = (scenario: Scenario) => scenario.endsWith("-pending") && !hasReminder(scenario) || lostWorker(scenario);
/** A peer's message and the user's own with two images in one turn; pi notes the resize of the large one. `imageHost` drives these. */
const hasImages = (scenario: Scenario) => scenario.startsWith("images-");
/** dev3 dies after the user's Run, inside the approved call, or after Don't run, inside the model's reply. `decidedHost` drives these. */
const isDecided = (scenario: Scenario) => scenario === "approved" || scenario === "denied";
/** A task's launch prompt from the queue, and dev3 dies before the model's first word. */
const isUnheard = (scenario: Scenario) => scenario === "unheard";
/** The user quits dev3 again and again in the middle of one turn, more often than a failing turn is tried. */
const QUITS = 5;
const pendingReminder = (scenario: Scenario) => scenario === "reminder-pending" || scenario === "reminder-peer";
const steered = (scenario: Scenario) => scenario === "steer" || scenario === "reminder-taken";

async function host(root: string, scenario: Scenario, phase: string) {
	const dir = join(root, scenario);
	const dev3Home = join(dir, "home", ".dev3.0");
	assert.equal(process.env.HOME, join(dir, "home"));
	assert.equal(process.env.DEV3_HOME, dev3Home);
	assert.equal(process.env.TMPDIR, join(dir, "tmp"));
	assert.equal(process.env.DEV3_TEST_ROOT, join(dir, "dev3"));
	assert.equal(process.cwd(), dir);
	const { markDev3HostThread, LOCK_FILE } = await import("../../lock");
	const { setOwnHarnessEnabled } = await import("../../../harness-visibility");
	const { HarnessAccountWorker, chunkPiVersion } = await import("../../account-worker");
	const { HarnessConversations } = await import("../../conversation");
	const { findHarnessSessionFile } = await import("../../transcript");
	const { readLedger, harnessSessionId, latestRun } = await import("../../ledger");
	markDev3HostThread();
	setOwnHarnessEnabled(true);
	const project = { id: "project", path: join(dir, "project"), projectTrusted: true };
	const task = {
		id: harnessConversationKey("task", scenario === "secondary" || scenario === "text-review" ? "other" : undefined),
		worktreePath: join(dir, "worktree"), foreignCode: false, projectTrusted: true,
		accountId: "contract", accountLabel: "Contract", configId: dev3ConfigId(isDecided(scenario) ? DEV3_MODE_ASK_CHANGES : DEV3_MODE_NEVER_ASK, model),
	};
	const review = ["annotation", "text-review", "review-missing", "second-crash", "mixed"].includes(scenario);
	const sent = review ? buildReviewPrompt([{
		id: "local", origin: "local", author: null, comment: prompt,
		anchor: scenario !== "text-review"
			? { kind: "image-region", imageId: "img", path: join(dir, "shot.png"), name: "shot.png", points: [{ n: 1, x: 0.5, y: 0.5 }], caption: null, x: 0, y: 0, w: 1, h: 1 }
			: { kind: "file-range", path: join(dir, "file.ts"), startLine: 1, endLine: 2, excerpt: "example" },
	}]).trim() : prompt;
	const data = harnessTaskDataDir(dev3Home, project, task.id);
	const chunkPath = join(root, "harness", "pi-sdk.js");
	const agentDir = join(dir, "agent");
	const newWorker = () => new HarnessAccountWorker({
		accountId: task.accountId, agentDir, chunkPath,
		quickjsWasmPath: join(root, "harness", "quickjs.wasm"),
		workerPath: resolve(import.meta.dir, "../../../workers/harness-worker.ts"),
	});
	let worker = newWorker();
	const ended = Promise.withResolvers<string>();
	const deps: ConversationDeps = {
		dev3Home,
		harnessAccounts: async () => ({ accounts: [{ id: task.accountId, label: "Contract", signedIn: true }], activeId: null }),
		defaultModel: () => model,
		account: async (id) => ({ id, agentDir }),
		worker: () => worker.isAlive ? worker : (worker = newWorker()),
		...(isDecided(scenario) ? { liveConfirmMs: 1, headSha: async () => "head" } : {}),
		push: (event) => {
			if (event.kind === "turn-ended") ended.resolve(event.error ?? event.outcome);
		},
		bundledPiVersion: () => chunkPiVersion(chunkPath),
		turnStatus: async () => {}, reconcile: async () => {},
		liveTask: async ({ taskId }) => taskId === task.id ? task : null,
	};
	const conversations = new HarnessConversations(deps);
	const ids = { projectId: project.id, taskId: task.id };
	const lateHost = async (phase: string) => {
		const starts = () => readLedger(data).filter(r => r.type === "run-start").length;
		const queued = async () => (await conversations.conversation(project, task)).queued;
		const users = () => readFileSync(findHarnessSessionFile(data, harnessSessionId(task.id, readLedger(data)))!, "utf8").trim().split("\n")
			.map(line => JSON.parse(line)).filter(e => e.message?.role === "user").map(e => JSON.stringify(e.message.content));
		const said = () => users().filter(text => text.includes(reminder)).length;
		const settled = async (runs: number) => {
			while (starts() < runs || !latestRun(readLedger(data))?.end) await Bun.sleep(10);
			assert.equal(latestRun(readLedger(data))?.end?.outcome, "settled");
		};
		const goOn = async (runs: number) => {
			await conversations.send(project, task, "go on");
			await settled(runs);
			assert.equal(said(), 1);
			assert.equal(await queued(), 0);
		};
		const total = scenario === "worker-lost-twice" ? 3 : 2;
		if (phase === "send") {
			await conversations.send(project, task, sent);
			while (!existsSync(join(dir, "worktree/counter"))) await Bun.sleep(5);
			if (scenario === "user-steer-pending") conversations.enqueueUser(project, task, reminder);
			else if (scenario === "unsigned-steer-pending") conversations.enqueue(project, task, reminder);
			else {
				const from = scenario === "peer-steer-pending" ? { kind: "task" as const, ref: "<seq:12>" } : { kind: "reminder" as const, label: "Own reminder" };
				conversations.enqueue(project, task, reminder, { origin: { kind: "agent-message", from, body: reminder } });
			}
			assert.equal(latestRun(readLedger(data))?.steers.length, 1);
			if (lostWorker(scenario)) {
				await worker.terminate();
				const twice = scenario === "worker-lost-twice";
				if (twice) {
					// Inside the resumed run's own tool call.
					while (!existsSync(join(dir, "worktree/resumed"))) await Bun.sleep(5);
					await worker.terminate();
				}
				await ended.promise;
				// The dead run never took the message; the one that goes on for it does.
				assert.equal(readLedger(data).find(r => r.type === "run-end")?.steersUndelivered?.length, 1);
				assert.equal(starts(), 2);
				assert.ok(latestRun(readLedger(data))?.start.continuation);
				if (!twice) return settled(2);
				// Longer than the first retry delay: a second loss waits for the user, never a third try.
				await Bun.sleep(4_000);
				assert.equal(starts(), 2);
				assert.equal((await conversations.conversation(project, task)).recovery?.action, "review");
				await goOn(3);
				return;
			}
			if (scenario === "stopped-pending") {
				assert.ok(conversations.abort(task.id));
				assert.equal(await ended.promise, "aborted");
			}
			process.kill(process.pid, "SIGKILL");
			await new Promise(() => {});
		}
		const stopped = scenario === "stopped-pending";
		assert.equal(await conversations.recoverAtBoot(project, task), phase === "recover" && !stopped && !lostWorker(scenario));
		if (stopped && phase === "recover") {
			await conversations.drain(project, task, { respectHold: true });
			assert.equal(starts(), 1);
			// pi may write it into the stopped conversation itself: it is in one place, never both or neither.
			assert.equal(await queued() + said(), 1);
			await goOn(2);
		}
		await settled(total);
		await conversations.drain(project, task, { respectHold: true });
		assert.equal(starts(), total);
		assert.equal(said(), 1);
		assert.equal(await queued(), 0);
	};
	const imageHost = async (phase: string) => {
		const large = scenario !== "images-small";
		const pictures = ["first.png", "second.png"].map(name => ({ mimeType: "image/png", data: readFileSync(join(dir, name)).toString("base64") }));
		const peer = { kind: "agent-message" as const, from: { kind: "task" as const, ref: "<seq:12>" }, body: "peer context" };
		const starts = () => readLedger(data).filter(r => r.type === "run-start").length;
		const userLines = () => readFileSync(findHarnessSessionFile(data, harnessSessionId(task.id, readLedger(data)))!, "utf8").split("\n").filter(line => line.includes('"role":"user"'));
		if (phase === "send") {
			conversations.enqueue(project, task, peer.body, { hold: true, origin: peer });
			conversations.queue(project, task, prompt, { images: pictures });
			// The parent kills this process inside the second model call, or, once the user stopped it, it kills itself.
			const toolDone = () => existsSync(join(dir, "worktree/counter")) && readFileSync(findHarnessSessionFile(data, harnessSessionId(task.id, readLedger(data)))!, "utf8").includes('"role":"toolResult"');
			while (scenario !== "images-stopped" || !toolDone()) await Bun.sleep(5);
			assert.ok(conversations.abort(task.id));
			assert.equal(await ended.promise, "aborted");
			process.kill(process.pid, "SIGKILL");
			await new Promise(() => {});
		}
		const before = userLines();
		const original = before[0];
		assert.equal(original.includes("[Image: original 2600x2600, displayed at 2000x2000."), large);
		const view = await conversations.conversation(project, task);
		const [shown] = view.messages.filter(m => m.role === "user");
		assert.ok(shown?.role === "user");
		assert.deepEqual(shown.parts, [peer, { kind: "text", text: prompt, images: 2 }]);
		assert.deepEqual(shown.images?.map(image => image.width), [large ? 2000 : 8, 9]);
		const read = await Promise.all([0, 1].map(index => conversations.messageImage(project, task, shown.id, index)));
		assert.equal(read[1], `data:image/png;base64,${pictures[1].data}`);
		if (large) assert.ok(String(read[0]).startsWith("data:image/") && read[0] !== read[1]);
		else assert.equal(read[0], `data:image/png;base64,${pictures[0].data}`);

		const goesOn = phase === "recover" && scenario !== "images-stopped";
		if (phase === "recover") {
			assert.equal(before.length, 1);
			assert.equal(latestRun(readLedger(data))?.start.inbox?.length, 2);
			assert.equal(view.recovery?.action, scenario === "images-stopped" ? undefined : "review");
			assert.equal(await conversations.retry(project, task, latestRun(readLedger(data))!.start.runId), false);
		}
		assert.equal(await conversations.recoverAtBoot(project, task), goesOn);
		if (!goesOn) {
			await conversations.drain(project, task, { respectHold: true });
			// Longer than the first retry delay: nothing starts by itself.
			await Bun.sleep(1_500);
			assert.equal(starts(), phase === "recover" ? 1 : 2);
			if (phase === "recover") await conversations.send(project, task, "go on");
		}
		if (phase === "recover") assert.equal(await ended.promise, "settled");
		assert.equal(starts(), 2);
		const after = userLines();
		assert.equal(after[0], original);
		assert.equal(after.length, scenario === "images-stopped" ? 2 : 1);
		assert.equal(after.filter(line => line.includes(prompt)).length, 1);
	};
	const quitHost = async (phase: string) => {
		const { recordHarnessQuit } = await import("../../run-turn");
		process.on("SIGTERM", () => {
			recordHarnessQuit();
			process.kill(process.pid, "SIGKILL");
		});
		if (phase === "send") await conversations.send(project, task, prompt);
		else assert.equal(await conversations.recoverAtBoot(project, task), phase !== "reopen");
		// The parent asks for the quit inside a model call.
		if (phase === "send" || phase === "quit") await new Promise(() => {});
		if (phase === "recover") assert.equal(await ended.promise, "settled");
		assert.equal(readLedger(data).filter(r => r.type === "run-start").length, QUITS + 1);
	};
	const decidedHost = async (phase: string) => {
		if (phase === "send" && isUnheard(scenario)) {
			conversations.enqueue(project, task, prompt);
			await new Promise(() => {});
		}
		if (phase === "send") {
			await conversations.send(project, task, prompt);
			assert.equal(await ended.promise, "settled");
			const { approval } = await conversations.conversation(project, task);
			assert.ok(approval && approval.reviewable && !approval.expired, JSON.stringify(approval));
			const binding = { parkedAt: approval.parkedAt, argsHashes: approval.calls.map(call => call.argsHash) };
			assert.deepEqual(await conversations.decide(project, task, binding, scenario === "approved"), { decided: true });
			// The parent kills this process inside the approved call or the next model call.
			await new Promise(() => {});
		}
		assert.equal(await conversations.recoverAtBoot(project, task), phase === "recover");
		if (phase === "recover") assert.equal(await ended.promise, "settled");
		assert.equal(readLedger(data).filter(r => r.type === "run-start").length, isUnheard(scenario) ? 2 : 3);
		assert.equal((await conversations.conversation(project, task)).approval, null);
	};
	const rpc = scenario === "annotation" ? await reviewRpc(project, task, deps) : null;
	try {
		if (isLate(scenario)) {
			await lateHost(phase);
			return;
		}
		if (isDecided(scenario) || isUnheard(scenario)) {
			await decidedHost(phase);
			return;
		}
		if (scenario === "quits") {
			await quitHost(phase);
			return;
		}
		if (hasImages(scenario)) {
			await imageHost(phase);
			return;
		}
		if (phase === "send") {
			if (scenario === "mixed" || scenario === "peer" || scenario === "reminder-peer") {
				conversations.enqueue(project, task, scenario === "mixed" ? "peer context" : prompt, {
					hold: scenario === "mixed", origin: { kind: "agent-message", from: { kind: "task", ref: "<seq:12>" }, body: "peer context" },
				});
			}
			if (rpc) await rpc.sendAgentMessageNow({ ...ids, text: sent });
			else if (scenario === "mixed") conversations.queue(project, task, sent);
			else if (review) conversations.enqueueUser(project, task, sent);
			else if (scenario === "queued") conversations.queue(project, task, sent, attachments);
			else if (scenario !== "peer" && scenario !== "reminder-peer") await conversations.send(project, task, sent);
			if (scenario === "steer") assert.equal((await conversations.steer(project, task, "follow up", attachments)).mode, "steered");
			// Inside the first tool call: pi takes it only at the next step.
			while (hasReminder(scenario) && !existsSync(join(dir, "worktree/counter"))) await Bun.sleep(5);
			if (hasReminder(scenario)) conversations.enqueue(project, task, wrapReminderMessage(reminder, "deploy"), {
				id: "reminder-1", origin: { kind: "agent-message", from: { kind: "reminder", label: "Own reminder" }, subject: "deploy", body: reminder },
			});
			assert.fail(`Turn ended before SIGKILL: ${await ended.promise}`);
		}
		const before = readLedger(data);
		const session = findHarnessSessionFile(data, harnessSessionId(task.id, before));
		assert.ok(session);
		const entries = () => readFileSync(session, "utf8").trim().split("\n").map(line => JSON.parse(line));
		const original = entries();
		if (phase === "recover") {
			assert.ok(existsSync(join(data, LOCK_FILE)));
			const run = latestRun(before);
			assert.ok(run?.boundary);
			if (review || scenario === "queued") assert.equal(run.start.inbox?.length, scenario === "mixed" ? 2 : 1);
			if (scenario === "annotation" || scenario === "peer") {
				const { readInboxLog } = await import("../../inbox");
				const logged = readInboxLog(data).get(run.start.inbox![0]);
				assert.equal(logged?.user, scenario === "annotation" ? true : undefined);
				assert.equal(logged?.origin?.kind, scenario === "peer" ? "agent-message" : undefined);
			}
			assert.ok(run.start.checkpoint);
			assert.ok(!latestRun(before)?.end);
			assert.equal(original.filter(e => e.message?.role === "toolResult").length, missingResult(scenario) ? 0 : scenario === "recheck" || steered(scenario) ? 2 : 1);
		}
		const again = scenario === "second-crash" && phase === "reopen";
		const expected = phase === "recover" || again;
		if (rpc) await rpc.drainHarnessInbox(ids, true);
		else assert.equal(await conversations.recoverAtBoot(project, task), expected, `${scenario}: ${phase} should start a turn: ${expected}`);
		if (expected) assert.equal(await ended.promise, "settled");
		const rows = entries();
		if (!expected) assert.deepEqual(rows, original);
		const users = rows.filter(e => e.message?.role === "user");
		// The reminder pi never took before the crash is the only new user message, and it comes once.
		const late = pendingReminder(scenario) && phase === "recover";
		assert.deepEqual(late ? users.slice(0, 1) : users, original.filter(e => e.message?.role === "user"));
		assert.equal(users.length, steered(scenario) || pendingReminder(scenario) ? 2 : 1);
		if (hasReminder(scenario)) {
			assert.equal(rows.filter(e => e.message?.role === "user" && JSON.stringify(e.message.content).includes(reminder)).length, 1);
			assert.equal((await conversations.conversation(project, task)).queued, 0);
		}
		const content = users[0].message.content;
		assert.equal(typeof content === "string" ? content : content[0].text,
			scenario === "mixed" ? "peer context\n\n" + sent : scenario === "queued" ? composePrompt(sent, attachments.pastes).prompt : sent);
		assert.equal(users[0].id, original.find(e => e.message?.role === "user")?.id);
		assert.equal(rows.filter(e => e.type === "custom_message" && e.customType === "dev3-crash-continuation").length, again ? 2 : 1);
		const records = readLedger(data);
		assert.equal(records.filter(r => r.type === "run-start").length, again ? 3 : 2);
		assert.equal(latestRun(records)?.end?.outcome, "settled");
		assert.ok(rows.some(e => e.message?.role === "assistant" && e.message.content[0]?.text === "finished without replay"));
		assert.ok(!existsSync(join(data, LOCK_FILE)));
		if (task.id !== "task") assert.equal(readLedger(harnessTaskDataDir(dev3Home, project, "task")).length, 0);
	} finally {
		await worker.terminate();
	}
}

const missingResult = (scenario: Scenario) => isLate(scenario) || scenario === "ambiguous" || scenario === "review-missing" || scenario === "approved" || pendingReminder(scenario);

async function prove(root: string, scenario: Scenario) {
	const { spawn } = await import("../../../spawn");
	const dir = join(root, scenario);
	const home = join(dir, "home");
	for (const name of ["project", "worktree", "agent", "home/.dev3.0", "tmp", "dev3"]) mkdirSync(join(dir, name), { recursive: true });
	let blocked = Promise.withResolvers<void>();
	let release = Promise.withResolvers<void>();
	// A second loopback request holds the shell inside the tool, after its append but before it can return.
	const shell = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch() {
		blocked.resolve();
		await release.promise;
		return new Response("released");
	} });
	const ambiguous = missingResult(scenario);
	const recheck = scenario === "recheck";
	const beforeCrash = ambiguous ? 1 : recheck || steered(scenario) ? 3 : 2;
	const fake = startFakeOpenAI({ async bashReply(n) {
		if (isUnheard(scenario)) {
			blocked.resolve();
			await release.promise;
			return null;
		}
		if (scenario === "quits" && n > 1) {
			if (n > QUITS + 1) return null;
			blocked.resolve();
			await release.promise;
			return null;
		}
		if (n === 1) return "echo ran >> counter; echo incremented" + (scenario === "reminder-taken" ? "; sleep 1" : "") + (ambiguous ? `; exec curl -fsS --max-time 30 http://127.0.0.1:${shell.port}/` : "");
		if (steered(scenario) && n === 2) return "echo steered";
		if (scenario === "worker-lost-twice" && n === 2) return "touch resumed; exec sleep 20";
		if (scenario === "approved") return null;
		if ((recheck && n === 2) || ((ambiguous || recheck) && n === beforeCrash + 1)) return "echo checked:$(wc -l < counter | tr -d ' ')";
		if (n === beforeCrash || (n === 3 && scenario === "second-crash")) {
			blocked.resolve();
			await release.promise;
		}
		return null;
	} });
	try {
		const models = JSON.parse(fakeModelsJson(fake.baseUrl));
		models.providers.fake.models.find((m: { id: string }) => m.id === model.id).input = ["text", "image"];
		writeFileSync(join(dir, "agent/models.json"), JSON.stringify(models));
		writeFileSync(join(dir, "shot.png"), Buffer.from(png, "base64"));
		writeFileSync(join(dir, "agent/auth.json"), "{}");
		if (hasImages(scenario)) {
			writePng(join(dir, "first.png"), scenario === "images-small" ? 8 : 2_600);
			writePng(join(dir, "second.png"), 9);
			for (const phase of ["send", "recover", "reopen"]) {
				const proc = spawn([process.execPath, import.meta.path, root, scenario, phase], {
					cwd: dir, env: { HOME: home, DEV3_HOME: join(home, ".dev3.0"), TMPDIR: join(dir, "tmp"), DEV3_TEST_ROOT: join(dir, "dev3") }, stdout: "inherit", stderr: "inherit",
				});
				const timer = setTimeout(() => proc.kill("SIGTERM"), 45_000);
				if (phase === "send" && scenario !== "images-stopped") {
					await Promise.race([blocked.promise, proc.exited.then(code => assert.fail(`Host exited before barrier: ${code}`))]);
					proc.kill("SIGKILL");
				}
				const code = await proc.exited;
				clearTimeout(timer);
				release.resolve();
				if (phase === "send") assert.equal(proc.signalCode, "SIGKILL");
				else assert.equal(code, 0, `${scenario}: ${phase} failed`);
				assert.equal(readFileSync(join(dir, "worktree/counter"), "utf8"), "ran\n");
			}
			// One model call after the crash; it holds the request, the peer's message and each image once.
			const wire = fake.requests[fake.requests.length - 1].raw;
			assert.ok(fake.requests.length <= 3);
			assert.equal(wire.filter(line => line.includes(prompt)).length, 1);
			assert.equal(wire.join("").split("peer context").length, 2);
			assert.equal(wire.join("").split('"image_url":{').length, 3);
			assert.equal(wire.join("").split(readFileSync(join(dir, "second.png")).toString("base64")).length, 2);
			assert.equal(wire.filter(line => line.includes("dev3: You were interrupted mid-task")).length, scenario === "images-stopped" ? 0 : 1);
			console.log(`PASS ${scenario}: ${fake.requests.length} model calls, one side effect, the request and both images once`);
			return;
		}
		if (scenario === "quits") {
			for (const phase of ["send", ...Array(QUITS - 1).fill("quit"), "recover", "reopen"]) {
				const proc = spawn([process.execPath, import.meta.path, root, scenario, phase], {
					cwd: dir, env: { HOME: home, DEV3_HOME: join(home, ".dev3.0"), TMPDIR: join(dir, "tmp"), DEV3_TEST_ROOT: join(dir, "dev3") }, stdout: "inherit", stderr: "inherit",
				});
				const timer = setTimeout(() => proc.kill("SIGKILL"), 45_000);
				const quits = phase === "send" || phase === "quit";
				if (quits) {
					await Promise.race([blocked.promise, proc.exited.then(code => assert.fail(`Host exited before barrier: ${code}`))]);
					proc.kill("SIGTERM");
				}
				const code = await proc.exited;
				clearTimeout(timer);
				if (quits) {
					release.resolve();
					blocked = Promise.withResolvers<void>();
					release = Promise.withResolvers<void>();
				} else assert.equal(code, 0, `${scenario}: ${phase} failed`);
				assert.equal(readFileSync(join(dir, "worktree/counter"), "utf8"), "ran\n");
			}
			assert.equal(fake.requests.length, QUITS + 2);
			assert.equal(fake.requests[fake.requests.length - 1].raw.filter(line => line.includes(prompt)).length, 1);
			console.log(`PASS ${scenario}: went on by itself after each of ${QUITS} quits, one side effect`);
			return;
		}
		if (isDecided(scenario) || isUnheard(scenario)) {
			for (const phase of ["send", "recover", "reopen"]) {
				const proc = spawn([process.execPath, import.meta.path, root, scenario, phase], {
					cwd: dir, env: { HOME: home, DEV3_HOME: join(home, ".dev3.0"), TMPDIR: join(dir, "tmp"), DEV3_TEST_ROOT: join(dir, "dev3") }, stdout: "inherit", stderr: "inherit",
				});
				const timer = setTimeout(() => proc.kill("SIGTERM"), 45_000);
				if (phase === "send") {
					await Promise.race([blocked.promise, proc.exited.then(code => assert.fail(`Host exited before barrier: ${code}`))]);
					proc.kill("SIGKILL");
				}
				const code = await proc.exited;
				clearTimeout(timer);
				release.resolve();
				if (phase !== "send") assert.equal(code, 0, `${scenario}: ${phase} failed`);
				assert.equal(existsSync(join(dir, "worktree/counter")) ? readFileSync(join(dir, "worktree/counter"), "utf8") : "", scenario === "approved" ? "ran\n" : "");
			}
			const wire = fake.requests[fake.requests.length - 1].raw.join("");
			if (isUnheard(scenario)) {
				assert.equal(fake.requests.length, 2);
				assert.equal(wire.split(prompt).length, 2);
				console.log(`PASS ${scenario}: ${fake.requests.length} model calls, the first message went on by itself, once`);
				return;
			}
			const told = scenario === "approved" ? "any of them may have run" : "did not approve the calls";
			assert.equal(wire.split(told).length, 2);
			assert.equal(wire.split(scenario === "approved" ? "I approved those calls" : "I did not approve those calls").length, 2);
			console.log(`PASS ${scenario}: ${fake.requests.length} model calls, went on by itself, the approved call ran ${scenario === "approved" ? "once" : "never"}`);
			return;
		}
		if (isLate(scenario)) {
			for (const phase of ["send", "recover", "reopen"]) {
				const proc = spawn([process.execPath, import.meta.path, root, scenario, phase], {
					cwd: dir, env: { HOME: home, DEV3_HOME: join(home, ".dev3.0"), TMPDIR: join(dir, "tmp"), DEV3_TEST_ROOT: join(dir, "dev3") }, stdout: "inherit", stderr: "inherit",
				});
				const timer = setTimeout(() => proc.kill("SIGTERM"), 45_000);
				const code = await proc.exited;
				clearTimeout(timer);
				release.resolve();
				if (phase === "send" && !lostWorker(scenario)) assert.equal(proc.signalCode, "SIGKILL");
				else assert.equal(code, 0, `${scenario}: ${phase} failed`);
				assert.equal(readFileSync(join(dir, "worktree/counter"), "utf8"), "ran\n");
			}
			// The last request holds the message once: the model never sees it twice.
			assert.equal(fake.requests[fake.requests.length - 1].raw.filter(line => line.includes(reminder)).length, 1);
			console.log(`PASS ${scenario}: ${fake.requests.length} model calls, one side effect, message delivered once`);
			return;
		}
		for (const phase of ["send", "recover", "reopen"]) {
			const proc = spawn([process.execPath, import.meta.path, root, scenario, phase], {
				cwd: dir, env: { HOME: home, DEV3_HOME: join(home, ".dev3.0"), TMPDIR: join(dir, "tmp"), DEV3_TEST_ROOT: join(dir, "dev3") }, stdout: "inherit", stderr: "inherit",
			});
			const timer = setTimeout(() => proc.kill("SIGKILL"), 45_000);
			try {
				if (phase === "send" || (phase === "recover" && scenario === "second-crash")) {
					await Promise.race([blocked.promise, proc.exited.then(code => assert.fail(`Host exited before barrier: ${code}`))]);
					// Handed to the run before it dies: the ledger says so.
					const ledger = join(harnessTaskDataDir(join(home, ".dev3.0"), { path: join(dir, "project") }, "task"), "runs.jsonl");
					while (phase === "send" && hasReminder(scenario) && !readFileSync(ledger, "utf8").includes('"type":"steer"')) await Bun.sleep(10);
					proc.kill("SIGKILL");
					await proc.exited;
					assert.equal(proc.signalCode, "SIGKILL");
					release.resolve();
					blocked = Promise.withResolvers<void>();
					release = Promise.withResolvers<void>();
				} else assert.equal(await proc.exited, 0, `${scenario}: ${phase} failed`);
			} finally {
				clearTimeout(timer);
			}
			assert.equal(readFileSync(join(dir, "worktree/counter"), "utf8"), "ran\n");
			assert.equal(fake.requests.length, beforeCrash + (phase === "send" ? 0 : ambiguous || recheck || (scenario === "second-crash" && phase === "reopen") ? 2 : 1));
			if (phase !== "send") {
				const wire = fake.requests[beforeCrash].raw;
				assert.equal(wire.filter(line => line.includes(prompt)).length, 1);
				assert.equal(wire.filter(line => line.includes("dev3: You were interrupted mid-task")).length, 1);
				if (scenario === "queued" || scenario === "steer") {
					assert.equal(wire.join("").split(png).length, 2);
					assert.equal(wire.join("").split("pasted context").length, 2);
				}
				if (scenario === "annotation") {
					assert.equal(wire.join("").split(join(dir, "shot.png")).length, 2);
					assert.equal(wire.join("").split(JSON.stringify('id="local"').slice(1, -1)).length, 2);
				}
				if (scenario === "mixed") assert.equal(wire.join("").split("peer context").length, 2);
				if (hasReminder(scenario)) {
					const last = fake.requests[fake.requests.length - 1].raw;
					assert.equal(last.filter(line => line.includes(reminder)).length, 1);
				}
				if (ambiguous) assert.ok(wire.some(line => line.includes("No result provided")));
				if (ambiguous || recheck) {
					const checks = fake.requests[beforeCrash + 1].raw.filter(line => JSON.parse(line).role === "tool" && line.includes("checked:1"));
					assert.equal(checks.length, recheck ? 2 : 1);
				}
			}
			if (!ambiguous) assert.ok(fake.requests[fake.requests.length - 1].raw.some(line => JSON.parse(line).role === "tool" && line.includes("incremented")));
		}
		console.log(`PASS ${scenario}: ${fake.requests.length} model calls, one side effect, no replay on either boot`);
	} finally {
		release.resolve();
		shell.stop(true);
		fake.stop();
	}
}

assert.ok(import.meta.main, "Run this fixture as a separate process");
const only = process.argv.slice(2).filter((each) => (scenarios as readonly string[]).includes(each));
if (process.argv[4]) {
	await host(process.argv[2], process.argv[3] as Scenario, process.argv[4]);
} else {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "dev3-crash-")));
	try {
		// The spawn wrapper merges the parent's environment. Keep credentials, profiles and task bindings out.
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, { HOME: root, PATH: "/usr/bin:/bin", SHELL: "/bin/bash", TMPDIR: root, DEV3_TEST_ROOT: root });
		assert.ok(await buildHarnessChunk(join(root, "harness")));
		for (const scenario of only.length ? scenarios.filter((each) => only.includes(each)) : scenarios) await prove(root, scenario);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
