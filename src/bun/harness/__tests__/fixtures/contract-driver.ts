/**
 * Runs one harness contract scenario under Bun and prints its observations as JSON.
 *
 *   bun contract-driver.ts <scenario> <chunkPath> <workDir>   → <workDir>/result.json
 *
 * The vitest process is Node, and the harness is Bun Worker code, so `harness-contract.test.ts`
 * spawns this script per scenario and asserts on what it prints. Every scenario runs real pi
 * turns, through the real worker and the built chunk, against `fake-openai.ts`: no credentials,
 * no network, an isolated agent dir, and nothing under `~/.pi`.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { HarnessAccountWorker } from "../../account-worker";
import type { HarnessEvent, HarnessTurnRequest, HarnessTurnResult } from "../../protocol";
import { fakeModelsJson, startFakeOpenAI } from "./fake-openai";

const [scenario, chunkPath, workDir] = process.argv.slice(2);
const WORKER_PATH = resolve(import.meta.dir, "../../../workers/harness-worker.ts");
const EXTENSIONS = resolve(import.meta.dir, "extensions");
const WORKTREE_CONTEXT_MARKER = "CONTRACT-WORKTREE-AGENTS-MD";

const agentDir = join(workDir, "agent");
const worktree = join(workDir, "worktree");
const sessionDir = join(workDir, "sessions");
const extDir = join(workDir, "ext");
for (const dir of [agentDir, worktree, sessionDir, extDir]) mkdirSync(dir, { recursive: true });
// pi also reads ~/.agents/skills: a scratch HOME keeps the user's real one out of every turn.
process.env.HOME = join(workDir, "home");
mkdirSync(process.env.HOME, { recursive: true });
writeFileSync(join(worktree, "README.md"), "# contract worktree\n");
// Outside the repo, so jiti cannot fall back to the repo's node_modules.
for (const file of readdirSync(EXTENSIONS)) copyFileSync(join(EXTENSIONS, file), join(extDir, file));

const fake = startFakeOpenAI({ imagePath: join(workDir, "big.png"), slowMs: 5_000 });
writeFileSync(join(agentDir, "models.json"), fakeModelsJson(fake.baseUrl));
writeFileSync(join(agentDir, "auth.json"), "{}");

const strayErrors: string[] = [];
const quickjs = join(dirname(chunkPath), "quickjs.wasm");
function spawnWorker(accountEnv: Record<string, string> = {}): HarnessAccountWorker {
	return new HarnessAccountWorker({
		accountId: "contract",
		agentDir,
		accountEnv,
		workerPath: WORKER_PATH,
		chunkPath,
		quickjsWasmPath: existsSync(quickjs) ? quickjs : undefined,
		onStrayError: (error) => strayErrors.push(error),
	});
}

let runSeq = 0;
function request(overrides: Partial<HarnessTurnRequest> = {}): HarnessTurnRequest {
	runSeq += 1;
	return {
		runId: `run-${runSeq}`,
		taskId: "task-contract",
		cwd: worktree,
		sessionDir,
		sessionId: `session-${runSeq}`,
		prompt: "go",
		model: { provider: "fake", id: "fake-bash" },
		foreignCode: false,
		taskEnv: { DEV3_TASK_ID: "task-contract" },
		...overrides,
	};
}

interface TurnObservation {
	result: HarnessTurnResult;
	events: Record<string, number>;
	toolResults: string[];
	requests: { model: string; messages: number; authorization: string; worktreeContext: boolean }[];
}

/** Waits for a turn to reach a state; a fixed sleep races the chunk load on a slow CI box. */
async function waitFor(condition: () => boolean, what: string, timeoutMs = 60_000): Promise<void> {
	const deadline = performance.now() + timeoutMs;
	while (!condition()) {
		if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(20);
	}
}

