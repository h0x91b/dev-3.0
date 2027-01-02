/**
 * Runs harness contract scenarios inside the vitest process: the worker code, dev3's turn and pi are the real ones,
 * the thread and the provider's socket are not. A scenario costs milliseconds this way instead of a process.
 *
 * What it cannot show is left to `harness-contract.test.ts`: Bun itself, the shipped chunk, a thread that hangs or dies.
 * Needs the `forks` pool: pi's own modules do not link inside a vm context.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { spawn as spawnChild } from "node:child_process";
import { EventEmitter } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as zlib from "node:zlib";
import { runInNewContext } from "node:vm";
import { setFlagsFromString } from "node:v8";
import { closeOpenAICodexWebSocketSessions, resetOpenAICodexWebSocketDebugStats } from "@earendil-works/pi-ai/api/openai-codex-responses";
import { beforeAll, vi } from "vitest";
import type { HarnessWorkerData } from "../../protocol";
import { clockIn } from "./test-clock";

interface Thread {
	id: number;
	env: NodeJS.ProcessEnv;
	/** Globals the worker replaced for itself, as a thread's own realm would keep them. */
	globals: Map<PropertyKey, unknown>;
	workerData: unknown;
	port: EventEmitter & { postMessage(message: unknown): void };
	timers: Set<ReturnType<typeof setInterval>>;
	/** pi's ids of the chats it opened provider sockets for. */
	sockets: Set<string>;
}

/** Seconds on a free machine; other agents' runs have made it a hundred times slower. */
export const IN_MEMORY_LIMIT_MS = 300_000;

/** Which in-memory worker the running code belongs to; none is the host. */
const thread = new AsyncLocalStorage<Thread>();
let instances = 0;
const HARNESS_WORKER = resolve(__dirname, "../../../workers/harness-worker.ts");
/** The chunk is built from this package. */
const PI_PACKAGE = resolve(__dirname, "../../../../../node_modules/@earendil-works/pi-coding-agent");

/** A `worker_threads` Worker whose module runs here, on a copy of its own. Messages are cloned both ways, as a port does. */
class MemoryWorker extends EventEmitter {
	private ended = false;
	private readonly inside: Thread;
	private readonly booted: Promise<unknown>;

	constructor(path: string | URL, options: { workerData?: unknown; env?: NodeJS.ProcessEnv } = {}) {
		super();
		const port = Object.assign(new EventEmitter(), {
			postMessage: (message: unknown) => {
				const copy = structuredClone(message);
				setImmediate(() => {
					if (!this.ended) thread.exit(() => this.emit("message", copy));
				});
			},
		});
		this.inside = { id: ++instances, env: { ...options.env }, globals: new Map(), workerData: structuredClone(options.workerData), port, timers: new Set(), sockets: new Set() };
		const clocked = basename(String(path)) === "clock-worker.ts";
		if (clocked) this.inside.globals.set("Date", class extends Date { static now = clockIn((options.workerData as HarnessWorkerData).agentDir); });
		// Only the module named here gets a copy of its own, so it has to be the worker itself.
		const source = `${pathToFileURL(clocked ? HARNESS_WORKER : String(path)).href}?thread=${this.inside.id}`;
		this.booted = thread.run(this.inside, () => import(/* @vite-ignore */ source)).catch((error) => {
			if (this.ended) return;
			this.emit("error", error);
			void this.terminate();
		});
	}

	postMessage(message: unknown): void {
		const copy = structuredClone(message);
		void this.booted.then(() => {
			if (!this.ended) thread.run(this.inside, () => this.inside.port.emit("message", copy));
		});
	}

	async terminate(): Promise<number> {
		if (this.ended) return 0;
		this.ended = true;
		for (const timer of this.inside.timers) clearInterval(timer);
		// pi keeps its sockets, and which chats gave up on them, per module: they end with the worker that had them.
		for (const session of this.inside.sockets) {
			closeOpenAICodexWebSocketSessions(session);
			resetOpenAICodexWebSocketDebugStats(session);
		}
		setImmediate(() => this.emit("exit", 0));
		return 0;
	}

	ref(): void {}
	unref(): void {}
}

