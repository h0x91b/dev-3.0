/** Run with `bun src/bun/harness/__tests__/fixtures/crash-driver.ts` on macOS/Linux with curl. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildHarnessChunk } from "../../../../../scripts/build-harness-chunk";
import { dev3ConfigId, DEV3_MODE_NEVER_ASK } from "../../../../shared/dev3-agent";
import { harnessConversationKey } from "../../../../shared/harness-chats";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import { fakeModelsJson, startFakeOpenAI } from "./fake-openai";

const prompt = "Count once for the crash fixture.";
const model = { provider: "fake", id: "fake-bash" };
const scenarios = ["ambiguous", "primary", "secondary", "recheck", "second-crash"] as const;
type Scenario = typeof scenarios[number];

async function host(root: string, scenario: Scenario, phase: string) {
	const dir = join(root, scenario);
	const dev3Home = join(dir, "home", ".dev3.0");
	assert.equal(process.env.HOME, join(dir, "home"));
	assert.equal(process.env.DEV3_HOME, dev3Home);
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
		id: harnessConversationKey("task", scenario === "secondary" ? "other" : undefined),
		worktreePath: join(dir, "worktree"), foreignCode: false, projectTrusted: true,
		accountId: "contract", accountLabel: "Contract", configId: dev3ConfigId(DEV3_MODE_NEVER_ASK, model),
	};
	const data = harnessTaskDataDir(dev3Home, project, task.id);
	const chunkPath = join(root, "harness", "pi-sdk.js");
	const agentDir = join(dir, "agent");
	const worker = new HarnessAccountWorker({
		accountId: task.accountId, agentDir, chunkPath,
		quickjsWasmPath: join(root, "harness", "quickjs.wasm"),
		workerPath: resolve(import.meta.dir, "../../../workers/harness-worker.ts"),
	});
	const ended = Promise.withResolvers<string>();
	const conversations = new HarnessConversations({
		dev3Home,
		harnessAccounts: async () => ({ accounts: [{ id: task.accountId, label: "Contract", email: null, signedIn: true }], activeId: null }),
		defaultModel: () => model,
		account: async (id) => ({ id, agentDir }),
		worker: () => worker,
		push: (event) => {
			if (event.kind === "turn-ended") ended.resolve(event.error ?? event.outcome);
		},
		bundledPiVersion: () => chunkPiVersion(chunkPath),
		turnStatus: async () => {}, reconcile: async () => {},
		liveTask: async ({ taskId }) => taskId === task.id ? task : null,
	});
	try {
		if (phase === "send") {
			await conversations.send(project, task, prompt);
			assert.fail(`Turn ended before SIGKILL: ${await ended.promise}`);
		}
		const before = readLedger(data);
		const session = findHarnessSessionFile(data, harnessSessionId(task.id, before));
		assert.ok(session);
		const entries = () => readFileSync(session, "utf8").trim().split("\n").map(line => JSON.parse(line));
		const original = entries();
		if (phase === "recover") {
			assert.ok(existsSync(join(data, LOCK_FILE)));
			assert.ok(latestRun(before)?.start.checkpoint);
			assert.ok(!latestRun(before)?.end);
			assert.equal(original.filter(e => e.message?.role === "toolResult").length, scenario === "ambiguous" ? 0 : scenario === "recheck" ? 2 : 1);
		}
		const expected = phase === "recover";
		assert.equal(await conversations.recoverAtBoot(project, task), expected, `${scenario}: ${phase} should start a turn: ${expected}`);
		if (expected) assert.equal(await ended.promise, "settled");
		const rows = entries();
		if (!expected) assert.deepEqual(rows, original);
		const users = rows.filter(e => e.message?.role === "user");
		assert.equal(users.length, 1);
		const content = users[0].message.content;
		assert.equal(typeof content === "string" ? content : content[0].text, prompt);
		assert.equal(users[0].id, original.find(e => e.message?.role === "user")?.id);
		assert.equal(rows.filter(e => e.type === "custom_message" && e.customType === "dev3-crash-continuation").length, 1);
		const records = readLedger(data);
		assert.equal(records.filter(r => r.type === "run-start").length, 2);
		if (scenario === "second-crash") {
			assert.equal((await conversations.conversation(project, task)).recovery?.action, "review");
		} else {
			assert.equal(latestRun(records)?.end?.outcome, "settled");
			assert.ok(rows.some(e => e.message?.role === "assistant" && e.message.content[0]?.text === "finished without replay"));
			assert.ok(!existsSync(join(data, LOCK_FILE)));
		}
		if (scenario === "secondary") assert.equal(readLedger(harnessTaskDataDir(dev3Home, project, "task")).length, 0);
	} finally {
		await worker.terminate();
	}
}

async function prove(root: string, scenario: Scenario) {
	const { spawn } = await import("../../../spawn");
	const dir = join(root, scenario);
	const home = join(dir, "home");
	for (const name of ["project", "worktree", "agent", "home/.dev3.0"]) mkdirSync(join(dir, name), { recursive: true });
	let blocked = Promise.withResolvers<void>();
	let release = Promise.withResolvers<void>();
	// A second loopback request holds the shell inside the tool, after its append but before it can return.
	const shell = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch() {
		blocked.resolve();
		await release.promise;
		return new Response("released");
	} });
	const ambiguous = scenario === "ambiguous";
	const recheck = scenario === "recheck";
	const beforeCrash = ambiguous ? 1 : recheck ? 3 : 2;
	const fake = startFakeOpenAI({ async bashReply(n) {
		if (n === 1) return "echo ran >> counter; echo incremented" + (ambiguous ? `; exec curl -fsS --max-time 30 http://127.0.0.1:${shell.port}/` : "");
		if ((recheck && n === 2) || ((ambiguous || recheck) && n === beforeCrash + 1)) return "echo checked:$(wc -l < counter | tr -d ' ')";
		if (n === beforeCrash || (n === 3 && scenario === "second-crash")) {
			blocked.resolve();
			await release.promise;
		}
		return null;
	} });
	try {
		writeFileSync(join(dir, "agent/models.json"), fakeModelsJson(fake.baseUrl));
		writeFileSync(join(dir, "agent/auth.json"), "{}");
		for (const phase of ["send", "recover", "reopen"]) {
			const proc = spawn([process.execPath, import.meta.path, root, scenario, phase], {
				cwd: dir, env: { HOME: home, DEV3_HOME: join(home, ".dev3.0") }, stdout: "inherit", stderr: "inherit",
			});
			const timer = setTimeout(() => proc.kill("SIGKILL"), 45_000);
			try {
				if (phase === "send" || (phase === "recover" && scenario === "second-crash")) {
					await Promise.race([blocked.promise, proc.exited.then(code => assert.fail(`Host exited before barrier: ${code}`))]);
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
			assert.equal(fake.requests.length, beforeCrash + (phase === "send" ? 0 : ambiguous || recheck ? 2 : 1));
			if (phase !== "send") {
				const wire = fake.requests[beforeCrash].raw;
				assert.equal(wire.filter(line => line.includes(prompt)).length, 1);
				assert.equal(wire.filter(line => line.includes("dev3: You were interrupted mid-task.")).length, 1);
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
if (process.argv[2]) {
	await host(process.argv[2], process.argv[3] as Scenario, process.argv[4]);
} else {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "dev3-crash-")));
	try {
		// The spawn wrapper merges the parent's environment. Keep credentials, profiles and task bindings out.
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, { HOME: root, PATH: "/usr/bin:/bin", SHELL: "/bin/bash" });
		assert.ok(await buildHarnessChunk(join(root, "harness")));
		for (const scenario of scenarios) await prove(root, scenario);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
