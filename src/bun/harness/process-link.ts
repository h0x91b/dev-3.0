/**
 * The host's side of the harness process: hands out worker threads that run in it, over the link thread. A crash of the
 * process ends every one of them, and `account-worker.ts` then does what it does for a worker that died in this process.
 */
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { createLogger } from "../logger";
import { forgetEngineProcess, noteEngineProcess } from "../started-processes";
import type { FlagRef, HarnessThread, HarnessThreadOptions, HostToLink, LinkToHost, ProcessEnd } from "./process-protocol";
import type { HostToWorker, WorkerToHost } from "./protocol";
import { onFlag } from "./shared-flag";

const log = createLogger("harness-process");
/** Ended before it ran anything this often in a row: it cannot run on this machine, and the threads run in dev3 again. */
const MAX_FAILED_STARTS = 2;
/**
 * A crash names no thread, and ends the chats of all. For this long after one, each new worker gets a process of its
 * own, so a chat that crashes again as it goes on takes no other chat's one automatic try with it.
 */
const APART_MS = 10 * 60_000;

export interface HarnessProcessPaths {
	linkPath: string;
	processPath: string;
}

class RemoteThread extends EventEmitter implements HarnessThread {
	/** By run: what stops its flags from being told on. */
	private readonly flags = new Map<string, (() => void)[]>();

	constructor(private readonly id: number, private readonly send: (message: HostToLink) => void) {
		super();
		// An `error` nobody listens for throws.
		this.on("error", () => {});
	}

	postMessage(message: HostToWorker): void {
		this.send({ thread: this.id, op: "post", message: message.op === "turn" ? { ...message, request: this.named(message.request) } : message });
	}

	terminate(): void {
		this.send({ thread: this.id, op: "terminate" });
	}

	private named(request: Extract<HostToWorker, { op: "turn" }>["request"]): unknown {
		const { runId } = request;
		this.forget(runId);
		const stops: (() => void)[] = [];
		this.flags.set(runId, stops);
		const ref = (name: string, cell: Int32Array): FlagRef => {
			const flag = `${this.id}/${runId}/${name}`;
			stops.push(onFlag(cell, (value) => this.send({ op: "flag", flag, value })));
			return { flag, value: Atomics.load(cell, 0) };
		};
		const { ended, approvals } = request;
		return { ...request, ...(ended ? { ended: ref("ended", ended) } : {}), ...(approvals instanceof Int32Array ? { approvals: ref("approvals", approvals) } : {}) };
	}

	private forget(runId: string): void {
		for (const stop of this.flags.get(runId) ?? []) stop();
		this.flags.delete(runId);
	}

	hear(event: "message" | "error" | "exit", value: unknown): void {
		if (event === "message" && (value as WorkerToHost).type === "result") this.forget((value as { runId: string }).runId);
		if (event === "exit") for (const runId of [...this.flags.keys()]) this.forget(runId);
		this.emit(event, value);
	}
}

/** One link thread with its process, and the worker threads that run there. */
interface Link {
	worker: Worker;
	threads: Map<number, RemoteThread>;
	/** For one worker thread: it ends with it. */
	alone: boolean;
	pid: number;
	startedAt: number;
}

export class HarnessProcess {
	private shared: Link | null = null;
	private lastThread = 0;
	private failedStarts = 0;
	private crashedAt = -Infinity;
	private readonly links = new Set<Link>();

	constructor(private readonly paths: () => HarnessProcessPaths | null) {}

	/** False when this build or this machine cannot run it. */
	get usable(): boolean {
		const paths = this.paths();
		return this.failedStarts < MAX_FAILED_STARTS && !!paths && existsSync(paths.linkPath) && existsSync(paths.processPath);
	}

	start(path: string, options: HarnessThreadOptions): HarnessThread {
		const id = ++this.lastThread;
		const alone = performance.now() - this.crashedAt < APART_MS;
		const link = alone ? this.open(true) : (this.shared ??= this.open(false));
		const thread = new RemoteThread(id, (message) => link.worker.postMessage(message));
		link.threads.set(id, thread);
		// A process with nothing else to do ends, unless a worker is left; as with a `Worker` of its own.
		link.worker.ref();
		link.worker.postMessage({ thread: id, op: "spawn", path, options } satisfies HostToLink);
		return thread;
	}

	private open(alone: boolean): Link {
		const { linkPath, processPath } = this.paths() as HarnessProcessPaths;
		const worker = new Worker(linkPath, { name: "dev3-harness-link", workerData: { processPath } });
		const link: Link = { worker, threads: new Map(), alone, pid: 0, startedAt: 0 };
		this.links.add(link);
		let gone = false;
		worker.on("message", (batch: LinkToHost[]) => {
			try {
				for (const message of batch) this.heard(link, message);
			} finally {
				worker.postMessage({ op: "heard" } satisfies HostToLink);
			}
		});
		const died = (reason: string) => {
			if (gone) return;
			gone = true;
			this.links.delete(link);
			if (this.shared === link) this.shared = null;
			const { pid } = link;
			if (pid) forgetEngineProcess(pid);
			// One that was asked to go: its link went before it could say so.
			if (link.threads.size === 0 && alone) {
				if (pid) this.ended(link, "worker-over");
				return;
			}
			this.failedStarts += 1;
			log.error("The harness link thread stopped", { reason });
			for (const [id, thread] of [...link.threads]) {
				link.threads.delete(id);
				thread.hear("error", new Error(`the harness link stopped (${reason})`));
				thread.hear("exit", undefined);
			}
		};
		worker.on("error", (error) => died(String(error)));
		worker.on("exit", (code) => died(`exit ${code}`));
		return link;
	}

	private heard(link: Link, message: LinkToHost): void {
		if (message.type === "thread") {
			const thread = link.threads.get(message.thread);
			if (message.event === "exit") {
				link.threads.delete(message.thread);
				if (link.threads.size === 0) {
					link.worker.unref();
					if (link.alone) link.worker.postMessage({ op: "end" } satisfies HostToLink);
				}
			}
			thread?.hear(message.event, message.value);
			return;
		}
		if (message.state === "started") {
			link.pid = message.pid;
			link.startedAt = performance.now();
			noteEngineProcess(message.pid);
			log.info("Started the harness process", { pid: message.pid, alone: link.alone });
			return;
		}
		forgetEngineProcess(message.pid);
		link.pid = message.pid;
		this.ended(link, message.failed ? "start-failed" : message.why, message.reason);
		link.pid = 0;
		this.failedStarts = message.failed ? this.failedStarts + 1 : 0;
		if (this.failedStarts >= MAX_FAILED_STARTS) log.error("The harness process does not start: dev3 runs its harness itself until it restarts", { reason: message.reason });
		if (message.failed || link.threads.size === 0) return;
		this.crashedAt = performance.now();
	}

	/** One line for each end, however it came, so a day of use can be read from the log. */
	private ended(link: Link, why: ProcessEnd | "start-failed" | "app-quit" | "app-update", detail?: string): void {
		const bad = why === "crash" || why === "hung" || why === "start-failed";
		log[bad ? "warn" : "info"]("The harness process ended", { pid: link.pid, why, workers: link.threads.size, ranSec: link.startedAt ? Math.round((performance.now() - link.startedAt) / 1000) : 0, ...(bad && detail ? { detail } : {}) });
	}

	quitting(why: "app-quit" | "app-update"): void {
		for (const link of this.links) if (link.pid) this.ended(link, why);
	}
}