interface Socket {
	data: unknown;
	send(text: string): void;
}
interface Served {
	fetch(request: Request, server: { timeout(): void; hang(): void; upgrade(request: Request, options?: { data?: unknown }): boolean }): Response | undefined | Promise<Response | undefined>;
	websocket?: { message(socket: Socket, message: string): void };
}
const servers = new Map<string, Served>();
/** Other machines the running scenario asked for: refused here, and named by `staysHere`. */
const reachedOut = new Set<string>();

/** What a socket does to a response: aborting the request cuts it short, before or during its body. `expire`: the caller's time limit passes now. */
async function answer(served: Served, request: Request, expire?: () => void): Promise<Response> {
	const { signal } = request;
	const aborted = new Promise<never>((_, reject) => {
		const stop = () => reject(signal.reason ?? new DOMException("This operation was aborted", "AbortError"));
		if (signal.aborted) stop();
		else signal.addEventListener("abort", stop, { once: true });
	});
	const response = await Promise.race([served.fetch(request, { timeout: () => {}, hang: () => expire?.(), upgrade: () => false }), aborted]);
	aborted.catch(() => {});
	if (!response) throw new TypeError("the fake sent no response");
	if (!response.body) return response;
	return new Response(response.body.pipeThrough(new TransformStream(), { signal }), { status: response.status, statusText: response.statusText, headers: response.headers });
}

/** A client socket to a `serve` with a `websocket`. A refused upgrade looks as it does in Bun: an error, then a close. */
class MemoryWebSocket extends EventTarget {
	readyState = 0;
	private served: Served | undefined;
	private readonly peer: Socket = {
		data: undefined,
		send: (text) => setImmediate(() => {
			if (this.readyState === 1) this.dispatchEvent(new MessageEvent("message", { data: text }));
		}),
	};

	constructor(url: string, options: { headers?: Record<string, string> } = {}) {
		super();
		thread.getStore()?.sockets.add(new Headers(options.headers).get("session-id") ?? "");
		const target = new URL(url);
		void this.open(target, new Request(`http://${target.host}${target.pathname}`, { headers: { ...options.headers, "x-memory-upgrade": "websocket" } }));
	}

	private async open(target: URL, request: Request): Promise<void> {
		const served = servers.get(target.host);
		if (target.hostname !== "127.0.0.1") reachedOut.add(target.host);
		let upgraded = false;
		// `upgrade` is a header no Request may carry in Node.
		const asked = new Proxy(request, { get: (real, key) => (key === "headers" ? { get: (name: string) => real.headers.get(name === "upgrade" ? "x-memory-upgrade" : name) } : Reflect.get(real, key, real)) });
		await served?.fetch(asked, { timeout: () => {}, hang: () => {}, upgrade: (_, { data } = {}) => ((this.peer.data = data), (upgraded = true)) });
		if (this.readyState !== 0) return;
		if (upgraded) {
			this.served = served;
			this.readyState = 1;
			this.dispatchEvent(new Event("open"));
			return;
		}
		this.readyState = 3;
		this.dispatchEvent(Object.assign(new Event("error"), { message: "Expected 101 status code" }));
		this.dispatchEvent(Object.assign(new Event("close"), { code: 1002, reason: "Expected 101 status code", wasClean: false }));
	}

	send(text: string): void {
		setImmediate(() => this.served?.websocket?.message(this.peer, text));
	}

	close(code = 1000, reason = ""): void {
		if (this.readyState === 3) return;
		this.readyState = 3;
		setImmediate(() => this.dispatchEvent(Object.assign(new Event("close"), { code, reason, wasClean: true })));
	}
}

