/**
 * Starts read-only commands from a thread: on a busy machine the kernel holds `posix_spawn` itself for seconds, and on
 * the main thread that is a frozen window. See decisions/2026/12/28/start-read-commands-from-a-thread.md.
 *
 * Only for a command that changes nothing. One that was handed over is never started a second time.
 */
import { Worker } from "node:worker_threads";
import { BUILD_CHANNEL } from "../shared/build-info.generated";
import { createLogger } from "./logger";
import { registerCurrentPreparationSpawn } from "./preparation-runtime";
import { spawn, spawnOrder } from "./spawn";
import { programCrumb } from "./stall-breadcrumbs";
import { forgetStartedProcess, noteStartedProcess } from "./started-processes";

export type StartOrder = { id: number; cmd: string[]; cwd: string; env: Record<string, string | undefined>; detached?: boolean };
export type StartReport =
	| { id: number; kind: "ready" }
	| { id: number; kind: "started"; pid: number; tookMs: number }
	| { id: number; kind: "ended"; code: number; stdout: ArrayBuffer; stderr: ArrayBuffer }
	| { id: number; kind: "refused"; message: string; code?: string };

export interface ReadOptions {
	cwd?: string;
	env?: Record<string, string | undefined>;
	/** The child leads its own process group, and a kill reaches the whole group. */
	detached?: boolean;
}

/** What `runBounded` and git need of a process. Its pid can come later than the object. */
export interface ReadProcess {
	readonly pid: number | undefined;
	/** The pid, as soon as there is one; never settles when there will be none. */
	readonly started: Promise<number>;
	readonly exited: Promise<number>;
	readonly stdout: ReadableStream<Uint8Array>;
	readonly stderr: ReadableStream<Uint8Array>;
	/** Before the start it is kept, and sent when the pid is known. */
	kill(signal?: number | NodeJS.Signals): void;
	/** Set when nothing was started, or when nobody can say how it ended. */
	readonly failure?: Error;
}

/** Thread died under a command: whether and how it ran is unknown. */
export class StartLostError extends Error {
	constructor() {
		super("The thread that started this command is gone");
		this.name = "StartLostError";
	}
}

const THREADS = 2;
const BOOT_MS = 5_000;
/** The start alone, as the main thread would have waited for it. */
const HELD_MS = 250;

const log = createLogger("spawn-thread");

/** On in Canary and dev builds until it has run there for real: `DEV3_SPAWN_THREAD` says otherwise, `1` or `0`. Never on Windows, where nobody measured it. */
export function spawnThreadOn(channel: string = BUILD_CHANNEL, choice = process.env.DEV3_SPAWN_THREAD, platform: string = process.platform): boolean {
	return platform !== "win32" && (choice === "1" || (choice !== "0" && (channel === "canary" || channel === "dev")));
}

function outputStream(): { stream: ReadableStream<Uint8Array>; end: (output?: ArrayBuffer) => void } {
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({ start: (own) => void (controller = own) });
	return {
		stream,
		end: (output) => {
			try {
				if (output?.byteLength) controller.enqueue(new Uint8Array(output));
				controller.close();
			} catch {
				// Its reader gave up and cancelled.
			}
		},
	};
}

class ThreadProcess implements ReadProcess {
	pid: number | undefined;
	failure?: Error;
	private readonly start = Promise.withResolvers<number>();
	private readonly exit = Promise.withResolvers<number>();
	private readonly out = outputStream();
	private readonly err = outputStream();
	private wanted: number | NodeJS.Signals | undefined;
	private over = false;
	readonly started = this.start.promise;
	readonly exited = this.exit.promise;
	readonly stdout = this.out.stream;
	readonly stderr = this.err.stream;

	constructor(readonly cmd: string[], readonly opts: ReadOptions, readonly order: StartOrder) {
		// Attached here, so it runs in the caller's async context: that is where a task preparation is known.
		void this.started.then((pid) => {
			if (registerCurrentPreparationSpawn(pid, cmd, this.exited)?.cancelled) this.kill("SIGKILL");
		});
	}

	kill(signal: number | NodeJS.Signals = "SIGTERM"): void {
		if (this.over) return;
		if (this.pid === undefined) {
			this.wanted = signal;
			return;
		}
		try {
			process.kill(this.opts.detached ? -this.pid : this.pid, signal);
		} catch {
			// Already gone.
		}
	}

	/** True once somebody gave up on it before it began. */
	get unwanted(): boolean {
		return this.wanted !== undefined;
	}

	began(pid: number): void {
		this.pid = pid;
		noteStartedProcess(pid, null);
		if (this.wanted !== undefined) this.kill(this.wanted);
		this.start.resolve(pid);
	}

