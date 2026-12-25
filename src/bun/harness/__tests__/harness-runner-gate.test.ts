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
vi.mock("../worker-health-log", () => ({ logSessionOpened: (...facts: unknown[]) => noted.sessions.push(facts), logWorkerStarted: () => {}, workerHealthLog: () => () => {} }));
const extensionListeners = vi.hoisted(() => new Set<() => void>());
vi.mock("../../extensions", () => ({
	onExtensionsStateChanged: (listener: () => void) => {
		extensionListeners.add(listener);
		return () => extensionListeners.delete(listener);
	},
}));

import { _resetHarnessVisibility, setOwnHarnessEnabled } from "../../harness-visibility";
import {
	_harnessWorkerEntryCount,
	_resetHarnessRuntime,
	configureHarnessRuntime,
	HarnessUnavailableError,
	harnessAccountWorker,
	harnessWorkerHeapsMb,
	liveHarnessWorkerCount,
	retireHarnessAccountWorker,
	stopAllHarnessWorkers,
	stopHarnessAccountWorker,
} from "../runner";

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

	it("refuses when the runtime was never configured", () => {
		setOwnHarnessEnabled(true);
		expect(reason(() => harnessAccountWorker(account))).toBe("not-configured");
	});

	it("refuses when this build carries no pi chunk", () => {
		setOwnHarnessEnabled(true);
		configureHarnessRuntime(appRoot);
		expect(reason(() => harnessAccountWorker(account))).toBe("chunk-missing");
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

	it("logs what an opened session cost, remembers a command's output file, and knows the worker's heap", async () => {
		setOwnHarnessEnabled(true);
		configureHarnessRuntime(appRoot);
		shipChunk();
		const worker = harnessAccountWorker(account);
		expect(harnessWorkerHeapsMb()).toEqual([0]);
		await worker.runTurn({ runId: "r1", taskId: "t1", prompt: "long output" } as never);
		expect(harnessWorkerHeapsMb()).toEqual([420]);
		expect(noted.files).toEqual(["/tmp/pi-bash-0123456789abcdef.log"]);
		expect(noted.sessions).toEqual([[{ taskId: "t1", runId: "r1" }, { bytes: 77_000_000, entries: 9, openMs: 800, heapMb: 400 }]]);
	});

	it("gives each agent extension set a worker of its own, and retires or stops all of an account's", async () => {
		setOwnHarnessEnabled(true);
		configureHarnessRuntime(appRoot);
		shipChunk();
		const plain = harnessAccountWorker(account);
		const withExt = harnessAccountWorker({ ...account, extensionSet: "a@1" });
		expect(withExt).not.toBe(plain);
		expect(harnessAccountWorker({ ...account, extensionSet: "" })).toBe(plain);
		expect(harnessAccountWorker({ ...account, extensionSet: "a@1" })).toBe(withExt);
		expect(harnessAccountWorker({ ...account, extensionSet: "a@2" })).not.toBe(withExt);
		const other = harnessAccountWorker({ id: "acc-2", agentDir: "/accounts/acc-2", extensionSet: "a@1" });
		retireHarnessAccountWorker(account.id, "test");
		expect(harnessAccountWorker(account)).not.toBe(plain);
		expect(harnessAccountWorker({ id: "acc-2", agentDir: "/accounts/acc-2", extensionSet: "a@1" })).toBe(other);
		await stopHarnessAccountWorker(account.id, "test");
		expect(withExt.isAlive).toBe(false);
		expect(other.isAlive).toBe(true);
	});

	it("keeps one agent extension set per account, and retires every set when the store changes (review 2594 W2)", () => {
		setOwnHarnessEnabled(true);
		configureHarnessRuntime(appRoot);
		shipChunk();
		const plain = harnessAccountWorker(account);
		const a1 = harnessAccountWorker({ ...account, extensionSet: "a@1" });
		const other = harnessAccountWorker({ id: "acc-2", agentDir: "/accounts/acc-2", extensionSet: "a@1" });
		const a2 = harnessAccountWorker({ ...account, extensionSet: "a@2" });
		expect(a1.isAlive).toBe(false);
		expect([plain.isAlive, other.isAlive, a2.isAlive]).toEqual([true, true, true]);
		const again = harnessAccountWorker({ ...account, extensionSet: "a@1" });
		expect(again).not.toBe(a1);
		expect(a2.isAlive).toBe(false);

		expect(extensionListeners.size).toBe(1);
		for (const listener of extensionListeners) listener();
		expect([again.isAlive, other.isAlive]).toEqual([false, false]);
		// A foreign turn's worker, and any turn without extensions, keeps running.
		expect(plain.isAlive).toBe(true);
		expect(harnessAccountWorker(account)).toBe(plain);
		// Configuring again replaces the subscription instead of stacking a second.
		configureHarnessRuntime(appRoot);
		expect(extensionListeners.size).toBe(1);
	});

	it("forgets a worker that died on its own the next time any worker is asked for (review 2594 D1)", async () => {
		setOwnHarnessEnabled(true);
		configureHarnessRuntime(appRoot);
		shipChunk();
		const a1 = harnessAccountWorker({ ...account, extensionSet: "a@1" });
		const other = harnessAccountWorker({ id: "acc-2", agentDir: "/accounts/acc-2" });
		expect(_harnessWorkerEntryCount()).toBe(2);
		await a1.terminate("crashed");
		expect(_harnessWorkerEntryCount()).toBe(2);
		expect(harnessAccountWorker({ id: "acc-2", agentDir: "/accounts/acc-2" })).toBe(other);
		expect(_harnessWorkerEntryCount()).toBe(1);
	});

	it("stops every worker, and spawns a fresh one afterwards", async () => {
		setOwnHarnessEnabled(true);
		configureHarnessRuntime(appRoot);
		shipChunk();
		const first = harnessAccountWorker(account);
		expect(liveHarnessWorkerCount()).toBe(1);
		await stopAllHarnessWorkers("test");
		expect(first.isAlive).toBe(false);
		expect(liveHarnessWorkerCount()).toBe(0);
		expect(harnessAccountWorker(account)).not.toBe(first);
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

	it("gives a new turn another worker while the account's own does not respond", () => {
		setOwnHarnessEnabled(true);
		configureHarnessRuntime(appRoot);
		shipChunk();
		const silent = harnessAccountWorker(account);
		vi.spyOn(silent, "notResponding", "get").mockReturnValue(true);
		const next = harnessAccountWorker(account);
		expect(next).not.toBe(silent);
		expect(harnessAccountWorker(account)).toBe(next);
	});

	it("replaces an account's worker when its agent dir or env changes, and keeps it otherwise", () => {
		setOwnHarnessEnabled(true);
		configureHarnessRuntime(appRoot);
		shipChunk();
		const first = harnessAccountWorker({ ...account, env: { KEY: "a", OTHER: "x" } });
		expect(harnessAccountWorker({ ...account, env: { OTHER: "x", KEY: "a" } })).toBe(first);
		const rotated = harnessAccountWorker({ ...account, env: { KEY: "b", OTHER: "x" } });
		expect(rotated).not.toBe(first);
		// It had no live turn, so it stopped at once.
		expect(first.isAlive).toBe(false);
		expect(spawned.workers[1].options.env.KEY).toBe("b");
		const moved = harnessAccountWorker({ id: account.id, agentDir: "/elsewhere", env: { KEY: "b", OTHER: "x" } });
		expect(moved).not.toBe(rotated);
		expect(liveHarnessWorkerCount()).toBe(1);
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

	it("never hands out a worker that is recycling: a turn sent right after the recycle runs", async () => {
		setOwnHarnessEnabled(true);
		configureHarnessRuntime(appRoot, { maxTurns: 1 });
		shipChunk();
		const turn = (runId: string) => ({ runId, taskId: "t", cwd: "/w", sessionDir: "/s", sessionId: "s", prompt: "go", foreignCode: false, taskEnv: {} });
		const first = harnessAccountWorker(account);
		await expect(first.runTurn(turn("r1"))).resolves.toMatchObject({ outcome: "settled" });
		// No wait: the delivery loop starts the next queued turn at once.
		const next = harnessAccountWorker(account);
		expect(next).not.toBe(first);
		await expect(next.runTurn(turn("r2"))).resolves.toMatchObject({ outcome: "settled" });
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

		it("holds a worker for a chat until its turn starts", async () => {
			boot();
			const one = harnessAccountWorker({ ...account, chat: "one" });
			expect([one.load, one.liveTurnCount, one.idle]).toEqual([1, 0, false]);
			expect(harnessAccountWorker({ ...account, chat: "two" })).not.toBe(one);
			const running = one.runTurn(turn("r1", "one"));
			expect([one.load, one.liveTurnCount]).toEqual([1, 1]);
			await running;
			expect([one.load, one.idle]).toEqual([0, true]);
		});

		it("forgets a chat whose turn never starts", () => {
			vi.useFakeTimers();
			boot({ heartbeatCheckMs: 1e9 });
			const worker = harnessAccountWorker({ ...account, chat: "one" });
			vi.advanceTimersByTime(60_000);
			expect([worker.load, worker.isAlive]).toEqual([0, true]);
		});

		it("lets a chat it was picked for start after its place went to another account, and then ends", async () => {
			boot({ maxWorkers: 2 });
			const [one, two] = ["one", "two"].map((chat) => harnessAccountWorker({ ...account, chat }));
			harnessAccountWorker({ id: "acc-2", agentDir: "/accounts/acc-2", chat: "three" });
			expect(liveHarnessWorkerCount()).toBe(3);
			await expect(one.runTurn(turn("r1", "one"))).resolves.toMatchObject({ outcome: "settled" });
			await expect(two.runTurn(turn("r2", "two"))).resolves.toMatchObject({ outcome: "settled" });
			expect(liveHarnessWorkerCount()).toBe(2);
		});

		it("refuses a chat it was picked for once the account's sign-in changed", async () => {
			boot();
			const worker = harnessAccountWorker({ ...account, chat: "one" });
			retireHarnessAccountWorker(account.id, "signed out");
			await expect(worker.runTurn(turn("r1", "one"))).resolves.toMatchObject({ outcome: "interrupted", promptSent: false });
			expect(liveHarnessWorkerCount()).toBe(0);
		});

		it("ends idle workers after their idle time except the last, and none with a turn", async () => {
			boot({ idleTimeoutMs: 1_000, maxTurns: 10 });
			const workers = ["one", "two", "three"].map((chat) => harnessAccountWorker({ ...account, chat }));
			await Promise.all(workers.slice(0, 2).map((worker, i) => worker.runTurn(turn(`r${i}`, ["one", "two"][i]))));
			await new Promise((resolve) => setTimeout(resolve, 1_300));
			expect(workers.map((worker) => worker.isAlive)).toEqual([false, false, true]);
			await workers[2].runTurn(turn("r3", "three"));
			await new Promise((resolve) => setTimeout(resolve, 1_300));
			expect(workers[2].isAlive).toBe(true);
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