/** What `command-process.ts` needs of `Bun.spawn`, on Node's own. */
function nodeSpawn([program, ...args]: string[], { cwd, env, detached, stdin, stdout, stderr }: { cwd: string; env: NodeJS.ProcessEnv; detached?: boolean; stdin?: "pipe"; stdout?: "pipe"; stderr?: "pipe" }) {
	const child = spawnChild(program, args, { cwd, env, detached, stdio: [stdin ?? "ignore", stdout ?? "ignore", stderr ?? "ignore"] });
	child.stdin?.on("error", () => {});
	return {
		pid: child.pid,
		stdin: child.stdin,
		stdout: child.stdout && Readable.toWeb(child.stdout),
		stderr: child.stderr && Readable.toWeb(child.stderr),
		get signalCode() { return child.signalCode; },
		kill: () => child.kill(),
		exited: new Promise<number>((resolve) => child.once("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)))),
	};
}

/** The parts of Bun the fixtures and the harness use, on Node. `serve` opens no socket. */
function installBun(): void {
	setFlagsFromString("--expose-gc");
	let port = 20_000;
	const hash = Object.assign((text: string) => createHash("sha256").update(text).digest().readBigUInt64LE(0), { crc32: (bytes: Uint8Array) => zlib.crc32(bytes) });
	const bun = {
		// So short a sleep is a look at some state again, which costs nothing here.
		sleep: (ms: number) => new Promise((done) => setTimeout(done, ms <= 20 ? 1 : ms)),
		serve: (served: Served) => {
			port += 1;
			const host = `127.0.0.1:${port}`;
			servers.set(host, served);
			return { port, url: new URL(`http://${host}/`), stop: () => void servers.delete(host) };
		},
		spawn: nodeSpawn,
		hash,
		zstdDecompressSync: (bytes: Uint8Array) => zlib.zstdDecompressSync(bytes),
		gc: runInNewContext("gc") as () => void,
	};
	const present = (globalThis as { Bun?: object }).Bun ?? {};
	(globalThis as { Bun?: unknown }).Bun = Object.assign(present, bun);
	const timeouts = new WeakMap<AbortSignal, () => void>();
	AbortSignal.timeout = (ms) => {
		const caller = new AbortController();
		const expire = () => caller.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
		setTimeout(expire, ms).unref();
		timeouts.set(caller.signal, expire);
		return caller.signal;
	};
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const { host, hostname } = new URL(request.url);
		const served = servers.get(host);
		if (served) return answer(served, request, init?.signal ? timeouts.get(init.signal) : undefined);
		if (hostname !== "127.0.0.1") reachedOut.add(host);
		throw new TypeError("fetch failed", { cause: Object.assign(new Error(`connect ECONNREFUSED ${host}`), { code: "ECONNREFUSED" }) });
	}) as typeof fetch;
	globalThis.WebSocket = MemoryWebSocket as unknown as typeof WebSocket;
}

/** What a thread has of its own and one process does not: its environment, the globals it replaces, its timers and its last-resort handlers. */
function installThreadState(): void {
	const host = process.env;
	Object.defineProperty(process, "env", { configurable: true, get: () => thread.getStore()?.env ?? host });
	for (const name of ["fetch", "WebSocket", "Date"] as const) {
		let shared: unknown = globalThis[name];
		Object.defineProperty(globalThis, name, {
			configurable: true,
			get: () => thread.getStore()?.globals.get(name) ?? shared,
			set: (value) => {
				const inside = thread.getStore();
				if (inside) inside.globals.set(name, value);
				else shared = value;
			},
		});
	}
	const interval = globalThis.setInterval;
	globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
		const timer = interval(...args);
		thread.getStore()?.timers.add(timer);
		return timer;
	}) as typeof setInterval;
	// One worker's handler would catch every other's errors: here they fail the test instead.
	const on = process.on.bind(process) as (event: string, listener: () => void) => NodeJS.Process;
	process.on = ((event: string, listener: () => void) => (thread.getStore() && (event === "uncaughtException" || event === "unhandledRejection") ? process : on(event, listener))) as typeof process.on;
}