	ended(code: number, stdout?: ArrayBuffer, stderr?: ArrayBuffer): void {
		if (this.over) return;
		this.over = true;
		forgetStartedProcess(this.pid);
		this.out.end(stdout);
		this.err.end(stderr);
		this.exit.resolve(code);
	}

	failed(error: Error): void {
		if (this.over) return;
		this.failure = error;
		if (this.pid !== undefined) this.kill("SIGKILL");
		this.ended(-1);
	}
}

interface Thread {
	worker: Worker;
	ready: boolean;
	/** Handed over, with no word yet that it began. While there is one, the thread may be held by the kernel. */
	starting: ThreadProcess | null;
	running: Map<number, ThreadProcess>;
}

let workerPath: string | null = null;
let threads: Thread[] = [];
let waiting: ThreadProcess[] = [];
let broken = false;
let nextId = 0;

/** Turns the threads on for this process; without it, or when switched off, every command starts directly. */
export function configureSpawnThreads(path: string): void {
	workerPath = path;
}

function boot(): void {
	if (threads.length > 0) return;
	threads = Array.from({ length: THREADS }, () => {
		const worker = new Worker(workerPath!);
		const thread: Thread = { worker, ready: false, starting: null, running: new Map() };
		worker.unref();
		worker.on("message", (report: StartReport) => hear(thread, report));
		worker.on("error", (error) => giveUp(`thread failed: ${String(error)}`));
		worker.on("exit", (code) => giveUp(`thread exited with ${code}`));
		return thread;
	});
	setTimeout(() => {
		if (!threads.some(({ ready }) => ready)) giveUp("no thread came up in time");
	}, BOOT_MS).unref?.();
}

function hear(thread: Thread, report: StartReport): void {
	if (broken) return;
	if (report.kind === "ready") thread.ready = true;
	else {
		const proc = thread.running.get(report.id);
		if (thread.starting === proc) thread.starting = null;
		if (report.kind === "started") {
			if (report.tookMs >= HELD_MS) log.info("A held start did not hold the main thread", { program: programCrumb(proc?.cmd ?? []), heldMs: Math.round(report.tookMs) });
			proc?.began(report.pid);
		} else {
			thread.running.delete(report.id);
			if (report.kind === "ended") proc?.ended(report.code, report.stdout, report.stderr);
			else proc?.failed(Object.assign(new Error(report.message), { code: report.code }));
		}
	}
	handOver();
}

function handOver(): void {
	waiting = waiting.filter((proc) => {
		if (proc.unwanted) proc.ended(-1);
		return !proc.unwanted;
	});
	for (const thread of threads) {
		if (!thread.ready || thread.starting) continue;
		const proc = waiting.shift();
		if (!proc) return;
		thread.starting = proc;
		thread.running.set(proc.order.id, proc);
		thread.worker.postMessage(proc.order);
	}
}

/** From here on everything starts directly. What a thread already had is lost, never repeated. */
function giveUp(reason: string): void {
	if (broken) return;
	broken = true;
	log.warn("Commands start on the main thread again", { reason });
	for (const { worker, running } of threads) {
		for (const proc of running.values()) proc.failed(new StartLostError());
		void worker.terminate();
	}
	threads = [];
	for (const proc of waiting.splice(0)) startDirectly(proc);
}

function startDirectly(proc: ThreadProcess): void {
	if (proc.unwanted) return proc.ended(-1);
	try {
		const own = spawn(proc.cmd, { ...proc.opts, stdout: "pipe", stderr: "pipe" });
		proc.began(own.pid);
		const bytes = (stream: unknown) => new Response(stream as BodyInit).arrayBuffer().catch(() => undefined);
		void Promise.all([bytes(own.stdout), bytes(own.stderr), own.exited]).then(([stdout, stderr, code]) => proc.ended(code, stdout, stderr));
	} catch (error) {
		proc.failed(error as Error);
	}
}

/** Whether {@link startRead} would use a thread; when not, the caller starts the command as it always did. */
export function readsStartInThread(): boolean {
	return !broken && workerPath !== null && spawnThreadOn();
}

/** Starts a command that only reads, and collects its output. Throws like `spawn` when dev3 itself refuses it. */
export function startRead(cmd: string[], opts: ReadOptions = {}): ReadProcess {
	const { cmd: argv, cwd, env } = spawnOrder(cmd, opts);
	const proc = new ThreadProcess(cmd, opts, { id: ++nextId, cmd: argv, cwd, env, detached: opts.detached });
	waiting.push(proc);
	boot();
	handOver();
	return proc;
}
