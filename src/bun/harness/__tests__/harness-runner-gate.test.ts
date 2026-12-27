/**
 * While `experimentalOwnHarness` is off, no worker is spawned, so the pi chunk is never
 * imported (it is loaded only inside the worker). `harness-import-boundary.test.ts` proves
 * nothing else can load it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawned = vi.hoisted(() => ({ workers: [] as { path: string; options: { env: Record<string, string> } }[], exits: 0 }));

vi.mock("node:worker_threads", () => ({
	// Like Bun's: a turn answers on a later tick, and `exit` follows terminate() asynchronously.
	Worker: class {
		private listeners = new Map<string, ((value?: unknown) => void)[]>();
		constructor(path: string, options: { env: Record<string, string> }) {
			spawned.workers.push({ path, options });
		}
		on(event: string, listener: (value?: unknown) => void) {
			this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
		}
		private emit(event: string, value?: unknown) {
			for (const listener of this.listeners.get(event) ?? []) listener(value);
		}
		postMessage(message: { op: string; request?: { runId: string; prompt: string } }) {
			if (message.op !== "turn" || !message.request || message.request.prompt === "hang") return;
			const { runId } = message.request;
			if (message.request.prompt === "long output") {
				this.emit("message", { type: "heartbeat", at: 1, heapMb: 420 });
				this.emit("message", { type: "session-opened", runId, bytes: 77_000_000, entries: 9, openMs: 800, heapMb: 400 });
				this.emit("message", { type: "event", runId, event: { type: "tool_execution_end", result: { details: { fullOutputPath: "/tmp/pi-bash-0123456789abcdef.log" } } } });
			}
			setTimeout(() =>
				this.emit("message", {
					type: "result",
					runId,
					result: { runId, outcome: "settled", extensionErrors: [], piVersion: "1.7.0", contextMessages: 2, lastText: "", activeTools: [], durationMs: 1 },
				}),
			);
		}
		async terminate() {
			await new Promise((resolve) => setTimeout(resolve, 5));
			this.emit("exit");
			spawned.exits += 1;
			return 0;
		}
	},
}));

const noted = vi.hoisted(() => ({ files: [] as string[], sessions: [] as unknown[][] }));
vi.mock("../../leftover-sweep", () => ({ noteOutputFile: (path: string) => noted.files.push(path) }));
vi.mock("../worker-health-log", () => ({ logSessionOpened: (...facts: unknown[]) => noted.sessions.push(facts), logWorkerStarted: () => {}, logWorkerStall: () => {}, workerHealthLog: () => () => {} }));
const extensionListeners = vi.hoisted(() => new Set<() => void>());
vi.mock("../../extensions", () => ({
	onExtensionsStateChanged: (listener: () => void) => {
		extensionListeners.add(listener);
		return () => extensionListeners.delete(listener);
	},
}));

import { _resetHarnessVisibility, setOwnHarnessEnabled } from "../../harness-visibility";
import { _resetHarnessRuntime, configureHarnessRuntime, HarnessUnavailableError, harnessAccountWorker, liveHarnessWorkerCount, retireHarnessAccountWorker, stopAllHarnessWorkers } from "../runner";

const account = { id: "acc-1", agentDir: "/accounts/acc-1" };
let appRoot = "";

function shipChunk(): void {
	mkdirSync(join(appRoot, "workers"), { recursive: true });
	mkdirSync(join(appRoot, "harness"), { recursive: true });
	writeFileSync(join(appRoot, "workers", "harness-worker.js"), "");
	writeFileSync(join(appRoot, "harness", "pi-sdk.js"), "");
}

function reason(fn: () => unknown): string | undefined {
	try {
		fn();
	} catch (error) {
		return error instanceof HarnessUnavailableError ? error.reason : `unexpected: ${String(error)}`;
	}
	return undefined;
}

beforeEach(() => {
	appRoot = mkdtempSync(join(tmpdir(), "dev3-harness-runner-"));
	spawned.workers.length = 0;
	_resetHarnessVisibility();
	_resetHarnessRuntime();
});

afterEach(() => {
	rmSync(appRoot, { recursive: true, force: true });
});

describe("harnessAccountWorker", () => {
	it("spawns nothing while the setting is off, even with the chunk shipped", () => {
		configureHarnessRuntime(appRoot);
		shipChunk();
		expect(reason(() => harnessAccountWorker(account))).toBe("disabled");
		expect(spawned.workers).toHaveLength(0);
	});

	it("spawns one worker per account once on, with the account dir and the privacy flags", () => {
		setOwnHarnessEnabled(true);
		configureHarnessRuntime(appRoot);
		shipChunk();
		const first = harnessAccountWorker(account);
		expect(harnessAccountWorker(account)).toBe(first);
		harnessAccountWorker({ id: "acc-2", agentDir: "/accounts/acc-2" });
		expect(spawned.workers.map((w) => w.path)).toEqual([
			join(appRoot, "workers", "harness-worker.js"),
			join(appRoot, "workers", "harness-worker.js"),
		]);
		expect(spawned.workers[0].options.env).toMatchObject({
			PI_CODING_AGENT_DIR: "/accounts/acc-1",
			PI_OFFLINE: "1",
			PI_TELEMETRY: "0",
			PI_SKIP_VERSION_CHECK: "1",
			// jiti would run its transform cache instead of the source (review 2594 W1).
			JITI_FS_CACHE: "false",
		});
	});

	it("makes a second stop wait for the worker's exit, so stopping all of them means they exited", async () => {
		setOwnHarnessEnabled(true);
		configureHarnessRuntime(appRoot);
		shipChunk();
		const worker = harnessAccountWorker(account);
		const exitsBefore = spawned.exits;
		void worker.terminate("a recycle");
		await stopAllHarnessWorkers("dev3 is quitting");
		expect(spawned.exits).toBe(exitsBefore + 1);
	});

	it("lets a replaced worker finish its live turn, then stop", async () => {
		setOwnHarnessEnabled(true);
		configureHarnessRuntime(appRoot);
		shipChunk();
		const turn = (runId: string) => ({ runId, taskId: "t", cwd: "/w", sessionDir: "/s", sessionId: "s", prompt: "go", foreignCode: false, taskEnv: {} });
		const first = harnessAccountWorker(account);
		const live = first.runTurn(turn("r1"));
		harnessAccountWorker({ ...account, env: { KEY: "rotated" } });
		expect(first.isAlive).toBe(true);
		expect(liveHarnessWorkerCount()).toBe(2);
		// Never handed to the worker, so the prompt provably did not reach pi (review 2595 N1).
		await expect(first.runTurn(turn("r2"))).resolves.toMatchObject({
			outcome: "interrupted",
			error: "the account's settings changed",
			promptSent: false,
		});
		await expect(live).resolves.toMatchObject({ outcome: "settled" });
		expect(first.isAlive).toBe(false);
		expect(liveHarnessWorkerCount()).toBe(1);
		await stopAllHarnessWorkers("test");
	});

	describe("with several workers", () => {
		const turn = (runId: string, taskId: string) => ({ runId, taskId, cwd: "/w", sessionDir: "/s", sessionId: taskId, prompt: "go", foreignCode: false, taskEnv: {} });
		const boot = (policy: Parameters<typeof configureHarnessRuntime>[1] = {}) => {
			setOwnHarnessEnabled(true);
			configureHarnessRuntime(appRoot, policy);
			shipChunk();
		};
		afterEach(() => {
			vi.useRealTimers();
			return stopAllHarnessWorkers("test");
		});

		it("refuses a chat it was picked for once the account's sign-in changed", async () => {
			boot();
			const worker = harnessAccountWorker({ ...account, chat: "one" });
			retireHarnessAccountWorker(account.id, "signed out");
			await expect(worker.runTurn(turn("r1", "one"))).resolves.toMatchObject({ outcome: "interrupted", promptSent: false });
			expect(liveHarnessWorkerCount()).toBe(0);
		});

		it("loses only the chats of the worker that died", async () => {
			boot();
			const [one, two] = ["one", "two"].map((chat) => harnessAccountWorker({ ...account, chat }));
			const [a, b] = [one.runTurn({ ...turn("r1", "one"), prompt: "hang" }), two.runTurn(turn("r2", "two"))];
			void one.terminate("it stopped responding", "unresponsive-worker");
			expect((await Promise.all([a, b])).map((result) => result.outcome)).toEqual(["interrupted", "settled"]);
			expect(harnessAccountWorker({ ...account, chat: "one" })).toBe(two);
		});
	});
});