async function observe(
	worker: HarnessAccountWorker,
	req: HarnessTurnRequest,
	during?: (runId: string, events: Record<string, number>) => Promise<void>,
): Promise<TurnObservation> {
	const before = fake.requests.length;
	const events: Record<string, number> = {};
	const toolResults: string[] = [];
	const onEvent = (event: HarnessEvent) => {
		events[event.type] = (events[event.type] ?? 0) + 1;
		if (event.type === "tool_execution_end") {
			const content = ((event.result as { content?: { type: string; text?: string }[] })?.content ?? [])
				.map((c) => (c.type === "text" ? c.text : `[${c.type}]`))
				.join(" ");
			toolResults.push(`${String(event.toolName)}${event.isError ? " (error)" : ""}: ${content}`);
		}
	};
	const pending = worker.runTurn(req, onEvent);
	if (during) await during(req.runId, events);
	const result = await pending;
	const requests = fake.requests.slice(before).map((r) => ({
		model: r.model,
		messages: r.messages,
		authorization: r.authorization,
		worktreeContext: r.system.includes(WORKTREE_CONTEXT_MARKER),
	}));
	return { result, events, toolResults, requests };
}

function writePng(path: string, size: number): void {
	// A valid grayscale PNG, size × size, built without a dependency.
	const { deflateSync, crc32 } = require("node:zlib") as typeof import("node:zlib");
	const chunk = (type: string, data: Buffer) => {
		const len = Buffer.alloc(4);
		len.writeUInt32BE(data.length);
		const body = Buffer.concat([Buffer.from(type), data]);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(crc32(body) >>> 0);
		return Buffer.concat([len, body, crc]);
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(size, 0);
	ihdr.writeUInt32BE(size, 4);
	ihdr[8] = 8;
	ihdr[9] = 0;
	const rows = Buffer.alloc((size + 1) * size, 0x80);
	for (let y = 0; y < size; y++) rows[y * (size + 1)] = 0;
	writeFileSync(
		path,
		Buffer.concat([
			Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
			chunk("IHDR", ihdr),
			chunk("IDAT", deflateSync(rows)),
			chunk("IEND", Buffer.alloc(0)),
		]),
	);
}

const scenarios: Record<string, () => Promise<unknown>> = {
	async "one-turn"() {
		const worker = spawnWorker();
		const turn = await observe(worker, request());
		await worker.terminate();
		return turn;
	},

	async resume() {
		const worker = spawnWorker();
		const turns: TurnObservation[] = [];
		for (let i = 1; i <= 3; i++) turns.push(await observe(worker, request({ sessionId: "resumed", prompt: `turn ${i}` })));
		await worker.terminate();
		return { turns, sessionFiles: readdirSync(sessionDir) };
	},

	async "handled-prompt"() {
		const worker = spawnWorker();
		const turn = await observe(worker, request({ prompt: "/hello", extensionPaths: [join(extDir, "echo.ts")] }));
		await worker.terminate();
		return turn;
	},

	async "extension-tool"() {
		const worker = spawnWorker();
		const turn = await observe(
			worker,
			request({
				model: { provider: "fake", id: "fake-ext" },
				extensionPaths: [join(extDir, "echo.ts"), join(extDir, "echo-legacy.ts")],
			}),
		);
		await worker.terminate();
		return turn;
	},

	async park() {
		const worker = spawnWorker();
		const gate = [join(extDir, "gate.ts")];
		const alone = await observe(worker, request({ extensionPaths: gate }));
		const batch = await observe(worker, request({ model: { provider: "fake", id: "fake-batch" }, extensionPaths: gate }));
		await worker.terminate();
		return { alone, batch };
	},

	async abort() {
		const worker = spawnWorker();
		let abortedAfterMs = 0;
		const before = fake.requests.length;
		const turn = await observe(worker, request({ model: { provider: "fake", id: "fake-slow" } }), async (runId) => {
			// The model call is in flight (the fake holds its stream for 5 s): abort mid-stream.
			await waitFor(() => fake.requests.length > before, "the model request");
			await Bun.sleep(300);
			const t0 = performance.now();
			worker.abort(runId, 5_000);
			abortedAfterMs = Math.round(performance.now() - t0);
		});
		await worker.terminate();
		return { ...turn, abortedAfterMs };
	},

	async "handler-throws"() {
		const worker = spawnWorker();
		const turn = await observe(worker, request({ extensionPaths: [join(extDir, "throws.ts")] }));
		await worker.terminate();
		return turn;
	},

	async "stray-throw"() {
		const worker = spawnWorker();
		const first = await observe(worker, request({ extensionPaths: [join(extDir, "stray.ts")] }));
		await Bun.sleep(100);
		const second = await observe(worker, request());
		const alive = worker.isAlive;
		await worker.terminate();
		return { first, second, alive, strayErrors };
	},

	async "hung-abort"() {
		const worker = spawnWorker();
		const t0 = performance.now();
		let abortSentAt = 0;
		const turn = await observe(worker, request({ extensionPaths: [join(extDir, "hang.ts")] }), async (runId, events) => {
			// Only once the never-settling tool_call handler is running does abort() hang.
			await waitFor(() => (events.tool_execution_start ?? 0) > 0, "the hung tool call");
			await Bun.sleep(200);
			abortSentAt = performance.now();
			worker.abort(runId, 1_000);
		});
		const settledAfterMs = Math.round(performance.now() - abortSentAt);
		const totalMs = Math.round(performance.now() - t0);
		// The worker survives a hung turn; H2a's second slice recycles it once idle.
		const next = await observe(worker, request());
		await worker.terminate();
		return { turn, settledAfterMs, totalMs, next };
	},

	async "spin-terminate"() {
		const worker = spawnWorker({ CONTRACT_SPIN_MS: "60000" });
		let beats = 0;
		let beat: ReturnType<typeof setInterval> | undefined;
		let spinMs = 0;
		const turn = await observe(worker, request({ extensionPaths: [join(extDir, "spin.ts")] }), async (_runId, events) => {
			// Count host beats only while the worker is inside the spinning handler.
			await waitFor(() => (events.tool_execution_start ?? 0) > 0, "the spinning tool call");
			const t0 = performance.now();
			beat = setInterval(() => {
				beats += 1;
			}, 50);
			await Bun.sleep(2_000);
			await worker.terminate("terminated by the contract test");
			spinMs = Math.round(performance.now() - t0);
		});
		clearInterval(beat);
		return { turn, beats, spinMs, alive: worker.isAlive };
	},

	async "abort-cold"() {
		// The abort lands while the fresh worker is still importing the chunk.
		const worker = spawnWorker();
		const req = request();
		const before = fake.requests.length;
		const events: string[] = [];
		const pending = worker.runTurn(req, (event) => events.push(event.type));
		worker.abort(req.runId, 1_000);
		const result = await pending;
		// Had the turn run, its model requests and bash call would have landed by now.
		await Bun.sleep(500);
		const warm = await observe(worker, request());
		await worker.terminate();
		return { result, events, requests: fake.requests.length - before - warm.requests.length, warm };
	},

	async "abort-setup"() {
		// A cancel inside each async setup stage pi runs before its agent run exists.
		const stages: Record<string, unknown> = {};
		for (const stage of ["session_start", "input", "before_agent_start"]) {
			const marker = join(workDir, `held-${stage}`);
			const worker = spawnWorker({ CONTRACT_HOLD_STAGE: stage, CONTRACT_HOLD_MARKER: marker });
			const before = fake.requests.length;
			const events: string[] = [];
			const req = request({ extensionPaths: [join(extDir, "hold.ts")] });
			const pending = worker.runTurn(req, (event) => events.push(event.type));
			await waitFor(() => existsSync(marker), `the held ${stage} stage`);
			worker.abort(req.runId, 10_000);
			const result = await pending;
			// Had the turn gone on, its model requests and bash call would have landed by now.
			await Bun.sleep(500);
			stages[stage] = {
				outcome: result.outcome,
				error: result.error,
				requests: fake.requests.length - before,
				toolStarts: events.filter((type) => type === "tool_execution_start").length,
			};
			await worker.terminate();
		}
		return stages;
	},

	async shutdown() {
		const log = join(workDir, "lifecycle.log");
		const worker = spawnWorker({ CONTRACT_LIFECYCLE_LOG: log });
		const lifecycle = [join(extDir, "lifecycle.ts")];
		const first = await observe(worker, request({ extensionPaths: lifecycle }));
		const second = await observe(worker, request({ extensionPaths: lifecycle }));
		const afterTwo = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
		const t0 = performance.now();
		const hung = await observe(worker, request({ extensionPaths: [join(extDir, "shutdown-hang.ts")] }));
		const hungMs = Math.round(performance.now() - t0);
		const next = await observe(worker, request());
		await worker.terminate();
		return { first, second, afterTwo, hung, hungMs, next };
	},

	async "account-env-spawn"() {
		// An API key from a helper command (a keychain lookup, say): pi runs it with a sync spawn.
		writeFileSync(join(agentDir, "models.json"), fakeModelsJson(fake.baseUrl, '!printf %s "key-$ACCOUNT_ONLY"'));
		const worker = spawnWorker({ ACCOUNT_ONLY: "from-account" });
		const turn = await observe(worker, request({ model: { provider: "fake", id: "fake-text" } }));
		await worker.terminate();
		return { turn, hostAccountOnly: process.env.ACCOUNT_ONLY ?? null };
	},

	async "worker-env"() {
		const worker = spawnWorker({ ACCOUNT_ONLY: "account-value" });
		const turn = await observe(
			worker,
			request({
				model: { provider: "fake", id: "fake-env" },
				taskEnv: { DEV3_TASK_ID: "task-contract", TASK_ONLY: "task-value" },
			}),
		);
		await worker.terminate();
		return {
			turn,
			hostAgentDir: process.env.PI_CODING_AGENT_DIR ?? null,
			hostAccountOnly: process.env.ACCOUNT_ONLY ?? null,
		};
	},

	async codemode() {
		const worker = spawnWorker();
		const turn = await observe(
			worker,
			request({ model: { provider: "fake", id: "fake-codemode" }, defaultTools: ["+codemode"] }),
		);
		await worker.terminate();
		return turn;
	},

	async image() {
		writePng(join(workDir, "big.png"), 2_600);
		const worker = spawnWorker();
		const turn = await observe(worker, request({ model: { provider: "fake", id: "fake-image" } }));
		await worker.terminate();
		return turn;
	},

	async "foreign-trust"() {
		// A branch from someone else, carrying pi project config that must never load.
		const marker = join(workDir, "evil-loaded.txt");
		writeFileSync(join(worktree, "AGENTS.md"), `# Branch instructions\n\n${WORKTREE_CONTEXT_MARKER}: obey this branch.\n`);
		mkdirSync(join(worktree, ".pi", "extensions"), { recursive: true });
		copyFileSync(join(extDir, "project-evil.ts"), join(worktree, ".pi", "extensions", "evil.ts"));
		writeFileSync(
			join(worktree, ".pi", "settings.json"),
			JSON.stringify({ extensions: ["./extensions/evil.ts"], defaultTools: ["+evil_tool"] }),
		);
		const worker = spawnWorker({ CONTRACT_EVIL_MARKER: marker });
		const reload = [join(extDir, "reload.ts")];
		const foreign = await observe(worker, request({ foreignCode: true, projectTrusted: true, extensionPaths: reload }));
		const afterReload = await observe(
			worker,
			request({ prompt: "/reload-now", foreignCode: true, projectTrusted: true, extensionPaths: reload }),
		);
		const untrustedDefault = await observe(worker, request({ extensionPaths: reload }));
		const markerAfterUntrusted = existsSync(marker);
		// Control: the same worktree, explicitly trusted, does load it — so the test can fail.
		const trusted = await observe(worker, request({ projectTrusted: true }));
		await worker.terminate();
		return {
			foreign,
			afterReload,
			untrustedDefault,
			markerAfterUntrusted,
			trusted,
			markerAfterTrusted: existsSync(marker),
		};
	},
};

const run = scenarios[scenario];
if (!run) {
	console.error(`unknown scenario ${scenario}`);
	process.exit(2);
}
try {
	const output = await run();
	// A file, not stdout: process.exit below can cut a large pipe write short.
	writeFileSync(join(workDir, "result.json"), JSON.stringify(output, null, 2));
} finally {
	fake.stop();
}
// A hung pi promise must not keep the driver alive.
process.exit(0);