function mockThreads(): void {
	vi.doMock("node:worker_threads", async (original) => {
		const real = await original<typeof import("node:worker_threads")>();
		const mocked = { ...real, Worker: MemoryWorker };
		Object.defineProperty(mocked, "parentPort", { enumerable: true, get: () => thread.getStore()?.port ?? null });
		Object.defineProperty(mocked, "threadId", { enumerable: true, get: () => thread.getStore()?.id ?? 0 });
		Object.defineProperty(mocked, "workerData", { enumerable: true, get: () => thread.getStore()?.workerData });
		return mocked;
	});
	vi.doMock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
	vi.doMock("bun:ffi", () => ({ dlopen: () => ({ symbols: {} }), FFIType: {}, suffix: "dylib" }));
	vi.doMock("bun:jsc", () => ({ heapStats: () => ({ objectTypeCounts: {} }) }));
	// Here the fixture is no program of its own: the test run it would end with is this very process.
	vi.doMock("./exit-with-parent", () => ({}));
	// They patch `child_process` for the whole process: one worker's would act on every other's.
	vi.doMock("../../worker-spawn-env", () => ({ inheritWorkerEnvInSpawns: () => {} }));
	vi.doMock("../../worker-command-watch", async (original) => ({ ...(await original<object>()), watchWorkerCommands: () => {} }));
}

/** The arguments and home of a fixture that is a process of its own elsewhere, and a module graph as new as that process's. */
function enter(name: string, args: (chunkPath: string, workDir: string) => string[]): string {
	const workDir = mkdtempSync(join(tmpdir(), `contract-${name}-`));
	const chunkPath = join(workDir, "chunk", "pi-sdk.ts");
	mkdirSync(join(workDir, "chunk"));
	writeFileSync(chunkPath, `export * from ${JSON.stringify(resolve(__dirname, "../../pi-entry.ts"))};\n`);
	copyFileSync(join(PI_PACKAGE, "package.json"), join(workDir, "chunk", "package.json"));
	const home = join(workDir, "home");
	mkdirSync(home);
	Object.assign(process.env, { HOME: home, DEV3_HOME: join(home, ".dev3.0"), DEV3_TEST_ROOT: join(workDir, "dev3") });
	process.argv = [process.argv[0], name, ...args(chunkPath, workDir)];
	if (!installed) {
		installBun();
		installThreadState();
		mockThreads();
		installed = true;
	}
	reachedOut.clear();
	vi.resetModules();
	return workDir;
}
let installed = false;

/** As a result file: what JSON drops is dropped here too. */
const asFile = (output: unknown): unknown => JSON.parse(JSON.stringify(output));

/** Fails a scenario that asked for any other machine than `refused`, or no longer asks for one of those. */
function staysHere(scenario: string, refused: string[]): void {
	const asked = [...reachedOut].sort();
	if (asked.join() !== [...refused].sort().join()) throw new Error(`scenario ${scenario} asked for ${asked.join(", ") || "no other machine"}, expected ${refused.join(", ") || "none"}`);
}

/** Runs one scenario of `contract-driver.ts` here and returns what it observed. `refused`: the real addresses it asks for, in vain. */
export async function runScenarioInMemory(scenario: string, refused: string[] = []): Promise<unknown> {
	const workDir = enter(scenario, (chunkPath, dir) => [scenario, chunkPath, dir]);
	try {
		const output = asFile(await (await import("./contract-driver")).observeScenario());
		staysHere(scenario, refused);
		return output;
	} finally {
		rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	}
}

/** Runs `scenarios` one after another before the file's tests, so that they load pi once, and hands out what each observed. */
export function scenariosInMemory<const Scenario extends string>(scenarios: readonly Scenario[]): <T>(scenario: Scenario) => T {
	const observed = new Map<Scenario, unknown>();
	for (const scenario of scenarios) beforeAll(async () => void observed.set(scenario, await runScenarioInMemory(scenario)), IN_MEMORY_LIMIT_MS);
	return <T>(scenario: Scenario) => observed.get(scenario) as T;
}

/** Runs the scenarios of `subagent-async-host.ts` that need no dead process. */
export async function runAsyncSubagentsInMemory(): Promise<unknown> {
	const workDir = enter("async-subagents", (chunkPath, dir) => [chunkPath, dir]);
	try {
		const output = asFile(await (await import("./subagent-async-host")).runPhase());
		staysHere("async-subagents", []);
		return output;
	} finally {
		rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	}
}

/** Runs the scenarios of `background-command-host.ts`. */
export async function runBackgroundCommandsInMemory(): Promise<unknown> {
	const workDir = enter("background-commands", (chunkPath, dir) => [chunkPath, dir]);
	try {
		return asFile(await (await import("./background-command-host")).runScenarios());
	} finally {
		rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	}
}
