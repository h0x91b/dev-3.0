/**
 * The host's side of the harness process: hands out worker threads that run in it, over the link thread. A crash of the
 * process ends every one of them, and `account-worker.ts` then does what it does for a worker that died in this process.
 */
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { createLogger } from "../logger";
import { forgetEngineProcess, noteEngineProcess } from "../started-processes";
import type { FlagRef, HarnessThread, HarnessThreadOptions, HostToLink, LinkToHost } from "./process-protocol";
import type { HostToWorker, WorkerToHost } from "./protocol";
import { onFlag } from "./shared-flag";

const log = createLogger("harness-process");
/** Ended before it ran anything this often in a row: it cannot run on this machine, and the threads run in dev3 again. */
const MAX_FAILED_STARTS = 2;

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

export class HarnessProcess {
	private link: Worker | null = null;
	private readonly threads = new Map<number, RemoteThread>();
	private lastThread = 0;
	private failedStarts = 0;

	constructor(private readonly paths: () => HarnessProcessPaths | null) {}

	/** False when this build or this machine cannot run it. */
	get usable(): boolean {
		const paths = this.paths();
		return this.failedStarts < MAX_FAILED_STARTS && !!paths && existsSync(paths.linkPath) && existsSync(paths.processPath);
	}

	start(path: string, options: HarnessThreadOptions): HarnessThread {
		const id = ++this.lastThread;
		const thread = new RemoteThread(id, (message) => this.link?.postMessage(message));
		this.threads.set(id, thread);
		this.link ??= this.open(this.paths() as HarnessProcessPaths);
		// A process with nothing else to do ends, unless a worker is left; as with a `Worker` of its own.
		this.link.ref();
		this.link.postMessage({ thread: id, op: "spawn", path, options } satisfies HostToLink);
		return thread;
	}

	private open({ linkPath, processPath }: HarnessProcessPaths): Worker {
		const link = new Worker(linkPath, { name: "dev3-harness-link", workerData: { processPath } });
		link.on("message", (batch: LinkToHost[]) => {
			try {
				for (const message of batch) this.heard(message);
			} finally {
				link.postMessage({ op: "heard" } satisfies HostToLink);
			}
		});
		const died = (reason: string) => {
			if (this.link !== link) return;
			this.link = null;
			this.failedStarts += 1;
			log.error("The harness link thread stopped", { reason });
			for (const id of [...this.threads.keys()]) this.over(id, `the harness link stopped (${reason})`);
		};
		link.on("error", (error) => died(String(error)));
		link.on("exit", (code) => died(`exit ${code}`));
		return link;
	}

	private over(id: number, reason: string): void {
		const thread = this.threads.get(id);
		if (!thread) return;
		this.threads.delete(id);
		thread.hear("error", new Error(reason));
		thread.hear("exit", undefined);
	}

	private heard(message: LinkToHost): void {
		if (message.type === "thread") {
			const thread = this.threads.get(message.thread);
			if (message.event === "exit") this.threads.delete(message.thread);
			if (this.threads.size === 0) this.link?.unref();
			thread?.hear(message.event, message.value);
			return;
		}
		if (message.state === "started") {
			noteEngineProcess(message.pid);
			log.info("Started the harness process", { pid: message.pid });
			return;
		}
		forgetEngineProcess(message.pid);
		this.failedStarts = message.failed ? this.failedStarts + 1 : 0;
		if (this.failedStarts >= MAX_FAILED_STARTS) log.error("The harness process does not start: dev3 runs its harness itself until it restarts", { reason: message.reason });
	}
}
